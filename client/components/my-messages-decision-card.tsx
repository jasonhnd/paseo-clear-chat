import React from "react";
import { Pressable, Text, View } from "react-native";
import { formatClock } from "../../shared/local-day";
import { decisionAnswerLabel, decisionLetterLabel, formatDecisionCopy } from "../../shared/decision-ledger";
import { canExcludeDecision } from "../../shared/decision-exclusions";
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
  priorChanges?: HistoryDecision[];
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
  /**
   * Exclude this record from the decision ledger. Absent when the host has no exclusion method
   * or this record cannot be excluded (no host message id, a card send, or a change chain).
   * True means the write landed; false keeps the row and shows a retry line.
   */
  onExclude?: () => Promise<boolean>;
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
  decision, day, time, tokens, t, locale, compact, onOpen, onCopy, onExclude, untitled, priorChanges,
}: DecisionCardProps) {
  const [expanded, setExpanded] = React.useState(false);
  const [historyExpanded, setHistoryExpanded] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const title = decision.title?.trim() ? decision.title : untitled;
  const questionTitle = plainCardText(decision.questionTitle ?? "").trim();
  const option = decision.optionText ?? "";
  const long = option.length > LONG_OPTION || option.includes("\n");
  const answer = decisionAnswerLabel(decision);
  const letters = decisionLetterLabel(decision);
  const outcome = outcomeLine(decision.outcome, t);
  const excludeAvailable = onExclude !== undefined && canExcludeDecision(decision);
  const sourceText = (decision.text ?? "").replace(/\s+/g, " ").trim();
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
      {priorChanges && priorChanges.length > 0 ? (
        <View testID="my-messages-decision-history">
          <Pressable
            testID="my-messages-decision-history-toggle"
            accessibilityRole="button"
            accessibilityState={{ expanded: historyExpanded }}
            onPress={() => setHistoryExpanded(value => !value)}
            style={{ paddingVertical: 4 }}
          >
            <Text testID="my-messages-decision-history-count" style={muted}>
              {t(priorChanges.length === 1 ? "myMessages.decisions.priorChanges" : "myMessages.decisions.priorChangesPlural", { count: priorChanges.length })}
            </Text>
          </Pressable>
          {historyExpanded ? priorChanges.map(prior => (
            <Text key={prior.key ?? prior.at} style={muted}>
              {`${formatClock(prior.at)} · ${decisionLetterLabel(prior)}: ${prior.optionText ?? ""}`}
            </Text>
          )) : null}
        </View>
      ) : null}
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
        {excludeAvailable ? (
          <Pressable
            testID="my-messages-decision-exclude"
            accessibilityRole="button"
            accessibilityLabel={t("myMessages.decisions.excludeAction")}
            onPress={() => { setConfirming(true); setFailed(false); }}
            style={{ paddingVertical: 4, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: tokens.border }}
          >
            <Text style={muted}>{t("myMessages.decisions.excludeAction")}</Text>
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
      {confirming && excludeAvailable ? (
        <View
          testID="my-messages-decision-exclude-confirm"
          style={{
            gap: 6, padding: 8, borderRadius: 8, borderWidth: 1,
            borderColor: tokens.border, backgroundColor: tokens.surface0,
          }}
        >
          <Text style={{ ...body, fontSize: tokens.fs(13), fontWeight: "600" }}>
            {t("myMessages.decisions.excludeConfirmTitle")}
          </Text>
          <Text style={muted}>{t("myMessages.decisions.excludeConfirmBody")}</Text>
          <Text testID="my-messages-decision-exclude-source" style={muted}>
            {t("myMessages.decisions.excludeConfirmSource", { text: sourceText })}
          </Text>
          <Text style={muted}>
            {t("myMessages.decisions.excludeConfirmQuestion", { question: decision.question, answer })}
          </Text>
          {!decision.unmatched ? (
            <Text style={muted}>
              {t("myMessages.decisions.excludeConfirmOption", { letter: letters, text: option })}
            </Text>
          ) : null}
          {failed ? (
            <Text testID="my-messages-decision-exclude-failed" style={{ ...muted, color: tokens.warning }}>
              {t("myMessages.decisions.excludeFailed")}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Pressable
              testID="my-messages-decision-exclude-apply"
              accessibilityRole="button"
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={async () => {
                if (busy || onExclude === undefined) return;
                setBusy(true);
                const saved = await onExclude();
                setBusy(false);
                if (!saved) setFailed(true);
              }}
              style={{ paddingVertical: 6, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: tokens.accent, backgroundColor: tokens.accentBg }}
            >
              <Text style={{ ...muted, color: tokens.foreground }}>{t("myMessages.decisions.excludeConfirm")}</Text>
            </Pressable>
            <Pressable
              testID="my-messages-decision-exclude-cancel"
              accessibilityRole="button"
              onPress={() => { setConfirming(false); setFailed(false); }}
              style={{ paddingVertical: 6, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: tokens.border }}
            >
              <Text style={muted}>{t("myMessages.decisions.excludeCancel")}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * One record the person marked "not a decision", shown under the day with a restore control.
 *
 * The row is the same answer the active list would show, plus the original message it was read
 * from: that sentence is what the decision was taken to mean, so it stays visible beside the
 * restore action. Restoring removes the exclusion only; it sends nothing and rewrites no
 * decision.
 */
export interface ExcludedDecisionCardProps {
  decision: HistoryDecision;
  time: string;
  tokens: ExtendedThemeTokens;
  t: Translate;
  compact: boolean;
  onRestore(): Promise<boolean>;
}

export function ExcludedDecisionCard({ decision, time, tokens, t, compact, onRestore }: ExcludedDecisionCardProps) {
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const questionTitle = plainCardText(decision.questionTitle ?? "").trim();
  const sourceText = (decision.text ?? "").replace(/\s+/g, " ").trim();
  return (
    <View
      testID="my-messages-decision-excluded-card"
      style={{
        paddingVertical: 8,
        paddingHorizontal: compact ? 8 : 10,
        borderRadius: 8,
        backgroundColor: tokens.surface1,
        gap: 4,
        borderWidth: 1,
        borderColor: tokens.borderSubtle,
        opacity: 0.85,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text testID="my-messages-decision-excluded-hint" style={muted}>{t("myMessages.decisions.excludedHint")}</Text>
        <Text style={{ ...muted, flex: 1 }} numberOfLines={1}>{time}</Text>
      </View>
      {questionTitle ? (
        <Text style={{ ...body, fontSize: tokens.fs(13) }} numberOfLines={2}>{questionTitle}</Text>
      ) : null}
      <Text style={body} numberOfLines={2}>
        {decision.unmatched
          ? (decision.ambiguousQuestions
            ? t("myMessages.decisions.ambiguous", { answer: decisionLetterLabel(decision), count: decision.ambiguousQuestions })
            : t("myMessages.decisions.unmatched", { answer: decisionAnswerLabel(decision) }))
          : t("myMessages.decisions.choice", { letter: decisionLetterLabel(decision), text: decision.optionText ?? "" })}
      </Text>
      <Text testID="my-messages-decision-excluded-source" style={muted}>
        {t("myMessages.decisions.excludeConfirmSource", { text: sourceText })}
      </Text>
      {failed ? (
        <Text testID="my-messages-decision-restore-failed" style={{ ...muted, color: tokens.warning }}>
          {t("myMessages.decisions.restoreFailed")}
        </Text>
      ) : null}
      <Pressable
        testID="my-messages-decision-restore"
        accessibilityRole="button"
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPress={async () => {
          if (busy) return;
          setBusy(true);
          const saved = await onRestore();
          setBusy(false);
          if (!saved) setFailed(true);
        }}
        style={{ alignSelf: "flex-start", paddingVertical: 4, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: tokens.border }}
      >
        <Text style={muted}>{t("myMessages.decisions.restoreAction")}</Text>
      </Pressable>
    </View>
  );
}
