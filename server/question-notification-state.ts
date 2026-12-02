import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  QUESTION_NOTIFICATION_SEEN_LIMIT,
  questionNotificationKey,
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
 *   { "version": 1, "installedAt": 1700000000000,
 *     "replies": [{ "agentId": "...", "replyFingerprint": "..." }] }
 *
 * `installedAt` is the instant of the first install (rule 3); a file written before it was
 * recorded simply omits it. Newest last. It is written through a same-directory temporary file,
 * fsynced, renamed into place and the directory synced, the way the decision ledger writes
 * `decisions-*.json` (`server/history-archive.ts`). The file is private (0600); the directory
 * is created 0700.
 * A write failure is logged once and the in-memory set stays authoritative, so a read-only
 * data directory cannot stop notifications. A file that cannot be read, that is not JSON,
 * or whose shape or version is unknown is treated exactly like no file: the caller sees
 * `fileExists === false`, the failure is logged once, and the file is left untouched for the
 * next successful write to replace.
 */

export const QUESTION_NOTIFICATION_STATE_VERSION = 1;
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
}

interface ParsedState {
  entries: StateEntry[];
  /** The plugin's install instant, or null for a file written before it was recorded. */
  installedAt: number | null;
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
 * Read one file and return its entries, or null when it is not this format. Every entry is
 * validated; a single bad row makes the whole file untrusted, so a half-written file can
 * never suppress or release the wrong replies. An absent or unusable `installedAt` is not a
 * reason to drop the identities: it only means a file written before the install instant
 * was recorded.
 */
function parseState(raw: string): ParsedState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const value = parsed as { version?: unknown; replies?: unknown; installedAt?: unknown };
  if (value.version !== QUESTION_NOTIFICATION_STATE_VERSION) return null;
  if (!Array.isArray(value.replies)) return null;
  const entries: StateEntry[] = [];
  const seen = new Set<string>();
  for (const item of value.replies) {
    if (!item || typeof item !== "object") return null;
    const entry = item as { agentId?: unknown; replyFingerprint?: unknown };
    if (typeof entry.agentId !== "string" || entry.agentId.length === 0) return null;
    if (typeof entry.replyFingerprint !== "string" || entry.replyFingerprint.length === 0) {
      return null;
    }
    const key = questionNotificationKey({
      agentId: entry.agentId,
      replyFingerprint: entry.replyFingerprint,
    });
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ agentId: entry.agentId, replyFingerprint: entry.replyFingerprint });
  }
  const installedAt = typeof value.installedAt === "number"
    && Number.isFinite(value.installedAt)
    && value.installedAt > 0
    ? value.installedAt
    : null;
  return { entries, installedAt };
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
    this.installedAtValue = entries.installedAt;
    this.hasFile = true;
  }

  /** True when a valid file was read; false when there was no file or it was unusable. */
  get fileExists(): boolean {
    return this.hasFile;
  }

  /**
   * Rule 3: the instant the plugin was first installed, as recorded in the file. Null means
   * the file does not carry it (a first run before any write, or an older file); the caller
   * then records its own start instant.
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

  /** Insert or refresh one identity; the oldest identity that is not still waiting is dropped. */
  remember(row: { agentId: string; replyFingerprint: string }, pinnedKeys?: ReadonlySet<string>): void {
    const key = questionNotificationKey(row);
    const entry: StateEntry = { agentId: row.agentId, replyFingerprint: row.replyFingerprint };
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.trim(pinnedKeys);
    this.markDirty();
  }

  forget(row: { agentId: string; replyFingerprint: string }): void {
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
    if (!this.dirty || !this.file) return;
    const generation = this.generation;
    const directory = dirname(this.file);
    const payload = JSON.stringify({
      version: QUESTION_NOTIFICATION_STATE_VERSION,
      // Rule 3: the install instant survives every restart; a file written before it was
      // recorded simply omits the field.
      ...(this.installedAtValue === null ? {} : { installedAt: this.installedAtValue }),
      replies: [...this.entries.values()],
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
