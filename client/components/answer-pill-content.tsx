import React from "react";
import { Pressable, Text, View } from "react-native";
import * as pluginClient from "@getpaseo/plugin/client";
import type { PluginButtonContentProps } from "@getpaseo/plugin/client";
import { useAgent, useTranslation } from "@getpaseo/plugin/client";
import { answerCardHiddenWhileAgentRuns, useCurrentPillCard } from "../answer-pill";
import { useAnswerQueueSupport } from "../host-answer-queue";
import { composerQueueAgent } from "../option-session";
import { useLatestSentAnswer, useOptionSession } from "../option-session";
import { messages } from "../messages";
import { useEnhancerPreferences } from "../preferences";
import { dismissAnswerReceipt, formatReceiptTime, useAnswerReceipt, type AnswerReceipt } from "../answer-receipt";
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
 * It never draws the card: the answer is already sent. The quiet state offers the
 * conversation, and every state can be closed. A narrow panel wraps the line instead of
 * widening the composer row.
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
 * The host surface is the scroll container (max 440 high, a sheet on compact layouts), so the
 * card keeps no timeline spacing of its own and no footer of its own. Sending goes to the
 * host's message API (`option-session` keeps its sender), not through this popover.
 *
 * On hosts that cannot queue an answer, explain why the card is waiting.
 *
 * Once the answer is sent the button no longer opens a card: the same pill becomes the
 * receipt strip, and this body draws only that receipt. A newer answer card takes the pill
 * back.
 *
 * The host marks a compact layout as a bottom sheet, where the card drops the keyboard hint.
 */
export function AnswerPillContent(props: PluginButtonContentProps & { onDock?(at: number): void }) {
  const { t } = useTranslation(messages);
  const agentId = props.context === "agent" ? props.agentId : null;
  const compact = props.layout?.compact === true;
  const card = useCurrentPillCard(agentId ?? "");
  const session = useOptionSession(agentId ?? "", card?.at);
  const status = useAgent(agentId ?? "", agent => agent.status);
  const queueSupported = useAnswerQueueSupport(agentId && status === "running" ? composerQueueAgent(agentId) : null, status === "running");
  const preferences = useEnhancerPreferences();
  const receiptAt = useLatestSentAnswer(agentId ?? "");
  const receipt = useAnswerReceipt(agentId ?? "", receiptAt ?? -1);
  const tokens = React.useMemo(() => buildThemeTokens(props.theme.colors, preferences), [props.theme, preferences]);
  if (!agentId) return null;
  if (!card) {
    if (!receipt || preferences.showAnswerReceipt === false) return null;
    return <AnswerReceiptPanel agentId={agentId} at={receiptAt!} receipt={receipt} tokens={tokens} close={props.close} />;
  }
  if (answerCardHiddenWhileAgentRuns(session, status, queueSupported)) {
    return <Text testID="option-pill-waiting" style={{ color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(13), paddingVertical: 8 }}>{t("answerCard.waitingForReply")}</Text>;
  }
  return <OptionCard agentId={agentId} at={card.at} tokens={tokens} surface="popover" compact={compact}
    onDock={!compact && props.onDock ? () => props.onDock?.(card.at) : undefined} />;
}
