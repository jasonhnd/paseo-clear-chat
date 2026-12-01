import type { UnansweredConversation, UnansweredQuestionRow } from "../shared/unanswered-questions";
import type { HistoryUnansweredState } from "./history-source";
import { currentTimers } from "./my-messages-clock";

/**
 * The "Unanswered questions" block's data loop.
 *
 * The page asks once when the block mounts and again every sixty seconds while it stays
 * open; leaving the page stops the timer. There is no background schedule: a daemon that
 * nobody is looking at does no work.
 *
 * A refresh keeps the last good rows visible until the new answer arrives, so the block does
 * not blink empty every minute; a failed refresh keeps them too and the next tick retries. A
 * first read that fails, or a host without the method, leaves no rows, and the block hides:
 * `N = 0` hides the whole block. `unchecked` and `directoryPartial` are carried through so
 * the block can say the list is not complete.
 */

export const UNANSWERED_REFRESH_MS = 60_000;

export interface UnansweredSnapshot {
  status: "reading" | "ready" | "error" | "unsupported";
  rows: readonly UnansweredQuestionRow[];
  unchecked: readonly UnansweredConversation[];
  directoryPartial: boolean;
}

export function emptyUnansweredSnapshot(): UnansweredSnapshot {
  return { status: "reading", rows: [], unchecked: [], directoryPartial: false };
}

export interface UnansweredFeedMount {
  publish(snapshot: UnansweredSnapshot): void;
}

export interface UnansweredFeedSession {
  /** Resolves when the first read answered (or the host has no method). */
  ready: Promise<void>;
  stop(): void;
}

type Request = () => Promise<HistoryUnansweredState>;

interface Session {
  stopped: boolean;
  timer: unknown;
}

export function createMyMessagesUnansweredFeed(request: Request | null) {
  let active: Session | null = null;

  function stopSession(session: Session): void {
    session.stopped = true;
    if (session.timer !== null && session.timer !== undefined) {
      currentTimers().clear(session.timer);
      session.timer = null;
    }
  }

  return {
    mount(input: UnansweredFeedMount): UnansweredFeedSession {
      if (active) stopSession(active);
      const session: Session = { stopped: false, timer: null };
      active = session;
      if (!request) {
        input.publish({ status: "unsupported", rows: [], unchecked: [], directoryPartial: false });
        return {
          ready: Promise.resolve(),
          stop() {
            stopSession(session);
            if (active === session) active = null;
          },
        };
      }

      let lastReady: UnansweredSnapshot | null = null;
      let settleReady: () => void = () => {};
      const ready = new Promise<void>(resolve => { settleReady = resolve; });

      const schedule = (): void => {
        if (session.stopped) return;
        session.timer = currentTimers().set(() => {
          session.timer = null;
          void run();
        }, UNANSWERED_REFRESH_MS);
      };

      const run = async (): Promise<void> => {
        if (session.stopped) return;
        let next: UnansweredSnapshot;
        try {
          const answer = await request();
          if (answer.status === "ready") {
            next = {
              status: "ready",
              rows: answer.snapshot.rows,
              unchecked: answer.snapshot.unchecked,
              directoryPartial: answer.snapshot.directoryPartial,
            };
            lastReady = next;
          } else if (answer.status === "unsupported") {
            next = { status: "unsupported", rows: [], unchecked: [], directoryPartial: false };
          } else {
            next = { status: "error", rows: [], unchecked: [], directoryPartial: false };
          }
        } catch {
          next = { status: "error", rows: [], unchecked: [], directoryPartial: false };
        }
        if (session.stopped) return;
        // A failed refresh must not empty a block that already had rows; the next tick retries.
        input.publish(next.status === "error" && lastReady ? lastReady : next);
        settleReady();
        schedule();
      };

      // The block is hidden while this empty reading snapshot is published.
      input.publish(emptyUnansweredSnapshot());
      void run();
      return {
        ready,
        stop() {
          stopSession(session);
          if (active === session) active = null;
        },
      };
    },
    stop() {
      if (active) stopSession(active);
      active = null;
    },
  };
}
