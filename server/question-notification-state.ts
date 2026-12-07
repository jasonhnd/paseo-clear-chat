import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  QUESTION_NOTIFICATION_SEEN_LIMIT,
  questionNotificationKey,
  type QuestionConversationObservation,
  type QuestionWaitingFingerprint,
} from "../shared/question-notifications";

/**
 * The persistent identity set behind "question notifications" (rule 4).
 *
 * One small JSON file beside the history archive holds the identities of the replies this
 * plugin has already seen or notified. The rules that read it are the header comment of
 * `shared/question-notifications.ts`; this module only stores and returns the set.
 *
 * The file is `<Paseo home>/plugin-data/clear-chat/question-notifications.json`:
 *
 *   { "version": 2, "installedAt": 1700000000000,
 *     "replies": [{ "agentId": "...", "replyFingerprint": "...",
 *                   "lastUserMessageAt": 1700000000000,
 *                   "notifiedAt": 1700000000000, "waitingSince": 1699999000000,
 *                   "remindedAt": 1700001800000, "reminded2At": 1700007200000 }],
 *     "waiting": [{ "agentId": "...", "replyFingerprint": "..." },
 *                 { "agentId": "...", "replyFingerprint": null }] }
 *
 * `installedAt` is the instant of the first install (rule 3); a file without it is treated as
 * no file, exactly like a version 1 file. Newest last. The four reminder clocks (rule 13) are
 * optional and appear only after the first notification or a reminder; an entry written
 * before that feature has none and is never reminded. A present but malformed clock makes the
 * whole file untrusted, the same as any other field. `waiting` (rule 14) is optional so a file
 * written before that feature still loads: it records, per conversation, the reply-text
 * fingerprint last seen waiting, or `null` when the last successful scan found nothing waiting.
 * A missing `waiting` array means no conversation has been observed yet. It is written through
 * a same-directory temporary file, fsynced, renamed into place and the directory synced, the
 * way the decision ledger writes `decisions-*.json` (`server/history-archive.ts`). The file is
 * private (0600); the directory is created 0700.
 * A write failure is logged once and the in-memory set stays authoritative, so a read-only
 * data directory cannot stop notifications. A file that cannot be read, that is not JSON,
 * or whose shape or version is unknown is treated exactly like no file: the caller sees
 * `fileExists === false`, the failure is logged once, and the file is left untouched for the
 * next successful write to replace.
 */

export const QUESTION_NOTIFICATION_STATE_VERSION = 2;
export const QUESTION_NOTIFICATION_STATE_FILE = "question-notifications.json";

/** `<Paseo home>/plugin-data/clear-chat/question-notifications.json`, resolved when called. */
export function questionNotificationStateFile(home?: string): string {
  const root = home || process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(root, "plugin-data", "clear-chat", QUESTION_NOTIFICATION_STATE_FILE);
}

export interface QuestionNotificationStateOptions {
  /** The JSON file; null keeps the set in memory only (a host with no data directory). */
  file?: string | null;
  /** Identities kept before the oldest not-waiting one is dropped (rule 4). */
  limit?: number;
  /** Coalesce several changes in one scan into one write. */
  writeDebounceMs?: number;
  log?: (message: string, error?: unknown) => void;
  timers?: {
    setTimeout(callback: () => void, delayMs: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  /** Test hook: the byte writer, so a test can count or fail a write. */
  writeFile?: (path: string, contents: string) => Promise<void>;
}

interface StateEntry {
  agentId: string;
  replyFingerprint: string;
  /** The directory's latest user message when the identity was recorded, or null. */
  lastUserMessageAt: number | null;
  /** Rule 13: when this plugin sent the first notification; absent on a pre-upgrade entry. */
  notifiedAt?: number;
  /** Rule 13: the directory's user message at that send; display only. */
  waitingSince?: number;
  /** Rule 13: when the 30-minute reminder was sent. */
  remindedAt?: number;
  /** Rule 13: when the 2-hour reminder was sent. */
  reminded2At?: number;
}

interface ParsedState {
  entries: StateEntry[];
  /** Rule 14: what the last successful scan saw in each conversation, newest scan last. */
  waiting: { agentId: string; observation: QuestionConversationObservation }[];
  /** The plugin's install instant; a file without a valid one is not this format. */
  installedAt: number;
}

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}

const processTimers: NonNullable<QuestionNotificationStateOptions["timers"]> = {
  setTimeout: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs);
    // A pending debounce must not keep a test process (or a stopping plugin) alive.
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Read one file and return its entries, or null when it is not this format. A file with
 * another version, or without the install instant, is not this format: the feature has not
 * shipped, so a version 1 file is treated as no file and the next start is a first install.
 * Every entry is validated; a single bad row makes the whole file untrusted, so a
 * half-written file can never suppress or release the wrong replies.
 */
function parseState(raw: string): ParsedState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const value = parsed as {
    version?: unknown; replies?: unknown; waiting?: unknown; installedAt?: unknown;
  };
  if (value.version !== QUESTION_NOTIFICATION_STATE_VERSION) return null;
  if (typeof value.installedAt !== "number" || !Number.isFinite(value.installedAt)
    || value.installedAt <= 0) {
    return null;
  }
  if (!Array.isArray(value.replies)) return null;
  const waiting: ParsedState["waiting"] = [];
  if (value.waiting !== undefined) {
    if (!Array.isArray(value.waiting)) return null;
    for (const item of value.waiting) {
      if (!item || typeof item !== "object") return null;
      const entry = item as {
        agentId?: unknown;
        replyFingerprint?: unknown;
        askedAt?: unknown;
        lastUserMessageAt?: unknown;
      };
      if (typeof entry.agentId !== "string" || entry.agentId.length === 0) return null;
      if (entry.replyFingerprint !== null
        && (typeof entry.replyFingerprint !== "string" || entry.replyFingerprint.length === 0)) {
        return null;
      }
      if (entry.askedAt !== undefined && entry.askedAt !== null
        && (typeof entry.askedAt !== "number" || !Number.isFinite(entry.askedAt) || entry.askedAt <= 0)) {
        return null;
      }
      if (entry.lastUserMessageAt !== undefined && entry.lastUserMessageAt !== null
        && (typeof entry.lastUserMessageAt !== "number" || !Number.isFinite(entry.lastUserMessageAt)
          || entry.lastUserMessageAt <= 0)) {
        return null;
      }
      waiting.push({
        agentId: entry.agentId,
        observation: {
          replyFingerprint: entry.replyFingerprint,
          askedAt: typeof entry.askedAt === "number" ? entry.askedAt : null,
          lastUserMessageAt: typeof entry.lastUserMessageAt === "number" ? entry.lastUserMessageAt : null,
        },
      });
    }
  }
  const entries: StateEntry[] = [];
  const seen = new Set<string>();
  for (const item of value.replies) {
    if (!item || typeof item !== "object") return null;
    const entry = item as {
      agentId?: unknown;
      replyFingerprint?: unknown;
      lastUserMessageAt?: unknown;
      notifiedAt?: unknown;
      waitingSince?: unknown;
      remindedAt?: unknown;
      reminded2At?: unknown;
    };
    if (typeof entry.agentId !== "string" || entry.agentId.length === 0) return null;
    if (typeof entry.replyFingerprint !== "string" || entry.replyFingerprint.length === 0) {
      return null;
    }
    const stamp = entry.lastUserMessageAt;
    if (stamp !== null && stamp !== undefined
      && (typeof stamp !== "number" || !Number.isFinite(stamp) || stamp <= 0)) {
      return null;
    }
    // Rule 13: reminder clocks are optional so a file written before this feature still
    // loads; an entry without `notifiedAt` is never reminded. A present but malformed clock
    // makes the whole file untrusted, like every other field.
    for (const clock of [entry.notifiedAt, entry.waitingSince, entry.remindedAt, entry.reminded2At]) {
      if (clock !== undefined && clock !== null
        && (typeof clock !== "number" || !Number.isFinite(clock) || clock <= 0)) {
        return null;
      }
    }
    const stored: StateEntry = {
      agentId: entry.agentId,
      replyFingerprint: entry.replyFingerprint,
      lastUserMessageAt: stamp === undefined ? null : stamp,
    };
    if (typeof entry.notifiedAt === "number") stored.notifiedAt = entry.notifiedAt;
    if (typeof entry.waitingSince === "number") stored.waitingSince = entry.waitingSince;
    if (typeof entry.remindedAt === "number") stored.remindedAt = entry.remindedAt;
    if (typeof entry.reminded2At === "number") stored.reminded2At = entry.reminded2At;
    const key = questionNotificationKey(stored);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(stored);
  }
  return { entries, waiting, installedAt: value.installedAt };
}

async function writePrivateFile(path: string, contents: string): Promise<void> {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(contents, "utf8");
    try {
      await handle.sync();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EPERM") throw error;
    }
  } finally {
    await handle.close();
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

async function writeAtomic(
  write: (path: string, contents: string) => Promise<void>,
  directory: string,
  name: string,
  contents: string,
): Promise<boolean> {
  const target = join(directory, name);
  const temporary = join(directory, `.${name}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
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

/**
 * The identity set: newest last, bounded by `limit` except for identities the current scan
 * still sees waiting (rule 4). Every mutation is synchronous; the file write is deferred and
 * serialized separately so a scan never waits on the disk to make a decision.
 */
export class QuestionNotificationState {
  private readonly file: string | null;
  private readonly limit: number;
  private readonly writeDebounceMs: number;
  private readonly log: (message: string, error?: unknown) => void;
  private readonly timers: NonNullable<QuestionNotificationStateOptions["timers"]>;
  private readonly writeText: (path: string, contents: string) => Promise<void>;
  private readonly entries = new Map<string, StateEntry>();
  /** Rule 14: agentId -> what the last successful scan saw in the conversation. */
  private readonly waiting = new Map<string, QuestionConversationObservation>();
  private loaded = false;
  private hasFile = false;
  private installedAtValue: number | null = null;
  private dirty = false;
  private generation = 0;
  private writeTimer: unknown = null;
  private writing: Promise<void> | null = null;
  private writeErrorLogged = false;
  private readErrorLogged = false;

  constructor(options: QuestionNotificationStateOptions = {}) {
    this.file = options.file ?? null;
    this.limit = options.limit ?? QUESTION_NOTIFICATION_SEEN_LIMIT;
    this.writeDebounceMs = options.writeDebounceMs ?? 500;
    this.log = options.log ?? defaultLog;
    this.timers = options.timers ?? processTimers;
    this.writeText = options.writeFile ?? writePrivateFile;
  }

  /** Read the file once; every failure is a logged "no file", never a thrown error. */
  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.file) return;
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      this.logReadError("the question notification state file could not be read; treating it as absent", error);
      return;
    }
    const entries = parseState(raw);
    if (entries === null) {
      this.logReadError("the question notification state file is not valid; treating it as absent");
      return;
    }
    for (const entry of entries.entries) {
      this.entries.set(questionNotificationKey(entry), entry);
    }
    for (const entry of entries.waiting) {
      // Newest last in the file; delete first so a duplicate becomes the newest entry.
      this.waiting.delete(entry.agentId);
      this.waiting.set(entry.agentId, entry.observation);
    }
    this.trimWaiting();
    this.installedAtValue = entries.installedAt;
    this.hasFile = true;
  }

  /** True when a valid file was read; false when there was no file or it was unusable. */
  get fileExists(): boolean {
    return this.hasFile;
  }

  /**
   * Rule 3: the instant the plugin was first installed, as recorded in the file. Null means
   * this instance has not loaded a file yet; a file without it is treated as no file, so the
   * caller records its own start instant.
   */
  get installedAt(): number | null {
    return this.installedAtValue;
  }

  /** Record the install instant once; the next write persists it (rule 3). */
  setInstalledAt(value: number): void {
    if (this.installedAtValue !== null || !Number.isFinite(value) || value <= 0) return;
    this.installedAtValue = value;
    this.markDirty();
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /**
   * Rule 14: what the last successful scan of this conversation saw. `undefined` means the
   * conversation has never been read; a `null` reply fingerprint means it was read with
   * nothing waiting; a string is the reply-text fingerprint that was waiting.
   */
  observation(agentId: string): QuestionWaitingFingerprint {
    if (!this.waiting.has(agentId)) return undefined;
    return this.waiting.get(agentId)!;
  }

  /** Rule 14: how many conversations have a marker (bound by the same limit). */
  get waitingSize(): number {
    return this.waiting.size;
  }

  /**
   * Rule 14: record one conversation's observation. The entry moves to the newest position
   * even when its value did not change, so the cap drops the least recently scanned marker;
   * the file is only marked dirty when a value actually changed.
   */
  observe(
    agentId: string,
    observation: {
      replyFingerprint: string | null;
      askedAt?: number | null;
      lastUserMessageAt?: number | null;
    },
  ): void {
    if (!agentId) return;
    const value: QuestionConversationObservation = observation.replyFingerprint === null
      ? { replyFingerprint: null, askedAt: null, lastUserMessageAt: null }
      : {
        replyFingerprint: observation.replyFingerprint,
        askedAt: observation.askedAt ?? null,
        lastUserMessageAt: observation.lastUserMessageAt ?? null,
      };
    const had = this.waiting.has(agentId);
    const previous = this.waiting.get(agentId);
    this.waiting.delete(agentId);
    this.waiting.set(agentId, value);
    this.trimWaiting();
    const changed = !had || !previous
      || previous.replyFingerprint !== value.replyFingerprint
      || previous.askedAt !== value.askedAt
      || previous.lastUserMessageAt !== value.lastUserMessageAt;
    if (changed) this.markDirty();
  }

  /** Rule 13: the reminder clocks stored for one identity, or null when it is not recorded. */
  clock(row: { agentId: string; replyFingerprint: string; lastUserMessageAt?: number | null }): {
    notifiedAt: number | null;
    waitingSince: number | null;
    remindedAt: number | null;
    reminded2At: number | null;
  } | null {
    const entry = this.entries.get(questionNotificationKey(row));
    if (!entry) return null;
    return {
      notifiedAt: entry.notifiedAt ?? null,
      waitingSince: entry.waitingSince ?? null,
      remindedAt: entry.remindedAt ?? null,
      reminded2At: entry.reminded2At ?? null,
    };
  }

  /**
   * Rule 13: the first notification has been sent. The instant is this plugin's clock; the
   * display start is the directory's user message from the same scan, so a later page replay
   * cannot move either. An existing first-send instant is never replaced.
   */
  markNotified(
    row: { agentId: string; replyFingerprint: string; lastUserMessageAt?: number | null },
    at: number,
    waitingSince: number | null,
  ): void {
    if (!Number.isFinite(at) || at <= 0) return;
    const entry = this.entries.get(questionNotificationKey(row));
    if (!entry) return;
    if (entry.notifiedAt === undefined) entry.notifiedAt = at;
    if (entry.waitingSince === undefined && typeof waitingSince === "number"
      && Number.isFinite(waitingSince) && waitingSince > 0) {
      entry.waitingSince = waitingSince;
    }
    this.markDirty();
  }

  /**
   * Rule 13: a reminder level has been sent. Level 2 records both marks, because the ladder
   * skipped level 1 when the plugin was off; a level-1 mark already present is kept.
   */
  markReminded(
    row: { agentId: string; replyFingerprint: string; lastUserMessageAt?: number | null },
    level: 1 | 2,
    at: number,
  ): void {
    if (!Number.isFinite(at) || at <= 0) return;
    const entry = this.entries.get(questionNotificationKey(row));
    if (!entry) return;
    if (level === 2) {
      if (entry.remindedAt === undefined) entry.remindedAt = at;
      entry.reminded2At = at;
    } else if (entry.remindedAt === undefined) {
      entry.remindedAt = at;
    }
    this.markDirty();
  }

  /**
   * Rule 13: the first notification was given up after repeated host failures. It was never
   * accepted, so it must not start a reminder clock.
   */
  clearNotified(row: { agentId: string; replyFingerprint: string; lastUserMessageAt?: number | null }): void {
    const entry = this.entries.get(questionNotificationKey(row));
    if (!entry) return;
    entry.notifiedAt = undefined;
    entry.waitingSince = undefined;
    this.markDirty();
  }

  /** Rule 13: the host did not send the reminder; let a later scan try that level again. */
  clearReminded(
    row: { agentId: string; replyFingerprint: string; lastUserMessageAt?: number | null },
    level: 1 | 2,
  ): void {
    const entry = this.entries.get(questionNotificationKey(row));
    if (!entry) return;
    if (level === 2 && entry.reminded2At !== undefined) {
      entry.reminded2At = undefined;
      this.markDirty();
    } else if (level === 1 && entry.remindedAt !== undefined) {
      entry.remindedAt = undefined;
      this.markDirty();
    }
  }

  /** Insert or refresh one identity; the oldest identity that is not still waiting is dropped. */
  remember(
    row: { agentId: string; replyFingerprint: string; lastUserMessageAt?: number | null },
    pinnedKeys?: ReadonlySet<string>,
  ): void {
    const key = questionNotificationKey(row);
    const existing = this.entries.get(key);
    const entry: StateEntry = {
      agentId: row.agentId,
      replyFingerprint: row.replyFingerprint,
      lastUserMessageAt: row.lastUserMessageAt ?? null,
    };
    // Rule 13: a baseline or dismissed reply is remembered again on every scan; its reminder
    // clocks belong to the identity and must survive that refresh.
    if (existing?.notifiedAt !== undefined) entry.notifiedAt = existing.notifiedAt;
    if (existing?.waitingSince !== undefined) entry.waitingSince = existing.waitingSince;
    if (existing?.remindedAt !== undefined) entry.remindedAt = existing.remindedAt;
    if (existing?.reminded2At !== undefined) entry.reminded2At = existing.reminded2At;
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.trim(pinnedKeys);
    this.markDirty();
  }

  forget(row: { agentId: string; replyFingerprint: string; lastUserMessageAt?: number | null }): void {
    if (!this.entries.delete(questionNotificationKey(row))) return;
    this.markDirty();
  }

  /**
   * A conversation was read successfully and its latest reply is now `keepKey` (or no
   * waiting reply at all). Drop every other identity of that conversation, so the same
   * words asked again later are a new question (rule 4).
   */
  pruneConversation(agentId: string, keepKey: string | null): void {
    let changed = false;
    for (const [key, entry] of [...this.entries]) {
      if (entry.agentId !== agentId) continue;
      if (keepKey !== null && key === keepKey) continue;
      this.entries.delete(key);
      changed = true;
    }
    if (changed) this.markDirty();
  }

  /** Write any pending change now; resolves when the write attempt finished. */
  flush(): Promise<void> {
    if (!this.file) return Promise.resolve();
    this.cancelTimer();
    if (!this.dirty) return this.writing ?? Promise.resolve();
    const run = (this.writing ?? Promise.resolve()).then(() => this.writeNow());
    const tracked = run.finally(() => {
      if (this.writing === tracked) this.writing = null;
    });
    this.writing = tracked;
    return tracked;
  }

  /** Stop the debounce; one last best-effort write carries what memory already holds. */
  stop(): void {
    this.cancelTimer();
    void this.flush();
  }

  private trim(pinnedKeys?: ReadonlySet<string>): void {
    while (this.entries.size > this.limit) {
      let dropped = false;
      for (const key of this.entries.keys()) {
        if (pinnedKeys?.has(key)) continue;
        this.entries.delete(key);
        dropped = true;
        break;
      }
      // Every held identity belongs to a conversation that is still waiting: keep them all
      // rather than forget a reply the person has not answered yet.
      if (!dropped) return;
    }
  }

  /** Rule 14: the oldest scan is dropped first; the map's insertion order is scan order. */
  private trimWaiting(): void {
    while (this.waiting.size > this.limit) {
      const oldest = this.waiting.keys().next();
      if (oldest.done) return;
      this.waiting.delete(oldest.value);
    }
  }

  private markDirty(): void {
    this.dirty = true;
    this.generation += 1;
    this.schedule();
  }

  private schedule(): void {
    if (!this.file || this.writeTimer !== null) return;
    this.writeTimer = this.timers.setTimeout(() => {
      this.writeTimer = null;
      void this.flush();
    }, this.writeDebounceMs);
  }

  private cancelTimer(): void {
    if (this.writeTimer === null) return;
    this.timers.clearTimeout(this.writeTimer);
    this.writeTimer = null;
  }

  private async writeNow(): Promise<void> {
    // A file without the install instant is not this format (rule 3), so the state never
    // writes one; the caller records the instant before the first identity.
    if (!this.dirty || !this.file || this.installedAtValue === null) return;
    const generation = this.generation;
    const directory = dirname(this.file);
    const payload = JSON.stringify({
      version: QUESTION_NOTIFICATION_STATE_VERSION,
      // Rule 3: the install instant survives every restart; this class never writes a file
      // without one, and a file without it is treated as no file.
      installedAt: this.installedAtValue,
      replies: [...this.entries.values()],
      // Rule 14: newest scan last, so a reload keeps the same eviction order.
      waiting: [...this.waiting].map(([agentId, observation]) => ({
        agentId,
        replyFingerprint: observation.replyFingerprint,
        askedAt: observation.askedAt,
        lastUserMessageAt: observation.lastUserMessageAt,
      })),
    });
    // The file this instance reads is the file it writes: a custom name (a test, a
    // migration, a different data directory) must never split the two.
    const written = await writeAtomic(this.writeText, directory, basename(this.file), payload);
    if (!written) {
      this.logWriteError("the question notification state file could not be written; keeping the set in memory");
      return;
    }
    this.hasFile = true;
    this.writeErrorLogged = false;
    if (this.generation === generation) this.dirty = false;
  }

  private logWriteError(message: string, error?: unknown): void {
    if (this.writeErrorLogged) return;
    this.writeErrorLogged = true;
    this.log(message, error);
  }

  private logReadError(message: string, error?: unknown): void {
    if (this.readErrorLogged) return;
    this.readErrorLogged = true;
    this.log(message, error);
  }
}
