import { isAbsolute, normalize, resolve } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginHookEvents, PluginSubscriptionContext } from "@getpaseo/plugin/server";
import {
  ANSWER_OUTCOME_HISTORY_LIMIT, answerCardTime, answerMessageIdSchema, type AnswerOutcomeEvent, type AnswerTurnOutcome,
} from "../shared/answer-outcome";

type TurnEnded = PluginHookEvents["agent.turn.after"];
type TimelinePage = Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["timeline"]["refetch"]>>;

/** A turn that opened this long before the card existed cannot belong to that card's answer. */
const SEND_TIME_SKEW_MS = 60_000;
/** A registered send that never opened a turn stops asking for a timeline read after this. */
const PENDING_SEND_TTL_MS = 24 * 60 * 60_000;

const unsafeError = /[\\/\u0000-\u001f\u007f]|\b[\w.-]+\.[a-z\d]+\b|(?:^|\W)\.[\w-]+|(?:^|\s)[a-z]:\S/i;
const commandShaped = /\b(?:command|commands|exec|spawn|shell|npm|npx|node|nodejs|git|sh|bash|zsh|fish|python[\d.]*|pip[\d.]*|curl|wget|docker|kubectl|podman|make|cargo|go|ruby|java|deno|bun|yarn|pnpm|ssh|scp|rsync|sudo|chmod|chown|rm|cp|mv|ls|cat|grep|sed|awk)\b|(?:^|\s)--?[\w-]|[$`|<>;]|&&|\|\|/i;

/** Never copy paths or command text into the receipt. An unsafe first line falls back to a
 * short code, and a line that looks like a command or a path contributes no detail at all. */
function shortError(error: { message: string; code?: string }): string | undefined {
  const line = error.message.split(/[\r\n\u2028\u2029]/, 1)[0]?.trim() ?? "";
  if (line && !unsafeError.test(line) && !commandShaped.test(line)) {
    return line.length <= 120 ? line : `${line.slice(0, 119).trimEnd()}…`;
  }
  return /^[A-Z][A-Z0-9_]{1,39}$/.test(error.code ?? "") ? error.code : undefined;
}

function outcomeFromPage(page: TimelinePage, event: TurnEnded & { turnId: string }, at: number) {
  if (page.error || page.gap || page.staleCursor) return null;
  const { turnId, outcome, agent } = event;
  const entries = page.entries.filter(entry => entry.turnId === turnId).sort((a, b) => a.seqStart - b.seqStart);
  // A queued answer that opens the next turn qualifies. An answer steered into a turn
  // already in progress, or a page missing the opening message, does not.
  const opener = entries[0];
  if (opener?.item.type !== "user_message") return null;
  const id = answerMessageIdSchema.safeParse(opener.item.clientMessageId ?? opener.item.messageId);
  if (!id.success) return null;
  // The turn must have started when the answer could have been sent, not before the card
  // existed: a provider-started turn that swallowed a steered answer must not count.
  const cardAt = answerCardTime(id.data);
  const openedAt = Date.parse(opener.timestamp);
  if (cardAt === undefined || !Number.isFinite(openedAt) || openedAt + SEND_TIME_SKEW_MS < cardAt) return null;

  const tools = new Map<string, Extract<TimelinePage["entries"][number]["item"], { type: "tool_call" }>>();
  for (const { item } of entries) if (item.type === "tool_call") tools.set(item.callId, item);

  const files = new Set<string>();
  let commands = 0;
  let failed = 0;
  let failedCommands = 0;
  for (const { detail, status } of tools.values()) {
    if (status === "failed") failed += 1;
    if (detail?.type === "shell") {
      commands += 1;
      if (status === "failed") failedCommands += 1;
    } else if (status === "completed" && (detail?.type === "edit" || detail?.type === "write")) {
      const path = detail.filePath?.trim();
      if (path) files.add(agent.cwd && isAbsolute(agent.cwd) ? resolve(agent.cwd, path) : normalize(path));
    }
  }
  const error = outcome.kind === "failed" ? shortError(outcome.error) : undefined;
  const result: AnswerTurnOutcome = { turnId, kind: outcome.kind, at, files: files.size, commands, failed, failedCommands, ...(error ? { error } : {}) };
  return { messageId: id.data, outcome: result };
}

/** Short replay for clients that reconnect before they can save the outcome in the sent draft. */
export function createAnswerOutcomes() {
  const recent = new Map<string, AnswerOutcomeEvent>();
  const reading = new Set<string>();
  const subscribers = new Set<PluginSubscriptionContext<AnswerOutcomeEvent>>();
  // Only a turn that follows a registered card send is read. A client registers the send
  // before the message leaves, so every other turn (any agent, any ordinary message) costs
  // no timeline read at all.
  const pending = new Map<string, Map<string, number>>();
  let stopped = false;

  function prunePending(now: number): void {
    for (const [agentId, sends] of pending) {
      for (const [messageId, registeredAt] of sends) {
        if (now - registeredAt > PENDING_SEND_TTL_MS) sends.delete(messageId);
      }
      if (!sends.size) pending.delete(agentId);
    }
  }

  function noteSent(agentId: string, messageId: string): void {
    if (stopped) return;
    const now = Date.now();
    prunePending(now);
    let sends = pending.get(agentId);
    if (!sends) pending.set(agentId, sends = new Map());
    sends.set(messageId, now);
  }

  function settlePending(agentId: string, messageId: string): void {
    const sends = pending.get(agentId);
    if (!sends) return;
    sends.delete(messageId);
    if (!sends.size) pending.delete(agentId);
  }

  function publish(subscriber: PluginSubscriptionContext<AnswerOutcomeEvent>, event: AnswerOutcomeEvent): void {
    if (subscriber.signal.aborted) return;
    void subscriber.push(event).catch(() => subscribers.delete(subscriber));
  }

  return {
    noteSent,
    subscribe(subscriber: PluginSubscriptionContext<AnswerOutcomeEvent>) {
      if (stopped || subscriber.signal.aborted) return;
      subscribers.add(subscriber);
      subscriber.signal.addEventListener("abort", () => subscribers.delete(subscriber), { once: true });
      for (const event of recent.values()) publish(subscriber, event);
    },
    async observe(event: TurnEnded, paseo: PaseoApi) {
      if (stopped || !event?.agent?.id || !event.turnId || !event.outcome) return;
      const agentId = event.agent.id;
      prunePending(Date.now());
      if (!pending.get(agentId)?.size) return;
      const turnKey = `${agentId}\u0000${event.turnId}`;
      if (reading.has(turnKey)) return;
      reading.add(turnKey);
      const at = Date.now();
      try {
        const page = await paseo.agents.ref(agentId).timeline.refetch({
          direction: "tail", limit: 1, wholeTurns: true, projection: "projected",
        });
        if (stopped) return;
        const result = outcomeFromPage(page, { ...event, turnId: event.turnId }, at);
        if (!result) return;
        settlePending(agentId, result.messageId);
        const key = `${agentId}\u0000${result.messageId}`;
        if (recent.has(key)) return;
        const update: AnswerOutcomeEvent = { agentId, ...result };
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
    },
  };
}
