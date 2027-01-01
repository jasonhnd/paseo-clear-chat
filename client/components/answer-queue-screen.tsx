import React from "react";
import { Platform, Pressable, ScrollView, Text, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { useAgent, usePaseo, useRpc, useTranslation, useWorkspace, type PluginScreenProps } from "@getpaseo/plugin/client";
import * as PluginClient from "@getpaseo/plugin/client";
import type { PaseoAgentHandle } from "@getpaseo/client";
import { answerMessageId } from "../../shared/answer-outcome";
import { emptyQueueFreshness, markQueueRowOpened, observeQueueScan, type QueueFreshness } from "../../shared/answer-queue-freshness";
import {
  addQueueTriageHash, answerQueueTriageHash, emptyQueueTriageRecord, removeQueueTriageHashes,
  type QueueTriageKind, type QueueTriageRecord,
} from "../../shared/answer-queue-triage";
import { localDateKey } from "../../shared/local-day";
import { historyUnansweredRpc, unansweredAgentStop, type UnansweredConversation, type UnansweredQuestionRow } from "../../shared/unanswered-questions";
import { createProjectlessReporter, type ProjectlessAgentDirectory } from "../projectless-report";
import { ANSWER_QUEUE_SCOPE, NEXT_CARD_ACTION, PREVIOUS_CARD_ACTION } from "../../shared/answer-queue";
import { coverageForFilter, coverageRecheckIds, mergeQueueRecheck, queueCoverage } from "../answer-queue-coverage";
import { markPrerequisite, prerequisiteCandidates, prerequisiteView, queueRowKey, type PrerequisiteMark } from "../answer-queue-prerequisite";
import { QUEUE_RECEIPT_MS, queueRowsWithVerifiedReplyText, readQueueReply, type QueueReply } from "../answer-queue";
import { markAnswerQueueScreenMounted, markAnswerQueueScreenUnmounted } from "../answer-queue-presence";
import { publishCardContexts } from "../answer-context";
import { AnswerNotDispatchedError } from "../answer-send-error";
import { isAccessDeniedError } from "../../shared/access-denied";
import { subscribeAccessDeniedRetry, useAccessDeniedReconnect } from "../access-denied-state";
import { formatWaitText } from "../answer-wait";
import { canQueueAnswer, checkAnswerQueueSupport, useAnswerQueueSupport } from "../host-answer-queue";
import { messages } from "../messages";
import {
  cancelQueueSendHold, getOptionSession, getOptionSessionAt, hasObservedHumanResponse, noteComposerAnswerStatus,
  optionSessionVersion, publishAssistantReply, resumeQueuedAnswer, subscribeOptionSession, useOptionSession, type GuardedOptionSender,
  answerDraftKey,
} from "../option-session";
import {
  answerDraftQuestionCount, areEnhancerPreferencesReady, clearQueueTriage, forgetQueueTriage,
  getStoredQueueTriage, rememberQueueTriage, subscribeEnhancerPreferences, useEnhancerPreferences,
} from "../preferences";
import type { Translate } from "../translation";
import {
  activeUnansweredBadgeStore, mergeUnansweredAnswer, documentIsVisible, subscribeDocumentVisibility,
  subscribeUnansweredBadgeStore, type UnansweredBadgeSnapshot, type UnansweredBadgeStore,
} from "../unanswered-badges";
import { cachedOptionPreviewText, retainOptionPreviewKeys } from "../../shared/option-preview";
import {
  cachedQuestionSignature, retainQuestionIdentityKeys, sameQuestionSignature, type QuestionSignature,
} from "../../shared/question-identity";
import { questionNotificationKey } from "../../shared/question-notifications";
import { plainCardText } from "./inline-card-markdown";
import { pendingCardPermission, type PendingCardPermission } from "./answer-card-pending-permission";
import { OptionCard, cardOverlayIsOpen } from "./option-card";
import { SameQuestionHint } from "./answer-queue-same-question";
import { PrerequisiteBar, PrerequisitePicker } from "./answer-queue-prerequisite";
import { QueueConversation, QUEUE_CONVERSATION_MIN_WIDTH, queueConversationAvailable } from "./queue-conversation";
import { RecentAnswers, type RecentAnswer } from "./answer-queue-recent-answers";
import { AgentConversationIcon, ConversationProviderCatalog } from "./conversation-provider-icon";
import { buildThemeTokens, type ExtendedThemeTokens } from "./theme-tokens";
import { isTextEditor, isVisibleFocusSurface } from "./web-focus";

const rowKey = queueRowKey;
/**
 * How often an open, visible queue falls back to asking the host again. The row timer
 * inside `QueueRows` only redraws wait ages; this clock spends a scan. The service keeps
 * its own budget, so this number is a user-visible fallback, not a read budget: a change
 * in the shared unanswered store (a restored conversation, a new question, one answered
 * elsewhere, an approval) already asks again within about a second, and this is not a
 * notification path.
 */
const QUEUE_SCAN_INTERVAL_MS = 60_000;
/** The shared store coalesces its own scans for 400 ms; the queue waits the same to follow a change. */
const QUEUE_STORE_CHANGE_DELAY_MS = 400;
/** Two scans caused by shared-store changes stay about a second apart. */
const QUEUE_STORE_SCAN_GAP_MS = 1_000;
/** The store's own scan on a page return repeats what the return scan reads; absorb such an answer this long. */
const QUEUE_STORE_RETURN_WINDOW_MS = 1_500;
/** The questions and unchecked conversations of one scan, as the store content key spells them. */
function unansweredQuestionKey(
  rows: readonly { agentId: string; askedAt: number; replyText?: string }[],
  unchecked: readonly { agentId: string }[],
): string {
  const rowKeys = rows.map(row => JSON.stringify([row.agentId, row.askedAt, row.replyText ?? null])).sort().join("\n");
  const uncheckedKeys = unchecked.map(row => row.agentId).sort().join("\n");
  return `${rowKeys}\u0002${uncheckedKeys}`;
}
/**
 * The shared unanswered store's content the queue follows: the waiting questions (by
 * conversation, reply time and reply text), the conversations a scan could not check and
 * the pending approvals. A new snapshot object holding the same content is not a change.
 */
export function unansweredBadgeContentKey(
  snapshot: Pick<UnansweredBadgeSnapshot, "rows" | "unchecked" | "permissions">,
): string {
  const permissions = snapshot.permissions
    .map(row => JSON.stringify([row.agentId, row.toolName ?? null, row.since ?? null, row.parent?.agentId ?? null, row.request ?? null]))
    .sort().join("\n");
  return `${unansweredQuestionKey(snapshot.rows, snapshot.unchecked)}\u0002${permissions}`;
}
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
type QueueList = {
  rows: UnansweredQuestionRow[];
  status: "loading" | "ready" | "partial" | "error" | "denied";
  /** Conversations the last scan could not read, with the workspace the listing gave them. */
  unchecked: UnansweredConversation[];
  /** The directory listing itself was short; a scoped recheck cannot prove it complete. */
  directoryPartial: boolean;
};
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

/**
 * Height budget for the queue column, spent by priority instead of by a share of the
 * window. The column is a flex box, not a scroller, so anything the children ask for
 * beyond the window is simply cut off — that put the card's Send button below the window
 * at 1280x720 and left the question body at 0 px at 390x700. The window is spent in this
 * order, and each step that does not fit is skipped:
 *
 *   1. the card footer (progress row and Send) never shrinks, so the card keeps at least
 *      cardTop + footer;
 *   2. the question scroll keeps one stem line (44 px); it gets less only once step 3 has
 *      given everything, and never turns into a negative;
 *   3. the list shrinks and scrolls inside: about three rows when the window has room, one
 *      row when it is tight, and only its "Waiting (N)" toggle when even one row would
 *      push the footer out of the window;
 *   4. the "Just answered" block takes what is left, down to one of its rows, and folds
 *      only when even that row would push the footer out of the window.
 *
 * The fixed heights are measured on the page instead of assumed: the queue reports the
 * chrome above the list and the rows between the list and the card, the card reports its
 * footer and Skip, and the list reports one row. An extra hint line or a wrapped title
 * changes the budget instead of sliding the footer out of the window.
 */
export const QUEUE_LAYOUT = {
  /** One list row and the one question line the card keeps, until a row is measured. */
  rowPx: 44,
  /** The reveal keeps this much above a stem that fits, so a stem line needs row plus margin. */
  stemMarginPx: 8,
  /** The column gap between two blocks; the budget reserves the four gaps it can draw. */
  gapPx: 8,
  /** Rows the list may show when the window has room for them. */
  listRows: 3,
  /** The "Just answered" block never takes more than this. */
  recentMaxPx: 120,
};

/** Heights measured on the page; the budget spends these instead of guessing them. */
export type AnswerQueueMetrics = {
  /** Every fixed row above the list: header, workspace chips and notices. */
  chromePx: number;
  /** Every fixed row between the list and the card: hints, errors, the conversation link. */
  tailPx: number;
  /** The card footer (progress row and Send); it never shrinks. */
  footerPx: number;
  /** The Skip row below the card. */
  skipPx: number;
  /** One list row; 0 until the first row lays out. */
  rowPx: number;
  /** The column's own height, padding included; 0 until it lays out. */
  columnPx: number;
};

export const EMPTY_QUEUE_METRICS: AnswerQueueMetrics = { chromePx: 0, tailPx: 0, footerPx: 0, skipPx: 0, rowPx: 0, columnPx: 0 };

export type AnswerQueueBudget = {
  /** True when the footer and one stem line fit the window; false means it is too short. */
  fits: boolean;
  /** Height the list keeps; 0 folds it away, leaving its "Waiting (N)" toggle in the chrome. */
  listMin: number;
  /** Height the list may take at most; it scrolls inside that. */
  listMax: number;
  listFolded: boolean;
  /** Height the card area keeps; its scroll takes whatever the column has left. */
  cardMin: number;
  /** Height the card's question scroll keeps; 0 only when nothing else is left. */
  scrollMin: number;
  /** Height the "Just answered" block may take; 0 folds it away. */
  recentMax: number;
};

export function answerQueueBudget(windowHeight: number, compact: boolean, rowCount: number, recentCount: number,
  measured: AnswerQueueMetrics = EMPTY_QUEUE_METRICS): AnswerQueueBudget {
  const L = QUEUE_LAYOUT;
  const rowPx = measured.rowPx > 0 ? measured.rowPx : L.rowPx;
  // The card body and Skip are siblings inside the card, with the column gap between
  // them; the footer and Skip never leave the window, so that gap is spent with them.
  const cardGap = L.gapPx;
  const fixed = measured.chromePx + measured.tailPx + measured.footerPx + measured.skipPx + L.gapPx * 4 + cardGap;
  const wantedList = compact || rowCount >= L.listRows ? Math.min(rowPx * L.listRows, Math.round(windowHeight * 0.16)) : 0;
  const oneRow = Math.min(wantedList, rowPx);
  const recentFull = recentCount > 0 ? Math.min(L.recentMaxPx, Math.round(windowHeight * 0.13)) : 0;
  const need = (list: number, scroll: number, recent: number) => fixed + recent + list + scroll;
  let listMin = wantedList;
  let scrollMin = rowPx + L.stemMarginPx;
  // 4. the just-answered block takes what the column has left, down to one of its own rows;
  // it folds only once even that row no longer fits. Shrinking it first keeps the list and
  // the stem line at their priority while a window that has room for a strip still shows
  // the answers this visit sent.
  let recentMax = 0;
  if (recentFull > 0) {
    const spare = windowHeight - need(listMin, scrollMin, 0);
    recentMax = spare >= rowPx ? Math.min(recentFull, spare) : 0;
  }
  // 3. the list drops to one row, and folds before it takes the stem line away: a sliver
  // of question is worth less than nothing at all on a narrow window that starts with the
  // list collapsed anyway.
  if (need(listMin, scrollMin, recentMax) > windowHeight) listMin = oneRow;
  if (need(listMin, scrollMin, recentMax) > windowHeight) listMin = 0;
  // 2. the stem line goes last; the scroll may shrink but is never negative.
  if (need(listMin, scrollMin, recentMax) > windowHeight) scrollMin = 0;
  return {
    fits: need(listMin, scrollMin, recentMax) <= windowHeight,
    listMin,
    listMax: wantedList,
    listFolded: wantedList > 0 && listMin === 0,
    cardMin: measured.footerPx + measured.skipPx + cardGap + scrollMin,
    scrollMin,
    recentMax,
  };
}

export function AnswerQueueScreen({ theme, host, layout, params, navigation }: PluginScreenProps) {
  const { t } = useTranslation(messages);
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  useAccessDeniedReconnect(host.id);
  const { agents } = usePaseo();
  const requestRpc = useRpc(historyUnansweredRpc);
  // Project-less agents (Paseo 0.22) are only on the app connection; attach their report to
  // each queue call so the server scans them too.
  const projectless = React.useMemo(
    () => createProjectlessReporter(agents as unknown as ProjectlessAgentDirectory),
    [agents],
  );
  const request = React.useCallback(async (input: Parameters<typeof requestRpc>[0]) => {
    if (input.projectlessAgents !== undefined) return requestRpc(input);
    const report = await projectless();
    return requestRpc(report === undefined ? input : { ...input, projectlessAgents: report });
  }, [requestRpc, projectless]);
  const preferences = useEnhancerPreferences();
  const tokens = buildThemeTokens(theme.colors, preferences);
  const [list, setList] = React.useState<QueueList>({ rows: [], status: "loading", unchecked: [], directoryPartial: false });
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
  // The cards this visit sent, newest last. Memory only: leaving the screen drops them.
  const [recentAnswers, setRecentAnswers] = React.useState<RecentAnswer[]>([]);
  // A scoped recheck spends only its named conversations; the list stays on screen.
  const [recheckingCoverage, setRecheckingCoverage] = React.useState(false);
  const [coverageFailed, setCoverageFailed] = React.useState(false);
  const [coverageOpen, setCoverageOpen] = React.useState(false);
  // The newest scan this screen has merged, full or scoped, by the instant it started.
  // Both kinds of result read the queue, so both have to lose to a scan that started later.
  const lastScanAt = React.useRef<number | undefined>(undefined);
  // One "answer another question first" pair for this visit. Memory only: closing the
  // queue drops it, and a new pair replaces the old one.
  const [prerequisite, setPrerequisite] = React.useState<PrerequisiteMark | null>(null);
  const [prereqPicker, setPrereqPicker] = React.useState(false);
  // The cards this visit confirmed sent. A skip, a dismissal or a failed send never lands here.
  const [sentKeys, setSentKeys] = React.useState<ReadonlySet<string>>(() => new Set());
  // How many questions of each row already hold a stored draft. Counted when a scan
  // lands or the draft cache becomes readable, never while rendering: rendering only
  // reads this table.
  const [draftCounts, setDraftCounts] = React.useState<Record<string, number>>({});
  // What this visit knows of today's skip and seen marks. Only a short row-key hash is
  // stored. The settings are usually readable before the queue opens, so the first render
  // starts from today's stored record: the day's order and marks are on the first frame
  // instead of arriving after a merge. An unreadable document falls back to this visit's
  // own marks, and the effect below retries when the settings answer later.
  const triageLoaded = React.useRef(false);
  const [triage, setTriage] = React.useState<QueueTriageRecord>(() => {
    const day = localDateKey(Date.now());
    try {
      const stored = getStoredQueueTriage(day);
      triageLoaded.current = true;
      return stored;
    } catch {
      return emptyQueueTriageRecord(day);
    }
  });
  const triageDay = localDateKey(Date.now());
  const triageToday = triage.day === triageDay ? triage : emptyQueueTriageRecord(triageDay);
  // The handler reads the latest marks without being rebuilt on every render.
  const triageRef = React.useRef(triageToday);
  React.useEffect(() => { triageRef.current = triageToday; }, [triageToday]);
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
  // One follow-up scan is remembered while a scan runs; more requests in that time share it.
  const rescanQueued = React.useRef(false);
  // What the last successful scan read, to tell the store's return answer from a new change.
  const scannedQuestionKey = React.useRef<string | null>(null);
  // Set by the shared-store follower; called when a scan settles.
  const scanSettled = React.useRef<(() => void) | null>(null);
  // False once the screen unmounted; a scan or timer that settles later sends nothing.
  const mountedRef = React.useRef(true);
  // Written when a refusal is seen and cleared by a later success; the render below keeps it
  // in step with the list. Read by background scans before any render has run.
  const deniedRef = React.useRef(false);
  /** One guard for every background rescan: mounted, page visible, caller not refused. */
  const canBackgroundScan = React.useCallback(
    () => mountedRef.current && documentIsVisible() && !deniedRef.current,
    [],
  );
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

  // Adopt today's stored marks once the settings can be read. An unreadable document
  // leaves this visit on its own marks, which is exactly the behaviour before the record
  // existed; it is retried whenever the preferences publish again.
  React.useEffect(() => {
    if (triageLoaded.current) return;
    const day = localDateKey(Date.now());
    let stored: QueueTriageRecord;
    try { stored = getStoredQueueTriage(day); } catch { return; }
    triageLoaded.current = true;
    const current = triageRef.current.day === day ? triageRef.current : emptyQueueTriageRecord(day);
    const merge = (first: readonly string[], second: readonly string[]) =>
      second.reduce((list, hash) => addQueueTriageHash(list, hash), [...first]);
    const merged = { day, skipped: merge(current.skipped, stored.skipped), seen: merge(current.seen, stored.seen) };
    setTriage(merged);
    // A mark made while the settings were still answering was never written; write it now.
    for (const kind of ["skipped", "seen"] as const) {
      for (const hash of merged[kind]) {
        if (!stored[kind].includes(hash)) void rememberQueueTriage(kind, hash, day);
      }
    }
  }, [preferences, draftCacheReady]);

  // A queue left open past midnight starts the new day clean: the saved record no longer
  // names this day, and the skip order kept for the day that ended goes with it.
  const triageDaySeen = React.useRef(triageDay);
  React.useEffect(() => {
    if (triageDaySeen.current === triageDay) return;
    triageDaySeen.current = triageDay;
    setOrder({ skipped: [], revisiting: [] });
    setTriage(current => (current.day === triageDay ? current : emptyQueueTriageRecord(triageDay)));
  }, [triageDay]);

  /** Mark one row for today in this visit and, best effort, in the settings. */
  const markTriage = React.useCallback((kind: QueueTriageKind, hash: string) => {
    const day = localDateKey(Date.now());
    const base = triageRef.current.day === day ? triageRef.current : emptyQueueTriageRecord(day);
    if (base[kind].includes(hash)) return;
    setTriage(current => {
      const today = current.day === day ? current : emptyQueueTriageRecord(day);
      if (today[kind].includes(hash)) return today;
      return kind === "skipped"
        ? { ...today, skipped: addQueueTriageHash(today.skipped, hash) }
        : { ...today, seen: addQueueTriageHash(today.seen, hash) };
    });
    void rememberQueueTriage(kind, hash, day);
  }, []);

  const refresh = React.useCallback(async (background = false) => {
    // A scan already running does not stack another one: it is remembered and runs once
    // after the current scan settles.
    if (scanToken.current) { rescanQueued.current = true; return; }
    const token = {};
    scanToken.current = token;
    scannedQuestionKey.current = null;
    // A clock tick is not something the reader asked for: it must not trade the list or the
    // empty state for a loading line, and it must not take the Refresh button away.
    if (!background) setRefreshing(true);
    try {
      const result = await request({
        fresh: true, queue: true,
        ...(unchecked.current.length ? { queueUnchecked: unchecked.current } : {}),
      });
      if (scanToken.current !== token) return;
      // The host answered, so any earlier refusal no longer holds.
      deniedRef.current = false;
      if (result.unsupported) throw new Error("Queue unavailable");
      // A scoped recheck that started after this scan already holds the newer view; an older
      // full scan must not put a card it re-read back into the unread list.
      if (result.generatedAt !== undefined && lastScanAt.current !== undefined && result.generatedAt < lastScanAt.current) return;
      if (result.generatedAt !== undefined) lastScanAt.current = result.generatedAt;
      unchecked.current = result.unchecked.map(row => row.agentId);
      scannedQuestionKey.current = unansweredQuestionKey(result.rows, result.unchecked);
      const verified = { ...result, rows: queueRowsWithVerifiedReplyText(result.rows) };
      setList(previous => {
        const complete = !result.directoryPartial && result.unchecked.length === 0;
        const merged = mergeUnansweredAnswer(complete ? [] : previous.rows, verified);
        return { rows: merged.rows, status: merged.stale ? "partial" : "ready",
          unchecked: [...merged.unchecked], directoryPartial: merged.directoryPartial };
      });
    } catch (error) {
      if (scanToken.current === token) {
        const denied = isAccessDeniedError(error);
        // Recorded before any render: the follow-up decision in finally runs first.
        if (denied) deniedRef.current = true;
        setList(previous => denied
          ? { ...previous, status: "denied", unchecked: [], directoryPartial: false }
          : { ...previous, status: "error" });
      }
    } finally {
      if (scanToken.current === token) {
        scanToken.current = null;
        if (!background) setRefreshing(false);
        scanSettled.current?.();
        if (rescanQueued.current) {
          rescanQueued.current = false;
          // One follow-up is enough. A hidden page, a refused caller and an unmounted
          // screen send nothing; the return scan on a visible page reads everything the
          // remembered request would have read.
          if (canBackgroundScan()) void refresh(true);
        }
      }
    }
  }, [request, canBackgroundScan]);
  /**
   * Re-read only the unread conversations a workspace names. The list, the current card
   * and every other workspace stay as they are; a subset result is merged by its IDs and
   * never used to prove the whole directory complete.
   */
  const recheckCoverage = React.useCallback(async (filter: WorkspaceFilter) => {
    if (recheckingCoverage) return;
    const ids = coverageRecheckIds(list.unchecked, filter);
    if (!ids.length) return;
    setRecheckingCoverage(true);
    setCoverageFailed(false);
    try {
      const result = await request({ fresh: true, queue: true, queueRecheckAgentIds: ids });
      deniedRef.current = false;
      if (result.unsupported) throw new Error("Queue unavailable");
      // A full scan that finished while this subset was in flight may have started later;
      // compare with the newest scan now, not with the one that was newest when we asked.
      if (result.generatedAt !== undefined && lastScanAt.current !== undefined && result.generatedAt < lastScanAt.current) return;
      if (result.generatedAt !== undefined) lastScanAt.current = result.generatedAt;
      setList(previous => {
        const merged = mergeQueueRecheck(previous.rows, previous.unchecked, { ...result, rows: queueRowsWithVerifiedReplyText(result.rows) }, ids);
        return { ...previous, rows: merged.rows, unchecked: merged.unchecked };
      });
    } catch (error) {
      const denied = isAccessDeniedError(error);
      // Recorded before any render, as the full scan does.
      if (denied) deniedRef.current = true;
      if (denied) {
        setList(previous => ({ ...previous, status: "denied", unchecked: [], directoryPartial: false }));
      } else {
        setCoverageFailed(true);
      }
    } finally {
      setRecheckingCoverage(false);
    }
  }, [list.unchecked, recheckingCoverage, request]);
  React.useEffect(() => {
    mountedRef.current = true;
    void refresh();
    return () => {
      mountedRef.current = false;
      scanToken.current = null;
      rescanQueued.current = false;
    };
  }, [refresh]);
  // What counts as new is decided from the rows the screen actually shows, so a row kept
  // from the last good answer on an incomplete scan is never announced twice.
  React.useEffect(() => {
    const keys = list.rows.map(rowKey);
    setFreshness(current => observeQueueScan(current, keys, list.status === "denied" ? "error" : list.status));
  }, [list]);
  // A visible queue asks again every minute. A hidden page stops the clock and scans once
  // when it comes back instead of waiting for the next minute. The open scan above already
  // ran, so this effect only starts the clock.
  const queueDenied = list.status === "denied";
  React.useEffect(() => { deniedRef.current = queueDenied; }, [queueDenied]);
  React.useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    let visible = documentIsVisible();
    const stop = () => { if (timer !== null) { clearInterval(timer); timer = null; } };
    const start = () => {
      stop();
      // A refused caller does not poll every minute; becoming visible asks once again.
      if (queueDenied) return;
      timer = setInterval(() => { void refresh(true); }, QUEUE_SCAN_INTERVAL_MS);
    };
    if (visible) start();
    // A refused caller also listens to the shared low-frequency retry and the reconnect
    // trigger, so the queue recovers without reopening the screen.
    const stopRetry = queueDenied ? subscribeAccessDeniedRetry(() => { void refresh(true); }) : () => {};
    const unsubscribe = subscribeDocumentVisibility(() => {
      const next = documentIsVisible();
      if (next === visible) return;
      visible = next;
      if (visible) { void refresh(true); start(); }
      else stop();
    });
    return () => { stop(); unsubscribe(); stopRetry(); };
  }, [refresh, queueDenied]);
  // The sidebar counts and this queue share one unanswered store. When its content
  // changes — a conversation restored from the archive, a new question, one answered
  // elsewhere, an approval — the queue rescans its own full rows as a background scan.
  // A burst of changes shares one scan, two change-caused scans stay about a second
  // apart, and the queue's scan never writes to the store, so the two cannot loop. While
  // the queue is open it holds the store, so switching the sidebar counts off does not
  // stop the data it follows. A hidden page waits for its return scan, a refused caller
  // sends nothing extra, and a store registered or replaced later is followed too.
  React.useEffect(() => {
    const follow = {
      key: null as string | null,
      lastScanAt: null as number | null,
      timer: null as ReturnType<typeof setTimeout> | null,
      returning: false,
      returnTimer: null as ReturnType<typeof setTimeout> | null,
      pendingReturnKey: null as string | null,
    };
    let retained: UnansweredBadgeStore | null = null;
    let release: (() => void) | null = null;
    const clearTimer = (slot: "timer" | "returnTimer") => {
      const handle = follow[slot];
      if (handle === null) return;
      clearTimeout(handle);
      follow[slot] = null;
    };
    /** Point the hold at the active store; true when the store appeared or was replaced. */
    const retainActive = (): boolean => {
      const store = activeUnansweredBadgeStore();
      if (store === retained) return false;
      release?.();
      release = store?.retain() ?? null;
      retained = store;
      return true;
    };
    const scanAfterChange = () => {
      follow.timer = null;
      if (!canBackgroundScan()) return;
      const gap = follow.lastScanAt === null ? 0 : Math.max(0, QUEUE_STORE_SCAN_GAP_MS - (Date.now() - follow.lastScanAt));
      if (gap > 0) { follow.timer = setTimeout(scanAfterChange, gap); return; }
      follow.lastScanAt = Date.now();
      void refresh(true);
    };
    const settleReturnAnswer = () => {
      const pendingKey = follow.pendingReturnKey;
      if (pendingKey === null) return;
      follow.pendingReturnKey = null;
      if (scannedQuestionKey.current !== null && pendingKey === scannedQuestionKey.current) return;
      // A remembered follow-up reads fresh data; no separate scan is needed for this answer.
      if (rescanQueued.current || !canBackgroundScan()) return;
      clearTimer("timer");
      follow.timer = setTimeout(scanAfterChange, QUEUE_STORE_CHANGE_DELAY_MS);
    };
    const onStoreChange = () => {
      const store = activeUnansweredBadgeStore();
      const key = store ? unansweredBadgeContentKey(store.getSnapshot()) : null;
      if (retainActive()) {
        // A store appearing or replacing another starts from what it holds now.
        follow.key = key;
        clearTimer("timer");
        return;
      }
      if (key === null || key === follow.key) return;
      follow.key = key;
      // On a page return the store's own scan answers with what the return scan already
      // read; that answer is not a second reason to scan. A genuinely new change still is.
      if (follow.returning) {
        follow.returning = false;
        clearTimer("returnTimer");
        const snapshot = store!.getSnapshot();
        const questionKey = unansweredQuestionKey(snapshot.rows, snapshot.unchecked);
        if (scanToken.current !== null) {
          // The return scan is still running; settle with its answer when it finishes.
          follow.pendingReturnKey = questionKey;
          return;
        }
        if (scannedQuestionKey.current !== null && questionKey === scannedQuestionKey.current) return;
      }
      if (!canBackgroundScan()) return;
      clearTimer("timer");
      follow.timer = setTimeout(scanAfterChange, QUEUE_STORE_CHANGE_DELAY_MS);
    };
    retainActive();
    const initial = activeUnansweredBadgeStore();
    follow.key = initial ? unansweredBadgeContentKey(initial.getSnapshot()) : null;
    scanSettled.current = settleReturnAnswer;
    const stopStore = subscribeUnansweredBadgeStore(onStoreChange);
    const stopVisibility = subscribeDocumentVisibility(() => {
      // The return scan reads everything; a hidden page does not follow changes.
      clearTimer("timer");
      clearTimer("returnTimer");
      follow.pendingReturnKey = null;
      follow.returning = documentIsVisible();
      if (follow.returning) {
        follow.returnTimer = setTimeout(() => { follow.returnTimer = null; follow.returning = false; }, QUEUE_STORE_RETURN_WINDOW_MS);
      }
    });
    return () => {
      clearTimer("timer");
      clearTimer("returnTimer");
      follow.pendingReturnKey = null;
      scanSettled.current = null;
      stopStore();
      stopVisibility();
      release?.();
      release = null;
      retained = null;
    };
  }, [refresh, canBackgroundScan]);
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
  // A row skipped earlier today belongs at the tail even before this visit touches it.
  // The row key carries the reply text, so the record is compared by its short hash.
  const skippedToday = new Set(triageToday.skipped);
  const seenToday = new Set(triageToday.seen);
  for (const [key, row] of [...available]) {
    if (skippedToday.has(answerQueueTriageHash(key))) { skippedAll.push(row); available.delete(key); }
  }
  const waitingAll = [...revisitingAll, ...available.values()];
  const rowsAll = [...waitingAll, ...skippedAll];
  const waiting = waitingAll.filter(row => inWorkspace(row, workspaceFilter));
  const skipped = skippedAll.filter(row => inWorkspace(row, workspaceFilter));
  const rows = [...waiting, ...skipped];
  // What the queue could not read, scoped to the workspace the reader is looking at. An
  // older daemon that omits the workspace keeps those entries under "unknown" and never
  // files them under the current project.
  const coverage = React.useMemo(() => queueCoverage(list.unchecked), [list.unchecked]);
  const coverageRows = coverageForFilter(coverage, workspaceFilter);
  // An unknown workspace is nobody's group: it must not keep a workspace that was read in
  // full from saying it is empty. The All view still counts it.
  const coverageUnread = coverageRows.length + (workspaceFilter === null ? coverage.unknown.length : 0);
  const coverageShown = coverageRows.length > 0 || coverage.unknown.length > 0 || list.directoryPartial;
  const next = waiting[0];
  // Rows that ask the same first question. Only the rows this list shows take part, so a
  // name in the hint is always a row the reader can select. Each row's parsed signature is
  // cached by row key, so a redraw reads stored data instead of parsing and tokenizing the
  // replies again, and a row without reply text has no signature and never takes part.
  // Options must match item by item (same letter, same folded display tokens, same order);
  // the stem then uses the last-time small-word rule. The canonical identity buckets most
  // pairs in O(1); the candidate pair is still confirmed by `sameQuestionSignature` so a
  // Japanese copula and verb that share a canonical key stay apart. A row's mark counts the
  // other rows in its group — the same number the hint above the card names.
  const sameQuestion = React.useMemo(() => {
    type Group = { signature: QuestionSignature; rows: UnansweredQuestionRow[] };
    const buckets = new Map<string, { groups: Group[]; byIdentity: Map<string, Group[]> }>();
    const keys: string[] = [];
    for (const row of rows) {
      const key = rowKey(row);
      keys.push(key);
      const signature = cachedQuestionSignature(key, row.replyText);
      if (signature === null) continue;
      let bucket = buckets.get(signature.optionsKey);
      if (!bucket) {
        bucket = { groups: [], byIdentity: new Map() };
        buckets.set(signature.optionsKey, bucket);
      }
      const byIdentity = bucket.byIdentity.get(signature.identity);
      let group = byIdentity?.find(item => sameQuestionSignature(item.signature, signature))
        ?? bucket.groups.find(item => sameQuestionSignature(item.signature, signature));
      if (!group) {
        group = { signature, rows: [] };
        bucket.groups.push(group);
        if (byIdentity) byIdentity.push(group);
        else bucket.byIdentity.set(signature.identity, [group]);
      }
      group.rows.push(row);
    }
    retainQuestionIdentityKeys(keys);
    const counts: Record<string, number> = {};
    const others: Record<string, UnansweredQuestionRow[]> = {};
    for (const bucket of buckets.values()) {
      for (const group of bucket.groups) {
        if (group.rows.length < 2) continue;
        for (const row of group.rows) {
          const key = rowKey(row);
          counts[key] = group.rows.length - 1;
          others[key] = group.rows.filter(item => item !== row);
        }
      }
    }
    return { counts, others };
  }, [rows]);
  // Only rows the list shows count as new: a workspace chip never announces a row it hides.
  const newRows = rows.filter(row => freshness.fresh.has(rowKey(row)));
  // Counts come from the same visible rows the list renders, so a chip never disagrees
  // with the rows behind it. The active filter keeps its chip at zero to stay orientable.
  const chipGroups = workspaceGroups(rowsAll);
  // A workspace that only has unread conversations still needs a way in: its chip opens
  // the coverage line, where the reader can recheck it.
  for (const conversation of coverage.known) {
    const id = (conversation.workspaceId ?? "").trim();
    if (!chipGroups.some(group => group.id === id)) chipGroups.push({ id, rows: [] });
  }
  if (workspaceFilter !== null && !chipGroups.some(group => group.id === workspaceFilter)) {
    chipGroups.push({ id: workspaceFilter, rows: [] });
  }
  const showWorkspaceChips = chipGroups.length > 1 || workspaceFilter !== null;
  const notificationAgentId = params.agentId;
  // The notification names one card by its queue identity (agentId + askedAt). An older
  // notification carries only agentId, and a malformed askedAt is ignored: both name the
  // first waiting row for that conversation, as before.
  const rawAskedAt = params.askedAt;
  const notificationAskedAt = typeof rawAskedAt === "number" && Number.isFinite(rawAskedAt)
    ? rawAskedAt
    : typeof rawAskedAt === "string" && rawAskedAt.trim() !== "" && Number.isFinite(Number(rawAskedAt))
    ? Number(rawAskedAt) : null;
  // A page replay rewrites `askedAt`. The reply-text hash and the directory's last user
  // message do not move, and together with the conversation they are the identity this
  // plugin already keys a notification by, so a tapped notification still names its card
  // after a replay.
  const rawFingerprint = params.replyFingerprint;
  const notificationFingerprint = typeof rawFingerprint === "string" && rawFingerprint.trim() !== ""
    ? rawFingerprint.trim() : null;
  const rawUserMessageAt = params.lastUserMessageAt;
  const notificationUserMessageAt = typeof rawUserMessageAt === "string" && rawUserMessageAt.trim() !== ""
    && Number.isFinite(Number(rawUserMessageAt)) ? Number(rawUserMessageAt) : null;
  const target = notification?.agentId === notificationAgentId ? notification : null;
  const notificationPending = !!notificationAgentId && !target;
  const notifiedIdentity = notificationPending && notificationFingerprint !== null
    ? questionNotificationKey({ agentId: notificationAgentId, replyFingerprint: notificationFingerprint,
      lastUserMessageAt: notificationUserMessageAt })
    : null;
  // The exact card this notification names, when the scan still lists it: the same waiting
  // reply by its stable identity first, else the exact page stamp an older notification sent.
  const identityRow = notifiedIdentity === null ? undefined
    : list.rows.find(row => row.agentId === notificationAgentId && questionNotificationKey({
      agentId: row.agentId, replyFingerprint: row.replyFingerprint ?? "",
      lastUserMessageAt: row.lastUserMessageAt ?? null,
    }) === notifiedIdentity);
  const stampRow = notificationAskedAt === null ? undefined
    : list.rows.find(row => row.agentId === notificationAgentId && row.askedAt === notificationAskedAt);
  const namedRow = notificationPending ? identityRow ?? stampRow : undefined;
  // The conversation's first waiting row: the whole target of a notification without an
  // askedAt, and the landing spot when the named card has left the queue. Either way the
  // reader stays in the conversation the notification came from.
  const conversationRow = notificationPending
    ? list.rows.find(row => row.agentId === notificationAgentId)
    : undefined;
  // A replay can move both stamps at once: the page stamp and the directory's last user
  // message. Then neither lookup names the card, yet the same reply text may still be
  // waiting under the moved stamps. That is only "not recognised", not proof the person
  // answered it: only when no waiting row carries the notified fingerprint can a complete
  // scan confirm the question is gone. A notification without a fingerprint cannot confirm
  // anything that way and keeps the exact-stamp verdict.
  const sameFingerprintRow = notificationPending && notificationFingerprint !== null
    ? list.rows.find(row => row.agentId === notificationAgentId && (row.replyFingerprint ?? "") === notificationFingerprint)
    : undefined;
  const notifiedRow = namedRow ?? sameFingerprintRow ?? conversationRow;
  // A notification that named a card the scan no longer lists keeps the "already answered"
  // header: it must not claim the conversation's newer row is the card it announced. Only a
  // complete scan can establish that absence; a partial or loading list must not say it.
  const namedCardGone = notificationPending && notificationAskedAt !== null && !namedRow
    && !(notificationFingerprint !== null && sameFingerprintRow)
    && list.status === "ready";
  const landing = notificationPending && (!!notifiedRow || list.status === "ready");
  const locked = navigationLocked(active);
  const sameQuestionOthers = activeKey === null ? undefined : sameQuestion.others[activeKey];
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
    if (candidate) {
      markTriage("seen", answerQueueTriageHash(rowKey(candidate)));
      setSelection({ row: candidate });
    } else setSelection(null);
  };

  // A display filter can hide a held or sending card. Only a complete scan can
  // establish that the target is absent. Until then, leave the visible rows usable.
  React.useEffect(() => {
    if (landing) {
      if (locked) return;
      setExpanded(true);
      setNotification({ agentId: notificationAgentId, key: namedCardGone || !notifiedRow ? null : rowKey(notifiedRow) });
      if (notifiedRow) {
        // A notification names a concrete card; show it even if the reader had filtered it out.
        if (!inWorkspace(notifiedRow, workspaceFilter)) setWorkspaceFilter(null);
        if (active && rowKey(notifiedRow) !== activeKey) cancelQueueSendHold(active.agentId, active.askedAt);
        if (rowKey(notifiedRow) !== activeKey) setSelection({ row: notifiedRow });
        // The reader is looking at this card now, whether it replaced another one or was
        // already open; a dot that stays on a card being answered would be a false count.
        setFreshness(current => markQueueRowOpened(current, rowKey(notifiedRow)));
        markTriage("seen", answerQueueTriageHash(rowKey(notifiedRow)));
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
  }, [landing, locked, notificationAgentId, notifiedRow, namedCardGone, next, active, activeKey, workspaceFilter]);

  const staleNotification = !!target && !target.sent && (target.key === null
    || (target.key !== activeKey && list.status === "ready" && !list.rows.some(row => rowKey(row) === target.key)));
  const answeringNotification = !!target && !target.sent && active && target.key === activeKey
    && verifiedRow === active && getOptionSessionAt(active.agentId, active.askedAt)?.sendState !== "sent";
  const titleFor = (row: UnansweredQuestionRow) => row.title?.trim() || `${t("myMessages.screenUntitled")} · ${row.agentId.slice(0, 8)}`;
  // The card that named another one has to survive this callback: `advance` is a dependency
  // of the open card, and a new identity on every scan would reload the card being answered.
  const advanceContext = React.useRef({ rows: list.rows, filter: workspaceFilter, mark: prerequisite });
  advanceContext.current = { rows: list.rows, filter: workspaceFilter, mark: prerequisite };
  const advance = React.useCallback((row: UnansweredQuestionRow, reason: AdvanceReason, title: string) => {
    const key = rowKey(row);
    // A confirmed send of the card this one was waiting for returns to the waiting card:
    // the reader goes back to the question that named it, not to whatever card is first.
    const { rows: listedRows, filter: listedFilter, mark } = advanceContext.current;
    const dependent = reason === "sent" && mark && key === mark.prerequisiteKey
      ? listedRows.find(item => rowKey(item) === mark.dependentKey) ?? null
      : null;
    if (reason === "skipped") {
      setOrder(previous => ({ ...previous, skipped: [...previous.skipped.filter(item => item !== key), key] }));
    } else {
      setRemoved(previous => new Set([...previous, key]));
      setNotification(previous => previous?.key !== key ? previous
        : reason === "sent" ? { ...previous, sent: true } : { ...previous, key: null });
      if (reason === "sent") {
        // Only a send confirmed in this visit can satisfy a prerequisite order.
        setSentKeys(previous => {
          if (previous.has(key)) return previous;
          const next = new Set(previous);
          next.add(key);
          return next;
        });
        // Recorded where the card retires after a confirmed send: a failed send never
        // reaches this reason, so it stays in the queue and out of the block.
        const sentAt = getOptionSessionAt(row.agentId, row.askedAt)?.sentAt;
        if (sentAt !== undefined && Number.isFinite(sentAt)) {
          setRecentAnswers(previous => [...previous.filter(entry => !(entry.agentId === row.agentId && entry.at === row.askedAt)),
            { agentId: row.agentId, at: row.askedAt, title, sentAt }].slice(-5));
        }
      }
    }
    setChangedTitle(reason === "changed" ? title : null);
    setVerifiedRow(current => current === row ? null : current);
    // The waiting card may sit in another workspace; opening it is what moves the filter.
    if (dependent && !inWorkspace(dependent, listedFilter)) setWorkspaceFilter(null);
    setSelection(current => dependent ? { row: dependent }
      : current && rowKey(current.row) === key ? null : current);
    if (reason === "sent" || reason === "changed") void refresh(true);
  }, [refresh]);
  // Only the current filter's skipped rows return; another project's skipped row stays where it is.
  const restart = () => {
    const keys = skipped.map(rowKey);
    const hashes = keys.map(answerQueueTriageHash);
    setOrder(previous => ({
      skipped: previous.skipped.filter(key => !keys.includes(key)),
      revisiting: [...previous.revisiting.filter(key => !keys.includes(key)), ...keys],
    }));
    if (!hashes.length) return;
    // Revisited rows are waiting again, so the day's skip marks must go with the order.
    const day = localDateKey(Date.now());
    setTriage(current => (current.day === day
      ? { ...current, skipped: removeQueueTriageHashes(current.skipped, hashes) }
      : current));
    void forgetQueueTriage("skipped", hashes, day);
  };
  // One key clears every mark of today, including the skip order this visit kept.
  const clearTriage = () => {
    const day = localDateKey(Date.now());
    setOrder({ skipped: [], revisiting: [] });
    setTriage(emptyQueueTriageRecord(day));
    void clearQueueTriage(day);
  };
  const pick = (row: UnansweredQuestionRow, keepListFocus = false) => {
    if (landing || rowKey(row) === activeKey || navigationLocked(active)) return false;
    if (active) cancelQueueSendHold(active.agentId, active.askedAt);
    setPrereqPicker(false);
    setVerifiedRow(null);
    setChangedTitle(null);
    setSelection({ row, keepListFocus });
    setFreshness(current => markQueueRowOpened(current, rowKey(row)));
    markTriage("seen", answerQueueTriageHash(rowKey(row)));
    return true;
  };
  const skip = () => {
    if (!active || landing || navigationLocked(active)) return false;
    cancelQueueSendHold(active.agentId, active.askedAt);
    markTriage("skipped", answerQueueTriageHash(rowKey(active)));
    advance(active, "skipped", titleFor(active));
    return true;
  };
  // The one order this card carries, when the card is the one that named it.
  const activePrerequisite = React.useMemo(() => (
    prerequisite && activeKey === prerequisite.dependentKey
      ? prerequisiteView(prerequisite, list.rows, sentKeys,
        { partial: list.directoryPartial || list.status !== "ready" })
      : null
  ), [prerequisite, activeKey, list.rows, sentKeys, list.directoryPartial, list.status]);
  const prerequisitePicks = React.useMemo(
    () => (activeKey === null ? [] : prerequisiteCandidates(list.rows, activeKey)),
    [activeKey, list.rows],
  );
  // A picker belongs to the card that opened it; switching cards closes it.
  React.useEffect(() => { setPrereqPicker(false); }, [activeKey]);
  // A scan that has not finished cannot confirm the other cards, so none of them may be
  // named as the first question yet.
  const canPickPrerequisite = !!active && !activePrerequisite && prerequisitePicks.length > 0
    && !locked && !landing && list.status === "ready";
  const openPrerequisite = (row: UnansweredQuestionRow) => {
    // A cross-workspace first card only moves the filter when the reader opens it.
    if (!inWorkspace(row, workspaceFilter)) setWorkspaceFilter(null);
    pick(row);
  };
  const markAnotherFirst = (row: UnansweredQuestionRow) => {
    if (activeKey === null) return;
    setPrerequisite(markPrerequisite(prerequisite, activeKey, rowKey(row)));
    setPrereqPicker(false);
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
    // The host runs these from a global keybinding, so no DOM event passes the card's
    // portal check: an open reply viewer, turn panel or decision list has to decline here too.
    PluginClient.useActionHandler(NEXT_CARD_ACTION, () => {
      if (conversationSheet || cardOverlayIsOpen() || shortcutFocusIsElsewhere() || landing || navigationLocked(active) || !rows.length) return { handled: false as const };
      step(1, null);
    }, { scope: queueActionScope });
    PluginClient.useActionHandler(PREVIOUS_CARD_ACTION, () => {
      if (conversationSheet || cardOverlayIsOpen() || shortcutFocusIsElsewhere() || landing || navigationLocked(active) || !rows.length) return { handled: false as const };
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
  // Measured heights from the page itself: an extra hint line or a wrapped title changes
  // the budget instead of sliding the footer out of the window.
  const [measured, setMeasured] = React.useState<AnswerQueueMetrics>(EMPTY_QUEUE_METRICS);
  const reportMeasured = React.useCallback((patch: Partial<AnswerQueueMetrics>) => {
    setMeasured(previous => {
      let changed = false;
      const next = { ...previous };
      for (const key of Object.keys(patch) as (keyof AnswerQueueMetrics)[]) {
        const value = Math.max(0, Math.round(patch[key] ?? 0));
        if (next[key] !== value) { next[key] = value; changed = true; }
      }
      return changed ? next : previous;
    });
  }, []);
  // Both floors come out of one budget, so the card's footer stays inside the window.
  const narrowLayout = layout.compact === true || windowWidth < 480;
  // The plugin view can be shorter than the browser window (the host bar above it), so the
  // column reports its own height; its padding is not part of the children the budget sums.
  const availableHeight = measured.columnPx > 0
    ? Math.max(0, measured.columnPx - (layout.compact ? 16 : 40))
    : windowHeight;
  const budget = answerQueueBudget(availableHeight, narrowLayout, rows.length, recentAnswers.length, measured);
  // When the measured chrome and the card footer cannot share the window, the hint rows
  // above the card are what gives way: the footer and Skip never shrink.
  const hideTail = measured.columnPx > 0 && budget.scrollMin === 0;
  const tightBudget = hideTail
    ? answerQueueBudget(availableHeight, narrowLayout, rows.length, recentAnswers.length, { ...measured, tailPx: 0 })
    : budget;
  const content = <View {...keyboard} testID="answer-queue" style={{ flex: 1, minHeight: 0, alignItems: "center", backgroundColor: tokens.surface0 }}>
    <View style={{ flex: 1, minHeight: 0, width: "100%", flexDirection: wideConversation && conversationOpen ? "row" : "column",
      alignItems: wideConversation && conversationOpen ? "stretch" : "center",
      justifyContent: "center", gap: wideConversation && conversationOpen ? 12 : 0, padding: wideConversation && conversationOpen ? 12 : 0 }}>
    <View testID="answer-queue-column" onLayout={event => reportMeasured({ columnPx: event.nativeEvent.layout.height })} style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: 680, padding: layout.compact ? 8 : 20, gap: 8 }}>
      <View testID="answer-queue-chrome" style={{ flexShrink: 0, gap: 8 }} onLayout={event => reportMeasured({ chromePx: event.nativeEvent.layout.height })}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: 4 }}>
        {queueDenied ? null : <Pressable testID="answer-queue-list-toggle" accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)} style={touch}>
          <Text style={body}>{t(expanded ? "answerQueue.hideList" : "answerQueue.showList", { count: rows.length })}</Text>
        </Pressable>}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          {wideConversation ? <Pressable testID="answer-queue-conversation-toggle" accessibilityRole="button"
            accessibilityState={{ expanded: conversationOpen }} onPress={() => setConversationOpen(value => !value)} style={touch}>
            <Text style={muted}>{t(conversationOpen ? "answerQueue.hideConversation" : "answerQueue.conversation")}</Text>
          </Pressable> : null}
          {triageToday.skipped.length + triageToday.seen.length > 0
            ? <Pressable testID="answer-queue-clear-triage" accessibilityRole="button" onPress={clearTriage} style={touch}>
              <Text style={muted}>{t("answerQueue.clearTriage")}</Text>
            </Pressable> : null}
          <Pressable testID="answer-queue-refresh" accessibilityRole="button" disabled={refreshing} onPress={() => { void refresh(); }} style={touch}>
            <Text style={muted}>{t("myMessages.screenRefresh")}</Text>
          </Pressable>
        </View>
      </View>
      {showWorkspaceChips ? <WorkspaceChips groups={chipGroups} total={rowsAll.length} selected={workspaceFilter}
        hostId={host.id} t={t} tokens={tokens} onSelect={chooseWorkspace} /> : null}
      {coverageShown ? <QueueCoverageNotice filter={workspaceFilter} known={coverageRows} unknown={coverage.unknown.length}
        directoryPartial={list.directoryPartial} open={coverageOpen} failed={coverageFailed} rechecking={recheckingCoverage}
        hostId={host.id} t={t} tokens={tokens}
        onToggle={() => setCoverageOpen(value => !value)}
        onRecheck={() => { void recheckCoverage(workspaceFilter); }} /> : null}
      {answeringNotification || staleNotification ? <Text testID="answer-queue-target" accessibilityLiveRegion="polite" style={muted}>
        {answeringNotification ? t("answerQueue.notification", { title: titleFor(active) }) : t("answerQueue.notificationAnswered")}
      </Text> : null}
      {newRows.length > 0 ? <Text testID="answer-queue-new-since" accessibilityLiveRegion="polite" style={muted}>
        {newRows.length === 1 ? t("answerQueue.newSinceOne") : t("answerQueue.newSince", { count: newRows.length })}
      </Text> : null}
      </View>
      {expanded && rows.length > 0 && !tightBudget.listFolded ? <QueueRows rows={rows} activeKey={activeKey} disabled={locked || landing} fresh={freshness.fresh} compact={layout.compact}
        skippedToday={skippedToday} seenToday={seenToday} listFloor={tightBudget.listMin} listCap={tightBudget.listMax}
        draftCounts={draftCounts} sameQuestionCounts={sameQuestion.counts} onRowHeight={height => reportMeasured({ rowPx: height })} hostId={host.id} t={t} tokens={tokens} titleFor={titleFor} pick={pick} /> : null}
      {tightBudget.recentMax > 0 ? <RecentAnswers entries={recentAnswers} tokens={tokens} t={t} serverId={host.id}
        maxHeight={tightBudget.recentMax}
        openAgent={navigation?.openAgent ? (agentId: string) => { navigation.openAgent?.({ agentId, serverId: host.id }); } : undefined} /> : null}
      {hideTail ? null : <View testID="answer-queue-tail" style={{ flexShrink: 0, gap: 8 }} onLayout={event => reportMeasured({ tailPx: event.nativeEvent.layout.height })}>
        {Platform.OS === "web" && active && verifiedRow === active && !locked ? <Text testID="answer-queue-keyboard-hint" style={muted}>
          {t("answerQueue.keyboardHint")}
        </Text> : null}
        {list.status === "error" || list.status === "partial" ? <Text accessibilityRole="alert" style={muted}>
          {t(list.status === "error" ? "answerQueue.listError" : "answerQueue.listPartial")}
        </Text> : null}
        {list.status === "denied" && active ? <Text testID="answer-queue-access-denied" accessibilityRole="alert" style={muted}>
          {t("accessDenied.full")}
        </Text> : null}
        {changedTitle !== null ? <Text testID="answer-queue-changed" accessibilityLiveRegion="polite" style={muted}>
          {t("answerQueue.changed", { title: changedTitle })}
        </Text> : null}
        {active && chatAvailable && !wideConversation ? <Pressable ref={attachOpenButton} testID="answer-queue-conversation-open" accessibilityRole="button"
          onPress={() => { sheetFocusPending.current = true; setConversationSheet(true); }} style={{ ...touch, alignSelf: "flex-start", flexShrink: 0 }}>
          <Text style={{ ...body, color: tokens.accent }}>{t("answerQueue.conversation")}</Text>
        </Pressable> : null}
        {active && sameQuestionOthers ? <SameQuestionHint rows={sameQuestionOthers} titleFor={titleFor}
          onPick={row => { pick(row); }} disabled={locked || landing} t={t} tokens={tokens} /> : null}
      </View>}
      {active ? <QueueCard key={activeKey} row={active} title={titleFor(active)} tokens={tokens} compact={layout.compact} cardFloor={tightBudget.cardMin} scrollFloor={tightBudget.scrollMin}
        onMeasured={reportMeasured}
        openAgent={navigation?.openAgent ? () => navigation.openAgent({ agentId: active.agentId, serverId: host.id }) : undefined}
        hostId={host.id} agents={agents} advance={advance} onReady={reportReady} onStatus={reportStatus} skip={skip} skipDisabled={locked || landing}
        prerequisiteBar={activePrerequisite || prereqPicker ? <>
          {activePrerequisite ? <PrerequisiteBar view={activePrerequisite} tokens={tokens} t={t}
            onOpen={openPrerequisite} onClear={() => { setPrerequisite(null); setPrereqPicker(false); }} /> : null}
          {prereqPicker ? <PrerequisitePicker rows={prerequisitePicks} tokens={tokens} t={t}
            onPick={markAnotherFirst} onCancel={() => setPrereqPicker(false)} /> : null}
        </> : undefined}
        onPickPrerequisite={canPickPrerequisite ? () => setPrereqPicker(value => !value) : undefined}
        focusOptionsOnOpen={!selection?.keepListFocus}
        missingFromScan={activeMissingFromScan} />
        : list.status === "loading" || refreshing ? <Text accessibilityLiveRegion="polite" style={muted}>{t("answerQueue.loading")}</Text>
        : list.status === "denied" && !active ? <Text testID="answer-queue-access-denied" accessibilityRole="alert" style={muted}>
          {t("accessDenied.full")}
        </Text>
        : !next && skipped.length ? <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
          <Text testID="answer-queue-skipped" accessibilityLiveRegion="polite" style={body}>
            {skipped.length === 1 ? t("answerQueue.oneSkipped") : t("answerQueue.allSkipped", { count: skipped.length })}
          </Text>
          <Pressable testID="answer-queue-restart" accessibilityRole="button" onPress={restart} style={touch}>
            <Text style={{ ...body, color: tokens.accent }}>{`· ${t("answerQueue.restart")}`}</Text>
          </Pressable>
        </View>
        : (list.status === "ready" || list.status === "partial") && !next ? workspaceFilter !== null
          ? coverageRows.length > 0 || list.directoryPartial
            ? <WorkspaceUnread hostId={host.id} workspaceId={workspaceFilter} t={t} tokens={tokens} />
            : <WorkspaceEmpty hostId={host.id} workspaceId={workspaceFilter} t={t} tokens={tokens}
              onSeeAll={() => chooseWorkspace(null)} />
          : coverageUnread > 0 || list.directoryPartial
            ? <Text testID="answer-queue-empty-unread" accessibilityLiveRegion="polite" style={body}>
              {t("answerQueue.coverageUnknownEmpty")}
            </Text>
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

/**
 * What one queue scan could not read, in the workspace the reader is looking at. The line
 * only reports the directory's own facts: the listed conversations of one workspace, the
 * conversations whose workspace the daemon did not name, and whether the directory itself
 * was short. A recheck reads only the named group and never claims the whole queue clear.
 */
function QueueCoverageNotice({ filter, known, unknown, directoryPartial, open, failed, rechecking, hostId, t, tokens, onToggle, onRecheck }: {
  filter: WorkspaceFilter;
  known: readonly UnansweredConversation[];
  unknown: number;
  directoryPartial: boolean;
  open: boolean;
  failed: boolean;
  rechecking: boolean;
  hostId: string;
  t: Translate;
  tokens: ExtendedThemeTokens;
  onToggle(): void;
  onRecheck(): void;
}) {
  const title = useWorkspaceTitle(hostId, filter ?? "");
  const name = filter === null ? null
    : filter === "" ? t("answerQueue.filterOther")
      : title?.trim() || t("answerQueue.untitledWorkspace");
  const body = { color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi };
  const small = { ...body, fontSize: tokens.fs(13), color: tokens.foregroundMuted };
  const count = known.length;
  const summary = name !== null
    ? count === 1 ? t("answerQueue.coverageKnownOne", { name }) : t("answerQueue.coverageKnown", { name, count })
    : count === 1 ? t("answerQueue.coverageAllOne") : t("answerQueue.coverageAll", { count });
  const names = known.slice(0, 3);
  return <View testID="answer-queue-coverage" style={{ flexShrink: 0, gap: 4 }}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
      {count > 0 ? <Text testID="answer-queue-coverage-summary" accessibilityLiveRegion="polite" style={small}>{summary}</Text> : null}
      {count > 0 ? <Pressable testID="answer-queue-coverage-toggle" accessibilityRole="button"
        accessibilityState={{ expanded: open }} onPress={onToggle} style={touch}>
        <Text style={{ ...small, color: tokens.accent }}>{t(open ? "answerQueue.coverageHideNames" : "answerQueue.coverageShowNames")}</Text>
      </Pressable> : null}
      {count > 0 ? <Pressable testID="answer-queue-coverage-recheck" accessibilityRole="button" disabled={rechecking}
        accessibilityState={{ disabled: rechecking }} onPress={onRecheck} style={touch}>
        <Text style={{ ...small, color: tokens.accent }}>
          {name !== null ? t("answerQueue.coverageRecheck", { name }) : t("answerQueue.coverageRecheckAll")}
        </Text>
      </Pressable> : null}
    </View>
    {open && names.length ? <View style={{ gap: 2 }}>
      {names.map(item => <Text key={item.agentId} testID="answer-queue-coverage-name" style={small} numberOfLines={1}>
        {item.title?.trim() || `${t("myMessages.screenUntitled")} · ${item.agentId.slice(0, 8)}`}
      </Text>)}
      {count > names.length ? <Text style={small}>{`+${count - names.length}`}</Text> : null}
    </View> : null}
    {unknown > 0 ? <Text testID="answer-queue-coverage-unknown" style={small}>
      {unknown === 1 ? t("answerQueue.coverageUnknownOne") : t("answerQueue.coverageUnknown", { count: unknown })}
    </Text> : null}
    {directoryPartial ? <Text testID="answer-queue-coverage-incomplete" style={small}>{t("answerQueue.coverageIncomplete")}</Text> : null}
    {failed ? <Text testID="answer-queue-coverage-failed" accessibilityRole="alert" style={small}>{t("answerQueue.coverageRetry")}</Text> : null}
  </View>;
}

/** A workspace whose only entries are unread: it has no waiting card yet, not nothing. */
function WorkspaceUnread({ hostId, workspaceId, t, tokens }: {
  hostId: string;
  workspaceId: string;
  t: Translate;
  tokens: ExtendedThemeTokens;
}) {
  const title = useWorkspaceTitle(hostId, workspaceId);
  const name = workspaceId ? title?.trim() || t("answerQueue.untitledWorkspace") : t("answerQueue.filterOther");
  const body = { color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi };
  return <Text testID="answer-queue-workspace-unread" accessibilityLiveRegion="polite" style={body}>
    {t("answerQueue.coverageUnreadEmpty", { name })}
  </Text>;
}

function QueueRows({ rows, activeKey, disabled, fresh, skippedToday, seenToday, draftCounts, sameQuestionCounts, onRowHeight, hostId, t, tokens, titleFor, pick, compact, listFloor: floor, listCap }: {
  rows: UnansweredQuestionRow[];
  activeKey: string | null;
  disabled: boolean;
  fresh: ReadonlySet<string>;
  /** Row-key hashes skipped today. */
  skippedToday: ReadonlySet<string>;
  /** Row-key hashes the person opened today. */
  seenToday: ReadonlySet<string>;
  draftCounts: Record<string, number>;
  sameQuestionCounts: Record<string, number>;
  /** One row's measured height, so the budget uses the real list unit. */
  onRowHeight?(height: number): void;
  hostId: string;
  t: Translate;
  tokens: ExtendedThemeTokens;
  titleFor(row: UnansweredQuestionRow): string;
  pick(row: UnansweredQuestionRow): void;
  /** The narrow layout keeps a couple of rows visible under the card. */
  compact?: boolean;
  /** Height the list keeps for itself; it comes out of the same budget as the card. */
  listFloor?: number;
  /** Height the list may take; about three rows, so a long queue leaves the card its room. */
  listCap?: number;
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

  // The list may fill up to 40% of the window, but it yields to the open card: with
  // flexShrink 0 the card area was squeezed until the question scroll collapsed. A wide
  // window now keeps the narrow layout's floor as well: once three rows are waiting the
  // list holds about three rows and scrolls inside, instead of shrinking to one. A short
  // queue keeps its content height, so nothing moves when only a row or two wait.
  const listFloor = floor ?? (compact || rows.length >= 3 ? Math.min(132, Math.round(height * 0.16)) : 0);
  const listMax = listCap !== undefined && listCap > 0 ? Math.min(Math.floor(height * 0.4), listCap) : Math.floor(height * 0.4);
  return <ScrollView ref={listRef} testID="answer-queue-list" style={{ flexGrow: 0, flexShrink: 1, maxHeight: listMax, ...(listFloor > 0 ? { minHeight: listFloor } : {}) }}
    keyboardShouldPersistTaps="handled" scrollEventThrottle={16}
    onScroll={event => { viewport.current.offset = event.nativeEvent.contentOffset.y; }}
    onLayout={event => {
      viewport.current.height = event.nativeEvent.layout.height;
      revealActive();
    }}>
    {rows.map(row => {
      const key = rowKey(row);
      const hash = answerQueueTriageHash(key);
      return <QueueRow key={key} row={row} title={titleFor(row)} hostId={hostId} selected={key === activeKey} fresh={fresh.has(key)}
        skipped={skippedToday.has(hash)} seen={seenToday.has(hash) && !skippedToday.has(hash)}
        optionPreview={optionPreviews.get(key) ?? null} draftCount={draftCounts[key]} sameQuestionCount={sameQuestionCounts[key]}
        disabled={disabled} now={now} tokens={tokens} t={t} onPress={() => pick(row)}
        onLayout={event => {
          positions.current.set(key, event.nativeEvent.layout);
          onRowHeight?.(event.nativeEvent.layout.height);
          if (key === activeKey) revealActive();
        }} />;
    })}
  </ScrollView>;
}

function QueueRow({ row, title, hostId, selected, fresh, skipped, seen, optionPreview, disabled, draftCount, sameQuestionCount, now, t, tokens, onPress, onLayout }: {
  row: UnansweredQuestionRow;
  title: string;
  hostId: string;
  selected: boolean;
  fresh: boolean;
  /** The person skipped this row today; it says so and waits at the tail. */
  skipped: boolean;
  /** The person opened this row today without answering it. */
  seen: boolean;
  optionPreview: string | null;
  disabled: boolean;
  draftCount: number | undefined;
  sameQuestionCount: number | undefined;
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
  // keeps the title and the wait time above. The same-question mark sits after the preview
  // for the same reason: a narrow row loses the mark before it loses the preview.
  const sameQuestionMark = sameQuestionCount === undefined ? null
    : t("answerQueue.sameQuestionRow", { count: sameQuestionCount });
  const detailLine = [detail, optionPreview, sameQuestionMark].filter(Boolean).join(" · ");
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
    accessibilityLabel={[skipped ? t("answerQueue.skipped") : null, seen ? t("answerQueue.seen") : null,
      title, summary, detailLine].filter(Boolean).join(", ")}
    disabled={disabled} onPress={onPress} onLayout={onLayout}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({ ...touch, paddingVertical: 4, borderRadius: 8,
      backgroundColor: pressed ? tokens.surface2 : selected ? tokens.accentBg : hovered ? tokens.surface1 : undefined })}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
      {fresh ? <View testID="answer-queue-new-dot" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ width: 6, height: 6, borderRadius: 3, flexShrink: 0, backgroundColor: tokens.accent }} />
        : seen ? <View testID="answer-queue-seen-dot" accessibilityLabel={t("answerQueue.seen")}
          style={{ width: 6, height: 6, borderRadius: 3, borderWidth: 1, flexShrink: 0, borderColor: tokens.foregroundMuted }} />
        : null}
      <AgentConversationIcon agentId={row.agentId} />
      <Text style={{ color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi, flex: 1, minWidth: 0,
        fontWeight: selected ? "700" : "400" }} numberOfLines={1}>{title}</Text>
      {skipped ? <Text testID="answer-queue-row-skipped" style={{ ...muted, flexShrink: 0 }} numberOfLines={1}>
        {t("answerQueue.skipped")}
      </Text> : null}
      {draftMark === null
        // Without a mark the row keeps its one summary. With one, only the mark may shrink,
        // so a narrow row truncates "Draft · 2/3" before it can drop the count or the wait.
        // Both separators ride on the fixed segments around the mark: a separator inside
        // the shrinking text is what once printed "·Draft · 2/3· 2h".
        ? <Text style={{ ...muted, flexShrink: 0 }} numberOfLines={1}>{summary}</Text>
        : <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 1, minWidth: 0 }}>
          <Text style={{ ...muted, flexShrink: 0 }} numberOfLines={1}>{`${count} · `}</Text>
          <Text style={{ ...muted, flexShrink: 1, minWidth: 0 }} numberOfLines={1}>{draftMark}</Text>
          <Text style={{ ...muted, flexShrink: 0 }} numberOfLines={1}>{` · ${[wait, stopWord].filter(Boolean).join(" · ")}`}</Text>
        </View>}
    </View>
    {detailLine ? <Text testID="answer-queue-row-detail" style={muted} numberOfLines={1}>{detailLine}</Text> : null}
  </Pressable>;
}

type CardLoad =
  | { status: "loading" | "error" }
  | { status: "ready"; row: UnansweredQuestionRow; reply: QueueReply; handle: PaseoAgentHandle };

type AgentBlock = "archived" | "running" | null;

function QueueCard({ row, title, tokens, compact, hostId, openAgent, agents, advance, onReady, onStatus, skip, skipDisabled, focusOptionsOnOpen, missingFromScan, prerequisiteBar, onPickPrerequisite, cardFloor: floor, scrollFloor, onMeasured }: {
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
  /** The prerequisite order or its picker, drawn above the card title. */
  prerequisiteBar?: React.ReactNode;
  /** Opens the picker for "answer another question first"; absent when none qualifies. */
  onPickPrerequisite?(): void;
  /** Height the card area keeps; it comes out of the shared budget. */
  cardFloor?: number;
  /** Height the card's question scroll keeps so the stem line never collapses. */
  scrollFloor?: number;
  /** Reports the footer and Skip heights back to the column's budget. */
  onMeasured?(patch: Partial<AnswerQueueMetrics>): void;
}) {
  const { t } = useTranslation(messages);
  const { height: windowHeight } = useWindowDimensions();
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
          : await readQueueReply(handle, true, row.askedAt);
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
        const fresh = await readQueueReply(load.handle, supported, row.askedAt);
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
      fresh = await readQueueReply(handle, true, row.askedAt);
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

  // The title, the stopped warning and the decision lines scroll with the question. Only
  // the footer and Skip are fixed, so the Send button sits at the card's bottom edge no
  // matter how many hint lines the card has above its question.
  const cardFloor = floor ?? 0;
  const header = <>
    {prerequisiteBar}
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
  </>;
  return <View testID="answer-queue-active" style={{ flex: 1, minHeight: cardFloor, gap: 8 }}>
    {sent ? <>
      {header}
      <Text testID="answer-queue-receipt" accessibilityLiveRegion="polite" style={body}>{t("answerQueue.sent", { title })}</Text>
    </>
      : ready ? <>
        <OptionCard agentId={agentId} openAgent={openAgent} at={askedAt} compact={compact} tokens={tokens} surface="queue"
          queue={{ title, send, blocked, queueing, pendingPermission, isCurrent, focusOptionsOnOpen, stopped: stop !== null, scrollFloor,
            header, onFooterLayout: height => onMeasured?.({ footerPx: height }) }} />
        {!queued && checkFailed ? <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
          <Text accessibilityRole="alert" style={body}>{t("answerQueue.checkFailed")}</Text>
          <Pressable testID="answer-queue-retry" accessibilityRole="button" onPress={() => setCheckAttempt(value => value + 1)} style={touch}><Text style={body}>{t("myMessages.retry")}</Text></Pressable>
        </View> : null}
      </>
      : load.status !== "error" ? <>
        {header}
        <Text style={body}>{t("answerQueue.loadingCard")}</Text>
      </>
      : <>
        {header}
        <Text accessibilityRole="alert" style={body}>{t("answerQueue.checkFailed")}</Text>
        <Pressable testID="answer-queue-retry" accessibilityRole="button" onPress={() => setAttempt(value => value + 1)} style={touch}><Text style={body}>{t("myMessages.retry")}</Text></Pressable>
      </>}
    {!sent ? <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
      <Pressable testID="answer-queue-skip" accessibilityRole="button" disabled={skipDisabled}
        accessibilityState={{ disabled: skipDisabled }} onPress={skip}
        onLayout={event => onMeasured?.({ skipPx: event.nativeEvent.layout.height })}
        style={{ ...touch, alignSelf: "flex-start", flexShrink: 0 }}>
        <Text style={{ ...body, color: tokens.foregroundMuted }}>{t("answerQueue.skip")}</Text>
      </Pressable>
      {onPickPrerequisite ? <Pressable testID="answer-queue-prerequisite-pick" accessibilityRole="button"
        onPress={onPickPrerequisite} style={{ ...touch, alignSelf: "flex-start", flexShrink: 0 }}>
        <Text style={{ ...body, color: tokens.accent }}>{t("answerQueue.prerequisitePick")}</Text>
      </Pressable> : null}
    </View> : null}
  </View>;
}
