import React from "react";
import { Pressable, Text, View } from "react-native";
import type { UnansweredQuestionRow } from "../../shared/unanswered-questions";
import { queueRowKey, type PrerequisiteView } from "../answer-queue-prerequisite";
import type { Translate } from "../translation";
import type { ExtendedThemeTokens } from "./theme-tokens";

const touch = { minHeight: 44, minWidth: 44, paddingHorizontal: 10, justifyContent: "center" as const };
const line = { flexDirection: "row" as const, alignItems: "center" as const, flexWrap: "wrap" as const, gap: 8 };

/**
 * What the bar calls the other card: the question it asks, which is what the reader is
 * going there to answer. The conversation title stays in the picker, where two cards of
 * the same conversation have to be told apart.
 */
function prerequisiteTitle(row: UnansweredQuestionRow, t: Translate): string {
  return row.firstQuestionTitle.trim() || row.title?.trim() || t("myMessages.screenUntitled");
}

/**
 * The dependent card's one-line order. Waiting: opens the first card. Sent: states the
 * confirmed send as plain status; the queue has already returned to this card, so the
 * line opens nothing. Missing/unverified: says so and offers Remove, never pretending
 * the card was answered.
 */
export function PrerequisiteBar({ view, tokens, t, onOpen, onClear }: {
  view: PrerequisiteView;
  tokens: ExtendedThemeTokens;
  t: Translate;
  onOpen(row: UnansweredQuestionRow): void;
  onClear(): void;
}) {
  const body = { color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi };
  const small = { ...body, fontSize: tokens.fs(13) };
  const clear = <Pressable testID="answer-queue-prerequisite-clear" accessibilityRole="button" onPress={onClear} style={touch}>
    <Text style={{ ...small, color: tokens.accent }}>{t("answerQueue.prerequisiteClear")}</Text>
  </Pressable>;
  if (view.status === "missing" || view.status === "unverified") {
    return <View testID="answer-queue-prerequisite" style={line}>
      <Text testID={view.status === "missing" ? "answer-queue-prerequisite-missing" : "answer-queue-prerequisite-unverified"}
        accessibilityLiveRegion="polite" style={{ ...small, color: tokens.foregroundMuted }}>
        {t(view.status === "missing" ? "answerQueue.prerequisiteMissing" : "answerQueue.prerequisiteUnverified")}
      </Text>
      {clear}
    </View>;
  }
  if (view.status === "sent") {
    // Status only: the confirmed send already moved the queue back to the card that was
    // waiting for that answer, so there is nothing left for this line to open.
    return <View testID="answer-queue-prerequisite" style={line}>
      <Text testID="answer-queue-prerequisite-sent" accessibilityLiveRegion="polite"
        style={{ ...small, color: tokens.foregroundMuted }}>
        {t("answerQueue.prerequisiteSent")}
      </Text>
      {clear}
    </View>;
  }
  return <View testID="answer-queue-prerequisite" style={line}>
    <Pressable testID="answer-queue-prerequisite-link" accessibilityRole="button" onPress={() => onOpen(view.row)} style={touch}>
      <Text style={{ ...small, color: tokens.accent }}>
        {t("answerQueue.prerequisiteLink", { title: prerequisiteTitle(view.row, t) })}
      </Text>
    </Pressable>
    {clear}
  </View>;
}

/** A folded panel inside the card: pick the question that has to come first. */
export function PrerequisitePicker({ rows, tokens, t, onPick, onCancel }: {
  rows: readonly UnansweredQuestionRow[];
  tokens: ExtendedThemeTokens;
  t: Translate;
  onPick(row: UnansweredQuestionRow): void;
  onCancel(): void;
}) {
  const body = { color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi };
  const small = { ...body, fontSize: tokens.fs(13), color: tokens.foregroundMuted };
  return <View testID="answer-queue-prerequisite-picker" style={{
    flexShrink: 0, gap: 4, padding: 8, borderRadius: 8, backgroundColor: tokens.surface1,
  }}>
    <Text style={{ ...body, fontWeight: "700" }}>{t("answerQueue.prerequisitePickerTitle")}</Text>
    <Text style={small}>{t("answerQueue.prerequisitePickerHint")}</Text>
    {rows.map(row => {
      const title = row.title?.trim() || t("myMessages.screenUntitled");
      return <Pressable key={queueRowKey(row)} testID="answer-queue-prerequisite-candidate" accessibilityRole="button"
        accessibilityLabel={title} onPress={() => onPick(row)} style={{ ...touch, alignItems: "stretch" }}>
        <Text style={body} numberOfLines={2}>{`${title} · ${row.firstQuestionTitle.trim()}`}</Text>
      </Pressable>;
    })}
    <Pressable testID="answer-queue-prerequisite-cancel" accessibilityRole="button" onPress={onCancel}
      style={{ ...touch, alignSelf: "flex-start" }}>
      <Text style={{ ...small, color: tokens.accent }}>{t("answerQueue.prerequisiteCancel")}</Text>
    </Pressable>
  </View>;
}
