import type { UnansweredConversation, UnansweredQuestionRow, UnansweredQuestionsInput } from "../shared/unanswered-questions";
import { isAccessDeniedError } from "../shared/access-denied";
import { mergePendingApprovals, type PendingApprovalRow } from "../shared/pending-approvals";
import type { HistoryUnansweredState } from "./history-source";
import { currentTimers } from "./my-messages-clock";
import { subscribeAccessDeniedRetry } from "./access-denied-state";
import {
  activeUnansweredBadgeStore,
  holdConfirmedSend,
  mergeUnansweredRecheck,
  uncheckedRecheckIds,
  type UnansweredBadgeSnapshot,
} from "./unanswered-badges";
import { subscribeAnswerConfirmed } from "./option-session";

/**
 * The "Unanswered questions" block's data loop.
 *
 * On a host that registers the shared unanswered badge store (every host with the sidebar
 * workspace badge), the block reads that store and subscribes to it. There is then exactly
 * one `history.unanswered` source per client: opening the page adds no second sixty-second
 * poll, and a scan the badges already made shows here immediately.
 *
 * On an older host without the badge API the block keeps its own loop: it asks once when it
 * mounts and again every sixty seconds while it stays open; leaving the page stops the
 * timer. There is no background schedule: a daemon that nobody is looking at does no work.
 * The next poll is anchored to the start of the current one, so a slow read does not stretch
 * the cadence.
 *
 * A refresh keeps the last good rows visible until the new answer arrives, so the block does
 * not blink empty every minute. A failed or partial refresh keeps them too but marks the
 * snapshot `stale`, and the block says it may not be current; the next tick retries. A first
 * read that fails leaves no rows and an error snapshot, which the block reports as a failed
 * read rather than hiding: an unfinished answer must never look like an empty one.
 */

export const UNANSWERED_REFRESH_MS = 60_000;

export interface UnansweredSnapshot {
  status: "reading" | "ready" | "error" | "unsupported" | "denied";
  rows: readonly UnansweredQuestionRow[];
  permissions?: readonly PendingApprovalRow[];
  unchecked: readonly UnansweredConversation[];
  directoryPartial: boolean;
  /** The last refresh failed; the rows below are the last good answer, not fresh. */
  stale: boolean;
}

export function emptyUnansweredSnapshot(): UnansweredSnapshot {
  return { status: "reading", rows: [], unchecked: [], directoryPartial: false, stale: false };
}

/** The block's shape from the shared badge store's snapshot. */
function fromBadgeSnapshot(snapshot: UnansweredBadgeSnapshot): UnansweredSnapshot {
  if (snapshot.denied) {
    return { status: "denied", rows: [], unchecked: [], directoryPartial: false, stale: false };
  }
  if (snapshot.unsupported && snapshot.permissions.length === 0 && !snapshot.directoryPartial) {
    return { status: "unsupported", rows: [], unchecked: [], directoryPartial: false, stale: false };
  }
  return {
    status: snapshot.hasAnswer || snapshot.stale ? "ready" : "reading",
    rows: snapshot.rows,
    permissions: snapshot.permissions,
    unchecked: snapshot.unchecked,
    directoryPartial: snapshot.directoryPartial,
    stale: snapshot.stale,
  };
}

export interface UnansweredFeedMount {
  publish(snapshot: UnansweredSnapshot): void;
}

export interface UnansweredFeedSession {
  /** Resolves when the first read answered (or the host has no method). */
  ready: Promise<void>;
  stop(): void;
}

type Request = (input?: UnansweredQuestionsInput) => Promise<HistoryUnansweredState>;

interface Session {
  stopped: boolean;
  timer: unknown;
  cleanup?: () => void;
}

export function createMyMessagesUnansweredFeed(request: Request | null) {
  let active: Session | null = null;
  let refreshActive: (() => Promise<void>) | undefined;
  let recheckActive: ((agentIds: readonly string[]) => Promise<void>) | undefined;

  function stopSession(session: Session): void {
    session.stopped = true;
    if (session.timer !== null && session.timer !== undefined) {
      currentTimers().clear(session.timer);
      session.timer = null;
    }
    session.cleanup?.();
    session.cleanup = undefined;
  }

  return {
    mount(input: UnansweredFeedMount): UnansweredFeedSession {
      if (active) stopSession(active);
      const shared = activeUnansweredBadgeStore();
      if (shared) {
        // One source per client: the badges' store feeds this block too, with no timer of
        // its own. Its snapshot already carries the unchecked and partial-directory state.
        // Holding the store keeps its scan alive even when the sidebar switch is off: the
        // switch hides the counts, not this list.
        const release = shared.retain();
        active = null;
        let stopped = false;
        const publish = (): void => {
          if (!stopped) input.publish(fromBadgeSnapshot(shared.getSnapshot()));
        };
        publish();
        const unsubscribe = shared.subscribe(publish);
        const refresh = () => shared.refresh({ fresh: true });
        const recheck = shared.recheckUnchecked;
        refreshActive = refresh;
        recheckActive = recheck;
        return {
          ready: Promise.resolve(),
          stop() {
            stopped = true;
            if (refreshActive === refresh) refreshActive = undefined;
            if (recheckActive === recheck) recheckActive = undefined;
            unsubscribe();
            release();
          },
        };
      }
      const session: Session = { stopped: false, timer: null };
      active = session;
      refreshActive = undefined;
      recheckActive = undefined;
      if (!request) {
        input.publish({ status: "unsupported", rows: [], unchecked: [], directoryPartial: false, stale: false });
        return {
          ready: Promise.resolve(),
          stop() {
            stopSession(session);
            if (active === session) active = null;
          },
        };
      }

      let lastReady: UnansweredSnapshot | null = null;
      let lastAnswerAt: number | undefined;
      let fullRefreshFailed = false;
      let inFlight: Promise<void> | undefined;
      let pollQueued = false;
      let freshQueued = false;
      let stopRetry: (() => void) | null = null;
      const syncRetry = (denied: boolean): void => {
        if (denied && stopRetry === null && !session.stopped) {
          stopRetry = subscribeAccessDeniedRetry(() => { if (!session.stopped) void run(true); });
        } else if (!denied && stopRetry !== null) {
          stopRetry();
          stopRetry = null;
        }
      };
      let settleReady: () => void = () => {};
      const ready = new Promise<void>(resolve => { settleReady = resolve; });

      const schedule = (elapsedMs: number): void => {
        if (session.stopped) return;
        // Anchor the next poll to the start of this one, so a slow read does not stretch the
        // sixty-second cadence into sixty seconds plus that read.
        const wait = Math.max(0, UNANSWERED_REFRESH_MS - elapsedMs);
        session.timer = currentTimers().set(() => {
          session.timer = null;
          if (inFlight) pollQueued = true;
          else void run();
        }, wait);
      };

      const read = async (fresh: boolean, recheckAgentIds?: string[], releaseHold?: () => void): Promise<void> => {
        if (session.stopped) return;
        const startedAt = Date.now();
        let next: UnansweredSnapshot;
        try {
          const knownApprovalIds = lastReady?.permissions?.map(row => row.agentId);
          const answer = await request(recheckAgentIds ? { recheckAgentIds } : fresh || knownApprovalIds?.length ? {
            ...(fresh ? { fresh: true } : {}), ...(knownApprovalIds?.length ? { knownApprovalIds } : {}),
          } : undefined);
          if (recheckAgentIds && lastReady) {
            if (answer.status !== "ready" || answer.snapshot.unsupported) throw new Error("Question recheck is unavailable");
            const stamp = answer.snapshot.generatedAt;
            if (stamp !== undefined && lastAnswerAt !== undefined && stamp < lastAnswerAt) {
              // A late or reused recheck must not delete a row; keep the held rows and say stale.
              next = { ...lastReady, stale: true };
            } else {
              const merged = mergeUnansweredRecheck(lastReady, answer.snapshot, recheckAgentIds);
              if (stamp !== undefined) lastAnswerAt = stamp;
              lastReady = { ...lastReady, ...merged };
              next = { ...lastReady, stale: fullRefreshFailed };
            }
          } else if (answer.status === "ready" && lastAnswerAt !== undefined
            && answer.snapshot.generatedAt !== undefined && answer.snapshot.generatedAt < lastAnswerAt) {
            // A reused full answer may predate the targeted updates this page already holds.
            schedule(Date.now() - startedAt);
            return;
          } else if (answer.status === "ready" && answer.snapshot.unsupported
            && answer.snapshot.permissions === undefined) {
            next = { status: "unsupported", rows: [], unchecked: [], directoryPartial: false, stale: false };
          } else if (answer.status === "ready") {
            next = {
              status: "ready",
              rows: answer.snapshot.rows,
              permissions: mergePendingApprovals(lastReady?.permissions ?? [], answer.snapshot.permissions,
                answer.snapshot.approvalCheckedConversations, answer.snapshot.directoryPartial),
              unchecked: answer.snapshot.unchecked,
              directoryPartial: answer.snapshot.directoryPartial,
              stale: false,
            };
            lastReady = next;
            if (answer.snapshot.generatedAt !== undefined) lastAnswerAt = answer.snapshot.generatedAt;
          } else if (answer.status === "denied") {
            lastReady = null;
            next = { status: "denied", rows: [], unchecked: [], directoryPartial: false, stale: false };
          } else if (answer.status === "unsupported") {
            next = { status: "unsupported", rows: [], unchecked: [], directoryPartial: false, stale: false };
          } else {
            next = { status: "error", rows: [], unchecked: [], directoryPartial: false, stale: false };
          }
        } catch (error) {
          if (isAccessDeniedError(error)) {
            lastReady = null;
            next = { status: "denied", rows: [], unchecked: [], directoryPartial: false, stale: false };
          } else {
            next = { status: "error", rows: [], unchecked: [], directoryPartial: false, stale: false };
          }
        }
        if (session.stopped) return;
        releaseHold?.();
        if (!recheckAgentIds) fullRefreshFailed = next.status === "error";
        // A failed refresh keeps the last good rows but marks them stale, so the block can say
        // it may not be current; the next tick retries.
        if (next.status === "error" && lastReady) {
          input.publish({ ...lastReady, stale: true });
        } else {
          input.publish(next);
        }
        // A refused caller does not retry every minute: the shared low-frequency retry,
        // a refresh or a reopened page asks again.
        syncRetry(next.status === "denied");
        if (!recheckAgentIds && next.status !== "denied") schedule(Date.now() - startedAt);
      };

      const run = (fresh = false, recheckAgentIds?: string[], releaseHold?: () => void): Promise<void> => {
        if (session.stopped) return Promise.resolve();
        if (inFlight) {
          freshQueued ||= fresh;
          return inFlight;
        }
        if (!recheckAgentIds) {
          if (session.timer !== null) currentTimers().clear(session.timer);
          session.timer = null;
        }
        const next = read(fresh, recheckAgentIds, releaseHold).finally(() => {
          inFlight = undefined;
          settleReady();
          if (freshQueued || pollQueued) {
            const nextFresh = freshQueued;
            freshQueued = false;
            pollQueued = false;
            return run(nextFresh);
          }
        });
        inFlight = next;
        return next;
      };
      const refresh = () => run(true);
      const recheck = async (agentIds: readonly string[]): Promise<void> => {
        while (inFlight) await inFlight;
        if (session.stopped || !lastReady) return;
        const targets = uncheckedRecheckIds(lastReady.unchecked, agentIds);
        if (targets.length > 0) await run(false, targets);
      };
      refreshActive = refresh;
      recheckActive = recheck;

      // A confirmed answer rechecks only its own conversation, at once. Keep its row
      // hidden until that recheck settles so the count neither waits a minute nor flashes
      // back; a failed recheck publishes stale with the row still in place.
      const heldReleases = new Set<() => void>();
      const recheckConfirmed = (agentId: string, at: number): void => {
        if (session.stopped) return;
        const releaseHold = holdConfirmedSend(agentId, at);
        let released = false;
        const release = (): void => {
          if (released) return;
          released = true;
          heldReleases.delete(release);
          releaseHold();
        };
        heldReleases.add(release);
        void (async () => {
          try {
            while (inFlight) await inFlight;
            if (session.stopped || !lastReady) return;
            const known = lastReady.rows.some(row => row.agentId === agentId)
              || lastReady.unchecked.some(row => row.agentId === agentId);
            if (!known) return;
            await run(false, [agentId], release);
          } finally {
            release();
          }
        })();
      };
      const stopConfirmed = subscribeAnswerConfirmed(recheckConfirmed);
      session.cleanup = () => {
        stopConfirmed();
        stopRetry?.();
        stopRetry = null;
        for (const release of [...heldReleases]) release();
        heldReleases.clear();
      };

      // The block is hidden while this empty reading snapshot is published.
      input.publish(emptyUnansweredSnapshot());
      void run();
      return {
        ready,
        stop() {
          stopSession(session);
          if (refreshActive === refresh) refreshActive = undefined;
          if (recheckActive === recheck) recheckActive = undefined;
          if (active === session) active = null;
        },
      };
    },
    refresh: () => refreshActive?.() ?? Promise.resolve(),
    recheckUnchecked: (agentIds: readonly string[]) => recheckActive?.(agentIds) ?? Promise.resolve(),
    stop() {
      if (active) stopSession(active);
      active = null;
      refreshActive = undefined;
      recheckActive = undefined;
    },
  };
}
