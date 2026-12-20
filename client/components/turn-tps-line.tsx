import React from "react";
import { Text, View } from "react-native";
import { useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { messages } from "../messages";
import { getEnhancerPreferences } from "../preferences";
import { formatTokenCount } from "../turn-tps";
import { buildThemeTokens } from "./theme-tokens";
import type { turnTpsDataSchema } from "../../shared/turn-tps";
import type { z } from "zod";

type TurnTpsData = z.output<typeof turnTpsDataSchema>;

/**
 * One quiet line under a finished answer: the turn's tokens and approximate speed.
 * The reading is stored as a plugin timeline row, so it stays with the conversation.
 */
export function TurnTpsLine({ item, theme }: PluginTimelineItemProps<TurnTpsData>) {
  const { t } = useTranslation(messages);
  const data = item?.data;
  if (!data || typeof data.tokens !== "number" || typeof data.tps !== "number") return null;
  const tokens = buildThemeTokens(theme?.colors, getEnhancerPreferences());
  return (
    <View testID="turn-tps-line" style={{ paddingHorizontal: 4, paddingVertical: 2 }}>
      <Text testID="turn-tps-text" style={{ color: tokens.foregroundMuted, fontSize: tokens.fs(12), lineHeight: tokens.fs(16) }}>
        {t("answerCard.turnDetails.tps", { tokens: formatTokenCount(data.tokens), tps: data.tps })}
      </Text>
    </View>
  );
}
