import React from "react";
import { Platform, Pressable, ScrollView, Text, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { useAgent, usePaseo, useRpc, useTranslation, useWorkspace, type PluginScreenProps } from "@getpaseo/plugin/client";
import * as PluginClient from "@getpaseo/plugin/client";
import type { PaseoAgentHandle } from "@getpaseo/client";
import { answerMessageId } from "../../shared/answer-outcome";
import { emptyQueueFreshness, markQueueRowOpened, observeQueueScan, type QueueFreshness } from "../../shared/answer-queue-freshness";
import { historyUnansweredRpc, unansweredAgentStop, type UnansweredQuestionRow } from "../../shared/unanswered-questions";
import { ANSWER_QUEUE_SCOPE, NEXT_CARD_ACTION, PREVIOUS_CARD_ACTION } from "../../shared/answer-queue";
import { QUEUE_RECEIPT_MS, readQueueReply, type QueueReply } from "../answer-queue";
import { markAnswerQueueScreenMounted, markAnswerQueueScreenUnmounted } from "../answer-queue-presence";
import { publishCardContexts } from "../answer-context";
import { AnswerNotDispatchedError } from "../answer-send-error";
import { formatWaitText } from "../answer-wait";
import { canQueueAnswer, checkAnswerQueueSupport, useAnswerQueueSupport } from "../host-answer-queue";
import { messages } from "../messages";
import {
  cancelQueueSendHold, getOptionSession, getOptionSessionAt, hasObservedHumanResponse, noteComposerAnswerStatus,
  optionSessionVersion, publishAssistantReply, resumeQueuedAnswer, subscribeOptionSession, useOptionSession, type GuardedOptionSender,
  answerDraftKey,
} from "../option-session";
import {
  answerDraftQuestionCount, areEnhancerPreferencesReady, subscribeEnhancerPreferences, useEnhancerPreferences,
} from "../preferences";
import type { Translate } from "../translation";
import { mergeUnansweredAnswer, documentIsVisible, subscribeDocumentVisibility } from "../unanswered-badges";
import { cachedOptionPreviewText, retainOptionPreviewKeys } from "../../shared/option-preview";
import { plainCardText } from "./inline-card-markdown";
import { pendingCardPermission, type PendingCardPermission } from "./answer-card-pending-permission";
import { OptionCard, cardOverlayIsOpen } from "./option-card";
import { QueueConversation, QUEUE_CONVERSATION_MIN_WIDTH, queueConversationAvailable } from "./queue-conversation";
import { AgentConversationIcon, ConversationProviderCatalog } from "./conversation-provider-icon";
import { buildThemeTokens, type ExtendedThemeTokens } from "./theme-tokens";
import { isTextEditor, isVisibleFocusSurface } from "./web-focus";

const rowKey = (row: UnansweredQuestionRow) => JSON.stringify([row.agentId, row.askedAt, row.replyText]);
/**
 * How often an open, visible queue asks the host again. The row timer inside `QueueRows`
 * only redraws wait ages; this clock spends a scan. The service keeps its own budget, so
 * this number is a user-visible latency, not a read budget: a new question can take up to
 * a minute to show up, and this is not a notification path.
 */
const QUEUE_SCAN_INTERVAL_MS = 60_000;
const touch = { minHeight: 44, minWidth: 44, paddingHorizontal: 10, justifyContent: "center" as const };
/**
 * Columns one character takes on the row's second line. Han, kana, hangul, full-width forms
 * and emoji take about twice the width of a Latin letter, so a name is cut by what it shows,
 * not by its code-point count.
 */
const WIDE_CHARACTER = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u;
/** Longest lead name, in columns, on a child row; the first question keeps the rest. */
const QUEUE_LEAD_MAX_COLUMNS = 24;

/** A lead's name for one row: line breaks fold and a long name ends in an ellipsis. */
function leadPreview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const characters = [...flat];
  let columns = 0;
  for (let index = 0; index < characters.length; index += 1) {
    columns += WIDE_CHARACTER.test(characters[index]!) ? 2 : 1;
    if (columns > QUEUE_LEAD_MAX_COLUMNS) return `${characters.slice(0, index).join("")}…`;
  }
  return flat;
}

/**
 * The lead's name for a child row, or null for a root row. A child whose lead has no
 * readable title falls back to the same "Untitled conversation" the waiting list uses,
 * so the row never shows an empty name or an agent id.
 */
function parentTitleOf(row: UnansweredQuestionRow, t: Translate): string | null {
  if (!row.parent) return null;
  return row.parent.title?.trim() || t("myMessages.screenUntitled");
}

type AdvanceReason = "sent" | "changed" | "dismissed" | "skipped";
type QueueList = { rows: UnansweredQuestionRow[]; status: "loading" | "ready" | "partial" | "error" };
type NotificationTarget = { agentId: string; key: string | null; sent?: true };
type QueueOrder = { skipped: string[]; revisiting: string[] };
type QueueSelection = { row: UnansweredQuestionRow; keepListFocus?: boolean };
/** null is All. A workspace id narrows the queue; "" is the Other group (no workspace id). */
type WorkspaceFilter = string | null;
type WorkspaceGroup = { id: string; rows: UnansweredQuestionRow[] };

function workspaceKeyOf(row: UnansweredQuestionRow): string {
  return (row.workspaceId ?? "").trim();
}

function inWorkspace(row: UnansweredQuestionRow, filter: WorkspaceFilter): boolean {
  return filter === null || workspaceKeyOf(row) === filter;
}

/** One group per workspace in the order its first row reaches the queue. */
function workspaceGroups(rows: readonly UnansweredQuestionRow[]): WorkspaceGroup[] {
  const groups = new Map<string, WorkspaceGroup>();
  for (const row of rows) {
    const id = workspaceKeyOf(row);
    const group = groups.get(id);
    if (group) group.rows.push(row);
    else groups.set(id, { id, rows: [row] });
  }
  return [...groups.values()];
}

/** True while the card is counting down, sending or queued: a filter switch must not hide it. */
function cardIsBusy(row: UnansweredQuestionRow): boolean {
  const card = getOptionSessionAt(row.agentId, row.askedAt);
  if (!card || (row.replyText !== undefined && row.replyText !== card.replyText)) return false;
  return card.sending || card.holdUntil !== null
    || card.sendState === "sending" || card.sendState === "queued" || card.sendState === "holding";
}

function useWorkspaceTitle(hostId: string, id: string): string | null {
  return useWorkspace({ kind: "workspace", hostId, id, key: JSON.stringify([hostId, id]) }, workspace => workspace.title) ?? null;
}

/** Title and directory in one subscription; the directory tail tells same-name workspaces apart. */
function useWorkspaceIdentity(hostId: string, id: string): { title: string | null; directory: string | null } {
  const value = useWorkspace({ kind: "workspace", hostId, id, key: JSON.stringify([hostId, id]) },
    workspace => [workspace.title ?? "", workspace.directory ?? ""].join("\u0000")) ?? "";
  if (!value) return { title: null, directory: null };
  const [title, directory] = value.split("\u0000");
  return { title: title || null, directory: directory || null };
}

function directoryTail(path: string | null): string {
  const parts = (path ?? "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}


function navigationLocked(row: UnansweredQuestionRow | null): boolean {
  if (!row) return false;
  const card = getOptionSessionAt(row.agentId, row.askedAt);
  return !!card && (row.replyText === undefined || row.replyText === card.replyText)
    && (card.sending || card.sendState === "sent");
}

export function AnswerQueueScreen({ theme, host, layout, params, navigation }: PluginScreenProps) {
  const { t } = useTranslation(messages);
  const { agents } = usePaseo();
  const request = useRpc(historyUnansweredRpc);
  const preferences = useEnhancerPreferences();
  const tokens = buildThemeTokens(theme.colors, preferences);
  const [list, setList] = React.useState<QueueList>({ rows: [], status: "loading" });
  const [selection, setSelection] = React.useState<QueueSelection | null>(null);
  const [workspaceFilter, setWorkspaceFilter] = React.useState<WorkspaceFilter>(null);
  const active = selection?.row ?? null;
  const [verifiedRow, setVerifiedRow] = React.useState<UnansweredQuestionRow | null>(null);
  const [removed, setRemoved] = React.useState<ReadonlySet<string>>(() => new Set());
  const [order, setOrder] = React.useState<QueueOrder>({ skipped: [], revisiting: [] });
  const [notification, setNotification] = React.useState<NotificationTarget | null>(null);
  const [expanded, setExpanded] = React.useState(!layout.compact || !!params.agentId);
  const [changedTitle, setChangedTitle] = React.useState<string | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [freshness, setFreshness] = React.useState<QueueFreshness>(emptyQueueFreshness);
  // How many questions of each row already hold a stored draft. Counted when a scan
  // lands or the draft cache becomes readable, never while rendering: rendering only
  // reads this table.
  const [draftCounts, setDraftCounts] = React.useState<Record<string, number>>({});
  const draftCacheReady = React.useSyncExternalStore(subscribeEnhancerPreferences, areEnhancerPreferencesReady, areEnhancerPreferencesReady);
  // The conversation pane starts open on a wide window; the card carries the button elsewhere.
  const [conversationOpen, setConversationOpen] = React.useState(true);
  const [conversationSheet, setConversationSheet] = React.useState(false);
  const { width } = useWindowDimensions();
  const chatAvailable = queueConversationAvailable();
  const wideConversation = chatAvailable && width >= QUEUE_CONVERSATION_MIN_WIDTH;
  // The sheet is a modal over the queue: while it is up the covered card must not answer keys.
  // Focus goes into the sheet on mount and returns to the button that opened it on close.
  const sheetRoot = React.useRef<HTMLElement | null>(null);
  const sheetFocusPending = React.useRef(false);
  const openButton = React.useRef<HTMLElement | null>(null);
  const sheetWasOpen = React.useRef(false);
  const attachSheet = React.useCallback((node: View | null) => {
    sheetRoot.current = node as unknown as HTMLElement | null;
    if (!node || !sheetFocusPending.current) return;
    sheetFocusPending.current = false;
    sheetRoot.current?.focus?.({ preventScroll: true });
  }, []);
  const attachOpenButton = React.useCallback((node: View | null) => {
    openButton.current = node as unknown as HTMLElement | null;
  }, []);
  React.useEffect(() => {
    if (conversationSheet) {
      sheetWasOpen.current = true;
      return;
    }
    if (!sheetWasOpen.current) return;
    sheetWasOpen.current = false;
    openButton.current?.focus?.({ preventScroll: true });
  }, [conversationSheet]);
  // A wider window swaps the sheet for the docked pane instead of drawing both.
  React.useEffect(() => {
    if (wideConversation && conversationSheet) setConversationSheet(false);
  }, [wideConversation, conversationSheet]);
  const scanToken = React.useRef<object | null>(null);
  const unchecked = React.useRef<string[]>([]);
  const root = React.useRef<HTMLElement | null>(null);
  const reportReady = React.useCallback((row: UnansweredQuestionRow) => setVerifiedRow(row), []);
  // The active card follows the host's status while it is open; the list row it belongs to
  // carries that same status so the two never disagree. A status word only changes when the
  // value changes, so this costs one redraw per real transition, not a tick.
  const reportStatus = React.useCallback((row: UnansweredQuestionRow, status: string | null) => {
    setList(previous => {
      // Agent and reply time identify the card here; the reply text can differ between a
      // scan row and the list copy a refresh produced, and a status word must still land.
      const index = previous.rows.findIndex(item => item.agentId === row.agentId && item.askedAt === row.askedAt);
      if (index < 0 || (previous.rows[index]!.status ?? null) === status) return previous;
      const rows = previous.rows.slice();
      rows[index] = { ...previous.rows[index]!, status };
      return { ...previous, rows };
    });
  }, []);
  React.useSyncExternalStore(subscribeOptionSession, optionSessionVersion, optionSessionVersion);
  // Count each row's stored draft from the settings snapshot, never while rendering. A scan,
  // a settings read that finally answers, and every completed draft write re-read once; a
  // send or a clear writes the draft, and its publish lands here, so the mark changes
  // without a scan, a timer or a Refresh. Nothing here writes a draft or polls.
  const readDraftCounts = React.useCallback((rows: readonly UnansweredQuestionRow[]) => {
    const counts: Record<string, number> = {};
    for (const row of rows) {
      try {
        const done = answerDraftQuestionCount(answerDraftKey(row.agentId, row.askedAt), row.questionCount, row.replyText);
        if (done !== null) counts[rowKey(row)] = done;
      } catch { /* an unreadable draft is no mark; the row itself stays usable */ }
    }
    setDraftCounts(counts);
  }, []);
  React.useEffect(() => {
    let live = true;
    readDraftCounts(list.rows);
    // The publish fires inside the write, while a draft read still refuses; the microtask
    // runs after that write settles, so this is the same snapshot read one step later.
    const unsubscribe = subscribeEnhancerPreferences(() => queueMicrotask(() => { if (live) readDraftCounts(list.rows); }));
    return () => { live = false; unsubscribe(); };
  }, [list.rows, draftCacheReady, readDraftCounts]);

  const refresh = React.useCallback(async (background = false) => {
    if (scanToken.current) return;
    const token = {};
    scanToken.current = token;
    // A clock tick is not something the reader asked for: it must not trade the list or the
    // empty state for a loading line, and it must not take the Refresh button away.
    if (!background) setRefreshing(true);
    try {
      const result = await request({
        fresh: true, queue: true,
        ...(unchecked.current.length ? { queueUnchecked: unchecked.current } : {}),
      });
      if (scanToken.current !== token) return;
      if (result.unsupported) throw new Error("Queue unavailable");
      unchecked.current = result.unchecked.map(row => row.agentId);
      setList(previous => {
        const complete = !result.directoryPartial && result.unchecked.length === 0;
        const merged = mergeUnansweredAnswer(complete ? [] : previous.rows, result);
        return { rows: merged.rows, status: merged.stale ? "partial" : "ready" };
      });
    } catch {
      if (scanToken.current === token) setList(previous => ({ ...previous, status: "error" }));
    } finally {
      if (scanToken.current === token) {
        scanToken.current = null;
        if (!background) setRefreshing(false);
      }
    }
  }, [request]);
  React.useEffect(() => {
    void refresh();
    return () => { scanToken.current = null; };
  }, [refresh]);
  // What counts as new is decided from the rows the screen actually shows, so a row kept
  // from the last good answer on an incomplete scan is never announced twice.
  React.useEffect(() => {
    const keys = list.rows.map(rowKey);
    setFreshness(current => observeQueueScan(current, keys, list.status));
  }, [list]);
  // A visible queue asks again every minute. A hidden page stops the clock and scans once
  // when it comes back instead of waiting for the next minute. The open scan above already
  // ran, so this effect only starts the clock.
  React.useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    let visible = documentIsVisible();
    const stop = () => { if (timer !== null) { clearInterval(timer); timer = null; } };
    const start = () => { stop(); timer = setInterval(() => { void refresh(true); }, QUEUE_SCAN_INTERVAL_MS); };
    if (visible) start();
    const unsubscribe = subscribeDocumentVisibility(() => {
      const next = documentIsVisible();
      if (next === visible) return;
      visible = next;
      if (visible) { void refresh(true); start(); }
      else stop();
    });
    return () => { stop(); unsubscribe(); };
  }, [refresh]);
  React.useEffect(() => {
    const node = root.current;
    if (node && isVisibleFocusSurface(node) && !node.contains(node.ownerDocument.activeElement)) node.focus({ preventScroll: true });
  }, []);

  const activeKey = active ? rowKey(active) : null;
  const available = new Map(list.rows.filter(row => {
    const key = rowKey(row);
    if (removed.has(key)) return false;
    if (key === activeKey) return true;
    if (preferences.dismissedOptionReplies.some(card => card.agentId === row.agentId && card.at === row.askedAt)) return false;
    const session = getOptionSessionAt(row.agentId, row.askedAt);
    if (session?.holdUntil || session?.sending) return false;
    if (session?.restoredUnboundDraft || (row.replyText !== undefined && session?.replyText !== row.replyText)) return true;
    return !session?.readOnly && !session?.dismissed && session?.sendState !== "sending";
  }).map(row => [rowKey(row), row]));
  const skippedAll: UnansweredQuestionRow[] = [];
  const revisitingAll: UnansweredQuestionRow[] = [];
  for (const [keys, group] of [[order.skipped, skippedAll], [order.revisiting, revisitingAll]] as const) {
    for (const key of keys) {
      const row = available.get(key);
      if (row) { group.push(row); available.delete(key); }
    }
  }
  const waitingAll = [...revisitingAll, ...available.values()];
  const rowsAll = [...waitingAll, ...skippedAll];
  const waiting = waitingAll.filter(row => inWorkspace(row, workspaceFilter));
  const skipped = skippedAll.filter(row => inWorkspace(row, workspaceFilter));
  const rows = [...waiting, ...skipped];
  const next = waiting[0];
  // Only rows the list shows count as new: a workspace chip never announces a row it hides.
  const newRows = rows.filter(row => freshness.fresh.has(rowKey(row)));
  // Counts come from the same visible rows the list renders, so a chip never disagrees
  // with the rows behind it. The active filter keeps its chip at zero to stay orientable.
  const chipGroups = workspaceGroups(rowsAll);
  if (workspaceFilter !== null && !chipGroups.some(group => group.id === workspaceFilter)) {
    chipGroups.push({ id: workspaceFilter, rows: [] });
  }
  const showWorkspaceChips = chipGroups.length > 1 || workspaceFilter !== null;
  const notificationAgentId = params.agentId;
  const target = notification?.agentId === notificationAgentId ? notification : null;
  const notificationPending = !!notificationAgentId && !target;
  const notifiedRow = notificationPending ? list.rows.find(row => row.agentId === notificationAgentId) : undefined;
  const landing = notificationPending && (!!notifiedRow || list.status === "ready");
  const locked = navigationLocked(active);
  // A scan must never end a card that is counting down, sending or queued: its send is
  // already under way and the send itself rechecks the question before anything leaves.
  // The one exception is a replacement at the same instant: the row still names that
  // conversation but its reply text changed, so the old answers no longer belong to it.
  const activeIsBusy = active ? cardIsBusy(active) : false;
  const activeKeyListed = active ? list.rows.some(row => rowKey(row) === rowKey(active)) : false;
  const activeConversationListed = active
    ? list.rows.some(row => row.agentId === active.agentId && row.askedAt === active.askedAt) : false;
  const activeMissingFromScan = list.status === "ready" && !activeKeyListed
    && !(activeIsBusy && !activeConversationListed);

  const chooseWorkspace = (filter: WorkspaceFilter) => {
    if (landing || filter === workspaceFilter) return;
    setWorkspaceFilter(filter);
    if (!active || inWorkspace(active, filter)) return;
    // A card that is counting down or leaving is never hidden by a filter switch: it stays
    // on screen until its send finishes, then the queue advances inside the new filter.
    if (cardIsBusy(active)) return;
    const candidate = waitingAll.find(row => inWorkspace(row, filter));
    setVerifiedRow(null);
    setChangedTitle(null);
    if (candidate) setSelection({ row: candidate });
    else setSelection(null);
  };

  // A display filter can hide a held or sending card. Only a complete scan can
  // establish that the target is absent. Until then, leave the visible rows usable.
  React.useEffect(() => {
    if (landing) {
      if (locked) return;
      setExpanded(true);
      setNotification({ agentId: notificationAgentId, key: notifiedRow ? rowKey(notifiedRow) : null });
      if (notifiedRow) {
        // A notification names a concrete card; show it even if the reader had filtered it out.
        if (!inWorkspace(notifiedRow, workspaceFilter)) setWorkspaceFilter(null);
        if (active && rowKey(notifiedRow) !== activeKey) cancelQueueSendHold(active.agentId, active.askedAt);
        if (rowKey(notifiedRow) !== activeKey) setSelection({ row: notifiedRow });
        // The reader is looking at this card now, whether it replaced another one or was
        // already open; a dot that stays on a card being answered would be a false count.
        setFreshness(current => markQueueRowOpened(current, rowKey(notifiedRow)));
      } else if (!active) {
        // The target is confirmed absent. Keep whatever card the reader picked (and any
        // countdown on it); only an empty screen falls back to the oldest card.
        if (next) {
          setSelection({ row: next });
          setFreshness(current => markQueueRowOpened(current, rowKey(next)));
        }
      }
    } else if (!active && next) {
      // An empty queue opens its only row: that is a card being read, not an unread arrival.
      setSelection({ row: next });
      setFreshness(current => markQueueRowOpened(current, rowKey(next)));
    }
  }, [landing, locked, notificationAgentId, notifiedRow, next, active, activeKey, workspaceFilter]);

  const staleNotification = !!target && !target.sent && (target.key === null
    || (target.key !== activeKey && list.status === "ready" && !list.rows.some(row => rowKey(row) === target.key)));
  const answeringNotification = !!target && !target.sent && active && target.key === activeKey
    && verifiedRow === active && getOptionSessionAt(active.agentId, active.askedAt)?.sendState !== "sent";
  const titleFor = (row: UnansweredQuestionRow) => row.title?.trim() || `${t("myMessages.screenUntitled")} · ${row.agentId.slice(0, 8)}`;
  const advance = React.useCallback((row: UnansweredQuestionRow, reason: AdvanceReason, title: string) => {
    const key = rowKey(row);
    if (reason === "skipped") {
      setOrder(previous => ({ ...previous, skipped: [...previous.skipped.filter(item => item !== key), key] }));
    } else {
      setRemoved(previous => new Set([...previous, key]));
      setNotification(previous => previous?.key !== key ? previous
        : reason === "sent" ? { ...previous, sent: true } : { ...previous, key: null });
    }
    setChangedTitle(reason === "changed" ? title : null);
    setVerifiedRow(current => current === row ? null : current);
    setSelection(current => current && rowKey(current.row) === key ? null : current);
    if (reason === "sent" || reason === "changed") void refresh(true);
  }, [refresh]);
  // Only the current filter's skipped rows return; another project's skipped row stays where it is.
  const restart = () => {
    const keys = skipped.map(rowKey);
    setOrder(previous => ({
      skipped: previous.skipped.filter(key => !keys.includes(key)),
      revisiting: [...previous.revisiting.filter(key => !keys.includes(key)), ...keys],
    }));
  };
  const pick = (row: UnansweredQuestionRow, keepListFocus = false) => {
    if (landing || rowKey(row) === activeKey || navigationLocked(active)) return false;
    if (active) cancelQueueSendHold(active.agentId, active.askedAt);
    setVerifiedRow(null);
    setChangedTitle(null);
    setSelection({ row, keepListFocus });
    setFreshness(current => markQueueRowOpened(current, rowKey(row)));
    return true;
  };
  const skip = () => {
    if (!active || landing || navigationLocked(active)) return false;
    cancelQueueSendHold(active.agentId, active.askedAt);
    advance(active, "skipped", titleFor(active));
    return true;
  };
  // Card keys live in one place: the queue's own actions move the selection, and the DOM
  // listener only keeps them as a fallback on a host that cannot register actions.
  // The queue has to know that it is the screen the host is already showing: an action's `run`
  // gets no current-screen information (see client/answer-queue-presence.ts), so the open
  // shortcut asks this module instead of pushing a second queue on top of this one.
  React.useEffect(() => {
    markAnswerQueueScreenMounted();
    return () => { markAnswerQueueScreenUnmounted(); };
  }, []);
  const cardKeysHost = typeof PluginClient.useActionScope === "function" && typeof PluginClient.useActionHandler === "function";
  const queueActionScope = cardKeysHost ? PluginClient.useActionScope(ANSWER_QUEUE_SCOPE) : null;
  const step = React.useCallback((offset: 1 | -1, fromList: { nodes: HTMLElement[]; index: number; keepFocus: boolean } | null): number | null => {
    const index = fromList ? fromList.index : rows.findIndex(row => rowKey(row) === activeKey);
    const destination = index === -1 ? (offset > 0 ? 0 : rows.length - 1)
      : Math.max(0, Math.min(rows.length - 1, index + offset));
    return pick(rows[destination]!, fromList?.keepFocus ?? false) ? destination : null;
  }, [activeKey, rows, pick]);
  const shortcutFocusIsElsewhere = React.useCallback((): boolean => {
    const activeElement = root.current?.ownerDocument?.activeElement as HTMLElement | null | undefined;
    if (!activeElement) return false;
    if (isTextEditor(activeElement)) return true;
    return !!activeElement.closest?.('[data-testid="answer-queue-conversation"], [data-testid="answer-queue-conversation-sheet"]');
  }, []);
  if (cardKeysHost) {
    PluginClient.useActionHandler(NEXT_CARD_ACTION, () => {
      if (conversationSheet || shortcutFocusIsElsewhere() || landing || navigationLocked(active) || !rows.length) return { handled: false as const };
      step(1, null);
    }, { scope: queueActionScope });
    PluginClient.useActionHandler(PREVIOUS_CARD_ACTION, () => {
      if (conversationSheet || shortcutFocusIsElsewhere() || landing || navigationLocked(active) || !rows.length) return { handled: false as const };
      step(-1, null);
    }, { scope: queueActionScope });
  }
  const keyboard = Platform.OS === "web" ? {
    ref: (node: View | null) => { root.current = node as unknown as HTMLElement | null; },
    tabIndex: -1 as const,
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      // The sheet is a modal over the queue: no queue key may act on the card it covers.
      if (conversationSheet) return;
      // The card's reply viewer can sit in a host portal; do not rely on the portal
      // stopping its keys before they reach the queue.
      if (cardOverlayIsOpen() || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
      const source = event.target as HTMLElement;
      if (isTextEditor(source) || source.closest?.("[data-answer-card-block]")) return;
      // The conversation pane keeps its own scroll and selection keys; the queue must not
      // take a key that started inside it.
      if (source.closest?.('[data-testid="answer-queue-conversation"], [data-testid="answer-queue-conversation-sheet"]')) return;
      const listRow = source.closest?.('[data-testid="answer-queue-row"]');
      const key = event.key.toLowerCase();
      if (key === "l") {
        if (event.repeat || !skip()) return;
        if (!listRow) root.current?.focus({ preventScroll: true });
      } else {
        const arrow = listRow && key === "arrowdown" ? 1 : listRow && key === "arrowup" ? -1 : 0;
        // A host with the action hooks runs J and K as keybindings; the DOM path below must
        // not handle them too, or one press would move two cards.
        const offset = arrow || (!cardKeysHost && key === "j" ? 1 : !cardKeysHost && key === "k" ? -1 : 0);
        if (!offset || landing || navigationLocked(active) || !rows.length) return;
        const nodes = listRow ? Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-testid="answer-queue-row"]')) : [];
        const listArrow = !!listRow && (key === "arrowdown" || key === "arrowup");
        const destination = step(offset as 1 | -1, listRow ? { nodes, index: nodes.indexOf(listRow as HTMLElement), keepFocus: listArrow } : null);
        if (destination !== null) {
          if (listArrow) nodes[destination]?.focus({ preventScroll: true });
          // Keep shortcuts available while the next card is being verified.
          else if (!listRow) root.current?.focus({ preventScroll: true });
        }
      }
      event.preventDefault();
      event.stopPropagation();
    },
  } : {};

  const body = { color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi };
  const muted = { ...body, fontSize: tokens.fs(13), color: tokens.foregroundMuted };
  const content = <View {...keyboard} testID="answer-queue" style={{ flex: 1, minHeight: 0, alignItems: "center", backgroundColor: tokens.surface0 }}>
    <View style={{ flex: 1, minHeight: 0, width: "100%", flexDirection: wideConversation && conversationOpen ? "row" : "column",
      alignItems: wideConversation && conversationOpen ? "stretch" : "center",
      justifyContent: "center", gap: wideConversation && conversationOpen ? 12 : 0, padding: wideConversation && conversationOpen ? 12 : 0 }}>
    <View testID="answer-queue-column" style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: 680, padding: layout.compact ? 8 : 20, gap: 8 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: 4 }}>
        <Pressable testID="answer-queue-list-toggle" accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)} style={touch}>
          <Text style={body}>{t(expanded ? "answerQueue.hideList" : "answerQueue.showList", { count: rows.length })}</Text>
        </Pressable>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          {wideConversation ? <Pressable testID="answer-queue-conversation-toggle" accessibilityRole="button"
            accessibilityState={{ expanded: conversationOpen }} onPress={() => setConversationOpen(value => !value)} style={touch}>
            <Text style={muted}>{t(conversationOpen ? "answerQueue.hideConversation" : "answerQueue.conversation")}</Text>
          </Pressable> : null}
          <Pressable testID="answer-queue-refresh" accessibilityRole="button" disabled={refreshing} onPress={() => { void refresh(); }} style={touch}>
            <Text style={muted}>{t("myMessages.screenRefresh")}</Text>
          </Pressable>
        </View>
      </View>
      {showWorkspaceChips ? <WorkspaceChips groups={chipGroups} total={rowsAll.length} selected={workspaceFilter}
        hostId={host.id} t={t} tokens={tokens} onSelect={chooseWorkspace} /> : null}
      {answeringNotification || staleNotification ? <Text testID="answer-queue-target" accessibilityLiveRegion="polite" style={muted}>
        {answeringNotification ? t("answerQueue.notification", { title: titleFor(active) }) : t("answerQueue.notificationAnswered")}
      </Text> : null}
      {newRows.length > 0 ? <Text testID="answer-queue-new-since" accessibilityLiveRegion="polite" style={muted}>
        {newRows.length === 1 ? t("answerQueue.newSinceOne") : t("answerQueue.newSince", { count: newRows.length })}
      </Text> : null}
      {expanded && rows.length > 0 ? <QueueRows rows={rows} activeKey={activeKey} disabled={locked || landing} fresh={freshness.fresh}
        draftCounts={draftCounts} hostId={host.id} t={t} tokens={tokens} titleFor={titleFor} pick={pick} /> : null}
      {Platform.OS === "web" && active && verifiedRow === active && !locked ? <Text testID="answer-queue-keyboard-hint" style={muted}>
        {t("answerQueue.keyboardHint")}
      </Text> : null}
      {list.status === "error" || list.status === "partial" ? <Text accessibilityRole="alert" style={muted}>
        {t(list.status === "error" ? "answerQueue.listError" : "answerQueue.listPartial")}
      </Text> : null}
      {changedTitle !== null ? <Text testID="answer-queue-changed" accessibilityLiveRegion="polite" style={muted}>
        {t("answerQueue.changed", { title: changedTitle })}
      </Text> : null}
      {active ? <>
        {chatAvailable && !wideConversation ? <Pressable ref={attachOpenButton} testID="answer-queue-conversation-open" accessibilityRole="button"
          onPress={() => { sheetFocusPending.current = true; setConversationSheet(true); }} style={{ ...touch, alignSelf: "flex-start", flexShrink: 0 }}>
          <Text style={{ ...body, color: tokens.accent }}>{t("answerQueue.conversation")}</Text>
        </Pressable> : null}
        <QueueCard key={activeKey} row={active} title={titleFor(active)} tokens={tokens} compact={layout.compact}
        openAgent={navigation?.openAgent ? () => navigation.openAgent({ agentId: active.agentId, serverId: host.id }) : undefined}
        hostId={host.id} agents={agents} advance={advance} onReady={reportReady} onStatus={reportStatus} skip={skip} skipDisabled={locked || landing}
        focusOptionsOnOpen={!selection?.keepListFocus}
        missingFromScan={activeMissingFromScan} />
      </>
        : list.status === "loading" || refreshing ? <Text accessibilityLiveRegion="polite" style={muted}>{t("answerQueue.loading")}</Text>
        : !next && skipped.length ? <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
          <Text testID="answer-queue-skipped" accessibilityLiveRegion="polite" style={body}>
            {skipped.length === 1 ? t("answerQueue.oneSkipped") : t("answerQueue.allSkipped", { count: skipped.length })}
          </Text>
          <Pressable testID="answer-queue-restart" accessibilityRole="button" onPress={restart} style={touch}>
            <Text style={{ ...body, color: tokens.accent }}>{`· ${t("answerQueue.restart")}`}</Text>
          </Pressable>
        </View>
        : list.status === "ready" && !next ? workspaceFilter !== null
          ? <WorkspaceEmpty hostId={host.id} workspaceId={workspaceFilter} t={t} tokens={tokens}
            onSeeAll={() => chooseWorkspace(null)} />
          : <Text testID="answer-queue-empty" accessibilityLiveRegion="polite" style={body}>
            {t("answerQueue.empty")}
          </Text> : null}
    </View>
    {wideConversation && conversationOpen && active && activeKey !== null ? <QueueConversation hostId={host.id} agentId={active.agentId}
      conversationKey={activeKey} tokens={tokens} onHide={() => setConversationOpen(false)} /> : null}
    </View>
    {chatAvailable && conversationSheet && !wideConversation && active && activeKey !== null ? <View ref={attachSheet} tabIndex={-1}
      accessibilityViewIsModal testID="answer-queue-conversation-sheet" style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
      backgroundColor: tokens.surface0, padding: layout.compact ? 8 : 20, zIndex: 20 }}>
      <QueueConversation testID="answer-queue-conversation-pane" hostId={host.id} agentId={active.agentId}
        conversationKey={activeKey} tokens={tokens} onHide={() => setConversationSheet(false)} />
    </View> : null}
  </View>;
  return <ConversationProviderCatalog hostId={host.id}>{content}</ConversationProviderCatalog>;
}

function WorkspaceChips({ groups, total, selected, hostId, t, tokens, onSelect }: {
  groups: WorkspaceGroup[];
  total: number;
  selected: WorkspaceFilter;
  hostId: string;
  t: Translate;
  tokens: ExtendedThemeTokens;
  onSelect(filter: WorkspaceFilter): void;
}) {
  const [names, setNames] = React.useState<Record<string, string>>({});
  const reportName = React.useCallback((id: string, name: string) => {
    setNames(previous => previous[id] === name ? previous : { ...previous, [id]: name });
  }, []);
  const seen = new Map<string, number>();
  for (const name of Object.values(names)) seen.set(name, (seen.get(name) ?? 0) + 1);
  const chip = (key: string, testID: string, label: string, value: WorkspaceFilter, isSelected: boolean) =>
    <Pressable key={key} testID={testID} accessibilityRole="button" accessibilityState={{ selected: isSelected }}
      onPress={() => onSelect(value)} style={{
        minHeight: 44, paddingHorizontal: 12, justifyContent: "center", borderRadius: 22, flexShrink: 0,
        backgroundColor: isSelected ? tokens.accentBg : tokens.surface1,
      }}>
      <Text numberOfLines={1} style={{ color: isSelected ? tokens.accent : tokens.foreground,
        fontSize: tokens.fs(13), fontFamily: tokens.fontUi }}>{label}</Text>
    </Pressable>;
  return <ScrollView horizontal testID="answer-queue-workspace-chips" accessibilityLabel={t("answerQueue.filterWorkspaces")}
    showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }}
    contentContainerStyle={{ flexDirection: "row", gap: 6 }}>
    {chip("all", "answer-queue-filter-all", t("answerQueue.filterAll", { count: total }), null, selected === null)}
    {groups.map(group => <WorkspaceChip key={group.id ? `workspace:${group.id}` : "other"} group={group} selected={selected === group.id}
      duplicate={(seen.get(names[group.id] ?? "") ?? 0) > 1} onName={reportName}
      hostId={hostId} t={t} tokens={tokens} chip={chip} />)}
  </ScrollView>;
}

function WorkspaceChip({ group, selected, duplicate, onName, hostId, t, tokens, chip }: {
  group: WorkspaceGroup;
  selected: boolean;
  duplicate: boolean;
  onName(id: string, name: string): void;
  hostId: string;
  t: Translate;
  tokens: ExtendedThemeTokens;
  chip(key: string, testID: string, label: string, value: WorkspaceFilter, isSelected: boolean): React.ReactElement;
}) {
  const identity = useWorkspaceIdentity(hostId, group.id);
  const base = group.id ? identity.title?.trim() || t("answerQueue.untitledWorkspace") : t("answerQueue.filterOther");
  // Report the base name, not the suffixed label: a suffix must not change what counts as a duplicate.
  React.useEffect(() => { onName(group.id, base); }, [group.id, base, onName]);
  const suffix = duplicate ? directoryTail(identity.directory) || (group.id ? group.id.slice(-6) : "") : "";
  const name = suffix ? t("answerQueue.filterSameName", { name: base, suffix }) : base;
  const testID = group.id ? `answer-queue-filter-workspace-${group.id}` : "answer-queue-filter-other";
  return chip(group.id ? `workspace:${group.id}` : "other", testID,
    t("answerQueue.filterChip", { name, count: group.rows.length }), group.id, selected);
}

function WorkspaceEmpty({ hostId, workspaceId, t, tokens, onSeeAll }: {
  hostId: string;
  workspaceId: string;
  t: Translate;
  tokens: ExtendedThemeTokens;
  onSeeAll(): void;
}) {
  const title = useWorkspaceTitle(hostId, workspaceId);
  const name = workspaceId ? title?.trim() || t("answerQueue.untitledWorkspace") : t("answerQueue.filterOther");
  const body = { color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi };
  return <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
    <Text testID="answer-queue-workspace-empty" accessibilityLiveRegion="polite" style={body}>
      {t("answerQueue.workspaceEmpty", { name })}
    </Text>
    <Pressable testID="answer-queue-see-all" accessibilityRole="button" onPress={onSeeAll} style={touch}>
      <Text style={{ ...body, color: tokens.accent }}>{`· ${t("answerQueue.seeAll")}`}</Text>
    </Pressable>
  </View>;
}

function QueueRows({ rows, activeKey, disabled, fresh, draftCounts, hostId, t, tokens, titleFor, pick }: {
  rows: UnansweredQuestionRow[];
  activeKey: string | null;
  disabled: boolean;
  fresh: ReadonlySet<string>;
  draftCounts: Record<string, number>;
  hostId: string;
  t: Translate;
  tokens: ExtendedThemeTokens;
  titleFor(row: UnansweredQuestionRow): string;
  pick(row: UnansweredQuestionRow): void;
}) {
  const { height } = useWindowDimensions();
  const [now, setNow] = React.useState(Date.now);
  const listRef = React.useRef<ScrollView | null>(null);
  const viewport = React.useRef({ height: 0, offset: 0 });
  const positions = React.useRef(new Map<string, { y: number; height: number }>());
  // Parse each reply once per row key and keep the result; the draw below only reads this
  // map. A list refresh keeps the rows still present and drops the keys that left.
  const optionPreviews = React.useMemo(() => {
    const found = new Map<string, string | null>();
    const keys: string[] = [];
    for (const row of rows) {
      const key = rowKey(row);
      keys.push(key);
      found.set(key, cachedOptionPreviewText(key, row.replyText));
    }
    retainOptionPreviewKeys(keys);
    return found;
  }, [rows]);
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const revealActive = React.useCallback(() => {
    const row = activeKey === null ? undefined : positions.current.get(activeKey);
    const { offset, height } = viewport.current;
    if (!row || !listRef.current || height === 0) return;
    const y = row.y < offset || row.height > height ? row.y
      : row.y + row.height > offset + height ? row.y + row.height - height : offset;
    if (y !== offset) listRef.current.scrollTo({ y, animated: false });
  }, [activeKey]);
  React.useEffect(revealActive, [revealActive]);

  return <ScrollView ref={listRef} testID="answer-queue-list" style={{ flexGrow: 0, flexShrink: 0, maxHeight: Math.floor(height * 0.4) }}
    keyboardShouldPersistTaps="handled" scrollEventThrottle={16}
    onScroll={event => { viewport.current.offset = event.nativeEvent.contentOffset.y; }}
    onLayout={event => {
      viewport.current.height = event.nativeEvent.layout.height;
      revealActive();
    }}>
    {rows.map(row => {
      const key = rowKey(row);
      return <QueueRow key={key} row={row} title={titleFor(row)} hostId={hostId} selected={key === activeKey} fresh={fresh.has(key)}
        optionPreview={optionPreviews.get(key) ?? null} draftCount={draftCounts[key]}
        disabled={disabled} now={now} tokens={tokens} t={t} onPress={() => pick(row)}
        onLayout={event => {
          positions.current.set(key, event.nativeEvent.layout);
          if (key === activeKey) revealActive();
        }} />;
    })}
  </ScrollView>;
}

function QueueRow({ row, title, hostId, selected, fresh, optionPreview, disabled, draftCount, now, t, tokens, onPress, onLayout }: {
  row: UnansweredQuestionRow;
  title: string;
  hostId: string;
  selected: boolean;
  fresh: boolean;
  optionPreview: string | null;
  disabled: boolean;
  draftCount: number | undefined;
  now: number;
  t: Translate;
  tokens: ExtendedThemeTokens;
  onPress(): void;
  onLayout(event: LayoutChangeEvent): void;
}) {
  const id = row.workspaceId ?? "";
  const workspaceTitle = useWorkspaceTitle(hostId, id);
  const [hovered, setHovered] = React.useState(false);
  // A child names its lead first; a root row keeps the workspace line it always had.
  const parent = parentTitleOf(row, t);
  const detail = [
    parent ? t("answerQueue.subAgentOf", { title: leadPreview(parent) })
      : id && workspaceTitle?.trim(),
    plainCardText(row.firstQuestionTitle).trim(),
  ].filter(Boolean).join(" · ");
  // The preview rides at the end of the same line, so a narrow window cuts it first and
  // keeps the title and the wait time above.
  const detailLine = [detail, optionPreview].filter(Boolean).join(" · ");
  const count = row.questionCount === 1 ? t("myMessages.unanswered.questionsOne")
    : t("myMessages.unanswered.questions", { count: row.questionCount });
  // A stopped agent still waits here; the row says so instead of looking like an ordinary
  // wait. The scan's status is used because the list has no live subscription of its own.
  const stop = unansweredAgentStop(row.status);
  const stopWord = stop === "stopped" ? t("answerQueue.agentStopped")
    : stop === "closed" ? t("answerQueue.agentClosed") : null;
  // A stored draft marks its row with how many questions already hold an answer; the
  // sentence carries no letter, so the list never spells out what was chosen.
  const draftMark = draftCount === undefined ? null : t("answerQueue.draftCount", { done: draftCount, total: row.questionCount });
  const wait = formatWaitText(t, row.askedAt, now, true);
  const summary = [count, draftMark, wait, stopWord].filter(Boolean).join(" · ");
  const muted = { color: tokens.foregroundMuted, fontSize: tokens.fs(13), fontFamily: tokens.fontUi };
  return <Pressable testID="answer-queue-row" accessibilityRole="button" accessibilityState={{ selected, disabled }}
    accessibilityLabel={[title, summary, detailLine].filter(Boolean).join(", ")}
    disabled={disabled} onPress={onPress} onLayout={onLayout}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({ ...touch, paddingVertical: 4, borderRadius: 8,
      backgroundColor: pressed ? tokens.surface2 : selected ? tokens.accentBg : hovered ? tokens.surface1 : undefined })}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
      {fresh ? <View testID="answer-queue-new-dot" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ width: 6, height: 6, borderRadius: 3, flexShrink: 0, backgroundColor: tokens.accent }} /> : null}
      <AgentConversationIcon agentId={row.agentId} />
      <Text style={{ color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi, flex: 1, minWidth: 0,
        fontWeight: selected ? "700" : "400" }} numberOfLines={1}>{title}</Text>
      {draftMark === null
        // Without a mark the row keeps its one summary; with one, only the mark may shrink,
        // so a narrow row truncates "Draft · 2/3" before it can drop the count or the wait.
        ? <Text style={{ ...muted, flexShrink: 0 }} numberOfLines={1}>{summary}</Text>
        : <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 1, minWidth: 0 }}>
          <Text style={{ ...muted, flexShrink: 0 }} numberOfLines={1}>{`${count} · `}</Text>
          <Text style={{ ...muted, flexShrink: 1, minWidth: 0 }} numberOfLines={1}>{`${draftMark} · `}</Text>
          <Text style={{ ...muted, flexShrink: 0 }} numberOfLines={1}>{[wait, stopWord].filter(Boolean).join(" · ")}</Text>
        </View>}
    </View>
    {detailLine ? <Text testID="answer-queue-row-detail" style={muted} numberOfLines={1}>{detailLine}</Text> : null}
  </Pressable>;
}

type CardLoad =
  | { status: "loading" | "error" }
  | { status: "ready"; row: UnansweredQuestionRow; reply: QueueReply; handle: PaseoAgentHandle };

type AgentBlock = "archived" | "running" | null;

function QueueCard({ row, title, tokens, compact, hostId, openAgent, agents, advance, onReady, onStatus, skip, skipDisabled, focusOptionsOnOpen, missingFromScan }: {
  row: UnansweredQuestionRow;
  title: string;
  tokens: ExtendedThemeTokens;
  compact: boolean;
  hostId: string;
  openAgent?(): void;
  agents: ReturnType<typeof usePaseo>["agents"];
  advance(row: UnansweredQuestionRow, reason: AdvanceReason, title: string): void;
  onReady(row: UnansweredQuestionRow): void;
  onStatus(row: UnansweredQuestionRow, status: string | null): void;
  skip(): void;
  skipDisabled: boolean;
  focusOptionsOnOpen: boolean;
  missingFromScan: boolean;
}) {
  const { t } = useTranslation(messages);
  const { agentId, askedAt } = row;
  const [load, setLoad] = React.useState<CardLoad>({ status: "loading" });
  const [attempt, setAttempt] = React.useState(0);
  const [checkAttempt, setCheckAttempt] = React.useState(0);
  const [checkFailed, setCheckFailed] = React.useState(false);
  const lifecycle = React.useMemo(() => ({
    mounted: false, retired: false, dispatching: false, blocked: null as AgentBlock, running: false, missingFromScan: false, revision: 0,
  }), [row]);
  const [agentUpdate, setAgentUpdate] = React.useState<{ row: UnansweredQuestionRow; block: AgentBlock; status: string | null; pendingPermission: PendingCardPermission | null } | null>(null);
  const [restoredPermission, setRestoredPermission] = React.useState<{ row: UnansweredQuestionRow; kind: PendingCardPermission } | null>(null);
  const running = useAgent(agentId, agent => agent.status === "running");
  // The live status decides the stopped warning; the scan's status is the fallback until a
  // snapshot arrives, and a host without a status keeps today's card.
  const agentStatus = useAgent(agentId, agent => agent.status ?? null);
  const ready = load.status === "ready" && load.row === row;
  const rawBlock = agentUpdate?.row === row ? agentUpdate.block
    : (running ?? (ready && load.reply.running)) ? "running" : null;
  const liveStatus = agentUpdate?.row === row ? agentUpdate.status : agentStatus;
  // Archive is the stronger state and keeps its own label; a stopped warning would only
  // repeat it.
  const stop = rawBlock === "archived" ? null : unansweredAgentStop(liveStatus ?? row.status ?? null);
  React.useEffect(() => {
    if (liveStatus === null || liveStatus === undefined || rawBlock === "archived") return;
    onStatus(row, liveStatus);
  }, [liveStatus, onStatus, row, rawBlock]);
  const pendingPermission = agentUpdate?.row === row ? agentUpdate.pendingPermission
    : ready ? pendingCardPermission(agentId, load.handle.current?.()) ?? (restoredPermission?.row === row ? restoredPermission.kind : null) : null;
  const previousBlock = React.useRef<AgentBlock>(null);
  React.useEffect(() => {
    // Share the turn-end transition with the composer and the agent stream.
    if (rawBlock === "running") noteComposerAnswerStatus(agentId, "running");
    if (previousBlock.current === "running" && rawBlock === null) noteComposerAnswerStatus(agentId, "idle");
    previousBlock.current = rawBlock;
  }, [agentId, rawBlock]);
  const queueSupported = useAnswerQueueSupport(ready ? load.handle : null, rawBlock === "running");
  const queueing = rawBlock === "running" && queueSupported;
  const blocked = queueing ? null : rawBlock;
  lifecycle.blocked = blocked;
  if (lifecycle.running !== (rawBlock === "running")) {
    lifecycle.running = rawBlock === "running";
    lifecycle.revision++;
  }
  lifecycle.missingFromScan = missingFromScan && !queueing;
  const session = useOptionSession(agentId, askedAt);
  const sent = ready && session?.replyText === load.reply.text && session.sendState === "sent";
  const queued = session?.sendState === "queued" && (row.replyText === undefined || session.replyText === row.replyText);
  const body = { color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi };
  const muted = { ...body, fontSize: tokens.fs(13), color: tokens.foregroundMuted };
  const parentTitle = parentTitleOf(row, t);
  const retire = React.useCallback((reason: AdvanceReason) => {
    if (lifecycle.retired) return;
    lifecycle.retired = true;
    cancelQueueSendHold(agentId, askedAt);
    advance(row, reason, title);
  }, [agentId, askedAt, advance, row, title, lifecycle]);
  React.useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    lifecycle.mounted = true;
    setLoad({ status: "loading" });
    setRestoredPermission(null);
    void (async () => {
      try {
        const handle = agents.ref({ kind: "agent", key: agentId, hostId, id: agentId });
        if (handle.id !== agentId) throw new Error("Conversation identity changed");
        // The plugin snapshot exposes running but not archive state. The bound handle
        // also sees archive and removal events when the host publishes them.
        unsubscribe = handle.subscribe?.(update => {
          if (cancelled || lifecycle.retired) return;
          const block = update.kind === "remove" || update.agent.archivedAt ? "archived"
            : update.agent.status === "running" ? "running" : null;
          lifecycle.running = block === "running";
          lifecycle.revision++;
          lifecycle.blocked = lifecycle.running && canQueueAnswer(handle) ? null : block;
          setAgentUpdate({ row, block, status: update.kind === "upsert" ? update.agent.status ?? null : null, pendingPermission: pendingCardPermission(agentId, update.kind === "upsert" ? update.agent : null) });
        });
        const pending = getOptionSessionAt(agentId, askedAt);
        const restoring = pending?.sendState === "queued" && (row.replyText === undefined || pending.replyText === row.replyText);
        let reply = restoring
          ? { at: askedAt, text: pending.replyText, running: false }
          : await readQueueReply(handle, true);
        if (restoring) {
          // This path has no verification page to seed the handle's permission snapshot.
          void handle.refresh?.().then(result => {
            const kind = pendingCardPermission(agentId, result?.agent);
            if (!cancelled && !lifecycle.retired && kind) setRestoredPermission({ row, kind });
          }).catch(() => {});
        }
        if (reply?.running && !await checkAnswerQueueSupport(handle)) reply = null;
        if (cancelled || lifecycle.retired) return;
        if (!reply || reply.at !== askedAt || (row.replyText !== undefined && row.replyText !== reply.text)) {
          retire("changed");
          return;
        }
        publishAssistantReply(agentId, reply, true);
        // The queue read proves the same turn as the feed; publish its context before the
        // card is shown. A context failure must not turn a readable card into an error.
        try {
          if (reply.context) publishCardContexts(agentId, new Map([[reply.at, reply.context]]));
        } catch { /* The card still shows without the context line. */ }
        const card = getOptionSession(agentId, askedAt);
        if (!card) { retire("changed"); return; }
        if (!card.queueReply || card.replyText !== reply.text) throw new Error("Could not bind the question");
        setLoad({ status: "ready", row, handle, reply });
        onReady(row);
        resumeQueuedAnswer(agentId, askedAt, handle);
      } catch {
        if (!cancelled && !lifecycle.retired) setLoad({ status: "error" });
      }
    })();
    return () => { lifecycle.mounted = false; cancelled = true; unsubscribe?.(); };
  }, [agents, hostId, row, agentId, askedAt, attempt, retire, lifecycle, onReady]);

  // A complete scan is authoritative about absent rows. Do not interrupt a dispatch
  // already handed to the host or hide the resulting receipt.
  React.useEffect(() => {
    if (sent || queued || lifecycle.dispatching) return;
    if (lifecycle.missingFromScan) { retire("changed"); return; }
    if (!ready) return;
    if (!session || session.dismissed) retire("dismissed");
    else if (session.replyText !== load.reply.text || session.readOnly || session.superseded || !getOptionSession(agentId, askedAt)) retire("changed");
  }, [ready, sent, queued, session, missingFromScan, queueing, load, agentId, askedAt, retire, lifecycle]);

  React.useEffect(() => {
    setCheckFailed(false);
    if (!ready || !rawBlock || sent || queued || lifecycle.retired || lifecycle.dispatching) return;
    let cancelled = false;
    void (async () => {
      try {
        const supported = rawBlock === "running" && await checkAnswerQueueSupport(load.handle);
        const fresh = await readQueueReply(load.handle, supported);
        if (cancelled || lifecycle.retired || lifecycle.dispatching || getOptionSessionAt(agentId, askedAt)?.sendState === "queued") return;
        if (!fresh || fresh.at !== load.reply.at || fresh.text !== load.reply.text) { retire("changed"); return; }
        if (supported) return;
      } catch {
        // A failed read cannot tell us the question is gone. Keep the answers for retry.
      }
      if (!cancelled && !lifecycle.retired && !lifecycle.dispatching) setCheckFailed(true);
    })();
    return () => { cancelled = true; };
  }, [ready, rawBlock, sent, queued, load, checkAttempt, retire, lifecycle, agentId, askedAt]);

  React.useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => retire("sent"), QUEUE_RECEIPT_MS);
    return () => clearTimeout(timer);
  }, [sent, retire]);

  const isCurrent = () => ready && lifecycle.mounted && !lifecycle.retired && !lifecycle.missingFromScan
    && getOptionSessionAt(agentId, askedAt)?.replyText === load.reply.text;

  const send: GuardedOptionSender = async (text, queueAnswer, retryMessageId) => {
    const checkFailure = () => new AnswerNotDispatchedError(t("answerQueue.checkFailed"));
    if (!ready || lifecycle.retired || lifecycle.missingFromScan) throw checkFailure();
    const { handle, reply } = load;
    const revision = lifecycle.revision;
    let fresh: QueueReply | null;
    try {
      fresh = await readQueueReply(handle, true);
      if (fresh?.running && !canQueueAnswer(handle) && !await checkAnswerQueueSupport(handle)) fresh = null;
    }
    catch { throw checkFailure(); }
    const card = getOptionSessionAt(agentId, askedAt);
    if (!fresh || fresh.at !== reply.at || fresh.text !== reply.text
      || !card?.sending || card.replyText !== reply.text || !getOptionSession(agentId, askedAt)
      || hasObservedHumanResponse(agentId, askedAt)) {
      if (lifecycle.mounted) retire("changed");
      throw new AnswerNotDispatchedError(t("answerQueue.changed", { title }));
    }
    if (lifecycle.retired || lifecycle.missingFromScan || lifecycle.blocked === "archived"
      || (lifecycle.blocked === "running" && !canQueueAnswer(handle))) throw checkFailure();
    lifecycle.dispatching = true;
    try {
      if (fresh.running || (lifecycle.running && lifecycle.revision !== revision)) {
        if (!canQueueAnswer(handle)) throw checkFailure();
        await queueAnswer(handle);
      } else {
        // Keep the card's provenance without registering this screen's send for a turn receipt.
        const messageId = retryMessageId ?? answerMessageId(askedAt);
        await (messageId ? handle.send(text, { messageId, activeTurnBehavior: "interrupt" }) : handle.send(text));
      }
    } finally {
      lifecycle.dispatching = false;
    }
  };

  return <View testID="answer-queue-active" style={{ flex: 1, minHeight: 0, gap: 8 }}>
    {parentTitle ? <Text testID="answer-queue-parent" style={muted} numberOfLines={1}>
      {t("answerQueue.subAgentOf", { title: parentTitle })}
    </Text> : null}
    <Text accessibilityRole="header" style={{ ...body, fontWeight: "700" }} numberOfLines={2}>{title}</Text>
    {stop !== null ? <View testID="answer-queue-agent-stopped" style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
      <Text accessibilityRole="alert" style={{ ...body, fontSize: tokens.fs(13), color: tokens.foregroundMuted, flexShrink: 1 }}>
        {t("answerQueue.stoppedBeforeAnswer")}
      </Text>
      {openAgent ? <Pressable testID="answer-queue-open-agent" accessibilityRole="button" onPress={openAgent} style={touch}>
        <Text style={{ ...body, fontSize: tokens.fs(13), color: tokens.accent }}>{t("answerQueue.openConversation")}</Text>
      </Pressable> : null}
    </View> : null}
    {sent ? <Text testID="answer-queue-receipt" accessibilityLiveRegion="polite" style={body}>{t("answerQueue.sent", { title })}</Text>
      : ready ? <>
        <OptionCard agentId={agentId} openAgent={openAgent} at={askedAt} compact={compact} tokens={tokens} surface="queue"
          queue={{ title, send, blocked, queueing, pendingPermission, isCurrent, focusOptionsOnOpen, stopped: stop !== null }} />
        {!queued && checkFailed ? <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
          <Text accessibilityRole="alert" style={body}>{t("answerQueue.checkFailed")}</Text>
          <Pressable testID="answer-queue-retry" accessibilityRole="button" onPress={() => setCheckAttempt(value => value + 1)} style={touch}><Text style={body}>{t("myMessages.retry")}</Text></Pressable>
        </View> : null}
      </>
      : load.status !== "error" ? <Text style={body}>{t("answerQueue.loadingCard")}</Text>
      : <>
        <Text accessibilityRole="alert" style={body}>{t("answerQueue.checkFailed")}</Text>
        <Pressable testID="answer-queue-retry" accessibilityRole="button" onPress={() => setAttempt(value => value + 1)} style={touch}><Text style={body}>{t("myMessages.retry")}</Text></Pressable>
      </>}
    {!sent ? <Pressable testID="answer-queue-skip" accessibilityRole="button" disabled={skipDisabled}
      accessibilityState={{ disabled: skipDisabled }} onPress={skip} style={{ ...touch, alignSelf: "flex-start", flexShrink: 0 }}>
      <Text style={{ ...body, color: tokens.foregroundMuted }}>{t("answerQueue.skip")}</Text>
    </Pressable> : null}
  </View>;
}
