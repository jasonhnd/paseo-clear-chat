import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import { PARENT_AGENT_ID_LABEL } from "../shared/pending-approvals";
import { normalizeProjectlessAgents, type ProjectlessReportAgent } from "../shared/projectless-report";
import { cacheKeyOf } from "./cache-keys";

/**
 * Host verification of a client's project-less agent report.
 *
 * A reported row is only a hint that an id exists: its `sessionId`, `cwd`, `title` and the
 * rest are never trusted. On Paseo 0.22 the exact-id timeline read has no project-less gate
 * (`handleFetchAgentTimelineRequest`), and its response carries the daemon's own agent
 * snapshot (`payload.agent`). One tail read per reported id therefore proves the agent
 * exists and yields the authoritative `sessionId`, `cwd`, `title`, labels and stamps. The
 * read asks for a single row (`limit: 1`): the snapshot is beside the page, not inside it,
 * and the host's default of 200 rows would be thrown away. A forged id fails the read and
 * is dropped before any state database or report cache is touched. When the host snapshot
 * has no `sessionId`, the verified row keeps null so the history reader falls back to the
 * timeline instead of reading any Hermes session.
 *
 * A page open calls days, day and unanswered (the last one walks two directories). Without
 * a cap that is one host round-trip per reported id, in series, on every one of those
 * calls — 500 ids at 30ms is about 15 seconds, and it pulls a full page each time. This
 * module therefore verifies at most `PROJECTLESS_VERIFY_LIMIT` ids per call, a few at a
 * time, each with its own timeout, and remembers the snapshot for a minute so the rest of
 * that open reuses it. Ids past the cap are left unverified, not treated as failures.
 *
 * The remembered snapshots are keyed by the caller (see `cache-keys.ts`): on Paseo 0.23.0 the
 * handle a call was handed is disposed with the call, so a cache keyed by it would never be
 * hit again. One account and session share one key and nothing else does — what an id may
 * read depends on the caller's permissions. The reads themselves always go through the
 * handle the caller passed in.
 */

/**
 * Most ids one call will ask the host about.
 *
 * 50, not the old unused 100: a person does not have 50 project-less conversations the
 * server directory failed to list, and at 4-wide concurrency a 30ms host answers the batch
 * in well under a second. The client may still report 500 rows; the rest wait for a later
 * call instead of stalling this one. Raising it back toward 500 reintroduces the stall the
 * cap exists to stop.
 */
export const PROJECTLESS_VERIFY_LIMIT = 50;
/** Same fan-out as the unanswered timeline lanes: enough to overlap slow reads, not a stampede. */
export const PROJECTLESS_VERIFY_CONCURRENCY = 4;
/** One stuck id must not hold its lane. A one-row tail read is far faster than this. */
export const PROJECTLESS_VERIFY_TIMEOUT_MS = 2_000;
/**
 * Stop starting new reads after this long, so a slow host cannot turn the cap into
 * `LIMIT / CONCURRENCY` sequential timeouts (about 25s). In-flight reads keep their own timeout.
 */
export const PROJECTLESS_VERIFY_BUDGET_MS = 2_000;
/** Long enough that one page open (days + day + unanswered) verifies each id once. */
export const PROJECTLESS_VERIFY_CACHE_MS = 60_000;

interface VerifyCacheSlot {
  at: number;
  row: ProjectlessReportAgent | null;
}

interface VerifyOutcome {
  row: ProjectlessReportAgent | null;
  /** False only on timeout. A timeout is not cached and does not evict a stored report row. */
  definitive: boolean;
}

/** Snapshots by caller key: the account+session key, or the handle when there is none. */
const snapshots = new WeakMap<object, Map<string, VerifyCacheSlot>>();
/**
 * Reads in flight, per handle. A read belongs to the handle that started it: an RPC call's
 * handle is disposed when its handler returns, so one call never waits on a read a previous
 * call left behind (see `cache-keys.ts`).
 */
const inflight = new WeakMap<object, Map<string, Promise<VerifyOutcome>>>();

function bucket<T>(store: WeakMap<object, Map<string, T>>, paseo: object): Map<string, T> {
  let map = store.get(paseo);
  if (!map) {
    map = new Map();
    store.set(paseo, map);
  }
  return map;
}

function hostReportAgent(agent: PaseoAgent): ProjectlessReportAgent | null {
  const labels = agent.labels && typeof agent.labels === "object"
    ? agent.labels as Record<string, unknown>
    : null;
  const parent = labels?.[PARENT_AGENT_ID_LABEL];
  const runtimeInfo = agent.runtimeInfo as { sessionId?: unknown } | null | undefined;
  const row: ProjectlessReportAgent = { id: agent.id };
  row.sessionId = typeof runtimeInfo?.sessionId === "string" ? runtimeInfo.sessionId : null;
  row.workspaceId = typeof agent.workspaceId === "string" ? agent.workspaceId : null;
  row.cwd = typeof agent.cwd === "string" ? agent.cwd : null;
  row.title = typeof agent.title === "string" ? agent.title : null;
  row.createdAt = typeof agent.createdAt === "string" ? agent.createdAt : null;
  row.updatedAt = typeof agent.updatedAt === "string" ? agent.updatedAt : null;
  row.lastUserMessageAt = typeof agent.lastUserMessageAt === "string" ? agent.lastUserMessageAt : null;
  row.archivedAt = typeof agent.archivedAt === "string" ? agent.archivedAt : null;
  row.status = typeof agent.status === "string" ? agent.status : null;
  row.parentAgentId = typeof parent === "string" ? parent : null;
  if (agent.background === true) row.background = true;
  if (agent.internal === true) row.internal = true;
  // Re-validate the host's own snapshot with the shared bounds, so a malformed host value
  // can never widen the contract.
  return normalizeProjectlessAgents([row])?.[0] ?? null;
}

function remembered(
  key: object,
  id: string,
  now: () => number,
): VerifyOutcome | undefined {
  const hit = bucket(snapshots, key).get(id);
  if (!hit) return undefined;
  const age = now() - hit.at;
  if (age < 0 || age > PROJECTLESS_VERIFY_CACHE_MS) return undefined;
  return { row: hit.row, definitive: true };
}

function remember(key: object, id: string, now: () => number, row: ProjectlessReportAgent | null): void {
  bucket(snapshots, key).set(id, { at: now(), row });
}

/**
 * Verify one reported id with the host's exact-id timeline read. Null when the agent does
 * not exist, the read fails or times out, or the snapshot does not name the same id.
 * Hidden (`background` / `internal`) agents still come back here; the batch drops them so
 * every caller shares one place that decides they are not a conversation.
 */
export async function verifyProjectlessAgent(
  paseo: PaseoApi | null | undefined,
  id: string,
  options: { now?: () => number } = {},
): Promise<ProjectlessReportAgent | null> {
  return (await verifyProjectlessAgentOutcome(paseo, id, options)).row;
}

async function verifyProjectlessAgentOutcome(
  paseo: PaseoApi | null | undefined,
  id: string,
  options: { now?: () => number } = {},
): Promise<VerifyOutcome> {
  const agents = paseo?.agents;
  const now = options.now ?? Date.now;
  if (!paseo || !agents || typeof agents.ref !== "function" || typeof id !== "string" || !id) {
    return { row: null, definitive: true };
  }
  const cacheKey = cacheKeyOf(paseo) ?? paseo;
  const cached = remembered(cacheKey, id, now);
  if (cached) return cached;
  const pending = bucket(inflight, paseo);
  const existing = pending.get(id);
  if (existing) return existing;
  const work = readHostSnapshot(paseo, cacheKey, agents, id, now);
  pending.set(id, work);
  try {
    return await work;
  } finally {
    pending.delete(id);
  }
}

async function readHostSnapshot(
  paseo: object,
  cacheKey: object,
  agents: NonNullable<PaseoApi["agents"]>,
  id: string,
  now: () => number,
): Promise<VerifyOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let abandoned = false;
  try {
    const read = agents.ref(id).timeline.refetch({
      direction: "tail",
      projection: "projected",
      limit: 1,
    }).then(
      (page) => page,
      (error: unknown) => {
        // A rejection after the timeout has already answered the caller. Swallow it so it
        // cannot surface as an unhandled rejection, and do not cache it.
        if (abandoned) return null;
        throw error;
      },
    );
    const page = await Promise.race([
      read,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          abandoned = true;
          timedOut = true;
          resolve(null);
        }, PROJECTLESS_VERIFY_TIMEOUT_MS);
      }),
    ]);
    // A late page must not be cached: the caller has already moved on, and the next check
    // has to ask the host again rather than adopt a snapshot from an abandoned read.
    if (timedOut || page == null) return { row: null, definitive: false };
    if (page.error) {
      remember(cacheKey, id, now, null);
      return { row: null, definitive: true };
    }
    const agent = page.agent;
    if (!agent || agent.id !== id) {
      remember(cacheKey, id, now, null);
      return { row: null, definitive: true };
    }
    const row = hostReportAgent(agent);
    remember(cacheKey, id, now, row);
    return { row, definitive: true };
  } catch {
    if (timedOut) return { row: null, definitive: false };
    // A read that threw is not proof the agent is gone: when a call ends, the host disposes
    // the call-scoped handle and the read it still had in flight rejects with the closed
    // client's error. Keep that answer under the handle it was read with, never under the
    // shared account+session key, so one call's teardown cannot hide the agent from the next.
    remember(paseo, id, now, null);
    return { row: null, definitive: true };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface ProjectlessVerifyBatch {
  /** Host snapshots the caller may merge. Hidden agents are already removed. */
  rows: ProjectlessReportAgent[];
  /**
   * Ids the host refused, or whose snapshot is hidden (`background` / `internal`).
   * A caller may drop these from the report cache. Ids that were not started (past the
   * cap, or after the batch budget) and ids that timed out are not listed.
   */
  failedIds: string[];
}

export interface ProjectlessVerifyOptions {
  /** Ids the server directory already answered; never read, never failed. */
  skip?: ReadonlySet<string>;
  now?: () => number;
}

/**
 * Verify a list of hints. Unverifiable hints and hidden agents are dropped; `rows` are the
 * only ones a caller may merge into a directory or write into the report cache. `failedIds`
 * are the ones a caller should remove from a previously stored report.
 */
export async function verifyProjectlessAgents(
  paseo: PaseoApi | null | undefined,
  report: readonly ProjectlessReportAgent[] | undefined,
  options: ProjectlessVerifyOptions = {},
): Promise<ProjectlessVerifyBatch> {
  if (!report || report.length === 0) return { rows: [], failedIds: [] };
  const now = options.now ?? Date.now;
  const deadline = now() + PROJECTLESS_VERIFY_BUDGET_MS;
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const hint of report) {
    if (picked.length >= PROJECTLESS_VERIFY_LIMIT) break;
    if (!hint?.id || options.skip?.has(hint.id) || seen.has(hint.id)) continue;
    seen.add(hint.id);
    picked.push(hint.id);
  }
  const accepted = new Map<string, ProjectlessReportAgent>();
  const failed = new Set<string>();
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(PROJECTLESS_VERIFY_CONCURRENCY, picked.length) },
    async () => {
      for (;;) {
        if (now() >= deadline) return;
        const index = cursor;
        cursor += 1;
        if (index >= picked.length) return;
        const id = picked[index]!;
        const outcome = await verifyProjectlessAgentOutcome(paseo, id, { now });
        const hidden = outcome.row?.background === true || outcome.row?.internal === true;
        if (outcome.row && !hidden) accepted.set(id, outcome.row);
        else if (outcome.definitive) failed.add(id);
      }
    },
  );
  await Promise.all(workers);
  return {
    rows: picked.filter(id => accepted.has(id)).map(id => accepted.get(id)!),
    failedIds: picked.filter(id => failed.has(id)),
  };
}
