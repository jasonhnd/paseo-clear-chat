import { useCallback, useSyncExternalStore } from "react";
import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { agentTimelineGeneration, readLatestAnswerReply, startAnswerFeed } from "./answer-feed";
import { latestAssistantReplyAt } from "./option-session";

/**
 * Freshness for the queue's "Just answered" rows.
 *
 * A row may keep Change answer only after a bounded tail read of the host timeline
 * proved that its card is still the newest assistant reply. The read is owned per
 * agent, so several rows from one conversation share one subscription; events from
 * the host reuse the same feed, and nothing here polls on a timer.
 */

interface Watch {
  refs: number;
  /** Newest assistant reply the latest successful page actually named; null means unknown. */
  latest: number | null;
  stop(): void;
}

const watches = new Map<string, Watch>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A callback belongs to the watch instance that opened it, not to whatever mounts later. */
function setWatchLatest(agentId: string, owner: Watch, latest: number | null): void {
  if (watches.get(agentId) !== owner || owner.latest === latest) return;
  owner.latest = latest;
  notify();
}

function clearConfirmed(agentId: string): void {
  const watch = watches.get(agentId);
  if (watch) setWatchLatest(agentId, watch, null);
}

/** Hold one tail feed per conversation; the last row to leave stops it. */
export function retainRecentAnswerWatch(agentId: string, api: PluginPaseoApi): () => void {
  let watch = watches.get(agentId);
  if (!watch) {
    const created: Watch = { refs: 0, latest: null, stop: () => {} };
    try {
      created.stop = startAnswerFeed({
        serverId: "", agentId, client: api, history: "tail",
        // A successful read is not proof by itself: the page must name a reply, and an
        // empty or older-only page leaves the row unknown even while the cache holds a card.
        onSync: (ok, latest) => setWatchLatest(agentId, created, ok ? latest : null),
      }).stop;
    } catch { /* A handle without a timeline cannot confirm freshness; the row stays unknown. */ }
    watches.set(agentId, created);
    watch = created;
  }
  watch.refs += 1;
  const held = watch;
  return () => {
    if (--held.refs !== 0) return;
    watches.delete(agentId);
    held.stop();
    if (held.latest !== null) notify();
  };
}

/** Newest reply the live watch's last successful page named; null when unknown. */
export function recentAnswerWatchLatest(agentId: string): number | null {
  return watches.get(agentId)?.latest ?? null;
}

export function useRecentAnswerWatchLatest(agentId: string): number | null {
  const read = useCallback(() => recentAnswerWatchLatest(agentId), [agentId]);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Read the host tail once and say whether the card is still the newest reply.
 * Unknown covers a failed read and a tail that no longer contains the card.
 *
 * `shouldPublish` is the press's whole-screen ownership check: a press superseded by a
 * newer press, or one whose row left, must not clear or restore the watch that the newer
 * operation (or a remounted row) now owns. Every side effect below is gated by it, not
 * only the navigation the caller performs afterwards.
 */
export async function confirmRecentAnswerCurrent(agentId: string, at: number, api: PluginPaseoApi, shouldPublish: () => boolean = () => true): Promise<"current" | "replaced" | "unknown"> {
  let read: { at: number | null; generation: number } | null;
  try {
    read = await readLatestAnswerReply({ serverId: "", agentId, client: api, shouldPublish });
  } catch {
    if (shouldPublish()) clearConfirmed(agentId);
    return "unknown";
  }
  if (!read) {
    if (shouldPublish()) clearConfirmed(agentId);
    return "unknown";
  }
  const pageLatest = read.at;
  // A cached reply newer than this card proves it was replaced even if the page is old.
  const cached = latestAssistantReplyAt(agentId);
  const newest = cached !== null && (pageLatest === null || cached > pageLatest) ? cached : pageLatest;
  if (newest !== null && newest > at) {
    if (shouldPublish()) clearConfirmed(agentId);
    return "replaced";
  }
  if (pageLatest !== at) {
    // Empty or older-only page: the card is not proven to be the newest reply.
    if (shouldPublish()) clearConfirmed(agentId);
    return "unknown";
  }
  // The generation the read captured must still be current at this final write: an
  // invalidation delivered between the read's own check and this resume must not restore
  // the watch, and the caller must not open the retired editor from it.
  if (read.generation !== agentTimelineGeneration(agentId)) {
    if (shouldPublish()) clearConfirmed(agentId);
    return "unknown";
  }
  const watch = watches.get(agentId);
  if (watch && shouldPublish()) setWatchLatest(agentId, watch, pageLatest);
  return "current";
}
