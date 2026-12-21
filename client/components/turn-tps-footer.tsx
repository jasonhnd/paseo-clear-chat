import React from "react";
import { Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import type { PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { useLatestTurnTps } from "../answer-context";
import { messages } from "../messages";
import { formatTokenCount } from "../turn-tps";

/**
 * One small grey line at the bottom of a conversation's chat: the last completed turn's
 * output tokens and whole-turn average speed, e.g. "Last turn 1,600 tokens · ~425 tokens/s".
 *
 * The reading is the same one the answer card and the "This turn" panel show, restored
 * across a reload from the plugin's own saved copy. With no reading the line draws nothing.
 * It is plain, non-interactive text: no press handler, no focus target, and it never
 * writes anything to the conversation.
 */
export function TurnTpsFooter({ agentId, theme }: PluginChatFooterItemProps) {
  const { t } = useTranslation(messages);
  const reading = useLatestTurnTps(agentId);
  if (!reading) return null;
  const fontSize = theme.fontSize?.sm ?? 12;
  return (
    <View testID="turn-tps-footer" pointerEvents="none" style={{ paddingHorizontal: 12, paddingVertical: 4 }}>
      <Text
        testID="turn-tps-footer-line"
        style={{ color: theme.colors.foregroundMuted, fontSize, lineHeight: Math.round(fontSize * 1.4) }}
      >
        {t("answerCard.turnDetails.lastTurnTps", {
          tokens: formatTokenCount(reading.tokens),
          tps: reading.tokensPerSecond,
        })}
      </Text>
    </View>
  );
}
