import React from "react";
import { Pressable, Text } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { messages } from "../messages";
import type { ExtendedThemeTokens } from "./theme-tokens";

export function AnswerQueueEntry({ open, tokens }: { open?: () => void; tokens: ExtendedThemeTokens }) {
  const { t } = useTranslation(messages);
  if (!open) return null;
  return <Pressable testID="my-messages-answer-queue" accessibilityRole="button" onPress={open} style={{
    minHeight: 44, justifyContent: "center", paddingHorizontal: 12,
    borderRadius: 8, backgroundColor: tokens.surface1, borderWidth: 1, borderColor: tokens.border,
  }}>
    <Text style={{ color: tokens.foreground, fontSize: tokens.fs(14), fontFamily: tokens.fontUi }}>{t("answerQueue.title")}</Text>
  </Pressable>;
}
