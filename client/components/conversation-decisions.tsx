import React, { useRef, useState } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { FlatList, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { decisionLetterLabel } from "../../shared/decision-ledger";
import { normalizeRecallText } from "../../shared/decision-recall";
import type { DecisionsForAgentResult } from "../../shared/decisions-for-agent";
import { messages } from "../messages";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * The grey line under the context area: what this conversation has already decided.
 *
 * It is a fact about the ledger, never a recommendation. The line keeps one short choice per
 * decision and a count of the rest; pressing it opens the full list in a host modal, outside
 * the card layout, so the question body loses no space. No rows or a failed read leaves the
 * card exactly as it was; the card hides the line when the context switch is off.
 */

type Decision = DecisionsForAgentResult["decisions"][number];
const PREVIEW_ITEMS = 3;
const ITEM_LENGTH = 18;
const FILTER_MIN_CHARS = 2;

function shortChoice(row: Decision): string {
  const text = row.optionText?.replace(/\s+/g, " ").trim() || decisionLetterLabel(row);
  const points = Array.from(text);
  return points.length <= ITEM_LENGTH ? text : `${points.slice(0, ITEM_LENGTH - 1).join("").trimEnd()}…`;
}

export function ConversationDecisions({ decisions, tokens, compact, open, onOpenChange, focusProps, focusStyle }: {
  decisions: readonly Decision[];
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
  const [filter, setFilter] = useState("");
  if (!decisions.length) return null;
  const title = t("answerCard.decisions.title");
  const summary = t("answerCard.decisions.summary", { items: decisions.slice(0, PREVIEW_ITEMS).map(shortChoice).join(" · ") });
  const remaining = decisions.length - PREVIEW_ITEMS;
  const more = remaining > 0 ? `+${remaining}` : "";
  const query = open && [...filter.trim()].length >= FILTER_MIN_CHARS ? normalizeRecallText(filter) : "";
  const visibleDecisions = [...query].length < FILTER_MIN_CHARS ? decisions : decisions.filter(row =>
    normalizeRecallText(row.questionText).includes(query) || normalizeRecallText(row.optionText).includes(query));
  const date = open ? new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }) : null;
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12), lineHeight: tokens.fs(16) };
  const body = { ...muted, color: tokens.foreground };
  // A host sheet sizes its rows for touch; the desktop popover spends only the text line.
  const touchHeight = compact || Platform.OS !== "web" ? { minHeight: 44 } : {};
  // Closing the modal returns the caret to the line that opened it.
  const changeOpen = (next: boolean) => {
    if (next) setFilter("");
    onOpenChange(next);
    if (next || Platform.OS !== "web") return;
    setTimeout(() => (toggle.current as unknown as HTMLElement | null)?.focus?.({ preventScroll: true }), 0);
  };
  // Absorb the outer stack gap so the block spends exactly one text line on desktop.
  return <>
    <Pressable
      ref={toggle}
      {...focusProps}
      testID="option-decisions-toggle"
      accessibilityRole="button"
      accessibilityLabel={more ? `${summary} ${more}` : summary}
      accessibilityHint={t("answerCard.decisions.open")}
      accessibilityState={{ expanded: open }}
      onPress={() => changeOpen(true)}
      style={[{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: -2 }, touchHeight, focusStyle]}
    >
      <Text testID="option-decisions-summary" style={{ ...muted, flexShrink: 1, minWidth: 0 }} numberOfLines={1} ellipsizeMode="tail">{summary}</Text>
      <Text style={{ ...muted, flexShrink: 0 }} numberOfLines={1}>{more ? `${more} ›` : "›"}</Text>
    </Pressable>
    {open ? <Modal title={title} open={open} onOpenChange={changeOpen}>
      <Modal.Content scrollable={false}>
        <TextInput
          testID="option-decisions-filter"
          accessibilityLabel={t("answerCard.decisions.filter")}
          placeholder={t("answerCard.decisions.filter")}
          placeholderTextColor={tokens.foregroundMuted}
          value={filter}
          onChangeText={setFilter}
          autoCapitalize="none"
          autoCorrect={false}
          style={{
            ...body, fontSize: tokens.fs(14), lineHeight: tokens.fs(20),
            minHeight: touchHeight.minHeight ?? 32,
            paddingVertical: 4, paddingHorizontal: 8,
            borderWidth: 1, borderColor: tokens.border, borderRadius: 8, backgroundColor: tokens.surface1,
          }}
        />
        {visibleDecisions.length ? <FlatList
          testID="option-decisions-detail"
          style={{ maxHeight: 280 }}
          contentContainerStyle={{ gap: 8 }}
          data={visibleDecisions}
          keyExtractor={row => row.key}
          renderItem={({ item }) => {
            const letters = decisionLetterLabel(item);
            const option = item.optionText?.trim();
            return <View testID="option-decisions-row" style={{ gap: 2 }}>
              <Text style={muted}>{date?.format(item.at)}</Text>
              <Text style={body} selectable>{item.questionText || t("answerCard.decisions.unknownQuestion")}</Text>
              <Text style={body} selectable>{option ? `${letters} — ${option}` : letters}</Text>
            </View>;
          }}
        /> : <Text testID="option-decisions-no-matches" accessibilityLiveRegion="polite" style={muted}>
          {t("answerCard.decisions.noMatches")}
        </Text>}
      </Modal.Content>
    </Modal> : null}
  </>;
}
