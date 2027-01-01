import React from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { decisionLetterLabel } from "../../shared/decision-ledger";
import { formatClock, localDateKey } from "../../shared/local-day";
import type { HistorySearchHit } from "../../shared/history-search";
import type { Translate } from "../translation";
import { formatDayLabel } from "../my-messages-calendar-labels";
import { nowMs } from "../my-messages-clock";
import type { MyMessagesSearchState } from "../my-messages-search";
import { plainCardText } from "./inline-card-markdown";
import { MyMessagesRowActions, MyMessagesRowSurface } from "./my-messages-row-actions";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * The search box and its result list for the "What I said" page.
 *
 * The box sits at the top of the page, outside the scrolling body, so a narrow layout keeps
 * its single-page scroll and the box stays reachable. The list replaces the day's list while
 * a query is active. Each hit keeps Copy and Quote, pressing the body opens the conversation,
 * and the date is its own control that returns the page to that day on the calendar.
 *
 * A decision hit carries a small "Decision" tag and the decision's own question and choice
 * under the matched snippet; it is the same utterance as its message row, so the daemon
 * returns only the decision form.
 */

interface FocusNode {
  focus?(options?: { preventScroll?: boolean }): void;
  querySelector?(selector: string): FocusNode | null;
}

export interface MyMessagesSearchBoxProps {
  value: string;
  onChange(text: string): void;
  onClear(): void;
  tokens: ExtendedThemeTokens;
  t: Translate;
  compact: boolean;
}

export function MyMessagesSearchBox({ value, onChange, onClear, tokens, t, compact }: MyMessagesSearchBoxProps) {
  return (
    <View
      testID="my-messages-search"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingVertical: 4,
        paddingHorizontal: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: tokens.border,
        backgroundColor: tokens.surface1,
      }}
    >
      <TextInput
        testID="my-messages-search-input"
        accessibilityLabel={t("myMessages.search.placeholder")}
        accessibilityHint={t("myMessages.search.escapeHint")}
        placeholder={t("myMessages.search.placeholder")}
        placeholderTextColor={tokens.foregroundMuted}
        value={value}
        onChangeText={onChange}
        maxLength={200}
        onKeyPress={event => {
          // Escape is the screen's shortcut too; an IME's Escape (cancelling a candidate)
          // must not clear the whole query.
          if ((event?.nativeEvent as unknown as { isComposing?: boolean } | undefined)?.isComposing === true) return;
          const key = event?.nativeEvent?.key ?? (event as unknown as { key?: string } | undefined)?.key;
          if (key === "Escape") onClear();
        }}
        autoCorrect={false}
        autoCapitalize="none"
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: compact ? 44 : 32,
          paddingVertical: 4,
          paddingHorizontal: 2,
          color: tokens.foreground,
          fontFamily: tokens.fontUi,
          fontSize: tokens.fs(14),
        }}
      />
      {value.length > 0 ? (
        <Pressable
          testID="my-messages-search-clear"
          accessibilityRole="button"
          accessibilityLabel={t("myMessages.search.clear")}
          onPress={onClear}
          style={{ minWidth: compact ? 44 : 28, minHeight: compact ? 44 : 28, alignItems: "center", justifyContent: "center" }}
        >
          <Text style={{ color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(16) }}>×</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export interface MyMessagesSearchResultsProps {
  state: MyMessagesSearchState;
  tokens: ExtendedThemeTokens;
  t: Translate;
  locale: string;
  compact: boolean;
  wideWeb: boolean;
  untitled: string;
  onOpen(hit: HistorySearchHit): void;
  onJumpDay(at: number): void;
  onCopy(hit: HistorySearchHit): void;
  onQuote(hit: HistorySearchHit): void;
  /** Asks for the same query again when the timeline read was partial. */
  onContinue?: () => void;
}

export function MyMessagesSearchResults({
  state, tokens, t, locale, compact, wideWeb, untitled, onOpen, onJumpDay, onCopy, onQuote, onContinue,
}: MyMessagesSearchResultsProps) {
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const small = { ...muted, fontSize: tokens.fs(11) };
  const warning = { ...muted, color: tokens.warning };
  const hitStyle = {
    color: tokens.foreground,
    backgroundColor: tokens.accentBg,
    fontWeight: "600" as const,
  };
  const searching = state.status === "waiting" || state.status === "searching";
  // A fresh partial answer always offers Continue: a host that just restarted may fail one
  // read and succeed on the next try. Once a press came back still partial and said no
  // further search reaches older rows, the button leaves while the notice and the hits stay.
  // An answer without the field keeps the earlier behavior.
  const continueOffered = state.status === "ready" && state.timelinePartial
    && !(state.continued && state.timelineContinuable === false)
    && onContinue !== undefined;
  // A pressed Continue button disables itself while the call runs and may leave the page
  // once the answer lands; the browser then drops focus to <body> and the screen's Escape
  // listener on the page root never hears it. When the call settles with focus lost, put
  // focus on the button if it is still there, otherwise on the results container (which
  // takes focus without a ring and without moving the page or opening a phone keyboard).
  // The root's own node, never a document-wide lookup: the host may keep an earlier copy
  // of this page in the DOM, and its rows must not take the focus.
  const rootRef = React.useRef<FocusNode | null>(null);
  const wasContinuing = React.useRef(false);
  React.useEffect(() => {
    const before = wasContinuing.current;
    wasContinuing.current = state.continuing;
    if (Platform.OS !== "web" || !before || state.continuing) return;
    if (typeof document === "undefined" || !document) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const root = rootRef.current;
    if (!root) return;
    const button = continueOffered
      ? root.querySelector?.('[data-testid="my-messages-search-continue"]')
      : null;
    (button ?? root).focus?.({ preventScroll: true });
  });

  return (
    <View ref={rootRef as never} testID="my-messages-search-results" tabIndex={-1} style={{ gap: 8, outlineStyle: "none" } as never}>
      <Text testID="my-messages-search-summary" style={body}>
        {state.status === "ready"
          ? state.total === 0
            ? ""
            : state.total === 1
              ? t("myMessages.search.foundOne")
              : t("myMessages.search.found", { count: state.total })
          : searching
            ? t("myMessages.search.searching")
            : state.status === "error"
              ? t("myMessages.search.failed")
              : state.status === "denied"
                ? t("accessDenied.full")
                : state.status === "unsupported"
                  ? t("myMessages.search.unknown")
                  : ""}
      </Text>
      {state.status === "ready" && state.truncated ? (
        <Text testID="my-messages-search-truncated" style={warning}>{t("myMessages.search.truncated")}</Text>
      ) : null}
      {state.status === "ready" && (state.unreadableMonths.length > 0 || state.archiveError) ? (
        <Text testID="my-messages-search-unreadable" style={warning}>
          {state.unreadableMonths.length > 0
            ? t("myMessages.search.monthsUnreadable", { months: state.unreadableMonths.join(", ") })
            : t("myMessages.search.archiveUnreadable")}
        </Text>
      ) : null}
      {state.status === "ready" && state.countOnlyMonths.length > 0 ? (
        <Text testID="my-messages-search-count-only" style={warning}>
          {t("myMessages.search.countOnly", { months: state.countOnlyMonths.join(", ") })}
        </Text>
      ) : null}
      {state.status === "ready" && state.timelinePartial ? (
        <Text testID="my-messages-search-timeline-partial" style={warning}>
          {state.timelinePartialConversations.length > 0
            ? (() => {
                const shown = state.timelinePartialConversations.slice(0, 5)
                  .map(conversation => conversation.title?.trim() ? conversation.title : untitled)
                  .join(", ");
                const more = state.timelinePartialConversations.length - 5;
                return more > 0
                  ? t("myMessages.search.timelinePartialMore", { names: shown, count: more })
                  : t("myMessages.search.timelinePartialNames", { names: shown });
              })()
            : t("myMessages.search.timelinePartial")}
        </Text>
      ) : null}
      {continueOffered ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Pressable
            testID="my-messages-search-continue"
            accessibilityRole="button"
            accessibilityLabel={state.continuing
              ? t("myMessages.search.continuing")
              : t("myMessages.search.continue")}
            accessibilityState={{ disabled: state.continuing }}
            disabled={state.continuing}
            onPress={onContinue}
            style={{
              paddingVertical: 6,
              paddingHorizontal: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: tokens.border,
              minWidth: compact ? 44 : undefined,
              minHeight: compact ? 44 : undefined,
              alignItems: "center",
              justifyContent: "center",
              ...(state.continuing ? { opacity: 0.35 } : null),
            }}
          >
            <Text style={body}>
              {state.continuing ? t("myMessages.search.continuing") : t("myMessages.search.continue")}
            </Text>
          </Pressable>
          {state.continueError && !state.continuing ? (
            <Text testID="my-messages-search-continue-error" style={warning}>
              {t("myMessages.search.continueFailed")}
            </Text>
          ) : null}
        </View>
      ) : null}
      {state.status === "ready" && state.decisionBackfillPending ? (
        <Text testID="my-messages-search-decisions-pending" style={warning}>
          {t("myMessages.search.decisionsPending")}
        </Text>
      ) : null}
      {state.status === "ready" && state.total === 0 ? (
        <Text testID="my-messages-search-empty" style={muted}>{t("myMessages.search.empty")}</Text>
      ) : null}
      <View style={{ gap: 8, paddingBottom: compact ? 12 : 16 }}>
        {state.results.map((hit, index) => (
          <SearchResultRow
            key={`${hit.kind}:${hit.agentId}:${hit.at}:${index}`}
            hit={hit}
            tokens={tokens}
            t={t}
            locale={locale}
            compact={compact}
            wideWeb={wideWeb}
            untitled={untitled}
            body={body}
            muted={muted}
            small={small}
            hitStyle={hitStyle}
            onOpen={onOpen}
            onJumpDay={onJumpDay}
            onCopy={onCopy}
            onQuote={onQuote}
          />
        ))}
      </View>
    </View>
  );
}

interface SearchResultRowProps {
  wideWeb: boolean;
  hit: HistorySearchHit;
  tokens: ExtendedThemeTokens;
  t: Translate;
  locale: string;
  compact: boolean;
  untitled: string;
  body: Record<string, unknown>;
  muted: Record<string, unknown>;
  small: Record<string, unknown>;
  hitStyle: Record<string, unknown>;
  onOpen(hit: HistorySearchHit): void;
  onJumpDay(at: number): void;
  onCopy(hit: HistorySearchHit): void;
  onQuote(hit: HistorySearchHit): void;
}

function SearchResultRow({
  hit, tokens, t, locale, compact, wideWeb, untitled, body, muted, small, hitStyle,
  onOpen, onJumpDay, onCopy, onQuote,
}: SearchResultRowProps) {
  const title = hit.title?.trim() ? hit.title : untitled;
  const day = localDateKey(hit.at);
  const year = String(new Date(nowMs()).getFullYear());
  const dayLabel = formatDayLabel(locale, day);
  const dateLabel = `${day.slice(0, 4) === year ? dayLabel : `${day.slice(0, 4)} ${dayLabel}`} ${formatClock(hit.at)}`;
  const start = Math.max(0, Math.min(hit.matchStart, hit.snippet.length));
  const end = Math.max(start, Math.min(start + hit.matchLength, hit.snippet.length));
  const decision = hit.kind === "decision" ? hit.decision : undefined;
  const questionTitle = hit.matchedField === "questionTitle" ? "" : plainCardText(decision?.questionTitle ?? "").trim();
  const option = decision && !decision.unmatched ? decision.optionText ?? "" : "";
  const decisionNote = decision && !decision.unmatched ? decision.note?.replace(/\s+/g, " ").trim() ?? "" : "";
  const answerTag = hit.cardAnswer ? t("myMessages.search.cardAnswerTag") : null;
  return (
    <MyMessagesRowSurface
      testID="my-messages-search-result"
      revealOnInteraction={wideWeb}
      style={{
        paddingTop: 6,
        paddingBottom: 4,
        paddingHorizontal: compact ? 8 : 10,
        borderRadius: 8,
        backgroundColor: tokens.surface1,
        borderWidth: 1,
        borderColor: tokens.borderSubtle,
        gap: 4,
      }}
    >{actionsVisible => <>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Pressable
          testID="my-messages-search-date"
          accessibilityRole="button"
          accessibilityLabel={`${dateLabel} · ${t("myMessages.search.jumpHint")}`}
          accessibilityHint={t("myMessages.search.jumpHint")}
          onPress={() => onJumpDay(hit.at)}
          style={{
            paddingVertical: compact ? 10 : 2,
            paddingHorizontal: compact ? 10 : 4,
            minHeight: compact ? 44 : undefined,
            justifyContent: "center",
            borderRadius: 6,
            borderWidth: 1,
            borderColor: tokens.border,
          }}
        >
          <Text style={small}>{dateLabel}</Text>
        </Pressable>
        <Text testID="my-message-title" style={{ ...muted, flex: 1 }} numberOfLines={1} ellipsizeMode="tail">{title}</Text>
        {decision ? (
          <Text
            testID="my-messages-search-decision-tag"
            style={{
              ...small,
              color: tokens.accent,
              borderWidth: 1,
              borderColor: tokens.accent,
              borderRadius: 6,
              paddingVertical: 1,
              paddingHorizontal: 6,
            }}
          >
            {t("myMessages.search.decisionTag")}
          </Text>
        ) : null}
      </View>
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 4 }}>
        <Pressable
          testID="my-messages-search-open"
          accessibilityRole="button"
          accessibilityLabel={[title, dateLabel, hit.snippet, answerTag, decisionNote ? t("myMessages.decisions.note", { note: decisionNote }) : null].filter(Boolean).join(", ")}
          accessibilityHint={t("myMessages.screenOpenHint")}
          onPress={() => onOpen(hit)}
          style={{ flex: 1, minWidth: 0, gap: 3, alignSelf: "center" }}
        >
          <Text testID="my-messages-search-snippet" style={body} numberOfLines={3}>
            {hit.snippet.slice(0, start)}
            <Text testID="my-messages-search-hit" style={hitStyle}>{hit.snippet.slice(start, end)}</Text>
            {hit.snippet.slice(end)}
          </Text>
          {answerTag ? <Text testID="my-messages-search-card-answer" style={{ ...small, color: tokens.accent }}>
            {answerTag}
          </Text> : null}
          {questionTitle ? (
            <Text style={{ ...muted, fontSize: tokens.fs(13) }} numberOfLines={2}>{questionTitle}</Text>
          ) : null}
          {decision && option && hit.matchedField !== "optionText" ? (
            <Text style={{ ...muted, fontSize: tokens.fs(13) }} numberOfLines={2}>
              {t("myMessages.decisions.choice", { letter: decisionLetterLabel(decision), text: option })}
            </Text>
          ) : null}
          {decisionNote ? (
            <Text testID="my-messages-search-note" style={{ ...muted, fontSize: tokens.fs(13) }} numberOfLines={2}>
              {t("myMessages.decisions.note", { note: decisionNote })}
            </Text>
          ) : null}
        </Pressable>
        <MyMessagesRowActions
          copyLabel={t("myMessages.copy")}
          quoteLabel={t("myMessages.quote")}
          onCopy={() => onCopy(hit)}
          onQuote={() => onQuote(hit)}
          labelStyle={muted}
          visible={actionsVisible}
        />
      </View>
    </>}</MyMessagesRowSurface>
  );
}
