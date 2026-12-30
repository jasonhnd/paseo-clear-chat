import { createHash, randomUUID } from "node:crypto";
import { chmod, link, mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { answerTurnOutcomeSchema } from "../shared/answer-outcome";
import type { DecisionRecord } from "../shared/decision-ledger";
import {
  DECISION_EXCLUSIONS_FILE,
  DECISION_EXCLUSIONS_VERSION,
  decisionExclusionEligible,
  parseDecisionExclusions,
  type DecisionExclusionEntry,
  type DecisionExclusionResult,
  type DecisionExclusionTable,
} from "../shared/decision-exclusions";
import { zoneDayKey, type HistoryMessageRow } from "./history-reader";
import { classifyUserMessage, isEmptyMessageText, isCompactionCarrier } from "../shared/user-message-kind";

/**
 * The plugin's own archive of the person's messages.
 *
 * Hermes prunes conversations after a retention window, so a calendar that only reads
 * Hermes's databases loses old days. This archive keeps one record per message under
 * `<Paseo home>/plugin-data/clear-chat/history/`, split into UTC months.
 *
 * Alignment rule: a session Hermes still has is represented by what this read returned for
 * it. A merge replaces every stored record of each session with a conversation (even a
 * session with no messages, so a rewrite or a retraction disappears), removes the stored
 * records of a session that is still in a completely read database but that no conversation
 * points at (a fork or session switch), and leaves every other session untouched. A session
 * missing from every completely readable database was deleted by Hermes (or its database is
 * unreadable now), so its archive copy never shrinks: that is what "only grows" means here.
 * A record carries its `sessionId`, so the replacement never has to guess from the key.
 *
 * Files are private (history directory 0700, files 0600; the parent directories keep the
 * normal umask), written through a same-directory temporary file with `fsync`, renamed into
 * place, then the directory is synced. One archive instance serializes every operation on a
 * promise chain. A cross-process lock file (`history/.lock`, O_EXCL, pid and timestamp)
 * keeps two plugin processes from writing the same home; a lock older than 30 seconds is
 * taken over. A merge that cannot take the lock does not write, answers from its in-memory
 * merge, and reports `cacheError: true`.
 *
 * Content that parses but is not a version 2 archive (bad JSON, unknown version, wrong
 * shape) is renamed to `<name>.bad-<time>-<n>` (at most three kept per name) and treated as
 * empty. A file that cannot be read at all (EACCES, EMFILE, EIO, EISDIR, ...) is not renamed:
 * the merge does not write, answers from the fast rows, and reports `cacheError: true`.
 * `meta.json` is rebuilt from the month files the same way. A write failure never fails the
 * RPC: the caller answers from the fast rows and reports `cacheError: true`.
 *
 * A month file that would exceed `maxMonthBytes` (20 MB unless another limit is injected)
 * stops taking text: only the rows new to the archive in that month are written as count-only
 * records `{ key, sessionId, agentId, at }`, and the month is reported in `cacheFull`. Text
 * already stored is kept.
 *
 * A second store beside the messages keeps the person's decisions (`decisions-YYYY-MM.json`):
 * one record per answered question, keyed by conversation, message identity and question
 * number, never by text. A merge of decisions upserts by key, so reading the same exchange
 * twice writes nothing the second time and an edited message updates its record instead of
 * adding one. It shares this class's queue and its cross-process lock file, so a background
 * merge and an RPC merge can never write at the same time. The message store's `mergeRecent`
 * is the same idea for messages: upsert the rows of the days just read and write only the
 * months that changed, without the whole-session replacement a page-open merge performs.
 */

export const ARCHIVE_VERSION = 2;
export const DECISION_ARCHIVE_VERSION = 1;
export const DEFAULT_MAX_MONTH_BYTES = 20 * 1024 * 1024;
const MONTH_FILE = /^messages-(\d{4}-\d{2})\.json$/;
const DECISION_MONTH_FILE = /^decisions-(\d{4}-\d{2})\.json$/;
/** Where the slow sweep keeps its place: which conversations it already covered, and when. */
export const BACKFILL_FILE = "decisions-backfill.json";
export const BACKFILL_PROGRESS_VERSION = 1;
const META_FILE = "meta.json";
const LOCK_FILE = ".lock";
const LOCK_STALE_MS = 30_000;
const LOCK_LINK_FALLBACK = new Set(["EPERM", "ENOTSUP", "EXDEV", "EMLINK", "ENOSYS"]);
const MAX_BAD_FILES = 3;
const BAD_SUFFIX = ".bad";
const CORRUPT = Symbol("corrupt");
const READ_ERROR = Symbol("read-error");

interface LockBody {
  pid?: number;
  token?: string;
  at?: number;
}

function parseLock(raw: string): LockBody | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const value = parsed as { pid?: unknown; token?: unknown; at?: unknown };
    return {
      pid: typeof value.pid === "number" ? value.pid : undefined,
      token: typeof value.token === "string" ? value.token : undefined,
      at: Number(value.at),
    };
  } catch {
    return null;
  }
}

export interface ArchivedMessage {
  /** sha256 of session id, instant, text and occurrence, first 16 hex characters. */
  key: string;
  /** The Hermes session this message belongs to; replacement is per session. */
  sessionId: string;
  agentId: string;
  /** Milliseconds since the epoch. */
  at: number;
  /** Absent on a count-only record written after its month file reached the size cap. */
  text?: string;
}

/**
 * The words a stored record carries for the person, or null when it holds none. Only a
 * record that opens with a Hermes compaction carrier is unpacked and judged; every other
 * record was already classified before it was stored (an inserted message keeps its body
 * with the wrapper removed, which may itself open with a machine prefix) and passes
 * through unchanged. Nothing is written back: the stored file stays as it was written.
 */
export function archivedRecordHumanText(record: Pick<ArchivedMessage, "text">): string | null {
  if (typeof record.text !== "string") return null;
  if (!isCompactionCarrier(record.text)) return record.text;
  const classified = classifyUserMessage(record.text);
  return classified.kind === "human" && !isEmptyMessageText(classified.text) ? classified.text : null;
}

/**
 * The records a reader shows and counts, in one pass independent of record order.
 *
 * A record stored as the person typed it is always kept, one per stored record, so the same
 * words sent twice in the same millisecond stay two messages. A row kept as a whole merged
 * compaction row yields the words the person typed inside it, and that derived row is
 * shown only when no record at the same session and instant already holds those same words
 * as typed. Rows that carry no human words drop out. Count-only records pass through.
 * Nothing is written back: the stored file stays exactly as it was written.
 */
export function archiveHumanRecords(records: readonly ArchivedMessage[]): ArchivedMessage[] {
  const typed = new Set<string>();
  for (const record of records) {
    if (typeof record.text !== "string") continue;
    const text = archivedRecordHumanText(record);
    if (text !== null && text === record.text) {
      typed.add(`${record.sessionId}\u0000${record.at}\u0000${text}`);
    }
  }
  const kept: ArchivedMessage[] = [];
  for (const record of records) {
    if (typeof record.text !== "string") {
      kept.push(record);
      continue;
    }
    const text = archivedRecordHumanText(record);
    if (text === null) continue;
    if (text !== record.text) {
      if (typed.has(`${record.sessionId}\u0000${record.at}\u0000${text}`)) continue;
      kept.push({ ...record, text });
    } else {
      kept.push(record);
    }
  }
  return kept;
}

/** Injection points for tests that need a read to fail (EACCES, EMFILE, ...). */
export interface ArchiveFileHooks {
  readdir?: (directory: string) => Promise<Array<{ name: string; isFile(): boolean; isDirectory(): boolean }>>;
  readFile?: (path: string) => Promise<string>;
  /** Injected hard-link, for file systems that reject it. */
  link?: (existingPath: string, newPath: string) => Promise<void>;
  /** Injected byte writer, so a test can count the writes a merge actually made. */
  writeFile?: (path: string, contents: string) => Promise<void>;
}

export interface HistoryArchiveOptions {
  /** Paseo home; defaults to `PASEO_HOME` or `<home>/.paseo` when the operation runs. */
  home?: string;
  /** Size at which a month file takes new rows without text. */
  maxMonthBytes?: number;
  now?: () => number;
  files?: ArchiveFileHooks;
}

export interface ArchiveMerge {
  /** Every record after the merge, or the fast rows when the archive was unavailable. */
  messages: ArchivedMessage[];
  cacheError: boolean;
  cacheFull: string[];
}

export interface ArchiveRead {
  messages: ArchivedMessage[];
  cacheError: boolean;
  /**
   * UTC months whose shard could not be read (or held a record that is not one). The other
   * shards' records are still in `messages`; this names what a search could not look at.
   */
  failedMonths: string[];
}

/** What a month-by-month scan saw, without keeping the records. */
export interface ArchiveScan {
  cacheError: boolean;
  failedMonths: string[];
  countOnlyMonths: string[];
}

export interface DecisionMerge {
  /** Every stored decision after the merge, or just the incoming list when it could not write. */
  decisions: DecisionRecord[];
  cacheError: boolean;
}

export interface DecisionRead {
  decisions: DecisionRecord[];
  /**
   * Records the exclusion table names, still stored and restorable. The day read names its own
   * day's excluded records so the person can put one back; every other reader uses `decisions`.
   */
  excluded: DecisionRecord[];
  cacheError: boolean;
  /** UTC months whose decision shard could not be read; the other months still answered. */
  failedMonths: string[];
}

/** The backfill's place: one entry per conversation it swept, and the last time it ran. */
export interface BackfillProgress {
  version: number;
  windowDays: number;
  /** When the sweep last ran, whatever it achieved. */
  lastRunAt: number;
  /** The last local day the recent pass read completely; the gap is measured from it. */
  recentDay?: string | null;
  /** The local day the gap reset was last applied, so it happens once a day, not every run. */
  gapResetDay?: string | null;
  /** The conversation the last batch ended on; the next batch starts after it. */
  rotation?: string | null;
  /** Conversation id -> the window start its sweep covered. */
  covered: Record<string, number>;
  /** Conversations whose read stopped early, and where the next run must resume. */
  resume?: Record<string, { epoch: string; seq: number }>;
  /** Conversations whose read failed, and when the sweep may try them again. */
  skipped?: Record<string, BackfillSkip>;
}

/** One read that failed: what the host said, when, and how many tries it has cost. */
export interface BackfillSkip {
  /** The error message; the sweep classifies it as permanent or temporary. */
  reason: string;
  /** When the failure was recorded, in epoch milliseconds. */
  at: number;
  /** Consecutive failed tries, which set the wait before the next one. */
  tries: number;
}

/**
 * Most failure records the progress file keeps. One per unreadable conversation is enough for a
 * directory of a thousand conversations several times over; the cap only stops a pathological
 * file from growing without end.
 */
export const BACKFILL_SKIP_LIMIT = 2000;

/**
 * Keep the newest `limit` failure records, dropping the oldest first. Applied when the file is
 * read and written, so a file over the bound (or hand-edited into nonsense) still loads and a
 * failure the directory can never clear cannot push the progress file past the bound.
 */
export function trimBackfillSkips(
  skipped: Readonly<Record<string, BackfillSkip>>, limit: number = BACKFILL_SKIP_LIMIT,
): Record<string, BackfillSkip> {
  const bound = Math.max(0, limit);
  const entries = Object.entries(skipped);
  if (entries.length <= bound) return { ...skipped };
  entries.sort((left, right) => right[1].at - left[1].at
    || (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  const kept: Record<string, BackfillSkip> = {};
  for (const [id, entry] of entries.slice(0, bound)) kept[id] = entry;
  return kept;
}

/** `<Paseo home>/plugin-data/clear-chat/history`, resolved when called. */
export function historyArchiveDirectory(home?: string): string {
  const root = home || process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(root, "plugin-data", "clear-chat", "history");
}

/** Stable identity for one Hermes message: session id, millisecond instant, text and the
 * occurrence index among identical rows in the same session at the same instant. */
export function archiveKey(sessionId: string, at: number, text: string, ordinal = 0): string {
  return createHash("sha256")
    .update(`${sessionId}\u0000${at}\u0000${text}\u0000${ordinal}`, "utf8")
    .digest("hex")
    .slice(0, 16);
}

/** The UTC month a record belongs to; month files follow UTC, not the reader's zone. */
export function utcMonthOf(at: number): string {
  return new Date(at).toISOString().slice(0, 7);
}

/**
 * Stable identity for one decision: the conversation, the host message id (or its instant when
 * the host had none) and the question number. The text is deliberately absent: an edited
 * message keeps its identity, so a re-read updates its record instead of adding a second one.
 */
export function decisionKey(agentId: string, messageId: string | null, at: number, question: number): string {
  return createHash("sha256")
    .update(`${agentId}\u0000${messageId ?? String(at)}\u0000${question}`, "utf8")
    .digest("hex")
    .slice(0, 16);
}

/** Per-day counts in the reader's zone, from any records that carry `at`. */
export function countByDay(
  messages: readonly { at: number }[], timeZone: string | null | undefined,
): { days: Array<{ day: string; count: number }>; firstDay: string | null; lastDay: string | null } {
  const counts = new Map<string, number>();
  for (const message of messages) {
    const day = zoneDayKey(message.at, timeZone);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  const days = [...counts.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([day, count]) => ({ day, count }));
  return { days, firstDay: days[0]?.day ?? null, lastDay: days.at(-1)?.day ?? null };
}

/** Rows with text on one local day, newest first; count-only records cannot be shown. */
export function rowsOnDay(
  messages: readonly { agentId: string; at: number; text?: string }[],
  day: string,
  timeZone: string | null | undefined,
): Array<{ agentId: string; at: number; text: string }> {
  const rows: Array<{ agentId: string; at: number; text: string }> = [];
  for (const message of messages) {
    if (typeof message.text !== "string" || message.text.length === 0) continue;
    if (zoneDayKey(message.at, timeZone) !== day) continue;
    rows.push({ agentId: message.agentId, at: message.at, text: message.text });
  }
  rows.sort(compareRows);
  return rows;
}

function compareRows(
  left: { agentId: string; at: number; text: string },
  right: { agentId: string; at: number; text: string },
): number {
  return right.at - left.at
    || (left.agentId < right.agentId ? -1 : left.agentId > right.agentId ? 1 : 0)
    || (left.text < right.text ? -1 : left.text > right.text ? 1 : 0);
}

interface StoreRead {
  records: Map<string, ArchivedMessage>;
  meta: { version: number; months: Record<string, number> } | null;
  cacheError: boolean;
  /** UTC months (or the meta file) that could not be read; the other files still answered. */
  failedFiles: string[];
}

interface AppliedSessions {
  records: Map<string, ArchivedMessage>;
  changed: Set<string>;
  /** Keys written by this merge that may lose their text when a month is over the cap. */
  cappable: Map<string, Set<string>>;
}

export class HistoryArchive {
  private readonly options: HistoryArchiveOptions;
  private readonly readDirectory: NonNullable<ArchiveFileHooks["readdir"]>;
  private readonly readText: NonNullable<ArchiveFileHooks["readFile"]>;
  private readonly linkFile: NonNullable<ArchiveFileHooks["link"]>;
  private readonly writeText: NonNullable<ArchiveFileHooks["writeFile"]>;
  private queue: Promise<unknown> = Promise.resolve();
  private decisionsWritten = 0;

  constructor(options: HistoryArchiveOptions = {}) {
    this.options = options;
    this.readDirectory = options.files?.readdir
      ?? (directory => readdir(directory, { withFileTypes: true }));
    this.readText = options.files?.readFile ?? (path => readFile(path, "utf8"));
    this.linkFile = options.files?.link ?? link;
    this.writeText = options.files?.writeFile ?? writePrivateFile;
  }

  /**
   * How many times this instance has written a changed decision or a changed exclusion to disk.
   * Readers that cache an index of the decision ledger compare this number to their own copy
   * instead of re-reading every month file; the archive is the only writer inside the daemon,
   * so a changed number is exactly a changed ledger (an exclusion changes what the ledger
   * answers, so it bumps this too).
   */
  get decisionRevision(): number {
    return this.decisionsWritten;
  }

  /**
   * Align the archive with one complete fast read. *readSessions* lists the sessions a
   * conversation points at whose database was read without a mid-read failure; those are
   * replaced wholesale. *presentSessions* lists every session in every completely read
   * database; a present session without a conversation is removed from the archive (a fork
   * or switch), while a session missing from every readable database is kept.
   */
  merge(
    fast: readonly HistoryMessageRow[], readSessions: readonly string[],
    presentSessions: readonly string[],
  ): Promise<ArchiveMerge> {
    return this.enqueue(() => this.mergeNow(fast, readSessions, presentSessions));
  }

  /**
   * Read stored records without writing anything (the day RPC is read-only).
   *
   * `months` limits the read to those UTC shards, which is what a day answer needs: a local
   * day can only touch the shard of its first and last UTC instants. Without it every shard
   * in the archive is parsed, which a long history makes expensive.
   */
  read(months?: readonly string[]): Promise<ArchiveRead> {
    return this.enqueue(async () => {
      const directory = historyArchiveDirectory(this.options.home);
      const store = await this.readStore(
        directory, { repair: false, corruptIsError: true }, months ? new Set(months) : undefined,
      );
      const messages = archiveHumanRecords([...store.records.values()]);
      // A failed shard must not take the readable shards' text with it: the caller keeps these
      // records and only reports that the answer may be incomplete.
      return {
        messages,
        cacheError: store.cacheError,
        failedMonths: store.failedFiles
          .map(name => MONTH_FILE.exec(name)?.[1])
          .filter((month): month is string => month !== undefined),
      };
    });
  }

  /**
   * Stream stored records one month at a time without keeping them all.
   *
   * A search needs every month but only the hits: holding a long archive as one array costs
   * tens to hundreds of megabytes. This reads and validates each shard the same way `read`
   * does, hands its records to `visit`, then lets the parsed month go. Records without text
   * are not visited; their months are named in `countOnlyMonths` instead.
   */
  scanMessages(visit: (record: ArchivedMessage) => void): Promise<ArchiveScan> {
    return this.enqueue(async () => {
      const directory = historyArchiveDirectory(this.options.home);
      const result: ArchiveScan = { cacheError: false, failedMonths: [], countOnlyMonths: [] };
      let entries;
      try {
        entries = await this.readDirectory(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.cacheError = true;
        return result;
      }
      const failed = new Set<string>();
      const countOnly = new Set<string>();
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const month = MONTH_FILE.exec(entry.name)?.[1];
        if (!month) continue;
        const parsed = await this.readJsonFile(directory, entry.name);
        if (parsed === READ_ERROR || parsed === null || parsed === CORRUPT || !isMonthFile(parsed)) {
          result.cacheError = true;
          failed.add(month);
          continue;
        }
        let defective = false;
        const kept: ArchivedMessage[] = [];
        for (const record of (parsed as { messages: unknown[] }).messages) {
          if (!isArchivedMessage(record)) {
            if (!defective) {
              result.cacheError = true;
              failed.add(month);
              defective = true;
            }
            continue;
          }
          if (record.text === undefined) {
            countOnly.add(month);
            continue;
          }
          kept.push(record);
        }
        for (const record of archiveHumanRecords(kept)) visit(record);
      }
      result.failedMonths = [...failed].sort();
      result.countOnlyMonths = [...countOnly].sort();
      return result;
    });
  }

  /**
   * Add or update only the rows one day-scoped read returned; nothing is removed.
   *
   * A day-scoped read cannot speak for a session's other days, so this never replaces a
   * session whole the way `merge` does. Only the months whose records changed are written,
   * which is what lets the background job run without rewriting the archive.
   */
  mergeRecent(rows: readonly HistoryMessageRow[]): Promise<ArchiveMerge> {
    return this.enqueue(() => this.mergeRecentNow(rows));
  }

  /**
   * Upsert decisions by key. The same exchange read twice writes nothing the second time, and
   * an edited message updates its record instead of adding one.
   */
  mergeDecisions(records: readonly DecisionRecord[]): Promise<DecisionMerge> {
    return this.enqueue(() => this.mergeDecisionsNow(records));
  }

  /**
   * Exclude one decision key, or put it back. Writes only the exclusion table (never a
   * decision, never a message) and bumps `decisionRevision` so every cached ledger copy
   * re-reads with the new state. A record that does not exist, or cannot be excluded under
   * the first version's rule, answers `reason` and writes nothing.
   */
  setDecisionExclusion(key: string, excluded: boolean): Promise<DecisionExclusionResult> {
    return this.enqueue(() => this.setDecisionExclusionNow(key, excluded));
  }

  /**
   * The sweep's place, or null when none was written yet. Corrupt content is an empty place:
   * the sweep then starts over, which the decision key makes idempotent. A file that cannot be
   * read at all is reported, and the caller then leaves the hint on rather than claim it done.
   */
  readBackfillProgress(): Promise<{ progress: BackfillProgress | null; cacheError: boolean }> {
    return this.enqueue(async () => {
      const directory = historyArchiveDirectory(this.options.home);
      let raw: string;
      try {
        raw = await this.readText(join(directory, BACKFILL_FILE));
      } catch (error) {
        return {
          progress: null,
          cacheError: (error as NodeJS.ErrnoException).code !== "ENOENT",
        };
      }
      try {
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== "object") return { progress: null, cacheError: false };
        const record = value as Record<string, unknown>;
        if (record.version !== BACKFILL_PROGRESS_VERSION
          || typeof record.windowDays !== "number"
          || typeof record.lastRunAt !== "number"
          || !record.covered || typeof record.covered !== "object") {
          return { progress: null, cacheError: false };
        }
        const covered: Record<string, number> = {};
        for (const [id, at] of Object.entries(record.covered as Record<string, unknown>)) {
          if (typeof at === "number" && Number.isFinite(at)) covered[id] = at;
        }
        const day = (field: unknown) => typeof field === "string" && /^\d{4}-\d{2}-\d{2}$/.test(field)
          ? field : null;
        const resume: Record<string, { epoch: string; seq: number }> = {};
        if (record.resume && typeof record.resume === "object" && !Array.isArray(record.resume)) {
          for (const [id, cursor] of Object.entries(record.resume as Record<string, unknown>)) {
            if (!cursor || typeof cursor !== "object") continue;
            const value = cursor as { epoch?: unknown; seq?: unknown };
            if (typeof value.epoch === "string" && typeof value.seq === "number" && Number.isFinite(value.seq)) {
              resume[id] = { epoch: value.epoch, seq: value.seq };
            }
          }
        }
        // An older file has no failure map, and one bad entry is dropped rather than dropping
        // the whole progress: the sweep then just tries that conversation again. A field written
        // as an array is not a map: its numeric keys would pass for conversation ids and take
        // room from real records, so it reads back empty instead.
        const skipped: Record<string, BackfillSkip> = {};
        if (record.skipped && typeof record.skipped === "object" && !Array.isArray(record.skipped)) {
          for (const [id, entry] of Object.entries(record.skipped as Record<string, unknown>)) {
            if (!entry || typeof entry !== "object") continue;
            const value = entry as { reason?: unknown; at?: unknown; tries?: unknown };
            if (typeof value.reason !== "string" || typeof value.at !== "number"
              || !Number.isFinite(value.at)) continue;
            const tries = typeof value.tries === "number" && Number.isFinite(value.tries)
              ? Math.max(1, Math.floor(value.tries)) : 1;
            skipped[id] = { reason: value.reason, at: value.at, tries };
          }
        }
        return {
          progress: {
            version: BACKFILL_PROGRESS_VERSION,
            windowDays: record.windowDays,
            lastRunAt: record.lastRunAt,
            recentDay: day(record.recentDay),
            gapResetDay: day(record.gapResetDay),
            rotation: typeof record.rotation === "string" ? record.rotation : null,
            covered,
            resume,
            skipped: trimBackfillSkips(skipped),
          },
          cacheError: false,
        };
      } catch {
        return { progress: null, cacheError: false };
      }
    });
  }

  /** Replace the sweep's place; false when it could not be written (the run then just retries). */
  writeBackfillProgress(progress: BackfillProgress): Promise<boolean> {
    return this.enqueue(async () => {
      const directory = historyArchiveDirectory(this.options.home);
      if (!(await this.ensureDirectory(directory))) return false;
      const lock = await this.acquireLock(directory);
      if (lock === "busy" || lock === "error") return false;
      try {
        // The bound is applied here as well as on read, so no caller can write a file that the
        // next read has to shrink.
        const stored = { ...progress, skipped: trimBackfillSkips(progress.skipped ?? {}) };
        return await writeAtomic(this.writeText, directory, BACKFILL_FILE, JSON.stringify(stored));
      } finally {
        await this.releaseLock(directory, lock.token);
      }
    });
  }

  /**
   * Stored decisions, optionally limited to those UTC months (a day answer needs one or two).
   *
   * `decisions` is what counts: records whose key the exclusion table names are left out.
   * `excluded` carries those same records inside the requested months, untouched, so the day
   * view can name them and offer to put one back. The exclusion table is read here, once, and
   * every decision reader (counts, week, search, recall, agents) is built on this method.
   */
  readDecisions(months?: readonly string[]): Promise<DecisionRead> {
    return this.enqueue(async () => {
      const directory = historyArchiveDirectory(this.options.home);
      const store = await this.readDecisionStore(
        directory, { repair: false, corruptIsError: true }, months ? new Set(months) : undefined,
      );
      const table = await this.readExclusionStore(directory);
      // An unreadable table leaves every record unclassified. Answering the readable rows would
      // present a possibly wrong count as fact; callers already treat `cacheError` as "could
      // not read", never as "empty".
      if (table.cacheError) {
        return { decisions: [], excluded: [], cacheError: true, failedMonths: [] };
      }
      const excludedKeys = new Set(Object.keys(table.entries));
      const decisions: DecisionRecord[] = [];
      const excluded: DecisionRecord[] = [];
      for (const record of store.records.values()) {
        if (excludedKeys.has(record.key)) excluded.push(record);
        else decisions.push(record);
      }
      return {
        decisions,
        excluded,
        cacheError: store.cacheError,
        failedMonths: store.failedFiles
          .map(name => DECISION_MONTH_FILE.exec(name)?.[1])
          .filter((month): month is string => month !== undefined),
      };
    });
  }

  /** One promise chain per archive instance; a failed task does not break the chain. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async mergeNow(
    fast: readonly HistoryMessageRow[], readSessions: readonly string[],
    presentSessions: readonly string[],
  ): Promise<ArchiveMerge> {
    const directory = historyArchiveDirectory(this.options.home);
    const fastRecords = archiveRecords(fast);
    if (!(await this.ensureDirectory(directory))) {
      return { messages: fastRecords, cacheError: true, cacheFull: [] };
    }

    // A tolerant read before the lock supplies the in-memory answer when another process
    // holds the lock. Corrupt content is simply skipped here; the locked read repairs it.
    const initial = await this.readStore(directory, { repair: false, corruptIsError: false });
    if (initial.cacheError) return { messages: fastRecords, cacheError: true, cacheFull: [] };
    const memory = applySessions(initial.records, fastRecords, readSessions, presentSessions);

    const lock = await this.acquireLock(directory);
    if (lock === "busy" || lock === "error") {
      return { messages: [...memory.records.values()], cacheError: true, cacheFull: [] };
    }
    try {
      // Re-read under the lock so another process's committed writes are not overwritten.
      const current = await this.readStore(directory, { repair: true, corruptIsError: false });
      if (current.cacheError) return { messages: fastRecords, cacheError: true, cacheFull: [] };
      const applied = applySessions(current.records, fastRecords, readSessions, presentSessions);
      const cacheFull: string[] = [];
      let writeError = false;
      if (await this.writeMonths(directory, applied, cacheFull)) writeError = true;
      if (await this.writeMeta(directory, applied.records, current.meta)) writeError = true;
      if (writeError) return { messages: fastRecords, cacheError: true, cacheFull };
      return { messages: [...applied.records.values()], cacheError: false, cacheFull };
    } finally {
      await this.releaseLock(directory, lock.token);
    }
  }

  private async mergeRecentNow(rows: readonly HistoryMessageRow[]): Promise<ArchiveMerge> {
    const directory = historyArchiveDirectory(this.options.home);
    const fastRecords = archiveRecords(rows);
    if (fastRecords.length === 0) return { messages: [], cacheError: false, cacheFull: [] };
    if (!(await this.ensureDirectory(directory))) {
      return { messages: fastRecords, cacheError: true, cacheFull: [] };
    }
    // No pre-lock read: this merge only ever adds or updates, so an answer built from a
    // partial view would be no better than the incoming rows, and parsing every shard twice
    // every half hour is the cost a long history cannot carry.
    const lock = await this.acquireLock(directory);
    if (lock === "busy" || lock === "error") {
      return { messages: fastRecords, cacheError: true, cacheFull: [] };
    }
    try {
      const current = await this.readStore(directory, { repair: true, corruptIsError: false });
      if (current.cacheError) return { messages: fastRecords, cacheError: true, cacheFull: [] };
      const applied = applyRecent(current.records, fastRecords);
      const cacheFull: string[] = [];
      let writeError = false;
      if (await this.writeMonths(directory, applied, cacheFull)) writeError = true;
      if (await this.writeMeta(directory, applied.records, current.meta)) writeError = true;
      if (writeError) return { messages: fastRecords, cacheError: true, cacheFull };
      return { messages: [...applied.records.values()], cacheError: false, cacheFull };
    } finally {
      await this.releaseLock(directory, lock.token);
    }
  }

  private async mergeDecisionsNow(records: readonly DecisionRecord[]): Promise<DecisionMerge> {
    const incoming = records.filter(isDecisionRecord).map(readDecisionOutcome);
    if (incoming.length === 0) return { decisions: [], cacheError: false };
    const directory = historyArchiveDirectory(this.options.home);
    if (!(await this.ensureDirectory(directory))) {
      return { decisions: [...incoming], cacheError: true };
    }
    const initial = await this.readDecisionStore(directory, { repair: false, corruptIsError: false });
    if (initial.cacheError) return { decisions: [...incoming], cacheError: true };
    const memory = applyDecisions(initial.records, incoming);
    const lock = await this.acquireLock(directory);
    if (lock === "busy" || lock === "error") {
      return { decisions: [...memory.records.values()], cacheError: true };
    }
    try {
      const current = await this.readDecisionStore(directory, { repair: true, corruptIsError: false });
      if (current.cacheError) return { decisions: [...incoming], cacheError: true };
      const applied = applyDecisions(current.records, incoming);
      let writeError = false;
      for (const month of applied.changed) {
        const payload = decisionMonthRecords(applied.records, month);
        if (!(await writeAtomic(
          this.writeText, directory, `decisions-${month}.json`, serializeDecisions(payload),
        ))) writeError = true;
      }
      if (writeError) return { decisions: [...incoming], cacheError: true };
      if (applied.changed.size > 0) this.decisionsWritten += 1;
      return { decisions: [...applied.records.values()], cacheError: false };
    } finally {
      await this.releaseLock(directory, lock.token);
    }
  }

  /**
   * The one write of the exclusion table. It runs on the same queue and lock as every decision
   * merge, so two writers can never interleave; the decision record and the table are read under
   * that lock, so the record the exclusion is judged against is the one on disk and no other
   * writer can change either between the check and the write.
   */
  private async setDecisionExclusionNow(key: string, excluded: boolean): Promise<DecisionExclusionResult> {
    const directory = historyArchiveDirectory(this.options.home);
    if (!(await this.ensureDirectory(directory))) {
      return { key, excluded, changed: false, cacheError: true };
    }
    const lock = await this.acquireLock(directory);
    if (lock === "busy" || lock === "error") return { key, excluded, changed: false, cacheError: true };
    try {
      // The record must exist. Decision shards that cannot be read leave the exclusion unproven,
      // so the call answers a failed read rather than an empty ledger. Reading it inside the
      // lock closes the window where another process merges a change chain or a card send
      // between the eligibility check and the table write.
      const decisions = await this.readDecisionStore(directory, { repair: false, corruptIsError: false });
      if (decisions.cacheError) return { key, excluded, changed: false, cacheError: true };
      const record = decisions.records.get(key);
      if (!record) return { key, excluded, changed: false, reason: "not-found" };
      if (excluded && !decisionExclusionEligible(record)) {
        return { key, excluded, changed: false, reason: "not-eligible" };
      }
      const current = await this.readExclusionStore(directory);
      // A damaged table is a real failed read, not an empty one. The file is left exactly where
      // it is and the write is refused: rebuilding from an empty table would silently reactivate
      // every earlier exclusion, and answering a restore as a success would leave the person
      // believing the record is back in the count while its entry is gone. A retry after a repair
      // loses nothing; a lost exclusion set cannot be reconstructed.
      if (current.cacheError) return { key, excluded, changed: false, cacheError: true };
      const entries = current.entries;
      const present = Object.hasOwn(entries, key);
      if (excluded === present) return { key, excluded, changed: false };
      const next: DecisionExclusionTable = { ...entries };
      if (excluded) next[key] = { excludedAt: this.clock() };
      else delete next[key];
      const payload = JSON.stringify({ version: DECISION_EXCLUSIONS_VERSION, exclusions: next });
      if (!(await writeAtomic(this.writeText, directory, DECISION_EXCLUSIONS_FILE, payload))) {
        return { key, excluded, changed: false, cacheError: true };
      }
      // An exclusion changes what the decision ledger answers, so cached ledger copies that
      // compare this number must re-read exactly as they do after a decision write.
      this.decisionsWritten += 1;
      return { key, excluded, changed: true };
    } finally {
      await this.releaseLock(directory, lock.token);
    }
  }

  private clock(): number {
    try {
      return this.options.now ? this.options.now() : Date.now();
    } catch {
      return Date.now();
    }
  }

  /** The exclusion table, or a failed read when the file exists but cannot be trusted. */
  private async readExclusionStore(
    directory: string,
  ): Promise<{ entries: DecisionExclusionTable; cacheError: boolean }> {
    let raw: string;
    try {
      raw = await this.readText(join(directory, DECISION_EXCLUSIONS_FILE));
    } catch (error) {
      // A missing table means nothing is excluded; any other read failure is reported.
      return { entries: {}, cacheError: (error as NodeJS.ErrnoException).code !== "ENOENT" };
    }
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return { entries: {}, cacheError: true };
    }
    const table = parseDecisionExclusions(value);
    if (!table) return { entries: {}, cacheError: true };
    return { entries: table, cacheError: false };
  }

  private async readDecisionStore(
    directory: string, mode: { repair: boolean; corruptIsError: boolean }, months?: ReadonlySet<string>,
  ): Promise<{ records: Map<string, DecisionRecord>; cacheError: boolean; failedFiles: string[] }> {
    let entries;
    try {
      entries = await this.readDirectory(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { records: new Map(), cacheError: false, failedFiles: [] };
      }
      return { records: new Map(), cacheError: true, failedFiles: [] };
    }
    const records = new Map<string, DecisionRecord>();
    const failedFiles: string[] = [];
    let cacheError = false;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const month = DECISION_MONTH_FILE.exec(entry.name)?.[1];
      if (!month) continue;
      if (months && !months.has(month)) continue;
      const parsed = await this.readJsonFile(directory, entry.name);
      // A file that cannot be read is not corrupt: keep it and write nothing this call.
      if (parsed === READ_ERROR) {
        cacheError = true;
        failedFiles.push(entry.name);
        continue;
      }
      if (parsed === null) {
        if (mode.corruptIsError) {
          cacheError = true;
          failedFiles.push(entry.name);
        }
        continue;
      }
      const corrupt = parsed === CORRUPT || !isDecisionFile(parsed);
      if (corrupt) {
        if (mode.repair) {
          if (!(await renameBad(directory, entry.name))) {
            cacheError = true;
            failedFiles.push(entry.name);
          }
        } else if (mode.corruptIsError) {
          cacheError = true;
          failedFiles.push(entry.name);
        }
        continue;
      }
      let defective = false;
      for (const record of (parsed as { decisions: unknown[] }).decisions) {
        if (!isDecisionRecord(record)) {
          // A valid file with a record that is not one is a defective shard, not a complete
          // answer; the records around it stay usable and the file is reported.
          if (mode.corruptIsError && !defective) {
            cacheError = true;
            failedFiles.push(entry.name);
            defective = true;
          }
          continue;
        }
        if (!records.has(record.key)) records.set(record.key, readDecisionOutcome(record));
      }
    }
    return { records, cacheError, failedFiles };
  }

  private async writeMonths(
    directory: string, applied: AppliedSessions, cacheFull: string[],
  ): Promise<boolean> {
    let failed = false;
    const limit = this.options.maxMonthBytes ?? DEFAULT_MAX_MONTH_BYTES;
    for (const month of applied.changed) {
      let payload = monthRecords(applied.records, month);
      let json = serializeMonth(payload);
      if (Buffer.byteLength(json, "utf8") > limit) {
        // Stop adding text to this month for rows new to the archive and for rows whose
        // stored copy was count-only (a previous cap). Text already stored stays, even
        // when the file is already over the limit. Only `text` is dropped: the record keeps
        // its `key`, `sessionId`, `agentId` and `at`, so this on-disk shape is not the RPC's
        // `{ agentId, at }` pair and a matching RPC answer still names less, not the same.
        for (const key of applied.cappable.get(month) ?? []) {
          const record = applied.records.get(key);
          if (record?.text !== undefined) {
            applied.records.set(key, {
              key: record.key,
              sessionId: record.sessionId,
              agentId: record.agentId,
              at: record.at,
            });
          }
        }
        payload = monthRecords(applied.records, month);
        json = serializeMonth(payload);
        cacheFull.push(month);
      }
      if (!(await writeAtomic(this.writeText, directory, `messages-${month}.json`, json))) failed = true;
    }
    return failed;
  }

  private async writeMeta(
    directory: string,
    records: Map<string, ArchivedMessage>,
    previous: { version: number; months: Record<string, number> } | null,
  ): Promise<boolean> {
    const counts: Record<string, number> = {};
    for (const record of records.values()) {
      const month = utcMonthOf(record.at);
      counts[month] = (counts[month] ?? 0) + 1;
    }
    const months = Object.fromEntries(Object.keys(counts).sort().map(month => [month, counts[month]!]));
    if (previous && sameMonths(previous.months, months)) return false;
    const now = this.options.now ?? Date.now;
    const meta = { version: ARCHIVE_VERSION, updatedAt: new Date(now()).toISOString(), months };
    return !(await writeAtomic(this.writeText, directory, META_FILE, JSON.stringify(meta)));
  }

  private async readStore(
    directory: string, mode: { repair: boolean; corruptIsError: boolean }, months?: ReadonlySet<string>,
  ): Promise<StoreRead> {
    let entries;
    try {
      entries = await this.readDirectory(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { records: new Map(), meta: null, cacheError: false, failedFiles: [] };
      }
      return { records: new Map(), meta: null, cacheError: true, failedFiles: [] };
    }
    const records = new Map<string, ArchivedMessage>();
    let meta: StoreRead["meta"] = null;
    let cacheError = false;
    const failedFiles: string[] = [];
    for (const entry of entries) {
      if (!entry.isFile() && !entry.isDirectory()) continue;
      const isMeta = entry.name === META_FILE;
      if (!isMeta) {
        const month = MONTH_FILE.exec(entry.name)?.[1];
        if (!month) continue;
        if (months && !months.has(month)) continue;
      }
      // A read that does not write does not need meta; a corrupt meta must not make the
      // day RPC drop the month files. The merge repairs it under the lock.
      if (isMeta && !mode.repair) continue;
      const parsed = await this.readJsonFile(directory, entry.name);
      if (parsed === READ_ERROR) {
        // A file that cannot be read is not corrupt; keep it and write nothing this call.
        cacheError = true;
        failedFiles.push(entry.name);
        continue;
      }
      if (parsed === null) {
        // The entry was listed a moment ago and is gone now. A read that promises a whole
        // day cannot take that as an empty shard.
        if (mode.corruptIsError) {
          cacheError = true;
          failedFiles.push(entry.name);
        }
        continue;
      }
      const corrupt = parsed === CORRUPT || (isMeta ? !isMetaFile(parsed) : !isMonthFile(parsed));
      if (corrupt) {
        if (mode.repair) {
          if (!(await renameBad(directory, entry.name))) {
            cacheError = true;
            failedFiles.push(entry.name);
          }
        } else if (mode.corruptIsError) {
          cacheError = true;
          failedFiles.push(entry.name);
        }
        continue;
      }
      if (isMeta) {
        meta = { version: ARCHIVE_VERSION, months: (parsed as { months: Record<string, number> }).months };
        continue;
      }
      let defective = false;
      for (const record of (parsed as { messages: unknown[] }).messages) {
        if (!isArchivedMessage(record)) {
          // A valid envelope with a record that is not one is a defective shard, not a
          // complete answer. The records around it stay usable, and the file is reported.
          if (mode.corruptIsError && !defective) {
            cacheError = true;
            failedFiles.push(entry.name);
            defective = true;
          }
          continue;
        }
        if (!records.has(record.key)) records.set(record.key, record);
      }
    }
    return { records, meta, cacheError, failedFiles };
  }

  private async readJsonFile(
    directory: string, name: string,
  ): Promise<Record<string, unknown> | null | typeof CORRUPT | typeof READ_ERROR> {
    let raw: string;
    try {
      raw = await this.readText(join(directory, name));
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : READ_ERROR;
    }
    try {
      const value: unknown = JSON.parse(raw);
      return value && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown>
        : CORRUPT;
    } catch {
      return CORRUPT;
    }
  }

  private async ensureDirectory(directory: string): Promise<boolean> {
    try {
      // Only the history directory is private; plugin-data and clear-chat keep the default
      // umask so the rest of Paseo's plugin data is not altered.
      await mkdir(join(directory, ".."), { recursive: true });
      try {
        await mkdir(directory, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const info = await stat(directory);
      if (!info.isDirectory()) return false;
      await chmod(directory, 0o700);
      return true;
    } catch {
      return false;
    }
  }

  private async acquireLock(directory: string): Promise<{ token: string } | "busy" | "error"> {
    const lock = join(directory, LOCK_FILE);
    const now = this.options.now ?? Date.now;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const token = randomUUID();
      // Write the body to a private temporary file first, then publish it with an atomic
      // hard link. The lock path therefore never exists with an empty body, even for the
      // instant between creation and the first write.
      const temporary = join(directory, `.lock.tmp-${randomUUID()}`);
      const payload = JSON.stringify({ pid: process.pid, token, at: now() });
      let published = false;
      try {
        const handle = await open(temporary, "wx", 0o600);
        try {
          await handle.writeFile(payload);
          await handle.sync();
        } finally {
          await handle.close();
        }
        try {
          await this.linkFile(temporary, lock);
          published = true;
        } catch (linkError) {
          const code = (linkError as NodeJS.ErrnoException).code;
          if (code === "EEXIST") {
            // Another writer won the race; read its lock below.
          } else if (LOCK_LINK_FALLBACK.has(code ?? "")) {
            // Some file systems reject hard links. O_EXCL still guarantees one creator;
            // write the body immediately so the lock is never observed empty.
            try {
              const fallback = await open(lock, "wx", 0o600);
              try {
                await fallback.writeFile(payload);
                await fallback.sync();
              } catch (writeError) {
                await rm(lock, { force: true }).catch(() => undefined);
                throw writeError;
              } finally {
                await fallback.close();
              }
              published = true;
            } catch (exclusiveError) {
              if ((exclusiveError as NodeJS.ErrnoException).code !== "EEXIST") return "error";
            }
          } else {
            return "error";
          }
        }
      } catch {
        return "error";
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
      if (published) return { token };
      let raw: string;
      try {
        raw = await this.readText(lock);
      } catch (readError) {
        if ((readError as NodeJS.ErrnoException).code === "ENOENT") continue;
        return "busy";
      }
      const body = parseLock(raw);
      // A lock with a token carries its own timestamp. An empty, malformed or old-format
      // lock has no token, so its file modification time decides freshness: a process
      // that has just created the file but not written the body yet must not be stolen.
      let fresh: boolean;
      let observedMtimeMs: number | undefined;
      if (body?.token !== undefined && body.at !== undefined && Number.isFinite(body.at)) {
        fresh = now() - body.at <= LOCK_STALE_MS;
      } else {
        try {
          const info = await stat(lock);
          fresh = now() - info.mtimeMs <= LOCK_STALE_MS;
          observedMtimeMs = info.mtimeMs;
        } catch (statError) {
          if ((statError as NodeJS.ErrnoException).code === "ENOENT") continue;
          return "busy";
        }
      }
      if (fresh) return "busy";
      // Rename is the atomic part: only one process can move this path. Compare the
      // exact bytes read before the rename; if the path was replaced, we moved a newer
      // owner's lock, so put it back and do not write this time. An empty body cannot be
      // compared by content, so its modification time must also match: a fallback lock is
      // published empty for a moment (open with O_EXCL, then write), and stealing it in
      // that window would let two writers in.
      const moved = `${lock}.stale-${randomUUID()}`;
      try {
        await rename(lock, moved);
      } catch (renameError) {
        if ((renameError as NodeJS.ErrnoException).code === "ENOENT") continue;
        return "error";
      }
      let movedRaw: string | null = null;
      let movedMtimeMs: number | undefined;
      try {
        movedRaw = await this.readText(moved);
      } catch {
        movedRaw = null;
      }
      try {
        movedMtimeMs = (await stat(moved)).mtimeMs;
      } catch {
        movedMtimeMs = undefined;
      }
      const sameFile = movedRaw === raw
        && (raw !== "" || (observedMtimeMs !== undefined && movedMtimeMs === observedMtimeMs));
      if (!sameFile) {
        // The moved file could not be read back. A hard link still returns that inode,
        // which is the live lock rather than a guess at its bytes. Writing a replacement
        // is only possible once the bytes were actually read.
        if (movedRaw === null) {
          try {
            await this.linkFile(moved, lock);
            await rm(moved, { force: true }).catch(() => undefined);
          } catch {
            // Leave the moved file in place; there are no correct bytes to publish.
          }
          return "busy";
        }
        // `link` fails with EEXIST instead of replacing, unlike `rename`. A file system
        // that rejects hard links needs the moved lock's own content written back with
        // O_EXCL; the bytes read before the rename belong to an older owner and would be
        // stale the moment they are published.
        let restored = false;
        try {
          await this.linkFile(moved, lock);
          restored = true;
        } catch (linkError) {
          if (LOCK_LINK_FALLBACK.has((linkError as NodeJS.ErrnoException).code ?? "")) {
            try {
              const handle = await open(lock, "wx", 0o600);
              try {
                await handle.writeFile(movedRaw);
                await handle.sync();
              } catch (writeError) {
                await rm(lock, { force: true }).catch(() => undefined);
                throw writeError;
              } finally {
                await handle.close();
              }
              restored = true;
            } catch (exclusiveError) {
              if ((exclusiveError as NodeJS.ErrnoException).code !== "EEXIST") return "error";
            }
          }
        }
        if (restored) await rm(moved, { force: true }).catch(() => undefined);
        return "busy";
      }
      try {
        await rm(moved, { force: true });
      } catch {
        return "error";
      }
    }
    return "busy";
  }

  private async releaseLock(directory: string, token: string): Promise<void> {
    const lock = join(directory, LOCK_FILE);
    let raw: string;
    try {
      raw = await this.readText(lock);
    } catch {
      return; // Missing or unreadable: nothing of ours to delete.
    }
    if (parseLock(raw)?.token !== token) return; // Someone else's lock: never delete it.
    try {
      await rm(lock, { force: true });
    } catch {
      // A lock that cannot be removed is taken over once it is stale.
    }
  }
}

/** Every row as an archive record; identical rows in one millisecond keep an occurrence index. */
function archiveRecords(fast: readonly HistoryMessageRow[]): ArchivedMessage[] {
  const records: ArchivedMessage[] = [];
  // Hermes can store two identical user rows in the same millisecond. They are two
  // messages, so the key includes the occurrence index; without it the Map kept one.
  const occurrences = new Map<string, number>();
  for (const row of fast) {
    if (!isArchiveInstant(row.at)) continue;
    const base = `${row.sessionId}\u0000${row.at}\u0000${row.text}`;
    const ordinal = occurrences.get(base) ?? 0;
    occurrences.set(base, ordinal + 1);
    records.push({
      key: archiveKey(row.sessionId, row.at, row.text, ordinal),
      sessionId: row.sessionId,
      agentId: row.agentId,
      at: row.at,
      text: row.text,
    });
  }
  return records;
}

/**
 * The recent merge's core: every incoming record is upserted, and nothing is removed. Only the
 * months that actually changed are reported, so a second read of the same days writes nothing.
 */
export function applyRecent(
  records: Map<string, ArchivedMessage>, fastRecords: readonly ArchivedMessage[],
): AppliedSessions {
  const changed = new Set<string>();
  const cappable = new Map<string, Set<string>>();
  for (const record of fastRecords) {
    const previous = records.get(record.key);
    if (previous && previous.agentId === record.agentId && previous.text === record.text) continue;
    records.set(record.key, record);
    const month = utcMonthOf(record.at);
    changed.add(month);
    if (!previous || (previous.text === undefined && record.text !== undefined)) {
      const keys = cappable.get(month) ?? new Set<string>();
      keys.add(record.key);
      cappable.set(month, keys);
    }
  }
  return { records, changed, cappable };
}

/** The decision merge's core: upsert by key and report the months that changed. */
export function applyDecisions(
  records: Map<string, DecisionRecord>, incoming: readonly DecisionRecord[],
): { records: Map<string, DecisionRecord>; changed: Set<string> } {
  const changed = new Set<string>();
  for (const record of incoming) {
    const previous = records.get(record.key);
    let next = record;
    // A later projection may omit IDs or terminal facts. Retain evidence for the same utterance.
    if (previous && previous.at === record.at && previous.text === record.text) {
      if (previous.cardSent && !record.cardSent) next = { ...next, cardSent: true };
      // A scan that could not reach the earlier answer (page budget, host change) must not
      // erase a change already written: the merge is read-time, the marker is the evidence.
      if (!record.supersedes && previous.supersedes) {
        next = { ...next, supersedes: previous.supersedes, ...(previous.changedFrom ? { changedFrom: previous.changedFrom } : {}) };
      }
      if (!record.supersededBy && previous.supersededBy) next = { ...next, supersededBy: previous.supersededBy };
      const oldTurn = previous.turnId ?? previous.outcome?.turnId;
      const newTurn = record.turnId ?? record.outcome?.turnId;
      if (oldTurn && (!newTurn || oldTurn === newTurn)) {
        if (!newTurn) next = { ...next, turnId: oldTurn };
        const oldPaths = previous.outcome?.filePaths;
        const newPaths = record.outcome?.filePaths;
        // Keep positive evidence when a new projection is weaker, but let an explicitly
        // incomplete scan correct a zero from an older, split projection.
        const weakerFiles = record.outcome?.kind === "completed" && (
          (newPaths === undefined && oldPaths !== undefined)
          || (newPaths === null && Array.isArray(oldPaths) && oldPaths.length > 0)
        );
        if (previous.outcome && (!record.outcome || weakerFiles)) {
          next = { ...next, outcome: previous.outcome };
        }
      }
    }
    if (previous && sameDecision(previous, next)) continue;
    records.set(record.key, next);
    changed.add(utcMonthOf(record.at));
  }
  return { records, changed };
}

/**
 * Field equality for merge de-duplication. `projectRoot` is deliberately not compared: a record
 * written while the workspace list failed keeps no root, and a later successful scan of the same
 * answer must not rewrite history. Older records are never upgraded, so their missing root is
 * part of their identity, not a field to fix up.
 */
function sameDecision(left: DecisionRecord, right: DecisionRecord): boolean {
  return left.agentId === right.agentId
    && left.at === right.at
    && (left.project ?? null) === (right.project ?? null)
    && left.messageId === right.messageId
    && left.cardSent === right.cardSent
    && left.turnId === right.turnId
    && JSON.stringify(left.outcome ?? null) === JSON.stringify(right.outcome ?? null)
    && left.supersedes === right.supersedes
    && JSON.stringify(left.changedFrom ?? null) === JSON.stringify(right.changedFrom ?? null)
    && JSON.stringify(left.supersededBy ?? null) === JSON.stringify(right.supersededBy ?? null)
    && left.title === right.title
    && left.question === right.question
    && (left.ambiguousQuestions ?? null) === (right.ambiguousQuestions ?? null)
    && left.questionTitle === right.questionTitle
    && left.letter === right.letter
    && JSON.stringify(left.letters ?? null) === JSON.stringify(right.letters ?? null)
    && left.optionText === right.optionText
    && JSON.stringify(left.cardQuestion ?? null) === JSON.stringify(right.cardQuestion ?? null)
    && left.note === right.note
    && left.source === right.source
    && (left.projectless === true) === (right.projectless === true)
    && left.unmatched === right.unmatched
    && left.text === right.text;
}

/** The merge's in-memory core, exported so the performance test can time it without disk I/O. */
export function applySessions(
  records: Map<string, ArchivedMessage>,
  fastRecords: readonly ArchivedMessage[],
  readSessions: readonly string[],
  presentSessions: readonly string[],
): AppliedSessions {
  const incoming = new Map<string, ArchivedMessage[]>();
  for (const record of fastRecords) {
    const list = incoming.get(record.sessionId) ?? [];
    list.push(record);
    incoming.set(record.sessionId, list);
  }
  const changed = new Set<string>();
  const cappable = new Map<string, Set<string>>();
  const before = new Map(records);
  const markCappable = (month: string, key: string) => {
    const keys = cappable.get(month) ?? new Set<string>();
    keys.add(key);
    cappable.set(month, keys);
  };
  // Group once, so replacing N conversations is linear in the archive size instead of
  // scanning every record once per session.
  const bySession = new Map<string, ArchivedMessage[]>();
  for (const record of records.values()) {
    const list = bySession.get(record.sessionId) ?? [];
    list.push(record);
    bySession.set(record.sessionId, list);
  }
  for (const sessionId of new Set(readSessions)) {
    const next = incoming.get(sessionId) ?? [];
    const previous = bySession.get(sessionId) ?? [];
    if (sameSession(previous, next)) continue;
    for (const record of previous) {
      records.delete(record.key);
      changed.add(utcMonthOf(record.at));
    }
    bySession.delete(sessionId);
    for (const record of next) {
      records.set(record.key, record);
      const month = utcMonthOf(record.at);
      changed.add(month);
      const old = before.get(record.key);
      // New keys, and keys whose stored copy lost its text to an earlier size cap, may
      // have to be written count-only again. Text that was already stored stays.
      if (!old || (old.text === undefined && record.text !== undefined)) markCappable(month, record.key);
    }
  }
  // A session the snapshot still lists but no conversation points at is not "Hermes
  // deleted": Hermes has it, so its archive copy goes away (fork, session switch). Only
  // sessions absent from every complete database are kept. Build the drop set once, then
  // make one pass over the records; the nested loop was sessions x records.
  const read = new Set(readSessions);
  const drop = new Set<string>();
  for (const sessionId of new Set(presentSessions)) {
    if (!read.has(sessionId)) drop.add(sessionId);
  }
  if (drop.size > 0) {
    for (const record of records.values()) {
      if (!drop.has(record.sessionId)) continue;
      records.delete(record.key);
      changed.add(utcMonthOf(record.at));
    }
  }
  return { records, changed, cappable };
}

function sameSession(previous: readonly ArchivedMessage[], next: readonly ArchivedMessage[]): boolean {
  if (previous.length !== next.length) return false;
  const byKey = new Map(previous.map(record => [record.key, record]));
  for (const record of next) {
    const old = byKey.get(record.key);
    if (!old) return false;
    if (old.agentId !== record.agentId) return false;
    // A count-only record has no text to compare; the size cap chose that state, and a
    // later read must not rewrite the month just to drop the text again.
    if (old.text !== record.text && old.text !== undefined) return false;
  }
  return true;
}

function isMonthFile(value: Record<string, unknown>): value is { version: 2; messages: unknown[] } {
  return value.version === ARCHIVE_VERSION && Array.isArray(value.messages);
}

function isMetaFile(value: Record<string, unknown>): value is { version: 2; months: Record<string, number> } {
  if (value.version !== ARCHIVE_VERSION || !value.months || typeof value.months !== "object") return false;
  return Object.values(value.months).every(count => Number.isInteger(count) && count >= 0);
}

function isDecisionFile(value: Record<string, unknown>): value is { version: 1; decisions: unknown[] } {
  return value.version === DECISION_ARCHIVE_VERSION && Array.isArray(value.decisions);
}

/** One stored decision; anything else in a valid file makes the shard defective. */
function isDecisionRecord(value: unknown): value is DecisionRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const nullableString = (field: unknown) => field === null || typeof field === "string";
  return typeof record.key === "string" && record.key.length > 0
    && typeof record.agentId === "string" && record.agentId.length > 0
    && isArchiveInstant(record.at)
    && nullableString(record.messageId)
    && (record.cardSent === undefined || record.cardSent === true)
    && nullableString(record.title)
    && Number.isInteger(record.question) && (record.question as number) >= 0
    // Question zero means "no question could be chosen", which only an unmatched record may be.
    && (record.question !== 0 || record.unmatched === true)
    && (record.ambiguousQuestions === undefined || record.ambiguousQuestions === null
      || (Number.isInteger(record.ambiguousQuestions) && (record.ambiguousQuestions as number) >= 2))
    && nullableString(record.questionTitle)
    && typeof record.letter === "string" && /^[A-Z]$/.test(record.letter)
    && (record.letters === undefined
      || (Array.isArray(record.letters) && record.letters.length >= 2 && record.letters.length <= 26
        && record.letters.every(letter => typeof letter === "string" && /^[A-Z]$/.test(letter))
        && record.letters[0] === record.letter))
    && nullableString(record.optionText)
    && (record.project === undefined || nullableString(record.project))
    && (record.projectless === undefined || record.projectless === true)
    && (record.cardQuestion === undefined || record.cardQuestion === null
      || isDecisionQuestion(record.cardQuestion))
    && (record.supersedes === undefined
      || (typeof record.supersedes === "string" && record.supersedes.length > 0 && record.supersedes.length <= 64))
    && (record.changedFrom === undefined || isDecisionAnswerBefore(record.changedFrom))
    && (record.supersededBy === undefined || isDecisionAnswerAfter(record.supersededBy))
    && nullableString(record.note)
    && (record.source === "card" || record.source === "typed")
    && typeof record.unmatched === "boolean"
    && typeof record.text === "string";
}

/** Optional metadata that cannot be read must not discard the answer around it. */
function readDecisionOutcome(record: DecisionRecord): DecisionRecord {
  if (record.turnId === undefined && record.outcome === undefined) return record;
  const { turnId, outcome, ...decision } = record;
  const id = typeof turnId === "string" && turnId.length ? turnId : undefined;
  const safe = answerTurnOutcomeSchema.safeParse(outcome).data;
  return {
    ...decision,
    ...(id ? { turnId: id } : {}),
    ...(safe && (!id || safe.turnId === id) ? { outcome: safe } : {}),
  };
}

/**
 * An instant a `Date` can hold. `Number.isFinite` alone lets 1e20 through, and every
 * formatter then throws `RangeError: Invalid time value`; such a record is defective.
 */
function isArchiveInstant(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && !Number.isNaN(new Date(value).getTime());
}

function isDecisionQuestion(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (typeof record.text !== "string" || !Array.isArray(record.options)) return false;
  return record.options.every(option => {
    if (!option || typeof option !== "object") return false;
    const entry = option as Record<string, unknown>;
    return typeof entry.letter === "string" && /^[A-Z]$/.test(entry.letter)
      && typeof entry.text === "string";
  });
}

/** The answer a change points at: one letter (or a multiple run) and the instant it was sent. */
function isDecisionAnswerBefore(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.letter === "string" && /^[A-Z]$/.test(record.letter)
    && isArchiveInstant(record.at)
    && (record.letters === undefined
      || (Array.isArray(record.letters) && record.letters.length >= 2 && record.letters.length <= 26
        && record.letters.every(letter => typeof letter === "string" && /^[A-Z]$/.test(letter))
        && record.letters[0] === record.letter));
}

/** The change that replaced an answer: the same shape plus the replacement decision's key. */
function isDecisionAnswerAfter(value: unknown): boolean {
  if (!isDecisionAnswerBefore(value)) return false;
  const record = value as { key?: unknown };
  return typeof record.key === "string" && record.key.length > 0 && record.key.length <= 64;
}

function isArchivedMessage(value: unknown): value is ArchivedMessage {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.key === "string" && record.key.length > 0
    && typeof record.sessionId === "string" && record.sessionId.length > 0
    && typeof record.agentId === "string"
    && isArchiveInstant(record.at)
    && (record.text === undefined || typeof record.text === "string");
}

async function renameBad(directory: string, name: string): Promise<boolean> {
  // Timestamp first (so the retention sort is chronological), plus the process id and a
  // random suffix so two processes cannot rename onto the same name and overwrite a copy.
  const target = join(directory, `${name}${BAD_SUFFIX}-${Date.now()}-${process.pid}-${randomUUID().slice(0, 8)}`);
  try {
    await rename(join(directory, name), target);
  } catch {
    return false;
  }
  await pruneBad(directory, name);
  return true;
}

/** Keep the first damaged copy and the newest two; older rebuilds are removed (best effort).
 * The first copy is the one that may still hold rows Hermes has already deleted. */
async function pruneBad(directory: string, name: string): Promise<void> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    const prefix = `${name}${BAD_SUFFIX}-`;
    const names = entries
      .filter(entry => entry.name.startsWith(prefix))
      .map(entry => entry.name)
      .sort();
    const keepFirst = names.slice(0, 1);
    const keepNewest = names.slice(-(MAX_BAD_FILES - 1));
    const keep = new Set([...keepFirst, ...keepNewest]);
    for (const old of names) {
      if (keep.has(old)) continue;
      await rm(join(directory, old), { force: true, recursive: true }).catch(() => undefined);
    }
  } catch {
    // Pruning is best effort; a leftover copy is harmless.
  }
}

/**
 * Write one private file through a same-directory temporary file, then rename it into place.
 * The bytes go through the archive's own writer, which tests replace to count real writes.
 */
async function writePrivateFile(path: string, contents: string): Promise<void> {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(contents, "utf8");
    try {
      await handle.sync();
    } catch (error) {
      // A filesystem that cannot fsync a regular file skips durability here; any other
      // error would mean the data may not be on disk, and the write fails.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EPERM") throw error;
    }
  } finally {
    await handle.close();
  }
}

async function writeAtomic(
  write: (path: string, contents: string) => Promise<void>,
  directory: string, name: string, contents: string,
): Promise<boolean> {
  const target = join(directory, name);
  const temporary = join(directory, `.${name}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await write(temporary, contents);
    await chmod(temporary, 0o600);
    await rename(temporary, target);
    await syncDirectory(directory);
    return true;
  } catch {
    await rm(temporary, { force: true }).catch(() => undefined);
    return false;
  }
}

/** Make the rename durable; a platform that cannot fsync a directory skips this. */
async function syncDirectory(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(directory, "r");
    await handle.sync();
  } catch {
    // Some platforms/filesystems do not allow fsync on a directory.
  } finally {
    try {
      await handle?.close();
    } catch {
      // Already closed.
    }
  }
}

function monthRecords(records: Map<string, ArchivedMessage>, month: string): ArchivedMessage[] {
  return [...records.values()]
    .filter(record => utcMonthOf(record.at) === month)
    .sort((left, right) => left.at - right.at || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
}

function serializeMonth(messages: ArchivedMessage[]): string {
  return JSON.stringify({ version: ARCHIVE_VERSION, messages });
}

function decisionMonthRecords(records: Map<string, DecisionRecord>, month: string): DecisionRecord[] {
  return [...records.values()]
    .filter(record => utcMonthOf(record.at) === month)
    .sort((left, right) => left.at - right.at || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
}

function serializeDecisions(decisions: DecisionRecord[]): string {
  return JSON.stringify({ version: DECISION_ARCHIVE_VERSION, decisions });
}

function sameMonths(left: Record<string, number>, right: Record<string, number>): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key]);
}
