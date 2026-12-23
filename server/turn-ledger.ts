import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginHookEvents, PluginServerContext } from "@getpaseo/plugin/server";
import { reportsCumulativeUsage } from "../shared/turn-tps";
import { turnLedgerInputSchema, turnLedgerRpc, type TurnLedgerTurn } from "../shared/turn-ledger";
import {
  discoverDatabases,
  loadSqlite,
  openReadOnlyDatabase,
  openTarget,
  type DatabaseEntry,
} from "./history-reader";

type TurnStarted = PluginHookEvents["agent.turn.before"];
type TurnEnded = PluginHookEvents["agent.turn.after"];

/** Interval between the two reads that prove a settled ledger value. */
export const SETTLE_POLL_MS = 400;
/** Longest wait after a turn end for the ledger value to settle. */
export const SETTLE_MAX_WAIT_MS = 8_000;
/** Longest an RPC waits for a named turn that is still running or settling. */
export const RPC_WAIT_MS = 10_000;
/** A start read later than this after the turn started may miss an early model call. */
export const START_SKEW_MS = 500;
/** Re-read delay when the next turn starts before the previous end settles. */
export const BACK_TO_BACK_RECHECK_MS = 150;
const MAX_READINGS_PER_AGENT = 50;
const MAX_READINGS_TOTAL = 500;
const MAX_REMEMBERED_SESSIONS = 500;

export interface TurnLedgerOptions {
  /** Hermes root; defaults to `<home>/.hermes` like the history reader. */
  root?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void> | void;
  pollIntervalMs?: number;
  settleMaxWaitMs?: number;
  rpcWaitMs?: number;
  startSkewMs?: number;
  backToBackRecheckMs?: number;
}

interface SessionRow {
  outputTokens: number;
  startedAt: number;
  endReason: string | null;
  parentSessionId: string | null;
}

type ProbeResult =
  | { status: "found"; value: number; row: SessionRow; compression: boolean; entry: DatabaseEntry }
  | { status: "missing"; readable: number }
  | { status: "ambiguous" }
  | { status: "unknown"; readable: number; failed: number };

type StartBaseline =
  | {
    kind: "known";
    sessionId: string;
    value: number;
    newSession: boolean;
    durationStartAt: number;
    /** False when the start reading could not be proven stable; the turn stores no reading. */
    trusted: boolean;
  }
  | { kind: "unknown" };

/** The latest ended turn's tail for one agent; it guards the next turn's start reading. */
interface TurnTail {
  agentId: string;
  sessionId: string | null;
  /** Trusted start reading of that turn, or null when the start reading was unknown. */
  startBaseline: number | null;
  lastValue: number | null;
  settled: boolean;
  settledValue: number | null;
  cancel: (() => void) | null;
}

/** A turn that is running or whose tail has not settled yet, used for overlap checks. */
interface LiveTurn {
  agentId: string;
  key: string;
  sessionId: string | null;
  conflicted: boolean;
}

interface ActiveTurn {
  key: string;
  agentId: string;
  turnId: string;
  startedAt: number;
  startReady: Promise<StartBaseline>;
  obsolete: boolean;
  live: LiveTurn;
  baseline: StartBaseline | null;
}

interface PendingTurn {
  key: string;
  agentId: string;
  turnId: string;
  startedAt: number;
  endedAt: number;
  completed: boolean;
  sessionId: string | null;
  startBaseline: number | null;
  newSession: boolean;
  lastValue: number | null;
  superseded: boolean;
  resolved: boolean;
  cancelled: boolean;
  cancelDelay: (() => void) | null;
  startReady: Promise<StartBaseline>;
  live: LiveTurn;
  tail: TurnTail;
}

interface RefreshedAgent {
  sessionId: string | null;
  activeTurnId: string | null;
  activeStartedAt: number | null;
}

interface Reading {
  agentId: string;
  turnId: string;
  tokens: number;
  durationMs: number;
}

let openHandles = 0;

/** Test hook: read-only ledger handles opened and not yet closed. */
export function openLedgerHandlesForTests(): number {
  return openHandles;
}

const keyOf = (agentId: string, turnId: string) => `${agentId}\u0000${turnId}`;

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") {
    const converted = Number(value);
    return Number.isFinite(converted) ? converted : null;
  }
  return null;
}

function parseTokenCount(value: unknown): number | null {
  const parsed = toNumber(value);
  if (parsed === null || parsed < 0) return null;
  return parsed;
}

/**
 * Per-turn readings from the Hermes session ledger.
 *
 * A Hermes turn's provider usage is an in-memory session total that resets whenever the
 * agent is rebuilt, so it cannot yield a trustworthy per-turn count. The session ledger
 * (`sessions.output_tokens`) keeps accumulating across rebuilds: sample it when a turn
 * starts and when it ends, wait for two equal end reads above the start value, and store
 * the difference. Anything that cannot be proven — no database, an unreadable database,
 * a changed session id, compression, a missing row, a value that never settles — yields
 * no reading; the client keeps its per-turn providers unchanged.
 *
 * Nothing here throws into the host: both hooks and the RPC are wrapped, and every
 * read-only handle is closed before its read returns.
 */
export function createTurnLedger(options: TurnLedgerOptions = {}) {
  const root = options.root ?? join(homedir(), ".hermes");
  const now = options.now ?? Date.now;
  const pollIntervalMs = options.pollIntervalMs ?? SETTLE_POLL_MS;
  const settleMaxWaitMs = options.settleMaxWaitMs ?? SETTLE_MAX_WAIT_MS;
  const rpcWaitMs = options.rpcWaitMs ?? RPC_WAIT_MS;
  const startSkewMs = options.startSkewMs ?? START_SKEW_MS;
  const backToBackRecheckMs = options.backToBackRecheckMs ?? BACK_TO_BACK_RECHECK_MS;

  const readings = new Map<string, Reading>();
  const activeTurns = new Map<string, ActiveTurn>();
  const activeByAgent = new Map<string, ActiveTurn>();
  const pendingTurns = new Map<string, PendingTurn>();
  const pendingByAgent = new Map<string, PendingTurn>();
  const waiters = new Map<string, Set<() => void>>();
  const sessionDbCache = new Map<string, DatabaseEntry>();
  const rememberedSessions = new Map<string, string>();
  const tails = new Map<string, TurnTail>();
  const liveTurns = new Map<string, LiveTurn>();
  const activeDelays = new Set<{ cancel: () => void }>();
  let stopped = false;

  function rememberSession(agentId: string, sessionId: string): void {
    rememberedSessions.delete(agentId);
    rememberedSessions.set(agentId, sessionId);
    while (rememberedSessions.size > MAX_REMEMBERED_SESSIONS) {
      const oldest = rememberedSessions.keys().next().value;
      if (oldest === undefined) break;
      rememberedSessions.delete(oldest);
    }
  }

  function storeTail(tail: TurnTail): void {
    const existing = tails.get(tail.agentId);
    if (existing && existing !== tail) {
      existing.cancel?.();
      existing.cancel = null;
    }
    tails.delete(tail.agentId);
    tails.set(tail.agentId, tail);
    while (tails.size > MAX_REMEMBERED_SESSIONS) {
      const oldestKey = tails.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = tails.get(oldestKey);
      tails.delete(oldestKey);
      oldest?.cancel?.();
    }
  }

  function releaseLive(live: LiveTurn): void {
    if (liveTurns.get(live.key) === live) liveTurns.delete(live.key);
  }

  /** Register a live turn's session; any other agent on the same session overlaps it. */
  function registerLiveSession(live: LiveTurn, sessionId: string): void {
    live.sessionId = sessionId;
    liveTurns.set(live.key, live);
    for (const other of liveTurns.values()) {
      if (other === live || other.agentId === live.agentId || other.sessionId !== sessionId) continue;
      other.conflicted = true;
      live.conflicted = true;
    }
  }

  function createDelay(ms: number): { promise: Promise<void>; cancel: () => void } {
    let resolveFn!: () => void;
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const promise = new Promise<void>(resolve => {
      resolveFn = resolve;
    });
    const finish = () => {
      if (finished) return;
      finished = true;
      activeDelays.delete(handle);
      if (timer !== null) clearTimeout(timer);
      resolveFn();
    };
    const handle = { cancel: finish };
    activeDelays.add(handle);
    if (options.sleep) {
      try {
        Promise.resolve(options.sleep(ms)).then(finish, finish);
      } catch {
        finish();
      }
    } else {
      timer = setTimeout(finish, ms);
    }
    return { promise, cancel: finish };
  }

  function notifyWaiters(key: string): void {
    const set = waiters.get(key);
    if (!set) return;
    waiters.delete(key);
    for (const wake of [...set]) wake();
  }

  function waitForTurn(key: string, ms: number): Promise<void> {
    return new Promise<void>(resolve => {
      let done = false;
      let delay: { cancel: () => void } | null = null;
      const wake = () => {
        if (done) return;
        done = true;
        delay?.cancel();
        const set = waiters.get(key);
        if (set) {
          set.delete(wake);
          if (!set.size) waiters.delete(key);
        }
        resolve();
      };
      let set = waiters.get(key);
      if (!set) waiters.set(key, set = new Set());
      set.add(wake);
      const pendingDelay = createDelay(ms);
      delay = { cancel: pendingDelay.cancel };
      void pendingDelay.promise.then(wake);
    });
  }

  async function refreshAgentInfo(paseo: PaseoApi, agentId: string): Promise<RefreshedAgent> {
    const empty: RefreshedAgent = { sessionId: null, activeTurnId: null, activeStartedAt: null };
    try {
      const handle = paseo?.agents?.ref?.(agentId);
      if (!handle || typeof handle.refresh !== "function") return empty;
      const refreshed = await handle.refresh() as {
        agent?: {
          persistence?: { sessionId?: unknown } | null;
          runtimeInfo?: { sessionId?: unknown } | null;
          activeTurn?: { turnId?: unknown; startedAt?: unknown } | null;
        } | null;
      } | null;
      const agent = refreshed?.agent ?? null;
      const persisted = agent?.persistence?.sessionId;
      const runtime = agent?.runtimeInfo?.sessionId;
      const sessionId = typeof persisted === "string" && persisted ? persisted
        : typeof runtime === "string" && runtime ? runtime : null;
      let activeTurnId: string | null = null;
      let activeStartedAt: number | null = null;
      const active = agent?.activeTurn;
      if (active && typeof active === "object") {
        if (typeof active.turnId === "string" && active.turnId) activeTurnId = active.turnId;
        const raw = active.startedAt;
        if (typeof raw === "number" && Number.isFinite(raw)) activeStartedAt = raw;
        else if (typeof raw === "string") {
          const parsed = Date.parse(raw);
          if (Number.isFinite(parsed)) activeStartedAt = parsed;
        }
      }
      return { sessionId, activeTurnId, activeStartedAt };
    } catch {
      return empty;
    }
  }

  function probeSession(sessionId: string): ProbeResult {
    const cached = sessionDbCache.get(sessionId);
    const entries = cached ? [cached] : discoverDatabases(root);
    let readable = 0;
    let failed = 0;
    const hits: { value: number; row: SessionRow; compression: boolean; entry: DatabaseEntry }[] = [];
    for (const entry of entries) {
      const sqlite = loadSqlite();
      if (!sqlite) {
        failed += 1;
        continue;
      }
      let db: DatabaseSync | null = null;
      try {
        db = openReadOnlyDatabase(sqlite, entry.path, openTarget(entry.path));
        openHandles += 1;
        const raw = db.prepare(
          "SELECT output_tokens, started_at, end_reason, parent_session_id FROM sessions WHERE id = ?",
        ).get(sessionId) as Record<string, unknown> | undefined;
        if (!raw) {
          readable += 1;
          continue;
        }
        const value = parseTokenCount(raw.output_tokens);
        if (value === null) {
          failed += 1;
          continue;
        }
        const row: SessionRow = {
          outputTokens: value,
          startedAt: toNumber(raw.started_at) ?? 0,
          endReason: typeof raw.end_reason === "string" ? raw.end_reason : null,
          parentSessionId: typeof raw.parent_session_id === "string" ? raw.parent_session_id : null,
        };
        const compression = isCompressionRow(db, sessionId, row);
        hits.push({ value, row, compression, entry });
        readable += 1;
      } catch {
        failed += 1;
      } finally {
        if (db) {
          try {
            db.close();
          } catch {
            // Already closed; nothing left to release.
          }
          openHandles -= 1;
        }
      }
    }
    if (hits.length > 1) return { status: "ambiguous" };
    if (hits.length === 1) {
      const hit = hits[0]!;
      if (!stopped) sessionDbCache.set(sessionId, hit.entry);
      return { status: "found", ...hit };
    }
    if (failed > 0 || readable === 0) return { status: "unknown", readable, failed };
    return { status: "missing", readable };
  }

  /**
   * A compression continuation is either this row ended with reason `compression`, or a
   * non-subagent, non-tool, non-fork child row whose parent_session_id points at this row.
   */
  function isCompressionRow(db: DatabaseSync, sessionId: string, row: SessionRow): boolean {
    if (row.endReason === "compression") return true;
    try {
      const child = db.prepare(`
        SELECT id FROM sessions
        WHERE parent_session_id = ?
          AND COALESCE(source, '') NOT IN ('subagent', 'tool')
          AND (model_config IS NULL OR (
            json_extract(model_config, '$._branched_from') IS NULL
            AND json_extract(model_config, '$._delegate_from') IS NULL
            AND json_extract(model_config, '$._reset_from') IS NULL
          ))
        LIMIT 1
      `).get(sessionId);
      return !!child;
    } catch {
      return false;
    }
  }

  function baselineFromProbe(probe: ProbeResult): { kind: "known"; value: number; newSession: boolean } | { kind: "unknown" } {
    if (probe.status === "found") return { kind: "known", value: probe.value, newSession: false };
    if (probe.status === "missing") return { kind: "known", value: 0, newSession: true };
    return { kind: "unknown" };
  }

  function detachPending(pending: PendingTurn): void {
    if (pendingTurns.get(pending.key) === pending) pendingTurns.delete(pending.key);
    if (pendingByAgent.get(pending.agentId) === pending) pendingByAgent.delete(pending.agentId);
  }

  function addReading(agentId: string, turnId: string, tokens: number, durationMs: number): void {
    const key = keyOf(agentId, turnId);
    readings.delete(key);
    readings.set(key, { agentId, turnId, tokens, durationMs });
    const forAgent: string[] = [];
    for (const [entryKey, reading] of readings) {
      if (reading.agentId === agentId) forAgent.push(entryKey);
    }
    const excess = forAgent.length - MAX_READINGS_PER_AGENT;
    if (excess > 0) {
      for (const entryKey of forAgent.slice(0, excess)) readings.delete(entryKey);
    }
    while (readings.size > MAX_READINGS_TOTAL) {
      const oldest = readings.keys().next().value;
      if (oldest === undefined) break;
      readings.delete(oldest);
    }
  }

  function resolvePendingReading(pending: PendingTurn, tokens: number | null, durationMs: number): void {
    if (pending.resolved) return;
    pending.resolved = true;
    detachPending(pending);
    if (pending.completed && tokens !== null && tokens > 0 && durationMs > 0) {
      addReading(pending.agentId, pending.turnId, tokens, durationMs);
    }
    notifyWaiters(pending.key);
  }

  function finishPending(pending: PendingTurn, tokens: number, durationMs: number, settledValue: number): void {
    pending.tail.settled = true;
    pending.tail.settledValue = settledValue;
    pending.tail.lastValue = settledValue;
    pending.tail.cancel = null;
    resolvePendingReading(pending, tokens, durationMs);
    releaseLive(pending.live);
  }

  function abandonPending(pending: PendingTurn): void {
    pending.tail.cancel = null;
    resolvePendingReading(pending, null, 0);
    releaseLive(pending.live);
  }

  function snapshot(agentId: string): TurnLedgerTurn[] {
    const turns: TurnLedgerTurn[] = [];
    for (const reading of readings.values()) {
      if (reading.agentId !== agentId) continue;
      turns.push({ turnId: reading.turnId, tokens: reading.tokens, durationMs: reading.durationMs });
    }
    return turns;
  }

  function start(event: TurnStarted, paseo: PaseoApi): void {
    try {
      if (stopped) return;
      const agent = event?.agent;
      const turnId = event?.turnId;
      if (!agent?.id || agent.background || !turnId) return;
      if (!reportsCumulativeUsage(agent.provider)) return;
      const hookAt = now();
      const previousActive = activeByAgent.get(agent.id) ?? null;
      const previousTailRecord = tails.get(agent.id) ?? null;
      const previousTail = previousTailRecord ? {
        sessionId: previousTailRecord.sessionId,
        startBaseline: previousTailRecord.startBaseline,
        settled: previousTailRecord.settled,
        settledValue: previousTailRecord.settledValue,
      } : null;
      if (previousActive) {
        previousActive.obsolete = true;
        activeTurns.delete(previousActive.key);
        releaseLive(previousActive.live);
      }
      const previousPending = pendingByAgent.get(agent.id) ?? null;
      if (previousPending && !previousPending.resolved) {
        previousPending.superseded = true;
        previousPending.cancelDelay?.();
        previousPending.cancelDelay = null;
        if (pendingByAgent.get(agent.id) === previousPending) pendingByAgent.delete(agent.id);
      }
      if (previousTailRecord && previousTailRecord !== previousPending?.tail) {
        previousTailRecord.cancel?.();
        previousTailRecord.cancel = null;
      }
      // Read synchronously first with the last known session id: a slow refresh must not
      // let the first model call land in the ledger before the start baseline is read.
      const rememberedSessionId = rememberedSessions.get(agent.id) ?? null;
      let rememberedProbe: { sessionId: string; probe: ProbeResult; readAt: number } | null = null;
      if (rememberedSessionId) {
        const probe = probeSession(rememberedSessionId);
        rememberedProbe = { sessionId: rememberedSessionId, probe, readAt: now() };
      }
      const key = keyOf(agent.id, turnId);
      const live: LiveTurn = { agentId: agent.id, key, sessionId: null, conflicted: false };
      liveTurns.set(key, live);
      const active: ActiveTurn = {
        key, agentId: agent.id, turnId, startedAt: hookAt,
        startReady: Promise.resolve({ kind: "unknown" }),
        obsolete: false,
        live,
        baseline: null,
      };
      activeTurns.set(key, active);
      activeByAgent.set(agent.id, active);
      active.startReady = (async (): Promise<StartBaseline> => {
        try {
          const info = await refreshAgentInfo(paseo, agent.id);
          if (stopped) {
            if (previousPending) abandonPending(previousPending);
            releaseLive(live);
            return { kind: "unknown" };
          }
          if (active.obsolete) return { kind: "unknown" };
          const sessionId = info.sessionId;
          if (!sessionId) {
            if (previousPending) abandonPending(previousPending);
            return { kind: "unknown" };
          }
          rememberSession(agent.id, sessionId);
          let probe: ProbeResult;
          let baselineReadAt: number;
          if (rememberedProbe && rememberedProbe.sessionId === sessionId) {
            probe = rememberedProbe.probe;
            baselineReadAt = rememberedProbe.readAt;
          } else {
            probe = probeSession(sessionId);
            baselineReadAt = now();
          }
          const baseline = baselineFromProbe(probe);
          const activeMatches = info.activeTurnId === turnId && info.activeStartedAt !== null;
          const referenceAt = activeMatches ? info.activeStartedAt! : hookAt;
          const durationStartAt = activeMatches ? info.activeStartedAt! : hookAt;
          // A baseline read too long after the turn started may already contain the first
          // model call's tokens; no reading is safer than a too-small one.
          if (baseline.kind !== "known" || baselineReadAt - referenceAt > startSkewMs) {
            if (previousPending) abandonPending(previousPending);
            return { kind: "unknown" };
          }
          registerLiveSession(live, sessionId);
          const startValue = baseline.value;
          let recheckPromise: Promise<{ value: number | null }> | null = null;
          const recheck = (): Promise<{ value: number | null }> => {
            if (!recheckPromise) {
              recheckPromise = (async () => {
                const delay = createDelay(backToBackRecheckMs);
                await delay.promise;
                if (stopped) return { value: null };
                const again = probeSession(sessionId);
                if (again.status === "found" && !again.compression) return { value: again.value };
                if (again.status === "missing") return { value: 0 };
                return { value: null };
              })();
            }
            return recheckPromise;
          };
          let trusted = false;
          if (previousPending && !previousPending.resolved) {
            // The new turn's baseline is already handed to this turn; the previous turn
            // resolves in the background from the baseline and a 150 ms re-read.
            await resolvePreviousNextStart(previousPending, { sessionId, value: startValue, newSession: baseline.newSession }, recheck);
          }
          if (live.conflicted) {
            trusted = false;
          } else if (previousActive) {
            // The previous turn never reported its end: this start cannot be proven.
            trusted = false;
          } else if (previousTail && previousTail.sessionId === null) {
            // The previous tail's session and start reading are unknown: nothing proves this start.
            trusted = false;
          } else if (previousTail && previousTail.sessionId === sessionId) {
            if (previousTail.settled) {
              if (previousTail.settledValue !== null && startValue === previousTail.settledValue) {
                trusted = true;
              } else {
                trusted = (await recheck()).value === startValue;
              }
            } else if (previousTail.startBaseline !== null && startValue > previousTail.startBaseline) {
              trusted = (await recheck()).value === startValue;
            }
          } else {
            trusted = (await recheck()).value === startValue;
          }
          if (stopped) {
            if (previousPending) abandonPending(previousPending);
            releaseLive(live);
            return { kind: "unknown" };
          }
          const result: StartBaseline = {
            kind: "known", sessionId, value: startValue,
            newSession: baseline.newSession, durationStartAt, trusted,
          };
          active.baseline = result;
          return result;
        } catch {
          if (previousPending) abandonPending(previousPending);
          return { kind: "unknown" };
        }
      })();
      active.startReady.catch(() => { /* A failed read yields no reading for this turn. */ });
    } catch {
      // A ledger failure must never reach the host hook call frame.
    }
  }

  function end(event: TurnEnded, paseo: PaseoApi): void {
    try {
      if (stopped) return;
      const agent = event?.agent;
      const turnId = event?.turnId;
      const outcome = event?.outcome;
      if (!agent?.id || agent.background || !turnId) return;
      if (!reportsCumulativeUsage(agent.provider)) return;
      if (!outcome) return;
      const endedAt = now();
      const key = keyOf(agent.id, turnId);
      const active = activeTurns.get(key)
        ?? (activeByAgent.get(agent.id)?.turnId === turnId ? activeByAgent.get(agent.id) : undefined);
      if (!active || active.agentId !== agent.id) return;
      activeTurns.delete(key);
      if (activeByAgent.get(agent.id) === active) activeByAgent.delete(agent.id);
      const completed = outcome.kind === "completed";
      if (!completed) {
        // Failed and canceled turns have no reading; release any RPC waiting on this turn.
        notifyWaiters(key);
      }
      const tail: TurnTail = {
        agentId: agent.id, sessionId: null, startBaseline: null, lastValue: null,
        settled: false, settledValue: null, cancel: null,
      };
      const pending: PendingTurn = {
        key, agentId: agent.id, turnId,
        startedAt: active.startedAt, endedAt, completed,
        sessionId: null, startBaseline: null, newSession: false,
        lastValue: null, superseded: false, resolved: false, cancelled: false,
        cancelDelay: null,
        startReady: active.startReady, live: active.live, tail,
      };
      if (active.baseline && active.baseline.kind === "known") {
        const baselineValue = active.baseline.trusted ? active.baseline.value : null;
        tail.sessionId = active.baseline.sessionId;
        tail.startBaseline = baselineValue;
        pending.sessionId = active.baseline.sessionId;
        pending.startBaseline = baselineValue;
        pending.newSession = active.baseline.newSession;
        pending.startedAt = active.baseline.durationStartAt;
      }
      storeTail(tail);
      tail.cancel = () => {
        pending.cancelled = true;
        pending.cancelDelay?.();
        pending.cancelDelay = null;
      };
      if (completed) {
        pendingTurns.set(key, pending);
        pendingByAgent.set(agent.id, pending);
      }
      void settleTurn(active, pending, paseo).catch(() => {
        abandonPending(pending);
      });
    } catch {
      // A ledger failure must never reach the host hook call frame.
    }
  }

  async function settleTurn(active: ActiveTurn, pending: PendingTurn, paseo: PaseoApi): Promise<void> {
    const baseline = await active.startReady;
    if (stopped) return;
    if (baseline.kind === "known") {
      pending.sessionId = baseline.sessionId;
      pending.startBaseline = baseline.trusted ? baseline.value : null;
      pending.newSession = baseline.newSession;
      pending.startedAt = baseline.durationStartAt;
      pending.tail.sessionId = baseline.sessionId;
      pending.tail.startBaseline = pending.startBaseline;
      registerLiveSession(pending.live, baseline.sessionId);
    }
    if (pending.superseded) return;
    if (pending.cancelled) {
      abandonPending(pending);
      return;
    }
    const endInfo = await refreshAgentInfo(paseo, pending.agentId);
    if (stopped) return;
    if (pending.superseded) return;
    if (pending.cancelled) {
      abandonPending(pending);
      return;
    }
    const endSessionId = endInfo.sessionId;
    if (endSessionId) rememberSession(pending.agentId, endSessionId);
    if (baseline.kind === "known") {
      if (!endSessionId || endSessionId !== baseline.sessionId) {
        abandonPending(pending);
        return;
      }
    } else if (endSessionId) {
      pending.sessionId = endSessionId;
      pending.tail.sessionId = endSessionId;
      registerLiveSession(pending.live, endSessionId);
    }
    if (!pending.sessionId) {
      abandonPending(pending);
      return;
    }
    const yieldsReading = pending.completed && pending.startBaseline !== null && !pending.live.conflicted;
    if (pending.completed && !yieldsReading) resolvePendingReading(pending, null, 0);
    let previousValue: number | null = null;
    for (;;) {
      if (stopped) return;
      if (pending.superseded) return;
      if (pending.cancelled) {
        abandonPending(pending);
        return;
      }
      let sawFound = false;
      let stable = false;
      const probe = probeSession(pending.sessionId);
      if (probe.status === "missing" && pending.completed && pending.newSession) {
        // A new conversation's row may not have been written yet; wait for it.
        previousValue = null;
      } else if (probe.status !== "found" || probe.compression) {
        abandonPending(pending);
        return;
      } else {
        sawFound = true;
        const value = probe.value;
        stable = previousValue !== null && value === previousValue;
        pending.lastValue = value;
        pending.tail.lastValue = value;
        const aboveStart = pending.startBaseline !== null && value > pending.startBaseline;
        if (stable && aboveStart) {
          pending.tail.settled = true;
          pending.tail.settledValue = value;
          if (yieldsReading && !pending.live.conflicted) {
            finishPending(pending, value - pending.startBaseline!, pending.endedAt - pending.startedAt, value);
          } else {
            abandonPending(pending);
          }
          return;
        }
        previousValue = value;
      }
      const elapsed = now() - pending.endedAt;
      if (elapsed >= settleMaxWaitMs) {
        if (sawFound && stable) {
          // The window ran out with the reading unchanged: the turn really wrote nothing.
          pending.tail.settled = true;
          pending.tail.settledValue = pending.lastValue;
        }
        abandonPending(pending);
        return;
      }
      const remaining = settleMaxWaitMs - elapsed;
      const delay = createDelay(Math.min(pollIntervalMs, remaining));
      pending.cancelDelay = delay.cancel;
      await delay.promise;
      pending.cancelDelay = null;
    }
  }

  /**
   * The next turn started before the previous end settled. The previous turn finishes only
   * when the next start baseline (or a re-read 150 ms later) equals its last value, is the
   * same session and is above the previous start baseline; otherwise it stays empty.
   */
  async function resolvePreviousNextStart(
    previous: PendingTurn,
    next: { sessionId: string; value: number; newSession: boolean },
    recheck: () => Promise<{ value: number | null }>,
  ): Promise<void> {
    try {
      if (previous.resolved) return;
      if (previous.sessionId === null) {
        const prevBaseline = await previous.startReady;
        if (stopped || previous.resolved) return;
        if (prevBaseline.kind !== "known") {
          abandonPending(previous);
          return;
        }
        previous.sessionId = prevBaseline.sessionId;
        previous.startBaseline = prevBaseline.trusted ? prevBaseline.value : null;
        previous.newSession = prevBaseline.newSession;
        previous.startedAt = prevBaseline.durationStartAt;
        previous.tail.sessionId = prevBaseline.sessionId;
        previous.tail.startBaseline = previous.startBaseline;
      }
      if (previous.sessionId === null || previous.startBaseline === null || previous.live.conflicted) {
        abandonPending(previous);
        return;
      }
      const value = next.value;
      const sameSession = previous.sessionId === next.sessionId;
      if (!stopped && sameSession && previous.lastValue !== null && value === previous.lastValue
        && value > previous.startBaseline) {
        finishPending(previous, value - previous.startBaseline,
          previous.endedAt - previous.startedAt, value);
        return;
      }
      if (stopped || !sameSession || next.newSession) {
        abandonPending(previous);
        return;
      }
      const again = await recheck();
      if (stopped || previous.resolved) return;
      if (!previous.live.conflicted && again.value !== null && again.value === value
        && value > previous.startBaseline) {
        finishPending(previous, value - previous.startBaseline,
          previous.endedAt - previous.startedAt, value);
      } else {
        abandonPending(previous);
      }
    } catch {
      abandonPending(previous);
    }
  }

  async function read(input: { agentId: string; waitTurnId?: string }): Promise<{ turns: TurnLedgerTurn[] }> {
    if (stopped) return { turns: [] };
    if (input.waitTurnId) {
      const key = keyOf(input.agentId, input.waitTurnId);
      if (activeTurns.has(key) || pendingTurns.has(key)) {
        await waitForTurn(key, rpcWaitMs);
      }
    }
    if (stopped) return { turns: [] };
    return { turns: snapshot(input.agentId) };
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    for (const pending of pendingTurns.values()) {
      pending.superseded = true;
      pending.resolved = true;
      pending.cancelDelay?.();
      pending.cancelDelay = null;
    }
    pendingTurns.clear();
    pendingByAgent.clear();
    activeTurns.clear();
    activeByAgent.clear();
    for (const tail of tails.values()) {
      tail.cancel?.();
      tail.cancel = null;
    }
    tails.clear();
    liveTurns.clear();
    sessionDbCache.clear();
    rememberedSessions.clear();
    readings.clear();
    for (const key of [...waiters.keys()]) notifyWaiters(key);
    waiters.clear();
    for (const handle of [...activeDelays]) handle.cancel();
    activeDelays.clear();
  }

  return {
    start,
    end,
    read,
    stop,
    /** Test hooks. */
    pendingDelaysForTests: () => activeDelays.size,
    pendingWaitersForTests: () => waiters.size + pendingTurns.size,
    tailStateForTests: () => ({ tails: tails.size, liveTurns: liveTurns.size }),
  };
}

export type TurnLedger = ReturnType<typeof createTurnLedger>;

/** Register the turn-ledger read RPC; additive, like the other read-only surfaces. */
export function registerTurnLedgerRpc(
  server: Pick<PluginServerContext, "handle">,
  ledger: Pick<TurnLedger, "read">,
): boolean {
  if (!server || typeof server.handle !== "function") return false;
  try {
    server.handle(turnLedgerRpc, async (rawInput) => {
      const parsed = turnLedgerInputSchema.safeParse(rawInput);
      if (!parsed.success) throw new Error("Invalid turn ledger request");
      return ledger.read(parsed.data);
    });
    return true;
  } catch {
    return false;
  }
}
