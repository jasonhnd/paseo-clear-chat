import React from "react";
import { Pressable, Text, View } from "react-native";
import * as pluginClient from "@getpaseo/plugin/client";
import type { PluginButtonContentProps } from "@getpaseo/plugin/client";
import { useAgent, useTranslation } from "@getpaseo/plugin/client";
import { currentAnswerCard, useCurrentAnswerCard } from "../answer-feed";
import { answerCardHiddenWhileAgentRuns, useCurrentPillCard } from "../answer-pill";
import { useAnswerQueueSupport } from "../host-answer-queue";
import { composerQueueAgent, getOptionSessionAt, latestAssistantReplyAt, useAnswerFollowupAvailable, useLatestSentAnswer, useOptionSession } from "../option-session";
import { messages } from "../messages";
import { useEnhancerPreferences } from "../preferences";
import { dismissAnswerReceipt, formatReceiptTime, useAnswerReceipt, type AnswerReceipt } from "../answer-receipt";
import { useAnyAccessDenied } from "../access-denied-state";
import { answerOutcomeCopy } from "../answer-outcome-copy";
import { buildThemeTokens } from "./theme-tokens";
import { OptionCard } from "./option-card";
import type { ExtendedThemeTokens } from "./theme-tokens";

interface Composer {
  focus?(): Promise<void> | void;
}
const useComposers = (pluginClient as unknown as { useComposers?: (selector: { agentId: string }) => readonly Composer[] }).useComposers;

/**
 * The receipt panel opened from the strip that replaced the answer button.
 *
 * The quiet state offers the conversation, and every state can be closed.
 * A narrow panel wraps the line instead of widening the composer row.
 */
function AnswerReceiptPanel({ agentId, at, receipt, tokens, close }: {
  agentId: string;
  at: number;
  receipt: AnswerReceipt;
  tokens: ExtendedThemeTokens;
  close(): void;
}) {
  const { t } = useTranslation(messages);
  const composers = useComposers ? useComposers({ agentId }) : [];
  const openConversation = () => {
    const target = composers[0];
    if (typeof target?.focus === "function") {
      try {
        const result = target.focus();
        if (result && typeof (result as Promise<void>).catch === "function") void (result as Promise<void>).catch(() => {});
      } catch { /* The host may already have closed the conversation. */ }
      return;
    }
  };
  const dismiss = () => {
    dismissAnswerReceipt(agentId, at);
    close();
  };
  const accessDenied = useAnyAccessDenied();
  const outcomeCopy = receipt.outcome ? answerOutcomeCopy(receipt.outcome) : null;
  const label = outcomeCopy ? t(outcomeCopy[0], outcomeCopy[1]) : receipt.phase === "picked-up"
    ? t("answerCard.receiptPickedUp", { time: formatReceiptTime(receipt.pickedUpAt ?? at) })
    : receipt.phase === "quiet" ? t("answerCard.receiptQuiet")
    : receipt.phase === "error" ? t("answerCard.receiptError")
    : receipt.phase === "closed" ? t("answerCard.receiptClosed")
    : t("answerCard.receiptSent");
  return <View testID="option-receipt" style={{ paddingHorizontal: 12, paddingVertical: 10, gap: 6 }}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
      <Text testID="option-receipt-status" accessibilityLiveRegion="polite" style={{ color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(13), flexShrink: 1 }}>{label}</Text>
      {accessDenied && !receipt.outcome ? <Text testID="option-receipt-access-denied" style={{ color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) }}>{t("accessDenied.short")}</Text> : null}
    <Pressable testID="option-receipt-close" accessibilityRole="button" accessibilityLabel={t("answerCard.receiptDismiss")} onPress={dismiss} style={{ marginLeft: "auto", minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(18) }}>×</Text>
      </Pressable>
    </View>
    {receipt.phase === "quiet" ? <Pressable testID="option-receipt-open" accessibilityRole="button" onPress={openConversation} style={{ minHeight: 44, justifyContent: "center" }}>
      <Text style={{ color: tokens.accent, fontFamily: tokens.fontUi, fontSize: tokens.fs(13), fontWeight: "700" }}>{t("answerCard.receiptOpen")}</Text>
    </Pressable> : null}
  </View>;
}

/**
 * The whole answer card, drawn where the host opens a composer pill.
 *
 * On web the editable card scrolls its question area and keeps the footer visible inside
 * the host's popover or compact sheet. Sending uses the host's message API, not the composer.
 *
 * On hosts that cannot queue an answer, explain why the card is waiting.
 *
 * The open panel keeps its card until the reader chooses a newer one. The pill itself still
 * tracks the latest card or the receipt.
 *
 * The host marks a compact layout as a bottom sheet, where the card drops the keyboard hint.
 */
export function AnswerPillContent(props: PluginButtonContentProps & {
  onDock?(at: number): void;
  onKeepingCardChange?(keeping: boolean): void;
}) {
  const { t } = useTranslation(messages);
  const agentId = props.context === "agent" ? props.agentId : null;
  const compact = props.layout?.compact === true;
  const newest = useCurrentPillCard(agentId ?? "");
  const available = useCurrentAnswerCard(agentId ?? "");
  const [kept, setKept] = React.useState<{ agentId: string; workspaceId: string; at: number } | null>(null);
  const released = React.useRef<typeof kept>(null);
  const keptAt = kept !== released.current && kept?.agentId === agentId && kept.workspaceId === props.workspaceId ? kept.at : undefined;
  // A prose reply can hide the pill without ending either answer card.
  const newerAt = keptAt !== undefined && available && available.at > keptAt ? available.at : undefined;
  const at = keptAt ?? newest?.at;
  const session = useOptionSession(agentId ?? "", at);
  const newestSession = useOptionSession(agentId ?? "", newest?.at ?? newerAt);
  const status = useAgent(agentId ?? "", agent => agent.status);
  const queueSupported = useAnswerQueueSupport(agentId && status === "running" ? composerQueueAgent(agentId) : null, status === "running");
  const preferences = useEnhancerPreferences();
  const receiptAt = useLatestSentAnswer(agentId ?? "");
  const receipt = useAnswerReceipt(agentId ?? "", receiptAt ?? -1);
  const latestReply = latestAssistantReplyAt(agentId ?? "");
  const showReceipt = preferences.showAnswerReceipt !== false && !!receipt
    && !(receipt.phase === "sent" && latestReply !== null && latestReply > receiptAt!);
  const canFollowUp = useAnswerFollowupAvailable(agentId ?? "", receiptAt ?? -1, status);
  const answeredAt = canFollowUp ? receiptAt : null;
  const answered = useOptionSession(agentId ?? "", answeredAt ?? -1);
  const tokens = React.useMemo(() => buildThemeTokens(props.theme.colors, preferences), [props.theme, preferences]);
  const finished = keptAt !== undefined && (!session || session.dismissed || session.sendState === "sent");
  const keptEditable = keptAt !== undefined && !!session && !finished && !session.superseded
    && !session.readOnly && session.followupStatus !== "ended";
  const closeForNext = finished && newerAt !== undefined;
  const { onKeepingCardChange } = props;
  const keeping = keptAt !== undefined;
  React.useEffect(() => {
    onKeepingCardChange?.(keeping);
    return () => onKeepingCardChange?.(false);
  }, [keeping, onKeepingCardChange]);
  React.useEffect(() => {
    if (!closeForNext) return;
    // Finish this close without drawing the next card in the outgoing panel. Release
    // the kept card for the next render, even if the host never unmounts the content.
    queueMicrotask(() => { released.current = kept; });
    props.close();
  }, [closeForNext, kept, props.close]);
  if (kept && keptAt === undefined) setKept(null);
  if (!agentId || closeForNext) return null;
  if (!newest && !keptEditable && newerAt === undefined) {
    if (finished && answeredAt !== keptAt) setKept(null);
    return <>
      {showReceipt && !answered?.postSend ? <AnswerReceiptPanel agentId={agentId} at={receiptAt!} receipt={receipt} tokens={tokens} close={props.close} /> : null}
      {answeredAt !== null ? <OptionCard key={answeredAt} agentId={agentId} at={answeredAt} tokens={tokens} surface="popover" compact={compact} onClose={props.close} /> : null}
    </>;
  }
  if (answerCardHiddenWhileAgentRuns(newestSession, status, queueSupported) || answerCardHiddenWhileAgentRuns(session, status, queueSupported)) {
    return <Text testID="option-pill-waiting" style={{ color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(13), paddingVertical: 8 }}>{t("answerCard.waitingForReply")}</Text>;
  }
  if (at === undefined || !session || (newest && newest.at < at)) return null;
  // Mounting the host panel starts a new view. Don't capture a card from the running placeholder.
  if (keptAt === undefined) setKept({ agentId, workspaceId: props.workspaceId, at });
  const newerQuestion = newerAt !== undefined ? <Pressable testID="option-show-newer" accessibilityRole="button"
    onPress={() => {
      const latest = currentAnswerCard(agentId);
      if (!latest || latest.at <= at || answerCardHiddenWhileAgentRuns(getOptionSessionAt(agentId, latest.at), status, queueSupported)) return;
      setKept({ agentId, workspaceId: props.workspaceId, at: latest.at });
    }} style={{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center" }}>
    <Text style={{ color: tokens.accent, fontFamily: tokens.fontUi, fontSize: tokens.fs(13), textDecorationLine: "underline" }}>{t("answerCard.newerQuestion")}</Text>
  </Pressable> : undefined;
  if (session.superseded) return newerQuestion ? <View style={{ padding: 12 }}>
    <Text testID="option-ended-message" style={{ color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(13) }}>{t("answerCard.endedMessage")}</Text>
    {newerQuestion}
  </View> : null;
  // A composer popover is already over the right conversation. Close it to reveal the chat.
  const card = <OptionCard key={at} agentId={agentId} serverId={props.host?.id} at={at} tokens={tokens} surface="popover" compact={compact} keptEditable={keptEditable}
    openAgent={props.close}
    newerQuestion={session.readOnly ? undefined : newerQuestion}
    onClose={props.close}
    onDock={!compact && !newerQuestion && newest?.at === at && props.onDock ? () => props.onDock?.(at) : undefined} />;
  // Keep the action outside a read-only card's disabled accessibility subtree.
  return session.readOnly && newerQuestion ? <>{newerQuestion}{card}</> : card;
}
