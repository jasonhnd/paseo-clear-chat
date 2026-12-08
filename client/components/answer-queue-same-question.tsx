import React from "react";
import { Pressable, Text, View } from "react-native";
import type { UnansweredQuestionRow } from "../../shared/unanswered-questions";
import type { Translate } from "../translation";
import type { ExtendedThemeTokens } from "./theme-tokens";

/** A short hint names at most three conversations; the count still tells the whole story. */
const MAX_NAMES = 3;

/**
 * Columns a name may take before it ends in an ellipsis. Han, kana, hangul, full-width
 * forms and emoji take about twice the width of a Latin letter, so three long names cannot
 * wrap the hint into a paragraph and push the card down the screen.
 */
const NAME_MAX_COLUMNS = 20;
const WIDE_CHARACTER = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u;

/** A name on one line: line breaks fold, and a long name ends in an ellipsis. */
function namePreview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const characters = [...flat];
  let columns = 0;
  for (let index = 0; index < characters.length; index += 1) {
    columns += WIDE_CHARACTER.test(characters[index]!) ? 2 : 1;
    if (columns > NAME_MAX_COLUMNS) return `${characters.slice(0, index).join("")}…`;
  }
  return flat;
}

/**
 * One grey line above the queue's current card naming the other conversations that are
 * waiting on the same question. It only points: a name is a button that selects that row
 * through the queue's own row-selection path, so the card, focus and list behave exactly
 * as if the row had been clicked. Nothing is answered, copied or reordered, and the
 * question text itself is not repeated here.
 *
 * A name is a 44px target and stays on one line; while the card is counting down or
 * sending, every name is disabled and drawn muted, exactly like the rows and the card.
 */
export function SameQuestionHint({ rows, titleFor, onPick, disabled, t, tokens }: {
  rows: UnansweredQuestionRow[];
  titleFor(row: UnansweredQuestionRow): string;
  onPick(row: UnansweredQuestionRow): void;
  disabled: boolean;
  t: Translate;
  tokens: ExtendedThemeTokens;
}) {
  if (!rows.length) return null;
  const muted = { color: tokens.foregroundMuted, fontSize: tokens.fs(13), fontFamily: tokens.fontUi };
  const label = rows.length === 1
    ? t("answerQueue.sameQuestionOne")
    : t("answerQueue.sameQuestion", { count: rows.length });
  // A Latin sentence ending in a colon needs a space before the first name; the full-width
  // colon the Chinese and Japanese lines end with does not, and a space there reads wrong.
  const gap = /:\s*$/.test(label) ? " " : "";
  return <View testID="answer-queue-same-question" style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
    <Text style={muted}>{`${label}${gap}`}</Text>
    {rows.slice(0, MAX_NAMES).map((row, index) => <React.Fragment key={`${row.agentId}\u0000${row.askedAt}`}>
      {index > 0 ? <Text style={muted}> · </Text> : null}
      <Pressable testID="answer-queue-same-question-name" accessibilityRole="button"
        accessibilityState={{ disabled }} disabled={disabled} onPress={() => onPick(row)}
        style={{ minHeight: 44, minWidth: 44, justifyContent: "center" }}>
        <Text style={{ ...muted, color: disabled ? tokens.foregroundMuted : tokens.accent }}
          numberOfLines={1}>{namePreview(titleFor(row))}</Text>
      </Pressable>
    </React.Fragment>)}
    <Text style={muted}> ›</Text>
  </View>;
}
