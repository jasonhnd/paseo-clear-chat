import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  normalizeProjectlessAgents,
  type ProjectlessReportAgent,
} from "../shared/projectless-report";

/**
 * The latest project-less agent report the server has seen, kept in memory and on disk.
 *
 * Background work (`archiveRecent`, question notifications) runs without a screen open and
 * without any RPC input, so it reads the most recent report a client sent. The report is
 * advisory and short-lived: after `PROJECTLESS_REPORT_TTL_MS` a stored report is treated as
 * absent (the surfaces fall back to the server directory alone, as they did before), because
 * nothing proves those project-less agents are still the ones the host has.
 *
 * File: `<Paseo home>/plugin-data/clear-chat/projectless-agents.json`, beside the question
 * notification state and the history archive:
 *
 *   { "version": 1, "savedAt": 1700000000000, "agents": [ ...projectlessAgentSchema rows ] }
 *
 * Written through a same-directory temporary file, fsynced and renamed into place; a write
 * failure is swallowed (memory stays authoritative) so a read-only data directory cannot fail
 * the history RPC that carried the report. A missing, unreadable or malformed file is the
 * same as no report. One module-level memory entry keyed by the resolved file path lets a
 * second call skip the disk read; a different path or an expired entry reads the file again.
 */

export const PROJECTLESS_REPORT_FILE = "projectless-agents.json";
export const PROJECTLESS_REPORT_VERSION = 1;
/** A stored report older than this is ignored until a fresh one arrives. */
export const PROJECTLESS_REPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** `<Paseo home>/plugin-data/clear-chat/projectless-agents.json`, resolved when called. */
export function projectlessReportFile(home?: string): string {
  const root = home || process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(root, "plugin-data", "clear-chat", PROJECTLESS_REPORT_FILE);
}

export interface ProjectlessReportCacheOptions {
  /** Paseo home; defaults to `PASEO_HOME` or `<home>/.paseo` when called. */
  home?: string;
  /** The exact file, overriding `home`. */
  file?: string;
  now?: () => number;
  log?: (message: string, error?: unknown) => void;
}

interface MemoryEntry {
  file: string;
  agents: ProjectlessReportAgent[];
  savedAt: number;
}

let memory: MemoryEntry | null = null;

function resolveFile(options: ProjectlessReportCacheOptions): string {
  return options.file ?? projectlessReportFile(options.home);
}

function fresh(entry: MemoryEntry, nowMs: number): boolean {
  return nowMs - entry.savedAt >= 0 && nowMs - entry.savedAt <= PROJECTLESS_REPORT_TTL_MS;
}

export interface RememberProjectlessOptions extends ProjectlessReportCacheOptions {
  /**
   * Host-verified rows this call accepted into the directory. When present only these rows
   * are stored: the client's own fields are never written to the cache.
   */
  verified?: readonly ProjectlessReportAgent[];
  /**
   * Ids the host refused or that were hidden. Removed from the stored report even when this
   * call accepted nothing else, so a deleted agent is not refetched on every later pass.
   * Ids that were not checked are not listed and are left untouched.
   */
  rejectedIds?: readonly string[];
}

/**
 * Remember one report and persist it.
 *
 * Only an explicit array touches the cache. An omitted field, null or a non-array leaves it
 * untouched; so does an array whose every entry was rejected (or failed host verification) —
 * a broken report must not wipe the last good one. An explicit empty array clears the cache,
 * which is the truthful answer when the client sees no project-less agents any more. With
 * `verified` given, only those host-verified rows are stored.
 */
export async function rememberProjectlessAgents(
  raw: unknown,
  options: RememberProjectlessOptions = {},
): Promise<ProjectlessReportAgent[] | undefined> {
  if (!Array.isArray(raw)) return undefined;
  const agents = options.verified !== undefined
    ? normalizeProjectlessAgents(options.verified) ?? []
    : normalizeProjectlessAgents(raw) ?? [];
  const rejected = [...new Set((options.rejectedIds ?? []).filter((id): id is string => typeof id === "string" && id.length > 0))];
  // A broken array (every row fails the shape check, and nothing was host-rejected) must not
  // wipe the last good report. An explicit empty array still clears it below.
  if (raw.length > 0 && agents.length === 0 && rejected.length === 0) return undefined;
  const nowMs = (options.now ?? Date.now)();
  const file = resolveFile(options);
  if (agents.length === 0 && rejected.length > 0) {
    return dropRejectedFromFile(file, rejected, nowMs, options);
  }
  memory = { file, agents, savedAt: nowMs };
  try {
    await writeReportFile(file, { version: PROJECTLESS_REPORT_VERSION, savedAt: nowMs, agents });
  } catch (error) {
    // A read-only or missing data directory must not fail the history call. Memory stays
    // authoritative for this process; the next start simply has no report.
    try {
      options.log?.("could not write the project-less agent report cache", error);
    } catch {
      // Logging must never take the call down.
    }
  }
  return agents;
}

/** The last report within its expiry, or undefined when there is none. */
export async function cachedProjectlessAgents(
  options: ProjectlessReportCacheOptions = {},
): Promise<ProjectlessReportAgent[] | undefined> {
  const nowMs = (options.now ?? Date.now)();
  const file = resolveFile(options);
  if (memory && memory.file === file) {
    if (fresh(memory, nowMs)) return memory.agents;
    memory = null;
    return undefined;
  }
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const value = parsed as { version?: unknown; savedAt?: unknown; agents?: unknown };
  if (value.version !== PROJECTLESS_REPORT_VERSION) return undefined;
  if (typeof value.savedAt !== "number" || !Number.isFinite(value.savedAt) || value.savedAt <= 0) {
    return undefined;
  }
  const agents = normalizeProjectlessAgents(value.agents);
  if (agents === undefined) return undefined;
  const entry: MemoryEntry = { file, agents, savedAt: value.savedAt };
  if (!fresh(entry, nowMs)) return undefined;
  memory = entry;
  return agents;
}

/** Test hook / plugin stop: drop the in-memory copy; the file is left alone. */
export function forgetProjectlessReportCache(): void {
  memory = null;
}

/**
 * Remove host-rejected ids from the in-memory report, if one is loaded, and rewrite its file.
 * The saved time is kept: dropping a dead id must not extend the remaining rows' lifetime.
 * No-op when nothing is loaded or none of the ids are present. Callers that may be the first
 * read in this process should use `rememberProjectlessAgents` so a file-only cache is loaded.
 */
export async function dropRejectedProjectlessAgents(ids: readonly string[]): Promise<void> {
  if (!memory || ids.length === 0) return;
  const file = memory.file;
  const savedAt = memory.savedAt;
  const rejected = new Set(ids);
  const next = memory.agents.filter(row => !rejected.has(row.id));
  if (next.length === memory.agents.length) return;
  memory = { file, agents: next, savedAt };
  try {
    await writeReportFile(file, { version: PROJECTLESS_REPORT_VERSION, savedAt, agents: next });
  } catch {
    // Memory stays authoritative; the next read of a cold process may still see the old file.
  }
}

async function dropRejectedFromFile(
  file: string,
  rejected: readonly string[],
  nowMs: number,
  options: ProjectlessReportCacheOptions,
): Promise<ProjectlessReportAgent[] | undefined> {
  const loaded = await cachedProjectlessAgents({ ...options, file, now: () => nowMs });
  if (!loaded || loaded.length === 0) return loaded;
  const rejectedSet = new Set(rejected);
  const next = loaded.filter(row => !rejectedSet.has(row.id));
  if (next.length === loaded.length) return loaded;
  const savedAt = memory && memory.file === file ? memory.savedAt : nowMs;
  memory = { file, agents: next, savedAt };
  try {
    await writeReportFile(file, { version: PROJECTLESS_REPORT_VERSION, savedAt, agents: next });
  } catch (error) {
    try {
      options.log?.("could not write the project-less agent report cache", error);
    } catch {
      // Logging must never take the call down.
    }
  }
  return next;
}

async function writeReportFile(
  file: string,
  body: { version: number; savedAt: number; agents: ProjectlessReportAgent[] },
): Promise<void> {
  const directory = join(file, "..");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await chmod(directory, 0o700);
  } catch {
    // A filesystem that refuses chmod keeps the directory as created.
  }
  const temporary = join(directory, `.${PROJECTLESS_REPORT_FILE}.${process.pid}.${Date.now()}.tmp`);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(body), "utf8");
      try {
        await handle.sync();
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EPERM") throw error;
      }
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
