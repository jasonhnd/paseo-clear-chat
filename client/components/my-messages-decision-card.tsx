import React from "react";
import { Pressable, Text, View } from "react-native";
import { decisionAnswerLabel, decisionLetterLabel, formatDecisionCopy } from "../../shared/decision-ledger";
import type { HistoryDecision } from "../../shared/history-rpc";
import type { Translate } from "../translation";
import { plainCardText } from "./inline-card-markdown";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * One decision as a small card under the day.
 *
 * The card shows the time and conversation, the question's title, the letter and the option's
 * own text, and anything the person added after the answer. A long option is cut to two lines
 * with a control that opens it; nothing is cut silently. An answer the card could not pair
 * with a question says so and keeps the person's own words instead of naming an option.
 *
 * Pressing the body opens the conversation; the copy control is a sibling, not inside the
 * pressable body, so copying never navigates.
 */

export interface DecisionCardProps {
  decision: HistoryDecision;
  /** The local day key and clock the card shows and copies. */
  day: string;
  time: string;
  tokens: ExtendedThemeTokens;
  t: Translate;
  /** The interface language, used for the weekday in a change line. */
  locale: string;
  compact: boolean;
  /** Absent when the host has no navigation; the body then copies instead. */
  onOpen?: () => void;
  onCopy(text: string): void;
  untitled: string;
}

/** Longer than this (or any line break) means the option is shown cut, with a control. */
const LONG_OPTION = 140;
const PATH_DISPLAY_LIMIT = 36;

/** "Tue" / "周二" / "火" for the instant of an earlier or later answer. */
function weekdayOf(locale: string, at: number): string {
  try {
    return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(at));
  } catch {
    return new Intl.DateTimeFormat("en", { weekday: "short" }).format(new Date(at));
  }
}

function shortPath(path: string): string {
  const characters = Array.from(path);
  if (characters.length <= PATH_DISPLAY_LIMIT) return path;
  // Keep the start and the filename ending, even before the whole line is ellipsized.
  return `${characters.slice(0, 15).join("")}…${characters.slice(-(PATH_DISPLAY_LIMIT - 16)).join("")}`;
}

function outcomeLine(outcome: HistoryDecision["outcome"], t: Translate): { text: string; more?: string } | undefined {
  if (!outcome) return undefined;
  if (outcome.kind === "inProgress") return { text: t("myMessages.decisions.outcome.inProgress") };
  if (outcome.kind === "failed") return { text: t("myMessages.decisions.outcome.failed") };
  if (outcome.kind === "canceled") return { text: t("myMessages.decisions.outcome.canceled") };
  if (outcome.filePaths === null) return { text: t("myMessages.decisions.outcome.incomplete") };
  if (outcome.filePaths === undefined || outcome.files === undefined) return undefined;
  if (outcome.files === 0) return { text: t("myMessages.decisions.outcome.noFiles") };
  const count = outcome.files - outcome.filePaths.length;
  return {
    text: t("myMessages.decisions.outcome.changed", { files: outcome.filePaths.map(shortPath).join(", ") }),
    ...(count > 0 ? { more: t("myMessages.decisions.outcome.more", { count }) } : {}),
  };
}

export function DecisionCard({
  decision, day, time, tokens, t, locale, compact, onOpen, onCopy, untitled,
}: DecisionCardProps) {
  const [expanded, setExpanded] = React.useState(false);
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const title = decision.title?.trim() ? decision.title : untitled;
  const questionTitle = plainCardText(decision.questionTitle ?? "").trim();
  const option = decision.optionText ?? "";
  const long = option.length > LONG_OPTION || option.includes("\n");
  const answer = decisionAnswerLabel(decision);
  const letters = decisionLetterLabel(decision);
  const outcome = outcomeLine(decision.outcome, t);
  // A change names the answer it replaced; the replaced answer names the change. Both stay
  // visible, so the week list can show only the last answer without erasing the first. The
  // weekday is the change's own day, as the design writes it (`changed from B · Tue`).
  const changedFrom = decision.changedFrom
    ? t("myMessages.decisions.changedFrom", {
      letter: decisionLetterLabel(decision.changedFrom),
      day: weekdayOf(locale, decision.at),
    })
    : null;
  const supersededBy = decision.supersededBy
    ? t("myMessages.decisions.changedTo", {
      letter: decisionLetterLabel(decision.supersededBy),
      day: weekdayOf(locale, decision.supersededBy.at),
    })
    : null;
  const copyText = formatDecisionCopy(decision, day, time, title, {
    chose: (letter, text) => t("myMessages.decisions.copyChoice", { letter, text }),
    unmatched: value => t("myMessages.decisions.copyUnmatched", { answer: value }),
    ambiguous: (value, count) => t("myMessages.decisions.ambiguous", { answer: value, count }),
    note: value => t("myMessages.decisions.copyNote", { note: value }),
  });
  return (
    <View
      testID="my-messages-decision-card"
      style={{
        paddingVertical: 8,
        paddingHorizontal: compact ? 8 : 10,
        borderRadius: 8,
        backgroundColor: tokens.surface1,
        gap: 4,
        borderWidth: 1,
        borderColor: tokens.borderSubtle,
      }}
    >
      <Pressable
        testID="my-messages-decision-body"
        accessibilityRole="button"
        accessibilityLabel={`${time}, ${title}, ${decision.unmatched
          ? (decision.ambiguousQuestions
            ? t("myMessages.decisions.ambiguous", { answer: letters, count: decision.ambiguousQuestions })
            : t("myMessages.decisions.unmatched", { answer }))
          : t("myMessages.decisions.choice", { letter: letters, text: option })}${decision.note?.trim()
          ? `, ${t("myMessages.decisions.note", { note: decision.note.trim() })}`
          : ""}${changedFrom ? `, ${changedFrom}` : ""}${supersededBy ? `, ${supersededBy}` : ""}${outcome ? `, ${outcome.text}${outcome.more ? ` ${outcome.more}` : ""}` : ""}`}
        accessibilityHint={onOpen ? t("myMessages.screenOpenHint") : t("myMessages.copy")}
        onPress={() => { if (onOpen) onOpen(); }}
        style={{ gap: 3 }}
      >
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text style={muted}>{time}</Text>
          <Text style={{ ...muted, flex: 1 }} numberOfLines={1}>{title}</Text>
        </View>
        {questionTitle ? (
          <Text testID="my-messages-decision-question" style={{ ...body, fontSize: tokens.fs(13) }} numberOfLines={2}>
            {questionTitle}
          </Text>
        ) : null}
        {decision.unmatched ? (
          <Text testID="my-messages-decision-unmatched" style={body}>
            {decision.ambiguousQuestions
              ? t("myMessages.decisions.ambiguous", { answer: letters, count: decision.ambiguousQuestions })
              : t("myMessages.decisions.unmatched", { answer })}
          </Text>
        ) : (
          <Text testID="my-messages-decision-choice" style={body} numberOfLines={expanded ? undefined : 2}>
            {t("myMessages.decisions.choice", { letter: letters, text: option })}
          </Text>
        )}
        {decision.note?.trim() ? (
          <Text testID="my-messages-decision-note" style={muted}>{t("myMessages.decisions.note", { note: decision.note.trim() })}</Text>
        ) : null}
        {changedFrom ? (
          <Text testID="my-messages-decision-changed-from" style={muted}>{changedFrom}</Text>
        ) : null}
        {supersededBy ? (
          <Text testID="my-messages-decision-superseded" style={muted}>{supersededBy}</Text>
        ) : null}
        {outcome ? (
          <View testID="my-messages-decision-outcome" style={{ flexDirection: "row", alignItems: "baseline", gap: 4 }}>
            <Text style={{ ...muted, flexShrink: 1, lineHeight: tokens.fs(16) }} numberOfLines={1} ellipsizeMode="tail">
              {outcome.text}
            </Text>
            {outcome.more ? <Text style={{ ...muted, flexShrink: 0, lineHeight: tokens.fs(16) }} numberOfLines={1}>{outcome.more}</Text> : null}
          </View>
        ) : null}
      </Pressable>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {!decision.unmatched && long ? (
          <Pressable
            testID="my-messages-decision-expand"
            accessibilityRole="button"
            onPress={() => setExpanded(value => !value)}
            style={{ paddingVertical: 4, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: tokens.border }}
          >
            <Text style={muted}>{expanded ? t("myMessages.decisions.collapse") : t("myMessages.decisions.expand")}</Text>
          </Pressable>
        ) : null}
        <Pressable
          testID="my-messages-decision-copy"
          accessibilityRole="button"
          onPress={() => onCopy(copyText)}
          style={{ paddingVertical: 4, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: tokens.border }}
        >
          <Text style={muted}>{t("myMessages.copy")}</Text>
        </Pressable>
      </View>
    </View>
  );
}
