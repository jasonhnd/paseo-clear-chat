import React from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useAgent, usePaseo, useRpc, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import type { PaseoAgentHandle } from "@getpaseo/client";
import { answerMessageId } from "../../shared/answer-outcome";
import { historyUnansweredRpc, type UnansweredQuestionRow } from "../../shared/unanswered-questions";
import { QUEUE_RECEIPT_MS, readQueueReply, type QueueReply } from "../answer-queue";
import { AnswerNotDispatchedError } from "../answer-send-error";
import { canQueueAnswer, checkAnswerQueueSupport, useAnswerQueueSupport } from "../host-answer-queue";
import { messages } from "../messages";
import {
  cancelQueueSendHold, getOptionSession, getOptionSessionAt, hasObservedHumanResponse, noteComposerAnswerStatus,
  optionSessionVersion, publishAssistantReply, resumeQueuedAnswer, subscribeOptionSession, useOptionSession, type GuardedOptionSender,
} from "../option-session";
import { useEnhancerPreferences } from "../preferences";
import { mergeUnansweredAnswer } from "../unanswered-badges";
import { OptionCard } from "./option-card";
import { buildThemeTokens, type ExtendedThemeTokens } from "./theme-tokens";

const rowKey = (row: UnansweredQuestionRow) => JSON.stringify([row.agentId, row.askedAt, row.replyText]);
const touch = { minHeight: 44, minWidth: 44, paddingHorizontal: 10, justifyContent: "center" as const };

type AdvanceReason = "sent" | "changed" | "dismissed" | "skipped";
type QueueList = { rows: UnansweredQuestionRow[]; status: "loading" | "ready" | "partial" | "error" };

export function AnswerQueueScreen({ theme, host, layout, params }: PluginScreenProps) {
  const { t } = useTranslation(messages);
  const { agents } = usePaseo();
  const request = useRpc(historyUnansweredRpc);
  const preferences = useEnhancerPreferences();
  const tokens = buildThemeTokens(theme.colors, preferences);
  const [list, setList] = React.useState<QueueList>({ rows: [], status: "loading" });
  const [active, setActive] = React.useState<UnansweredQuestionRow | null>(null);
  const [removed, setRemoved] = React.useState<ReadonlySet<string>>(() => new Set());
  const [skipped, setSkipped] = React.useState<ReadonlySet<string>>(() => new Set());
  const [expanded, setExpanded] = React.useState(!layout.compact);
  const [changedTitle, setChangedTitle] = React.useState<string | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const scanToken = React.useRef<object | null>(null);
  const unchecked = React.useRef<string[]>([]);
  React.useSyncExternalStore(subscribeOptionSession, optionSessionVersion, optionSessionVersion);

  const refresh = React.useCallback(async () => {
    if (scanToken.current) return;
    const token = {};
    scanToken.current = token;
    setRefreshing(true);
    try {
      const result = await request({
        fresh: true, queue: true,
        ...(unchecked.current.length ? { queueUnchecked: unchecked.current } : {}),
      });
      if (scanToken.current !== token) return;
      if (result.unsupported) throw new Error("Queue unavailable");
      unchecked.current = result.unchecked.map(row => row.agentId);
      setList(previous => {
        const complete = !result.directoryPartial && result.unchecked.length === 0;
        const merged = mergeUnansweredAnswer(complete ? [] : previous.rows, result);
        return { rows: merged.rows, status: merged.stale ? "partial" : "ready" };
      });
    } catch {
      if (scanToken.current === token) setList(previous => ({ ...previous, status: "error" }));
    } finally {
      if (scanToken.current === token) {
        scanToken.current = null;
        setRefreshing(false);
      }
    }
  }, [request]);
  React.useEffect(() => {
    void refresh();
    return () => { scanToken.current = null; };
  }, [refresh]);
  // A notification names one conversation; open the list so its row is visible. The card
  // still starts with the longest wait; this does not reorder the queue.
  React.useEffect(() => {
    if (params.agentId) setExpanded(true);
  }, [params.agentId]);

  const rows = list.rows.filter(row => {
    if (removed.has(rowKey(row))) return false;
    if (active && rowKey(row) === rowKey(active)) return true;
    if (preferences.dismissedOptionReplies.some(card => card.agentId === row.agentId && card.at === row.askedAt)) return false;
    const session = getOptionSessionAt(row.agentId, row.askedAt);
    if (session?.holdUntil || session?.sending) return false;
    if (session?.restoredUnboundDraft || (row.replyText !== undefined && session?.replyText !== row.replyText)) return true;
    return !session?.readOnly && !session?.dismissed && session?.sendState !== "sending";
  });
  const next = rows.find(row => !skipped.has(rowKey(row)));
  // Once a card is shown, a refreshed ordering can only affect which card comes after it.
  React.useEffect(() => {
    if (!active && next) setActive(next);
  }, [active, next]);

  const titleFor = (row: UnansweredQuestionRow) => row.title?.trim() || `${t("myMessages.screenUntitled")} · ${row.agentId.slice(0, 8)}`;
  // The notification's target stays named even when the list is collapsed.
  const notified = params.agentId ? rows.find(row => row.agentId === params.agentId) : undefined;
  const advance = React.useCallback((row: UnansweredQuestionRow, reason: AdvanceReason, title: string) => {
    if (reason === "skipped") setSkipped(previous => new Set([...previous, rowKey(row)]));
    else setRemoved(previous => new Set([...previous, rowKey(row)]));
    setChangedTitle(reason === "changed" ? title : null);
    setActive(current => current && rowKey(current) === rowKey(row) ? null : current);
    if (reason === "sent" || reason === "changed") void refresh();
  }, [refresh]);

  const body = { color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi };
  const muted = { ...body, fontSize: tokens.fs(13), color: tokens.foregroundMuted };
  return <View testID="answer-queue" style={{ flex: 1, minHeight: 0, alignItems: "center", backgroundColor: tokens.surface0 }}>
    <View style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: 680, padding: layout.compact ? 8 : 20, gap: 8 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: 4 }}>
        <Pressable testID="answer-queue-list-toggle" accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)} style={touch}>
          <Text style={body}>{t(expanded ? "answerQueue.hideList" : "answerQueue.showList", { count: rows.length })}</Text>
        </Pressable>
        <Pressable testID="answer-queue-refresh" accessibilityRole="button" disabled={refreshing} onPress={() => { setSkipped(new Set()); void refresh(); }} style={touch}>
          <Text style={muted}>{t("myMessages.screenRefresh")}</Text>
        </Pressable>
      </View>
      {notified ? <Text testID="answer-queue-target" style={muted}>{t("answerQueue.notification", { title: titleFor(notified) })}</Text> : null}
      {expanded && rows.length > 0 ? <ScrollView testID="answer-queue-list" style={{ flexGrow: 0, maxHeight: layout.compact ? 108 : 160, flexShrink: 0 }}>
        {rows.map(row => <View key={rowKey(row)} testID="answer-queue-row" accessibilityState={{ selected: active !== null && rowKey(row) === rowKey(active) }} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 10 }}>
          <Text style={{ ...body, fontWeight: row.agentId === params.agentId ? "700" : "400" }} numberOfLines={1}>{titleFor(row)}</Text>
          {row.firstQuestionTitle ? <Text style={muted} numberOfLines={1}>{row.firstQuestionTitle}</Text> : null}
        </View>)}
      </ScrollView> : null}
      {list.status === "error" || list.status === "partial" ? <Text accessibilityRole="alert" style={muted}>
        {t(list.status === "error" ? "answerQueue.listError" : "answerQueue.listPartial")}
      </Text> : null}
      {changedTitle !== null ? <Text testID="answer-queue-changed" accessibilityLiveRegion="polite" style={muted}>
        {t("answerQueue.changed", { title: changedTitle })}
      </Text> : null}
      {active ? <QueueCard key={rowKey(active)} row={active} title={titleFor(active)} tokens={tokens} compact={layout.compact}
        hostId={host.id} agents={agents} advance={advance}
        missingFromScan={list.status === "ready" && !list.rows.some(row => rowKey(row) === rowKey(active))} />
        : list.status === "loading" || refreshing ? <Text accessibilityLiveRegion="polite" style={muted}>{t("answerQueue.loading")}</Text>
        : list.status === "ready" && !next ? <Text testID="answer-queue-empty" accessibilityLiveRegion="polite" style={body}>
          {t(rows.length ? "answerQueue.allSkipped" : "answerQueue.empty")}
        </Text> : null}
    </View>
  </View>;
}

type CardLoad =
  | { status: "loading" | "error" }
  | { status: "ready"; row: UnansweredQuestionRow; reply: QueueReply; handle: PaseoAgentHandle };

type AgentBlock = "archived" | "running" | null;

function QueueCard({ row, title, tokens, compact, hostId, agents, advance, missingFromScan }: {
  row: UnansweredQuestionRow;
  title: string;
  tokens: ExtendedThemeTokens;
  compact: boolean;
  hostId: string;
  agents: ReturnType<typeof usePaseo>["agents"];
  advance(row: UnansweredQuestionRow, reason: AdvanceReason, title: string): void;
  missingFromScan: boolean;
}) {
  const { t } = useTranslation(messages);
  const { agentId, askedAt } = row;
  const [load, setLoad] = React.useState<CardLoad>({ status: "loading" });
  const [attempt, setAttempt] = React.useState(0);
  const [checkAttempt, setCheckAttempt] = React.useState(0);
  const [checkFailed, setCheckFailed] = React.useState(false);
  const lifecycle = React.useMemo(() => ({
    mounted: false, retired: false, dispatching: false, blocked: null as AgentBlock, running: false, missingFromScan: false, revision: 0,
  }), [row]);
  const [agentUpdate, setAgentUpdate] = React.useState<{ row: UnansweredQuestionRow; block: AgentBlock } | null>(null);
  const running = useAgent(agentId, agent => agent.status === "running");
  const ready = load.status === "ready" && load.row === row;
  const rawBlock = agentUpdate?.row === row ? agentUpdate.block
    : (running ?? (ready && load.reply.running)) ? "running" : null;
  const previousBlock = React.useRef<AgentBlock>(null);
  React.useEffect(() => {
    // Share the turn-end transition with the composer and the agent stream.
    if (rawBlock === "running") noteComposerAnswerStatus(agentId, "running");
    if (previousBlock.current === "running" && rawBlock === null) noteComposerAnswerStatus(agentId, "idle");
    previousBlock.current = rawBlock;
  }, [agentId, rawBlock]);
  const queueSupported = useAnswerQueueSupport(ready ? load.handle : null, rawBlock === "running");
  const queueing = rawBlock === "running" && queueSupported;
  const blocked = queueing ? null : rawBlock;
  lifecycle.blocked = blocked;
  if (lifecycle.running !== (rawBlock === "running")) {
    lifecycle.running = rawBlock === "running";
    lifecycle.revision++;
  }
  lifecycle.missingFromScan = missingFromScan && !queueing;
  const session = useOptionSession(agentId, askedAt);
  const sent = ready && session?.replyText === load.reply.text && session.sendState === "sent";
  const queued = session?.sendState === "queued" && (row.replyText === undefined || session.replyText === row.replyText);
  const body = { color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi };
  const retire = React.useCallback((reason: AdvanceReason) => {
    if (lifecycle.retired) return;
    lifecycle.retired = true;
    cancelQueueSendHold(agentId, askedAt);
    advance(row, reason, title);
  }, [agentId, askedAt, advance, row, title, lifecycle]);
  React.useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    lifecycle.mounted = true;
    setLoad({ status: "loading" });
    void (async () => {
      try {
        const handle = agents.ref({ kind: "agent", key: agentId, hostId, id: agentId });
        if (handle.id !== agentId) throw new Error("Conversation identity changed");
        // The plugin snapshot exposes running but not archive state. The bound handle
        // also sees archive and removal events when the host publishes them.
        unsubscribe = handle.subscribe?.(update => {
          if (cancelled || lifecycle.retired) return;
          const block = update.kind === "remove" || update.agent.archivedAt ? "archived"
            : update.agent.status === "running" ? "running" : null;
          lifecycle.running = block === "running";
          lifecycle.revision++;
          lifecycle.blocked = lifecycle.running && canQueueAnswer(handle) ? null : block;
          setAgentUpdate({ row, block });
        });
        const pending = getOptionSessionAt(agentId, askedAt);
        let reply = pending?.sendState === "queued" && (row.replyText === undefined || pending.replyText === row.replyText)
          ? { at: askedAt, text: pending.replyText, running: false }
          : await readQueueReply(handle, true);
        if (reply?.running && !await checkAnswerQueueSupport(handle)) reply = null;
        if (cancelled || lifecycle.retired) return;
        if (!reply || reply.at !== askedAt || (row.replyText !== undefined && row.replyText !== reply.text)) {
          retire("changed");
          return;
        }
        publishAssistantReply(agentId, reply, true);
        const card = getOptionSession(agentId, askedAt);
        if (!card) { retire("changed"); return; }
        if (!card.queueReply || card.replyText !== reply.text) throw new Error("Could not bind the question");
        setLoad({ status: "ready", row, handle, reply });
        resumeQueuedAnswer(agentId, askedAt, handle);
      } catch {
        if (!cancelled && !lifecycle.retired) setLoad({ status: "error" });
      }
    })();
    return () => { lifecycle.mounted = false; cancelled = true; unsubscribe?.(); };
  }, [agents, hostId, row, agentId, askedAt, attempt, retire, lifecycle]);

  // A complete scan is authoritative about absent rows. Do not interrupt a dispatch
  // already handed to the host or hide the resulting receipt.
  React.useEffect(() => {
    if (sent || queued || lifecycle.dispatching) return;
    if (lifecycle.missingFromScan) { retire("changed"); return; }
    if (!ready) return;
    if (!session || session.dismissed) retire("dismissed");
    else if (session.replyText !== load.reply.text || session.readOnly || session.superseded || !getOptionSession(agentId, askedAt)) retire("changed");
  }, [ready, sent, queued, session, missingFromScan, queueing, load, agentId, askedAt, retire, lifecycle]);

  React.useEffect(() => {
    setCheckFailed(false);
    if (!ready || !rawBlock || sent || queued || lifecycle.retired || lifecycle.dispatching) return;
    let cancelled = false;
    void (async () => {
      try {
        const supported = rawBlock === "running" && await checkAnswerQueueSupport(load.handle);
        const fresh = await readQueueReply(load.handle, supported);
        if (cancelled || lifecycle.retired || lifecycle.dispatching || getOptionSessionAt(agentId, askedAt)?.sendState === "queued") return;
        if (!fresh || fresh.at !== load.reply.at || fresh.text !== load.reply.text) { retire("changed"); return; }
        if (supported) return;
      } catch {
        // A failed read cannot tell us the question is gone. Keep the answers for retry.
      }
      if (!cancelled && !lifecycle.retired && !lifecycle.dispatching) setCheckFailed(true);
    })();
    return () => { cancelled = true; };
  }, [ready, rawBlock, sent, queued, load, checkAttempt, retire, lifecycle, agentId, askedAt]);

  React.useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => retire("sent"), QUEUE_RECEIPT_MS);
    return () => clearTimeout(timer);
  }, [sent, retire]);

  const isCurrent = () => ready && lifecycle.mounted && !lifecycle.retired && !lifecycle.missingFromScan
    && getOptionSessionAt(agentId, askedAt)?.replyText === load.reply.text;

  const send: GuardedOptionSender = async (text, queueAnswer, retryMessageId) => {
    const checkFailure = () => new AnswerNotDispatchedError(t("answerQueue.checkFailed"));
    if (!ready || lifecycle.retired || lifecycle.missingFromScan) throw checkFailure();
    const { handle, reply } = load;
    const revision = lifecycle.revision;
    let fresh: QueueReply | null;
    try {
      fresh = await readQueueReply(handle, true);
      if (fresh?.running && !canQueueAnswer(handle) && !await checkAnswerQueueSupport(handle)) fresh = null;
    }
    catch { throw checkFailure(); }
    const card = getOptionSessionAt(agentId, askedAt);
    if (!fresh || fresh.at !== reply.at || fresh.text !== reply.text
      || !card?.sending || card.replyText !== reply.text || !getOptionSession(agentId, askedAt)
      || hasObservedHumanResponse(agentId, askedAt)) {
      if (lifecycle.mounted) retire("changed");
      throw new AnswerNotDispatchedError(t("answerQueue.changed", { title }));
    }
    if (lifecycle.retired || lifecycle.missingFromScan || lifecycle.blocked === "archived"
      || (lifecycle.blocked === "running" && !canQueueAnswer(handle))) throw checkFailure();
    lifecycle.dispatching = true;
    try {
      if (fresh.running || (lifecycle.running && lifecycle.revision !== revision)) {
        if (!canQueueAnswer(handle)) throw checkFailure();
        await queueAnswer(handle);
      } else {
        // Keep the card's provenance without registering this screen's send for a turn receipt.
        const messageId = retryMessageId ?? answerMessageId(askedAt);
        await (messageId ? handle.send(text, { messageId, activeTurnBehavior: "interrupt" }) : handle.send(text));
      }
    } finally {
      lifecycle.dispatching = false;
    }
  };

  return <View testID="answer-queue-active" style={{ flex: 1, minHeight: 0, gap: 8 }}>
    <Text accessibilityRole="header" style={{ ...body, fontWeight: "700" }} numberOfLines={2}>{title}</Text>
    {sent ? <Text testID="answer-queue-receipt" accessibilityLiveRegion="polite" style={body}>{t("answerQueue.sent", { title })}</Text>
      : ready ? <>
        <OptionCard agentId={agentId} at={askedAt} compact={compact} tokens={tokens} queue={{ title, send, blocked, queueing, isCurrent }} />
        {!queued && (blocked || checkFailed) ? <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
          {checkFailed ? <>
            <Text accessibilityRole="alert" style={body}>{t("answerQueue.checkFailed")}</Text>
            <Pressable testID="answer-queue-retry" accessibilityRole="button" onPress={() => setCheckAttempt(value => value + 1)} style={touch}><Text style={body}>{t("myMessages.retry")}</Text></Pressable>
          </> : null}
          <Pressable testID="answer-queue-skip" accessibilityRole="button" onPress={() => retire("skipped")} style={touch}><Text style={body}>{t("answerQueue.skip")}</Text></Pressable>
        </View> : null}
      </>
      : load.status !== "error" ? <>
        <Text style={body}>{t("answerQueue.loadingCard")}</Text>
        <Pressable testID="answer-queue-skip" accessibilityRole="button" onPress={() => retire("skipped")} style={touch}><Text style={body}>{t("answerQueue.skip")}</Text></Pressable>
      </>
      : <>
        <Text accessibilityRole="alert" style={body}>{t("answerQueue.checkFailed")}</Text>
        <Pressable testID="answer-queue-retry" accessibilityRole="button" onPress={() => setAttempt(value => value + 1)} style={touch}><Text style={body}>{t("myMessages.retry")}</Text></Pressable>
        <Pressable testID="answer-queue-skip" accessibilityRole="button" onPress={() => retire("skipped")} style={touch}><Text style={body}>{t("answerQueue.skip")}</Text></Pressable>
      </>}
  </View>;
}
