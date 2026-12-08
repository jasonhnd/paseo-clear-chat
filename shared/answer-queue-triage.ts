/**
 * The Answer queue's per-day triage record: which rows were skipped and which rows the
 * person opened.
 *
 * Only a short hash of the row key is stored. The row key carries the reply text, which is
 * long and may hold the question itself, so the settings file keeps 16 hex characters per
 * row and never the conversation id, the title or the question text.
 */

/** Entries kept per list. The newest survive; the oldest are dropped first. */
export const QUEUE_TRIAGE_LIMIT = 200;

/** Sixteen lowercase hex characters: one digest of the whole row key. */
export const QUEUE_TRIAGE_HASH_PATTERN = /^[0-9a-f]{16}$/;

export type QueueTriageKind = "skipped" | "seen";

export interface QueueTriageRecord {
  /** The local calendar day (`YYYY-MM-DD`) this record belongs to. */
  day: string;
  /** Row-key hashes the person skipped, oldest first. */
  skipped: string[];
  /** Row-key hashes the person opened, oldest first. */
  seen: string[];
}

/**
 * A stable 64-bit digest of the row key, written as 16 hex characters. Two 32-bit FNV-1a
 * passes with different seeds are joined and the key length is folded in, so a key and a
 * prefix of it do not collide. Pure and dependency-free: the settings schema and the
 * screen derive the same value from the same key.
 */
export function answerQueueTriageHash(key: string): string {
  let first = 0x811c9dc5;
  let second = 0xcbf29ce4;
  for (let index = 0; index < key.length; index += 1) {
    const code = key.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ (code + index), 0x01000193);
  }
  first = Math.imul(first ^ key.length, 0x01000193);
  second = Math.imul(second ^ key.length, 0x01000193);
  return (first >>> 0).toString(16).padStart(8, "0") + (second >>> 0).toString(16).padStart(8, "0");
}

/** An empty record for one local day. */
export function emptyQueueTriageRecord(day: string): QueueTriageRecord {
  return { day, skipped: [], seen: [] };
}

/** Append one hash, never twice, and keep only the newest entries. */
export function addQueueTriageHash(list: readonly string[], hash: string): string[] {
  return [...list.filter(entry => entry !== hash), hash].slice(-QUEUE_TRIAGE_LIMIT);
}

/** Drop the given hashes; used when those rows are revisited or the day is cleared. */
export function removeQueueTriageHashes(list: readonly string[], hashes: readonly string[]): string[] {
  if (!hashes.length) return [...list];
  const removed = new Set(hashes);
  return list.filter(entry => !removed.has(entry));
}
