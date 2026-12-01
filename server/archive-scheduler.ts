/**
 * The timer that keeps the archive current without the screen being open.
 *
 * One run a minute after the plugin starts, then one every half hour. The first delay exists
 * so a plugin start stays cheap: nothing is read while the host is still loading, and a daemon
 * that restarts often never runs the scan at all. Each run is scheduled only after the
 * previous one settles, so two runs cannot overlap; a run that throws is logged and the next
 * one still happens, because a broken read must not stop the archive for the rest of the
 * session. `stop()` clears the pending timer, which is what the host calls when it stops the
 * plugin.
 *
 * The timers are injected so a test can fire them by hand and count them; the defaults are the
 * process globals, read when the scheduler starts, not imported.
 */

export interface ArchiveSchedulerTimers {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ArchiveSchedulerOptions {
  run(): Promise<void>;
  /** Delay before the first run; 60 s by default. */
  firstDelayMs?: number;
  /** Delay between runs, measured from the end of the previous one; 30 min by default. */
  intervalMs?: number;
  timers?: ArchiveSchedulerTimers;
  log?: (message: string, error?: unknown) => void;
}

export interface ArchiveScheduler {
  /** Clears the pending timer and stops scheduling. An in-flight run is not cancelled. */
  stop(): void;
  /** True once `stop()` ran; the run already in flight checks it before scheduling again. */
  readonly stopped: boolean;
}

export const FIRST_RUN_DELAY_MS = 60 * 1000;
export const RUN_INTERVAL_MS = 30 * 60 * 1000;

export function startArchiveScheduler(options: ArchiveSchedulerOptions): ArchiveScheduler {
  const timers: ArchiveSchedulerTimers = options.timers ?? {
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const log = options.log ?? ((message: string, error?: unknown) => {
    try {
      console.warn(`[clear-chat] ${message}`, error ?? "");
    } catch {
      // Logging must never take the plugin down.
    }
  });
  const intervalMs = options.intervalMs ?? RUN_INTERVAL_MS;
  let handle: unknown = null;
  let stopped = false;

  const schedule = (delayMs: number) => {
    if (stopped) return;
    handle = timers.setTimeout(() => {
      handle = null;
      void execute();
    }, delayMs);
  };

  const execute = async (): Promise<void> => {
    if (stopped) return;
    try {
      await options.run();
    } catch (error) {
      log("background archive run failed", error);
    }
    schedule(intervalMs);
  };

  schedule(options.firstDelayMs ?? FIRST_RUN_DELAY_MS);
  return {
    stop() {
      stopped = true;
      if (handle !== null) {
        timers.clearTimeout(handle);
        handle = null;
      }
    },
    get stopped() {
      return stopped;
    },
  };
}
