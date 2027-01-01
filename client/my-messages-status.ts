import React from "react";
import type { PaseoAgent, PaseoAgentListResult, PaseoAgentUpdate, PaseoApi } from "@getpaseo/client";

type StatusAgent = Pick<PaseoAgent, "id" | "title" | "provider">;
type StatusFacts = StatusAgent & Pick<PaseoAgent, "status" | "backgroundWork">;
type ReadState = "checking" | "ready" | "unavailable";
type StatusSnapshot = {
  read: ReadState;
  working: StatusAgent[];
  /** Null means no snapshot reported background work, not that its count was zero. */
  holding: StatusAgent[] | null;
};

const empty: StatusSnapshot = { read: "checking", working: [], holding: null };
const pageSize = 200;

function remember(entries: Map<string, StatusFacts>, { id, title, provider, status, backgroundWork, archivedAt }: PaseoAgent) {
  if (archivedAt) entries.delete(id);
  else entries.set(id, { id, title, provider, status, backgroundWork });
}

function sameRows(left: StatusAgent[] | null, right: StatusAgent[] | null): boolean {
  return left === right || (left !== null && right !== null && left.length === right.length
    && left.every(({ id, title, provider }, index) => {
      const other = right[index];
      return id === other?.id && title === other.title && provider === other.provider;
    }));
}

/** Use the raw directory: the app's useAgent projection supplies zero for a missing field. */
export function useMyMessagesStatus(agents: PaseoApi["agents"], hostId: string): StatusSnapshot {
  const [status, setStatus] = React.useState(empty);
  React.useEffect(() => {
    const abort = new AbortController();
    let stop: (() => void) | undefined;
    let generation = 0;
    let entries = new Map<string, StatusFacts>();
    let changed: Set<string> | undefined;
    let readState: ReadState = "checking";
    const query = { signal: abort.signal };
    setStatus(empty);

    function publish() {
      if (abort.signal.aborted) return;
      const working: StatusAgent[] = [];
      const holding: StatusAgent[] = [];
      let known = false;
      for (const { id, title, provider, status, backgroundWork } of entries.values()) {
        const count = backgroundWork?.count;
        if (typeof count === "number") known = true;
        if (status === "running") working.push({ id, title, provider });
        else if (typeof count === "number" && count > 0) holding.push({ id, title, provider });
      }
      const next = { read: readState, working, holding: known ? holding : null };
      setStatus(previous => previous.read === next.read && sameRows(previous.working, next.working)
        && sameRows(previous.holding, next.holding) ? previous : next);
    }

    async function readPages(first: PaseoAgentListResult) {
      const read = ++generation;
      entries = new Map();
      changed = new Set();
      readState = "checking";
      const cursors = new Set<string>();
      try {
        let page = first;
        while (!abort.signal.aborted && read === generation) {
          for (const { agent } of page.entries) {
            if (!changed.has(agent.id)) remember(entries, agent);
          }
          const cursor = page.pageInfo?.hasMore ? page.pageInfo.nextCursor : null;
          if (!page.pageInfo?.hasMore) readState = "ready";
          else if (!cursor || cursors.has(cursor)) readState = "unavailable";
          publish();
          if (!cursor || readState !== "checking") break;
          cursors.add(cursor);
          page = await agents.list({ ...query, page: { limit: pageSize, cursor } });
        }
      } catch {
        // Keep any pages already returned. A later subscription snapshot starts over.
        if (read === generation) unavailable();
      } finally {
        if (read === generation) changed = undefined;
      }
    }

    function unavailable() {
      readState = "unavailable";
      publish();
    }

    function onUpdate(update: PaseoAgentUpdate) {
      if (abort.signal.aborted) return;
      if (update.kind === "upsert") {
        changed?.add(update.agent.id);
        remember(entries, update.agent);
      } else if (update.kind === "remove") {
        changed?.add(update.agentId);
        entries.delete(update.agentId);
      } else return;
      publish();
    }

    // Without the SDK's raw update stream, a second directory read would leave a frozen
    // status alongside the Today feed's own listing. Do not present that as live.
    if (typeof agents?.subscribe !== "function") {
      unavailable();
      return;
    }
    let stopUpdates: (() => void) | undefined;
    try {
      stopUpdates = agents.subscribe(onUpdate);
    } catch {
      // The update stream cannot be opened: keep the existing unavailable picture and do
      // not read a directory subscription that would only stay frozen.
      unavailable();
      return;
    }
    void Promise.resolve().then(() => {
      if (!abort.signal.aborted) return agents.list({ ...query, page: { limit: pageSize }, subscribe: {} });
    }).then(first => {
      if (!first) return;
      if (!first.subscription) {
        void readPages(first);
        return;
      }
      const subscription = first.subscription;
      const release = () => { void subscription.release().catch(() => {}); };
      if (abort.signal.aborted) return release();
      stop = release;
      const unsubscribe = subscription.subscribe({
        snapshot: first => { void readPages(first); },
        update() {}, // The SDK's agents.subscribe delivers these messages.
        error: unavailable,
      });
      stop = () => { unsubscribe(); release(); };
    }).catch(unavailable);
    return () => { abort.abort(); stopUpdates?.(); stop?.(); };
  }, [agents, hostId]);
  return status;
}
