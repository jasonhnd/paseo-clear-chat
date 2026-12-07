import React, { useRef } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { FlatList, Modal } from "@getpaseo/plugin/client/ui";
import { decisionLetterLabel } from "../../shared/decision-ledger";
import { RELATED_DECISION_LIMIT, type RelatedDecision } from "../../shared/decision-recall";
import { messages } from "../messages";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * The grey line under "Decided here": decisions another conversation in the same project
 * already made about a related question.
 *
 * It is a fact about the ledger, never a recommendation and never a preselection. The line
 * keeps one short choice and its weekday per decision, says how many more exist when the
 * server found more than it sent, and opens every row with its date, question and the options
 * the earlier card offered. Nothing here writes, preselects or sends; the card hides the line
 * with the same `showAnswerContext` switch that hides "Decided here".
 */

const ITEM_LENGTH = 18;

function shortChoice(row: RelatedDecision): string {
  const text = row.optionText.replace(/\s+/g, " ").trim() || decisionLetterLabel(row);
  const points = Array.from(text);
  return points.length <= ITEM_LENGTH ? text : `${points.slice(0, ITEM_LENGTH - 1).join("").trimEnd()}…`;
}

/** "Mon" / "周一" / "月", from the platform's own locale data; never a fixed English table. */
export function shortWeekday(locale: string, at: number): string {
  try {
    return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(at));
  } catch {
    return new Intl.DateTimeFormat("en", { weekday: "short" }).format(new Date(at));
  }
}

/** The opened row's date, with the same English fallback as the weekday. */
function fullDate(locale: string, at: number): string {
  try {
    return new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }).format(new Date(at));
  } catch {
    return new Intl.DateTimeFormat("en", { year: "numeric", month: "short", day: "numeric" }).format(new Date(at));
  }
}

export function ProjectDecisions({ decisions, total, tokens, compact, open, onOpenChange, focusProps, focusStyle }: {
  decisions: readonly RelatedDecision[];
  /** Every distinct related decision, so the line can name the ones it left out. */
  total: number;
  tokens: ExtendedThemeTokens;
  /** A host sheet sizes its rows for touch; a desktop popover keeps one text line. */
  compact: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  focusProps: { onFocus?: () => void; onBlur?: () => void };
  focusStyle?: ViewStyle;
}) {
  const { t, locale } = useTranslation(messages);
  const toggle = useRef<View>(null);
  if (decisions.length === 0) return null;
  const shown = decisions.slice(0, RELATED_DECISION_LIMIT);
  // Two decisions already use " · " inside each item; a semicolon keeps the items apart.
  const items = shown.map(row => `${shortChoice(row)} · ${shortWeekday(locale, row.at)}`).join("; ");
  const summary = t("answerCard.projectDecisions.summary", { items });
  const more = total > shown.length ? t("answerCard.projectDecisions.more", { count: total - shown.length }) : "";
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12), lineHeight: tokens.fs(16) };
  const body = { ...muted, color: tokens.foreground };
  const touchHeight = compact || Platform.OS !== "web" ? { minHeight: 44 } : {};
  const openedAt = open ? decisions : [];
  // Closing the modal returns the caret to the line that opened it.
  const changeOpen = (next: boolean) => {
    onOpenChange(next);
    if (next || Platform.OS !== "web") return;
    setTimeout(() => (toggle.current as unknown as HTMLElement | null)?.focus?.({ preventScroll: true }), 0);
  };
  // Absorb the outer stack gap so the block spends exactly one text line on desktop.
  return <>
    <Pressable
      ref={toggle}
      {...focusProps}
      testID="option-project-decisions-toggle"
      accessibilityRole="button"
      accessibilityLabel={more ? `${summary} ${more}` : summary}
      accessibilityHint={t("answerCard.projectDecisions.open")}
      accessibilityState={{ expanded: open }}
      onPress={() => changeOpen(true)}
      style={[{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: -2 }, touchHeight, focusStyle]}
    >
      <Text testID="option-project-decisions-summary" style={{ ...muted, flexShrink: 1, minWidth: 0 }} numberOfLines={1} ellipsizeMode="tail">{summary}</Text>
      <Text style={{ ...muted, flexShrink: 0 }} numberOfLines={1}>{more ? `${more} ›` : "›"}</Text>
    </Pressable>
    {open ? <Modal title={t("answerCard.projectDecisions.title")} open={open} onOpenChange={changeOpen}>
      <Modal.Content scrollable={false}>
        <FlatList
          testID="option-project-decisions-detail"
          style={{ maxHeight: 280 }}
          contentContainerStyle={{ gap: 8 }}
          data={openedAt}
          keyExtractor={row => `${row.agentId}\u0000${row.at}\u0000${row.questionText}`}
          renderItem={({ item }) => {
            const letters = decisionLetterLabel(item);
            const when = fullDate(locale, item.at);
            return <View testID="option-project-decisions-row" style={{ gap: 2 }}>
              <Text style={muted}>{item.title ? `${when} · ${item.title}` : when}</Text>
              <Text style={body} selectable>{item.questionText}</Text>
              {item.options.map(option => (
                <Text key={option.letter} style={body} selectable>{`${option.letter} — ${option.text}`}</Text>
              ))}
              <Text style={muted}>{t("answerCard.lastTimeChosen", { letter: letters })}</Text>
            </View>;
          }}
        />
      </Modal.Content>
    </Modal> : null}
  </>;
}
