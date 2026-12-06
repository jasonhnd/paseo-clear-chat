import React from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { decisionLetterLabel } from "../../shared/decision-ledger";
import type { DecisionRecallMatch } from "../../shared/decision-recall";
import { choiceDiffersFromLast } from "../last-decision";
import { messages } from "../messages";
import { localDayKey } from "../my-messages-calendar";
import { formatMonthDay } from "../my-messages-calendar-labels";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * The grey line under a repeated question: what the same question was answered in this
 * project last time, with the date and the conversation it came from. The line states a fact
 * about the ledger, never a recommendation; pressing it opens the earlier question and every
 * option it offered, so the person can judge whether the contexts are the same.
 *
 * A chosen option whose own text differs from the earlier answer adds one line saying so.
 * When offered, the separate reuse button selects the earlier choices without sending.
 */

const PREVIEW_LIMIT = 120;

function preview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_LIMIT ? `${flat.slice(0, PREVIEW_LIMIT - 1).trimEnd()}…` : flat;
}

export interface LastDecisionHintProps {
  match: DecisionRecallMatch;
  /** The option text chosen on this card, if any; only used for the difference line. */
  chosenText?: string;
  onReuse?: () => void;
  tokens: ExtendedThemeTokens;
}

export function LastDecisionHint({ match, chosenText, onReuse, tokens }: LastDecisionHintProps) {
  const { t, locale } = useTranslation(messages);
  const [open, setOpen] = React.useState(false);
  const title = match.title?.trim() || t("answerCard.lastTimeUntitled");
  const date = formatMonthDay(locale, localDayKey(match.at));
  const letters = decisionLetterLabel(match);
  const line = t("answerCard.lastTime", {
    date,
    title,
    letter: letters,
    text: preview(match.optionText),
  });
  const different = chosenText !== undefined && choiceDiffersFromLast(match.optionText, chosenText);
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12), lineHeight: tokens.fs(17) };
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(12), lineHeight: tokens.fs(17) };
  return (
    <View testID="option-last-time-block" style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 }}>
        <Pressable
          testID="option-last-time-toggle"
          accessibilityRole="button"
          accessibilityLabel={line}
          accessibilityHint={open ? t("answerCard.lastTimeCollapse") : t("answerCard.lastTimeExpand")}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(value => !value)}
          style={{ flexGrow: 1, flexShrink: 1, flexBasis: onReuse ? 150 : "100%", minHeight: 44, justifyContent: "center" }}
        >
          <Text testID="option-last-time" selectable style={muted}>{line}</Text>
        </Pressable>
        {onReuse ? (
          <Pressable
            testID="option-last-time-reuse"
            accessibilityRole="button"
            onPress={onReuse}
            style={{ maxWidth: "100%", minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }}
          >
            <Text style={{ ...body, fontWeight: "600" }}>{t("answerCard.lastTimeReuse", { letter: letters })}</Text>
          </Pressable>
        ) : null}
      </View>
      {different ? (
        <Text testID="option-last-time-different" style={{ ...muted, color: tokens.foreground, fontWeight: "600" }}>
          {t("answerCard.lastTimeDifferent")}
        </Text>
      ) : null}
      {open ? (
        <View testID="option-last-time-detail" style={{ gap: 3, paddingTop: 2 }}>
          <Text style={{ ...muted, fontWeight: "600" }}>{t("answerCard.lastTimeQuestion")}</Text>
          <Text selectable style={body}>{match.questionText}</Text>
          {match.options.map(option => (
            <Text key={option.letter} selectable style={body}>
              {`${option.letter} — ${option.text}`}
            </Text>
          ))}
          <Text testID="option-last-time-chosen" style={muted}>
            {t("answerCard.lastTimeChosen", { letter: letters })}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
