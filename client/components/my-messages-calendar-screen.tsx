import React from "react";
import { FlatList, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { usePaseo, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { formatClock, localDateKey, startOfNextLocalDay } from "../../shared/local-day";
import { formatDecisionCopy } from "../../shared/decision-ledger";
import { historyUtteranceKey, indexPlainCardAnswers } from "../../shared/history-card-answer";
import { weekStartOf } from "../../shared/decision-week";
import type { HistorySearchHit } from "../../shared/history-search";
import { groupSameDayDecisionHistory } from "../../shared/decision-week";
import type { HistoryDecision } from "../../shared/history-rpc";
import { messages } from "../messages";
import type { HistorySource } from "../history-source";
import { useMyMessageActions, type MyMessagesComposerHost } from "../my-messages-actions";
import {
  addDays,
  addMonths,
  buildWeek,
  buildYear,
  mergeConversationMonths,
  monthKeyOfDay,
  monthNumberOfKey,
  monthSummary,
  monthTotals,
  quartileThresholds,
  selectableDay,
  topConversations,
  type ConversationMonthExtra,
  type DayKey,
  type MonthKey,
} from "../my-messages-calendar";
import { displayedDayCount, SHOWN_VISIBLE_REFRESH_MS, type MyMessagesCalendarSnapshot } from "../my-messages-calendar-feed";
import { loadDecisionWeek, type DecisionWeekLoad } from "../my-messages-decision-week";
import { resetLastDecisionCache } from "../last-decision";
import { formatDayLabel, formatDecisionMonthLabel, formatMonthTitle, formatWeekRange } from "../my-messages-calendar-labels";
import { currentTimers, nowMs } from "../my-messages-clock";
import type { MyMessagesSearch } from "../my-messages-search";
import { updateEnhancerPreferences, useEnhancerPreferences } from "../preferences";
import { isEmptyMessageText } from "../../shared/user-message-kind";
import { CalendarMonthView, CalendarYearView, buildLevelPalette, emptyCellFill } from "./my-messages-calendar-views";
import { MonthPanel, type RankingState } from "./my-messages-calendar-month-panel";
import { DecisionCard, ExcludedDecisionCard } from "./my-messages-decision-card";
import { MyMessagesDecisionWeek } from "./my-messages-decision-week";
import { foldRepeatedMessages, myMessagesDisplayKeys, type MyMessagesDisplayItem, type MyMessagesRepeatedItem } from "../my-messages-repeat-fold";
import { MyMessagesRow } from "./my-messages-row";
import { MyMessagesRepeatRow } from "./my-messages-repeat-row";
import { MyMessagesSearchBox, MyMessagesSearchResults } from "./my-messages-search";
import { MyMessagesStatusStrip } from "./my-messages-status-strip";
import type { FocusedWorkspaceStore } from "../answer-pill";
import type { ApprovalAgents } from "../approval-actions";
import { AnswerQueueEntry } from "./answer-queue-entry";
import type { createMyMessagesUnansweredFeed } from "../my-messages-unanswered-feed";
import { buildThemeTokens } from "./theme-tokens";
import { installShownRefresh, isPageShown } from "../page-shown-refresh";
import { createActivityRefresh } from "../my-messages-activity-refresh";
import type { ShownRefreshReason } from "../my-messages-calendar-feed";

export interface CalendarScreenActions {
  select(day: DayKey): void;
  refresh(): void;
  retry(): void;
  /** A quiet read when the page is shown again; the feed decides whether it is due. */
  refreshIfStale(reason: ShownRefreshReason): boolean;
  /** A quiet read asked for by the activity stream. */
  quietRefreshNow(): Promise<void>;
  /** Settles once the quiet read in flight has its days answer. */
  quietDaysSettled(): Promise<void>;
  /** Settles once the days answer of the refresh in flight arrives; null when none. */
  refreshDaysSettled(): Promise<void> | null;
  isReading(): boolean;
  lastRead(): { finishedAt: number; durationMs: number };
}

type CalendarProps = PluginScreenProps & {
  snapshot: MyMessagesCalendarSnapshot;
  actions: CalendarScreenActions;
  history: HistorySource;
  composerHost?: MyMessagesComposerHost;
  openAnswerQueue?: () => void;
  openApprovalSettings?: () => void;
  search: MyMessagesSearch;
  searchAvailable: boolean;
  unansweredFeed: ReturnType<typeof createMyMessagesUnansweredFeed>;
  approvalAgents?: ApprovalAgents;
  focusedWorkspace?: FocusedWorkspaceStore;
};

type CalendarView = "month" | "year";

const LEGEND_SIZE = 12;
/** The wide left column's one scroll pane: the calendar, its legend and the month summary. */
const LEFT_SCROLL_TEST_ID = "my-messages-calendar-left-scroll";

export function MyMessagesCalendarScreen({
  theme, layout, host, navigation, composerHost, openAnswerQueue, openApprovalSettings,
  snapshot, actions, history, search, searchAvailable, unansweredFeed, approvalAgents, focusedWorkspace,
}: CalendarProps) {
  const { t, locale } = useTranslation(messages);
  const { agents } = usePaseo();
  const { copy, quote } = useMyMessageActions(t, composerHost);
  const preferences = useEnhancerPreferences();
  const tokens = React.useMemo(() => buildThemeTokens(theme.colors, preferences), [theme, preferences]);
  const palette = React.useMemo(() => buildLevelPalette(tokens), [tokens]);
  const emptyFill = React.useMemo(() => emptyCellFill(tokens, palette), [tokens, palette]);

  const today = localDateKey(nowMs());
  // "Today" is recomputed on every render, so a page left open overnight needs one
  // redraw when the local day turns. A single timer at the next local midnight does
  // that; it re-arms from the current time, so a late wake (a sleeping laptop) still
  // lands on the new day. Becoming visible re-checks the day and re-arms as well, and a
  // page shown again reads quietly once its data is old enough. No interval runs here.
  const [, setDayTick] = React.useState(0);
  // Escape must work after focus leaves the input (Copy, Quote, a date, the calendar). The
  // screen listens on the web root as well as on the input; the input path is the one a
  // native host can deliver, the root path is what an unfocused web page sees.
  const rootRef = React.useRef<HTMLElement | null>(null);
  const activityRef = React.useRef<ReturnType<typeof createActivityRefresh> | null>(null);
  // The open week follows a read caused by coming back to the page: the shown week stays
  // until every day has answered, then the new answer replaces it in one step.
  const weekQuietToken = React.useRef(0);
  // The token of the quiet reread in flight (0 for none), and when the week was last read.
  const weekRereading = React.useRef(0);
  const weekReadAt = React.useRef(Number.NEGATIVE_INFINITY);
  const weekFollowsActivity = React.useRef(false);
  const weekSnapshot = React.useRef<{ showWeek: boolean; weekStart: string; today: string; history: HistorySource; hasWeek: boolean }>({
    showWeek: false, weekStart: "", today: "", history, hasWeek: false,
  });
  const snapshotRef = React.useRef(snapshot);
  snapshotRef.current = snapshot;
  // Quiet refresh when any conversation sends or finishes a turn; only while this page is
  // shown and the calendar is ready. The subscription is released on unmount or host change.
  React.useEffect(() => {
    const activity = createActivityRefresh({
      isShown: () => isPageShown(rootRef.current as unknown as Element | null),
      isReady: () => snapshotRef.current.mode === "calendar" && snapshotRef.current.daysStatus === "ready",
      isReading: () => actions.isReading(),
      lastRead: () => actions.lastRead(),
      quietRead: () => {
        // When the activity module took over a read caused by coming back to the page, the
        // week follows that read when it actually starts; an event while the page stays
        // open never rereads the week.
        const read = actions.quietRefreshNow();
        if (weekFollowsActivity.current) {
          weekFollowsActivity.current = false;
          rereadWeekQuietly();
        }
        return read;
      },
    });
    activityRef.current = activity;
    // The status strip already holds the page's directory subscription while it is mounted;
    // this effect only listens to the same update stream.
    let stopUpdates: (() => void) | null = null;
    if (typeof agents?.subscribe === "function") {
      try {
        stopUpdates = agents.subscribe(update => activity.handleUpdate(update));
      } catch {
        // The update stream is unavailable (a disposed API or an older host): the activity
        // refresh quietly does nothing and the rest of the page works as before.
        stopUpdates = null;
      }
    }
    return () => {
      activityRef.current = null;
      weekFollowsActivity.current = false;
      activity.dispose();
      stopUpdates?.();
    };
  }, [agents, actions]);
  // The readiness picture changed (ready, permission page, error page): the activity
  // module re-checks its pending event once, with no timer of its own while not ready.
  React.useEffect(() => {
    activityRef.current?.notifyState();
  }, [snapshot.mode, snapshot.daysStatus]);
  React.useEffect(() => {
    let stopped = false;
    let timer: unknown = null;
    const arm = () => {
      const now = nowMs();
      const delay = Math.max(0, startOfNextLocalDay(now) - now) + 50;
      timer = currentTimers().set(() => {
        timer = null;
        if (stopped) return;
        setDayTick(value => value + 1);
        arm();
      }, delay);
    };
    const stop = installShownRefresh({
      onShown: reason => {
        if (reason === "visible") {
          setDayTick(value => value + 1);
          if (timer !== null) currentTimers().clear(timer);
          arm();
        }
        // A pending activity read owns the shown refresh, so the two never read twice.
        const activity = activityRef.current;
        if (activity !== null) {
          weekFollowsActivity.current = true;
          if (activity.notifyShown()) return;
          weekFollowsActivity.current = false;
        }
        // The week has its own age: a message that arrived while the window was merely out of
        // focus has already reread the calendar, but never the week.
        if (actions.refreshIfStale(reason) || weekIsStale()) rereadWeekQuietly();
      },
      getRoot: () => (rootRef.current as unknown as Element | null) ?? null,
    });
    arm();
    return () => {
      stopped = true;
      if (timer !== null) currentTimers().clear(timer);
      stop();
    };
  }, [actions]);
  const selectedDay = snapshot.selectedDay;
  const [visibleMonth, setVisibleMonth] = React.useState<MonthKey>(monthKeyOfDay(selectedDay));
  const [year, setYear] = React.useState(() => Number(monthKeyOfDay(selectedDay).slice(0, 4)));
  const [view, setView] = React.useState<CalendarView>("month");
  // A one-shot hand-off for a keyboard entry into the month grid: the day that takes focus
  // and draws the ring. The month view clears it as soon as it moves focus; pointer entries
  // overwrite it with null so a mouse path never forces the ring.
  const entryFocus = React.useRef<DayKey | null>(null);
  const [expanded, setExpanded] = React.useState(true);
  // The week strip's wrapper lifts above the legend while its open card shows, so the
  // grid's card layer is not painted under the blocks that follow it.
  const [weekTooltipOpen, setWeekTooltipOpen] = React.useState(false);
  const [filterAgentId, setFilterAgentId] = React.useState<string | null>(null);
  const [onlyDecisions, setOnlyDecisions] = React.useState(false);
  // The week view replaces the day list with the local Monday-Sunday ledger. It opens on
  // the current week every time, and its own arrows move between weeks.
  const [weekOpen, setWeekOpen] = React.useState(false);
  const [weekStart, setWeekStart] = React.useState(() => weekStartOf(today));
  // When the day turns while the reader is looking at the current week, the week view
  // follows to the new week (a Sunday-to-Monday crossing). A week the reader stepped to
  // with the arrows is theirs and stays where it is.
  const previousToday = React.useRef(today);
  React.useEffect(() => {
    if (previousToday.current === today) return;
    const before = previousToday.current;
    previousToday.current = today;
    if (weekOpen && weekStart === weekStartOf(before)) setWeekStart(weekStartOf(today));
  }, [today, weekOpen, weekStart]);
  const [weekReload, setWeekReload] = React.useState(0);
  const [weekState, setWeekState] = React.useState<{ today: string; load: DecisionWeekLoad } | null>(null);
  // The draft is what the field shows; the controller's state is what the daemon answered.
  const [searchDraft, setSearchDraft] = React.useState("");
  // While searching the status strip is unmounted, so the page takes one minimal directory
  // subscription of its own for the update stream; it releases it when the search ends or
  // the page unmounts. The activity module is not rebuilt, so its pending event and baseline
  // survive the search.
  const searching = searchDraft.trim().length > 0;
  React.useEffect(() => {
    if (!searching || typeof agents?.subscribe !== "function" || typeof agents?.list !== "function") return;
    let cancelled = false;
    let release: (() => void) | null = null;
    void Promise.resolve().then(() => agents.list({ page: { limit: 1 }, subscribe: {} })).then(first => {
      const subscription = first?.subscription;
      if (!subscription) return;
      const drop = () => { void subscription.release().catch(() => {}); };
      if (cancelled) { drop(); return; }
      let unsubscribe: (() => void) | null = null;
      try {
        unsubscribe = subscription.subscribe({ snapshot() {}, update() {}, error() {} });
      } catch {
        drop();
        return;
      }
      release = () => { unsubscribe?.(); drop(); };
    }).catch(() => {});
    return () => {
      cancelled = true;
      release?.();
    };
  }, [agents, host.id, searching]);
  const searchState = React.useSyncExternalStore(search.subscribe, search.getState);
  // `idle` is the calendar's own state, and a host without the method never leaves it.
  const searchActive = searchState.status !== "idle" && searchState.status !== "unsupported";
  const showWeek = weekOpen && !searchActive;
  React.useEffect(() => {
    // Any read this effect starts replaces a quiet reread that was still in flight.
    weekQuietToken.current += 1;
    setWeekState(null);
    if (!showWeek) return;
    let live = true;
    const readWeek = (): void => {
      void loadDecisionWeek(history, weekStart, today).then(load => {
        if (!live) return;
        weekReadAt.current = nowMs();
        setWeekState({ today, load });
      });
    };
    // A refresh stores a new decision while the calendar's days call is answered, and a week
    // read only names decisions already stored: follow that answer before reading.
    const pending = actions.refreshDaysSettled();
    if (pending === null) readWeek();
    else void pending.then(() => { if (live) readWeek(); });
    return () => {
      live = false;
      weekQuietToken.current += 1;
    };
  }, [showWeek, history, weekStart, today, weekReload, actions]);
  const weekLoad = showWeek && weekState?.today === today && weekState.load.weekStart === weekStart
    ? weekState.load : null;
  weekSnapshot.current = { showWeek, weekStart, today, history, hasWeek: weekLoad !== null };

  /**
   * Reads the open week again without blanking it: the shown week and its counts stay until
   * every day has answered, then the new answer is published once. A day that failed, an
   * unsupported host or an old host without decisions keeps the shown week; a denied answer
   * is published so the panel explains the permission instead of old rows. A late answer is
   * dropped once the week, the day, the history or the screen itself has changed. The read
   * waits for the calendar's days answer, because that call is what stores a new decision.
   */
  function rereadWeekQuietly(): void {
    const current = weekSnapshot.current;
    if (!current.showWeek || !current.hasWeek) return;
    if (weekRereading.current !== 0 && weekRereading.current === weekQuietToken.current) return;
    const token = ++weekQuietToken.current;
    weekRereading.current = token;
    void actions.quietDaysSettled().then(() => weekQuietToken.current === token
      ? loadDecisionWeek(current.history, current.weekStart, current.today) : null).catch(() => null).then(load => {
      if (weekRereading.current === token) {
        weekRereading.current = 0;
        if (load !== null) weekReadAt.current = nowMs();
      }
      if (load === null || weekQuietToken.current !== token) return;
      const latest = weekSnapshot.current;
      if (!latest.showWeek || latest.weekStart !== current.weekStart || latest.today !== current.today
        || latest.history !== current.history) return;
      if (load.denied) {
        setWeekState({ today: current.today, load });
        return;
      }
      if (load.unavailable || load.failedDays.length > 0 || load.unknownDays.length > 0) return;
      setWeekState({ today: current.today, load });
    });
  }

  function weekIsStale(): boolean {
    const shown = snapshotRef.current;
    return shown.mode === "calendar" && shown.daysStatus === "ready"
      && nowMs() - weekReadAt.current >= SHOWN_VISIBLE_REFRESH_MS;
  }

  const handoffDay = weekLoad?.unavailable === false ? weekLoad.days.find(day => day.day === today) : undefined;
  // A host that explicitly says it has no search method (an older daemon, an unknown-method
  // code) loses the box instead of showing one that can only fail.
  const searchVisible = searchAvailable && searchState.status !== "unsupported";
  // Escape must work after focus leaves the input (Copy, Quote, a date, the calendar). The
  // screen listens on the web root as well as on the input; the input path is the one a
  // native host can deliver, the root path is what an unfocused web page sees.
  const searchActiveRef = React.useRef(searchActive);
  searchActiveRef.current = searchActive;
  React.useEffect(() => {
    if (Platform.OS !== "web") return;
    const node = rootRef.current;
    if (!node || typeof node.addEventListener !== "function") return;
    const listener = (event: KeyboardEvent) => {
      if (!searchActiveRef.current || event.isComposing) return;
      if (event.key !== "Escape") return;
      event.preventDefault();
      search.clear();
      setSearchDraft("");
    };
    node.addEventListener("keydown", listener);
    return () => node.removeEventListener("keydown", listener);
  }, [search]);

  React.useEffect(() => { setVisibleMonth(monthKeyOfDay(selectedDay)); }, [selectedDay]);

  const padding = layout.compact ? 12 : 16;
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const small = { ...muted, fontSize: tokens.fs(11) };
  const warning = { ...muted, color: tokens.warning };
  const button = { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: tokens.border };
  // Compact screens give every header control the same 44 pixel touch target as the arrows.
  const touchButton = layout.compact
    ? { ...button, minWidth: 44, minHeight: 44, alignItems: "center" as const, justifyContent: "center" as const }
    : button;
  const arrowDisabled = { ...touchButton, opacity: 0.35 };
  const titleButton = layout.compact
    ? { minWidth: 44, minHeight: 44, alignItems: "center" as const, justifyContent: "center" as const }
    : undefined;
  const openAgent = typeof navigation?.openAgent === "function" ? navigation.openAgent.bind(navigation) : undefined;

  /**
   * Exclude one record, or put it back. The write goes to the daemon's exclusion table; only a
   * confirmed write refreshes the day and the week, so a failed call leaves the row and its
   * words exactly as they were and the card shows its retry line. Nothing is sent to an agent
   * and no decision or message is rewritten.
   */
  async function setDecisionExcluded(decision: HistoryDecision, excluded: boolean): Promise<boolean> {
    if (decision.key === undefined) return false;
    const saved = await history.setExclusion(decision.key, excluded);
    if (saved) {
      // The answer card's "last time" copy is cached per card open; an exclusion changes what
      // that line may say, so the next card open reads again.
      resetLastDecisionCache();
      weekQuietToken.current += 1;
      actions.refresh();
      setWeekReload(value => value + 1);
    }
    return saved;
  }

  function changeSearch(text: string) {
    // Starting a search drops a quiet week reread that is still in flight.
    weekQuietToken.current += 1;
    setSearchDraft(text);
    search.input(text);
  }

  /** The clear control, Escape and the date jump all return the page to the calendar. */
  function clearSearch() {
    weekQuietToken.current += 1;
    setSearchDraft("");
    search.clear();
  }

  function openSearchConversation(hit: HistorySearchHit) {
    if (openAgent) {
      openAgent({ agentId: hit.agentId, serverId: host.id });
      return;
    }
    // Without navigation a decision row copies the same words its Copy control does, not the
    // bare "1B" answer.
    if (hit.kind === "decision") {
      const words = decisionCopy(hit);
      if (words !== null) {
        void copy(words, false);
        return;
      }
    }
    void copy(hit.text, isEmptyMessageText(hit.text));
  }

  /** The decision card's copy text: question, chosen option and any note. */
  function decisionCopy(hit: HistorySearchHit): string | null {
    if (!hit.decision) return null;
    const title = hit.title?.trim() ? hit.title : t("myMessages.screenUntitled");
    return formatDecisionCopy(
      hit.decision,
      localDateKey(hit.at),
      formatClock(hit.at),
      title,
      {
        chose: (letter, text) => t("myMessages.decisions.copyChoice", { letter, text }),
        unmatched: value => t("myMessages.decisions.copyUnmatched", { answer: value }),
        note: value => t("myMessages.decisions.copyNote", { note: value }),
      },
    );
  }

  function handleScreenKeyDown(event: {
    key?: string;
    nativeEvent?: { key?: string; isComposing?: boolean };
    isComposing?: boolean;
    preventDefault?: () => void;
  }): void {
    if (!searchActive) return;
    // An IME uses Escape to cancel a candidate; that must not clear the whole query.
    if (event.isComposing === true || event.nativeEvent?.isComposing === true) return;
    const key = event.nativeEvent?.key ?? event.key;
    if (key !== "Escape") return;
    event.preventDefault?.();
    clearSearch();
  }

  /**
   * The date is its own control: it clears the query and selects that day on the calendar,
   * so the day's own list and month panel are what the reader lands on.
   */
  function jumpToSearchDay(at: number) {
    const day = localDateKey(at);
    clearSearch();
    if (!selectableDay(day, snapshot.firstDay, today)) return;
    entryFocus.current = null;
    setView("month");
    setExpanded(true);
    showMonth(monthKeyOfDay(day));
    if (day !== selectedDay) actions.select(day);
  }

  const detail = snapshot.detail;
  const selectedCount = displayedDayCount(snapshot.days, snapshot.extraDays, selectedDay);
  const countsKnown = snapshot.daysStatus === "ready";
  const displayedDays = React.useMemo(() => {
    const days: Record<DayKey, number> = { ...snapshot.days };
    for (const [day, extra] of Object.entries(snapshot.extraDays)) {
      days[day] = (days[day] ?? 0) + extra;
      if (days[day] <= 0) delete days[day];
    }
    return days;
  }, [snapshot.days, snapshot.extraDays]);
  const dayThresholds = React.useMemo(() => quartileThresholds(Object.values(displayedDays)), [displayedDays]);
  const totalsByMonth = React.useMemo(
    () => monthTotals(Object.entries(displayedDays).map(([day, count]) => ({ day, count }))),
    [displayedDays],
  );
  const months = React.useMemo(
    () => buildYear(year, totalsByMonth, snapshot.firstDay, today),
    [year, totalsByMonth, snapshot.firstDay, today],
  );
  const monthThresholds = React.useMemo(() => quartileThresholds(Object.values(totalsByMonth)), [totalsByMonth]);
  /** The rows the reader filled in by opening a day, for the month on screen. */
  const monthExtras = React.useMemo(() => {
    const extras: ConversationMonthExtra[] = [];
    for (const [day, perConversation] of Object.entries(snapshot.extraConversations)) {
      if (monthKeyOfDay(day) !== visibleMonth) continue;
      for (const [agentId, extra] of Object.entries(perConversation)) {
        extras.push({ agentId, title: extra.title, count: extra.count, lastAt: extra.lastAt });
      }
    }
    return extras;
  }, [snapshot.extraConversations, visibleMonth]);
  // The ranking and the totals share the cells' records. The days RPC supplies the month's
  // per-conversation counts; a day the reader opened can add rows from conversations the
  // fast read never reached, and those rows are in the cell and the summary, so they are in
  // the ranking too. A conversation's day is replaced when the day is re-read, never added
  // twice.
  const monthEntries = React.useMemo(
    () => mergeConversationMonths(snapshot.conversationMonths[visibleMonth] ?? [], monthExtras),
    [snapshot.conversationMonths, visibleMonth, monthExtras],
  );
  const panelSummary = React.useMemo(
    () => monthSummary(displayedDays, visibleMonth, today),
    [displayedDays, visibleMonth, today],
  );
  const topConversationsThisMonth = React.useMemo(() => topConversations(monthEntries), [monthEntries]);
  // The month's decision count is read off the same per-day numbers the cells mark, so the
  // summary line and the marks can never disagree.
  const monthDecisionCount = React.useMemo(() => {
    let total = 0;
    for (const [day, count] of Object.entries(snapshot.decisionDays)) {
      if (monthKeyOfDay(day) === visibleMonth) total += count;
    }
    return total;
  }, [snapshot.decisionDays, visibleMonth]);
  const filterEntry = filterAgentId === null
    ? undefined
    : monthEntries.find(entry => entry.agentId === filterAgentId);
  const filterTitle = filterEntry?.title?.trim() ? filterEntry.title : t("myMessages.screenUntitled");
  // Whatever the cells and the summary count but the ranking does not list makes the
  // ranking short: a conversation the reader could not reach, a partial directory, or a
  // day whose fast count arrived without its split. The panel says so rather than
  // presenting the list as exact.
  const monthRankedTotal = monthEntries.reduce((sum, entry) => sum + entry.count, 0);
  const monthIncomplete = snapshot.notices.directoryPartial
    || snapshot.notices.cacheError
    || snapshot.notices.skippedDatabases.length > 0
    || snapshot.slowConversationIds.length > 0
    // A host that sent no per-conversation field at all cannot have ranked the month; a list
    // built from the days the reader opened is a partial ranking, not a complete one.
    || !snapshot.conversationMonthsKnown
    || panelSummary.total > monthRankedTotal
    // Any day of this month whose own read is uncertain marks the month, and only that
    // month; a day's failure is not carried into the all-history notice or another month.
    || Object.keys(snapshot.uncertainDays).some(day => monthKeyOfDay(day) === visibleMonth);
  const showMonthPanel = view === "month" && snapshot.daysStatus === "ready";
  // Three states, not two: the host never ranked the month, the month is ranked from a
  // partial read, or the ranking is complete. An empty list reads differently in each.
  const rankingState: RankingState = snapshot.daysStatus !== "ready" || !snapshot.conversationMonthsKnown
    ? "unavailable"
    : monthIncomplete ? "partial" : "complete";
  const viewingCurrentMonth = visibleMonth === monthKeyOfDay(today);
  const panelTitle = viewingCurrentMonth
    ? t("myMessages.calendar.monthPanelTitle")
    : formatMonthTitle(locale, visibleMonth);
  const decisionMonthLabel = viewingCurrentMonth ? null : formatDecisionMonthLabel(locale, visibleMonth);

  const minMonth = monthKeyOfDay(snapshot.firstDay ?? today);
  const maxMonth = monthKeyOfDay(today);
  const minYear = Number(minMonth.slice(0, 4));
  const maxYear = Number(maxMonth.slice(0, 4));
  const weekFirst = snapshot.firstDay ?? today;
  const prevDisabled = view === "year"
    ? year <= minYear
    : layout.compact && !expanded
      ? selectedDay <= weekFirst
      : visibleMonth <= minMonth;
  const nextDisabled = view === "year"
    ? year >= maxYear
    : layout.compact && !expanded
      ? selectedDay >= today
      : visibleMonth >= maxMonth;

  function selectDay(day: DayKey) {
    if (!selectableDay(day, snapshot.firstDay, today)) return;
    if (day === selectedDay) return;
    if (monthKeyOfDay(day) !== visibleMonth) setFilterAgentId(null);
    actions.select(day);
    setVisibleMonth(monthKeyOfDay(day));
  }

  /** The left panel belongs to one month, so every month change drops the filter with it. */
  function showMonth(month: MonthKey) {
    setVisibleMonth(month);
    setFilterAgentId(null);
  }

  /**
   * Collapsing returns the panel to the month the week strip shows. A filter chosen in that
   * same month still applies, so it is dropped only when the month actually changes.
   */
  function collapseMonth() {
    const month = monthKeyOfDay(selectedDay);
    if (month !== visibleMonth) showMonth(month);
    setExpanded(false);
  }

  function toggleFilter(agentId: string) {
    setFilterAgentId(current => (current === agentId ? null : agentId));
  }

  /** Opening the week always lands on the current week; the arrows move from there. */
  function toggleWeek() {
    weekQuietToken.current += 1;
    if (!weekOpen) setWeekStart(weekStartOf(today));
    setWeekOpen(open => !open);
  }

  function changeWeek(next: string) {
    weekQuietToken.current += 1;
    setWeekStart(next);
  }

  function goToday(keyboard = false) {
    entryFocus.current = keyboard ? today : null;
    showMonth(monthKeyOfDay(today));
    setView("month");
    if (weekOpen) setWeekStart(weekStartOf(today));
    actions.select(today);
  }

  function enterMonth(month: MonthKey, keyboard = false) {
    setView("month");
    showMonth(month);
    if (layout.compact) setExpanded(true);
    const firstOfMonth = `${month}-01`;
    const firstCandidate = snapshot.firstDay && monthKeyOfDay(snapshot.firstDay) === month
      ? snapshot.firstDay : firstOfMonth;
    const target = month === monthKeyOfDay(today) ? today
      : selectableDay(firstCandidate, snapshot.firstDay, today) ? firstCandidate : selectedDay;
    entryFocus.current = keyboard ? target : null;
    if (target !== selectedDay) actions.select(target);
  }

  function toggleYearView() {
    if (view === "year") {
      entryFocus.current = null;
      setView("month");
      return;
    }
    setYear(Number(visibleMonth.slice(0, 4)));
    setView("year");
  }

  function stepCalendar(delta: number) {
    if (view === "year") {
      if ((delta < 0 && prevDisabled) || (delta > 0 && nextDisabled)) return;
      setYear(value => Math.min(maxYear, Math.max(minYear, value + delta)));
      return;
    }
    if (layout.compact && !expanded) {
      if ((delta < 0 && prevDisabled) || (delta > 0 && nextDisabled)) return;
      // Stop on the boundary week instead of disabling a week early: a day six days from
      // today is still reachable with the arrow when the selected day is further back.
      const step = addDays(selectedDay, delta * 7);
      selectDay(delta < 0 ? (step < weekFirst ? weekFirst : step) : step > today ? today : step);
      return;
    }
    const next = addMonths(visibleMonth, delta);
    if (next < minMonth || next > maxMonth) return;
    showMonth(next);
  }

  const summary = selectedDay === today
    ? t("myMessages.calendar.todaySummary", { date: formatDayLabel(locale, selectedDay) })
    : detail.status === "ready" && detail.rows.length > 0
      ? detail.conversations === 1
        ? selectedCount === 1
          ? t("myMessages.calendar.daySummarySingle", { date: formatDayLabel(locale, selectedDay) })
          : t("myMessages.calendar.daySummaryOne", {
              date: formatDayLabel(locale, selectedDay), messages: selectedCount, conversations: detail.conversations,
            })
        : t("myMessages.calendar.daySummary", {
            date: formatDayLabel(locale, selectedDay), messages: selectedCount, conversations: detail.conversations,
          })
      : t("myMessages.calendar.daySummaryMessages", {
          date: formatDayLabel(locale, selectedDay), messages: selectedCount,
        });
  // Records the answer named as count-only whose text is certainly not on screen. The feed
  // has already taken off the one timeline row that may be the record; a row the answer
  // itself returned is a different record and never takes one of these away, so one body
  // row and two named records still report two. With a conversation filtered, only that
  // conversation's own records are counted.
  const countOnlyRecords = filterAgentId === null
    ? detail.countedOnly
    : detail.countedOnly.filter(row => row.agentId === filterAgentId);
  const countOnly = countOnlyRecords.length;
  const listRows = React.useMemo(() => filterAgentId === null
    ? detail.rows
    : detail.rows.filter(row => row.agentId === filterAgentId), [detail.rows, filterAgentId]);
  // A conversation filter scopes the decisions too: the bar says one conversation is shown,
  // so a decision from another one must not sit under it.
  const decisionRows = filterAgentId === null
    ? detail.decisions
    : detail.decisions.filter(decision => decision.agentId === filterAgentId);
  // The excluded rows obey the same conversation filter: "Excluded" is about the day on
  // screen, not every conversation of it.
  const excludedRows = filterAgentId === null
    ? detail.excludedDecisions
    : detail.excludedDecisions.filter(decision => decision.agentId === filterAgentId);
  // The slow sweep fills the past in newest-first. A day it still covers is not a day without
  // decisions, and saying so is the whole point of the line; a day outside the sweep's own
  // range is never claimed.
  const backfill = snapshot.decisionBackfill;
  const backfillPending = backfill !== null && backfill.pendingThroughDay !== null
    && detail.day >= backfill.fromDay && detail.day <= backfill.pendingThroughDay;
  // The month's number is short while the sweep still covers any of its days, so it is shown
  // with a plus rather than as a settled total.
  const monthBackfillPending = (backfill !== null && backfill.pendingThroughDay !== null
    && visibleMonth >= backfill.fromDay.slice(0, 7)
    && visibleMonth <= monthKeyOfDay(backfill.pendingThroughDay))
    // An unread conversation only touches yesterday and today, so only their month is short.
    || (snapshot.decisionPartial
      && (visibleMonth === monthKeyOfDay(today) || visibleMonth === monthKeyOfDay(addDays(today, -1))));
  const decisionPartial = snapshot.decisionPartial && detail.decisionsKnown;
  const foldAnswers = preferences.foldAnswerCardAnswers !== false;
  const foldRepeats = preferences.foldRepeatedMessages !== false;
  // Neither a missing coverage report nor a day outside the sweep's window proves completeness.
  // A new month count can also arrive before the matching day detail.
  const ledgerSettled = snapshot.daysStatus === "ready" && snapshot.decisionsKnown
    && backfill !== null && detail.day >= backfill.fromDay && !backfillPending && !snapshot.decisionPartial
    && detail.status === "ready" && detail.decisionsKnown && !detail.directoryPartial
    && detail.decisions.length === (snapshot.decisionDays[detail.day] ?? 0);
  // Answer-card rows never join the repeated-words fold, even with its own switch off:
  // whether a row is an answer-card send is only known while the ledger is settled.
  const plainCardAnswers = React.useMemo(() => ledgerSettled
    ? indexPlainCardAnswers(detail.rows, detail.decisions) : null,
  [ledgerSettled, detail.rows, detail.decisions]);
  const cardAnswers = foldAnswers ? plainCardAnswers : null;
  const [expandedRepeats, setExpandedRepeats] = React.useState<ReadonlySet<string>>(() => new Set());
  const repeatDay = detail.day;
  // The filter is part of the key so a filter change never paints a previously open group
  // for a frame before the reset effect runs. Another day or another conversation filter
  // starts with every group folded; a new occurrence of the same words on this day keeps
  // its group open.
  const repeatKey = (text: string) => `${repeatDay}\u0000${filterAgentId ?? ""}\u0000${text}`;
  React.useEffect(() => { setExpandedRepeats(new Set()); }, [repeatDay, filterAgentId]);
  const repeatItems: MyMessagesDisplayItem[] = React.useMemo(() => foldRepeats
    ? foldRepeatedMessages(listRows, { isExcluded: row => plainCardAnswers?.has(historyUtteranceKey(row)) ?? false })
    : listRows.map(row => ({ kind: "single" as const, key: `${row.agentId}:${row.at}:${row.seq}`, row })),
  [foldRepeats, listRows, plainCardAnswers]);
  const repeatKeys = React.useMemo(() => myMessagesDisplayKeys(repeatItems), [repeatItems]);
  function toggleRepeat(text: string) {
    const key = repeatKey(text);
    setExpandedRepeats(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  const wideWeb = layout.platform === "web" && !layout.compact;
  const notice = snapshot.notices.directoryPartial || snapshot.notices.cacheError || snapshot.notices.skippedDatabases.length > 0;
  const noticeFull = snapshot.notices.cacheFull.length > 0;
  // Each warning is scoped to what the reader can see. A filtered conversation answers only
  // for itself: another conversation's unread timeline or unmatched instant is not part of
  // its empty state. A directory or archive problem is about the whole day, so it stays.
  const scope = filterAgentId;
  const scopedPartial = scope === null ? detail.partial.length > 0 : detail.partial.includes(scope);
  const scopedFailed = scope === null ? detail.failed.length > 0 : detail.failed.includes(scope);
  const scopedUnavailable = scope === null ? detail.unavailable.length : detail.unavailable.includes(scope) ? 1 : 0;
  // An ambiguous instant is attributed to the conversation that holds it, so a filtered
  // conversation shows the line only when the ambiguity is its own. When the answer could
  // not attribute its records at all, the day-wide line stays off a filtered list — the
  // list's "may be incomplete" line still says the read was not complete.
  const ambiguityHere = detail.unreconciled
    && (scope === null || detail.unreconciledIds.includes(scope));
  const incomplete = scopedPartial || scopedFailed || detail.directoryFailed || detail.directoryPartial
    || detail.archiveError || (detail.status === "ready" && !detail.countedKnown);
  const daysFailed = snapshot.daysStatus === "error";
  const emptyAnswer = detail.status === "ready" && detail.fromRpc && detail.countedKnown
    && !detail.directoryPartial && !detail.archiveError
    && listRows.length === 0 && countOnly === 0
    && !incomplete && scopedUnavailable === 0 && !ambiguityHere;

  // The calendar, its legend, the month summary and expansion control travel together;
  // the panels below are per layout so the wide screen keeps one left pane scrolling while
  // the day list scrolls on its own. An open card outside that pane's visible box moves it.
  const tooltipScrollerTestID = layout.platform === "web" && !layout.compact ? LEFT_SCROLL_TEST_ID : undefined;
  const calendarBlock = (
    <>
      {daysFailed ? (
        <View testID="my-messages-calendar-days-failed" accessibilityRole="alert" style={{ gap: 6 }}>
          <Text style={warning}>{t("myMessages.calendar.readFailed")}</Text>
          <Pressable testID="my-messages-calendar-days-retry" accessibilityRole="button" style={button}
            onPress={actions.refresh}>
            <Text style={body}>{t("myMessages.retry")}</Text>
          </Pressable>
        </View>
      ) : null}
      {view === "year" ? (
        <CalendarYearView
          year={year}
          months={months}
          startMonth={monthNumberOfKey(visibleMonth) - 1}
          visibleMonth={visibleMonth}
          thresholds={monthThresholds}
          palette={palette}
          tokens={tokens}
          locale={locale}
          t={t}
          compact={layout.compact}
          platform={layout.platform}
          onEnterMonth={enterMonth}
          onToday={() => goToday(true)}
          today={today}
          tooltipScrollerTestID={tooltipScrollerTestID}
        />
      ) : layout.compact && !expanded ? (
        <View testID="my-messages-calendar-week" style={{ gap: 4, zIndex: weekTooltipOpen ? 1 : undefined }}>
          <Text style={small}>{formatWeekRange(locale, buildWeek(selectedDay))}</Text>
          <CalendarMonthView
            month={visibleMonth}
            selectedDay={selectedDay}
            today={today}
            firstDay={snapshot.firstDay}
            days={snapshot.days}
            extraDays={snapshot.extraDays}
            countsKnown={countsKnown}
            decisionDays={snapshot.decisionDays}
            thresholds={dayThresholds}
            palette={palette}
            tokens={tokens}
            locale={locale}
            t={t}
            compact={layout.compact}
            platform={layout.platform}
            weekMode
            onTooltipOpenChange={setWeekTooltipOpen}
            entryFocus={entryFocus}
            onSelect={selectDay}
            onMonthChange={showMonth}
            onToday={goToday}
          />
        </View>
      ) : (
        <CalendarMonthView
          month={visibleMonth}
          selectedDay={selectedDay}
          today={today}
          firstDay={snapshot.firstDay}
          days={snapshot.days}
          extraDays={snapshot.extraDays}
          countsKnown={countsKnown}
          decisionDays={snapshot.decisionDays}
          thresholds={dayThresholds}
          palette={palette}
          tokens={tokens}
          locale={locale}
          t={t}
          compact={layout.compact}
          platform={layout.platform}
          entryFocus={entryFocus}
          onSelect={selectDay}
          onMonthChange={showMonth}
          onToday={goToday}
          tooltipScrollerTestID={tooltipScrollerTestID}
        />
      )}
      <View testID="my-messages-calendar-legend" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Text style={small}>{t("myMessages.calendar.less")}</Text>
          {palette.backgrounds.map((background, level) => (
            <View key={level} style={{
              width: LEGEND_SIZE, height: LEGEND_SIZE, borderRadius: 4, overflow: "hidden",
              backgroundColor: level === 0 ? emptyFill : background ?? tokens.surface0,
              borderWidth: 1, borderColor: tokens.borderSubtle,
            }}>
              {palette.washes[level] !== null ? (
                <View style={{ flex: 1, backgroundColor: tokens.accent, opacity: palette.washes[level] ?? 0 }} />
              ) : null}
            </View>
          ))}
          <Text style={small}>{t("myMessages.calendar.more")}</Text>
        </View>
        <View testID="my-messages-calendar-decision-legend"
          style={{ flexDirection: "row", alignItems: "center", gap: 4, marginLeft: 6, flexShrink: 1 }}>
          <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: tokens.accent }} />
          <Text style={{ ...small, flexShrink: 1 }}>{t("myMessages.calendar.hasDecisions")}</Text>
        </View>
      </View>
      {view === "month" && layout.compact ? (
        <Pressable testID="my-messages-calendar-expand" accessibilityRole="button" style={{ ...button, alignSelf: "flex-start", minHeight: 44, justifyContent: "center" }}
          accessibilityLabel={expanded ? t("myMessages.calendar.hideMonth") : t("myMessages.calendar.showMonth")}
          onPress={() => {
            if (expanded) collapseMonth();
            else setExpanded(true);
          }}>
          <Text style={body}>{expanded ? "▴ " : "▾ "}{expanded ? t("myMessages.calendar.hideMonth") : t("myMessages.calendar.showMonth")}</Text>
        </Pressable>
      ) : null}
    </>
  );

  const renderRow = (row: (typeof listRows)[number]) => {
    const openConversation = openAgent && (() => openAgent({ agentId: row.agentId, serverId: host.id }));
    return <MyMessagesRow row={row} tokens={tokens} t={t} compact={layout.compact} wideWeb={wideWeb}
      answerCount={cardAnswers?.get(historyUtteranceKey(row))}
      onOpen={openConversation}
      onCopy={() => { void copy(row.text, isEmptyMessageText(row.text)); }}
      onQuote={() => { void quote(row.text, row.agentId, openConversation); }}
    />;
  };
  const renderRepeatItem = (item: MyMessagesRepeatedItem) => (
    <MyMessagesRepeatRow item={item} tokens={tokens} t={t} compact={layout.compact} wideWeb={wideWeb}
      expanded={expandedRepeats.has(repeatKey(item.text))}
      onToggle={() => toggleRepeat(item.text)}
      onOpen={openAgent ? row => openAgent({ agentId: row.agentId, serverId: host.id }) : undefined}
      onCopy={row => { void copy(row.text, isEmptyMessageText(row.text)); }}
      onQuote={row => {
        const openConversation = openAgent && (() => openAgent({ agentId: row.agentId, serverId: host.id }));
        void quote(row.text, row.agentId, openConversation);
      }}
    />
  );
  const renderDisplayItem = (item: MyMessagesDisplayItem) => item.kind === "repeat"
    ? renderRepeatItem(item)
    : renderRow(item.row);

  const searchPanel = (
    <MyMessagesSearchResults
      state={searchState}
      tokens={tokens}
      t={t}
      locale={locale}
      compact={layout.compact}
      untitled={t("myMessages.screenUntitled")}
      wideWeb={wideWeb}
      onOpen={openSearchConversation}
      onJumpDay={jumpToSearchDay}
      onContinue={() => search.continueSearch()}
      onCopy={hit => {
        // A decision copies like the day's decision card does: the question, the chosen
        // option and any note, not the bare "1B" message.
        const words = hit.kind === "decision" ? decisionCopy(hit) : null;
        if (words !== null) {
          void copy(words, false);
          return;
        }
        void copy(hit.text, isEmptyMessageText(hit.text));
      }}
      onQuote={hit => {
        // The same words the Copy control uses, so a decision quotes as a decision rather
        // than as the bare "1B" answer.
        const words = hit.kind === "decision" ? decisionCopy(hit) : null;
        void quote(words ?? hit.text, hit.agentId, openAgent
          ? () => openAgent({ agentId: hit.agentId, serverId: host.id })
          : undefined);
      }}
    />
  );

  const searchScroller = layout.compact ? searchPanel : (
    <ScrollView
      testID="my-messages-search-scroll"
      style={{ flex: 1, minHeight: 0 }}
      contentContainerStyle={{ gap: 8, paddingBottom: padding }}
    >
      {searchPanel}
    </ScrollView>
  );

  const decisionControls = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      {/* Both switches follow the header's compact 44 px target and keep the 32 px desktop height. */}
      <Pressable
        testID="my-messages-decisions-toggle"
        accessibilityRole="switch"
        accessibilityState={{ checked: onlyDecisions }}
        accessibilityLabel={t("myMessages.decisions.only")}
        onPress={() => setOnlyDecisions(value => !value)}
        style={{
          ...touchButton,
          borderColor: onlyDecisions ? tokens.accent : tokens.border,
          backgroundColor: onlyDecisions ? tokens.accentBg : "transparent",
          minHeight: layout.compact ? 44 : 32,
          justifyContent: "center",
        }}
      >
        {/* A switch keeps one label; the check mark and the accent fill say it is on. */}
        <Text style={body}>{onlyDecisions ? `✓ ${t("myMessages.decisions.only")}` : t("myMessages.decisions.only")}</Text>
      </Pressable>
      <Pressable
        testID="my-messages-week-toggle"
        accessibilityRole="switch"
        accessibilityState={{ checked: weekOpen }}
        accessibilityLabel={t("myMessages.decisions.week")}
        onPress={toggleWeek}
        style={{
          ...touchButton,
          borderColor: weekOpen ? tokens.accent : tokens.border,
          backgroundColor: weekOpen ? tokens.accentBg : "transparent",
          minHeight: layout.compact ? 44 : 32,
          justifyContent: "center",
        }}
      >
        <Text style={body}>{weekOpen ? `✓ ${t("myMessages.decisions.week")}` : t("myMessages.decisions.week")}</Text>
      </Pressable>
    </View>
  );

  const weekPanel = (
    <MyMessagesDecisionWeek
      load={weekLoad}
      today={today}
      weekStart={weekStart}
      onWeekChange={changeWeek}
      tokens={tokens}
      t={t}
      locale={locale}
      compact={layout.compact}
      untitled={t("myMessages.screenUntitled")}
      backfill={snapshot.decisionBackfill}
      onOpen={openAgent ? agentId => openAgent({ agentId, serverId: host.id }) : undefined}
      onCopy={text => { void copy(text, false); }}
    />
  );

  const listColumn = searchActive ? (
    <View testID="my-messages-calendar-list-column" style={layout.compact ? { gap: 6 } : { flex: 1, gap: 6, minHeight: 200 }}>
      {searchScroller}
    </View>
  ) : weekOpen ? (
    <View testID="my-messages-calendar-list-column" style={layout.compact ? { gap: 6 } : { flex: 1, gap: 6, minHeight: 200 }}>
      {decisionControls}
      {layout.compact ? weekPanel : (
        <ScrollView
          testID="my-messages-week-scroll"
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{ paddingBottom: padding }}
        >
          {weekPanel}
        </ScrollView>
      )}
    </View>
  ) : (
    <View testID="my-messages-calendar-list-column" style={layout.compact ? { gap: 6 } : { flex: 1, gap: 6, minHeight: 200 }}>
      {filterAgentId !== null ? (
        <Pressable
          testID="my-messages-calendar-filter"
          accessibilityRole="button"
          accessibilityLabel={t("myMessages.calendar.monthPanelFilterClear")}
          onPress={() => setFilterAgentId(null)}
          style={{
            flexDirection: "row", alignItems: "center", gap: 6,
            paddingVertical: 5, paddingHorizontal: 8,
            borderRadius: 8, borderWidth: 1,
            borderColor: tokens.accent, backgroundColor: tokens.accentBg,
          }}
        >
          <Text style={{ ...body, fontSize: tokens.fs(12), flex: 1 }} numberOfLines={1}>
            {t("myMessages.calendar.monthPanelFilter", { title: filterTitle })}
          </Text>
          <Text style={{ ...body, fontSize: tokens.fs(12) }}>×</Text>
        </Pressable>
      ) : null}
      {decisionControls}
      {detail.status !== "error" || snapshot.daysStatus !== "error" ? (
        <Text testID="my-messages-screen-summary" style={body}>{summary}</Text>
      ) : null}
      {detail.status === "reading" ? (
        <Text testID="my-messages-screen-progress" style={muted}>
          {detail.progress
            ? t("myMessages.screenProgress", { done: detail.progress.done, total: detail.progress.total })
            : t("myMessages.calendar.dayLoading")}
        </Text>
      ) : null}
      {detail.status === "error" ? (
        <Text testID="my-messages-calendar-day-failed" accessibilityRole="alert" style={warning}>
          {t("myMessages.calendar.dayFailed")}
        </Text>
      ) : null}
      {detail.status === "denied" ? (
        <Text testID="my-messages-calendar-day-denied" accessibilityRole="alert" style={warning}>
          {t("accessDenied.full")}
        </Text>
      ) : null}
      {incomplete ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Text testID="my-messages-screen-incomplete" style={warning}>{t("myMessages.screenIncomplete")}</Text>
          {snapshot.daysStatus !== "error" ? (
            <Pressable testID="my-messages-screen-retry" accessibilityRole="button" style={button} onPress={actions.retry}>
              <Text style={body}>{t("myMessages.retry")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {scopedUnavailable > 0 ? (
        <Text testID="my-messages-screen-unavailable" accessibilityRole="alert" style={warning}>
          {t("myMessages.calendar.unavailable", { count: scopedUnavailable })}
        </Text>
      ) : null}
      {detail.status === "error" && snapshot.daysStatus !== "error" ? (
        <Pressable testID="my-messages-screen-retry" accessibilityRole="button" style={button} onPress={actions.retry}>
          <Text style={body}>{t("myMessages.retry")}</Text>
        </Pressable>
      ) : null}
      {ambiguityHere ? (
        <Text testID="my-messages-calendar-unreconciled" accessibilityRole="alert" style={warning}>
          {t("myMessages.calendar.dayUnreconciled")}
        </Text>
      ) : null}
      {countOnly > 0 ? (
        <Text testID="my-messages-calendar-count-only" style={muted}>
          {countOnly === 1
            ? t("myMessages.calendar.countOnlyOne")
            : t("myMessages.calendar.countOnly", { count: countOnly })}
        </Text>
      ) : null}
      {!onlyDecisions && emptyAnswer ? (
        <Text style={muted}>
          {filterAgentId === null
            ? t("myMessages.calendar.dayEmpty")
            : t("myMessages.calendar.monthPanelFilterEmpty")}
        </Text>
      ) : null}
      {onlyDecisions ? (
        <View testID="my-messages-decision-list" style={{ gap: 8, paddingBottom: padding }}>
          {backfillPending ? (
            <Text testID="my-messages-decisions-backfill" style={warning}>{t("myMessages.decisions.backfill")}</Text>
          ) : null}
          {decisionPartial ? (
            <Text testID="my-messages-decisions-partial" style={warning}>{t("myMessages.decisions.partial")}</Text>
          ) : null}
          {!detail.decisionsKnown && detail.status === "ready" ? (
            <Text testID="my-messages-decisions-unknown" style={muted}>{t("myMessages.decisions.unknown")}</Text>
          ) : null}
          {detail.decisionsKnown && decisionRows.length === 0 && detail.status === "ready" && !backfillPending ? (
            <Text testID="my-messages-decisions-empty" style={muted}>
              {filterAgentId === null
                ? t("myMessages.decisions.empty")
                : t("myMessages.calendar.monthPanelFilterEmpty")}
            </Text>
          ) : null}
          {groupSameDayDecisionHistory(decisionRows).map(({ latest: decision, previous }, index) => (
            <DecisionCard
              key={`${decision.agentId}:${decision.at}:${decision.question}:${index}`}
              priorChanges={previous}
              decision={decision}
              day={detail.day}
              time={formatClock(decision.at)}
              tokens={tokens}
              t={t}
              locale={locale}
              compact={layout.compact}
              untitled={t("myMessages.screenUntitled")}
              onOpen={openAgent
                ? () => openAgent({ agentId: decision.agentId, serverId: host.id })
                : undefined}
              onCopy={text => { void copy(text, false); }}
              {...(history.exclusionsAvailable
                ? { onExclude: () => setDecisionExcluded(decision, true) }
                : {})}
            />
          ))}
          {detail.excludedKnown && excludedRows.length > 0 ? (
            <View testID="my-messages-decision-excluded-list" style={{ gap: 8, paddingTop: 4 }}>
              <Text testID="my-messages-decision-excluded-title" style={muted}>
                {t("myMessages.decisions.excludedSection", { count: excludedRows.length })}
              </Text>
              {excludedRows.map((decision, index) => (
                <ExcludedDecisionCard
                  key={`excluded:${decision.agentId}:${decision.at}:${decision.question}:${index}`}
                  decision={decision}
                  time={formatClock(decision.at)}
                  tokens={tokens}
                  t={t}
                  compact={layout.compact}
                  onRestore={() => setDecisionExcluded(decision, false)}
                />
              ))}
            </View>
          ) : null}
        </View>
      ) : layout.compact ? (
        <View testID="my-messages-screen-list" style={{ gap: 8, paddingBottom: padding }}>
          {repeatItems.map((item, index) => (
            <React.Fragment key={repeatKeys[index]}>
              {renderDisplayItem(item)}
            </React.Fragment>
          ))}
        </View>
      ) : (
        <FlatList
          testID="my-messages-screen-list"
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingBottom: padding, gap: 8 }}
          data={repeatItems}
          keyExtractor={(_, index) => repeatKeys[index] ?? ""}
          renderItem={({ item }) => renderDisplayItem(item)}
        />
      )}
    </View>
  );

  const searchBox = searchVisible ? (
    <MyMessagesSearchBox
      value={searchDraft}
      onChange={changeSearch}
      onClear={clearSearch}
      tokens={tokens}
      t={t}
      compact={layout.compact}
    />
  ) : null;
  const controls = (
    <>
      {searchDraft.trim().length === 0 ? (
        <MyMessagesStatusStrip
          hostId={host.id}
          feed={unansweredFeed}
          approvalAgents={approvalAgents}
          openApprovalSettings={openApprovalSettings}
          focusedWorkspace={focusedWorkspace}
          tokens={tokens}
          t={t}
          compact={layout.compact}
          openAgent={openAgent
            ? agentId => openAgent({ agentId, serverId: host.id })
            : undefined}
          onCopyFallback={text => { void copy(text, isEmptyMessageText(text)); }}
          handoffDay={handoffDay}
        />
      ) : null}
      <AnswerQueueEntry open={openAnswerQueue} tokens={tokens} />
      <Pressable testID="my-messages-fold-answers" accessibilityRole="switch"
        accessibilityLabel={t("myMessages.fold.setting")} accessibilityState={{ checked: foldAnswers }}
        onPress={() => { void updateEnhancerPreferences({ foldAnswerCardAnswers: !foldAnswers }); }}
        style={{ ...button, alignSelf: "flex-start", minHeight: layout.compact ? 44 : 32,
          justifyContent: "center", borderColor: foldAnswers ? tokens.accent : tokens.border,
          backgroundColor: foldAnswers ? tokens.accentBg : "transparent" }}>
        <Text style={body}>{foldAnswers ? "✓ " : ""}{t("myMessages.fold.setting")}</Text>
      </Pressable>
      <Pressable testID="my-messages-fold-repeats" accessibilityRole="switch"
        accessibilityLabel={t("myMessages.repeat.setting")} accessibilityState={{ checked: foldRepeats }}
        onPress={() => { void updateEnhancerPreferences({ foldRepeatedMessages: !foldRepeats }); }}
        style={{ ...button, alignSelf: "flex-start", minHeight: layout.compact ? 44 : 32,
          justifyContent: "center", borderColor: foldRepeats ? tokens.accent : tokens.border,
          backgroundColor: foldRepeats ? tokens.accentBg : "transparent" }}>
        <Text style={body}>{foldRepeats ? "✓ " : ""}{t("myMessages.repeat.setting")}</Text>
      </Pressable>
      {layout.compact ? null : searchBox}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <Pressable testID="my-messages-calendar-prev" accessibilityRole="button"
          accessibilityState={{ disabled: prevDisabled }}
          style={prevDisabled ? arrowDisabled : touchButton}
          accessibilityLabel={view === "year" ? t("myMessages.calendar.previousYear") : t("myMessages.calendar.previousMonth")}
          disabled={prevDisabled}
          onPress={() => stepCalendar(-1)}>
          <Text style={body}>‹</Text>
        </Pressable>
        <Pressable testID="my-messages-calendar-title" accessibilityRole="button" style={titleButton}
          accessibilityLabel={view === "year" ? t("myMessages.calendar.showMonthView") : t("myMessages.calendar.showYear")}
          onPress={toggleYearView}>
          <Text style={{ ...body, fontWeight: "600" }}>
            {view === "year" ? String(year) : formatMonthTitle(locale, visibleMonth)}
          </Text>
        </Pressable>
        <Pressable testID="my-messages-calendar-next" accessibilityRole="button"
          accessibilityState={{ disabled: nextDisabled }}
          style={nextDisabled ? arrowDisabled : touchButton}
          accessibilityLabel={view === "year" ? t("myMessages.calendar.nextYear") : t("myMessages.calendar.nextMonth")}
          disabled={nextDisabled}
          onPress={() => stepCalendar(1)}>
          <Text style={body}>›</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
        <Pressable testID="my-messages-calendar-today" accessibilityRole="button" style={touchButton} onPress={() => goToday()}>
          <Text style={body}>{t("myMessages.calendar.today")}</Text>
        </Pressable>
        <Pressable testID="my-messages-screen-refresh" accessibilityRole="button" style={touchButton}
          onPress={() => { weekQuietToken.current += 1; actions.refresh(); setWeekReload(value => value + 1); }}>
          <Text style={body}>{t("myMessages.screenRefresh")}</Text>
        </Pressable>
      </View>
      {notice ? (
        <Text testID="my-messages-calendar-notice" accessibilityRole="alert" style={warning}>
          {t("myMessages.calendar.notice")}
        </Text>
      ) : null}
      {noticeFull ? (
        <Text testID="my-messages-calendar-notice-full" accessibilityRole="alert" style={warning}>
          {t("myMessages.calendar.noticeCacheFull")}
        </Text>
      ) : null}
    </>
  );
  return (
    <View
      testID="my-messages-screen-root"
      ref={rootRef as unknown as React.Ref<View>}
      {...(Platform.OS === "web"
        ? { onKeyDown: handleScreenKeyDown } as Record<string, unknown>
        : {})}
      style={{ flex: 1, backgroundColor: tokens.surface0, padding, gap: 8 }}
    >
      {layout.compact ? searchBox : controls}
      <View
        testID="my-messages-calendar-body"
        style={{ flex: 1, flexDirection: layout.compact ? "column" : "row", gap: 12, minHeight: 0 }}
      >
        {layout.compact ? (
          <ScrollView
            testID="my-messages-calendar-page-scroll"
            style={{ flex: 1 }}
            contentContainerStyle={{ gap: 8 }}
            keyboardShouldPersistTaps="handled"
          >
            {controls}
            {searchActive ? null : calendarBlock}
            {!searchActive && showMonthPanel && layout.compact ? (
              <MonthPanel
                title={panelTitle}
                summary={panelSummary}
                conversations={topConversationsThisMonth}
                filterAgentId={filterAgentId}
                onToggleFilter={toggleFilter}
                incomplete={monthIncomplete}
                rankingState={rankingState}
                decisions={monthDecisionCount}
                decisionsKnown={snapshot.decisionsKnown}
                decisionsPending={monthBackfillPending}
                decisionMonthLabel={decisionMonthLabel}
                compact
                locale={locale}
                tokens={tokens}
                t={t}
              />
            ) : null}
            {listColumn}
          </ScrollView>
        ) : (
          <>
            <View style={{ width: 320, alignSelf: "stretch", minHeight: 0 }}>
              <ScrollView
                testID={LEFT_SCROLL_TEST_ID}
                style={{ flex: 1, minHeight: 0 }}
                contentContainerStyle={{ gap: 6, ...(showMonthPanel ? { paddingBottom: padding } : {}) }}
              >
                {calendarBlock}
                {showMonthPanel ? (
                  <MonthPanel
                    title={panelTitle}
                    summary={panelSummary}
                    conversations={topConversationsThisMonth}
                    filterAgentId={filterAgentId}
                    onToggleFilter={toggleFilter}
                    incomplete={monthIncomplete}
                    rankingState={rankingState}
                    decisions={monthDecisionCount}
                    decisionsKnown={snapshot.decisionsKnown}
                    decisionsPending={monthBackfillPending}
                    decisionMonthLabel={decisionMonthLabel}
                    compact={false}
                    locale={locale}
                    tokens={tokens}
                    t={t}
                  />
                ) : null}
              </ScrollView>
            </View>
            {listColumn}
          </>
        )}
      </View>
    </View>
  );
}
