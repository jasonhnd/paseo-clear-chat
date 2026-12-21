import React from "react";
import { Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { useLatestTurnTps } from "../answer-context";
import { messages } from "../messages";
import { formatTokenCount } from "../turn-tps";

/**
 * One small grey read-only line above the composer: the last completed turn's output
 * tokens and whole-turn average speed, e.g. "Last turn 1,600 tokens · ~425 tokens/s".
 *
 * It is mounted as a composer pill item for every visible agent tab, so an ordinary
 * conversation without an answer card shows it too. The host puts this slot above the
 * composer, outside the chat timeline row stack. The reading is the same one the answer
 * card and the "This turn" panel show, restored across a reload from the plugin's own
 * saved copy. With no reading the item draws nothing. It is plain text: not pressable,
 * not focusable, and it never writes to the conversation or timeline.
 */
export function TurnTpsPill({ agentId, theme }: PluginComposerPillItemProps) {
  const { t } = useTranslation(messages);
  const reading = useLatestTurnTps(agentId);
  if (!reading) return null;
  const fontSize = theme.fontSize?.sm ?? 12;
  return (
    <View testID="turn-tps-pill" pointerEvents="none" style={{ paddingHorizontal: 6, paddingVertical: 2 }}>
      <Text
        testID="turn-tps-pill-line"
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
