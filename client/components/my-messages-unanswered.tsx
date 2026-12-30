import React from "react";
import { Pressable, Text, View } from "react-native";
import { unansweredAgentStop, unansweredTitlePreview, type UnansweredQuestionRow } from "../../shared/unanswered-questions";
import { questionNudgeReplyDelayedUntil, questionNudgeReplySnoozed } from "../../shared/question-notifications";
import type { PendingApprovalRow } from "../../shared/pending-approvals";
import type { ApprovalAgents } from "../approval-actions";
import type { FocusedWorkspaceStore } from "../answer-pill";
import { ApprovalWaitingRow } from "./approval-waiting-row";
import { MyMessagesHandoffCopy } from "./my-messages-handoff-copy";
import { AgentConversationIcon } from "./conversation-provider-icon";
import { countableUnansweredRows } from "../unanswered-badges";
import { formatWaitText, waitIsLong } from "../answer-wait";
import { currentTimers, nowMs } from "../my-messages-clock";
import type { DecisionWeekDay } from "../my-messages-decision-week";
import {
  createMyMessagesUnansweredFeed,
  emptyUnansweredSnapshot,
  type UnansweredSnapshot,
} from "../my-messages-unanswered-feed";
import {
  optionSessionVersion,
  subscribeOptionSession,
} from "../option-session";
import {
  areEnhancerPreferencesReady,
  getEnhancerPreferences,
  setQuestionNudgeReplyDelay,
  snoozeQuestionNudges,
  snoozeQuestionNudgeReply,
  subscribeEnhancerPreferences,
  updateEnhancerPreferences,
} from "../preferences";
import { localDateKey } from "../../shared/local-day";
import type { Translate } from "../translation";
import { plainCardText } from "./inline-card-markdown";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * Waiting conversations: unanswered lettered questions and pending host approvals.
 *
 * The block sits inside "Waiting for me". The rules that decide a
 * row are in `shared/unanswered-questions.ts`; this module applies the two states only the
 * client knows - a card dismissed with "Not options" and a card still counting down before
 * its answer leaves - and draws the rows. It subscribes to the answer-card sessions so a
 * countdown or dismissal is reflected at once, and runs its own one-minute clock so the
 * wait label and its thirty-minute emphasis move while the page stays open.
 *
 * A complete empty list says "None" and shows the scan scope. With rows, the scope is behind an info
 * toggle. An incomplete list names the unchecked conversations. Default is expanded with
 * at most five rows; "N more" opens the rest. The header folds the whole list.
 */

export const UNANSWERED_VISIBLE_ROWS = 5;
const UNCHECKED_VISIBLE_NAMES = 3;
const WAIT_TICK_MS = 60_000;

function formatReminderClock(until: number): string {
  const date = new Date(until);
  return [date.getHours(), date.getMinutes()].map(value => String(value).padStart(2, "0")).join(":");
}
const subscribeNoFocus = () => () => {};
const noFocusedWorkspace = () => null;

interface WaitingConversation {
  agentId: string;
  title: string | null;
  question?: UnansweredQuestionRow;
  approval?: PendingApprovalRow;
}

type UnansweredEntry =
  | { kind: "question"; agentId: string; title: string | null; depth: number; row: UnansweredQuestionRow }
  | { kind: "heading"; agentId: string; title: string | null; depth: number }
  | { kind: "approval"; row: PendingApprovalRow; depth: number };

/** Keep parent groups intact and keep the wait order within each workspace priority. */
function combinedUnansweredEntries(
  rows: readonly UnansweredQuestionRow[],
  approvals: readonly PendingApprovalRow[],
  focusedWorkspaceId: string | null,
  snoozedWorkspaces: ReadonlySet<string>,
): UnansweredEntry[] {
  const byId = new Map<string, WaitingConversation>();
  const children = new Map<string, WaitingConversation[]>();
  const add = (agentId: string, title: string | null) => {
    const found = byId.get(agentId);
    if (found) return found;
    const entry: WaitingConversation = { agentId, title };
    byId.set(agentId, entry);
    return entry;
  };
  for (const row of rows) {
    if (row.parent) add(row.parent.agentId, row.parent.title);
    const entry = add(row.agentId, row.title);
    entry.title = row.title;
    entry.question = row;
  }
  for (const row of approvals) {
    if (row.parent) add(row.parent.agentId, row.parent.title);
    const entry = add(row.agentId, row.title);
    if (!entry.question) entry.title = row.title;
    entry.approval = row;
  }
  const parentOf = (entry: WaitingConversation) => entry.question?.parent ?? entry.approval?.parent;
  for (const entry of byId.values()) {
    const parentId = parentOf(entry)?.agentId;
    if (!parentId) continue;
    const siblings = children.get(parentId) ?? [];
    if (siblings.length === 0) children.set(parentId, siblings);
    siblings.push(entry);
  }

  type Group = { at: number; id: string; workspaceId?: string | null; entries: UnansweredEntry[] };
  const questionGroups: Group[] = [];
  const approvalGroups: Group[] = [];
  for (const root of byId.values()) {
    if (parentOf(root)) continue;
    const group: UnansweredEntry[] = [];
    let firstQuestion: number | undefined;
    let oldestApproval = Infinity;
    let workspaceId: string | null | undefined;
    const append = ({ agentId, title, question, approval }: WaitingConversation, depth: number) => {
      if (question) {
        firstQuestion ??= question.askedAt;
        workspaceId ??= question.workspaceId;
        group.push({ kind: "question", agentId, title, depth, row: question });
      }
      if (approval) {
        const at = approval.since ?? Infinity;
        const entry = { kind: "approval" as const, row: approval, depth };
        if (question && depth === 0 && !children.has(agentId)) {
          approvalGroups.push({ at, id: agentId, workspaceId: approval.workspaceId, entries: [entry] });
        } else {
          oldestApproval = Math.min(oldestApproval, at);
          workspaceId ??= approval.workspaceId;
          group.push(entry);
        }
      }
      if (!question && !approval) group.push({ kind: "heading", agentId, title, depth });
      for (const child of children.get(agentId) ?? []) append(child, depth + 1);
    };
    append(root, 0);
    const at = firstQuestion ?? oldestApproval;
    (firstQuestion === undefined ? approvalGroups : questionGroups).push({ at, id: root.agentId, workspaceId, entries: group });
  }
  approvalGroups.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const display: Group[] = [];
  let next = 0;
  for (const group of questionGroups) {
    while (next < approvalGroups.length && approvalGroups[next]!.at <= group.at) display.push(approvalGroups[next++]!);
    display.push(group);
  }
  for (; next < approvalGroups.length; next += 1) display.push(approvalGroups[next]!);
  // Use the displayed workspace, not a child's separate conversation workspace.
  const priority = ({ workspaceId }: Group) => !workspaceId ? 1
    : workspaceId === focusedWorkspaceId ? 0
    : snoozedWorkspaces.has(workspaceId) ? 2 : 1;
  return display.sort((a, b) => priority(a) - priority(b)).flatMap(group => group.entries);
}

/** A heading only groups rows; it never counts as a row of its own. */
function isCountedEntry(entry: UnansweredEntry): boolean {
  return entry.kind !== "heading";
}

export interface MyMessagesUnansweredProps {
  feed: ReturnType<typeof createMyMessagesUnansweredFeed>;
  tokens: ExtendedThemeTokens;
  t: Translate;
  compact: boolean;
  /** Opens the conversation; the caller supplies the same opener the day rows use. */
  openAgent?: (agentId: string) => void;
  approvalAgents?: ApprovalAgents;
  openApprovalSettings?: () => void;
  /** Fallback when the host has no navigation: copy the first question's full title. */
  onCopyFallback?: (text: string) => void;
  /** The current day's already-loaded decision list, if the week view has it. */
  handoffDay?: DecisionWeekDay;
  focusedWorkspace?: FocusedWorkspaceStore;
}

export function MyMessagesUnanswered({
  feed, tokens, t, compact, openAgent, onCopyFallback, approvalAgents, openApprovalSettings, handoffDay, focusedWorkspace,
}: MyMessagesUnansweredProps) {
  const [snapshot, setSnapshot] = React.useState<UnansweredSnapshot>(() => emptyUnansweredSnapshot());
  const [open, setOpen] = React.useState(true);
  const [showAll, setShowAll] = React.useState(false);
  const [showScope, setShowScope] = React.useState(false);
  const [snoozeMenuFor, setSnoozeMenuFor] = React.useState<string | null>(null);
  const [rechecking, setRechecking] = React.useState(false);
  const [now, setNow] = React.useState(() => nowMs());
  const hadRows = React.useRef(false);
  // Any answer-card change (draft, dismissal, countdown, send) re-renders the block at once;
  // the version is the cached snapshot `useSyncExternalStore` compares. Preference changes
  // also reach the rows without waiting for the next poll.
  React.useSyncExternalStore(subscribeOptionSession, optionSessionVersion, optionSessionVersion);
  const preferences = React.useSyncExternalStore(subscribeEnhancerPreferences, getEnhancerPreferences, getEnhancerPreferences);

  React.useEffect(() => {
    const session = feed.mount({ publish: setSnapshot });
    return () => session.stop();
  }, [feed]);

  const rows = snapshot.status === "unsupported" || snapshot.status === "denied" ? [] : countableUnansweredRows(snapshot.rows);
  const approvals = snapshot.permissions ?? [];
  const waitingIds = new Set([...rows, ...approvals].map(row => row.agentId));
  const hasRows = waitingIds.size > 0;
  const focus = hasRows && open ? focusedWorkspace : undefined;
  const focusedWorkspaceId = React.useSyncExternalStore(
    focus?.subscribe ?? subscribeNoFocus, focus?.getSnapshot ?? noFocusedWorkspace, noFocusedWorkspace,
  );
  const uncheckedCount = snapshot.unchecked.length;
  const partial = snapshot.directoryPartial;
  const failed = snapshot.status === "error";
  const unfinished = uncheckedCount > 0 || partial || failed;
  const stale = snapshot.stale;
  const showEmptyScope = snapshot.status === "ready" && !hasRows && !unfinished && !stale;
  const visible = snapshot.status !== "unsupported" && (hasRows || unfinished || stale || showEmptyScope);
  // Rows that appear after an empty list must show their real age on the first frame.
  const displayNow = hasRows && !hadRows.current ? nowMs() : now;
  hadRows.current = hasRows;

  // One slow tick keeps the waited time and its thirty-minute emphasis moving. It runs only
  // while there are waiting rows.
  React.useEffect(() => {
    if (!hasRows) return;
    setNow(nowMs());
    const timers = currentTimers();
    let handle: unknown = null;
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      setNow(nowMs());
      handle = timers.set(tick, WAIT_TICK_MS);
    };
    handle = timers.set(tick, WAIT_TICK_MS);
    return () => {
      stopped = true;
      if (handle !== null) timers.clear(handle);
    };
  }, [hasRows]);

  // A new answer can shrink the list below the "show all" threshold; the extra state must not
  // survive into a different set of rows.
  React.useEffect(() => { setShowAll(false); setSnoozeMenuFor(null); }, [snapshot.rows.length, approvals.length]);
  React.useEffect(() => { if (!hasRows) setShowScope(false); }, [hasRows]);

  const handoff = handoffDay ? (
    <MyMessagesHandoffCopy key={handoffDay.day} day={handoffDay} questions={rows} waiting={snapshot} compact={compact} tokens={tokens} t={t} />
  ) : null;
  const withHandoff = (block: React.ReactNode) => <>{handoff}{block}</>;

  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const small = { ...muted, fontSize: tokens.fs(11) };
  const warning = { ...muted, color: tokens.warning };
  const danger = { ...muted, color: tokens.danger };
  const button = { paddingVertical: compact ? 10 : 6, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: tokens.border };
  const blockStyle = { gap: 6, minWidth: 0 };
  if (snapshot.status === "denied") {
    return withHandoff(
      <View testID="my-messages-unanswered" style={blockStyle}>
        <Text testID="my-messages-unanswered-denied" accessibilityRole="alert" style={muted}>
          {t("accessDenied.short")}
        </Text>
      </View>,
    );
  }
  if (!visible) {
    return withHandoff(<Text style={muted}>{t(snapshot.status === "unsupported" ? "myMessages.status.unavailable" : "myMessages.status.checking")}</Text>);
  }

  const scopeNote = (
    <Text testID="my-messages-unanswered-scope" style={small}>
      {t("myMessages.unanswered.scanScope")}
    </Text>
  );
  const uncheckedNames = snapshot.unchecked.slice(0, UNCHECKED_VISIBLE_NAMES);
  const uncheckedMore = uncheckedCount - uncheckedNames.length;
  const uncheckedDetails = uncheckedCount > 0 ? (
    <>
      <View testID="my-messages-unchecked-names" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline" }}>
        <Text style={small}>{t("myMessages.unanswered.uncheckedPrefix")}</Text>
        {uncheckedNames.map(({ agentId, title }, index) => {
          const name = title?.trim() || t("myMessages.screenUntitled");
          const separator = index < uncheckedNames.length - 1 ? t("myMessages.unanswered.uncheckedSeparator") : "";
          return (
            <View key={agentId} style={{ flexDirection: "row", alignItems: "baseline", maxWidth: "100%" }}>
              {openAgent ? (
                <Pressable
                  testID="my-messages-unchecked-conversation"
                  accessibilityRole="button"
                  accessibilityLabel={name}
                  accessibilityHint={t("myMessages.screenOpenHint")}
                  onPress={() => openAgent(agentId)}
                  style={{ flexShrink: 1, paddingVertical: compact ? 6 : 0 }}
                >
                  <Text numberOfLines={1} style={{ ...small, color: tokens.accent, textDecorationLine: "underline" }}>{name}</Text>
                </Pressable>
              ) : (
                <Text numberOfLines={1} style={{ ...small, flexShrink: 1 }}>{name}</Text>
              )}
              {separator ? <Text style={small}>{separator}</Text> : null}
            </View>
          );
        })}
        {uncheckedMore > 0 ? (
          <Text testID="my-messages-unchecked-more" style={small}>
            {t("myMessages.unanswered.uncheckedMore", { count: uncheckedMore })}
          </Text>
        ) : null}
      </View>
      <Pressable
        testID="my-messages-unchecked-recheck"
        accessibilityRole="button"
        accessibilityState={{ disabled: rechecking, busy: rechecking }}
        disabled={rechecking}
        style={{ ...button, alignSelf: "flex-start" }}
        onPress={async () => {
          if (rechecking) return;
          setRechecking(true);
          try {
            await feed.recheckUnchecked(snapshot.unchecked.map(row => row.agentId));
          } finally {
            setRechecking(false);
          }
        }}
      >
        <Text style={small}>{t(rechecking ? "myMessages.unanswered.rechecking" : "myMessages.unanswered.recheck")}</Text>
      </Pressable>
    </>
  ) : null;

  if (!hasRows) {
    // An incomplete empty list keeps the existing notice order and has no fold header.
    const notice = failed
      ? t("myMessages.unanswered.failed")
      : stale
        ? t("myMessages.unanswered.stale")
        : uncheckedCount > 0
          ? uncheckedCount === 1
            ? t("myMessages.unanswered.incompleteOne")
            : t("myMessages.unanswered.incomplete", { count: uncheckedCount })
          : t("myMessages.unanswered.partial");
    return withHandoff(
      <View testID="my-messages-unanswered" style={blockStyle}>
        {showEmptyScope ? (
          <>
            <Text style={muted}>{t("myMessages.status.none")}</Text>
            {scopeNote}
          </>
        ) : (
          <Text
            testID={stale && !failed ? "my-messages-unanswered-stale" : "my-messages-unanswered-incomplete"}
            accessibilityRole="alert"
            style={stale ? danger : warning}
          >
            {notice}
          </Text>
        )}
        {uncheckedDetails}
      </View>
    );
  }

  // Build the nested view from every row first: a parent that has its own question must not
  // become a heading just because its row is below the preview limit. Approvals join the same
  // list by wait time. The preview then cuts the display list, headings included, so
  // expanding never draws the parent twice.
  const today = localDateKey(displayNow);
  const snoozedWorkspaces = new Set(
    (preferences.questionNudgeSnoozes ?? []).filter(entry => entry.day === today).map(entry => entry.workspaceId),
  );
  const display = combinedUnansweredEntries(rows, approvals, focusedWorkspaceId, snoozedWorkspaces);
  const shown = showAll ? display : display.slice(0, UNANSWERED_VISIBLE_ROWS);
  const firstHintRow = areEnhancerPreferencesReady() && preferences.showApprovalNotifications === false
    && preferences.approvalNotificationHintSeen === false
    // A host-native question never sends this plugin's approval notification, so turning
    // the setting on would not change it; keep the hint for a request it would announce.
    ? shown.find(entry => entry.kind === "approval" && entry.row.request?.kind !== "question")
    : undefined;
  const hiddenCount = display.slice(shown.length).filter(isCountedEntry).length;
  const title = approvals.length > 0
    ? t("myMessages.unanswered.waiting", { count: waitingIds.size })
    : rows.length === 1
    ? t("myMessages.unanswered.titleOne")
    : t("myMessages.unanswered.title", { count: rows.length });

  return withHandoff(
    <View testID="my-messages-unanswered" style={blockStyle}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Pressable
          testID="my-messages-unanswered-toggle"
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={title}
          accessibilityHint={approvals.length > 0
            ? open ? t("myMessages.unanswered.collapseWaiting") : t("myMessages.unanswered.expandWaiting")
            : open ? t("myMessages.unanswered.collapse") : t("myMessages.unanswered.expand")}
          onPress={() => {
            setOpen(value => !value);
            setShowScope(false);
          }}
          style={{ flex: 1, justifyContent: "center", minHeight: compact ? 44 : undefined }}
        >
          <Text style={{ ...body, fontWeight: "600" }} numberOfLines={1}>
            {open ? "▾ " : "▸ "}{title}
          </Text>
        </Pressable>
        {open ? (
          <Pressable
            testID="my-messages-unanswered-scope-toggle"
            accessibilityRole="button"
            accessibilityLabel={t("myMessages.unanswered.scanScopeLabel")}
            accessibilityState={{ expanded: showScope }}
            onPress={() => setShowScope(value => !value)}
            style={{ alignItems: "center", justifyContent: "center", minWidth: compact ? 44 : 24, minHeight: compact ? 44 : 24 }}
          >
            <Text style={{ ...small, fontWeight: "600" }}>?</Text>
          </Pressable>
        ) : null}
      </View>
      {open ? (
        <>
          <View style={{ gap: 6 }}>
            {shown.map(entry => {
              if (entry.kind === "approval") {
                const { since, agentId, request } = entry.row;
                const waitText = (since === null ? null : formatWaitText(t, since, displayNow))
                  ?? t("myMessages.unanswered.approvalWaitUnknown");
                return <ApprovalWaitingRow key={JSON.stringify([agentId, request?.id])} row={entry.row} depth={entry.depth}
                  t={t} tokens={tokens} compact={compact} waitText={waitText}
                  waitLong={since !== null && waitIsLong(since, displayNow)}
                  openAgent={openAgent} agents={approvalAgents} refresh={() => feed.refresh?.() ?? Promise.resolve()}
                  notificationHint={entry === firstHintRow ? {
                    openSettings: openApprovalSettings,
                    dismiss: () => { void updateEnhancerPreferences({ approvalNotificationHintSeen: true }); },
                  } : undefined} />;
              }
              const { agentId, title, depth } = entry;
              const name = title?.trim() ? title : t("myMessages.screenUntitled");
              if (entry.kind === "heading") return (
                <View key={agentId} style={{ flexDirection: "row", alignItems: "center", gap: 6,
                  minWidth: 0, paddingHorizontal: 8, marginStart: Math.min(depth, 3) * 16 }}>
                  <AgentConversationIcon agentId={agentId} />
                  <Text testID="my-messages-unanswered-parent" accessibilityRole="header"
                    style={{ ...muted, fontWeight: "600", flex: 1, minWidth: 0 }} numberOfLines={1}>
                    {name}
                  </Text>
                </View>
              );
              const question = entry.row;
              const conversation = question.parent ? t("myMessages.unanswered.subAgent", { title: name }) : name;
              const firstQuestionFull = plainCardText(question.firstQuestionTitle).trim() || t("myMessages.unanswered.untitledQuestion");
              const firstQuestion = unansweredTitlePreview(firstQuestionFull);
              const countText = question.questionCount === 1
                ? t("myMessages.unanswered.questionsOne")
                : t("myMessages.unanswered.questions", { count: question.questionCount });
              const waitText = formatWaitText(t, question.askedAt, displayNow);
              const waitLong = waitIsLong(question.askedAt, displayNow);
              // Same status rule and wording as the answer queue: a stopped or closed agent
              // still waits here, so the row says so instead of looking like an ordinary
              // wait. A host that reports no status draws no warning.
              const stop = unansweredAgentStop(question.status);
              const stopWord = stop === "stopped" ? t("answerQueue.agentStopped")
                : stop === "closed" ? t("answerQueue.agentClosed") : null;
              const openConversation = openAgent && (() => openAgent(question.agentId));
              // Rule 13: a reply snooze is the finer key; a workspace snooze is the older one.
              // A row without a workspace id draws no control, as before.
              const snoozed = !!question.workspaceId && snoozedWorkspaces.has(question.workspaceId);
              const replySnoozed = questionNudgeReplySnoozed(
                question,
                preferences.questionNudgeReplySnoozes,
                today,
              );
              const canSnoozeReply = !!question.replyFingerprint;
              const replyTarget = {
                agentId, replyFingerprint: question.replyFingerprint ?? "",
                lastUserMessageAt: question.lastUserMessageAt ?? null,
                workspaceId: question.workspaceId, askedAt: question.askedAt,
              };
              const delayedUntil = questionNudgeReplyDelayedUntil(question, preferences.questionNudgeReplyDelays, displayNow);
              const delayedClock = delayedUntil === undefined ? null : formatReminderClock(delayedUntil);
              const menuKey = `${question.agentId}:${question.askedAt}`;
              const menuOpen = snoozeMenuFor === menuKey;
              // The label follows the effective scope: a muted workspace reads as a muted
              // workspace even when an older, finer entry also exists.
              const mutedLabel = snoozed
                ? t("myMessages.unanswered.snoozedWorkspace")
                : replySnoozed
                  ? t("myMessages.unanswered.snoozedOne")
                  : t("myMessages.unanswered.snooze");
              const snoozeLabel = delayedClock && !snoozed && !replySnoozed
                ? t("myMessages.unanswered.delayedUntil", { time: delayedClock })
                : mutedLabel;
              return (
                <Pressable
                  key={`${question.agentId}:${question.askedAt}`}
                  testID="my-messages-unanswered-row"
                  accessibilityRole="button"
                  accessibilityLabel={[conversation, countText, waitText, stopWord].filter(Boolean).join(", ")}
                  accessibilityHint={openConversation ? t("myMessages.screenOpenHint") : undefined}
                  onPress={() => {
                    if (openConversation) openConversation();
                    else onCopyFallback?.(firstQuestionFull);
                  }}
                  style={{ paddingVertical: 7, paddingHorizontal: 8, borderRadius: 8, backgroundColor: tokens.surface0, gap: 3,
                    ...(depth > 0 ? { marginStart: Math.min(depth, 3) * 12 } : {}) }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <AgentConversationIcon agentId={agentId} />
                    <Text style={{ ...muted, flex: 1, minWidth: 0 }} numberOfLines={1}>{conversation}</Text>
                    {waitText ? (
                      <Text
                        testID="my-messages-unanswered-wait"
                        style={waitLong ? { ...danger, fontWeight: "600" } : small}
                      >
                        {waitText}
                      </Text>
                    ) : null}
                    {stopWord ? (
                      <Text
                        testID="my-messages-unanswered-stop"
                        style={{ ...small, flexShrink: 0 }}
                        numberOfLines={1}
                      >
                        {stopWord}
                      </Text>
                    ) : null}
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                    <Text style={{ ...body, flex: 1, minWidth: 0 }} numberOfLines={1}>{firstQuestion}</Text>
                    <Text style={small}>{countText}</Text>
                    {question.workspaceId ? (
                      <Pressable
                        testID="my-messages-unanswered-snooze"
                        accessibilityRole="button"
                        accessibilityLabel={snoozeLabel}
                        accessibilityState={{ expanded: menuOpen }}
                        onPress={(event) => {
                          // The row itself opens the conversation; the snooze must not.
                          event?.stopPropagation?.();
                          setSnoozeMenuFor(menuOpen ? null : menuKey);
                        }}
                        style={{ ...button, paddingVertical: compact ? 8 : 3, paddingHorizontal: 8 }}
                      >
                        <Text style={small}>{snoozeLabel}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                  {menuOpen ? (
                    // Keep the per-reply actions together, above the workspace action.
                    <View
                      testID="my-messages-unanswered-snooze-menu"
                      accessibilityLabel={t("myMessages.unanswered.snoozeMenuLabel")}
                      style={{ gap: 4, paddingTop: 4 }}
                    >
                      {canSnoozeReply ? (
                        <Pressable
                          testID="my-messages-unanswered-snooze-one"
                          accessibilityRole="button"
                          accessibilityLabel={t("myMessages.unanswered.snoozeOne")}
                          onPress={(event) => {
                            event?.stopPropagation?.();
                            setSnoozeMenuFor(null);
                            void snoozeQuestionNudgeReply(replyTarget, localDateKey(nowMs()));
                          }}
                          style={{ ...button, borderColor: tokens.accent, backgroundColor: tokens.accentBg, gap: 2 }}
                        >
                          <Text style={{ ...small, fontWeight: "600", color: tokens.accent }}>
                            {t("myMessages.unanswered.snoozeOne")}
                          </Text>
                          <Text style={small}>{t("myMessages.unanswered.snoozeOneHint")}</Text>
                        </Pressable>
                      ) : null}
                      {canSnoozeReply ? (delayedUntil !== undefined ? (
                        <Pressable
                          testID="my-messages-unanswered-delay-cancel"
                          accessibilityRole="button"
                          onPress={event => {
                            event?.stopPropagation?.();
                            setSnoozeMenuFor(null);
                            void setQuestionNudgeReplyDelay(replyTarget, null);
                          }}
                          style={button}
                        >
                          <Text style={small}>{t("myMessages.unanswered.delayCancel")}</Text>
                        </Pressable>
                      ) : ([1, 3] as const).map(hours => (
                        <Pressable
                          key={hours}
                          testID={`my-messages-unanswered-delay-${hours}`}
                          accessibilityRole="button"
                          onPress={event => {
                            event?.stopPropagation?.();
                            setSnoozeMenuFor(null);
                            const pressedAt = nowMs();
                            void setQuestionNudgeReplyDelay(replyTarget, pressedAt + hours * 3_600_000, pressedAt);
                          }}
                          style={button}
                        >
                          <Text style={small}>{t(hours === 1 ? "myMessages.unanswered.delayOneHour" : "myMessages.unanswered.delayThreeHours")}</Text>
                        </Pressable>
                      ))) : null}
                      <Pressable
                        testID="my-messages-unanswered-snooze-workspace"
                        accessibilityRole="button"
                        accessibilityLabel={t("myMessages.unanswered.snoozeWorkspace")}
                        onPress={(event) => {
                          event?.stopPropagation?.();
                          setSnoozeMenuFor(null);
                          if (!question.workspaceId) return;
                          void snoozeQuestionNudges(
                            question.workspaceId,
                            localDateKey(nowMs()),
                            replyTarget,
                          );
                        }}
                        style={{ ...button, gap: 2 }}
                      >
                        <Text style={{ ...small, fontWeight: "600" }}>
                          {t("myMessages.unanswered.snoozeWorkspace")}
                        </Text>
                        <Text style={small}>{t("myMessages.unanswered.snoozeWorkspaceHint")}</Text>
                      </Pressable>
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
          {hiddenCount > 0 ? (
            <Pressable
              testID="my-messages-unanswered-more"
              accessibilityRole="button"
              onPress={() => setShowAll(true)}
              style={{ ...button, alignSelf: "flex-start" }}
            >
              <Text style={body}>{t("myMessages.unanswered.more", { count: hiddenCount })}</Text>
            </Pressable>
          ) : null}
          {showAll && display.length > UNANSWERED_VISIBLE_ROWS ? (
            <Pressable
              testID="my-messages-unanswered-less"
              accessibilityRole="button"
              onPress={() => setShowAll(false)}
              style={{ ...button, alignSelf: "flex-start" }}
            >
              <Text style={body}>{t("myMessages.unanswered.showLess")}</Text>
            </Pressable>
          ) : null}
          {stale ? (
            <Text testID="my-messages-unanswered-stale" accessibilityRole="alert" style={warning}>
              {t("myMessages.unanswered.stale")}
            </Text>
          ) : null}
          {uncheckedCount > 0 ? (
            <Text testID="my-messages-unanswered-incomplete" accessibilityRole="alert" style={warning}>
              {uncheckedCount === 1
                ? t("myMessages.unanswered.incompleteOne")
                : t("myMessages.unanswered.incomplete", { count: uncheckedCount })}
            </Text>
          ) : null}
          {uncheckedCount === 0 && partial ? (
            <Text testID="my-messages-unanswered-incomplete" accessibilityRole="alert" style={warning}>
              {t("myMessages.unanswered.partial")}
            </Text>
          ) : null}
          {uncheckedDetails}
          {showScope ? (
            <>
              {scopeNote}
              <Text testID="my-messages-unanswered-order" style={small}>{t("myMessages.unanswered.order")}</Text>
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
