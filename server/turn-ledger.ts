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
/** Most `user`/`assistant` rows counted after a baseline before the evidence is refused. */
const MAX_EVIDENCE_MESSAGES = 1000;
/** Most baseline `user`/`assistant` rows inspected to split off rows written after a stop. */
const BASELINE_TAIL_ROWS = 20;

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

/** Why a turn ended unverified; only a canceled or failed turn may be allowed through later. */
type UnverifiedReason = "stopped" | "other";

interface UnverifiedMark {
  at: number;
  reason: UnverifiedReason;
}

/** How the session's `session_model_usage` table answers the MoA question. */
type MoaUsage = "no" | "yes" | "missing" | "error";

/** One session message row read at a baseline, as the stopped-turn proof sees it. */
interface BaselineMessage {
  role: "user" | "assistant";
  /** Row timestamp in seconds; null when the value is not a number. */
  timestamp: number | null;
  /** Raw `finish_reason` when it is a string; null otherwise. */
  finishReason: string | null;
}

/** Extra readings taken in the same read transaction as the session row. */
interface ProbeEvidence {
  /** `sessions.api_call_count`; null when the column is missing, unreadable or not a number. */
  apiCallCount: number | null;
  /** Highest `messages.id` for this session; null when the table is missing or unreadable. */
  messagesMaxId: number | null;
  /**
   * `user`/`assistant` rows written after a baseline id, in id order; null when unreadable.
   * `assistantsNormal` is true only when every assistant row has the shape of a normal model
   * reply (see `isNormalAssistantRow`).
   */
  messagesAfter: {
    users: number;
    assistants: number;
    assistantsBeforeFirstUser: number;
    assistantsNormal: boolean;
  } | null;
  /**
   * Up to the last 20 `user`/`assistant` rows in the session at the baseline, newest
   * first: role, timestamp in seconds (null when not a number) and finish reason. Null
   * when the rows could not be read (missing column or query error).
   */
  recentMessages: BaselineMessage[] | null;
  moaUsage: MoaUsage;
}

type EvidenceRequest = "baseline" | { afterMessagesId: number; startedAt: number };

interface StartEvidence {
  apiCallCount: number;
  messagesMaxId: number;
  moaUsage: MoaUsage;
  recentMessages: BaselineMessage[] | null;
}

type ProbeResult =
  | {
    status: "found";
    value: number;
    row: SessionRow;
    compression: boolean;
    entry: DatabaseEntry;
    evidence: ProbeEvidence | null;
  }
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
  /** Baseline for the stopped-turn proof; null when the store cannot supply it. */
  evidence: StartEvidence | null;
  /** True only when the baseline was read synchronously inside the start hook. */
  atHook: boolean;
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
 * Whether one `messages` assistant row has the shape of a normal model reply: a finish
 * reason of `stop` or `tool_calls`, no display kind, an active and uncompacted row that is
 * not a compressed summary, and a numeric timestamp (seconds) that is not before the turn
 * started. Any other assistant row after a baseline makes that turn unprovable.
 */
function isNormalAssistantRow(
  row: {
    finish_reason?: unknown;
    display_kind?: unknown;
    _compressed_summary?: unknown;
    compacted?: unknown;
    active?: unknown;
    timestamp?: unknown;
  },
  startedAt: number,
): boolean {
  const finish = row.finish_reason;
  if (finish !== "stop" && finish !== "tool_calls") return false;
  const displayKind = row.display_kind;
  if (displayKind !== null && displayKind !== undefined && displayKind !== "") return false;
  if (toNumber(row._compressed_summary) !== 0) return false;
  if (toNumber(row.compacted) !== 0) return false;
  if (toNumber(row.active) !== 1) return false;
  const timestamp = toNumber(row.timestamp);
  if (timestamp === null) return false;
  return timestamp * 1000 >= startedAt;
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
 * - within 8 s of a turn that ended canceled or failed, and only then: the ledger difference
 *   from this turn's own baseline is stored when the totals still reconcile against the
 *   same-session reference AND Hermes's own bookkeeping shows only this turn in between —
 *   exactly one opening user message (either one written after the baseline with no
 *   assistant row ahead of it, or the newest row of a baseline tail that holds one user row,
 *   where rows stamped before the stopped turn ended bound that tail), a matching
 *   `sessions.api_call_count` increment per assistant row, no MoA usage on the session, and
 *   every assistant row after the baseline shaped like a normal reply (`finish_reason`
 *   `stop` or `tool_calls`, no `display_kind`, not a compressed summary, active, not
 *   compacted, timestamp not before the turn start). Any other assistant row keeps the turn
 *   empty.
 *
 * Any mismatch leaves the turn empty and records its end as unverified (carrying why it is
 * unverified; when reasons stack the strictest one wins, and only a canceled/failed turn
 * may ever be allowed through). Turns sharing one session id with another agent are left
 * empty when the other agent was active around this turn. Background and turn-id-less
 * turns verify and update the reference the same way but never store a reading. Nothing
 * here throws into the host.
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
  const lastUnverifiedEnd = new Map<string, UnverifiedMark>();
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

  function markUnverified(agentId: string, at: number, reason: UnverifiedReason): void {
    const existing = lastUnverifiedEnd.get(agentId);
    const nextAt = existing !== undefined && existing.at > at ? existing.at : at;
    // Stacked reasons take the strictest one: anything beyond a stopped turn blocks the allowance.
    const nextReason: UnverifiedReason = existing === undefined
      ? reason
      : existing.reason === "stopped" && reason === "stopped" ? "stopped" : "other";
    lastUnverifiedEnd.delete(agentId);
    lastUnverifiedEnd.set(agentId, { at: nextAt, reason: nextReason });
    while (lastUnverifiedEnd.size > MAX_REFS) {
      const oldest = lastUnverifiedEnd.keys().next().value;
      if (oldest === undefined) break;
      lastUnverifiedEnd.delete(oldest);
    }
  }

  function clearUnverifiedUpTo(agentId: string, at: number): void {
    const existing = lastUnverifiedEnd.get(agentId);
    if (existing !== undefined && existing.at <= at) lastUnverifiedEnd.delete(agentId);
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

  function probeSession(sessionId: string, evidenceRequest?: EvidenceRequest): ProbeResult {
    const cached = sessionDbCache.get(sessionId);
    const entries = cached ? [cached] : discoverDatabases(root);
    let readable = 0;
    let failed = 0;
    const hits: {
      value: number;
      row: SessionRow;
      compression: boolean;
      entry: DatabaseEntry;
      evidence: ProbeEvidence | null;
    }[] = [];
    for (const entry of entries) {
      const sqlite = loadSqlite();
      if (!sqlite) {
        failed += 1;
        continue;
      }
      let db: DatabaseSync | null = null;
      let readTransaction = false;
      try {
        db = openReadOnlyDatabase(sqlite, entry.path, openTarget(entry.path));
        openHandles += 1;
        if (evidenceRequest) {
          // One read transaction keeps the session row, the call count and the message rows
          // on the same snapshot; separate statements could straddle a commit.
          try {
            db.exec("BEGIN");
            readTransaction = true;
          } catch {
            // Without the transaction the extra readings are not trustworthy; the base read goes on.
          }
        }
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
        const evidence = evidenceRequest && readTransaction
          ? readEvidence(db, sessionId, evidenceRequest)
          : null;
        const compression = isCompressionRow(db, sessionId, row);
        hits.push({ value, row, compression, entry, evidence });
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
   * Extra readings for the stopped-turn proof, taken on the caller's open connection inside
   * its read transaction. A field that cannot be read stays null (the MoA question answers
   * `error`): such a store proves nothing and the old behavior carries on.
   */
  function readEvidence(db: DatabaseSync, sessionId: string, request: EvidenceRequest): ProbeEvidence {
    const evidence: ProbeEvidence = {
      apiCallCount: null,
      messagesMaxId: null,
      messagesAfter: null,
      recentMessages: null,
      moaUsage: "error",
    };
    try {
      const raw = db.prepare("SELECT api_call_count FROM sessions WHERE id = ?").get(sessionId) as
        { api_call_count?: unknown } | undefined;
      const value = toNumber(raw?.api_call_count);
      if (value !== null && Number.isInteger(value) && value >= 0) evidence.apiCallCount = value;
    } catch {
      // A store without the column: the call count stays unavailable.
    }
    if (request === "baseline") {
      try {
        const raw = db.prepare("SELECT MAX(id) AS max_id FROM messages WHERE session_id = ?").get(sessionId) as
          { max_id?: unknown } | undefined;
        const maximum = raw?.max_id === null || raw?.max_id === undefined ? 0 : toNumber(raw.max_id);
        if (maximum !== null && Number.isInteger(maximum) && maximum >= 0) evidence.messagesMaxId = maximum;
      } catch {
        // No messages table: the baseline id stays unavailable.
      }
      try {
        const raw = db.prepare(
          `SELECT role, timestamp, finish_reason FROM messages
           WHERE session_id = ? AND role IN ('user', 'assistant')
           ORDER BY id DESC LIMIT ${BASELINE_TAIL_ROWS}`,
        ).all(sessionId) as { role?: unknown; timestamp?: unknown; finish_reason?: unknown }[];
        const rows: BaselineMessage[] = [];
        for (const row of raw) {
          if (row.role !== "user" && row.role !== "assistant") continue;
          rows.push({
            role: row.role,
            timestamp: toNumber(row.timestamp),
            finishReason: typeof row.finish_reason === "string" ? row.finish_reason : null,
          });
        }
        evidence.recentMessages = rows;
      } catch {
        // A missing column or unreadable rows: the baseline tail cannot be inspected.
      }
    } else {
      try {
        const rows = db.prepare(
          `SELECT role, finish_reason, display_kind, _compressed_summary, compacted, active, timestamp
           FROM messages
           WHERE session_id = ? AND id > ? AND role IN ('user', 'assistant')
           ORDER BY id LIMIT ${MAX_EVIDENCE_MESSAGES + 1}`,
        ).all(sessionId, request.afterMessagesId) as {
          role?: unknown;
          finish_reason?: unknown;
          display_kind?: unknown;
          _compressed_summary?: unknown;
          compacted?: unknown;
          active?: unknown;
          timestamp?: unknown;
        }[];
        if (rows.length <= MAX_EVIDENCE_MESSAGES) {
          let users = 0;
          let assistants = 0;
          let assistantsBeforeFirstUser = 0;
          let assistantsNormal = true;
          let seenUser = false;
          for (const row of rows) {
            if (row.role === "user") {
              users += 1;
              seenUser = true;
            } else if (row.role === "assistant") {
              assistants += 1;
              if (!seenUser) assistantsBeforeFirstUser += 1;
              if (!isNormalAssistantRow(row, request.startedAt)) assistantsNormal = false;
            }
          }
          evidence.messagesAfter = { users, assistants, assistantsBeforeFirstUser, assistantsNormal };
        }
      } catch {
        // No messages table or a missing shape column: the rows stay unavailable.
      }
    }
    try {
      const table = db.prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'session_model_usage'",
      ).get();
      if (!table) {
        evidence.moaUsage = "missing";
      } else {
        const hit = db.prepare(
          "SELECT 1 AS hit FROM session_model_usage WHERE session_id = ? AND billing_provider = 'moa' LIMIT 1",
        ).get(sessionId);
        evidence.moaUsage = hit ? "yes" : "no";
      }
    } catch {
      evidence.moaUsage = "error";
    }
    return evidence;
  }

  function startEvidence(evidence: ProbeEvidence | null): StartEvidence | null {
    if (!evidence) return null;
    if (evidence.apiCallCount === null || evidence.messagesMaxId === null) return null;
    return {
      apiCallCount: evidence.apiCallCount,
      messagesMaxId: evidence.messagesMaxId,
      moaUsage: evidence.moaUsage,
      recentMessages: evidence.recentMessages,
    };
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
        markUnverified(agent.id, hookAt, "other");
      }
      // Read synchronously first with the last known session id: a slow refresh must not
      // let the first model call land in the ledger before the start baseline is read.
      const rememberedSessionId = rememberedSessions.get(agent.id) ?? null;
      let rememberedProbe: { sessionId: string; probe: ProbeResult; readAt: number } | null = null;
      if (rememberedSessionId) {
        recordSessionActivity(rememberedSessionId, agent.id, hookAt);
        const probe = probeSession(rememberedSessionId, "baseline");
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
          let atHook = false;
          if (rememberedProbe && rememberedProbe.sessionId === sessionId) {
            probe = rememberedProbe.probe;
            atHook = true;
          } else {
            probe = probeSession(sessionId, "baseline");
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
            evidence: probe.status === "found" ? startEvidence(probe.evidence) : null,
            atHook,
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
        markUnverified(agent.id, endedAt, "stopped");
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
          markUnverified(agent.id, endedAt, "other");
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
    reason: UnverifiedReason | null;
  }

  function unverifiedState(active: ActiveTurn, start: StartOutcome): UnverifiedState {
    const ref = refs.get(active.agentId) ?? null;
    const raw = lastUnverifiedEnd.get(active.agentId);
    let unverifiedAt: number | null = null;
    let reason: UnverifiedReason | null = null;
    if (raw !== undefined) {
      if (raw.at <= active.startedAt) {
        unverifiedAt = raw.at;
        reason = raw.reason;
      }
    } else if (!ref && !start.newSession) {
      // The plugin was just loaded and no reference exists yet: an old session's first
      // turn within 8 s of load stays empty; a brand-new session is exempt.
      unverifiedAt = loadedAt;
      reason = "other";
    }
    return { dirty: unverifiedAt !== null, unverifiedAt, reason };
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

  interface StoppedAttempt {
    ref: RefRecord;
    apiCallCount: number;
    messagesMaxId: number;
    /** True when the baseline tail is a single user row, the newest row, written after the stop. */
    baselineUserOpening: boolean;
  }

  /**
   * Whether the rows written after the stopped turn ended open this turn, reading the
   * baseline rows newest first. Returns null when that cannot be proven: the baseline could
   * not be read, all 20 rows are written after the stop (earlier rows may exist), a tail row
   * has no numeric timestamp, a user row has rows after it, the tail holds two or more user
   * rows, or an assistant-only tail holds a normal reply shape (it may be this turn's first
   * reply). An empty tail, or an assistant-only tail of abnormal rows, leaves the opening to
   * be found after the baseline.
   */
  function baselineOpening(rows: BaselineMessage[] | null, unverifiedAt: number): boolean | null {
    if (rows === null) return null;
    if (rows.length === 0) return false;
    let boundary = -1;
    for (let index = 0; index < rows.length; index += 1) {
      const timestamp = rows[index]!.timestamp;
      if (timestamp !== null && timestamp * 1000 < unverifiedAt) {
        boundary = index;
        break;
      }
    }
    if (boundary === 0) return false;
    if (boundary < 0) return null;
    let users = 0;
    for (let index = 0; index < boundary; index += 1) {
      const row = rows[index]!;
      if (row.timestamp === null) return null;
      if (row.role !== "user") continue;
      users += 1;
      // A user row with rows after it cannot be the single opening row.
      if (index !== 0) return null;
    }
    if (users === 0) {
      // Late assistant rows of the stopped turn are harmless; a normal reply shape may be
      // this turn's first reply.
      for (let index = 0; index < boundary; index += 1) {
        const finish = rows[index]!.finishReason;
        if (finish === "stop" || finish === "tool_calls") return null;
      }
      return false;
    }
    return users === 1;
  }

  /**
   * Whether this turn may still earn a reading through the stopped-turn proof. Anything else
   * keeps the old behavior: a turn in the 8 s window after an unverified turn is empty.
   */
  function stoppedAttempt(active: ActiveTurn, start: StartOutcome, state: UnverifiedState): StoppedAttempt | null {
    if (!state.dirty || state.reason !== "stopped") return null;
    if (state.unverifiedAt === null || active.startedAt - state.unverifiedAt >= UNVERIFIED_WINDOW_MS) return null;
    if (!start.atHook || !start.evidence) return null;
    // A session that ever used MoA cannot rule out uncounted late advisor usage.
    if (start.evidence.moaUsage === "yes" || start.evidence.moaUsage === "error") return null;
    const ref = refs.get(active.agentId) ?? null;
    if (!ref || ref.sessionId !== start.sessionId) return null;
    // The stopped turn's own user row is stamped before it ended and never qualifies.
    const baselineUserOpening = baselineOpening(start.evidence.recentMessages, state.unverifiedAt);
    if (baselineUserOpening === null) return null;
    return {
      ref,
      apiCallCount: start.evidence.apiCallCount,
      messagesMaxId: start.evidence.messagesMaxId,
      baselineUserOpening,
    };
  }

  /**
   * The stopped-turn reading, or null when any of its conditions is not proven: totals
   * reconcile with the same-session reference, the ledger grew from this turn's own baseline,
   * exactly one user row opened the turn (after the baseline, or the baseline tail's single
   * user row when it is the newest baseline row written after the stopped turn ended), every
   * assistant row after the baseline is a normal reply shape, and the call count grew by
   * exactly the assistant rows after the opening.
   */
  function stoppedReading(
    attempt: StoppedAttempt,
    start: StartOutcome,
    probe: Extract<ProbeResult, { status: "found" }>,
    m1: number,
  ): number | null {
    const evidence = probe.evidence;
    if (!evidence) return null;
    if (evidence.moaUsage !== "no" && evidence.moaUsage !== "missing") return null;
    if (probe.value - attempt.ref.ledger !== m1 - attempt.ref.usage) return null;
    const delta = probe.value - start.baseline;
    if (delta <= 0) return null;
    const { apiCallCount, messagesAfter } = evidence;
    if (apiCallCount === null || messagesAfter === null) return null;
    // Exactly one opening user row: the baseline's own last row, or one after the baseline,
    // but never both and never neither.
    if (attempt.baselineUserOpening) {
      if (messagesAfter.users !== 0) return null;
    } else {
      if (messagesAfter.users !== 1) return null;
      if (messagesAfter.assistantsBeforeFirstUser !== 0) return null;
    }
    if (messagesAfter.assistants < 1) return null;
    if (!messagesAfter.assistantsNormal) return null;
    if (apiCallCount - attempt.apiCallCount !== messagesAfter.assistants) return null;
    return delta;
  }

  async function verifyCompleted(
    active: ActiveTurn,
    endInfoPromise: Promise<RefreshedAgent>,
    pending: PendingTurn | null,
  ): Promise<void> {
    const startedAt = active.startedAt;
    const endedAt = active.endedAt ?? now();
    const fail = () => {
      markUnverified(active.agentId, endedAt, "other");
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
    const recentUnverified = initialUnverified.dirty
      && startedAt - initialUnverified.unverifiedAt! < UNVERIFIED_WINDOW_MS;
    const stoppedProof = recentUnverified ? stoppedAttempt(active, start, initialUnverified) : null;
    if (recentUnverified && !stoppedProof) {
      // This turn stays empty, but its RPC waiter is released now; the verification keeps
      // polling so a catch-up can re-establish the reference for the next turn. A turn that
      // may still prove itself through the stopped-turn evidence keeps its waiter waiting.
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
      const probe = probeSession(
        sessionId,
        stoppedProof ? { afterMessagesId: stoppedProof.messagesMaxId, startedAt } : undefined,
      );
      if (probe.status === "missing" && start.newSession) {
        // A new conversation's row may not have been written yet; keep waiting for it.
      } else if (probe.status === "found" && !probe.compression) {
        const ledgerValue = probe.value;
        if (stoppedProof) {
          const tokens = stoppedReading(stoppedProof, start, probe, m1);
          if (tokens !== null) {
            storeRef(active.agentId, { sessionId, ledger: ledgerValue, usage: m1 });
            clearUnverifiedUpTo(active.agentId, endedAt);
            const durationMs = endedAt - start.durationStartAt;
            const reading = active.displayEligible && active.turnId && tokens > 0 && durationMs > 0
              ? { tokens, durationMs }
              : null;
            finishTurn(active, pending, reading);
            return;
          }
        }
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
