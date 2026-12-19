import React from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { formatClock } from "../../shared/local-day";
import type { HistoryDecisionBackfill } from "../../shared/history-rpc";
import {
  canGoToNextWeek,
  countDecisionWeekProjects,
  DECISION_WEEK_NO_PROJECT,
  DECISION_WEEK_OTHER_PROJECT,
  decisionWeekGroupProject,
  filterDecisionWeek,
  formatWeekCsv,
  formatWeekMarkdown,
  groupDecisionWeek,
  shiftWeekKey,
  weekDaysOf,
} from "../../shared/decision-week";
import type { DecisionWeekLoad } from "../my-messages-decision-week";
import { formatDayLabel, formatWeekRange } from "../my-messages-calendar-labels";
import type { Translate } from "../translation";
import { DecisionCard } from "./my-messages-decision-card";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * One local week of decisions, Monday through Sunday.
 *
 * The panel groups the week loaded by the calendar by day and conversation, and offers
 * the whole week as Markdown or CSV.
 * The week line, day headings and item words follow the interface language. A week with
 * nothing decided says so, and both copy controls are disabled: there is no empty document
 * to copy. The current week has no next week; a later week is never shown.
 */

export interface DecisionWeekProps {
  load: DecisionWeekLoad | null;
  /** The reader's local day, `YYYY-MM-DD`; the current week stops here. */
  today: string;
  /** The Monday of the week on screen. */
  weekStart: string;
  onWeekChange(weekStart: string): void;
  tokens: ExtendedThemeTokens;
  t: Translate;
  locale: string;
  compact: boolean;
  untitled: string;
  /** The days the slow sweep still covers, so an empty day is not called settled. */
  backfill?: HistoryDecisionBackfill | null;
  onOpen?: (agentId: string) => void;
  onCopy(text: string): void;
}

export function MyMessagesDecisionWeek({
  load, today, weekStart, onWeekChange, tokens, t, locale, compact, untitled,
  backfill = null, onOpen, onCopy,
}: DecisionWeekProps) {
  const groups = React.useMemo(
    () => (load !== null && !load.unavailable
      ? groupDecisionWeek(load.days, day => formatDayLabel(locale, day))
      : []),
    [load, locale],
  );
  const count = groups.reduce((total, day) => total + day.decisions.length, 0);
  const projectCounts = React.useMemo(() => countDecisionWeekProjects(groups), [groups]);
  // A chip the current week no longer offers falls back to All instead of showing nothing.
  const [projectFilter, setProjectFilter] = React.useState<string | null>(null);
  const activeProject = projectFilter !== null && projectCounts.some(entry => entry.project === projectFilter)
    ? projectFilter
    : null;
  const visibleGroups = React.useMemo(
    () => filterDecisionWeek(groups, activeProject),
    [groups, activeProject],
  );
  const loading = load === null;
  const unavailable = load?.unavailable === true;
  const unknown = load !== null && load.unknownDays.length > 0;
  const partial = load !== null && load.failedDays.length > 0;
  const range = formatWeekRange(locale, weekDaysOf(weekStart));
  const backfillPending = backfill !== null && backfill.pendingThroughDay !== null
    && (load?.days ?? []).some(day => day.day >= backfill.fromDay && day.day <= backfill.pendingThroughDay!);
  // An unknown day and a day the sweep still covers are not an empty week: the panel says
  // what it does not know instead of calling the week settled.
  const empty = !loading && !unavailable && !unknown && !partial && count === 0 && !backfillPending;
  const copyDisabled = loading || unavailable || count === 0;

  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const warning = { ...muted, color: tokens.warning };
  const button = {
    paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8,
    borderWidth: 1, borderColor: tokens.border,
  };
  const arrowButton = compact
    ? { ...button, minWidth: 44, minHeight: 44, alignItems: "center" as const, justifyContent: "center" as const }
    : button;
  const disabledArrow = { ...arrowButton, opacity: 0.35 };
  const disabledButton = { ...button, opacity: 0.35 };

  const words = {
    chose: (letter: string, text: string) => t("myMessages.decisions.copyChoice", { letter, text }),
    unmatched: (answer: string) => t("myMessages.decisions.copyUnmatched", { answer }),
    ambiguous: (answer: string, questions: number) => t("myMessages.decisions.ambiguous", { answer, count: questions }),
    note: (note: string) => t("myMessages.decisions.copyNote", { note }),
  };

  function copyMarkdown() {
    if (copyDisabled) return;
    onCopy(formatWeekMarkdown({
      title: t("myMessages.decisions.markdownTitle", { range }),
      untitled,
      days: groups,
    }, words));
  }

  function copyCsv() {
    if (copyDisabled) return;
    onCopy(formatWeekCsv({ days: groups, untitled }));
  }

  function projectChip(testID: string, label: string, project: string | null, selected: boolean) {
    return (
      <Pressable
        key={project === null ? "all" : `project:${project}`}
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected }}
        onPress={() => setProjectFilter(project)}
        style={{
          minHeight: compact ? 44 : 32,
          maxWidth: compact ? "100%" : undefined,
          paddingHorizontal: 12,
          justifyContent: "center",
          borderRadius: 16,
          flexShrink: 0,
          backgroundColor: selected ? tokens.accentBg : tokens.surface1,
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            color: selected ? tokens.accent : tokens.foreground,
            fontFamily: tokens.fontUi,
            fontSize: tokens.fs(12),
          }}
        >{label}</Text>
      </Pressable>
    );
  }

  const nextAllowed = canGoToNextWeek(weekStart, today);
  // The compact chip row wraps so a narrow screen shows every project without sideways
  // scrolling; a wide screen keeps the single scrolling row.
  const projectChips = [
    projectChip(
      "my-messages-week-project-all",
      t("myMessages.decisions.projectAll", { count }),
      null,
      activeProject === null,
    ),
    ...projectCounts.map(entry => {
      const other = entry.project === DECISION_WEEK_OTHER_PROJECT;
      const name = other
        ? t("myMessages.decisions.projectOther")
        : entry.project === DECISION_WEEK_NO_PROJECT
          ? t("myMessages.decisions.projectNone")
          : entry.project;
      return projectChip(
        "my-messages-week-project-chip",
        `${name} ${entry.count}`,
        entry.project,
        activeProject === entry.project,
      );
    }),
  ];
  return (
    <View testID="my-messages-decision-week" style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Pressable
          testID="my-messages-week-prev"
          accessibilityRole="button"
          accessibilityLabel={t("myMessages.decisions.weekPrev")}
          style={arrowButton}
          onPress={() => onWeekChange(shiftWeekKey(weekStart, -1))}
        >
          <Text style={body}>‹</Text>
        </Pressable>
        <Text testID="my-messages-week-range" style={{ ...body, fontWeight: "600" }}>{range}</Text>
        <Pressable
          testID="my-messages-week-next"
          accessibilityRole="button"
          accessibilityLabel={t("myMessages.decisions.weekNext")}
          accessibilityState={{ disabled: !nextAllowed }}
          disabled={!nextAllowed}
          style={nextAllowed ? arrowButton : disabledArrow}
          onPress={() => { if (nextAllowed) onWeekChange(shiftWeekKey(weekStart, 1)); }}
        >
          <Text style={body}>›</Text>
        </Pressable>
      </View>
      <Text testID="my-messages-week-count" style={body}>{t("myMessages.decisions.weekCount", { count })}</Text>
      {count > 0 ? (
        compact ? (
          <View
            testID="my-messages-week-project-chips"
            accessibilityLabel={t("myMessages.decisions.projectFilter")}
            style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}
          >
            {projectChips}
          </View>
        ) : (
          <ScrollView
            horizontal
            testID="my-messages-week-project-chips"
            accessibilityLabel={t("myMessages.decisions.projectFilter")}
            showsHorizontalScrollIndicator={false}
            style={{ flexGrow: 0, flexShrink: 0 }}
            contentContainerStyle={{ flexDirection: "row", gap: 6 }}
          >
            {projectChips}
          </ScrollView>
        )
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Pressable
          testID="my-messages-week-copy-markdown"
          accessibilityRole="button"
          accessibilityLabel={t("myMessages.decisions.copyMarkdown")}
          accessibilityState={{ disabled: copyDisabled }}
          disabled={copyDisabled}
          style={copyDisabled ? disabledButton : button}
          onPress={copyMarkdown}
        >
          <Text style={body}>{t("myMessages.decisions.copyMarkdown")}</Text>
        </Pressable>
        <Pressable
          testID="my-messages-week-copy-csv"
          accessibilityRole="button"
          accessibilityLabel={t("myMessages.decisions.copyCsv")}
          accessibilityState={{ disabled: copyDisabled }}
          disabled={copyDisabled}
          style={copyDisabled ? disabledButton : button}
          onPress={copyCsv}
        >
          <Text style={body}>{t("myMessages.decisions.copyCsv")}</Text>
        </Pressable>
      </View>
      {loading ? (
        <Text testID="my-messages-week-loading" style={muted}>{t("myMessages.decisions.weekLoading")}</Text>
      ) : null}
      {unavailable || unknown ? (
        <Text testID="my-messages-week-unknown" style={muted}>{t("myMessages.decisions.unknown")}</Text>
      ) : null}
      {partial ? (
        <Text testID="my-messages-week-partial" style={warning}>{t("myMessages.decisions.weekPartial")}</Text>
      ) : null}
      {backfillPending ? (
        <Text testID="my-messages-week-backfill" style={warning}>{t("myMessages.decisions.backfill")}</Text>
      ) : null}
      {empty ? (
        <Text testID="my-messages-week-empty" style={muted}>{t("myMessages.decisions.weekEmpty")}</Text>
      ) : null}
      {visibleGroups.map(day => (
        <View key={day.day} testID="my-messages-week-day" style={{ gap: 6 }}>
          <Text style={{ ...body, fontWeight: "600" }}>{day.heading}</Text>
          {day.conversations.map(conversation => {
            const project = decisionWeekGroupProject(conversation);
            const title = conversation.title?.trim() || untitled;
            return (
              <View key={`${day.day}:${conversation.agentId}`} testID="my-messages-week-conversation" style={{ gap: 6 }}>
                <View style={{ flexDirection: "row", alignItems: "center" }}>
                  <Text
                    testID="my-messages-week-conversation-title"
                    style={{ ...muted, flexShrink: 1, minWidth: 0 }}
                    numberOfLines={1}
                  >{title}</Text>
                  {project ? (
                    <Text
                      testID="my-messages-week-conversation-project"
                      style={{ ...muted, flexShrink: 0 }}
                    >{` · ${project === DECISION_WEEK_NO_PROJECT ? t("myMessages.decisions.projectNone") : project}`}</Text>
                  ) : null}
                </View>
                {conversation.decisions.map((decision, index) => (
                  <DecisionCard
                    key={`${decision.agentId}:${decision.at}:${decision.question}:${index}`}
                    decision={decision}
                    day={day.day}
                    time={formatClock(decision.at)}
                    tokens={tokens}
                    t={t}
                    locale={locale}
                    compact={compact}
                    untitled={untitled}
                    onOpen={onOpen ? () => onOpen(decision.agentId) : undefined}
                    onCopy={onCopy}
                  />
                ))}
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}
