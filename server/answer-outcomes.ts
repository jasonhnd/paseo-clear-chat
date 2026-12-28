import { basename, isAbsolute, normalize, relative, resolve, sep, win32 } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginHookEvents, PluginSubscriptionContext } from "@getpaseo/plugin/server";
import {
  ANSWER_OUTCOME_HISTORY_LIMIT, ANSWER_OUTCOME_PATH_LIMIT, answerAgentIdSchema, answerCardTime, answerMessageIdSchema,
  answerOutcomePathSchema, safeAnswerFailure,
  type AnswerOutcomeEvent, type AnswerTurnOutcome,
} from "../shared/answer-outcome";
import { readBackwardPages } from "../shared/timeline-pages";

type TurnStarted = PluginHookEvents["agent.turn.before"];
type TurnEnded = PluginHookEvents["agent.turn.after"];
type TimelinePage = Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["timeline"]["refetch"]>>;
type ToolItem = Extract<TimelinePage["entries"][number]["item"], { type: "tool_call" }>;

const SEND_TIME_SKEW_MS = 60_000;
const PENDING_SEND_TTL_MS = 24 * 60 * 60_000;
const MAX_PENDING = 512;
const MAX_PENDING_PER_AGENT = 16;
const MAX_PENDING_EXPIRATIONS = 8;
const MAX_CONCURRENT_READS = 16;
// A single turn can span several bounded host pages (200 rows / 512 KiB each since Paseo
// 0.23.0). Walk back to its opener within these limits; an unproven opener publishes nothing.
const ANSWER_OUTCOME_MAX_PAGES = 20;
const ANSWER_OUTCOME_PAGE_BUDGET_MS = 5_000;

const keyFor = (agentId: string, id: string) => `${agentId}\u0000${id}`;

/**
 * True once the read proves the turn's opener is in view: a tagged row of an earlier turn
 * sits before every row of this turn, or the turn is no longer the tail (nothing to attribute).
 */
function turnOpenerReached(
  entries: readonly { turnId?: string; seqStart?: number }[],
  turnId: string,
): boolean {
  const own = entries.filter(entry => entry.turnId === turnId
    && typeof entry.seqStart === "number" && Number.isFinite(entry.seqStart));
  if (own.length === 0) return true;
  const firstSeq = Math.min(...own.map(entry => entry.seqStart as number));
  return entries.some(entry =>
    typeof entry.turnId === "string" && entry.turnId.length > 0 && entry.turnId !== turnId
    && typeof entry.seqStart === "number" && Number.isFinite(entry.seqStart)
    && entry.seqStart < firstSeq);
}

function patchPaths(item: ToolItem): string[] | null {
  // Some projections keep the structured input, others keep only the first edit
  // path and a preview. Neither a single projected path nor a diff preview proves
  // that we saw every file, even if the preview has no truncation marker.
  const input = item.detail?.type === "unknown" ? item.detail.input : undefined;
  const files = input && typeof input === "object" && "files" in input ? input.files : undefined;
  if (!Array.isArray(files) || !files.length) return null;
  const paths: string[] = [];
  for (const file of files) {
    if (!file || typeof file !== "object" || Array.isArray(file) || typeof file.path !== "string" || !file.path.trim()) return null;
    paths.push(file.path);
  }
  return paths;
}

function displayPath(path: string, cwd: string | null | undefined): string {
  if (!isAbsolute(path)) {
    if (win32.isAbsolute(path) || path.startsWith("..\\")) return win32.basename(path);
    return path.startsWith(`..${sep}`) ? basename(path) : path;
  }
  const local = cwd && isAbsolute(cwd) ? relative(cwd, path) : "";
  return local && !isAbsolute(local) && local !== ".." && !local.startsWith(`..${sep}`)
    ? local : basename(path);
}

export function summarizeAnswerTurn(
  entries: readonly TimelinePage["entries"][number][],
  turn: Pick<AnswerTurnOutcome, "turnId" | "kind" | "at">,
  cwd: string | null | undefined,
  includeFilePaths = true,
  wholeTurn = true,
): AnswerTurnOutcome {
  const tools = new Map<string, ToolItem>();
  for (const { item } of entries) if (item.type === "tool_call") tools.set(item.callId, item);
  const files = new Set<string>();
  const addPath = (path: string) => files.add(cwd && isAbsolute(cwd) ? resolve(cwd, path) : normalize(path));
  let filesComplete = wholeTurn;
  let pathsComplete = true;
  let commands = 0;
  let failed = 0;
  let failedCommands = 0;
  for (const item of tools.values()) {
    const { detail, status, name } = item;
    // The receipt predates the `patch` alias. Recognize it for the ledger without changing counts on the pill.
    const patch = name === "apply_patch" || name === "apply_diff" || (includeFilePaths && /^patch$/i.test(name));
    const edit = detail?.type === "edit" || detail?.type === "write";
    const namedEdit = /^(?:edit|write|edit_file|write_file|create_file)$/i.test(name);
    if (status === "failed") failed += 1;
    if (detail?.type === "shell") {
      commands += 1;
      if (status === "failed") failedCommands += 1;
    } else if (status === "completed") {
      if (patch) {
        const paths = patchPaths(item);
        if (paths) paths.forEach(addPath);
        else filesComplete = false;
      } else if (edit) {
        const path = detail.filePath?.trim();
        if (path) addPath(path);
        else pathsComplete = false;
      } else if (namedEdit) {
        pathsComplete = false;
      }
    } else if (status === "running" && (patch || edit || namedEdit)) pathsComplete = false;
  }
  const filePaths: string[] = [];
  if (includeFilePaths && turn.kind === "completed" && filesComplete && pathsComplete) {
    for (const path of files) {
      const label = displayPath(path, cwd);
      if (!answerOutcomePathSchema.safeParse(label).success) continue;
      filePaths.push(label);
      if (filePaths.length === ANSWER_OUTCOME_PATH_LIMIT) break;
    }
  }
  // A known total still accounts for rejected display names. If none can be shown,
  // keep the incomplete marker unless there really were zero files.
  const canShowPaths = filesComplete && pathsComplete && (filePaths.length > 0 || files.size === 0);
  return {
    ...turn, ...(filesComplete ? { files: files.size } : {}), commands, failed, failedCommands,
    ...(includeFilePaths && turn.kind === "completed" ? { filePaths: canShowPaths ? filePaths : null } : {}),
  };
}

type PendingSend = { agentId: string; sequence: number; expiresAt: number };
type TurnStart = { at: number; sequence: number };

/** Short replay for clients that reconnect before they can save the outcome in the sent draft. */
export function createAnswerOutcomes() {
  const recent = new Map<string, AnswerOutcomeEvent>();
  const subscribers = new Set<PluginSubscriptionContext<AnswerOutcomeEvent>>();
  const pending = new Map<string, PendingSend>();
  const pendingCounts = new Map<string, number>();
  const starts = new Map<string, TurnStart>();
  const reading = new Set<string>();
  let sequence = 0;
  let stopped = false;

  function settlePending(key: string, send: PendingSend): void {
    pending.delete(key);
    const remaining = (pendingCounts.get(send.agentId) ?? 1) - 1;
    if (remaining > 0) pendingCounts.set(send.agentId, remaining);
    else pendingCounts.delete(send.agentId);
  }

  function prunePending(now: number): void {
    // Insertion order keeps the usual expiration work at the head of the map.
    // Even a mass expiry cannot turn a single registration into a full scan.
    let budget = MAX_PENDING_EXPIRATIONS;
    for (const [key, send] of pending) {
      if (budget-- === 0 || send.expiresAt > now) break;
      settlePending(key, send);
    }
  }

  function noteSent(agentId: string, messageId: string): boolean {
    if (stopped || !answerAgentIdSchema.safeParse(agentId).success || !answerMessageIdSchema.safeParse(messageId).success) return false;
    const now = Date.now();
    if (answerCardTime(messageId)! > now + SEND_TIME_SKEW_MS) return false;
    prunePending(now);
    const key = keyFor(agentId, messageId);
    // Do not renew a registration or admit an ID that has already been published.
    if (pending.has(key) || recent.has(key)) return false;
    const count = pendingCounts.get(agentId) ?? 0;
    if (pending.size >= MAX_PENDING || count >= MAX_PENDING_PER_AGENT) return false;
    pending.set(key, { agentId, sequence: ++sequence, expiresAt: now + PENDING_SEND_TTL_MS });
    pendingCounts.set(agentId, count + 1);
    return true;
  }

  function startTurn(event: TurnStarted): void {
    if (stopped || !event?.agent?.id || event.agent.parentAgentId || event.agent.background || !event.turnId) return;
    if (!pendingCounts.has(event.agent.id)) return;
    const key = keyFor(event.agent.id, event.turnId);
    if (starts.has(key) || reading.has(key)) return;
    starts.set(key, { at: Date.now(), sequence });
    if (starts.size > MAX_PENDING) starts.delete(starts.keys().next().value!);
  }

  function publish(subscriber: PluginSubscriptionContext<AnswerOutcomeEvent>, event: AnswerOutcomeEvent): void {
    if (subscriber.signal.aborted) return;
    void subscriber.push(event).catch(() => subscribers.delete(subscriber));
  }

  return {
    noteSent,
    startTurn,
    subscribe(subscriber: PluginSubscriptionContext<AnswerOutcomeEvent>) {
      if (stopped || subscriber.signal.aborted) return;
      subscribers.add(subscriber);
      subscriber.signal.addEventListener("abort", () => subscribers.delete(subscriber), { once: true });
      for (const event of recent.values()) publish(subscriber, event);
    },
    async observe(event: TurnEnded, paseo: PaseoApi) {
      if (stopped || !event?.agent?.id || !event.turnId || !event.outcome) return;
      const { agent: { id: agentId }, turnId } = event;
      const turnKey = keyFor(agentId, turnId);
      const start = starts.get(turnKey);
      if (!start) return;
      starts.delete(turnKey);
      const at = Date.now();
      prunePending(at);
      if (!pendingCounts.has(agentId) || reading.has(turnKey) || reading.size >= MAX_CONCURRENT_READS) return;
      reading.add(turnKey);
      try {
        const timeline = paseo.agents.ref(agentId).timeline;
        const page = await timeline.refetch({
          direction: "tail", limit: 1, wholeTurns: true, projection: "projected",
        });
        if (stopped || page.error || page.gap || page.staleCursor) return;
        // A whole-turn page from any host stops at the turn start, so one tiny peek at the
        // row before it proves the boundary for an ordinary turn without a full extra page.
        let peek = true;
        const read = await readBackwardPages({
          first: page,
          before: cursor => {
            const limit = peek ? { limit: 1 } : {};
            peek = false;
            return timeline.refetch({ direction: "before", cursor, projection: "projected", ...limit });
          },
          maxPages: ANSWER_OUTCOME_MAX_PAGES,
          deadline: Date.now() + ANSWER_OUTCOME_PAGE_BUDGET_MS,
          cancelled: () => stopped,
          enough: entries => turnOpenerReached(entries, turnId),
        });
        if (stopped || !read.complete) return;
        const entries = read.entries.filter(entry => entry.turnId === turnId).sort((a, b) => a.seqStart - b.seqStart);
        const opener = entries[0];
        if (opener?.item.type !== "user_message") return;
        // Prefer the client ID. Some host projections carry the ID only in messageId.
        const messageId = answerMessageIdSchema.safeParse(opener.item.clientMessageId).data
          ?? answerMessageIdSchema.safeParse(opener.item.messageId).data;
        if (!messageId) return;
        const cardAt = answerCardTime(messageId)!;
        const openedAt = Date.parse(opener.timestamp);
        const key = keyFor(agentId, messageId);
        const send = pending.get(key);
        // A user row on its own cannot prove admission. Require the exact send to
        // have been registered before this host turn started, then consume it only
        // after the whole turn has confirmed that the send was its opener.
        if (!send || send.sequence > start.sequence) return;
        if (send.expiresAt <= Date.now()) { settlePending(key, send); return; }
        if (!Number.isFinite(openedAt) || Math.min(start.at, openedAt) + SEND_TIME_SKEW_MS < cardAt) return;
        settlePending(key, send);
        // The receipt keeps its existing count-only payload and error policy.
        const counts = summarizeAnswerTurn(entries, { turnId, kind: event.outcome.kind, at }, event.agent.cwd, false);
        const error = event.outcome.kind === "failed" ? safeAnswerFailure(event.outcome.error) : undefined;
        const outcome = error ? { ...counts, error } : counts;
        const update: AnswerOutcomeEvent = { agentId, messageId, outcome };
        recent.set(key, update);
        if (recent.size > ANSWER_OUTCOME_HISTORY_LIMIT) recent.delete(recent.keys().next().value!);
        for (const subscriber of subscribers) publish(subscriber, update);
      } catch { /* An unreadable turn cannot prove an outcome for this card. */ }
      finally { reading.delete(turnKey); }
    },
    stop() {
      stopped = true;
      subscribers.clear();
      recent.clear();
      pending.clear();
      pendingCounts.clear();
      starts.clear();
    },
  };
}
