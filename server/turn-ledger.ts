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

/** Interval between ledger reads while a completed turn is being verified. */
export const SETTLE_POLL_MS = 400;
/** Longest wait after a turn end for its ledger reading to match the reported usage. */
export const SETTLE_MAX_WAIT_MS = 8_000;
/** Longest an RPC waits for a named turn that is still running or verifying. */
export const RPC_WAIT_MS = 10_000;
/** Window around a turn start in which an unverified or other-agent turn blocks it. */
export const UNVERIFIED_WINDOW_MS = 8_000;
const MAX_READINGS_PER_AGENT = 50;
const MAX_READINGS_TOTAL = 500;
const MAX_REMEMBERED_SESSIONS = 500;
const MAX_REFS = 500;
const MAX_SESSION_ACTIVITY = 500;
const MAX_AGENTS_PER_SESSION = 50;

export interface TurnLedgerOptions {
  /** Hermes root; defaults to `<home>/.hermes` like the history reader. */
  root?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void> | void;
  pollIntervalMs?: number;
  settleMaxWaitMs?: number;
  rpcWaitMs?: number;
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

interface RefRecord {
  sessionId: string;
  ledger: number;
  usage: number;
}

interface RefreshedAgent {
  sessionId: string | null;
  outputTokens: number | null;
  activeTurnId: string | null;
  activeStartedAt: number | null;
}

interface StartOutcome {
  sessionId: string;
  baseline: number;
  newSession: boolean;
  m0: number | null;
  durationStartAt: number;
}

interface ActiveTurn {
  key: string | null;
  agentId: string;
  turnId: string | null;
  startedAt: number;
  displayEligible: boolean;
  startReady: Promise<StartOutcome | null>;
  obsolete: boolean;
  sessionId: string | null;
  endedAt: number | null;
}

interface PendingTurn {
  key: string;
  agentId: string;
  turnId: string;
  resolved: boolean;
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
 * The Hermes in-memory usage counter resets when the agent is rebuilt, so a turn's count
 * cannot be taken from that counter alone. The session ledger (`sessions.output_tokens`)
 * keeps accumulating across rebuilds. A finished turn is stored only when the ledger
 * difference and the usage reported by Hermes agree:
 *
 * - clean state (no unverified turn since the last stored reference): the difference from
 *   `max(B, ref.L)` matches the usage delta against the reference, or a rebuilt/first turn
 *   matches its own cumulative usage;
 * - after an unverified turn ended at least 8 s before this turn started: the difference
 *   from `max(B, ref.L)` matches the reference delta, the cumulative usage (rebuild) or
 *   the usage delta from this turn's start.
 *
 * Any mismatch leaves the turn empty and records its end as unverified. Turns sharing one
 * session id with another agent are left empty when the other agent was active around this
 * turn. Background and turn-id-less turns verify and update the reference the same way but
 * never store a reading. Nothing here throws into the host.
 */
export function createTurnLedger(options: TurnLedgerOptions = {}) {
  const root = options.root ?? join(homedir(), ".hermes");
  const now = options.now ?? Date.now;
  const pollIntervalMs = options.pollIntervalMs ?? SETTLE_POLL_MS;
  const settleMaxWaitMs = options.settleMaxWaitMs ?? SETTLE_MAX_WAIT_MS;
  const rpcWaitMs = options.rpcWaitMs ?? RPC_WAIT_MS;
  const loadedAt = now();

  const readings = new Map<string, Reading>();
  const activeTurns = new Map<string, ActiveTurn>();
  const activeByAgent = new Map<string, ActiveTurn>();
  const pendingTurns = new Map<string, PendingTurn>();
  const waiters = new Map<string, Set<() => void>>();
  const sessionDbCache = new Map<string, DatabaseEntry>();
  const rememberedSessions = new Map<string, string>();
  const refs = new Map<string, RefRecord>();
  const lastUnverifiedEnd = new Map<string, number>();
  const sessionActivity = new Map<string, Map<string, number>>();
  const verifyChain = new Map<string, Promise<void>>();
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

  function storeRef(agentId: string, ref: RefRecord): void {
    refs.delete(agentId);
    refs.set(agentId, ref);
    while (refs.size > MAX_REFS) {
      const oldest = refs.keys().next().value;
      if (oldest === undefined) break;
      refs.delete(oldest);
    }
  }

  function markUnverified(agentId: string, at: number): void {
    const existing = lastUnverifiedEnd.get(agentId);
    const next = existing !== undefined && existing > at ? existing : at;
    lastUnverifiedEnd.delete(agentId);
    lastUnverifiedEnd.set(agentId, next);
    while (lastUnverifiedEnd.size > MAX_REFS) {
      const oldest = lastUnverifiedEnd.keys().next().value;
      if (oldest === undefined) break;
      lastUnverifiedEnd.delete(oldest);
    }
  }

  function clearUnverifiedUpTo(agentId: string, at: number): void {
    const existing = lastUnverifiedEnd.get(agentId);
    if (existing !== undefined && existing <= at) lastUnverifiedEnd.delete(agentId);
  }

  function recordSessionActivity(sessionId: string | null, agentId: string, at: number): void {
    if (!sessionId) return;
    let agents = sessionActivity.get(sessionId);
    if (!agents) {
      agents = new Map();
      sessionActivity.set(sessionId, agents);
    } else {
      sessionActivity.delete(sessionId);
      sessionActivity.set(sessionId, agents);
    }
    const previous = agents.get(agentId);
    agents.delete(agentId);
    agents.set(agentId, previous !== undefined && previous > at ? previous : at);
    while (agents.size > MAX_AGENTS_PER_SESSION) {
      const oldest = agents.keys().next().value;
      if (oldest === undefined) break;
      agents.delete(oldest);
    }
    while (sessionActivity.size > MAX_SESSION_ACTIVITY) {
      const oldest = sessionActivity.keys().next().value;
      if (oldest === undefined) break;
      sessionActivity.delete(oldest);
    }
  }

  /** Any other agent's start or end on this session in the 8 s before this turn. */
  function otherAgentActive(sessionId: string, agentId: string, startedAt: number): boolean {
    const agents = sessionActivity.get(sessionId);
    if (!agents) return false;
    const threshold = startedAt - UNVERIFIED_WINDOW_MS;
    for (const [otherId, at] of agents) {
      if (otherId === agentId) continue;
      if (at >= threshold) return true;
    }
    return false;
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
    const empty: RefreshedAgent = { sessionId: null, outputTokens: null, activeTurnId: null, activeStartedAt: null };
    try {
      const handle = paseo?.agents?.ref?.(agentId);
      if (!handle || typeof handle.refresh !== "function") return empty;
      const refreshed = await handle.refresh() as {
        agent?: {
          persistence?: { sessionId?: unknown } | null;
          runtimeInfo?: { sessionId?: unknown } | null;
          activeTurn?: { turnId?: unknown; startedAt?: unknown } | null;
          lastUsage?: { outputTokens?: unknown } | null;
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
      const usage = agent?.lastUsage;
      const outputTokens = usage && typeof usage === "object"
        ? parseTokenCount((usage as { outputTokens?: unknown }).outputTokens)
        : null;
      return { sessionId, outputTokens, activeTurnId, activeStartedAt };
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

  function snapshot(agentId: string): TurnLedgerTurn[] {
    const turns: TurnLedgerTurn[] = [];
    for (const reading of readings.values()) {
      if (reading.agentId !== agentId) continue;
      turns.push({ turnId: reading.turnId, tokens: reading.tokens, durationMs: reading.durationMs });
    }
    return turns;
  }

  function finishTurn(
    active: ActiveTurn,
    pending: PendingTurn | null,
    reading: { tokens: number; durationMs: number } | null,
  ): void {
    if (!pending || pending.resolved) return;
    pending.resolved = true;
    if (pendingTurns.get(pending.key) === pending) pendingTurns.delete(pending.key);
    if (reading && active.displayEligible && active.turnId) {
      addReading(active.agentId, active.turnId, reading.tokens, reading.durationMs);
    }
    notifyWaiters(pending.key);
  }

  function start(event: TurnStarted, paseo: PaseoApi): void {
    try {
      if (stopped) return;
      const agent = event?.agent;
      const turnId = event?.turnId ?? null;
      if (!agent?.id) return;
      if (!reportsCumulativeUsage(agent.provider)) return;
      const hookAt = now();
      const previousActive = activeByAgent.get(agent.id) ?? null;
      if (previousActive) {
        // A turn that started but never reported its end is unverified from this start on.
        previousActive.obsolete = true;
        if (previousActive.key) {
          activeTurns.delete(previousActive.key);
          notifyWaiters(previousActive.key);
        }
        if (activeByAgent.get(agent.id) === previousActive) activeByAgent.delete(agent.id);
        markUnverified(agent.id, hookAt);
      }
      // Read synchronously first with the last known session id: a slow refresh must not
      // let the first model call land in the ledger before the start baseline is read.
      const rememberedSessionId = rememberedSessions.get(agent.id) ?? null;
      let rememberedProbe: { sessionId: string; probe: ProbeResult; readAt: number } | null = null;
      if (rememberedSessionId) {
        recordSessionActivity(rememberedSessionId, agent.id, hookAt);
        const probe = probeSession(rememberedSessionId);
        rememberedProbe = { sessionId: rememberedSessionId, probe, readAt: now() };
      }
      const key = turnId !== null ? keyOf(agent.id, turnId) : null;
      const active: ActiveTurn = {
        key, agentId: agent.id, turnId, startedAt: hookAt,
        displayEligible: turnId !== null && agent.background !== true,
        startReady: Promise.resolve(null),
        obsolete: false,
        sessionId: null,
        endedAt: null,
      };
      if (key) activeTurns.set(key, active);
      activeByAgent.set(agent.id, active);
      active.startReady = (async (): Promise<StartOutcome | null> => {
        try {
          const info = await refreshAgentInfo(paseo, agent.id);
          if (stopped) return null;
          if (active.obsolete) return null;
          const sessionId = info.sessionId;
          if (!sessionId) return null;
          rememberSession(agent.id, sessionId);
          active.sessionId = sessionId;
          recordSessionActivity(sessionId, agent.id, hookAt);
          if (active.endedAt !== null) recordSessionActivity(sessionId, agent.id, active.endedAt);
          let probe: ProbeResult;
          if (rememberedProbe && rememberedProbe.sessionId === sessionId) {
            probe = rememberedProbe.probe;
          } else {
            probe = probeSession(sessionId);
          }
          const baseline = baselineFromProbe(probe);
          if (baseline.kind !== "known") return null;
          const activeMatches = turnId !== null && info.activeTurnId === turnId && info.activeStartedAt !== null;
          const durationStartAt = activeMatches ? info.activeStartedAt! : hookAt;
          return {
            sessionId,
            baseline: baseline.value,
            newSession: baseline.newSession,
            m0: info.outputTokens,
            durationStartAt,
          };
        } catch {
          return null;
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
      const turnId = event?.turnId ?? null;
      const outcome = event?.outcome;
      if (!agent?.id) return;
      if (!reportsCumulativeUsage(agent.provider)) return;
      if (!outcome) return;
      const endedAt = now();
      let active: ActiveTurn | undefined;
      if (turnId !== null) {
        const candidate = activeTurns.get(keyOf(agent.id, turnId));
        if (candidate && candidate.agentId === agent.id) active = candidate;
      }
      if (!active) {
        const byAgent = activeByAgent.get(agent.id);
        if (byAgent && byAgent.agentId === agent.id && byAgent.turnId === turnId) active = byAgent;
      }
      if (!active || active.agentId !== agent.id) return;
      if (active.key) activeTurns.delete(active.key);
      if (activeByAgent.get(agent.id) === active) activeByAgent.delete(agent.id);
      active.endedAt = endedAt;
      const knownSession = active.sessionId ?? rememberedSessions.get(agent.id) ?? null;
      if (knownSession) recordSessionActivity(knownSession, agent.id, endedAt);
      const endInfoPromise = refreshAgentInfo(paseo, agent.id);
      if (outcome.kind !== "completed") {
        // Failed and canceled turns have no reading; release any RPC waiting on this turn.
        if (active.key) notifyWaiters(active.key);
        markUnverified(agent.id, endedAt);
        return;
      }
      let pending: PendingTurn | null = null;
      if (active.key && active.turnId) {
        pending = { key: active.key, agentId: agent.id, turnId: active.turnId, resolved: false };
        pendingTurns.set(active.key, pending);
      }
      const previous = verifyChain.get(agent.id) ?? Promise.resolve();
      const task = previous.then(async () => {
        try {
          await verifyCompleted(active, endInfoPromise, pending);
        } catch {
          markUnverified(agent.id, endedAt);
          finishTurn(active, pending, null);
        }
      });
      verifyChain.set(agent.id, task);
      void task.finally(() => {
        if (verifyChain.get(agent.id) === task) verifyChain.delete(agent.id);
      });
    } catch {
      // A ledger failure must never reach the host hook call frame.
    }
  }

  interface UnverifiedState {
    dirty: boolean;
    unverifiedAt: number | null;
  }

  function unverifiedState(active: ActiveTurn, start: StartOutcome): UnverifiedState {
    const ref = refs.get(active.agentId) ?? null;
    const raw = lastUnverifiedEnd.get(active.agentId);
    let unverifiedAt: number | null = null;
    if (raw !== undefined) {
      if (raw <= active.startedAt) unverifiedAt = raw;
    } else if (!ref && !start.newSession) {
      // The plugin was just loaded and no reference exists yet: an old session's first
      // turn within 8 s of load stays empty; a brand-new session is exempt.
      unverifiedAt = loadedAt;
    }
    return { dirty: unverifiedAt !== null, unverifiedAt };
  }

  function evaluateTurn(
    active: ActiveTurn,
    start: StartOutcome,
    ledgerValue: number,
    m1: number,
  ): { kind: "match"; tokens: number } | { kind: "recover" } | { kind: "wait" } {
    const ref = refs.get(active.agentId) ?? null;
    const sameRef = ref && ref.sessionId === start.sessionId ? ref : null;
    const state = unverifiedState(active, start);
    if (state.dirty) {
      if (active.startedAt - state.unverifiedAt! < UNVERIFIED_WINDOW_MS) {
        // A recent unverified turn may still owe tokens to the ledger. Do not store a
        // reading from this turn's B; wait until the ledger total catches up with the
        // usage total so the reference can be re-established for the next turn. These
        // recovery conditions only re-baseline; they never produce a reading.
        if (sameRef && ledgerValue - sameRef.ledger === m1 - sameRef.usage) return { kind: "recover" };
        const delta = ledgerValue - start.baseline;
        if (delta > 0 && start.m0 !== null && delta === m1 - start.m0) return { kind: "recover" };
        if (delta > 0 && delta === m1) return { kind: "recover" };
        return { kind: "wait" };
      }
      const S = sameRef ? Math.max(start.baseline, sameRef.ledger) : start.baseline;
      const W = ledgerValue - S;
      if (W <= 0) return { kind: "wait" };
      if (sameRef && ledgerValue - sameRef.ledger === m1 - sameRef.usage) return { kind: "match", tokens: W };
      if (W === m1) return { kind: "match", tokens: W };
      if (start.m0 !== null && W === m1 - start.m0) return { kind: "match", tokens: W };
      return { kind: "wait" };
    }
    const S = sameRef ? Math.max(start.baseline, sameRef.ledger) : start.baseline;
    const W = ledgerValue - S;
    if (W <= 0) return { kind: "wait" };
    if (sameRef && W + (S - sameRef.ledger) === m1 - sameRef.usage) return { kind: "match", tokens: W };
    if (W === m1 && (!sameRef || m1 < sameRef.usage || start.baseline >= sameRef.ledger)) {
      return { kind: "match", tokens: W };
    }
    return { kind: "wait" };
  }

  async function verifyCompleted(
    active: ActiveTurn,
    endInfoPromise: Promise<RefreshedAgent>,
    pending: PendingTurn | null,
  ): Promise<void> {
    const startedAt = active.startedAt;
    const endedAt = active.endedAt ?? now();
    const fail = () => {
      markUnverified(active.agentId, endedAt);
      finishTurn(active, pending, null);
    };
    const start = await active.startReady;
    const endInfo = await endInfoPromise;
    if (stopped) {
      finishTurn(active, pending, null);
      return;
    }
    if (!start) {
      fail();
      return;
    }
    const sessionId = start.sessionId;
    const endSessionId = endInfo.sessionId;
    if (endSessionId) rememberSession(active.agentId, endSessionId);
    if (!endSessionId || endSessionId !== sessionId) {
      fail();
      return;
    }
    const m1 = endInfo.outputTokens;
    if (m1 === null) {
      fail();
      return;
    }
    const initialUnverified = unverifiedState(active, start);
    if (initialUnverified.dirty && startedAt - initialUnverified.unverifiedAt! < UNVERIFIED_WINDOW_MS) {
      // This turn stays empty, but its RPC waiter is released now; the verification keeps
      // polling so a catch-up can re-establish the reference for the next turn.
      finishTurn(active, pending, null);
    }
    for (;;) {
      if (stopped) {
        finishTurn(active, pending, null);
        return;
      }
      if (otherAgentActive(sessionId, active.agentId, startedAt)) {
        fail();
        return;
      }
      const probe = probeSession(sessionId);
      if (probe.status === "missing" && start.newSession) {
        // A new conversation's row may not have been written yet; keep waiting for it.
      } else if (probe.status === "found" && !probe.compression) {
        const ledgerValue = probe.value;
        const verdict = evaluateTurn(active, start, ledgerValue, m1);
        if (verdict.kind === "match") {
          storeRef(active.agentId, { sessionId, ledger: ledgerValue, usage: m1 });
          clearUnverifiedUpTo(active.agentId, endedAt);
          const durationMs = endedAt - start.durationStartAt;
          const reading = active.displayEligible && active.turnId && verdict.tokens > 0 && durationMs > 0
            ? { tokens: verdict.tokens, durationMs }
            : null;
          finishTurn(active, pending, reading);
          return;
        }
        if (verdict.kind === "recover") {
          // Every token has reached the ledger; the turn still stores no reading (B may
          // predate the old tail), but the next turn starts from a clean reference.
          storeRef(active.agentId, { sessionId, ledger: ledgerValue, usage: m1 });
          clearUnverifiedUpTo(active.agentId, endedAt);
          finishTurn(active, pending, null);
          return;
        }
      } else {
        fail();
        return;
      }
      const elapsed = now() - endedAt;
      if (elapsed >= settleMaxWaitMs) {
        fail();
        return;
      }
      const remaining = settleMaxWaitMs - elapsed;
      const delay = createDelay(Math.min(pollIntervalMs, remaining));
      await delay.promise;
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
      pending.resolved = true;
    }
    pendingTurns.clear();
    activeTurns.clear();
    activeByAgent.clear();
    verifyChain.clear();
    refs.clear();
    lastUnverifiedEnd.clear();
    sessionActivity.clear();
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
    stateForTests: () => ({
      refs: refs.size,
      unverified: lastUnverifiedEnd.size,
      sessions: sessionActivity.size,
      pending: pendingTurns.size,
    }),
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
