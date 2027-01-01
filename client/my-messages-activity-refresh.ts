import { currentTimers, nowMs } from "./my-messages-clock";

/**
 * Quiet refresh for the "What I said" page when a conversation sends a message or finishes
 * a turn. Events come from the host's agent update stream; there is no data polling.
 *
 * A burst of events collapses into one read: the read waits at least one second after the
 * first event of the batch that has not been read yet and at least the gap the previous
 * read earned (ten seconds, or ten times its duration, capped at two minutes). An event that arrives while a read is running or while
 * the page is hidden is remembered and read once when the page is shown and the gap allows.
 */

export const ACTIVITY_DEBOUNCE_MS = 1_000;
export const ACTIVITY_MIN_GAP_MS = 10_000;
export const ACTIVITY_MAX_GAP_MS = 120_000;
export const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

export interface ActivityAgentUpdate {
  id?: string;
  status?: string | null;
  lastUserMessageAt?: string | null;
  labels?: Record<string, string | null | undefined> | null;
}

export interface ActivityUpdate {
  kind?: string;
  agentId?: string;
  agent?: ActivityAgentUpdate | null;
}

export interface ActivityTimers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface ActivityReadStats {
  finishedAt: number;
  durationMs: number;
}

export interface ActivityRefreshDeps {
  now?: () => number;
  timers?: ActivityTimers;
  /** The page is on screen: document visible and not covered by another page. */
  isShown: () => boolean;
  /** The page is on its calendar (or today-only) shape and ready to read. */
  isReady: () => boolean;
  /** A read (quiet, Refresh or a day change) is already running. */
  isReading: () => boolean;
  /** The feed's last finished read, whichever path triggered it. */
  lastRead?: () => ActivityReadStats;
  /** Starts one quiet read; resolves when it has settled. */
  quietRead: () => Promise<void> | void;
}

export interface ActivityRefresh {
  handleUpdate(update: ActivityUpdate): void;
  /** The page was shown again; returns true when this module owns the pending read. */
  notifyShown(): boolean;
  /** The page's readiness changed (ready, permission page, error page); re-checks once. */
  notifyState(): void;
  dispose(): void;
}

interface SeenAgent {
  status: string | null;
  lastUserMessageAt: string | null;
}

function laterOf(left: ActivityReadStats | null, right: ActivityReadStats | null): ActivityReadStats | null {
  if (!left) return right;
  if (!right) return left;
  return right.finishedAt > left.finishedAt ? right : left;
}

export function createActivityRefresh(deps: ActivityRefreshDeps): ActivityRefresh {
  const now = deps.now ?? nowMs;
  const timers = deps.timers ?? currentTimers();
  const seen = new Map<string, SeenAgent>();
  let pending = false;
  let disposed = false;
  let running = false;
  let timer: unknown = null;
  /** The first event of the batch that has not been read yet; the debounce counts from it. */
  let firstEventAt = 0;
  let ownLast: ActivityReadStats | null = null;

  function gapAfterLastRead(): number {
    const stats = laterOf(deps.lastRead?.() ?? null, ownLast);
    const duration = stats?.durationMs ?? 0;
    const gap = Math.max(ACTIVITY_MIN_GAP_MS, duration * 10);
    return Math.min(gap, ACTIVITY_MAX_GAP_MS);
  }

  function earliestAt(): number {
    const stats = laterOf(deps.lastRead?.() ?? null, ownLast);
    const finishedAt = stats?.finishedAt ?? Number.NEGATIVE_INFINITY;
    return Math.max(firstEventAt + ACTIVITY_DEBOUNCE_MS, finishedAt + gapAfterLastRead());
  }

  function clearTimer(): void {
    if (timer !== null) {
      timers.clear(timer);
      timer = null;
    }
  }

  function arm(delay: number): void {
    clearTimer();
    timer = timers.set(() => {
      timer = null;
      schedule();
    }, Math.max(0, delay));
  }

  function startRead(): void {
    pending = false;
    firstEventAt = 0;
    running = true;
    const startedAt = now();
    Promise.resolve()
      .then(() => deps.quietRead())
      .catch(() => {})
      .then(() => {
        running = false;
        if (disposed) return;
        const finishedAt = now();
        ownLast = { finishedAt, durationMs: Math.max(0, finishedAt - startedAt) };
        if (pending) schedule();
      });
  }

  function schedule(): void {
    if (disposed || !pending) return;
    if (!deps.isShown()) return;
    if (running || deps.isReading()) {
      // A read is running: check back once it may have settled.
      if (timer === null) arm(ACTIVITY_DEBOUNCE_MS);
      return;
    }
    // A page that is not ready (opening, permission page, error page) keeps the event and
    // schedules no timer; the page calls notifyState when its picture changes again.
    if (!deps.isReady()) return;
    const at = earliestAt();
    if (now() < at) {
      if (timer === null) arm(at - now());
      return;
    }
    clearTimer();
    startRead();
  }

  function noteEvent(): void {
    if (!pending) {
      pending = true;
      firstEventAt = now();
    }
    schedule();
  }

  function handleUpdate(update: ActivityUpdate): void {
    if (disposed || !update) return;
    if (update.kind === "remove") {
      if (update.agentId) seen.delete(update.agentId);
      return;
    }
    if (update.kind !== "upsert" || !update.agent) return;
    const agent = update.agent;
    const id = agent.id;
    if (!id) return;
    if (agent.labels?.[PARENT_AGENT_ID_LABEL]?.trim()) return;
    const status = typeof agent.status === "string" ? agent.status : null;
    const lastUser = typeof agent.lastUserMessageAt === "string" ? agent.lastUserMessageAt : null;
    const previous = seen.get(id);
    seen.set(id, { status, lastUserMessageAt: lastUser });
    if (!previous) {
      // First sight: a running conversation counts as a sent message; anything else only
      // becomes a baseline so later changes can be compared against it.
      if (status === "running") noteEvent();
      return;
    }
    let changed = false;
    if (lastUser !== null && lastUser !== previous.lastUserMessageAt) {
      const nextAt = Date.parse(lastUser);
      const prevAt = previous.lastUserMessageAt === null ? Number.NEGATIVE_INFINITY : Date.parse(previous.lastUserMessageAt);
      if (Number.isFinite(nextAt) && (!Number.isFinite(prevAt) || nextAt > prevAt)) changed = true;
    }
    if (previous.status === "running" && status !== "running") changed = true;
    if (changed) noteEvent();
  }

  function notifyShown(): boolean {
    if (disposed || !pending) return false;
    if (!deps.isShown() || !deps.isReady()) return false;
    schedule();
    return true;
  }

  function notifyState(): void {
    if (disposed || !pending) return;
    schedule();
  }

  function dispose(): void {
    disposed = true;
    pending = false;
    firstEventAt = 0;
    clearTimer();
    seen.clear();
  }

  return { handleUpdate, notifyShown, notifyState, dispose };
}
