import React, { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, ScrollView, Text, View, useWindowDimensions, type TextInput as NativeTextInput, type ViewStyle } from "react-native";
import * as pluginClient from "@getpaseo/plugin/client";
import { useAgent, useTranslation } from "@getpaseo/plugin/client";
import { Markdown, Modal, TextInput, copyText } from "@getpaseo/plugin/client/ui";
import { messages } from "../messages";
import { answerCardHiddenWhileAgentRuns } from "../answer-pill";
import { useAnswerQueueSupport } from "../host-answer-queue";
import { checkStuckLiveSend, closeAnswerFollowup, composerQueueAgent, latestAssistantReplyAt, noteComposerAnswerStatus, openAnswerFollowup, recheckUnconfirmedQueuedAnswer, releaseStuckLiveSend, resendStuckLiveSend, sendRephraseRequest, startAnswerFollowupHold, updateAnswerFollowupNote, useAnswerFollowupAvailable, useLatestAssistantReplyAt, withdrawQueuedAnswer } from "../option-session";
import { answerFollowupText } from "../option-session";
import { readAnswerFollowup } from "../../shared/answer-followup";
import { answerFollowupNotes, resumeAnswerDraft, initializeAnswerState, answeredQuestionCount, unansweredQuestionNumbers, answerIndex, answerText, choose, clearChoice, confirmCustom, customLetterFor, dismiss, getOptionSessionAt, getOptionSession, hasNewerAnswerCard, markCardIntroSeen, missingQuestion, moveCursor, openCustom, overLimitQuestions, partialAnswerText, reuseOptionAnswer, sendAnswer, sendHeldAnswer, sendPartialAnswer, cancelSendHold, sendHoldRemaining, sendReview, setActiveQuestion, setCustomDraft, setNote, startPartialSendHold, startSendHold, toggleMulti, trimToLimit, useOptionSession, useFollowupRevision, canFollowUpOnAnswer, SEND_HOLD_MS } from "../option-session";
import type { GuardedOptionSender, OptionSession } from "../option-session";
import { customAnswerLetter } from "../option-custom-answer";
import { areEnhancerPreferencesReady, getEnhancerPreferences, notificationLanguageFor, updateEnhancerPreferences, useEnhancerPreferences, useEnhancerPreferencesError } from "../preferences";
import { previewAsked, TURN_COMMAND_PREVIEW, TURN_FILE_PREVIEW, useCardContext, useTurnTps } from "../answer-context";
import { turnDetailsSummary, turnFileCounts } from "../turn-details";
import { formatTokenCount } from "../turn-tps";
import { useLastDecisions } from "../last-decision";
import { useProjectRoot } from "../project-root";
import { mapRecalledLetters, normalizeRecallText } from "../../shared/decision-recall";
import { pinnedOptionKey } from "../../shared/pinned-option";
import { useDecisionsForAgent } from "../decisions-for-agent";
import { ConversationDecisions } from "./conversation-decisions";
import { ProjectDecisions } from "./project-decisions";
import { LastDecisionHint } from "./last-decision-hint";
import { answerCardText, choiceLetters, questionNumber } from "../option-questions";
import { ANSWER_QUESTION_COPY_MAX_LENGTH, ANSWER_QUESTION_COPY_STATUS_MS, answerQuestionCopyText } from "../answer-question-copy";
import { answerCardStemParts, splitOptionExplanation, type OptionQuestion, type OptionQuestionDisplayPart, type OptionQuestionDisplayText } from "../../shared/option-questions";
import { waitAge, waitIsLong } from "../answer-wait";
import { lastActivityTime, observeAnswerReceipt } from "../answer-receipt";
import { withAlpha } from "./theme-tokens";
import { optionCardSurfaces } from "./option-card-surfaces";
import { optionShortName } from "../option-short-name";
import { cardMarkdown, InlineCardMarkdown, plainCardMarkdown } from "./inline-card-markdown";
import { AnswerCardPendingPermission, LiveAnswerCardPendingPermission, type PendingCardPermission } from "./answer-card-pending-permission";
import { CardTextBlock } from "./card-text-block";
import { CardStemMarkdown } from "./card-stem-markdown";
import type { ExtendedThemeTokens } from "./theme-tokens";
import { isTextEditor, isVisibleFocusSurface } from "./web-focus";

// The answer card only reads the draft and inserts text for saved replies.
// Sending never goes through the composer.
interface Composer {
  readonly prompt: string;
  readonly selection?: { readonly start: number };
  insertText(text: string): void;
  /** Puts the cursor in the conversation's composer; the host opens the tab when needed. */
  focus?(): Promise<void> | void;
}
const useComposers = (pluginClient as unknown as { useComposers?: (selector: { agentId: string }) => readonly Composer[] }).useComposers;

/** Two reads of the same agent are equal while its status and last activity stay put. */
function sameAgentActivity(
  left: { status: string | null; lastActivityAt: string | null } | null,
  right: { status: string | null; lastActivityAt: string | null } | null,
): boolean {
  return left?.status === right?.status && left?.lastActivityAt === right?.lastActivityAt;
}

const pendingSendFocusAgents = new Map<string, number>();
const focusCardKey = (agentId: string, at: number) => `${agentId}\u0000${at}`;
// After inserting a saved reply or completing a send, the cursor belongs in the
// conversation composer. Opening a card is unchanged: it still focuses its options.
// A host composer without focus() (or a rejecting focus) simply leaves focus where it is.
function focusComposer(composer: Composer | undefined): void {
  try {
    const result = composer?.focus?.();
    if (result && typeof (result as Promise<void>).catch === "function") {
      (result as Promise<void>).catch(() => {});
    }
  } catch {
    // No composer focus must never break inserting a reply or completing a send.
  }
}
function onCardControl(rootNode: { querySelector?: (selector: string) => unknown } | null, active: { getAttribute?: (name: string) => string | null } | null): boolean {
  if (!active) return false;
  const id = active.getAttribute?.("data-testid") ?? "";
  if (!id) return false;
  if (id === "composer") return false;
  return !!rootNode?.querySelector?.(`[data-testid="${id}"]`);
}
function focusComposerIfStillOnCard(rootNode: { querySelector?: (selector: string) => unknown } | null, composer: Composer | undefined): boolean {
  const doc = (globalThis as { document?: { activeElement?: HTMLElement | null; body?: HTMLElement | null } }).document;
  const active = doc?.activeElement ?? null;
  const activeId = active?.getAttribute?.("data-testid") ?? "";
  if (activeId === "composer") return false;
  const onBody = !active || active === doc?.body || (active as { tagName?: string }).tagName === "BODY";
  if (doc && active && !onBody && !onCardControl(rootNode, active)) return false;
  focusComposer(composer);
  return true;
}
/** Same cap and one-line rule as the note suffix the message carries. */
const NOTE_MAX_LENGTH = 200;
/** The reply a viewer was opened on. A replacement at the same turn is a new viewer. */
type ReplyViewerState = { card: string; reply: OptionSession["set"]; batch: number };
// A host modal can live in a portal while its key events still bubble through the
// card's ancestors. Those ancestors ask this before applying queue or tab shortcuts.
// It covers both read-only card overlays: the reply viewer and the turn details panel.
let openCardOverlays = 0;
export function cardOverlayIsOpen(): boolean { return openCardOverlays > 0; }

// The host opens a composer pill in a popover capped at 440 px (host `PluginPopoverSurface`).
// Its body pads 12 px a side and the scroll content adds 4 px top and bottom, so the card may
// use 408 px. A short window is clamped by the host to `windowHeight - 16` before that padding
// is removed (`menu-overlay.tsx:122-129` in the older hosts this layout was checked against).
export function popoverCardMaxHeight(windowHeight: number): number {
  // Below roughly 117 px the footer itself no longer fits; such a window is not supported.
  if (!Number.isFinite(windowHeight)) return 408;
  return Math.min(408, Math.max(0, windowHeight - 16 - 32));
}

// The question scroller paints a 24px fade over its bottom edge, and scrollRowIntoView
// keeps a revealed row 4px past that fade. A restatement send control that is the last
// row needs the same room below it, or the fade still covers its lower edge at the end.
const RESTATEMENT_SEND_CLEARANCE = 24 + 4;
const restatementSendClearanceStyle = { paddingBottom: RESTATEMENT_SEND_CLEARANCE };

// The host sheet can grow to 80% of the window. Leave room for its handle, title,
// content padding and bottom safe area, and keep the card bounded on tall windows.
export function compactCardMaxHeight(windowHeight: number): number {
  if (!Number.isFinite(windowHeight)) return 408;
  return Math.min(600, Math.max(0, Math.floor(windowHeight * 0.8) - 112));
}

/**
 * Question labels for the compact unanswered line. A consecutive run of three or more
 * becomes one range (`Q2–Q6`); anything else stays a short list. More than two pieces
 * fall back to a count in the caller, so a narrow footer never truncates an ID.
 */
function unansweredQuestionRanges(numbers: readonly number[]): string[] {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let start = 0; start < sorted.length;) {
    let end = start;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end += 1;
    if (end - start + 1 >= 3) parts.push(`Q${sorted[start]}–Q${sorted[end]}`);
    else for (let index = start; index <= end; index += 1) parts.push(`Q${sorted[index]}`);
    start = end + 1;
  }
  return parts;
}

/**
 * The Recommended badge sits on a tinted accent background. On dark themes the
 * accent itself falls below 4.5:1 against that tint, so the badge uses the host
 * foreground there. Light themes keep the accent exactly as before.
 */
export function recommendedBadgeColor(tokens: ExtendedThemeTokens): string {
  return tokens.isDark ? tokens.foreground : tokens.accent;
}

/**
 * Scroll a row into the card's own question viewport. The host conversation
 * scroller is never touched.
 */
function scrollRowIntoView(node: HTMLElement | null, scrollerId = "option-question-scroll"): void {
  if (!node) return;
  const scroller = node.closest?.(`[data-testid="${scrollerId}"]`) as HTMLElement | null;
  if (!scroller || typeof scroller.getBoundingClientRect !== "function" || typeof node.getBoundingClientRect !== "function") return;
  const row = node.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  let next = scroller.scrollTop;
  // Keep the row clear of the 24 px bottom fade, not merely inside the viewport.
  const fadeInset = 24;
  if (row.top < view.top + fadeInset) next -= view.top + fadeInset - row.top + 4;
  else if (row.bottom > view.bottom - fadeInset) next += row.bottom - (view.bottom - fadeInset) + 4;
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  if (next !== scroller.scrollTop) scroller.scrollTop = Math.max(0, Math.min(next, max));
}

/** True when the row already sits inside the scroller's viewport, clear of the 24 px fade. */
function rowFitsScrollViewport(node: HTMLElement | null, scroller: HTMLElement | null): boolean {
  if (!node || !scroller) return false;
  if (typeof node.getBoundingClientRect !== "function" || typeof scroller.getBoundingClientRect !== "function") return false;
  const row = node.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const fadeInset = 24;
  return row.top >= view.top + fadeInset && row.bottom <= view.bottom - fadeInset;
}

/**
 * Whether the card's "Options below" link is still needed for the first option row,
 * or null when the geometry cannot be measured. The link is only needed while the row is
 * below the reading area or not fully above the bottom 24 px fade. Unlike
 * `rowFitsScrollViewport`, the top only has to be inside the viewport: `scrollRowToTop`
 * leaves the row 8 px below the top edge, so a 24 px top inset would keep the link visible
 * after the reader has already jumped to the option. A row scrolled above the viewport is
 * already in the options area, so it does not ask for the link either. A question area
 * with no scroll range paints no fade, so its last row at the bottom edge is visible.
 */
function optionsBelowNeeded(row: HTMLElement | null, scroller: HTMLElement | null): boolean | null {
  if (!row || !scroller) return null;
  if (typeof row.getBoundingClientRect !== "function" || typeof scroller.getBoundingClientRect !== "function") return null;
  const r = row.getBoundingClientRect();
  const v = scroller.getBoundingClientRect();
  const fadeInset = 24;
  if (r.bottom <= v.top) return false;
  if (r.top < v.top) return false;
  const canScroll = typeof scroller.scrollHeight === "number" && typeof scroller.clientHeight === "number"
    ? scroller.scrollHeight > scroller.clientHeight + 1 : true;
  return r.bottom > v.bottom - (canScroll ? fadeInset : 0);
}

/**
 * True when the scroll area at its own top shows this row whole. The fade only matters for
 * a row it would clip, so this test uses the plain bounds: a stem that fits the area from
 * the card top keeps the card there, which is what leaves the decided lines and the
 * context above it in the same frame. The card moves down only when the stem would not be
 * shown at all.
 */
function rowShownFromTop(node: HTMLElement | null, scroller: HTMLElement | null): boolean {
  if (!node || !scroller) return false;
  if (typeof node.getBoundingClientRect !== "function" || typeof scroller.getBoundingClientRect !== "function") return false;
  const rect = node.getBoundingClientRect();
  const offset = scroller.scrollTop + rect.top - scroller.getBoundingClientRect().top;
  const height = typeof rect.height === "number" ? rect.height : rect.bottom - rect.top;
  return offset >= 0 && offset + height <= scroller.clientHeight;
}

/** Put the first option's row at the top of the queue card's own scroll area. */
function scrollRowToTop(node: HTMLElement | null, scrollerId: string): void {
  if (!node) return;
  const scroller = node.closest?.(`[data-testid="${scrollerId}"]`) as HTMLElement | null;
  if (!scroller || typeof scroller.getBoundingClientRect !== "function" || typeof node.getBoundingClientRect !== "function") return;
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const next = scroller.scrollTop + node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8;
  scroller.scrollTop = Math.max(0, Math.min(next, max));
}

/**
 * Put the stem in the reading area with the least movement that shows it whole. A stem the
 * bottom edge cuts and a stem entirely below the area both move to the same minimal offset:
 * the stem's bottom edge plus the margin at the area's bottom, so the decided lines and the
 * context above it stay in the same frame whenever they fit. Only a stem taller than the
 * area aligns with its top, because no offset can show it whole. `scrollRowToTop` scrolls
 * further than this rule allows.
 */
function revealStemIn(scroller: HTMLElement, stem: HTMLElement): void {
  const rect = stem.getBoundingClientRect();
  const top = scroller.scrollTop + rect.top - scroller.getBoundingClientRect().top;
  const height = typeof rect.height === "number" ? rect.height : rect.bottom - rect.top;
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const edge = 8;
  // A stem as tall as the reading area leaves no room for the edge; keeping the margin
  // would cut its top line, so the stem's own top becomes the least movement.
  const margin = scroller.clientHeight - height >= edge ? edge : 0;
  const target = height > scroller.clientHeight
    ? top
    : Math.max(0, top + height + margin - scroller.clientHeight);
  scroller.scrollTop = Math.max(0, Math.min(target, max));
}

function isInlineLink(target: Element | undefined): boolean {
  return target?.closest?.('[role="link"]')?.getAttribute?.("role") === "link";
}

/**
 * Keep the control that was just pressed at the same offset from the card scroll area's
 * top after a collapse changes the height above it. `before` and `after` are offsets from
 * that top edge. The result never leaves the scrollable range; a bound that is missing or
 * not finite means no known limit, not "scroll to the top".
 */
export function keptScrollTop(scrollTop: number, before: number, after: number, maxScrollTop: number): number {
  if (!Number.isFinite(scrollTop) || !Number.isFinite(before) || !Number.isFinite(after)) return scrollTop;
  const limit = Number.isFinite(maxScrollTop) && maxScrollTop > 0 ? maxScrollTop : Number.POSITIVE_INFINITY;
  return Math.max(0, Math.min(scrollTop + (after - before), limit));
}

/**
 * An option's first line is its title; the rest of that first block and every following
 * markdown block are its explanation. The row and the titles-only switch both read this,
 * so "this option has an explanation" means the same thing in both places. The split lives
 * in shared/ so the same-question identity reads the same boundary the card draws.
 */
/** True when any option on this question has an explanation under its title line. */
export function questionHasOptionDetails(question: OptionQuestion, display: OptionQuestionDisplayText | undefined): boolean {
  return question.options.some(option => splitOptionExplanation(option, display).explanation.length > 0);
}

export function OptionCard({ agentId, at, tokens, surface = "timeline", compact = false, queue, takeDockOpenFocus, onDock, onClose, newerQuestion, keptEditable = false, serverId, openAgent }: {
  agentId: string;
  serverId?: string;
  openAgent?(): void;
  at: number;
  tokens: ExtendedThemeTokens;
  surface?: "timeline" | "popover" | "dock" | "queue";
  compact?: boolean;
  takeDockOpenFocus?(): boolean;
  onDock?(): void;
  onClose?(): void;
  newerQuestion?: React.ReactNode;
  keptEditable?: boolean;
  queue?: { title: string; send: GuardedOptionSender; blocked: "running" | "archived" | null; queueing: boolean;
    pendingPermission?: PendingCardPermission | null; isCurrent(): boolean; focusOptionsOnOpen?: boolean;
    /** Height the question scroll keeps so one stem line never collapses. */
    scrollFloor?: number;
    /** Title and stopped warning drawn at the top of the question scroll. */
    header?: React.ReactNode;
    /** Reports the fixed footer height to the queue column's budget. */
    onFooterLayout?(heightPx: number): void;
    /** The host reported `error` or `closed` for this agent at the last read. */
    stopped?: boolean };
}) {
  const { t, locale } = useTranslation(messages);
  const preferences = useEnhancerPreferences();
  const storageError = useEnhancerPreferencesError();
  const composers = useComposers ? useComposers({ agentId }) : [];
  const composer = composers[0];
  const latestComposer = useRef(composer);
  latestComposer.current = composer;
  const session = useOptionSession(agentId, at);
  // The newest reply changes when prose arrives without a new card. This card keeps an
  // older editable question in the popover, so it must redraw then: a pending "Yes, close"
  // belongs to the reply and question set that was newest when it opened.
  const latestReplyAt = useLatestAssistantReplyAt(agentId);
  const context = useCardContext(agentId, at);
  const turnTps = useTurnTps(agentId, at);
  useEffect(() => { if (session && !session.readOnly) initializeAnswerState(agentId, at); }, [agentId, at, !!session, session?.readOnly]);
  const agentActivity = useAgent(agentId, agent => ({ status: agent.status ?? null, lastActivityAt: agent.lastActivityAt ?? null }), sameAgentActivity);
  const status = agentActivity?.status ?? null;
  const followupRevision = useFollowupRevision(agentId, at);
  const postSend = session?.postSend;
  // Always call the hook. A mounted card can gain a queue; skipping the hook then
  // shifts every later hook and the card throws while drawing.
  const queuedFollowup = useAnswerFollowupAvailable(agentId, queue ? -1 : at, status);
  const followupAvailable = queue ? queuedFollowup : canFollowUpOnAnswer(agentId, at, status) || followupRevision < 0;
  const followupEnded = !queue && (session?.sendState === "sent" || !!postSend) && !followupAvailable;
  const queueSupported = useAnswerQueueSupport(!queue && status === "running" ? composerQueueAgent(agentId) : null, status === "running");
  const queueing = queue ? queue.queueing : status === "running" && queueSupported;
  const runningBlocked = !queue && status === "running" && !queueing;
  useEffect(() => { if (!queue) noteComposerAnswerStatus(agentId, status); }, [agentId, status, !!queue]);
  const [openDecisionsCard, setOpenDecisionsCard] = useState<string | null>(null);
  const [openProjectDecisionsCard, setOpenProjectDecisionsCard] = useState<string | null>(null);
  const [openReplyCard, setOpenReplyCard] = useState<ReplyViewerState | null>(null);
  const [openTurnDetails, setOpenTurnDetails] = useState<string | null>(null);
  const [turnFilesExpanded, setTurnFilesExpanded] = useState(false);
  const [turnCommandsExpanded, setTurnCommandsExpanded] = useState(false);
  const [turnCopyFailed, setTurnCopyFailed] = useState(false);
  // "Copy this question" belongs to one card and one question; a switch starts it clean.
  const [questionCopy, setQuestionCopy] = useState<{ key: string; status: "copied" | "failed" | "tooLong" } | null>(null);

  // A copy receipt belongs to the reader's action, not to the pointer. The click itself
  // blurs the button and the pointer usually leaves it; neither may erase the message.
  // Keep the receipt for a bounded window, and let the next press replace it. "Question
  // too long to copy" is a receipt too: it clears itself so the action comes back.
  useEffect(() => {
    if (!questionCopy) return;
    const { key, status } = questionCopy;
    const timer = setTimeout(() => {
      setQuestionCopy(current => current?.key === key && current.status === status ? null : current);
    }, ANSWER_QUESTION_COPY_STATUS_MS);
    return () => clearTimeout(timer);
  }, [questionCopy]);
  const replyViewer = useRef<ReplyViewerState | null>(null);
  const replyBatch = useRef(0);
  const replyFocusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turnEntry = useRef<HTMLElement | null>(null);
  const turnFocusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [openQuestionPicker, setOpenQuestionPicker] = useState<string | null>(null);
  const [reviewExpanded, setReviewExpanded] = useState<string | null>(null);
  // The send warning for a card that holds more letters than the question's own cap.
  // `warn` offers "remove the extras" and "send anyway"; `confirm` is the second press
  // that actually sends the over-cap run. `kind` remembers which action was attempted.
  const [limitConfirm, setLimitConfirm] = useState<{ key: string; step: "warn" | "confirm"; kind: "send" | "partial" } | null>(null);
  // A stopped agent asks once before an answer leaves from the queue card. The prompt is the
  // only way through: pressing Send again does not dispatch, so the first press can never be
  // mistaken for the confirmation.
  const [stoppedConfirm, setStoppedConfirm] = useState<{ key: string; kind: "send" | "partial" } | null>(null);
  const [openSendError, setOpenSendError] = useState<OptionSession["sendError"]>();
  // The card, the question and the reply the reader asked to dismiss; "Not options" asks once
  // in place before a second press closes the card for good. The question-set object and the
  // newest-reply marker pin the confirmation to what was on screen when it opened: a replaced
  // set or a newer reply must not inherit an armed "Yes, close".
  const [dismissConfirm, setDismissConfirm] = useState<{ key: string; index: number; set: OptionSession["set"]; latestReply: number | null } | null>(null);
  // A queue card stays on screen while its agent runs. Hosts that can queue an answer
  // keep the card; older hosts show the waiting reason instead of dropping it.
  // Only the open popover can keep an earlier editable card after the latest reply changes.
  // A pending queued answer stays reachable so it can be withdrawn.
  const isReachable = (current: OptionSession) => current.resumed || !!getOptionSession(agentId, at)
    || (surface === "popover" && keptEditable && !current.readOnly && !current.dismissed
      && !current.superseded && current.followupStatus !== "ended" && current.sendState !== "sent");
  const cardVisible = !!session && session.at === at && !session.dismissed && !session.superseded
    && isReachable(session)
    && (!!queue || !!postSend || !answerCardHiddenWhileAgentRuns(session, status, queueSupported));
  const restoredQueue = session?.sendState === "queued" && session.restoredSendCheck === true;
  useEffect(() => {
    if (cardVisible) recheckUnconfirmedQueuedAnswer(agentId, at);
  }, [agentId, at, cardVisible, restoredQueue]);
  // The project identity is the conversation's repository root: every worktree of one git
  // repository is one project, so a decision made in the checkout or on another branch is
  // offered here too. A plain folder, or a host that cannot name the workspace, keeps the
  // agent's `cwd`, which is what this line used to be. A conversation with neither never asks.
  const project = useProjectRoot(agentId);
  // Both grey lines come from one read: this conversation's decisions, and (when the project
  // and the questions are known) what this project decided in other conversations.
  const conversationDecisions = useDecisionsForAgent(
    cardVisible ? agentId : null,
    at,
    agentActivity?.lastActivityAt ?? null,
    project,
    session?.set.questions ?? null,
  );
  const showContext = context !== null && preferences.showAnswerContext !== false;
  // The two decision lines have their own gate. The Answer queue can draw a card without the
  // cached context block, and a decision is a fact about the ledger, not part of the asked or
  // turn line; a conversation card keeps the old rule, so a card without context shows exactly
  // what it showed before. The narrow queue sheet keeps one line: the project line needs the
  // wide queue or a conversation card.
  const showDecisionLines = queue ? preferences.showAnswerContext !== false : showContext;
  const showProjectLine = showDecisionLines && !(queue && compact);
  // The viewer follows the stored reply text alone. The Answer queue can show a card
  // without a cached context block, and hiding the context lines must not hide the entry.
  const replyAvailable = (session?.replyText ?? "").trim().length > 0;
  // The queue screen keeps its own footer and header; the conversation line belongs to the card.
  const showConversationDecisions = cardVisible && showDecisionLines
    && conversationDecisions !== null && conversationDecisions.decisions.length > 0;
  // "This project" sits under "Decided here" and takes the same switch. Its first version has
  // no setting of its own, and it never depends on the "Last time" switch.
  const relatedDecisions = conversationDecisions?.related ?? [];
  const relatedTotal = conversationDecisions?.relatedTotal ?? relatedDecisions.length;
  const showProjectDecisions = cardVisible && showProjectLine && relatedDecisions.length > 0;
  const cardKey = focusCardKey(agentId, at);
  const replyIdentity = session?.set ?? null;
  replyViewer.current = openReplyCard;
  const decisionsOpen = showConversationDecisions && openDecisionsCard === cardKey;
  const projectDecisionsOpen = showProjectDecisions && openProjectDecisionsCard === cardKey;
  const replyOpen = openReplyCard !== null && openReplyCard.card === cardKey && openReplyCard.reply === replyIdentity;
  // Do not carry an open modal across cards, let it reopen after its toggle disappears,
  // or keep it showing when the same turn publishes a different reply.
  if (openDecisionsCard !== null && !decisionsOpen) setOpenDecisionsCard(null);
  if (openProjectDecisionsCard !== null && !projectDecisionsOpen) setOpenProjectDecisionsCard(null);
  if (openReplyCard !== null && (!cardVisible || !replyAvailable || !replyOpen)) {
    if (replyFocusTimer.current !== null) { clearTimeout(replyFocusTimer.current); replyFocusTimer.current = null; }
    setOpenReplyCard(null);
  }
  if (openQuestionPicker !== null && (!cardVisible || openQuestionPicker !== cardKey)) setOpenQuestionPicker(null);
  // The turn line exists whenever the scan proved at least one fact. This check runs
  // before the card's early return so a card that disappears also closes its panel.
  // The turn line exists whenever the scan proved at least one fact, and the panel also
  // opens for a machine-envelope turn that has a speed reading but no context block.
  const contextTurnLineAvailable = context !== null && (context.toolCalls > 0 || context.files !== null || context.plan !== null);
  const turnLineAvailable = contextTurnLineAvailable || (context === null && turnTps !== null);
  const turnOpen = cardVisible && openTurnDetails === cardKey && turnLineAvailable;
  if (openTurnDetails !== null && !turnOpen) {
    setOpenTurnDetails(null);
    setTurnFilesExpanded(false);
    setTurnCommandsExpanded(false);
    if (turnCopyFailed) setTurnCopyFailed(false);
    if (turnFocusTimer.current !== null) { clearTimeout(turnFocusTimer.current); turnFocusTimer.current = null; }
  }
  // Ancestors cannot see this state; the queue asks this before its own shortcuts.
  // The two decision lists open in a host portal like the viewer and the turn panel, so an
  // open list must register too, or L, J and K act on the card behind it.
  // Kept above the card's early return so the hook order never depends on visibility.
  useEffect(() => {
    if (!replyOpen && !turnOpen && !decisionsOpen && !projectDecisionsOpen) return;
    openCardOverlays += 1;
    return () => { openCardOverlays -= 1; };
  }, [replyOpen, turnOpen, decisionsOpen, projectDecisionsOpen]);
  // The card feeds the shared receipt store while it is open; the composer pin keeps
  // feeding it after the send. The store owns the single timer, not this card.
  const showAnswerReceipt = preferences.showAnswerReceipt !== false;
  const receiptSession = postSend?.original ?? session;
  useEffect(() => {
    if (!showAnswerReceipt) return;
    observeAnswerReceipt({
      agentId, at,
      sendState: receiptSession?.sendState ?? "idle",
      sentAt: receiptSession?.sentAt,
      status,
      lastActivityAt: lastActivityTime(agentActivity?.lastActivityAt),
    });
  }, [agentId, at, showAnswerReceipt, receiptSession?.sendState, receiptSession?.sentAt, status, agentActivity?.lastActivityAt]);
  // One request per card open, carrying every question; a redraw reuses the cached answer.
  // `project` was read above, beside the conversation read.
  const previousDecisions = useLastDecisions(
    session && preferences.showLastDecision !== false && project
      ? {
        project,
        agentId,
        at,
        questions: session.set.questions.map(item => ({
          text: item.text,
          options: item.options.map(option => ({ letter: option.letter, text: option.text })),
        })),
      }
      : null,
  );

  const root = useRef<HTMLElement | null>(null);
  const measureOptionsBelowRef = useRef<(scrolled?: boolean) => void>(() => {});
  const cardMounted = useRef(true);
  useEffect(() => {
    cardMounted.current = true;
    return () => { cardMounted.current = false; };
  }, []);
  const replyEntry = useRef<HTMLElement | null>(null);
  const replyEntryReply = useRef<OptionSession["set"] | null>(null);
  const mountedFocusKey = useRef(focusCardKey(agentId, at));
  mountedFocusKey.current = focusCardKey(agentId, at);
  replyEntryReply.current = replyIdentity;
  const customInput = useRef<NativeTextInput | null>(null);
  const pendingCustomFocus = useRef(false);
  const customKeyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  const customKeyListener = useRef((event: KeyboardEvent) => customKeyHandler.current(event)).current;
  const setCustomInput = useCallback((node: NativeTextInput | null) => {
    const previous = customInput.current as unknown as HTMLElement | null;
    if (Platform.OS === "web") previous?.removeEventListener("keydown", customKeyListener);
    customInput.current = node;
    if (Platform.OS === "web") (node as unknown as HTMLElement | null)?.addEventListener("keydown", customKeyListener);
    if (node && pendingCustomFocus.current && typeof node.focus === "function") {
      pendingCustomFocus.current = false;
      if (Platform.OS === "web") (node as unknown as HTMLElement).focus({ preventScroll: true });
      else node.focus();
    }
  }, [customKeyListener]);
  const { width, height } = useWindowDimensions();
  const [viewed, setViewed] = useState<{ agentId: string; at: number; index: number } | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [noteEditing, setNoteEditing] = useState<string | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [resumeRetry, setResumeRetry] = useState(false);
  const [rephraseOpen, setRephraseOpen] = useState<string | null>(null);
  const [rephraseText, setRephraseText] = useState("");
  const [rephraseError, setRephraseError] = useState<"answerShape" | "send" | null>(null);
  const [rephraseBusy, setRephraseBusy] = useState(false);
  const [rephraseOldOpen, setRephraseOldOpen] = useState<string | null>(null);
  const [inputState, setInputState] = useState({ agentId, at, index: 0, height: 0, empty: false });
  const [now, setNow] = useState(() => Date.now());
  const fade = useRef(new Animated.Value(1)).current;
  const transition = useRef<{ index: number; height: number; old: HTMLElement | null; card: HTMLElement; scroller: HTMLElement | null; scrollTop: number; restore: () => void; readOnly: boolean } | null>(null);
  const activeTransition = useRef<(() => void) | null>(null);
  const readOnlyTransition = useRef<(() => void) | null>(null);
  const pendingSend = useRef<{ card: HTMLElement; old: HTMLElement | null; height: number; scroller: HTMLElement | null; scrollTop: number; stop: () => void } | null>(null);
  const pendingPreview = useRef<{ card: HTMLElement; height: number; scroller: HTMLElement | null; scrollTop: number; anchor: string; previousHeight: string; previousOverflow: string } | null>(null);
  const pendingResize = useRef<{ card: HTMLElement; row: HTMLElement; input: HTMLElement | null; opening: boolean; height: number; rowHeight: number; inputHeight: number; scroller: HTMLElement | null; scrollTop: number; anchor: string; previousHeight: string; previousOverflow: string } | null>(null);
  const scrollSpace = useRef<{ card: HTMLElement; scroller: HTMLElement; original: string; base: number; amount: number; stop: () => void; trim: () => void } | null>(null);
  // Popover layout: the question body scrolls inside the card, so the cue must follow both its
  // viewport and its content. The values live in a ref until a scroll or layout event arrives.
  const [popoverScrollCue, setPopoverScrollCue] = useState({ top: false, bottom: false });
  const popoverScrollMetrics = useRef({ viewport: 0, content: 0, offset: 0 });
  // The popover panel colour behind the card, with the card's own 2% overlay baked in. The scroll
  // fade must end on this opaque colour: fading to a translucent overlay leaves a visible edge.
  const [popoverBackdrop, setPopoverBackdrop] = useState<string | null>(null);
  // The link's state belongs to the open question. `slot` stays false until the first
  // option was actually below the fold: a short question never renders the link or its
  // height, so the stem starts at the top of the card. Once a long question has shown
  // the link, hiding it keeps the slot so the stem does not jump. `pinned` remembers a
  // hide caused by a reader scroll or click for this question; the dock opens inside a
  // resizing host panel, so only an unpinned hide from a later layout measurement drops
  // its slot: the panel's first read can catch it still growing and wrongly mark a short
  // question as needing the link. A new question resets the pin. Null means this
  // question has not been measured yet and draws the link as shown.
  const [optionsBelow, setOptionsBelow] = useState<{ key: string; set: unknown; visible: boolean; slot: boolean; pinned: boolean } | null>(null);
  const optionsBelowRef = useRef<{ key: string; set: unknown; visible: boolean; slot: boolean; pinned: boolean } | null>(null);
  // Distinguishes a hide caused by pressing the link from any other hide, so focus goes
  // to the first option after a click and to the question stem otherwise.
  const afterClickRef = useRef(false);
  const readOnlyNow = session?.readOnly === true || followupEnded;
  const waitsForAnswer = !!session && !postSend && !session.readOnly && session.answerAt === null && session.sendState !== "sending" && session.sendState !== "queued";
  // One slow tick keeps the waited time current while the card is unanswered. A held send
  // counts whole seconds; an answered card starts no timer at all.
  useEffect(() => {
    if (!waitsForAnswer && session?.holdUntil == null) return;
    const timer = setInterval(() => setNow(Date.now()), session?.holdUntil != null ? 500 : 60_000);
    (timer as unknown as { unref?: () => void }).unref?.();
    return () => clearInterval(timer);
  }, [agentId, at, session?.holdUntil, waitsForAnswer]);
  const focusOptionsOnOpen = surface === "popover" ? !readOnlyNow : cardVisible && (
    (surface === "queue" && queue?.focusOptionsOnOpen === true) || (surface === "dock" && !!takeDockOpenFocus)
  );
  // Wait for the new card's rows to commit before giving it the keyboard. A queue card also
  // resets its own scroll area to the top when it opens: the two context lines above the
  // question stay in view, and nothing here scrolls the card down to an option.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (surface === "queue" ? !cardVisible : !focusOptionsOnOpen) return;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const timer = setTimeout(() => {
      const card = root.current;
      if (!card) return;
      if (surface === "dock" && (!takeDockOpenFocus?.() || isTextEditor(card.ownerDocument?.activeElement))) return;
      if (surface === "queue" && !queue?.isCurrent()) return;
      if (surface !== "popover" && !isVisibleFocusSurface(card)) return;
      let queueScroller: HTMLElement | null = null;
      if (surface === "queue") {
        // A queue card opens at its own top: the context lines and the decided rows above
        // the question stay readable. Only a stem the area does not show whole moves, and it
        // moves the least distance that shows it: whether the bottom edge cuts it or it sits
        // entirely below the area, it rises just far enough for its bottom edge and margin,
        // so the decided lines above it share the frame whenever they fit.
        queueScroller = card.querySelector<HTMLElement>('[data-testid="answer-queue-card-scroll"]');
        if (queueScroller && typeof queueScroller.scrollTop === "number") queueScroller.scrollTop = 0;
        const revealStem = () => {
          const stem = card.querySelector<HTMLElement>('[data-testid="option-question-stem"]');
          if (queueScroller && stem && !rowShownFromTop(stem, queueScroller)) {
            revealStemIn(queueScroller, stem);
          }
        };
        revealStem();
        measureOptionsBelowRef.current();
        // The footer takes its height after the first pass, so settle twice: a stem the
        // taller area now shows from the top puts the card back at its top, which keeps the
        // context and the decided rows visible. `ours` is the scroll this effect last set;
        // any other value means the reader took over and no later pass moves it.
        let ours = queueScroller?.scrollTop ?? 0;
        const settle = () => {
          if (!queueScroller || queueScroller.scrollTop !== ours) return;
          const stem = card.querySelector<HTMLElement>('[data-testid="option-question-stem"]');
          if (stem && rowShownFromTop(stem, queueScroller)) queueScroller.scrollTop = 0;
          else revealStem();
          ours = queueScroller.scrollTop;
          measureOptionsBelowRef.current();
        };
        settleTimer = setTimeout(() => {
          settle();
          measureOptionsBelowRef.current();
          settleTimer = setTimeout(() => { settle(); measureOptionsBelowRef.current(); }, 400);
        }, 200);
        if (!focusOptionsOnOpen) return;
      }
      const current = getOptionSessionAt(agentId, at);
      if (!current || current.readOnly || current.sending || current.sendState === "sending" || current.holdUntil !== null) return;
      const options = current.set.questions[current.activeQuestion]?.options;
      const option = options?.find(option => option.recommended) ?? options?.[0];
      if (!option) return;
      const node = card.querySelector<HTMLElement>(`[data-testid="option-row-${option.letter}"]`);
      if (surface !== "popover" && (current.sendState === "queued" || node?.matches?.(':disabled, [aria-disabled="true"]'))) return;
      if (surface === "queue") {
        // Keyboard focus stays with the question when the option is below the fold, where
        // the letter shortcuts still work; the card does not scroll for the option. Only
        // the stem rule above moves the reading area, and focus never scrolls the host.
        const stem = card.querySelector<HTMLElement>('[data-testid="option-question-stem"]');
        if (queueScroller && !rowFitsScrollViewport(node, queueScroller) && stem) {
          stem.focus?.({ preventScroll: true });
        } else node?.focus({ preventScroll: true });
        measureOptionsBelowRef.current();
        return;
      }
      node?.focus({ preventScroll: true });
      scrollRowIntoView(node, undefined);
    }, 0);
    return () => { clearTimeout(timer); if (settleTimer !== null) clearTimeout(settleTimer); };
  }, [agentId, at, surface, focusOptionsOnOpen, cardVisible, takeDockOpenFocus]);
  const cappedPopover = Platform.OS === "web" && surface === "popover" && (!readOnlyNow || followupAvailable);
  // The popover, compact sheet and dock keep the card footer's main Send outside their
  // question scroll; the restatement editor's own Send scrolls with the question.
  const docked = surface === "dock";
  const compactSheet = cappedPopover && compact;
  const pinnedBody = docked || cappedPopover;
  // Every web surface that scrolls its own question area: the queue card, the docked card
  // and the popover (compact sheet included). A timeline card has no such area of its own.
  const optionsScrollId = queue ? "answer-queue-card-scroll" : pinnedBody ? "option-question-scroll" : null;
  const optionsBelowSurface = Platform.OS === "web" && !readOnlyNow && optionsScrollId !== null && surface !== "timeline";
  useEffect(() => {
    if (!cappedPopover) { setPopoverBackdrop(null); return; }
    const card = root.current as unknown as HTMLElement | null;
    if (!card?.parentElement || typeof globalThis.getComputedStyle !== "function") return;
    const parse = (value: string) => {
      const match = /rgba?\(([^)]+)\)/.exec(value);
      if (!match) return null;
      const parts = match[1]!.split(",").map(part => Number.parseFloat(part.trim()));
      return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts[3] ?? 1 };
    };
    let backdrop: { r: number; g: number; b: number; a: number } | null = null;
    let node: HTMLElement | null = card.parentElement;
    while (node && node !== globalThis.document.body) {
      const color = parse(globalThis.getComputedStyle(node).backgroundColor);
      if (color && color.a > 0) { backdrop = color; break; }
      node = node.parentElement;
    }
    const own = parse(globalThis.getComputedStyle(card).backgroundColor);
    if (!backdrop || !own) { setPopoverBackdrop(null); return; }
    const alpha = own.a;
    const mix = (front: number, back: number) => Math.round(front * alpha + back * (1 - alpha));
    setPopoverBackdrop(`rgb(${mix(own.r, backdrop.r)}, ${mix(own.g, backdrop.g)}, ${mix(own.b, backdrop.b)})`);
  }, [cappedPopover, surface, compact, tokens.isDark, tokens.surface1, session?.followupStatus]);
  const clearScrollSpace = () => {
    const space = scrollSpace.current;
    if (!space) return;
    scrollSpace.current = null;
    space.stop();
    space.card.style.marginBottom = space.original;
  };
  const reserveScrollSpace = (card: HTMLElement, scroller: HTMLElement, amount: number) => {
    if (amount <= 0) return;
    let space = scrollSpace.current;
    if (space && (space.card !== card || space.scroller !== scroller)) {
      clearScrollSpace();
      space = null;
    }
    if (!space) {
      const original = card.style.marginBottom;
      const base = Number.parseFloat(globalThis.getComputedStyle?.(card).marginBottom ?? original) || 0;
      const trim = () => {
        const current = scrollSpace.current;
        if (!current || current.card !== card || current.scroller !== scroller || activeTransition.current || transition.current) return;
        const available = scroller.scrollTop === 0 ? current.amount
          : Math.max(0, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop);
        if (!Number.isFinite(available)) return;
        current.amount -= Math.min(current.amount, available);
        if (current.amount <= 0) clearScrollSpace();
        else card.style.marginBottom = `${current.base + current.amount}px`;
      };
      scroller.addEventListener?.("scroll", trim, { passive: true });
      space = { card, scroller, original, base, amount: 0, stop: () => scroller.removeEventListener?.("scroll", trim), trim };
      scrollSpace.current = space;
    }
    space.amount += amount;
    card.style.marginBottom = `${space.base + space.amount}px`;
  };
  const index = session?.readOnly && viewed?.agentId === agentId && viewed.at === at
    ? viewed.index : session?.activeQuestion ?? 0;
  const optionsBelowKey = `${cardKey}|${surface}|${queue ? "queue" : "panel"}|${index}`;
  // The receipt is per card and question: leaving the question starts the action clean,
  // and coming back must not resurrect a message from the previous visit.
  useEffect(() => { setQuestionCopy(null); }, [cardKey, index]);
  // Titles-only is a reading aid for the open card, never a setting. Both pieces of state
  // carry the card identity and the parsed question set, so a new card or a replacement
  // reply published for the same timestamp starts expanded again.
  const [titlesOnly, setTitlesOnly] = useState<{ key: string; set: unknown; on: boolean } | null>(null);
  const [openDetails, setOpenDetails] = useState<{ key: string; set: unknown; index: number; visit: number; letters: Record<string, boolean> } | null>(null);
  // A reveal belongs to the visit that opened it: leaving the question, forward or back,
  // hides it again instead of restoring an expansion nobody asked for on return.
  const visitRef = useRef(0);
  const visitIndex = useRef(index);
  if (visitIndex.current !== index) { visitIndex.current = index; visitRef.current += 1; }
  const titlesOnlyOn = !!session && titlesOnly?.key === cardKey && titlesOnly.set === session.set && titlesOnly.on;
  const revealedDetails = session && openDetails?.key === cardKey && openDetails.set === session.set
    && openDetails.index === index && openDetails.visit === visitRef.current ? openDetails.letters : null;
  const detailsOpen = (letter: string) => titlesOnlyOn && revealedDetails?.[letter] === true;
  const scrollAnchor = useRef<{ testID: string; scrollerTestID: string; top: number; scrollTop: number } | null>(null);
  useEffect(() => {
    setInputState({ agentId, at, index, height: 0, empty: false });
  }, [agentId, at, index]);
  useEffect(() => {
    if (Platform.OS === "web") {
      fade.setValue(1);
      return;
    }
    fade.setValue(0.85);
    const animation = Animated.timing(fade, { toValue: 1, duration: 160, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [fade, index]);
  // A layout effect starts the transition before the newly selected question is painted.
  // The fallback also lets non-DOM renderers use the component without a layout hook.
  const useCommitEffect = React.useLayoutEffect ?? useEffect;
  // Keep the "Options below" link only while the first option of the open question is not
  // yet fully above the bottom fade of the card's reading area. Missing geometry (no DOM
  // yet, non-web renderers) leaves the previous state, which starts as shown. A read-only
  // card or a surface without its own scroll area hides the link.
  const measureOptionsBelow = (scrolled = false) => {
    const key = optionsBelowKey;
    const set = session?.set ?? null;
    if (Platform.OS !== "web" || !optionsBelowSurface || optionsScrollId === null) {
      afterClickRef.current = false;
      const current = optionsBelowRef.current;
      if (!current || current.key !== key || current.set !== set || current.visible || current.slot || current.pinned) {
        const next = { key, set, visible: false, slot: false, pinned: false };
        optionsBelowRef.current = next;
        setOptionsBelow(next);
      }
      return;
    }
    const card = root.current;
    const first = session?.set.questions[index]?.options[0];
    if (!card || !first) { afterClickRef.current = false; return; }
    const scroller = card.querySelector<HTMLElement>(`[data-testid="${optionsScrollId}"]`);
    const row = card.querySelector<HTMLElement>(`[data-testid="option-row-${first.letter}"]`);
    const needed = optionsBelowNeeded(row, scroller);
    if (needed === null) { afterClickRef.current = false; return; }
    const previous = optionsBelowRef.current;
    const sameQuestion = !!previous && previous.key === key && previous.set === set;
    const wasVisible = sameQuestion ? previous.visible : true;
    const wasSlot = sameQuestion ? previous.slot : false;
    const wasPinned = sameQuestion ? previous.pinned : false;
    const wasAfterClick = afterClickRef.current;
    const nextVisible = needed;
    const hiddenByReader = !needed && wasVisible && (scrolled || wasAfterClick);
    const nextPinned = wasPinned || hiddenByReader;
    const collapseDockLayout = surface === "dock" && !needed && !nextPinned;
    const nextSlot = collapseDockLayout ? false : wasSlot || needed || wasAfterClick;
    afterClickRef.current = false;
    if (sameQuestion && wasVisible === nextVisible && wasSlot === nextSlot && wasPinned === nextPinned) return;
    if (!needed) {
      // The link is going away while it may hold the keyboard. After pressing the link the
      // reader's next control is the first option; any other hide hands focus to the
      // question stem, where an opened card starts. preventScroll leaves the host page still.
      const active = card.ownerDocument?.activeElement as HTMLElement | null;
      if (active?.getAttribute?.("data-testid") === "option-options-below") {
        const selector = wasAfterClick ? `[data-testid="option-row-${first.letter}"]` : '[data-testid="option-question-stem"]';
        const target = card.querySelector<HTMLElement>(selector) ?? card.querySelector<HTMLElement>(`[data-testid="option-row-${first.letter}"]`);
        target?.focus?.({ preventScroll: true });
      }
    }
    const next = { key, set, visible: nextVisible, slot: nextSlot, pinned: nextPinned };
    optionsBelowRef.current = next;
    setOptionsBelow(next);
  };
  measureOptionsBelowRef.current = measureOptionsBelow;
  useCommitEffect(() => {
    measureOptionsBelowRef.current();
  }, [agentId, at, surface, !!queue, !!pinnedBody, readOnlyNow, index, session?.set, titlesOnlyOn, revealedDetails, cardVisible, compact, width, height]);
  useEffect(() => {
    if (!optionsBelowSurface || optionsScrollId === null) return;
    const card = root.current;
    if (!card) return;
    const scroller = card.querySelector<HTMLElement>(`[data-testid="${optionsScrollId}"]`);
    if (typeof globalThis.ResizeObserver === "function") {
      const observer = new globalThis.ResizeObserver(() => { measureOptionsBelowRef.current(); });
      observer.observe(card);
      if (scroller) observer.observe(scroller);
      return () => { observer.disconnect(); };
    }
    if (typeof globalThis.addEventListener !== "function") return;
    const onResize = () => { measureOptionsBelowRef.current(); };
    globalThis.addEventListener("resize", onResize);
    return () => { globalThis.removeEventListener("resize", onResize); };
  }, [surface, optionsBelowSurface, optionsScrollId, cardVisible, cardKey]);
  // A pinned card scrolls its question body between a fixed header and footer, so content
  // appended to the end of the question can land below the visible area. Reveal the
  // next-question line once, when answering the current question brings it into being, and
  // the send-error notice once per new failure. Focus is never moved: a failed send still
  // returns focus to the footer's Send.
  const revealPinnedTail = (testID: string) => {
    if (!pinnedBody) return;
    const card = root.current as unknown as { querySelector?: (selector: string) => HTMLElement | null } | null;
    scrollRowIntoView(card?.querySelector?.(`[data-testid="${testID}"]`) ?? null);
  };
  const nextOpenNumbers = !!session && cardVisible ? unansweredQuestionNumbers(agentId, at) : [];
  const nextQuestionOffered = !!session && cardVisible && !readOnlyNow && nextOpenNumbers.length > 0
    && !nextOpenNumbers.includes(questionNumber(session.set, index));
  const offeredNext = useRef<{ agentId: string; at: number; index: number; offered: boolean; visible: boolean } | null>(null);
  useCommitEffect(() => {
    const previous = offeredNext.current;
    offeredNext.current = { agentId, at, index, offered: nextQuestionOffered, visible: cardVisible };
    if (!nextQuestionOffered) return;
    if (!previous || !previous.visible || previous.agentId !== agentId || previous.at !== at
      || previous.index !== index || previous.offered) return;
    revealPinnedTail("option-next-question");
  }, [agentId, at, index, nextQuestionOffered, cardVisible]);
  // The failure token is a new object for every failed attempt, even when the transport
  // reports the same reason again; reading it once per token keeps a redraw from pulling
  // the view back down after someone scrolled away.
  const shownSendError = useRef<OptionSession["sendError"]>(session?.sendError);
  useCommitEffect(() => {
    const next = session?.sendError;
    const previous = shownSendError.current;
    shownSendError.current = next;
    if (!next || next === previous) return;
    revealPinnedTail("option-send-error");
  }, [session?.sendError]);
  // The restatement editor is appended at the end of the question scroller, and its
  // field takes focus on open. On a short capped popover that leaves the send control
  // past the viewport. Reveal it once per opening: the layout pass runs before paint,
  // and the passive pass runs after the field's own focus scroll. Later redraws do not
  // repeat it, so a reader who then scrolls the question keeps that position. A narrow
  // sheet and a docked card already show the control, so they are not moved.
  const revealRestatementSend = () => {
    if (rephraseOpen !== cardKey || !cappedPopover || compactSheet) return;
    revealPinnedTail("option-rephrase-send");
  };
  useCommitEffect(revealRestatementSend, [rephraseOpen, cardKey]);
  useEffect(revealRestatementSend, [rephraseOpen, cardKey]);
  // A collapse or expansion moves the rows below it. Put the control the person just
  // pressed back under their finger instead of letting the card jump to the top.
  useCommitEffect(() => {
    const anchor = scrollAnchor.current;
    if (!anchor) return;
    scrollAnchor.current = null;
    const card = root.current;
    const scroller = card?.querySelector<HTMLElement>(`[data-testid="${anchor.scrollerTestID}"]`);
    const node = card?.querySelector<HTMLElement>(`[data-testid="${anchor.testID}"]`);
    if (!scroller || !node) return;
    const top = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const max = (scroller.scrollHeight ?? 0) - (scroller.clientHeight ?? 0);
    scroller.scrollTop = keptScrollTop(anchor.scrollTop, anchor.top, top, max);
  }, [titlesOnly, openDetails]);
  useCommitEffect(() => {
    const pending = pendingPreview.current;
    if (!pending) return;
    pendingPreview.current = null;
    const { card, height, scroller, scrollTop, anchor, previousHeight, previousOverflow } = pending;
    const preview = card.querySelector<HTMLElement>('[data-testid="option-send-preview"]');
    if (!preview) {
      card.style.height = previousHeight;
      card.style.overflow = previousOverflow;
      if (scroller) scroller.style.overflowAnchor = anchor;
      return;
    }
    card.style.height = "auto";
    const nextHeight = card.getBoundingClientRect().height;
    if (scroller && scroller.clientHeight > 0) {
      const margin = card.style.marginBottom;
      const base = Number.parseFloat(globalThis.getComputedStyle?.(card).marginBottom ?? margin) || 0;
      card.style.marginBottom = `${base + scroller.clientHeight}px`;
      const contentHeight = scroller.scrollHeight - scroller.clientHeight;
      card.style.marginBottom = margin;
      const deficit = Math.max(0, scrollTop + scroller.clientHeight - contentHeight);
      if (Number.isFinite(deficit)) reserveScrollSpace(card, scroller, deficit);
    }
    if (scroller) scroller.scrollTop = scrollTop;
    card.querySelector<HTMLElement>('[data-testid="option-send"]')?.focus({ preventScroll: true });
    const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof card.animate !== "function" || typeof preview.animate !== "function") {
      card.style.height = previousHeight;
      card.style.overflow = previousOverflow;
      if (scroller) scroller.style.overflowAnchor = anchor;
      scrollSpace.current?.trim();
      return;
    }
    card.style.height = `${height}px`;
    card.style.overflow = "hidden";
    const expand = card.animate([{ height: `${height}px` }, { height: `${nextHeight}px` }], { duration: 180, easing: "ease-out", fill: "both" });
    const incoming = preview.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "linear", fill: "both" });
    const check = card.querySelector<HTMLElement>('[data-testid="option-confirmed-check"]');
    const pop = check?.animate?.([{ transform: "scale(0.9)" }, { transform: "scale(1)" }], { duration: 120, easing: "linear", fill: "both" });
    const finish = () => {
      if (activeTransition.current !== finish) return;
      activeTransition.current = null;
      expand.cancel(); incoming.cancel(); pop?.cancel();
      card.style.height = previousHeight;
      card.style.overflow = previousOverflow;
      if (scroller) scroller.style.overflowAnchor = anchor;
      scrollSpace.current?.trim();
    };
    activeTransition.current = finish;
    expand.finished.then(finish, finish);
  }, [session?.choices, session?.customConfirmed]);
  useCommitEffect(() => {
    const pending = pendingResize.current;
    if (!pending) return;
    pendingResize.current = null;
    const { card, row, input, opening, height, rowHeight, inputHeight, scroller, scrollTop, anchor, previousHeight, previousOverflow } = pending;
    card.style.height = "auto";
    const nextHeight = card.getBoundingClientRect().height;
    const nextRowHeight = row.getBoundingClientRect().height;
    const nextInputHeight = input?.getBoundingClientRect().height ?? 0;
    if (scroller && scroller.clientHeight > 0) {
      const margin = card.style.marginBottom;
      const base = Number.parseFloat(globalThis.getComputedStyle?.(card).marginBottom ?? margin) || 0;
      card.style.marginBottom = `${base + scroller.clientHeight}px`;
      const contentHeight = scroller.scrollHeight - scroller.clientHeight;
      card.style.marginBottom = margin;
      const deficit = Math.max(0, scrollTop + scroller.clientHeight - contentHeight);
      if (Number.isFinite(deficit)) reserveScrollSpace(card, scroller, deficit);
    }
    if (scroller) scroller.scrollTop = scrollTop;
    const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof card.animate !== "function") {
      card.style.height = previousHeight;
      card.style.overflow = previousOverflow;
      if (scroller) scroller.style.overflowAnchor = anchor;
      scrollSpace.current?.trim();
      return;
    }
    card.style.height = `${height}px`;
    card.style.overflow = "hidden";
    const cardAnimation = card.animate([{ height: `${height}px` }, { height: `${nextHeight}px` }], { duration: opening ? 200 : 180, easing: "linear", fill: "both" });
    const rowOverflow = row.style.overflow;
    if (opening) row.style.overflow = "hidden";
    const rowAnimation = opening && typeof row.animate === "function" ? row.animate([
      { height: `${rowHeight}px`, backgroundColor: tokens.surface1, borderColor: tokens.border },
      { height: `${nextRowHeight}px`, backgroundColor: tokens.accentBg, borderColor: tokens.isDark ? tokens.foreground : tokens.accent },
    ], { duration: 200, easing: "linear", fill: "both" }) : null;
    const inputAnimation = !opening && input && typeof input.animate === "function" && inputHeight !== nextInputHeight
      ? input.animate([{ height: `${inputHeight}px` }, { height: `${nextInputHeight}px` }], { duration: 120, easing: "linear", fill: "both" }) : null;
    const finish = () => {
      if (activeTransition.current !== finish) return;
      activeTransition.current = null;
      cardAnimation.cancel(); rowAnimation?.cancel(); inputAnimation?.cancel();
      if (opening) row.style.overflow = rowOverflow;
      card.style.height = previousHeight;
      card.style.overflow = previousOverflow;
      if (scroller) scroller.style.overflowAnchor = anchor;
      scrollSpace.current?.trim();
    };
    activeTransition.current = finish;
    cardAnimation.finished.then(finish, finish);
  }, [session?.customOpen, inputState.height]);
  useCommitEffect(() => {
    const pending = transition.current;
    if (!pending || pending.index === index) return;
    transition.current = null;
    const { card, old, height, scroller, scrollTop, restore } = pending;
    const content = card.querySelector<HTMLElement>('[data-testid="option-question-content"]');
    if (pending.readOnly) {
      if (scroller) scroller.scrollTop = scrollTop;
      if (!old || !content || typeof old.animate !== "function" || typeof content.animate !== "function") {
        restore();
        return;
      }
      const out = old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: "linear", fill: "both" });
      const incoming = content.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "linear", fill: "both" });
      const finish = () => {
        if (readOnlyTransition.current !== finish) return;
        readOnlyTransition.current = null;
        out.cancel(); incoming.cancel(); restore();
      };
      readOnlyTransition.current = finish;
      out.finished.then(finish, finish);
      return;
    }
    const inlineMargin = card.style.marginBottom;
    const previousMargin = Number.parseFloat(globalThis.getComputedStyle?.(card).marginBottom ?? inlineMargin) || 0;
    card.style.height = "auto";
    const nextHeight = card.getBoundingClientRect().height;
    let deficit = 0;
    if (scroller && scroller.clientHeight > 0) {
      // scrollHeight is at least clientHeight even when the content is shorter.
      // A temporary margin exposes the otherwise hidden shortfall before paint.
      card.style.marginBottom = `${previousMargin + scroller.clientHeight}px`;
      const contentHeight = scroller.scrollHeight - scroller.clientHeight;
      card.style.marginBottom = inlineMargin;
      deficit = Math.max(0, scrollTop + scroller.clientHeight - contentHeight);
    }
    if (scroller && Number.isFinite(deficit)) reserveScrollSpace(card, scroller, deficit);
    const nextMargin = previousMargin + (Number.isFinite(deficit) ? deficit : 0);
    card.style.height = `${height}px`;
    if (scroller) scroller.scrollTop = scrollTop;
    if (!old || !content || typeof card.animate !== "function" || typeof content.animate !== "function") {
      restore();
      scrollSpace.current?.trim();
      return;
    }
    const frames = deficit > 0
      ? [{ height: `${height}px`, marginBottom: `${previousMargin}px` }, { height: `${nextHeight}px`, marginBottom: `${nextMargin}px` }]
      : [{ height: `${height}px` }, { height: `${nextHeight}px` }];
    const heightAnimation = card.animate(frames, {
      duration: 180, easing: "cubic-bezier(.2,0,0,1)", fill: "both",
    });
    const out = old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: "ease-out", fill: "both" });
    const incoming = content.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out", fill: "both" });
    const finish = () => {
      if (activeTransition.current !== finish) return;
      activeTransition.current = null;
      heightAnimation.cancel(); out.cancel(); incoming.cancel();
      restore();
      scrollSpace.current?.trim();
    };
    activeTransition.current = finish;
    heightAnimation.finished.then(finish, finish);
  }, [index]);
  useCommitEffect(() => {
    if (!session?.readOnly || !pendingSend.current) return;
    const { card, old, height, scroller, scrollTop, stop } = pendingSend.current;
    pendingSend.current = null;
    stop();
    const previous = { height: card.style.height, overflow: card.style.overflow, position: card.style.position };
    const anchor = scroller?.style.overflowAnchor;
    if (scroller) scroller.style.overflowAnchor = "none";
    const hasGeometry = !!scroller && typeof scroller.getBoundingClientRect === "function" && typeof scroller.scrollBy === "function";
    // Keep the live offset reachable while measuring the new height. A layout read
    // after switching to auto can otherwise clamp it before a deficit is known.
    const temporary = scroller && scroller.clientHeight > 0 ? scroller.clientHeight + Math.max(0, height) : 0;
    if (scroller && temporary) reserveScrollSpace(card, scroller, temporary);
    card.style.height = "auto";
    const nextHeight = card.getBoundingClientRect().height;
    if (scroller && temporary && scrollSpace.current) {
      const currentScroll = hasGeometry ? scroller.scrollTop : scrollTop;
      const contentHeight = scroller.scrollHeight - temporary;
      const deficit = Math.max(0, currentScroll + scroller.clientHeight - contentHeight);
      const space = scrollSpace.current;
      space.amount -= temporary - (Number.isFinite(deficit) ? deficit : temporary);
      if (space.amount <= 0) clearScrollSpace();
      else card.style.marginBottom = `${space.base + space.amount}px`;
    }
    let previousHeight = height;
    const compensate = (currentHeight: number) => {
      if (!hasGeometry || !scroller || !Number.isFinite(currentHeight)) return;
      const lost = Math.max(0, previousHeight - currentHeight);
      const top = card.getBoundingClientRect().top;
      const viewportTop = scroller.getBoundingClientRect().top + scroller.clientTop;
      const above = Math.min(lost, Math.max(0, viewportTop - (top + currentHeight)));
      previousHeight = currentHeight;
      if (Number.isFinite(above) && above > 0) scroller.scrollBy(0, -above);
    };
    const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || !old || typeof card.animate !== "function" || typeof old.animate !== "function") {
      compensate(nextHeight);
      if (scroller) scroller.style.overflowAnchor = anchor ?? "";
      scrollSpace.current?.trim();
      return;
    }
    card.style.height = `${height}px`;
    card.style.overflow = "hidden";
    card.style.position = "relative";
    Object.assign(old.style, { position: "absolute", top: "-1px", left: "-1px", width: "100%", margin: "0", pointerEvents: "none", zIndex: "1" });
    card.appendChild(old);
    const out = old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: "linear", fill: "both" });
    let collapse: Animation | null = null;
    let frame: number | null = null;
    const tick = () => {
      if (activeTransition.current !== finish || !collapse) return;
      compensate(card.getBoundingClientRect().height);
      frame = globalThis.requestAnimationFrame?.(tick) ?? null;
    };
    const finish = () => {
      if (activeTransition.current !== finish) return;
      if (collapse) compensate(card.getBoundingClientRect().height);
      activeTransition.current = null;
      if (frame !== null) globalThis.cancelAnimationFrame?.(frame);
      out.cancel(); collapse?.cancel(); old.remove();
      card.style.height = previous.height;
      card.style.overflow = previous.overflow;
      card.style.position = previous.position;
      compensate(card.getBoundingClientRect().height);
      if (scroller) scroller.style.overflowAnchor = anchor ?? "";
      scrollSpace.current?.trim();
    };
    activeTransition.current = finish;
    out.finished.then(() => {
      if (activeTransition.current !== finish) return;
      old.remove();
      collapse = card.animate([{ height: `${height}px` }, { height: `${nextHeight}px` }], { duration: 200, easing: "linear", fill: "both" });
      frame = globalThis.requestAnimationFrame?.(tick) ?? null;
      collapse.finished.then(finish, finish);
    }, finish);
  }, [session?.readOnly]);
  // Keyed by agent and turn, and taken by whichever instance of that card commits
  // read-only. It has to outlive this instance: a held answer closes the host popover,
  // the card unmounts, and the same card mounts again a moment later. Clearing the
  // entry on unmount made that expiry send refocus nothing. It is removed only when
  // the card that is still here consumes it, the user undoes, the send fails or
  // otherwise leaves the in-flight states, or the 30 s cap below trips.
  // Arming at the hold start covers both ways out of the window: the undo button
  // expires on its own (expireSendHold never touches this map) and "send now".
  // A direct send keeps the entry the button stored until that card, or the one
  // that comes back, consumes it.
  useEffect(() => {
    if (queue || session?.postSend) return;
    const key = focusCardKey(agentId, at);
    if (session?.holdUntil !== null && session?.holdUntil !== undefined
      && session.readOnly !== true && session.sendState === "holding") {
      pendingSendFocusAgents.set(key, Date.now());
    } else if (session?.holdUntil == null && session?.readOnly !== true
      && session?.sendState !== "holding" && session?.sendState !== "sending"
      && session?.sendState !== "queued") {
      // Idle, undone, or a send that fell back without staying in flight. Holding,
      // sending and queued stay armed so the card that turns read-only can still
      // consume them; a successful expiry never passes through this branch.
      pendingSendFocusAgents.delete(key);
    }
  }, [agentId, at, !!queue, session?.holdUntil, session?.sendState, !!session?.postSend, session?.readOnly]);
  useCommitEffect(() => {
    if (queue) return;
    const key = focusCardKey(agentId, at);
    const armedAt = pendingSendFocusAgents.get(key);
    if (!session?.readOnly || !armedAt) return;
    if (Date.now() - armedAt > 30000) { pendingSendFocusAgents.delete(key); return; }
    if (session.postSend !== undefined) { pendingSendFocusAgents.delete(key); return; }
    pendingSendFocusAgents.delete(key);
    // After a held send the focused control is gone, so the browser drops focus to
    // body or leaves it on the send button. Anything else means the user moved on
    // during the countdown and must not be interrupted.
    const rootNode = root.current as unknown as { querySelector?: (selector: string) => unknown } | null;
    focusComposerIfStillOnCard(rootNode, latestComposer.current);
  }, [agentId, at, session?.readOnly]);
  useEffect(() => () => {
    // The pending send-focus entry deliberately survives this unmount; see the note
    // above. It belongs to the turn, not to this instance, and the card that comes
    // back takes it.
    pendingSend.current?.stop();
    pendingSend.current = null;
    if (turnFocusTimer.current !== null) { clearTimeout(turnFocusTimer.current); turnFocusTimer.current = null; }
    if (pendingResize.current) {
      pendingResize.current.card.style.height = pendingResize.current.previousHeight;
      pendingResize.current.card.style.overflow = pendingResize.current.previousOverflow;
      if (pendingResize.current.scroller) pendingResize.current.scroller.style.overflowAnchor = pendingResize.current.anchor;
    }
    pendingResize.current = null;
    if (pendingPreview.current) {
      pendingPreview.current.card.style.height = pendingPreview.current.previousHeight;
      pendingPreview.current.card.style.overflow = pendingPreview.current.previousOverflow;
      if (pendingPreview.current.scroller) pendingPreview.current.scroller.style.overflowAnchor = pendingPreview.current.anchor;
    }
    pendingPreview.current = null;
    transition.current?.restore();
    activeTransition.current?.();
    readOnlyTransition.current?.();
    clearScrollSpace();
  }, []);
  // A pending confirmation is valid only for the card, question, question set and newest
  // reply it was opened on. One predicate compares visibility, the button's availability
  // and that identity; it is checked before the early return so a card that hides and comes
  // back must not re-arm "Yes, close", and again before the row is drawn.
  const dismissConfirmStale = (pending: NonNullable<typeof dismissConfirm>, available: boolean) =>
    !available || !session || !cardVisible || session.at !== at || pending.key !== cardKey
    || pending.index !== index || pending.set !== session.set || pending.latestReply !== latestReplyAt;
  if (dismissConfirm !== null && dismissConfirmStale(dismissConfirm, true)) setDismissConfirm(null);
  if (!session || !cardVisible) return null;

  const question = session.set.questions[index]!;
  const customLetter = getOptionSessionAt(agentId, at)?.at === at ? customLetterFor(agentId, index, at)! : customAnswerLetter(question);
  const customOpen = !!session.customOpen[index];
  const customConfirmed = session.customConfirmed[index];
  const currentInputState = inputState.agentId === agentId && inputState.at === at && inputState.index === index
    ? inputState : { agentId, at, index, height: 0, empty: false };
  const customLineHeight = tokens.fs(20);
  const customMinHeight = Math.max(44, tokens.fs(44));
  const customPadding = Math.max(0, (customMinHeight - customLineHeight) / 2);
  const customMaxHeight = 6 * customLineHeight + 2 * customPadding;
  const customInputHeight = (value: number) => Math.max(customMinHeight, Math.min(customMaxHeight, value));
  const updateInputState = (change: Partial<Pick<typeof inputState, "height" | "empty">>) => {
    setInputState(state => ({ ...(state.agentId === agentId && state.at === at && state.index === index
      ? state : { agentId, at, index, height: 0, empty: false }), ...change }));
  };
  const readOnly = readOnlyNow;
  const confirmedSource = postSend?.original ?? session;
  const confirmedChange = readOnly ? confirmedSource.confirmedChange : undefined;
  const answeredBody = confirmedChange ? readAnswerFollowup(confirmedChange.messageId, confirmedChange.text)?.body : undefined;
  const fills = optionCardSurfaces(tokens);
  const cardBackground = fills.card[session.followupStatus ?? "normal"];
  const updatePopoverScrollCue = (offset: number, viewport: number, content: number) => {
    popoverScrollMetrics.current = { viewport, content, offset };
    const next = { top: offset > 1, bottom: viewport > 0 && content > 0 && offset + viewport < content - 1 };
    setPopoverScrollCue(current => current.top === next.top && current.bottom === next.bottom ? current : next);
  };
  // Keyboard and tab focus can land on a row outside the inner viewport. Scroll only the
  // question body, never the host conversation scroller.
  const revealPopoverRow = (node: HTMLElement | null) => {
    if (!pinnedBody || !node) return;
    scrollRowIntoView(node);
    const scroller = node.closest?.('[data-testid="option-question-scroll"]') as HTMLElement | null;
    if (scroller) updatePopoverScrollCue(scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight);
    measureOptionsBelowRef.current(true);
  };
  const resetPopoverScroll = () => {
    if (!pinnedBody) return;
    const scroller = root.current?.querySelector<HTMLElement>('[data-testid="option-question-scroll"]');
    if (!scroller) return;
    scroller.scrollTop = 0;
    popoverScrollMetrics.current.offset = 0;
    updatePopoverScrollCue(0, scroller.clientHeight, scroller.scrollHeight);
    measureOptionsBelowRef.current();
  };
  const popoverOnScroll = (event: { nativeEvent: { contentOffset: { y: number }; contentSize: { height: number }; layoutMeasurement: { height: number } } }) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    updatePopoverScrollCue(contentOffset.y, layoutMeasurement.height, contentSize.height);
  };
  const popoverOnLayout = (event: { nativeEvent: { layout: { height: number } } }) => {
    updatePopoverScrollCue(popoverScrollMetrics.current.offset, event.nativeEvent.layout.height, popoverScrollMetrics.current.content);
  };
  const popoverOnContentSizeChange = (_width: number, height: number) => {
    updatePopoverScrollCue(popoverScrollMetrics.current.offset, popoverScrollMetrics.current.viewport, height);
  };
  const popoverScrollProps = pinnedBody ? {
    onScroll: popoverOnScroll,
    onLayout: popoverOnLayout,
    onContentSizeChange: popoverOnContentSizeChange,
    scrollEventThrottle: 16,
  } : {};
  // The question scroll of a pinned card rechecks Options below on every scroll, layout and
  // content size change before it updates the scroll cue, so a short card hides the link
  // and a longer question brings it back without waiting for a redraw.
  const questionScrollProps = pinnedBody ? {
    ...popoverScrollProps,
    onScroll: (event: Parameters<typeof popoverOnScroll>[0]) => {
      popoverOnScroll(event);
      measureOptionsBelowRef.current(true);
    },
    onLayout: (event: Parameters<typeof popoverOnLayout>[0]) => {
      popoverOnLayout(event);
      measureOptionsBelowRef.current();
    },
    onContentSizeChange: (widthPx: number, heightPx: number) => {
      popoverOnContentSizeChange(widthPx, heightPx);
      measureOptionsBelowRef.current();
    },
  } : {};
  // The card background is a 2% overlay; fading to it leaves a visible edge. Fade to the opaque
  // panel colour behind the card instead, so the lower end disappears into the background.
  const fadeBackdrop = popoverBackdrop ?? tokens.surface0;
  const scrollFade = (edge: "top" | "bottom"): ViewStyle => ({
    position: "absolute", left: 0, right: 0, [edge]: 0, height: 24, pointerEvents: "none", zIndex: 2,
    backgroundImage: edge === "bottom"
      ? `linear-gradient(to bottom, ${withAlpha(fadeBackdrop, 0)}, ${fadeBackdrop})`
      : `linear-gradient(to top, ${withAlpha(fadeBackdrop, 0)}, ${fadeBackdrop})`,
  } as unknown as ViewStyle);
  const holding = session.holdUntil !== null;
  const queued = session.sendState === "queued";
  const blocked = queue?.blocked;
  const blockedLabel = blocked === "running" ? t("answerQueue.agentRunning")
    : blocked === "archived" ? t("answerQueue.agentArchived") : undefined;
  // A stopped agent never disables Send: it changes the label and adds one confirmation, so a
  // closed conversation the host can wake, or a temporary error, still accepts the answer.
  const stopped = queue?.stopped === true;
  const disabled = readOnly || session.sending || session.sendState === "sending" || runningBlocked || !!blocked || holding || queued;
  const dismissAvailable = !postSend && !readOnly && !session.sending && session.sendState !== "sending" && !holding && !queued;
  // The restate action is gated by the very same judgement that disables Send: an agent that
  // is running without queue support, or an archived conversation, blocks both. On a queue
  // card the gate travels to the request as well, so the decision is not re-invented here.
  const rephraseAvailable = !disabled && !postSend && session.rephrasePendingAt === undefined && !rephraseBusy;
  const rephraseEditorOpen = !disabled && !postSend && rephraseOpen === cardKey;
  const submitRephrase = async () => {
    if (rephraseBusy) return;
    const current = getOptionSessionAt(agentId, at);
    if (!current || current.at !== at || current.set !== session.set || current.readOnly || current.sending) {
      setRephraseError("send");
      return;
    }
    setRephraseBusy(true);
    try {
      const result = await sendRephraseRequest(agentId, at, rephraseText, notificationLanguageFor(locale),
        queue ? { blocked: queue.blocked, isCurrent: queue.isCurrent } : undefined);
      if (result.ok) {
        setRephraseOpen(null);
        setRephraseText("");
        setRephraseError(null);
        return;
      }
      setRephraseError(result.reason === "answerShape" ? "answerShape" : "send");
    } finally {
      setRephraseBusy(false);
    }
  };
  const dismissConfirmOpen = dismissConfirm !== null && !dismissConfirmStale(dismissConfirm, dismissAvailable);
  if (dismissConfirm !== null && !dismissConfirmOpen) setDismissConfirm(null);
  // The confirmation belongs to one card and one status. A recovered agent, a new card or a
  // replaced reply drops it, so a stale prompt can never send after the warning disappeared.
  const stoppedStep = stoppedConfirm !== null && stoppedConfirm.key === cardKey && stopped ? stoppedConfirm : null;
  if (stoppedConfirm !== null && stoppedStep === null) setStoppedConfirm(null);
  const questionCount = session.set.questions.length;
  const longStepper = questionCount > 3;
  const navigationDisabled = session.followupStatus === "ended" || (!readOnly && disabled);
  const pickerOpen = longStepper && !navigationDisabled && openQuestionPicker === cardKey;
  if (openQuestionPicker === cardKey && !pickerOpen) setOpenQuestionPicker(null);
  const waited = !postSend && !readOnly && !queued && session.answerAt === null && session.sendState !== "sending" ? waitAge(session.at, now) : null;
  const waitedLabel = waited === null ? null
    : waited.unit === "lessThanMinute" ? t("answerCard.waitedLessThanMinute")
    : waited.unit === "minutes" ? t("answerCard.waitedMinutes", { minutes: waited.value })
    : waited.unit === "hours" ? t("answerCard.waitedHours", { hours: waited.value })
    : t("answerCard.waitedDays", { days: waited.value });
  const waitedLong = waited !== null && waitIsLong(session.at, now);
  const waitedColor = waitedLong ? tokens.danger : tokens.foregroundMuted;
  const holdSeconds = holding ? Math.min(SEND_HOLD_MS / 1000, Math.max(0, sendHoldRemaining(agentId, at, now) ?? 0)) : 0;
  const sendHoldEnabled = preferences.sendHold !== false;
  const showIntro = !queue && !postSend && !readOnly && !queued && areEnhancerPreferencesReady() && preferences.cardIntroSeen === false
    && conversationDecisions?.decisions.length === 0;
  const liveSendCheck = session.sendState === "sending" && session.sending ? session.liveSendCheck : undefined;
  const stuckText = liveSendCheck === "failed" ? t("answerCard.sendCheckFailed")
    : liveSendCheck === "timedOut" ? t("answerCard.sendStuckChecking") : null;
  const stuckAction = liveSendCheck === "failed" ? t("answerCard.sendCheckAgain") : t("answerCard.sendCheckNow");
  const showChecking = (session.sendState === "sending" && session.restoredSendCheck === true) || liveSendCheck === "checking";
  const openConversation = openAgent ?? onClose;
  const showUnconfirmed = session.sendUnconfirmed === true && session.lateSendNotice !== true && !holding && !readOnly && !session.sending && session.sendState !== "sending";
  const showInterrupted = session.interruptedSend && !session.sendUnconfirmed && !holding && !readOnly && !queued && !session.sending && session.sendState !== "sending";
  const missing = missingQuestion(agentId, at);
  const answer = answerText(agentId, at);
  // A partial send has no whole-card `answer`; its own button text is what the warning
  // must match, so the same line and locale key serve both sends.
  const partialSendText = missing !== null ? partialAnswerText(agentId, at) : null;
  const duplicateSendWarning = session.duplicateSendWarningFor !== undefined
    && (session.duplicateSendWarningFor === answer
      || (partialSendText !== null && session.duplicateSendWarningFor === partialSendText));
  // A countdown, an in-flight send and a sent card show the snapshot they hold, never a
  // live draft note. Without a frozen text the preview is absent instead of falling back
  // to the editable notes.
  const frozenPreview = holding || session.sending || session.sendState === "sending" || queued || readOnly
    ? session.sentText ?? null : undefined;
  const answeredCount = answeredQuestionCount(agentId, at);
  const progressText = t("answerCard.progress", { chosen: answeredCount, total: session.set.questions.length, remaining: session.set.questions.length - answeredCount });
  const hasCustomAnswer = Object.keys(session.customConfirmed).length > 0;
  const draftReady = customOpen && customConfirmed === undefined && !!session.customDrafts[index]?.trim();
  const sendDisabled = disabled || (answer === null && !draftReady);
  // A card can hold more letters than its question allows when a tick went past the cap (it
  // is never swallowed) or when something filled it without going through `choose` (a
  // last-decision reuse, a hand-edited old draft). Send then asks once instead of quietly
  // mailing an answer the agent will reject.
  const overLimit = !readOnly && !postSend ? overLimitQuestions(agentId, at) : [];
  const limitStep = limitConfirm !== null && limitConfirm.key === cardKey ? limitConfirm : null;
  const number = (i: number) => questionNumber(session.set, i);
  // The compact line names only the open questions. More than two pieces (after
  // consecutive ranges are folded) become a count so the one-line footer never clips.
  const unansweredNumbers = unansweredQuestionNumbers(agentId, at);
  const unansweredRanges = unansweredQuestionRanges(unansweredNumbers);
  const unansweredList = unansweredRanges.join(t("answerCard.questionListSeparator"));
  const partialCapable = !postSend && !readOnly && !queued && !session.sending && session.sendState !== "sending"
    && !runningBlocked && !blocked && answeredCount > 0 && missing !== null;
  const partialAvailable = partialCapable && !holding;
  const firstCustomIndex = session.set.questions.findIndex((_, i) => session.customConfirmed[i] !== undefined);
  const firstCustomContent = firstCustomIndex >= 0 ? session.customConfirmed[firstCustomIndex] : undefined;
  const customPreviewLine = firstCustomContent === undefined ? null
    : `${number(firstCustomIndex)}${customLetterFor(agentId, firstCustomIndex, at) ?? customAnswerLetter(session.set.questions[firstCustomIndex]!)}：${firstCustomContent.replace(/\s+/g, " ").trim()}`;
  // Display only: the sent message still comes from `answerText`/`formatCustomAnswers`.
  const shortPreview = pinnedBody && !compactSheet;
  // A change follow-up shows the exact message its Send will produce: the live choices
  // formatted with the frozen notes of the answer that actually left.
  const changePreview = postSend?.kind === "change" && frozenPreview === undefined
    ? answerFollowupText(agentId, at, locale) : undefined;
  const previewAnswer = changePreview !== undefined ? changePreview
    : frozenPreview !== undefined ? frozenPreview
    : shortPreview && customPreviewLine ? `${answerIndex(agentId, at) ?? ""}\n${customPreviewLine}` : answer;
  const label = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(13) };
  const muted = { ...label, color: tokens.foregroundMuted, fontSize: tokens.fs(12) };
  const readOnlyOptionHint = readOnly ? t("answerCard.readOnlyOptionHint") : undefined;
  const readOnlyOptionProps = (name: string, selected: boolean, multi: boolean) => ({
    accessible: true,
    accessibilityRole: multi ? "checkbox" : "radio",
    accessibilityLabel: name,
    accessibilityHint: readOnlyOptionHint,
    accessibilityState: { selected, checked: selected, disabled: true },
    ...(Platform.OS === "web" ? { "aria-checked": selected, "aria-disabled": true } : {}),
  } as const);
  // Two grey lines above the question: what the person asked, and what this turn did.
  // Only facts the page proves go in the second line; a compact sheet keeps the first only.
  const askedView = context ? previewAsked(context.asked) : null;
  const contextLine = { ...muted, lineHeight: tokens.fs(16) };
  const turnParts = context ? [
    context.toolCalls === 0 ? null
      : context.toolCalls === 1 ? t("answerCard.context.toolCallsOne")
      : t("answerCard.context.toolCalls", { count: context.toolCalls }),
    context.files === null ? null
      : context.files === 1 ? t("answerCard.context.filesOne")
      : t("answerCard.context.files", { count: context.files }),
    context.plan ? t("answerCard.context.plan", { text: context.plan }) : null,
  ].filter((part): part is string => part !== null) : [];
  const turnLine = turnParts.length > 0 ? t("answerCard.context.turn", { parts: turnParts.join(" · ") }) : null;
  // The turn line opens a read-only panel. A compact sheet keeps a shorter clickable line
  // rather than dropping the entry; both open the same panel.
  const turnCommandCount = context ? context.commands.length + context.moreCommands : 0;
  const compactTurnParts = context ? [
    context.files === null ? null
      : context.files === 1 ? t("answerCard.turnDetails.filesOne")
      : t("answerCard.turnDetails.files", { count: context.files }),
    turnCommandCount === 0 ? null
      : turnCommandCount === 1 ? t("answerCard.turnDetails.commandsOne")
      : t("answerCard.turnDetails.commands", { count: turnCommandCount }),
  ].filter((part): part is string => part !== null) : [];
  const compactTurnLine = compactTurnParts.length > 0 ? compactTurnParts.join(" · ") : turnLine;
  const turnExitLabel = (code: number | null) => code === null
    ? t("answerCard.turnDetails.exitUnknown")
    : t("answerCard.turnDetails.exit", { code });
  const turnReadFilesLine = context === null || context.readFiles === 0 ? null
    : context.readFiles === 1 ? t("answerCard.turnDetails.readFilesOne")
    : t("answerCard.turnDetails.readFiles", { count: context.readFiles });
  const turnHiddenFiles = context === null ? 0 : Math.max(0, context.fileDetails.length - TURN_FILE_PREVIEW);
  const turnHiddenCommands = context === null ? 0 : Math.max(0, context.commands.length - TURN_COMMAND_PREVIEW);
  const turnMoreFilesLine = context === null || turnHiddenFiles === 0
    ? null : t("answerCard.turnDetails.moreFiles", { count: turnHiddenFiles });
  const turnMoreCommandsLine = context === null || turnHiddenCommands === 0
    ? null : t("answerCard.turnDetails.moreCommands", { count: turnHiddenCommands });
  const turnTruncatedFilesLine = context === null || context.moreFiles === 0
    ? null : t("answerCard.turnDetails.truncatedFiles", { count: context.moreFiles });
  const turnTruncatedCommandsLine = context === null || context.moreCommands === 0
    ? null : t("answerCard.turnDetails.truncatedCommands", { count: context.moreCommands });
  // Per-turn true tokens and speed, once the turn ended; absent when the numbers could not
  // prove a speed. Read from the turn TPS table, so a machine-envelope turn with no context
  // block still carries its line on the card, the panel, the copy summary and the pill.
  const turnTpsLine = turnTps
    ? t("answerCard.turnDetails.tps", { tokens: formatTokenCount(turnTps.tokens), tps: turnTps.tokensPerSecond })
    : null;
  const copyTurnSummary = () => {
    if (!context && !turnTps) return;
    const summary = turnDetailsSummary(context, {
      title: t("answerCard.turnDetails.title"),
      filesHeading: t("answerCard.turnDetails.filesHeading"),
      readFiles: turnReadFilesLine ?? "",
      moreFiles: turnTruncatedFilesLine ?? "",
      commandsHeading: t("answerCard.turnDetails.commandsHeading"),
      moreCommands: turnTruncatedCommandsLine ?? "",
      exit: turnExitLabel,
      plan: text => t("answerCard.context.plan", { text }),
      tps: reading => t("answerCard.turnDetails.tps", { tokens: formatTokenCount(reading.tokens), tps: reading.tokensPerSecond }),
    }, turnTps);
    void copyText(summary).then(() => setTurnCopyFailed(false)).catch(() => setTurnCopyFailed(true));
  };
  // The reply is always stored on the session; the entry exists only while it has text.
  // A desktop dialog stays readable; a phone sheet uses the full width.
  const replyMaxWidth = Platform.OS === "web" && width >= 720 ? 720 : undefined;
  // Reserve one hint row so the card does not jump when the hint appears or clears.
  // A hint that needs a second line grows once, on purpose.
  const hintHeight = tokens.fs(16);
  const focusProps = (id: string) => Platform.OS === "web" ? {
    onFocus: () => setFocused(id),
    onBlur: () => setFocused(current => current === id ? null : current),
  } : {};
  const focusStyle = (id: string) => Platform.OS === "web" ? {
    outlineStyle: focused === id ? "solid" : "none", outlineWidth: 2, outlineOffset: -2, outlineColor: tokens.accent,
  } as ViewStyle : undefined;
  // Focus events bubble (focusin), so the stem takes the ring only when it is the target;
  // a Multiple or Clear control inside it must keep its own ring.
  const stemFocusProps = (id: string) => Platform.OS === "web" ? {
    tabIndex: -1 as const,
    onFocus: (event: { target: unknown; currentTarget: unknown }) => {
      if (event.target === event.currentTarget) setFocused(id);
    },
    onBlur: (event: { target: unknown; currentTarget: unknown }) => {
      if (event.target === event.currentTarget) setFocused(current => current === id ? null : current);
    },
  } : {};
  // One entry, two places: after the context lines when they are drawn, otherwise in the
  // card header so a queue card without a cached context block still offers it.
  const replyButton = <Pressable
    ref={(node: View | null) => {
      replyEntry.current = node as unknown as HTMLElement | null;
      if (node) replyEntryReply.current = replyIdentity;
    }}
    {...focusProps("option-reply-open")}
    testID="option-reply-open"
    accessibilityRole="button"
    accessibilityState={{ expanded: replyOpen }}
    accessibilityHint={t("answerCard.replyViewer.title")}
    onPress={() => {
      if (!replyIdentity) return;
      // A new open batch retires the previous close's pending focus callback.
      if (replyFocusTimer.current !== null) { clearTimeout(replyFocusTimer.current); replyFocusTimer.current = null; }
      replyBatch.current += 1;
      setOpenQuestionPicker(null);
      setOpenTurnDetails(null);
      setOpenReplyCard({ card: cardKey, reply: replyIdentity, batch: replyBatch.current });
    }}
    style={[focusStyle("option-reply-open"), { alignSelf: "flex-start", justifyContent: "center", ...(compact || Platform.OS !== "web" ? { minHeight: 44 } : {}) }]}
  >
    <Text style={{ ...contextLine, color: tokens.accent, textDecorationLine: "underline" }}>{t("answerCard.replyViewer.open")}</Text>
  </Pressable>;
  // Web Pressable reports keyboard activation as a key event or a zero-detail click;
  // a pointer press carries its pointer type or a non-zero click count.
  const pressedByKeyboard = (event: unknown): boolean => {
    if (Platform.OS !== "web") return false;
    const input = (event as { nativeEvent?: { key?: string; detail?: number; pointerType?: string } } | undefined)?.nativeEvent;
    return !input?.pointerType && (!!input?.key || input?.detail === 0);
  };
  const focus = (testId: string) => {
    setTimeout(() => {
      const current = getOptionSessionAt(agentId, at);
      if (current?.at !== at || (current.readOnly && !testId.startsWith("option-followup-") && testId !== "option-hold-undo") || current.sending || (blocked || runningBlocked)) return;
      if (Platform.OS === "web") {
        const node = root.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) ?? null;
        node?.focus({ preventScroll: true });
        revealPopoverRow(node);
      }
      else if (testId === "option-custom-input") customInput.current?.focus();
    }, 0);
  };
  // "Not options" asks in place: the first press only arms the confirmation on this card and
  // question; Cancel or Escape puts the question back; only "Yes, close" retires the card.
  // The row only exists while the card offers it, so focus it directly instead of going
  // through the send guards, which also refuse focus while the agent is running.
  const focusDismissControl = (testId: string, target: { key: string; index: number; set: OptionSession["set"] }) => {
    if (Platform.OS !== "web") return;
    setTimeout(() => {
      // The handoff belongs to the card and question that asked. A switch or replacement
      // before the timer runs must not pull focus onto another question's same-named button.
      const current = getOptionSessionAt(agentId, at);
      if (mountedFocusKey.current !== target.key || current?.at !== at || current.set !== target.set
        || current.activeQuestion !== target.index) return;
      const node = root.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) ?? null;
      node?.focus({ preventScroll: true });
      revealPopoverRow(node);
    }, 0);
  };
  const dismissConfirmStillValid = (pending: NonNullable<typeof dismissConfirm>) => {
    const current = getOptionSessionAt(agentId, at);
    return !!current && current.at === at && pending.key === cardKey
      && current.activeQuestion === pending.index && current.set === pending.set
      && pending.latestReply === latestAssistantReplyAt(agentId)
      && !current.dismissed && !current.superseded && !current.readOnly && !current.postSend
      && !current.sending && current.sendState !== "sending" && current.holdUntil === null && current.sendState !== "queued";
  };
  const openDismissConfirm = () => {
    // Arm only the question set and reply this render is showing. A stale button callback
    // must not hand a newer card's identity to the confirmation.
    const current = getOptionSessionAt(agentId, at);
    if (!session || current?.at !== at || current.set !== session.set || latestAssistantReplyAt(agentId) !== latestReplyAt) return;
    setRephraseOpen(null);
    setRephraseError(null);
    setDismissConfirm({ key: cardKey, index, set: session.set, latestReply: latestReplyAt });
    focusDismissControl("option-dismiss-yes", { key: cardKey, index, set: session.set });
  };
  const cancelDismissConfirm = () => {
    const pending = dismissConfirm;
    setDismissConfirm(null);
    if (pending) focusDismissControl("option-dismiss", pending);
  };
  const closeDismissedCard = () => {
    const pending = dismissConfirm;
    setDismissConfirm(null);
    // Re-check against the live card right before closing: a reply or question set that
    // replaced this one while the confirmation was open must not be dismissed by stale arming.
    if (!pending || !dismissConfirmStillValid(pending)) return;
    dismiss(agentId, at);
  };
  // Record where the pressed control sits inside the card's own scroll area, so the layout
  // effect can put it back after the height above it changes.
  const captureScrollAnchor = (testID: string) => {
    if (Platform.OS !== "web") return;
    const card = root.current;
    const node = card?.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
    if (!node) return;
    const scroller = (node.closest?.('[data-testid="option-question-scroll"]')
      ?? node.closest?.('[data-testid="answer-queue-card-scroll"]')) as HTMLElement | null;
    if (!scroller) return;
    scrollAnchor.current = {
      testID,
      scrollerTestID: scroller.getAttribute?.("data-testid") ?? "option-question-scroll",
      top: node.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
      scrollTop: scroller.scrollTop,
    };
  };
  // Both live in this component, never in settings: the stored card identity makes a new
  // card or a replacement reply start expanded, and a reveal also carries the question visit.
  const toggleTitlesOnly = () => {
    if (!session) return;
    captureScrollAnchor("option-titles-toggle");
    setTitlesOnly({ key: cardKey, set: session.set, on: !titlesOnlyOn });
  };
  const toggleOptionDetails = (letter: string) => {
    if (!session) return;
    captureScrollAnchor(`option-details-${letter}`);
    setOpenDetails({ key: cardKey, set: session.set, index, visit: visitRef.current, letters: { ...(revealedDetails ?? {}), [letter]: !detailsOpen(letter) } });
  };
  const prepareQuestionSwitch = () => {
    if (Platform.OS !== "web") return;
    const card = root.current;
    if (!card?.style || typeof card.getBoundingClientRect !== "function") return;
    const switchingReadOnly = !!session?.readOnly;
    const interruptedHeight = !switchingReadOnly && activeTransition.current ? card.getBoundingClientRect().height : null;
    const scroller = card.closest?.<HTMLElement>('[data-testid="agent-chat-scroll"]') ?? null;
    const scrollTop = scroller?.scrollTop ?? 0;
    const sendTransitionActive = switchingReadOnly && !!activeTransition.current;
    if (switchingReadOnly) readOnlyTransition.current?.();
    else activeTransition.current?.();
    transition.current?.restore();
    transition.current = null;
    const anchor = scroller?.style.overflowAnchor;
    if (scroller && !sendTransitionActive) scroller.style.overflowAnchor = "none";
    const previous = { height: card.style.height, overflow: card.style.overflow, position: card.style.position };
    const cardRect = card.getBoundingClientRect();
    const height = interruptedHeight ?? cardRect.height;
    const content = card.querySelector<HTMLElement>('[data-testid="option-question-content"]');
    const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let old: HTMLElement | null = null;
    if (!reduced && content && typeof card.animate === "function") {
      const contentRect = content.getBoundingClientRect();
      old = content.cloneNode(true) as HTMLElement;
      old.setAttribute("aria-hidden", "true");
      old.setAttribute("inert", "");
      old.setAttribute("data-testid", "");
      old.querySelectorAll("[data-testid], [id]").forEach(node => { node.removeAttribute("data-testid"); node.removeAttribute("id"); });
      Object.assign(old.style, { position: "absolute", top: `${contentRect.top - cardRect.top - card.clientTop}px`, left: `${contentRect.left - cardRect.left - card.clientLeft}px`, width: `${contentRect.width}px`, pointerEvents: "none", margin: "0", zIndex: "1" });
      if (!switchingReadOnly) {
        card.style.position = "relative";
        card.style.height = `${height}px`;
        card.style.overflow = "hidden";
      }
      card.appendChild(old);
    }
    const restore = () => {
      old?.remove();
      if (!switchingReadOnly) {
        card.style.height = previous.height;
        card.style.overflow = previous.overflow;
        card.style.position = previous.position;
      }
      if (scroller && !sendTransitionActive) scroller.style.overflowAnchor = anchor ?? "";
    };
    if (scroller) scroller.scrollTop = scrollTop;
    transition.current = { index, height, old, card, scroller, scrollTop, restore, readOnly: switchingReadOnly };
  };
  const cancelUnchangedSwitch = (nextIndex: number) => {
    if (nextIndex !== index) return;
    transition.current?.restore();
    transition.current = null;
  };
  const switchQuestion = (nextIndex: number) => {
    if (navigationDisabled || nextIndex === index || !session.set.questions[nextIndex]) return;
    setNoteEditing(null);
    setRephraseOpen(null);
    setRephraseText("");
    setRephraseError(null);
    if (readOnly) {
      resetPopoverScroll();
      prepareQuestionSwitch();
      setViewed({ agentId, at, index: nextIndex });
      return;
    }
    const current = getOptionSessionAt(agentId, at);
    if (!current || !isReachable(current) || current.at !== at || current.readOnly || current.sending || current.activeQuestion === nextIndex) return;
    resetPopoverScroll();
    prepareQuestionSwitch();
    setActiveQuestion(agentId, nextIndex, at);
  };
  const prepareSend = (clearSendFocus = false) => {
    if (Platform.OS !== "web") return;
    const card = root.current;
    if (!card?.style || typeof card.getBoundingClientRect !== "function") return;
    activeTransition.current?.();
    const scroller = card.closest?.<HTMLElement>('[data-testid="agent-chat-scroll"]') ?? null;
    const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const old = !reduced && typeof card.cloneNode === "function" ? card.cloneNode(true) as HTMLElement : null;
    if (old) {
      if (clearSendFocus) {
        const send = old.querySelector<HTMLElement>('[data-testid="option-send"]');
        if (send) send.style.outlineStyle = "none";
      }
      old.setAttribute("aria-hidden", "true"); old.setAttribute("inert", "");
      old.removeAttribute?.("data-testid"); old.removeAttribute?.("id");
      old.querySelectorAll("[data-testid], [id]").forEach(node => { node.removeAttribute("data-testid"); node.removeAttribute("id"); });
    }
    pendingSend.current?.stop();
    const pending = { card, old, height: card.getBoundingClientRect().height, scroller, scrollTop: scroller?.scrollTop ?? 0, stop: () => {} };
    const observer = typeof globalThis.ResizeObserver === "function" ? new globalThis.ResizeObserver(() => {
      if (pendingSend.current === pending && !getOptionSessionAt(agentId, at)?.readOnly) pending.height = card.getBoundingClientRect().height;
    }) : null;
    pending.stop = () => observer?.disconnect();
    pendingSend.current = pending;
    observer?.observe(card);
  };
  const select = (letter: string, advance: boolean) => {
    const before = getOptionSessionAt(agentId, at);
    // A press belongs to the question that rendered the row, even if it has since advanced.
    if (!before || before.at !== at || before.activeQuestion !== index || disabled) return;
    // Multiple: a letter ticks or unticks and the card stays where it is, no advance, no focus move.
    if (before.multi[index] === true) { choose(agentId, index, letter, at); return; }
    const wasAnswered = before.choices[index] !== undefined;
    const previewPending = !wasAnswered && Object.keys(before.customConfirmed).length > 0 && before.set.questions.every((_, i) => i === index || before.choices[i] !== undefined) && preparePreview();
    if (advance && !wasAnswered && !previewPending) prepareQuestionSwitch();
    choose(agentId, index, letter, at, advance);
    const after = getOptionSessionAt(agentId, at);
    cancelUnchangedSwitch(after?.activeQuestion ?? index);
    if (!after || wasAnswered) return;
    if (after.activeQuestion !== index) resetPopoverScroll();
    if (missingQuestion(agentId, at) === null) { if (!previewPending) focus("option-send"); }
    else if (advance) focus(`option-row-${after.set.questions[after.activeQuestion]!.options[after.cursor[after.activeQuestion] ?? 0]!.letter}`);
  };
  const preparePreview = () => {
    if (Platform.OS !== "web") return false;
    const card = root.current;
    if (!card?.style || typeof card.getBoundingClientRect !== "function") return false;
    activeTransition.current?.();
    const scroller = card.closest?.<HTMLElement>('[data-testid="agent-chat-scroll"]') ?? null;
    const anchor = scroller?.style.overflowAnchor ?? "";
    if (scroller) scroller.style.overflowAnchor = "none";
    const height = card.getBoundingClientRect().height;
    pendingPreview.current = { card, height, scroller, scrollTop: scroller?.scrollTop ?? 0, anchor, previousHeight: card.style.height, previousOverflow: card.style.overflow };
    card.style.height = `${height}px`;
    card.style.overflow = "hidden";
    return true;
  };
  const openAndFocusCustom = () => {
    const current = getOptionSessionAt(agentId, at);
    if (!current || current.at !== at || current.activeQuestion !== index || disabled) return;
    if (!current.customOpen[index]) {
      setNoteEditing(null);
      prepareResize(true);
      pendingCustomFocus.current = true;
      openCustom(agentId, index, at);
      setTimeout(() => {
        if (!pendingCustomFocus.current) return;
        pendingCustomFocus.current = false;
        const latest = getOptionSessionAt(agentId, at);
        if (latest?.at !== at || latest.activeQuestion !== index || !latest.customOpen[index] || latest.readOnly || latest.sending) return;
        if (Platform.OS === "web") {
          const node = root.current?.querySelector<HTMLElement>('[data-testid="option-custom-input"]') ?? null;
          node?.focus({ preventScroll: true });
          revealPopoverRow(node);
        }
        else customInput.current?.focus();
      }, 0);
    } else if (customInput.current && typeof customInput.current.focus === "function") {
      if (Platform.OS === "web") {
        const node = customInput.current as unknown as HTMLElement;
        node.focus({ preventScroll: true });
        revealPopoverRow(node);
      }
      else customInput.current.focus();
    } else focus("option-custom-input");
  };
  const prepareResize = (opening: boolean) => {
    if (Platform.OS !== "web") return;
    const card = root.current;
    if (!card?.style || typeof card.getBoundingClientRect !== "function") return;
    // Keep the opening snapshot when a size callback arrives before its commit.
    if (pendingResize.current) return;
    const row = card.querySelector<HTMLElement>(`[data-testid="option-row-${customLetter}"]`);
    if (!row || typeof row.getBoundingClientRect !== "function") return;
    const input = opening ? null : customInput.current as unknown as HTMLElement | null;
    const height = card.getBoundingClientRect().height;
    const rowHeight = row.getBoundingClientRect().height;
    const inputHeight = input?.getBoundingClientRect?.().height ?? 0;
    activeTransition.current?.();
    const scroller = card.closest?.<HTMLElement>('[data-testid="agent-chat-scroll"]') ?? null;
    const anchor = scroller?.style.overflowAnchor ?? "";
    if (scroller) scroller.style.overflowAnchor = "none";
    pendingResize.current = { card, row, input, opening, height, rowHeight, inputHeight, scroller, scrollTop: scroller?.scrollTop ?? 0, anchor, previousHeight: card.style.height, previousOverflow: card.style.overflow };
    card.style.height = `${height}px`;
    card.style.overflow = "hidden";
  };
  const resizeCustomInput = (height: number) => {
    const current = getOptionSessionAt(agentId, at);
    if (current?.at !== at || current.activeQuestion !== index) return;
    if (customInputHeight(height) === customInputHeight(currentInputState.height)) return;
    prepareResize(false);
    updateInputState({ height });
  };
  const confirmCustomInput = () => {
    const current = getOptionSessionAt(agentId, at);
    if (current?.at !== at || current.activeQuestion !== index || !current.customOpen[index] || current.readOnly || current.sending) return;
    pendingCustomFocus.current = false;
    const wasAnswered = current.choices[index] !== undefined;
    const previewPending = !wasAnswered && !!current.customDrafts[index]?.trim() && current.set.questions.every((_, i) => i === index || current.choices[i] !== undefined) && preparePreview();
    if (!wasAnswered && !previewPending) prepareQuestionSwitch();
    const result = confirmCustom(agentId, index, at);
    cancelUnchangedSwitch(getOptionSessionAt(agentId, at)?.activeQuestion ?? index);
    if (result === "blank") updateInputState({ empty: true });
    else if (result === "confirmed") {
      updateInputState({ empty: false });
      if (!wasAnswered) {
        const after = getOptionSessionAt(agentId, at);
        if (after && missingQuestion(agentId, at) === null) { if (!previewPending) focus("option-send"); }
        else if (after) focus(`option-row-${after.set.questions[after.activeQuestion]!.options[after.cursor[after.activeQuestion] ?? 0]!.letter}`);
      }
    }
  };
  const handleCustomKey = (event: KeyboardEvent) => {
    if (replyOpen || decisionsOpen || projectDecisionsOpen || pickerOpen || turnOpen || disabled || event.defaultPrevented || event.key !== "Enter" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    const current = getOptionSessionAt(agentId, at);
    if (current?.at !== at || current.activeQuestion !== index || !current.customOpen[index] || current.readOnly || current.sending) return;
    event.preventDefault(); event.stopPropagation();
    confirmCustomInput();
  };
  customKeyHandler.current = handleCustomKey;
  const keyboardProps = Platform.OS === "web" ? {
    ref: (node: View | null) => { root.current = node as unknown as HTMLElement | null; },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      // The reply viewer, the turn panel, the question picker and the decisions popovers own
      // their keys while open.
      if (replyOpen || decisionsOpen || projectDecisionsOpen || pickerOpen || turnOpen) return;
      // A pending dismissal owns Escape anywhere in the card, not only on the confirmation row.
      // A child that already handled the key, or an input-method composition, keeps it.
      if (dismissConfirmOpen && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
        event.preventDefault(); event.stopPropagation();
        cancelDismissConfirm();
        return;
      }
      if (disabled || event.defaultPrevented || getOptionSessionAt(agentId, at)?.at !== at || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
      const target = event.target as HTMLElement;
      if (isInlineLink(target) || target.closest?.("[data-answer-card-block]")?.hasAttribute?.("data-answer-card-block")) return;
      if (target.getAttribute?.("data-testid") === "option-custom-input" || target.closest?.('[data-testid="option-custom-input"]')?.getAttribute?.("data-testid") === "option-custom-input") return;
      if (event.key.length === 1 && (/^[a-h]$/i.test(event.key) || event.key.toUpperCase() === customLetter)) {
        // While "Yes, close" is asking, letters must not answer, advance or open the Other field.
        if (dismissConfirmOpen) return;
        // A held letter key repeats keydown; one physical press must tick once, not toggle back.
        if (event.repeat) return;
        if (target.isContentEditable || target.closest("input, textarea")) return;
        const letter = event.key.toUpperCase();
        if (letter === customLetter) {
          event.preventDefault(); event.stopPropagation();
          openAndFocusCustom();
        } else if (question.options.some(option => option.letter === letter)) {
          event.preventDefault(); event.stopPropagation();
          select(letter, true);
        }
        return;
      }
      if (!target.closest('[data-testid^="option-row-"]')) return;
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault(); event.stopPropagation();
        const current = question.options.findIndex(option => target.getAttribute("data-testid") === `option-row-${option.letter}`);
        const next = Math.max(0, Math.min(question.options.length - 1, current + (event.key === "ArrowUp" ? -1 : 1)));
        moveCursor(agentId, index, next - (session.cursor[index] ?? 0), at);
        focus(`option-row-${question.options[next]!.letter}`);
      }
    },
  } : {};
  const renderQuestion = (index: number, measure = false) => {
    const question = session.set.questions[index]!;
    const display = answerCardText(question);
    const markdownProps = { tokens, linkHint: t("answerCard.openLinkHint"), interactive: !measure };
    const renderBlock = (kind: "code" | "table", text: string, key: number) => <CardTextBlock key={key} kind={kind} text={text}
      tokens={tokens} interactive={!measure} linkHint={t("answerCard.openLinkHint")} label={t(kind === "code" ? "answerCard.codeBlock" : "answerCard.tableBlock")} />;
    const stem = answerCardStemParts(display, question);
    const rephraseChange = session.rephrase?.changed.find(change => change.number === number(index));
    const hasHeading = stem[0]?.kind === "text";
    const customLetter = getOptionSessionAt(agentId, at)?.at === at ? customLetterFor(agentId, index, at)! : customAnswerLetter(question);
    const customOpen = !!session.customOpen[index];
    const fallback = readOnly && !confirmedChange && !followupAvailable ? (postSend?.original ?? session) : session;
    const displayedChoices = confirmedChange?.choices ?? fallback.choices;
    const displayedMulti = confirmedChange?.multi ?? fallback.multi;
    const displayedCustom = confirmedChange?.customConfirmed ?? fallback.customConfirmed;
    const customConfirmed = displayedCustom[index];
    const multi = displayedMulti[index] === true;
    const chosenLetters = choiceLetters(displayedChoices[index] ?? "");
    // A cap applies only while Multiple is on. At the cap the remaining rows are drawn
    // muted with a hint that names the cap, but they stay pressable: the extra letter has
    // to be able to enter the answer, or a cap the parser misread would trap the reader.
    const choiceCap = question.maxChoices;
    const capFull = multi && choiceCap !== undefined && chosenLetters.length >= choiceCap;
    const capHint = choiceCap !== undefined ? t("answerCard.multiLimitHint", { count: choiceCap }) : undefined;
    const previous = previousDecisions.get(index);
    const recalled = previous ? mapRecalledLetters(previous, question.options) : null;
    const sameChoice = customConfirmed === undefined && recalled !== null
      && recalled.length === chosenLetters.length && recalled.every(letter => chosenLetters.includes(letter));
    const reuse = !disabled && recalled && customConfirmed === undefined && !chosenLetters.length ? () => {
      const current = getOptionSessionAt(agentId, at);
      if (current?.set !== session.set || !isReachable(current) || (queue && !queue.isCurrent())) return;
      reuseOptionAnswer(agentId, index, recalled, at);
    } : undefined;
    const pinnedText = preferences.pinnedOptionText;
    const pinnedKey = pinnedOptionKey(pinnedText);
    const pinnedMatches = pinnedKey ? question.options.filter(option => normalizeRecallText(option.text) === pinnedKey) : [];
    const editablePinnedQuestion = () => {
      const current = getOptionSessionAt(agentId, at);
      if (disabled || mountedFocusKey.current !== cardKey || current?.set !== session.set || current.activeQuestion !== index
        || !isReachable(current) || current.dismissed || current.superseded || current.readOnly || current.sending
        || current.holdUntil !== null || (current.sendState !== "idle" && current.sendState !== "undone")
        || (queue && !queue.isCurrent())) return null;
      return current;
    };
    const pinAction = (id: string, text: string, onPress: () => void, accessibilityLabel?: string) => (
      <Pressable key={id} {...focusProps(id)} testID={id} accessibilityRole="button" accessibilityLabel={accessibilityLabel}
        onPress={onPress} style={[{ alignSelf: "flex-start", maxWidth: "100%", minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }, focusStyle(id)]}>
        <Text style={{ ...muted, color: tokens.foreground, lineHeight: tokens.fs(17), fontWeight: "600" }}>{text}</Text>
      </Pressable>
    );
    const multiToggle = readOnly
      ? (multi ? <Text testID={measure ? undefined : "option-multi-flag"} style={muted}>{t("answerCard.multiple")}</Text> : null)
      : <Pressable {...focusProps("option-multi-toggle")} testID={measure ? undefined : "option-multi-toggle"} accessibilityRole="checkbox" accessibilityState={{ checked: multi, disabled }} accessibilityLabel={t("answerCard.multiple")} disabled={disabled} onPress={() => toggleMulti(agentId, index, at)} style={[{ minHeight: queue ? 44 : 30, justifyContent: "center", paddingHorizontal: 8, borderRadius: 15, borderWidth: 1, borderColor: multi ? tokens.accent : tokens.border, backgroundColor: multi ? tokens.accentBg : "transparent" }, focusStyle("option-multi-toggle")]}>
        <Text style={{ ...muted, color: multi ? tokens.accent : tokens.foregroundMuted, fontWeight: multi ? "700" : "400" }}>{multi ? `✓ ${t("answerCard.multiple")}` : t("answerCard.multiple")}</Text>
      </Pressable>;
    // Only the current question is drawn, so this sits beside Multiple and clears just it.
    const clearControl = !readOnly && !disabled && !postSend && (chosenLetters.length > 0 || customConfirmed !== undefined) ? (
      <Pressable {...focusProps("option-clear-question")} testID={measure ? undefined : "option-clear-question"} accessibilityRole="button"
        onPress={() => {
          const current = getOptionSessionAt(agentId, at);
          if (!current || current.at !== at || current.activeQuestion !== index || current.readOnly || current.sending) return;
          if (current.choices[index] === undefined && current.customConfirmed[index] === undefined) return;
          clearChoice(agentId, index, at);
          const after = getOptionSessionAt(agentId, at);
          if (!after || after.choices[index] !== undefined || after.customConfirmed[index] !== undefined) return;
          const first = after.set.questions[index]?.options[0];
          if (first) focus(`option-row-${first.letter}`);
        }}
        style={[{ minHeight: queue ? 44 : 30, justifyContent: "center", paddingHorizontal: 8 }, focusStyle("option-clear-question")]}>
        <Text style={{ ...muted, color: tokens.accent, fontWeight: "600" }}>{t(multi ? "answerCard.clearMultiQuestion" : "answerCard.clearQuestion")}</Text>
      </Pressable>
    ) : null;
    return (
        <Animated.View key={index} testID={measure ? undefined : "option-question-content"} style={{ opacity: Platform.OS !== "web" ? fade : 1, gap: 8 }}>
          <View testID={measure ? undefined : "option-question-stem"} {...stemFocusProps("option-question-stem")} style={[focusStyle("option-question-stem"), { flexDirection: "row", alignItems: "flex-start", gap: 8 }]}>
            <CardStemMarkdown {...markdownProps} text={hasHeading ? stem[0]!.text.trim() : ""} selectable style={{ ...label, fontWeight: "700", marginBottom: 4, flex: 1, minWidth: 0 }} />
            {multiToggle}
            {clearControl}
          </View>
          {(hasHeading ? stem.slice(1) : stem).map(({ kind, text }, i) => kind !== "text" ? renderBlock(kind, text, i)
            : text.trim() ? <CardStemMarkdown key={i} {...markdownProps} text={text.trim()} selectable style={{ ...label, fontWeight: "700" }} /> : null)}
          {rephraseChange ? <Text testID={measure ? undefined : "option-rephrase-changed"} style={{ ...muted, fontWeight: "600" }}>
            {t("answerCard.rephraseChanged", { letters: rephraseChange.letters.join(" / ") })}
          </Text> : null}
          {previous ? (
            <LastDecisionHint
              match={previous}
              chosenText={!chosenLetters.length || customConfirmed !== undefined || sameChoice
                ? undefined
                : chosenLetters.map(letter => question.options.find(option => option.letter === letter)?.text).filter((text): text is string => !!text).join("; ")}
              onReuse={reuse}
              tokens={tokens}
            />
          ) : null}
          {pinnedMatches.length && pinnedText ? (
            <View style={{ gap: 4 }}>
              <Text testID={measure ? undefined : "option-pinned-hint"} selectable style={{ ...muted, lineHeight: tokens.fs(17) }}>
                {t("answerCard.pinnedOptionHint", { text: pinnedText })}
              </Text>
              {!disabled ? <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 8 }}>
                {pinnedMatches.filter(option => !chosenLetters.includes(option.letter)).map(({ letter }) => (
                  pinAction(`option-pinned-select-${letter}`, t("answerCard.selectPinnedOption", { letter }), () => {
                    const current = editablePinnedQuestion();
                    if (!current || getEnhancerPreferences().pinnedOptionText !== pinnedText
                      || choiceLetters(current.choices[index] ?? "").includes(letter)) return;
                    choose(agentId, index, letter, at, false);
                  })
                ))}
                {pinAction("option-unpin", t("answerCard.unpinOption"), () => {
                  if (editablePinnedQuestion() && getEnhancerPreferences().pinnedOptionText === pinnedText) {
                    void updateEnhancerPreferences({ pinnedOptionText: null });
                  }
                })}
              </View> : null}
            </View>
          ) : null}
          {question.options.map(option => {
            const selected = chosenLetters.includes(option.letter);
            const { title, explanation } = splitOptionExplanation(option, display);
            const main = cardMarkdown(title);
            const details = explanation.map(part => ({ ...part, inline: part.kind === "text" ? cardMarkdown(part.text) : null }));
            const plain = [plainCardMarkdown(main), ...details.map(({ inline, text }) => inline ? plainCardMarkdown(inline) : text)].join("\n");
            const optionLabel = t("answerCard.optionLabel", { letter: option.letter, text: plain });
            // Titles-only hides the explanation text below the first line, never the letter,
            // the tick, the Recommended badge or the checkbox. The accessible name and the
            // copy text stay the full option (`plain` above).
            const detailsShown = !titlesOnlyOn || detailsOpen(option.letter);
            const canReveal = titlesOnlyOn && details.length > 0;
            // At the cap an unselected row is only marked as one over the limit: it keeps
            // the muted fill and gains a hint, but it is not disabled, because the reader
            // must be able to tick past a cap that turns out to be a misread.
            const rowDisabled = disabled;
            const dim = readOnly || (capFull && !selected);
            const rowStyle = { minHeight: 48, flexDirection: "row" as const, alignItems: "center" as const, gap: 10, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: dim ? tokens.border : selected ? tokens.accent : tokens.border, backgroundColor: fills.row[dim ? "readOnly" : selected ? "selected" : "editable"] };
            const contents = <>
              {multi ? <Text testID={measure ? undefined : `option-check-${option.letter}`} accessibilityElementsHidden importantForAccessibility="no" style={{ ...label, color: dim ? tokens.foregroundMuted : selected ? tokens.accent : tokens.foregroundMuted, fontWeight: "700" }}>{selected ? "☑" : "☐"}</Text> : null}
              <Text style={{ ...label, color: dim ? tokens.foregroundMuted : selected ? tokens.accent : tokens.foregroundMuted, fontWeight: "700", overflow: "hidden", borderWidth: 1, borderColor: dim ? tokens.border : selected ? tokens.accent : tokens.border, borderRadius: 5, paddingHorizontal: 7, paddingVertical: 3 }}>{option.letter}</Text>
              <View style={{ flex: 1, minWidth: 0 }} {...(Platform.OS === "web" ? { dataSet: { optionText: true } } : {})}>
                <InlineCardMarkdown {...markdownProps} parts={main} style={label} />
                {detailsShown ? details.map(({ inline }, i) => inline ? <InlineCardMarkdown key={i} {...markdownProps} parts={inline} style={muted} /> : null) : null}
              </View>
              {option.recommended ? <Text style={{ ...muted, color: dim ? tokens.foregroundMuted : recommendedBadgeColor(tokens), overflow: "hidden", borderRadius: 10, backgroundColor: dim ? "transparent" : tokens.accentBg, paddingHorizontal: 8, paddingVertical: 3 }}>{t("answerCard.recommended")}</Text> : null}
              {selected && !multi ? <Text style={{ ...label, color: dim ? tokens.foregroundMuted : tokens.accent, fontWeight: "700" }}>✓</Text> : null}
            </>;
            const state = multi ? { checked: selected, disabled: rowDisabled } : { selected, disabled: rowDisabled };
            const row = readOnly
              ? <View testID={measure ? undefined : `option-row-${option.letter}`} {...readOnlyOptionProps(optionLabel, selected, multi)} style={rowStyle}>{contents}</View>
              : <Pressable {...focusProps(`option-row-${option.letter}`)} testID={`option-row-${option.letter}`} accessibilityRole={multi ? "checkbox" : "button"} accessibilityState={state} accessibilityLabel={optionLabel} accessibilityHint={capFull && !selected ? capHint : undefined} disabled={rowDisabled} onPress={event => {
                if (Platform.OS === "web") {
                  const target = event?.target as unknown as Element | undefined;
                  if (isInlineLink(target)) return;
                  const text = target?.closest?.('[data-option-text]');
                  const selection = text && globalThis.getSelection?.();
                  if (selection && !selection.isCollapsed && text.contains(selection.anchorNode)) return;
                }
                // Web Pressable reports keyboard activation as a key event or a zero-detail click.
                // Choose here exactly once, regardless of how the host implements Enter.
                const input = event?.nativeEvent as { key?: string; detail?: number; pointerType?: string } | undefined;
                const keyboard = Platform.OS === "web" && !input?.pointerType && (!!input?.key || input?.detail === 0);
                select(option.letter, keyboard);
              }} style={[rowStyle, focusStyle(`option-row-${option.letter}`)]}>{contents}</Pressable>;
            const pinKey = !disabled && selected && customConfirmed === undefined ? pinnedOptionKey(option.text) : null;
            return <React.Fragment key={option.letter}>
              {row}
              {/* Sibling of the option row, never inside it: pressing the reveal must not
                  select the option or send. It keeps a 44 px target and says which state it
                  is in, so a collapse never reads as "this option has no explanation". */}
              {canReveal ? <Pressable {...focusProps(`option-details-${option.letter}`)} testID={measure ? undefined : `option-details-${option.letter}`}
                accessibilityRole="button" accessibilityState={{ expanded: detailsShown }}
                accessibilityLabel={t(detailsShown ? "answerCard.hideDetailsLabel" : "answerCard.showDetailsLabel", { letter: option.letter })}
                onPress={() => toggleOptionDetails(option.letter)}
                style={[{ alignSelf: "flex-start", justifyContent: "center", minHeight: 44, paddingHorizontal: 8 }, focusStyle(`option-details-${option.letter}`)]}>
                <Text style={{ ...muted, textDecorationLine: "underline" }}>{t(detailsShown ? "answerCard.hideDetails" : "answerCard.showDetails")}</Text>
              </Pressable> : null}
              {pinKey && pinKey !== pinnedKey ? pinAction(`option-pin-${option.letter}`, t("answerCard.pinOption"), () => {
                const current = editablePinnedQuestion();
                if (!current || current.customConfirmed[index] !== undefined
                  || !choiceLetters(current.choices[index] ?? "").includes(option.letter)
                  || pinnedOptionKey(getEnhancerPreferences().pinnedOptionText) === pinKey) return;
                void updateEnhancerPreferences({ pinnedOptionText: option.text });
              }, t("answerCard.pinOptionLabel", { letter: option.letter })) : null}
              {detailsShown ? details.map(({ kind, text }, i) => kind !== "text" ? renderBlock(kind, text, i) : null) : null}
            </React.Fragment>;
          })}
          {!readOnly && multi && choiceCap !== undefined ? (
            <Text testID={measure ? undefined : "option-multi-limit"} accessibilityLiveRegion="polite" style={muted}>
              {t("answerCard.multiLimit", { count: choiceCap })}
            </Text>
          ) : null}
          {!readOnly && choiceCap !== undefined && session.limitNotices?.[index] === "trimmed" ? (
            <Text testID={measure ? undefined : "option-multi-limit-trimmed"} accessibilityLiveRegion="polite" style={muted}>
              {t("answerCard.multiLimitTrimmed", { count: choiceCap })}
            </Text>
          ) : null}
          {question.extraLetters?.length ? (
            <Text testID={measure ? undefined : "option-extra-letters"} style={muted}>
              {t("answerCard.extraLetters", { letters: question.extraLetters.join(t("answerCard.questionListSeparator")) })}
            </Text>
          ) : null}
          {(() => {
            const rowId = `option-row-${customLetter}`;
            const customFocused = focused === rowId || focused === "option-custom-input";
            const customSelected = customConfirmed !== undefined;
            const customText = customConfirmed ?? t("answerCard.other");
            const rowStyle = { minHeight: 44, flexDirection: "row" as const, alignItems: "flex-start" as const, gap: 10, paddingHorizontal: customFocused ? 9 : 10, paddingVertical: 0, borderRadius: 8, borderWidth: customFocused ? 2 : 1, borderColor: readOnly ? tokens.border : customFocused ? (tokens.isDark ? tokens.foreground : tokens.accent) : customOpen ? (tokens.isDark ? tokens.foreground : withAlpha(tokens.accent, 0.55)) : tokens.border, backgroundColor: fills.row[readOnly ? "readOnly" : customOpen ? "selected" : "editable"] };
            const contents = <>
              <Text style={{ ...label, color: !readOnly && customOpen ? tokens.accent : tokens.foregroundMuted, fontWeight: "700", overflow: "hidden", borderWidth: 1, borderColor: !readOnly && customOpen ? tokens.accent : tokens.border, borderRadius: 5, paddingHorizontal: 7, paddingVertical: 3, marginTop: customFocused ? 8 : 9 }}>{customLetter}</Text>
              <View style={{ flex: 1, minWidth: 0 }}>
                {readOnly ? <Text selectable style={label}>{customText}</Text> : customOpen ? <>
                  <TextInput ref={setCustomInput} {...(Platform.OS === "web" ? { onFocus: (event: { stopPropagation(): void }) => { event.stopPropagation(); setFocused("option-custom-input"); }, onBlur: (event: { stopPropagation(): void }) => { event.stopPropagation(); setFocused(current => current === "option-custom-input" ? null : current); } } : {})} testID="option-custom-input" accessibilityLabel={t("answerCard.other")} placeholder={t("answerCard.otherHint")} value={session.customDrafts[index] ?? ""} onChangeText={text => { if (getOptionSessionAt(agentId, at)?.at === at) { setCustomDraft(agentId, index, text, at); if (text.trim()) updateInputState({ empty: false }); } }} multiline numberOfLines={1} editable={!disabled} onContentSizeChange={event => resizeCustomInput(event.nativeEvent.contentSize.height)} style={[{ ...label, fontSize: width <= 390 ? Math.max(16, tokens.fs(16)) : label.fontSize, padding: 0, borderWidth: 0, lineHeight: customLineHeight, paddingVertical: customPadding, minHeight: customMinHeight, maxHeight: customMaxHeight, height: customInputHeight(currentInputState.height), marginVertical: customFocused ? -2 : -1, textAlignVertical: "top" }, Platform.OS === "web" ? { outlineStyle: "none" } as unknown as ViewStyle : undefined]} />
                  {currentInputState.empty ? <Text testID="option-custom-empty" accessibilityLiveRegion="polite" style={{ ...muted, color: tokens.danger }}>{t("answerCard.otherEmpty")}</Text> : null}
                </> : <><Text style={label}>{t("answerCard.other")}</Text><Text style={muted}>{t("answerCard.otherHint")}</Text></>}
              </View>
              {readOnly && customSelected ? <Text style={{ ...label, color: tokens.foregroundMuted, fontWeight: "700" }}>✓</Text> : null}
            </>;
            return readOnly
              ? <View testID={measure ? undefined : rowId} {...readOnlyOptionProps(t("answerCard.optionLabel", { letter: customLetter, text: customText }), customSelected, multi)} style={rowStyle}>{contents}</View>
              : <Pressable {...focusProps(rowId)} {...(Platform.OS === "web" ? { "aria-pressed": customOpen } : {})} testID={rowId} accessibilityRole="button" accessibilityState={{ selected: customOpen, disabled }} disabled={disabled} onPress={openAndFocusCustom} style={[rowStyle, Platform.OS === "web" ? { outlineStyle: "none" } as unknown as ViewStyle : undefined]}>{contents}</Pressable>;
          })()}
          {!readOnly && customOpen ? <Pressable {...focusProps("option-custom-confirm")} testID="option-custom-confirm" accessibilityRole="button" disabled={disabled} onPress={confirmCustomInput} style={[{ minHeight: 44, justifyContent: "center", alignItems: "center" }, focusStyle("option-custom-confirm")]}><Text style={label}>{t("answerCard.next")}</Text></Pressable> : null}
          {(() => {
            // A note belongs to the letter answer on this question; Other's own body is
            // already the sentence, so that answer never offers a second one.
            const noteKey = `${cardKey}:${index}`;
            // A change follow-up edits the answer that was actually sent, so it shows the
            // frozen note and offers no note controls; the editable draft belongs to the
            // original card.
            const changeNotes = postSend?.kind === "change" ? answerFollowupNotes(postSend.original) : null;
            const note = changeNotes !== null ? changeNotes[index] ?? "" : session.notes[index] ?? "";
            if (readOnly || disabled || !chosenLetters.length || customConfirmed !== undefined || customOpen) return null;
            if (changeNotes !== null) return note
              ? <Text testID="option-note-text" selectable numberOfLines={1} ellipsizeMode="tail" style={muted}>{note}</Text>
              : null;
            const noteAction = (id: string, title: string, onPress: () => void) => (
              <Pressable key={id} {...focusProps(id)} testID={id} accessibilityRole="button" onPress={onPress}
                style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }, focusStyle(id)]}>
                <Text style={{ ...muted, color: tokens.foreground, fontWeight: "600" }}>{title}</Text>
              </Pressable>
            );
            if (noteEditing === noteKey) return <TextInput
              testID="option-note-input"
              accessibilityLabel={t("answerCard.addNote")}
              placeholder={t("answerCard.notePlaceholder")}
              value={note}
              maxLength={NOTE_MAX_LENGTH}
              multiline={false}
              autoFocus
              editable={!disabled}
              onBlur={() => setNoteEditing(current => current === noteKey ? null : current)}
              onChangeText={text => setNote(agentId, index, text, at)}
              style={{ ...muted, minHeight: 44, paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, borderColor: tokens.border, borderRadius: 8, color: tokens.foreground, ...(Platform.OS === "web" ? { outlineStyle: "none" } as unknown as ViewStyle : {}) }}
            />;
            if (!note.trim()) return <Pressable {...focusProps("option-note-add")} testID="option-note-add" accessibilityRole="button"
              accessibilityLabel={t("answerCard.addNote")}
              onPress={() => { setNoteEditing(noteKey); focus("option-note-input"); }}
              style={[{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }, focusStyle("option-note-add")]}>
              <Text style={{ ...muted, color: tokens.foreground, fontWeight: "600" }}>{t("answerCard.addNote")}</Text>
            </Pressable>;
            return <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 }}>
              <Text testID="option-note-text" selectable numberOfLines={1} ellipsizeMode="tail" style={{ ...muted, flexShrink: 1 }}>{note}</Text>
              {noteAction("option-note-edit", t("answerCard.editNote"), () => { setNoteEditing(noteKey); focus("option-note-input"); })}
              {noteAction("option-note-clear", t("answerCard.clearNote"), () => { setNote(agentId, index, "", at); setNoteEditing(null); focus("option-note-add"); })}
            </View>;
          })()}
        </Animated.View>
    );
  };
  const insertSavedReply = (phrase: string) => {
    const target = latestComposer.current;
    if (!target) return;
    const { prompt, selection } = target;
    const start = selection ? Math.max(0, Math.min(selection.start, prompt.length)) : prompt.length;
    const previous = start > 0 ? prompt.charAt(start - 1) : "";
    target.insertText(previous !== "" && !/\s/.test(previous) ? ` ${phrase}` : phrase);
    focusComposer(target);
    onClose?.();
  };
  // Pinned cards keep saved replies in the scroll, below the options.
  const savedRepliesRow = !queue && !postSend && !readOnly && preferences.savedReplies.length > 0 ? <View testID="saved-replies-row" accessibilityLabel={t("answerStyle.savedRepliesLabel")} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: pinnedBody ? 0 : 16, paddingBottom: 12, ...(pinnedBody && !compactSheet ? { paddingTop: 12 } : {}) }}>
    {preferences.savedReplies.map((phrase, index) => <Pressable key={index} testID={`saved-reply-${index}`} accessibilityRole="button"
      accessibilityLabel={onClose ? t("answerStyle.savedReplyInsertAndClose", { phrase }) : phrase}
      {...(Platform.OS === "web" ? { onMouseDown: (event: React.MouseEvent) => event.preventDefault() } : {})}
      onPress={() => insertSavedReply(phrase)} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderWidth: 1, borderColor: tokens.border, borderRadius: 18 }}><Text style={label}>{phrase}</Text></Pressable>)}
  </View> : null;
  const positionLabel = (i: number) => t("answerCard.questionPosition", { position: i + 1, total: questionCount });
  const copyQuestionKey = `${cardKey}:${index}`;
  const copyQuestionStatus = questionCopy?.key === copyQuestionKey ? questionCopy.status : null;
  // Reading the card is not enough: the question must still be the live one, not already
  // sent and not in a send countdown, or the copy would hand over text that is no longer waiting.
  const copyQuestionAvailable = !readOnly && !postSend && !session.dismissed && !session.superseded
    && !session.sending && session.sendState !== "sending" && session.sendState !== "queued"
    && session.holdUntil === null && (!queue || queue.isCurrent());
  const copyQuestionLabel = copyQuestionStatus === "copied" ? t("answerCard.copyQuestion.copied")
    : copyQuestionStatus === "failed" ? t("answerCard.copyQuestion.notCopied")
    : copyQuestionStatus === "tooLong" ? t("answerCard.copyQuestion.tooLong")
    : t("answerCard.copyQuestion.action");
  const copyQuestion = () => {
    const current = getOptionSessionAt(agentId, at);
    if (!current || current.at !== at || current.set !== session.set || current.activeQuestion !== index
      || !isReachable(current) || current.dismissed || current.superseded || current.readOnly || current.sending
      || current.sendState === "sending" || current.sendState === "queued" || current.holdUntil !== null
      || (queue && !queue.isCurrent())) return;
    const live = current.set.questions[index];
    if (!live) return;
    const copy = answerQuestionCopyText(live, answerCardText(live), questionNumber(current.set, index), t);
    if (copy.tooLong) {
      setQuestionCopy({ key: copyQuestionKey, status: "tooLong" });
      return;
    }
    void copyText(copy.text).then(() => {
      const after = getOptionSessionAt(agentId, at);
      if (after?.set !== current.set || after.activeQuestion !== index) return;
      setQuestionCopy({ key: copyQuestionKey, status: "copied" });
    }).catch(() => {
      const after = getOptionSessionAt(agentId, at);
      if (after?.set !== current.set || after.activeQuestion !== index) return;
      setQuestionCopy({ key: copyQuestionKey, status: "failed" });
    });
  };
  const openNumbers = new Set(unansweredNumbers);
  const isAnswered = (i: number) => !openNumbers.has(number(i));
  const stepHeight = queue || compact || Platform.OS !== "web" ? 44 : 36;
  const stepStyle: ViewStyle = { minHeight: stepHeight, minWidth: stepHeight, maxWidth: "100%", paddingHorizontal: 8, justifyContent: "center", alignItems: "center", borderRadius: 18 };
  const nextUnanswered = !disabled && isAnswered(index) && missing !== null
    ? Array.from({ length: questionCount - 1 }, (_, offset) => (index + 1 + offset) % questionCount).find(i => !isAnswered(i))
    : undefined;
  const nextQuestion = nextUnanswered === undefined ? null : <Pressable {...focusProps("option-next-question")}
    testID="option-next-question" accessibilityRole="button" accessibilityLabel={t("answerCard.nextQuestion")} onPress={() => {
      const current = getOptionSessionAt(agentId, at);
      if (current?.activeQuestion !== index || current.sendState === "holding" || current.sendState === "sending" || (queue && !queue.isCurrent())) return;
      switchQuestion(nextUnanswered);
      const after = getOptionSessionAt(agentId, at);
      if (after?.activeQuestion !== nextUnanswered) return;
      const next = after.set.questions[nextUnanswered]!.options[after.cursor[nextUnanswered] ?? 0];
      if (next) focus(`option-row-${next.letter}`);
    }} style={[{ ...stepStyle, alignSelf: "flex-end" }, focusStyle("option-next-question")]}>
    <Text style={{ ...label, color: tokens.accent, fontWeight: "700" }}>{t("answerCard.nextUnansweredQuestion")}</Text>
  </Pressable>;
  const pickerId = "option-question-picker";
  const focusPicker = () => root.current?.querySelector<HTMLElement>(`[data-testid="${pickerId}"]`)?.focus({ preventScroll: true });
  const closePicker = () => {
    setOpenQuestionPicker(null);
    if (Platform.OS === "web") setTimeout(focusPicker, 0);
  };
  // Closing the viewer returns the caret to the line that opened it, but only while that
  // same reply is still on the card and its entry is still attached and visible.
  const dismissReplyViewer = () => {
    if (replyFocusTimer.current !== null) { clearTimeout(replyFocusTimer.current); replyFocusTimer.current = null; }
    setOpenReplyCard(null);
  };
  const closeReply = (batch: number) => {
    const closed = replyViewer.current;
    // A late close from an older viewer must not close the one opened after it.
    if (!closed || closed.batch !== batch) return;
    dismissReplyViewer();
    if (Platform.OS !== "web") return;
    const closedKey = closed.card;
    const closedReply = closed.reply;
    replyFocusTimer.current = setTimeout(() => {
      replyFocusTimer.current = null;
      if (mountedFocusKey.current !== closedKey || replyEntryReply.current !== closedReply) return;
      const node = replyEntry.current;
      if (!node || node.isConnected === false || typeof node.focus !== "function") return;
      if (node.hidden === true) return;
      if (typeof node.getClientRects === "function" && node.getClientRects().length === 0) return;
      node.focus({ preventScroll: true });
    }, 0);
  };
  // Closing the turn panel returns the caret to the "This turn" line that opened it. The
  // node must still belong to this card and still be on screen when the timer runs.
  const closeTurnDetails = () => {
    const closedKey = cardKey;
    if (turnFocusTimer.current !== null) { clearTimeout(turnFocusTimer.current); turnFocusTimer.current = null; }
    setOpenTurnDetails(null);
    setTurnFilesExpanded(false);
    setTurnCommandsExpanded(false);
    setTurnCopyFailed(false);
    if (Platform.OS !== "web") return;
    turnFocusTimer.current = setTimeout(() => {
      turnFocusTimer.current = null;
      if (mountedFocusKey.current !== closedKey) return;
      const node = turnEntry.current;
      if (!node || node.isConnected === false || typeof node.focus !== "function") return;
      if (node.hidden === true) return;
      if (typeof node.getClientRects === "function" && node.getClientRects().length === 0) return;
      node.focus({ preventScroll: true });
    }, 0);
  };
  const openTurnDetailsPanel = () => {
    dismissReplyViewer();
    if (turnFocusTimer.current !== null) { clearTimeout(turnFocusTimer.current); turnFocusTimer.current = null; }
    setOpenQuestionPicker(null);
    setTurnCopyFailed(false);
    setTurnFilesExpanded(false);
    setTurnCommandsExpanded(false);
    setOpenTurnDetails(cardKey);
  };
  const onNavigationKey = (inPicker: boolean) => (event: React.KeyboardEvent<HTMLElement>) => {
    if (replyOpen || turnOpen || navigationDisabled || pickerOpen !== inPicker || event.defaultPrevented || event.altKey || event.ctrlKey
      || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    const next = index + step;
    if (next < 0 || next >= questionCount) return;
    const id = longStepper && !inPicker ? pickerId : `option-question-${next}`;
    event.currentTarget.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.focus({ preventScroll: !inPicker });
    switchQuestion(next);
  };
  const markedStep = (text: string, i: number, animate: boolean) => !isAnswered(i) ? text
    : animate && Platform.OS === "web" && !readOnly && i === index && answer !== null && session.customConfirmed[i] !== undefined
      ? <>{text} <Text testID="option-confirmed-check" style={{ display: "inline-block" } as unknown as ViewStyle}>✓</Text></>
      : `${text} ✓`;
  const renderQuestionTabs = (inPicker: boolean) => <View
    testID={inPicker ? "option-question-jump-list" : "option-question-labels"}
    accessibilityRole="tablist"
    {...(Platform.OS === "web" ? { onKeyDown: onNavigationKey(inPicker) } : {})}
    style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", minWidth: 0, maxWidth: "100%", gap: 4 }}
  >
    {session.set.questions.map((q, i) => {
      const id = `option-question-${i}`;
      const selected = i === index;
      const answered = isAnswered(i);
      const tabStyle = { ...stepStyle, backgroundColor: selected ? tokens.accentBg : "transparent" };
      const questionText = answerCardText(q)?.question.filter(part => part.kind !== "code").map(part => part.text).join("\n").trim() ?? q.text;
      const plainQuestion = plainCardMarkdown(cardMarkdown(questionText));
      const props = {
        testID: id,
        accessibilityRole: "tab" as const,
        accessibilityState: { selected, disabled: navigationDisabled },
        accessibilityLabel: answered ? t("answerCard.questionPositionAnswered", { position: positionLabel(i) }) : positionLabel(i),
        accessibilityHint: optionShortName(plainQuestion === questionText ? q.title : plainQuestion, number(i)),
      };
      const text = <Text style={{ ...label, color: selected ? tokens.foreground : tokens.foregroundMuted, fontWeight: selected ? "700" : "400", textAlign: "center" }}>
        {markedStep(`Q${number(i)}`, i, !inPicker)}
      </Text>;
      if (session.followupStatus === "ended") return <View key={i} {...props} style={tabStyle}>{text}</View>;
      const jump = () => {
        switchQuestion(i);
        if (inPicker) closePicker();
      };
      return <Pressable key={i} {...props} {...focusProps(id)} disabled={navigationDisabled}
        {...(Platform.OS === "web" ? { tabIndex: selected ? 0 : -1, ...(readOnly ? { focusable: true, onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
          if (event.key === " ") { event.preventDefault(); jump(); }
        } } : {}) } : {})}
        onPress={jump} style={[tabStyle, focusStyle(id)]}>{text}</Pressable>;
    })}
  </View>;
  const renderStepArrow = (step: -1 | 1) => {
    const prev = step < 0;
    const next = index + step;
    const id = prev ? "option-question-prev" : "option-question-next";
    const inactive = navigationDisabled || next < 0 || next >= questionCount;
    return <Pressable testID={id} {...focusProps(id)} accessibilityRole="button"
      accessibilityLabel={t(prev ? "answerCard.previousQuestion" : "answerCard.nextQuestion")}
      accessibilityState={{ disabled: inactive }} disabled={inactive}
      onPress={() => {
        if (inactive) return;
        // When this arrow becomes disabled, keep keyboard focus on the stepper.
        if (Platform.OS === "web" && (next + step < 0 || next + step >= questionCount)) focusPicker();
        switchQuestion(next);
      }} style={[stepStyle, inactive ? { opacity: 0.5 } : undefined, focusStyle(id)]}>
      <Text style={label}>{prev ? "‹" : "›"}</Text>
    </Pressable>;
  };
  const errorKind = session.sendError?.kind;
  const errorDetailsOpen = session.sendError !== undefined && openSendError === session.sendError;
  const sendError = session.error ? <View>
    <Text testID="option-send-error" accessibilityRole="alert" style={{ ...muted, color: tokens.danger }}>
      {errorKind === "connection" ? t("answerCard.sendErrorConnection")
        : errorKind === "ended" ? t("answerCard.sendErrorEnded")
        : errorKind === "unconfirmed" ? t("answerCard.sendUnconfirmed")
        : t("answerCard.sendErrorOther")}
    </Text>
    <Pressable {...focusProps("option-send-error-details")} testID="option-send-error-details" accessibilityRole="button"
      accessibilityState={{ expanded: errorDetailsOpen }}
      onPress={() => setOpenSendError(errorDetailsOpen ? undefined : session.sendError)}
      style={[{ alignSelf: "flex-start", justifyContent: "center", minHeight: stepHeight }, focusStyle("option-send-error-details")]}>
      <Text style={{ ...muted, textDecorationLine: "underline" }}>{t("answerCard.sendErrorDetails")}</Text>
    </Pressable>
    {errorDetailsOpen ? <Text testID="option-send-error-reason" selectable style={muted}>{session.error}</Text> : null}
  </View> : null;
  // What each send action will carry, named with each option's own text: the answer index
  // alone cannot tell a wrong pick from a right one. The whole-card line comes from the same
  // formatter Send uses, so it exists only when the card is really sendable (a draft counts
  // only if confirming it completes the card); the partial line comes from the partial
  // message itself and never includes a draft. Each line uses its own action's label; when
  // both actions would carry different answers they share the collapsed area one line each.
  // A single action may use both lines. Expanding puts the list in a capped scroller with
  // its own accessible name, and the collapse control stays outside it.
  const reviewDraft = draftReady && session.customDrafts[index] !== undefined
    ? { index, letter: customLetter, text: session.customDrafts[index]! } : undefined;
  // A queued card keeps the line it showed before sending. `sendReview` returns the
  // frozen review for a locked state, never a recomputation from the live card.
  const review = !readOnly && !postSend
    ? sendReview(agentId, at, reviewDraft)
    : { send: [], partial: [], differs: false };
  const reviewDual = review.send.length > 0 && review.partial.length > 0 && review.differs;
  const reviewPrimarySegments = review.send.length ? review.send : review.partial;
  const reviewPrimaryPartial = review.send.length === 0 && review.partial.length > 0;
  const reviewSecondarySegments = reviewDual ? review.partial : [];
  const reviewOpen = reviewExpanded === cardKey;
  // Collapsed text is a one-line summary; expanded text keeps the body exactly as the
  // message carries it (line breaks, indentation and repeated spaces).
  const reviewValue = (segments: string[]) => reviewOpen ? segments.join(" · ") : segments.join(" · ").replace(/\s+/g, " ").trim();
  // Only a queue entry the host has confirmed may be called queued: while the read is
  // still running, or has not found this entry, the frozen answers keep the ordinary
  // label so the line cannot claim a queue position the host never reported.
  const reviewPrimaryText = reviewPrimarySegments.length
    ? t(queued && session.hostQueue === "confirmed" ? "answerCard.sendReviewQueued"
      : reviewPrimaryPartial ? "answerCard.sendReviewPartial" : "answerCard.sendReview", { answers: reviewValue(reviewPrimarySegments) })
    : null;
  const reviewSecondaryText = reviewSecondarySegments.length
    ? t("answerCard.sendReviewPartial", { answers: reviewValue(reviewSecondarySegments) })
    : null;
  const reviewBody = <View style={{ gap: 2 }}>
    {reviewPrimaryText ? <Text testID="option-send-review-text" numberOfLines={reviewOpen ? undefined : reviewSecondaryText ? 1 : 2} ellipsizeMode="tail" style={{ ...muted, lineHeight: tokens.fs(16) }}>{reviewPrimaryText}</Text> : null}
    {reviewSecondaryText ? <Text testID="option-send-review-partial" numberOfLines={reviewOpen ? undefined : 1} ellipsizeMode="tail" style={{ ...muted, lineHeight: tokens.fs(16) }}>{reviewSecondaryText}</Text> : null}
  </View>;
  const toggleReview = () => setReviewExpanded(open => open === cardKey ? null : cardKey);
  const reviewLine = reviewPrimaryText ? (reviewOpen
    ? <View testID="option-send-review-expanded" style={{ alignSelf: "stretch", gap: 4 }}>
      <ScrollView testID="option-send-review-scroll" accessibilityLabel={t("answerCard.sendReviewList")} nestedScrollEnabled style={{ maxHeight: Math.round(tokens.fs(16) * 6) }}>{reviewBody}</ScrollView>
      <Pressable {...focusProps("option-send-review")} testID="option-send-review" accessibilityRole="button"
        accessibilityState={{ expanded: true }} accessibilityLabel={t("answerCard.sendReviewCollapse")}
        accessibilityHint={t("answerCard.sendReviewCollapse")} onPress={toggleReview}
        style={[{ alignSelf: "flex-start", justifyContent: "center", minHeight: 28 }, focusStyle("option-send-review")]}>
        <Text style={{ ...muted, textDecorationLine: "underline" }}>{t("answerCard.sendReviewCollapse")}</Text>
      </Pressable>
    </View>
    : <Pressable
      {...focusProps("option-send-review")}
      testID="option-send-review"
      accessibilityRole="button"
      accessibilityState={{ expanded: false }}
      accessibilityLabel={[reviewPrimaryText, reviewSecondaryText].filter(Boolean).join(" ")}
      accessibilityHint={t("answerCard.sendReviewExpand")}
      onPress={toggleReview}
      style={[{ alignSelf: "stretch" }, focusStyle("option-send-review")]}>
      {reviewBody}
    </Pressable>) : null;
  // The unanswered note belongs to the partial action. When both action lines are shown,
  // name that action in the note so it cannot read as a whole-card statement.
  const partialNoteText = reviewDual
    ? unansweredRanges.length > 2
      ? t("answerCard.sendReviewPartialNoteMany", { count: unansweredNumbers.length })
      : t("answerCard.sendReviewPartialNote", { questions: unansweredList })
    : unansweredRanges.length > 2
      ? t("answerCard.partialNoteMany", { count: unansweredNumbers.length })
      : t("answerCard.partialNote", { questions: unansweredList });
  const partialNoteFullText = t("answerCard.partialNoteFull", { note: partialNoteText });
  const preview = hasCustomAnswer && previewAnswer !== null
    ? <Text testID="option-send-preview" selectable numberOfLines={shortPreview || queue ? 2 : undefined} ellipsizeMode="tail" style={{ ...label, color: tokens.foregroundMuted, ...(shortPreview ? { paddingHorizontal: 12, paddingTop: 12, lineHeight: tokens.fs(18) } : {}) }}>{previewAnswer}</Text> : null;
  // The restatement editor belongs to the question it edits. Inside a capped popover the
  // card body can be shorter than its contents, so an editor placed beside the body paints
  // over the pinned footer; it sits in the question's scroll area instead.
  const rephraseEditor = rephraseEditorOpen ? <View testID="option-rephrase-editor" accessibilityLiveRegion="polite" style={{ gap: 6 }}>
          <Text style={muted}>{t("answerCard.rephraseHint", { question: number(index) })}</Text>
          <TextInput testID="option-rephrase-input" accessibilityLabel={t("answerCard.rephrasePlaceholder")}
            autoFocus multiline={false} value={rephraseText}
            onChangeText={text => { setRephraseText(text); if (rephraseError) setRephraseError(null); }}
            placeholder={t("answerCard.rephrasePlaceholder")}
            style={{ ...label, fontSize: width <= 390 ? Math.max(16, tokens.fs(16)) : label.fontSize,
              minHeight: Math.max(44, tokens.fs(32)), paddingHorizontal: 8, borderWidth: 1, borderColor: tokens.border, borderRadius: 8 }} />
          {rephraseError ? <Text testID="option-rephrase-error" accessibilityRole="alert" style={{ ...muted, color: tokens.danger }}>
            {t(rephraseError === "answerShape" ? "answerCard.rephraseShapeBlocked" : "answerCard.rephraseSendFailed")}
          </Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Pressable {...focusProps("option-rephrase-send")} testID="option-rephrase-send" accessibilityRole="button"
              disabled={rephraseBusy} accessibilityState={{ disabled: rephraseBusy }}
              onPress={() => { void submitRephrase(); }}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.accent, backgroundColor: tokens.accentBg }, focusStyle("option-rephrase-send")]}>
              <Text style={{ ...label, color: tokens.accent, fontWeight: "700" }}>{t("answerCard.rephraseSend")}</Text>
            </Pressable>
            <Pressable {...focusProps("option-rephrase-cancel")} testID="option-rephrase-cancel" accessibilityRole="button" onPress={() => { setRephraseOpen(null); setRephraseText(""); setRephraseError(null); }}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }, focusStyle("option-rephrase-cancel")]}>
              <Text style={label}>{t("answerCard.rephraseCancel")}</Text>
            </Pressable>
          </View>
        </View> : null;
  // The queue and the compact sheet wrap the whole card body in their scroll area. The
  // docked card and the wide popover scroll only the question body, so the link belongs
  // inside that scroll too: it moves and hides with the question instead of staying pinned
  // above it. A short question omits the link and its slot entirely; a long question keeps
  // the hidden slot at the same 24/44 px height on every surface.
  const linkInQuestionScroll = pinnedBody && !compactSheet;
  const currentOptionsBelow = optionsBelow && optionsBelow.key === optionsBelowKey && session && optionsBelow.set === session.set
    ? optionsBelow : null;
  const optionsBelowVisible = currentOptionsBelow ? currentOptionsBelow.visible : true;
  const optionsBelowSlot = currentOptionsBelow ? currentOptionsBelow.slot : false;
  const optionsBelowLink = optionsBelowSurface && (optionsBelowVisible || optionsBelowSlot)
    ? <Pressable testID="option-options-below" accessibilityRole="button" {...focusProps("option-options-below")}
    {...(optionsBelowVisible ? {} : ({
      accessibilityElementsHidden: true,
      importantForAccessibility: "no-hide-descendants",
      "aria-hidden": true,
      tabIndex: -1,
    } as object))}
    onPress={() => {
      if (!optionsBelowVisible || !optionsScrollId) return;
      const first = session.set.questions[session.activeQuestion]?.options[0];
      if (!first) return;
      const node = root.current?.querySelector<HTMLElement>(`[data-testid="option-row-${first.letter}"]`) ?? null;
      scrollRowToTop(node, optionsScrollId);
      afterClickRef.current = true;
      measureOptionsBelowRef.current();
    }}
    style={[focusStyle("option-options-below"), { alignSelf: "flex-start", justifyContent: "center", minHeight: width < 480 || compact ? 44 : 24, paddingVertical: 2 }, optionsBelowVisible ? null : ({ visibility: "hidden", pointerEvents: "none" } as ViewStyle)]}>
    <Text style={{ ...muted, color: tokens.accent, textDecorationLine: "underline" }}>{t("answerCard.optionsBelow")}</Text>
  </Pressable> : null;
  const scrollQuestionBody = (body: React.ReactNode) => <View style={{ flexShrink: 1, minHeight: 0, position: "relative" }}>
    <ScrollView testID="option-question-scroll" {...questionScrollProps} nestedScrollEnabled keyboardShouldPersistTaps={docked || compactSheet ? "handled" : undefined} style={{ flexShrink: 1, minHeight: 0, ...(compactSheet ? { flexGrow: 0 } : {}) }} contentContainerStyle={cappedPopover && !compactSheet && rephraseEditorOpen ? restatementSendClearanceStyle : undefined}>
      {body}
    </ScrollView>
    {cappedPopover && popoverScrollCue.top ? <View testID="option-scroll-fade-top" pointerEvents="none" style={scrollFade("top")} /> : null}
    {cappedPopover && popoverScrollCue.bottom ? <View testID="option-scroll-fade-bottom" pointerEvents="none" style={scrollFade("bottom")} /> : null}
  </View>;
  // The same two lines can sit inside the context block, or in their own block when an
  // Answer queue card was published without context. One definition keeps both places equal.
  const decisionLines = <>
    {showConversationDecisions ? <ConversationDecisions
      key={cardKey}
      decisions={conversationDecisions.decisions}
      tokens={tokens}
      compact={compact}
      open={decisionsOpen}
      onOpenChange={open => setOpenDecisionsCard(open ? cardKey : null)}
      focusProps={focusProps("option-decisions-toggle")}
      focusStyle={focusStyle("option-decisions-toggle")}
    /> : null}
    {showProjectDecisions ? <ProjectDecisions
      key={`project-${cardKey}`}
      decisions={relatedDecisions}
      total={relatedTotal}
      tokens={tokens}
      compact={compact}
      open={projectDecisionsOpen}
      onOpenChange={open => setOpenProjectDecisionsCard(open ? cardKey : null)}
      focusProps={focusProps("option-project-decisions-toggle")}
      focusStyle={focusStyle("option-project-decisions-toggle")}
    /> : null}
  </>;
  const cardBody = <View style={{ padding: pinnedBody ? 12 : 16, gap: pinnedBody ? 8 : 12, ...(pinnedBody && !compactSheet ? { flexShrink: 1, minHeight: 0 } : {}), ...(docked ? { flexGrow: 1 } : {}) }}>
    {queue?.header ?? null}
        {session.rephrase ? <Pressable {...focusProps("option-rephrase-banner")} testID="option-rephrase-banner" accessibilityRole="button"
          accessibilityHint={t("answerCard.rephraseOldTitle")}
          onPress={() => setRephraseOldOpen(cardKey)}
          style={[focusStyle("option-rephrase-banner"), { alignSelf: "stretch", minHeight: 44, justifyContent: "center", paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: tokens.accentBg }]}>
          <Text style={{ ...muted, color: tokens.accent, fontWeight: "600" }}>
            {session.rephrase.carried.length || session.rephrase.changed.length
              ? t("answerCard.rephraseBanner")
              : t("answerCard.rephraseBannerUncarried")}
          </Text>
        </Pressable> : null}
        {showContext ? <View testID="option-context" style={{ gap: 2 }}>
          <Pressable
            {...focusProps("option-context-asked")}
            testID="option-context-asked"
            accessibilityRole="button"
            accessibilityState={{ expanded: contextOpen }}
            accessibilityHint={contextOpen ? t("answerCard.context.collapse") : t("answerCard.context.expand")}
            onPress={() => setContextOpen(open => !open)}
            style={focusStyle("option-context-asked")}
          >
            <Text style={contextLine} numberOfLines={contextOpen ? undefined : 1} ellipsizeMode="tail">
              {t("answerCard.context.asked", { text: contextOpen ? context.asked : askedView!.line })}
            </Text>
          </Pressable>
          {!turnLine ? null : <Pressable
            ref={(node: View | null) => { turnEntry.current = node as unknown as HTMLElement | null; }}
            {...focusProps("option-context-turn")}
            testID="option-context-turn"
            accessibilityRole="button"
            accessibilityState={{ expanded: turnOpen }}
            accessibilityHint={t("answerCard.turnDetails.open")}
            onPress={openTurnDetailsPanel}
            style={[{ alignSelf: "flex-start" }, focusStyle("option-context-turn")]}
          >
            <Text style={contextLine} numberOfLines={compact ? 1 : 2} ellipsizeMode="tail">{compact ? compactTurnLine : turnLine}</Text>
          </Pressable>}
          {turnTpsLine ? <Text testID="option-context-tps" style={contextLine}>{turnTpsLine}</Text> : null}
          {replyAvailable ? replyButton : null}
          {decisionLines}
        </View> : null}
        {!showContext && turnTpsLine ? <View testID="option-context-standalone" style={{ gap: 2 }}>
          {context === null ? <Pressable
            ref={(node: View | null) => { turnEntry.current = node as unknown as HTMLElement | null; }}
            {...focusProps("option-context-turn")}
            testID="option-context-turn"
            accessibilityRole="button"
            accessibilityState={{ expanded: turnOpen }}
            accessibilityHint={t("answerCard.turnDetails.open")}
            onPress={openTurnDetailsPanel}
            style={[{ alignSelf: "flex-start" }, focusStyle("option-context-turn")]}
          >
            <Text style={contextLine}>{t("answerCard.turnDetails.title")}</Text>
          </Pressable> : null}
          <Text testID="option-context-tps" style={contextLine}>{turnTpsLine}</Text>
        </View> : null}
        {!showContext && replyAvailable ? <View testID="option-reply-entry">{replyButton}</View> : null}
        {!showContext && (showConversationDecisions || showProjectDecisions) ? <View testID="option-decisions-standalone" style={{ gap: 2 }}>{decisionLines}</View> : null}
        {queue
          ? <AnswerCardPendingPermission kind={queue.pendingPermission ?? null} openAgent={openAgent} tokens={tokens} t={t} />
          : <LiveAnswerCardPendingPermission agentId={agentId} serverId={serverId} openAgent={openAgent} tokens={tokens} t={t} />}
        {session.followupStatus === "waiting" ? <Text testID="option-followup-heading" style={muted}>{t("answerCard.statusWaiting", { chosen: answeredCount, total: session.set.questions.length })}</Text> : null}
        {session.followupStatus === "ended" ? <Text testID="option-followup-heading" style={muted}>{t("answerCard.statusEnded", { chosen: answeredCount, total: session.set.questions.length })}</Text> : null}
        {session.followupStatus === "waiting" ? <Text testID="option-saved-position" style={muted}>{t("answerCard.savedPosition", { question: number(session.activeQuestion) })}</Text> : null}
        {session.followupStatus === "ended" || followupEnded ? <Text testID="option-ended-message" style={muted}>{t("answerCard.endedMessage")}</Text> : null}
        <View testID="option-tabs" style={{ flexDirection: "row", flexWrap: "wrap", flexShrink: 0, alignItems: "center", gap: 4 }}>
          {longStepper ? <View
            testID="option-question-stepper"
            {...(Platform.OS === "web" ? { onKeyDown: onNavigationKey(false) } : {})}
            style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", maxWidth: "100%" }}
          >
            {renderStepArrow(-1)}
            <Pressable {...focusProps(pickerId)} testID={pickerId} accessibilityRole="button"
              accessibilityState={{ expanded: pickerOpen, disabled: navigationDisabled }}
              accessibilityLabel={isAnswered(index) ? t("answerCard.questionPositionAnswered", { position: positionLabel(index) }) : positionLabel(index)}
              accessibilityHint={t("answerCard.jumpToQuestion")} disabled={navigationDisabled}
              onPress={() => { if (!navigationDisabled) { dismissReplyViewer(); setOpenTurnDetails(null); setOpenQuestionPicker(cardKey); } }}
              style={[{ ...stepStyle, flexDirection: "row", gap: 4, backgroundColor: fills.questionPicker }, focusStyle(pickerId)]}
            >
              <Text style={{ ...label, fontWeight: "700" }} testID="option-question-position">
                {markedStep(`${index + 1}/${questionCount}`, index, true)}
              </Text>
              <Text style={muted}>⌄</Text>
            </Pressable>
            {renderStepArrow(1)}
          </View> : <>
            {renderQuestionTabs(false)}
            <Text testID="option-question-position" accessible accessibilityLabel={positionLabel(index)} style={muted}>{`${index + 1}/${questionCount}`}</Text>
          </>}
          {copyQuestionAvailable ? <Pressable {...focusProps("option-copy-question")} testID="option-copy-question"
            accessibilityRole="button" accessibilityLabel={copyQuestionLabel}
            onPress={copyQuestion}
            style={[{ minHeight: stepHeight, maxWidth: "100%", justifyContent: "center", paddingHorizontal: 8 }, focusStyle("option-copy-question")]}>
            <Text accessibilityLiveRegion="polite" style={{ ...muted, fontWeight: "600",
              color: copyQuestionStatus === "failed" ? tokens.danger : copyQuestionStatus === "copied" ? tokens.accent : tokens.foreground }}>
              {copyQuestionLabel}
            </Text>
          </Pressable> : null}
          {questionHasOptionDetails(question, answerCardText(question)) ? <Pressable {...focusProps("option-titles-toggle")} testID="option-titles-toggle"
            accessibilityRole="checkbox" accessibilityState={{ checked: titlesOnlyOn }}
            accessibilityLabel={t("answerCard.titlesOnly")} accessibilityHint={t("answerCard.titlesOnlyHint")}
            onPress={toggleTitlesOnly}
            style={[{ minHeight: stepHeight, maxWidth: "100%", justifyContent: "center", paddingHorizontal: 8, borderRadius: 15, borderWidth: 1, borderColor: titlesOnlyOn ? tokens.accent : tokens.border, backgroundColor: titlesOnlyOn ? tokens.accentBg : "transparent" }, focusStyle("option-titles-toggle")]}>
            <Text style={{ ...muted, color: titlesOnlyOn ? tokens.accent : tokens.foregroundMuted, fontWeight: titlesOnlyOn ? "700" : "400" }}>{titlesOnlyOn ? `✓ ${t("answerCard.titlesOnly")}` : t("answerCard.titlesOnly")}</Text>
          </Pressable> : null}
          {session.followupStatus === "waiting" && !hasNewerAnswerCard(agentId, at) ? <Pressable testID="option-resume" accessibilityRole="button" onPress={() => { void resumeAnswerDraft(agentId, at).then(ok => {
            setResumeRetry(!ok);
            if (ok && Platform.OS === "web") setTimeout(() => {
              const card = root.current;
              card?.scrollIntoView?.({ block: "nearest" });
              const active = getOptionSessionAt(agentId, at);
              if (!active || active.readOnly) return;
              const first = active.set.questions[active.activeQuestion]?.options[0];
              if (first) card?.querySelector<HTMLElement>(`[data-testid="option-row-${first.letter}"]`)?.focus({ preventScroll: true });
            }, 0);
          }).catch(() => setResumeRetry(true)); }} style={{ minHeight: 44, justifyContent: "center" }}><Text style={{ ...label, fontSize: tokens.fs(14) }}>{t("answerCard.continueAnswering")}</Text></Pressable> : null}
          {resumeRetry ? <Text testID="option-resume-retry" accessibilityRole="alert">{t("answerCard.tryAgain")}</Text> : null}
          {readOnly && !session.followupStatus ? <Text testID="option-read-only-status" style={{ ...muted, marginLeft: "auto" }}>{t("answerCard.readOnlyStatus")}</Text> : null}
          {dismissAvailable ? <View testID="option-secondary-actions" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, marginLeft: "auto", minWidth: 0, maxWidth: "100%", flexShrink: 1 }}>
            {rephraseAvailable ? <Pressable {...focusProps("option-rephrase")} testID="option-rephrase" accessibilityRole="button"
              accessibilityLabel={t("answerCard.rephrase")}
              onPress={() => { setOpenQuestionPicker(null); setOpenTurnDetails(null); setDismissConfirm(null); setRephraseText(""); setRephraseError(null); setRephraseOpen(cardKey); }}
              style={[{ minHeight: 44, justifyContent: "center" }, focusStyle("option-rephrase")]}>
              <Text style={muted}>{t("answerCard.rephrase")}</Text>
            </Pressable> : null}
            {dismissConfirmOpen ? <View
            testID="option-dismiss-confirm"
            accessibilityLiveRegion="polite"
            style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, minWidth: 0, maxWidth: "100%", flexShrink: 1, minHeight: 44 }}
          >
            <Text style={muted}>{t("answerCard.dismissConfirm")}</Text>
            <Pressable {...focusProps("option-dismiss-yes")} testID="option-dismiss-yes" accessibilityRole="button"
              {...(Platform.OS === "web" ? { onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                if (event.nativeEvent.isComposing) return;
                // The native button would turn the keyboard press into a click; the press
                // below is the only activation. Holding the key repeats keydown, and a
                // repeat that lands after the focus moves here must not confirm.
                event.preventDefault();
                event.stopPropagation();
                if (event.repeat) return;
                closeDismissedCard();
              } } : {})}
              onPress={closeDismissedCard}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 4 }, focusStyle("option-dismiss-yes")]}>
              <Text style={{ ...muted, textDecorationLine: "underline" }}>{t("answerCard.dismissConfirmYes")}</Text>
            </Pressable>
            <Pressable {...focusProps("option-dismiss-cancel")} testID="option-dismiss-cancel" accessibilityRole="button"
              onPress={cancelDismissConfirm}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 4 }, focusStyle("option-dismiss-cancel")]}>
              <Text style={muted}>{t("answerCard.dismissCancel")}</Text>
            </Pressable>
          </View> : <Pressable testID="option-dismiss" accessibilityRole="button" onPress={openDismissConfirm} style={{ minHeight: 44, justifyContent: "center" }}><Text style={muted}>{t("answerCard.notOptions")}</Text></Pressable>}
          </View> : null}
        </View>
        {copyQuestionStatus === "tooLong" ? <Text testID="option-copy-question-note" accessibilityRole="alert" style={muted}>
          {t("answerCard.copyQuestion.tooLongNote", { limit: ANSWER_QUESTION_COPY_MAX_LENGTH })}
        </Text> : null}
        {linkInQuestionScroll ? null : optionsBelowLink}
        {pinnedBody ? null : rephraseEditor}
        {newerQuestion}
        {showIntro ? <View testID="option-card-intro" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text testID="option-card-intro-text" style={{ ...muted, flex: 1 }}>{sendHoldEnabled ? t("answerCard.introWithUndo") : t("answerCard.intro")}</Text>
          <Pressable {...focusProps("option-card-intro-dismiss")} testID="option-card-intro-dismiss" accessibilityRole="button"
            onPress={markCardIntroSeen} style={[{ justifyContent: "center", minHeight: stepHeight, paddingHorizontal: 6 }, focusStyle("option-card-intro-dismiss")]}>
            <Text style={{ ...muted, textDecorationLine: "underline" }}>{t("answerCard.introDismiss")}</Text>
          </Pressable>
        </View> : null}
        {pickerOpen && !replyOpen ? <Modal title={t("answerCard.jumpToQuestion")} open={pickerOpen} onOpenChange={open => { if (!open) closePicker(); }}>
          <Modal.Content>{renderQuestionTabs(true)}</Modal.Content>
        </Modal> : null}
        {/* Mounted only while open: a long reply is not rendered on every card redraw. */}
        {replyOpen && replyAvailable && !pickerOpen && openReplyCard !== null ? <Modal title={t("answerCard.replyViewer.title")} open={replyOpen} onOpenChange={open => { if (!open) closeReply(openReplyCard.batch); }}>
          <Modal.Content>
            <View testID="option-reply-body" style={{ width: "100%", alignSelf: "center", ...(replyMaxWidth ? { maxWidth: replyMaxWidth } : {}) }}>
              <Markdown>{session.replyText}</Markdown>
            </View>
          </Modal.Content>
        </Modal> : null}
        {/* Read-only: no answer control, no diff body and no command output. */}
        {turnOpen ? <Modal title={t("answerCard.turnDetails.title")} open={turnOpen} onOpenChange={open => { if (!open) closeTurnDetails(); }}>
          <Modal.Content>
            <View testID="option-turn-details" style={{ gap: 8, width: "100%", alignSelf: "center", ...(replyMaxWidth ? { maxWidth: replyMaxWidth } : {}) }}>
              <ScrollView testID="option-turn-scroll" nestedScrollEnabled style={{ maxHeight: Math.max(160, Math.round(height * 0.5)) }}>
                <View style={{ gap: 4 }}>
                  {turnTpsLine ? <Text testID="option-turn-tps" style={label}>{turnTpsLine}</Text> : null}
                  {context && context.fileDetails.length > 0 ? <Text testID="option-turn-files-heading" style={{ ...label, fontWeight: "700" }}>{t("answerCard.turnDetails.filesHeading")}</Text> : null}
                  {context ? context.fileDetails.slice(0, turnFilesExpanded ? context.fileDetails.length : TURN_FILE_PREVIEW).map((file, index) => {
                    const counts = turnFileCounts(file);
                    return <Text key={`${index}:${file.path}`} testID={`option-turn-file-${index}`} style={label} numberOfLines={1} ellipsizeMode="tail">
                      {counts ? `${file.path} ${counts}` : file.path}
                    </Text>;
                  }) : null}
                  {turnMoreFilesLine && !turnFilesExpanded ? <Pressable
                    testID="option-turn-more-files"
                    accessibilityRole="button"
                    onPress={() => setTurnFilesExpanded(true)}
                    style={{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center" }}
                  >
                    <Text style={{ ...muted, color: tokens.accent, textDecorationLine: "underline" }}>{turnMoreFilesLine}</Text>
                  </Pressable> : null}
                  {turnTruncatedFilesLine ? <Text testID="option-turn-truncated-files" style={muted}>{turnTruncatedFilesLine}</Text> : null}
                  {turnReadFilesLine ? <Text testID="option-turn-read-files" style={muted}>{turnReadFilesLine}</Text> : null}
                  {context && context.commands.length > 0 ? <Text testID="option-turn-commands-heading" style={{ ...label, fontWeight: "700" }}>{t("answerCard.turnDetails.commandsHeading")}</Text> : null}
                  {context ? context.commands.slice(0, turnCommandsExpanded ? context.commands.length : TURN_COMMAND_PREVIEW).map((command, index) => <Text key={`${index}:${command.command}`} testID={`option-turn-command-${index}`}
                    style={{ ...label, color: command.exitCode !== null && command.exitCode !== 0 ? tokens.danger : tokens.foreground }}
                    numberOfLines={2} ellipsizeMode="tail">
                    {`${command.command} · ${turnExitLabel(command.exitCode)}`}
                  </Text>) : null}
                  {turnMoreCommandsLine && !turnCommandsExpanded ? <Pressable
                    testID="option-turn-more-commands"
                    accessibilityRole="button"
                    onPress={() => setTurnCommandsExpanded(true)}
                    style={{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center" }}
                  >
                    <Text style={{ ...muted, color: tokens.accent, textDecorationLine: "underline" }}>{turnMoreCommandsLine}</Text>
                  </Pressable> : null}
                  {turnTruncatedCommandsLine ? <Text testID="option-turn-truncated-commands" style={muted}>{turnTruncatedCommandsLine}</Text> : null}
                  {context?.plan ? <Text testID="option-turn-plan" style={label}>{t("answerCard.context.plan", { text: context.plan })}</Text> : null}
                  {!context || (context.fileDetails.length === 0 && context.readFiles === 0 && context.commands.length === 0 && !context.plan)
                    ? <Text testID="option-turn-empty" style={muted}>{t("answerCard.turnDetails.noDetails")}</Text> : null}
                </View>
              </ScrollView>
              <Pressable
                testID="option-turn-copy"
                accessibilityRole="button"
                accessibilityLabel={t(turnCopyFailed ? "answerCard.turnDetails.notCopied" : "answerCard.turnDetails.copy")}
                onPress={copyTurnSummary}
                onBlur={() => setTurnCopyFailed(false)}
                onHoverOut={() => setTurnCopyFailed(false)}
                style={{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }}
              >
                <Text accessibilityLiveRegion="polite" style={{ ...label, color: turnCopyFailed ? tokens.danger : tokens.accent }}>
                  {t(turnCopyFailed ? "answerCard.turnDetails.notCopied" : "answerCard.turnDetails.copy")}
                </Text>
              </Pressable>
            </View>
          </Modal.Content>
        </Modal> : null}
        {session.rephrase && rephraseOldOpen === cardKey ? <Modal title={t("answerCard.rephraseOldTitle")} open onOpenChange={open => { if (!open) setRephraseOldOpen(null); }}>
          <Modal.Content>
            <ScrollView testID="option-rephrase-old-list" nestedScrollEnabled style={{ maxHeight: Math.max(160, Math.round(height * 0.5)) }}>
              <View style={{ gap: 8 }}>
                {session.rephrase.carried.length ? <Text testID="option-rephrase-carried" style={muted}>{t("answerCard.rephraseCarried", { questions: session.rephrase.carried.map(entry => `Q${entry.number}`).join(", ") })}</Text> : null}
                {session.rephrase.uncarried.length ? <Text testID="option-rephrase-uncarried" style={muted}>{t("answerCard.rephraseUncarried", { questions: session.rephrase.uncarried.map(number => `Q${number}`).join(", ") })}</Text> : null}
                {session.rephrase.changed.map(entry => <Text key={`rephrase-changed-${entry.number}`} testID={`option-rephrase-changed-${entry.number}`} style={muted}>
                  {`Q${entry.number} · ${t("answerCard.rephraseChanged", { letters: entry.letters.join(" / ") })}`}
                </Text>)}
                {session.rephrase.oldQuestions.map(oldQuestion => <View key={oldQuestion.number} style={{ gap: 2 }}>
                  <Text style={{ ...label, fontWeight: "700" }}>{`Q${oldQuestion.number}. ${oldQuestion.stem}`}</Text>
                  {oldQuestion.options.map(option => <Text key={option.letter} style={muted}>{`${option.letter} ${option.text}`}</Text>)}
                </View>)}
              </View>
            </ScrollView>
          </Modal.Content>
        </Modal> : null}
        {session.followupStatus === "waiting" ? <Text testID="option-current-question" style={muted}>{t("answerCard.currentQuestion", { question: number(session.activeQuestion) })}</Text> : null}
        {pinnedBody && !readOnly ? null : <Text testID="option-progress" style={muted}>{progressText}</Text>}
        {waitedLabel ? <Text testID="option-waited" style={{ ...muted, color: waitedColor }}>{waitedLabel}</Text> : null}
        {storageError ? <Text testID="option-storage-warning" accessibilityLiveRegion="polite" style={contextLine}>{t("answerCard.choiceMayNotBeSaved")}</Text> : null}
        {!readOnly && session.invalidDraft ? <Text testID="option-invalid-draft" accessibilityLiveRegion="polite" style={contextLine}>{t("answerCard.draftCouldNotBeRead")}</Text> : null}
        {showChecking ? <Text testID="option-send-checking" accessibilityRole="alert" style={{ ...muted, color: tokens.foregroundMuted }}>{t("answerCard.sendChecking")}</Text> : null}
        {showUnconfirmed ? <Text testID="option-send-unconfirmed" accessibilityRole="alert" style={{ ...muted, color: tokens.danger }}>{t("answerCard.sendUnconfirmed")}</Text> : null}
        {showInterrupted ? <Text testID="option-send-interrupted" accessibilityRole="alert" style={{ ...muted, color: tokens.danger }}>{t("answerCard.sendInterrupted")}</Text> : null}
        {session.lateSendNotice ? <Text testID="option-send-late-delivered" accessibilityRole="alert" style={{ ...muted, color: tokens.danger }}>{t("answerCard.lateSendDelivered")}</Text> : null}
        {duplicateSendWarning ? <Text testID="option-send-duplicate-again" accessibilityRole="alert" style={{ ...muted, color: tokens.danger }}>{t("answerCard.duplicateSendWarning")}</Text> : null}
        {liveSendCheck === "timedOut" || liveSendCheck === "failed" ? <View testID="option-send-stuck" style={{ gap: 4 }}>
          <Text testID="option-send-stuck-text" accessibilityRole="alert" style={{ ...muted, color: liveSendCheck === "failed" ? tokens.danger : tokens.foregroundMuted }}>
            {stuckText}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Pressable {...focusProps("option-send-check")} testID="option-send-check" accessibilityRole="button"
              onPress={() => { void checkStuckLiveSend(agentId, at); }}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }, focusStyle("option-send-check")]}>
              <Text style={label}>{stuckAction}</Text>
            </Pressable>
            {openConversation ? <Pressable {...focusProps("option-send-open-conversation")} testID="option-send-open-conversation" accessibilityRole="button"
              onPress={openConversation}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }, focusStyle("option-send-open-conversation")]}>
              <Text style={label}>{t("answerCard.openConversation")}</Text>
            </Pressable> : null}
            {liveSendCheck === "failed" ? <Pressable {...focusProps("option-send-back-to-edit")} testID="option-send-back-to-edit" accessibilityRole="button"
              onPress={() => { if (releaseStuckLiveSend(agentId, at)) focus("option-send"); }}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }, focusStyle("option-send-back-to-edit")]}>
              <Text style={label}>{t("answerCard.backToEditing")}</Text>
            </Pressable> : null}
          </View>
        </View> : null}
        {liveSendCheck === "missed" ? <View testID="option-send-not-confirmed" style={{ gap: 4 }}>
          <Text testID="option-send-not-confirmed-text" accessibilityRole="alert" style={{ ...muted, color: tokens.danger }}>{t("answerCard.liveSendNotConfirmed")}</Text>
          <Text testID="option-send-duplicate-warning" style={muted}>{t("answerCard.sendAgainWarning")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Pressable {...focusProps("option-send-back-to-edit")} testID="option-send-back-to-edit" accessibilityRole="button"
              onPress={() => { if (releaseStuckLiveSend(agentId, at)) focus("option-send"); }}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }, focusStyle("option-send-back-to-edit")]}>
              <Text style={label}>{t("answerCard.backToEditing")}</Text>
            </Pressable>
            <Pressable {...focusProps("option-send-again")} testID="option-send-again" accessibilityRole="button"
              onPress={() => { if (resendStuckLiveSend(agentId, at, queue?.send, locale)) focus("option-hold-undo"); }}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.accent }, focusStyle("option-send-again")]}>
              <Text style={{ ...label, color: tokens.accent, fontWeight: "700" }}>{t("answerCard.sendAgain")}</Text>
            </Pressable>
            {openConversation ? <Pressable {...focusProps("option-send-open-conversation")} testID="option-send-open-conversation" accessibilityRole="button"
              onPress={openConversation}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }, focusStyle("option-send-open-conversation")]}>
              <Text style={label}>{t("answerCard.openConversation")}</Text>
            </Pressable> : null}
          </View>
        </View> : null}
        {(() => {
          const body = readOnly && Platform.OS === "web" ? <View style={{ backgroundColor: fills.readOnlyWebBody }} ref={(node: View | null) => {
            const frame = node as unknown as HTMLElement | null;
            if (!frame?.style) return;
            frame.style.display = "grid";
            Array.from(frame.children).forEach(child => { (child as HTMLElement).style.gridArea = "1 / 1"; });
          }}>
            {session.set.questions.map((_, i) => i === index ? renderQuestion(i) : <View key={i} testID="option-question-measure" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" {...({ "aria-hidden": true } as object)} style={{ visibility: "hidden", pointerEvents: "none" } as ViewStyle}>{renderQuestion(i, true)}</View>)}
          </View> : renderQuestion(index);
          // The next-question and send-error lines belong to the question. On a pinned card
          // they must scroll with it, or a short card paints them over the fixed footer.
          const tail = queue ? null : <>{nextQuestion}{sendError}</>;
          if (!pinnedBody) return <>{body}{tail}</>;
          if (compactSheet) return <>{body}{rephraseEditor}{customOpen && customConfirmed === undefined
            ? <Text testID="option-hint" style={{ ...muted, lineHeight: hintHeight }}>{t("answerCard.hintCustom")}</Text> : null}{savedRepliesRow}{tail}</>;
          return scrollQuestionBody(<>{linkInQuestionScroll ? optionsBelowLink : null}{body}{rephraseEditor}{savedRepliesRow}{tail}</>);
        })()}
        {/* Keep the full preview in the narrow sheet without expanding its footer. */}
        {compactSheet ? preview : null}
      </View>;
  const holdRow = <View testID="option-send-hold" style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
    <Text testID="option-hold-countdown" style={{ ...label, color: tokens.foregroundMuted }}>{t(queueing ? "answerCard.queueCountdown" : "answerCard.holdCountdown", { seconds: holdSeconds })}</Text>
    <Pressable {...focusProps("option-hold-undo")} testID="option-hold-undo" accessibilityRole="button" onPress={() => { if ((!queue || queue.isCurrent()) && cancelSendHold(agentId, at)) focus(postSend?.kind === "note" ? "option-followup-note-send" : partialCapable ? "option-send-answered" : "option-send"); }} style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }, focusStyle("option-hold-undo")]}><Text style={label}>{t("answerCard.holdUndo")}</Text></Pressable>
    <Pressable {...focusProps("option-hold-send")} testID="option-hold-send" accessibilityRole="button" {...(queue ? { disabled: !!blocked, accessibilityState: { disabled: !!blocked } } : {})} onPress={() => { if (!queue || (!blocked && queue.isCurrent())) { if (!queue && !session.postSend) pendingSendFocusAgents.set(focusCardKey(agentId, at), Date.now()); void sendHeldAnswer(agentId, at, queue?.send); } }} style={[{ minHeight: 44, maxWidth: "100%", justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.accent, backgroundColor: tokens.accent, ...(queue ? { flexShrink: 1 } : {}) }, focusStyle("option-hold-send")]}><Text numberOfLines={queue && !queueing ? 2 : undefined} style={{ ...label, color: tokens.accentForeground, fontWeight: "700" }}>{queueing ? t("answerCard.queueAction") : queue ? blockedLabel ?? t("answerQueue.sendNow", { title: queue.title }) : t("answerCard.holdSendNow")}</Text></Pressable>
  </View>;
  const followupButton = (id: string, title: string, onPress: () => void, disabled = false) =>
    <Pressable testID={id} {...focusProps(id)} accessibilityRole="button" disabled={disabled}
      accessibilityState={{ disabled }} onPress={onPress}
      style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }, focusStyle(id)]}>
      <Text style={{ ...label, color: disabled ? tokens.foregroundMuted : tokens.accent }}>{title}</Text>
    </Pressable>;
  const cancelFollowup = followupButton("option-followup-cancel", t("answerCard.followupCancel"), () => {
    closeAnswerFollowup(agentId, at);
    focus(postSend?.kind === "note" ? "option-followup-add-note" : "option-followup-change");
  });
  const noteDisabled = runningBlocked || session.sending || !postSend?.note.trim();
  return (
    <View {...keyboardProps} testID="option-card" style={{ marginTop: !queue && surface === "timeline" ? 12 : 0, borderWidth: 1, borderColor: tokens.border, borderRadius: 12, backgroundColor: cardBackground, ...(cappedPopover ? { maxHeight: compactSheet ? compactCardMaxHeight(height) : popoverCardMaxHeight(height), overflow: "hidden" } : {}), ...(queue || docked ? { flex: 1, minHeight: 0, overflow: "hidden" } : {}) }}>
      {onDock ? <Pressable testID="option-dock" accessibilityRole="button" onPress={onDock} style={{ alignSelf: "flex-end", justifyContent: "center", minHeight: 36, paddingHorizontal: 12 }}>
        <Text style={{ ...muted, color: tokens.accent }}>{t("answerCard.dockToSide")}</Text>
      </Pressable> : null}
      {queue ? <ScrollView testID="answer-queue-card-scroll" style={{ flex: 1, minHeight: queue.scrollFloor && queue.scrollFloor > 0 ? queue.scrollFloor : 0 }} nestedScrollEnabled keyboardShouldPersistTaps="handled" onScroll={() => measureOptionsBelowRef.current(true)} scrollEventThrottle={16} onLayout={() => measureOptionsBelowRef.current()} onContentSizeChange={() => measureOptionsBelowRef.current()}>{cardBody}</ScrollView> : compactSheet ? scrollQuestionBody(cardBody) : cardBody}
      {pinnedBody ? null : savedRepliesRow}
      {postSend?.kind === "change" && followupAvailable && !queued && !holding && !session.sending
        ? <View style={{ alignItems: "flex-start", paddingHorizontal: 12 }}>{cancelFollowup}</View> : null}
      {queued ? <View style={{ padding: 12, gap: 4, borderTopWidth: 1, borderColor: tokens.border, flexShrink: 0 }}>
        {session.hostQueue === "unconfirmed"
          ? <Text testID="option-send-unconfirmed" accessibilityRole="alert" style={muted}>{t("answerCard.queueUnconfirmed")}</Text>
          : <Text testID="option-queue-status" accessibilityLiveRegion="polite" style={label}>
            {t(session.hostQueue === "confirmed" ? "answerCard.queued" : "answerCard.queueChecking")}
          </Text>}
        {reviewLine ? <View testID="option-queued-review">{reviewLine}</View> : null}
        {session.hostQueue === "confirmed" ? <Pressable testID="option-queue-withdraw" {...focusProps("option-queue-withdraw")}
          accessibilityRole="button" accessibilityState={{ disabled: !!session.withdrawing }} disabled={!!session.withdrawing}
          onPress={() => { void withdrawQueuedAnswer(agentId, at); }}
          style={[{ alignSelf: "flex-start", minHeight: 44, paddingHorizontal: 12, justifyContent: "center", borderWidth: 1, borderColor: tokens.border, borderRadius: 8 }, focusStyle("option-queue-withdraw")]}>
          <Text style={label}>{t("answerCard.queueWithdraw")}</Text>
        </Pressable> : null}
        {session.withdrawFailed ? <Text accessibilityRole="alert" style={muted}>{t("answerCard.queueWithdrawUnconfirmed")}</Text> : null}
      </View> : readOnly ? <View style={{ padding: 16, gap: 4, borderTopWidth: 1, borderColor: tokens.border, flexShrink: 0 }}>
        <Text testID="option-answered" style={muted}>{`Answered in the chat: ${answeredBody ?? session.answeredText}`}</Text>
        {postSend && holding ? holdRow : followupAvailable && !postSend
          ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {followupButton("option-followup-add-note", t("answerCard.followupAddNote"), () => { openAnswerFollowup(agentId, at, "note"); })}
              {followupButton("option-followup-change", t("answerCard.followupChange"), () => {
                if (openAnswerFollowup(agentId, at, "change") && surface !== "popover") {
                  const first = question.options[0];
                  if (first) focus(`option-row-${first.letter}`);
                }
              })}
            </View>
          : followupAvailable && postSend?.kind === "note" && !session.sending
            ? <>
                <TextInput testID="option-followup-note-input" accessibilityLabel={t("answerCard.followupAddNote")}
                  autoFocus multiline={false} value={postSend.note} onChangeText={text => updateAnswerFollowupNote(agentId, at, text)}
                  style={{ ...label, fontSize: width <= 390 ? Math.max(16, tokens.fs(16)) : label.fontSize,
                    minHeight: Math.max(44, tokens.fs(32)), paddingHorizontal: 8, borderWidth: 1, borderColor: tokens.border, borderRadius: 8 }} />
                {session.sendUnconfirmed ? <Text testID="option-send-unconfirmed" accessibilityRole="alert" style={muted}>{t("answerCard.sendUnconfirmed")}</Text> : null}
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {followupButton("option-followup-note-send", t("answerCard.sendAction"), () => {
                    if (!noteDisabled && startAnswerFollowupHold(agentId, at, locale)) focus("option-hold-undo");
                  }, noteDisabled)}
                  {cancelFollowup}
                </View>
              </>
            : null}
      </View> : (() => {
        // The body Send runs once the over-cap gate (if any) has been answered. It repeats
        // the ordinary availability check so the confirmation row cannot send into a card
        // that became read-only, sending or unreachable while the warning was open.
        const sendNow = () => {
          const current = getOptionSessionAt(agentId, at);
          if (!current || current.at !== at || sendDisabled || (queue && !queue.isCurrent())) return;
          if (draftReady) {
            if (Platform.OS === "web") root.current?.querySelector<HTMLElement>('[data-testid="option-send"]')?.blur();
            setFocused(null);
            confirmCustom(agentId, index, at);
            const next = missingQuestion(agentId, at);
            if (next !== null) {
              setActiveQuestion(agentId, next, at);
              const after = getOptionSessionAt(agentId, at);
              if (after) {
                // Always start at the first control, regardless of cursor or recommendation.
                const first = after.set.questions[next]!.options[0];
                focus(first ? `option-row-${first.letter}` : after.customOpen[next] ? "option-custom-input" : `option-question-${next}`);
              }
              return;
            }
          }
          if (postSend) {
            if (startAnswerFollowupHold(agentId, at, locale)) focus("option-hold-undo");
            return;
          }
          if (sendHoldEnabled) {
            // The countdown row replaces Send. The timer lives in the store, so closing the
            // panel or switching conversations cannot drop the answer or send it elsewhere.
            if (startSendHold(agentId, at, SEND_HOLD_MS, queue?.send)) focus("option-hold-undo");
            return;
          }
          if (!queue && missingQuestion(agentId, at) === null) {
            pendingSendFocusAgents.set(focusCardKey(agentId, at), Date.now());
          }
          if (!queue) prepareSend(draftReady);
          const pending = pendingSend.current;
          const finishSend = () => {
            const currentAfter = getOptionSessionAt(agentId, at);
            if (!currentAfter?.readOnly) {
              if (!queue) pendingSendFocusAgents.delete(focusCardKey(agentId, at));
              if (pendingSend.current === pending) { pending?.stop(); pendingSend.current = null; }
              if (Platform.OS === "web") setTimeout(() => {
                if (!cardMounted.current || mountedFocusKey.current !== focusCardKey(agentId, at)) return;
                const current = getOptionSessionAt(agentId, at);
                if (!current || current.at !== at || current.readOnly || current.sending) return;
                const send = root.current?.querySelector<HTMLElement>('[data-testid="option-send"]');
                if (send && !(send as HTMLButtonElement).disabled && send.getAttribute?.("aria-disabled") !== "true") send.focus({ preventScroll: true });
              }, 0);
            } else if (!currentAfter.postSend && !queue) {
              // Still mounted: hand the cursor over now, because the commit effect does
              // not run on this render path. Closed or switched away: do not focus and
              // do not drop the entry. composer.focus() opens that agent's tab when it
              // is off screen, and the card that comes back consumes the entry itself.
              const key = focusCardKey(agentId, at);
              if (!pendingSendFocusAgents.has(key)) return;
              if (!cardMounted.current || mountedFocusKey.current !== key) return;
              const rootNode = root.current as unknown as { querySelector?: (selector: string) => unknown } | null;
              focusComposerIfStillOnCard(rootNode, latestComposer.current);
            }
          };
          void sendAnswer(agentId, at, queue?.send).then(finishSend).catch(finishSend);
        };
        // Over the cap, the first press only opens the warning; the confirmation row calls
        // `sendNow` directly, so the same press cannot both warn and send.
        const sendPress = (event?: unknown) => {
          const current = getOptionSessionAt(agentId, at);
          if (!current || current.at !== at || sendDisabled || (queue && !queue.isCurrent())) return;
          // A stopped agent asks first. Every press on Send opens that one prompt; only its
          // own button dispatches, so the answer can never leave on an unconfirmed press.
          if (stopped) {
            setStoppedConfirm({ key: cardKey, kind: "send" });
            // The confirmation is drawn above Send. Move the keyboard there so Enter on the
            // prompt's own button can answer it, instead of reopening the prompt from Send.
            focus("option-stopped-confirm-send");
            return;
          }
          if (overLimit.length && !(limitStep?.step === "confirm" && limitStep.kind === "send")) {
            setLimitConfirm({ key: cardKey, step: "warn", kind: "send" });
            if (pressedByKeyboard(event)) focus("option-limit-trim");
            return;
          }
          sendNow();
        };
        const sendButton = <Pressable {...focusProps("option-send")} testID="option-send" accessibilityRole="button" accessibilityState={{ disabled: sendDisabled }} disabled={sendDisabled} focusable={!sendDisabled} onPress={sendPress} style={[{ minHeight: queue ? 50 : 44, maxWidth: "100%", flexShrink: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 16, borderRadius: 8, borderWidth: 1, borderStyle: "solid", borderColor: sendDisabled ? tokens.foregroundMuted : tokens.accent, backgroundColor: sendDisabled ? "transparent" : tokens.accent }, focusStyle(sendDisabled ? "" : "option-send")]}>
          <Text style={{ ...label, maxWidth: "100%", color: sendDisabled ? tokens.foregroundMuted : tokens.accentForeground, fontWeight: "700", textAlign: queue ? "center" : undefined }} numberOfLines={queue && !queueing ? 2 : undefined}>{queueing && (missing === null || (draftReady && unansweredNumbers.length === 1))
            ? t("answerCard.queueAction")
            : queue
            ? blockedLabel ?? (draftReady
              ? unansweredNumbers.some(question => question !== number(index))
                ? t("answerQueue.confirmContinue", { question: number(index) })
                : t("answerQueue.confirm", { question: number(index), title: queue.title })
              : missing !== null ? t("answerQueue.missing", { question: number(missing), title: queue.title })
              : stopped ? t("answerQueue.answerAnyway")
              : t("answerQueue.send", { title: queue.title }))
            : customOpen && customConfirmed === undefined ? t("answerCard.sendAction") : missing === null ? t("answerCard.send", { answer: answerIndex(agentId, at) ?? "" }) : t("answerCard.missing", { question: number(missing) })}</Text>
        </Pressable>;
        // The secondary exit. It never replaces Send: the main Send still means "every
        // question is answered", this one means "only these are". It is a compact text
        // button, not a boxed control, so it fits beside Send without adding a row.
        const partialNow = () => {
          if (sendHoldEnabled) {
            if (startPartialSendHold(agentId, at, SEND_HOLD_MS, queue?.send)) focus("option-hold-undo");
            return;
          }
          if (!queue) pendingSendFocusAgents.set(focusCardKey(agentId, at), Date.now());
          void sendPartialAnswer(agentId, at, queue?.send).then(() => {
            if (!cardMounted.current || mountedFocusKey.current !== focusCardKey(agentId, at)) return;
            const after = getOptionSessionAt(agentId, at);
            if (after?.readOnly && !after.postSend && !queue) {
              if (!pendingSendFocusAgents.has(focusCardKey(agentId, at))) return;
              pendingSendFocusAgents.delete(focusCardKey(agentId, at));
              const rootNode = root.current as unknown as { querySelector?: (selector: string) => unknown } | null;
              focusComposerIfStillOnCard(rootNode, latestComposer.current);
            }
          }).catch(() => {});
        };
        // A partial answer can carry the same over-cap question, so it goes through the same
        // warning and remembers which action the confirmation belongs to.
        const partialPress = (event?: unknown) => {
          const current = getOptionSessionAt(agentId, at);
          if (!current || current.at !== at || (queue && !queue.isCurrent())) return;
          if (stopped) {
            setStoppedConfirm({ key: cardKey, kind: "partial" });
            focus("option-stopped-confirm-send");
            return;
          }
          if (overLimit.length && !(limitStep?.step === "confirm" && limitStep.kind === "partial")) {
            setLimitConfirm({ key: cardKey, step: "warn", kind: "partial" });
            if (pressedByKeyboard(event)) focus("option-limit-trim");
            return;
          }
          partialNow();
        };
        const partialButton = partialAvailable ? <Pressable {...focusProps("option-send-answered")} testID="option-send-answered" accessibilityRole="button" accessibilityState={{ disabled: false }} onPress={partialPress} style={[{ minHeight: queue ? 44 : 28, justifyContent: "center" }, focusStyle("option-send-answered")]}>
          <Text numberOfLines={queue && !queueing ? 2 : undefined} style={{ ...label, color: tokens.foregroundMuted, textDecorationLine: "underline" }}>{t(queueing ? "answerCard.queueAnswered" : queue ? "answerQueue.sendAnswered" : "answerCard.sendAnswered", { ...(queue ? { title: queue.title } : {}), chosen: answeredCount, total: session.set.questions.length })}</Text>
        </Pressable> : null;
        // The stopped-agent confirmation. It appears when Send or Send answered is pressed on
        // a card whose agent reported `error` or `closed`, names the risk once, and sends only
        // from its own button. Over the option cap the same press continues into that warning,
        // so both gates keep their own second press.
        const stoppedRow = stoppedStep ? <View testID="option-stopped-confirm" style={{ gap: 4 }}>
          <Text testID="option-stopped-confirm-text" accessibilityRole="alert" style={{ ...muted, color: tokens.danger }}>
            {t("answerQueue.answerAnywayConfirm")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Pressable testID="option-stopped-confirm-send" accessibilityRole="button" onPress={(event: unknown) => {
              if (queue && !queue.isCurrent()) return;
              const keyboard = pressedByKeyboard(event);
              const kind = stoppedStep.kind;
              setStoppedConfirm(null);
              const current = getOptionSessionAt(agentId, at);
              if (!current || current.at !== at) return;
              if (overLimit.length && !(limitStep?.step === "confirm" && limitStep.kind === kind)) {
                setLimitConfirm({ key: cardKey, step: "warn", kind });
                // The stopped row that held focus is gone; the cap warning replaces it.
                if (keyboard) focus("option-limit-trim");
                return;
              }
              if (kind === "partial") partialNow(); else sendNow();
            }} style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.danger }, focusStyle("option-stopped-confirm-send")]}>
              <Text style={{ ...label, color: tokens.danger, fontWeight: "700" }}>{t("answerQueue.sendAnyway")}</Text>
            </Pressable>
            <Pressable testID="option-stopped-cancel" accessibilityRole="button" onPress={() => setStoppedConfirm(null)}
              style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }, focusStyle("option-stopped-cancel")]}>
              <Text style={label}>{t("answerCard.multiLimitCancel")}</Text>
            </Pressable>
          </View>
        </View> : null;
        // The over-cap warning. It appears when Send is pressed, replaces neither Send nor
        // the partial exit, and asks once. `trim` keeps the first letters within the cap,
        // `anyway` asks for a second press, and that second press sends exactly what the
        // card holds. With no warning open the row is absent, so the card can be edited
        // freely before the reader commits.
        const limitRow = overLimit.length && limitStep ? (() => {
          const first = overLimit[0]!;
          const confirming = limitStep?.step === "confirm";
          const action = limitStep?.kind ?? "send";
          return <View testID="option-multi-limit-warning" style={{ gap: 4 }}>
            {confirming
              ? <Text testID="option-limit-confirm-text" accessibilityRole="alert" style={{ ...muted, color: tokens.danger }}>{t("answerCard.multiLimitConfirm")}</Text>
              : <Text testID="option-multi-limit-over" accessibilityRole="alert" style={{ ...muted, color: tokens.danger }}>
                {t("answerCard.multiLimitOver", { count: first.limit, chosen: first.letters.length })}
              </Text>}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {confirming ? <>
                <Pressable {...focusProps("option-limit-confirm")} testID="option-limit-confirm" accessibilityRole="button" onPress={() => {
                  setLimitConfirm(null);
                  if (action === "partial") partialNow(); else sendNow();
                }} style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.danger }, focusStyle("option-limit-confirm")]}>
                  <Text style={{ ...label, color: tokens.danger, fontWeight: "700" }}>{t("answerCard.multiLimitConfirmAction")}</Text>
                </Pressable>
                <Pressable {...focusProps("option-limit-cancel")} testID="option-limit-cancel" accessibilityRole="button" onPress={(event: unknown) => {
                  setLimitConfirm(null);
                  if (pressedByKeyboard(event)) focus(action === "partial" ? "option-send-answered" : "option-send");
                }} style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }, focusStyle("option-limit-cancel")]}>
                  <Text style={label}>{t("answerCard.multiLimitCancel")}</Text>
                </Pressable>
              </> : <>
                <Pressable {...focusProps("option-limit-trim")} testID="option-limit-trim" accessibilityRole="button" onPress={() => {
                  trimToLimit(agentId, at);
                  setLimitConfirm(null);
                  focus("option-send");
                }} style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.accent }, focusStyle("option-limit-trim")]}>
                  <Text style={{ ...label, color: tokens.accent, fontWeight: "700" }}>{t("answerCard.multiLimitTrimAction", { count: first.limit })}</Text>
                </Pressable>
                <Pressable {...focusProps("option-limit-send-anyway")} testID="option-limit-send-anyway" accessibilityRole="button" onPress={(event: unknown) => {
                  setLimitConfirm({ key: cardKey, step: "confirm", kind: action });
                  if (pressedByKeyboard(event)) focus("option-limit-confirm");
                }} style={[{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }, focusStyle("option-limit-send-anyway")]}>
                  <Text style={label}>{t("answerCard.multiLimitSendAnyway", { chosen: first.letters.length })}</Text>
                </Pressable>
              </>}
            </View>
          </View>;
        })() : null;
        // The confirmation strip names the questions that stay unanswered in one line. The
        // visible text is only that short list; the full explanation stays on the label for
        // screen readers. It stays visible during the countdown too, so the reader can
        // still take the send back. The strip gets a row of its own above the action row:
        // inside Send's flex item the `minWidth: 0` block can be squeezed below the text
        // width, and `numberOfLines` would then clip it at 390 px or at a larger text scale.
        const partialNote = partialCapable ? <Text testID="option-partial-note" numberOfLines={1} ellipsizeMode="tail" accessibilityLabel={partialNoteFullText} style={{ ...muted, lineHeight: tokens.fs(16) }}>{partialNoteText}</Text> : null;
        // A full-width row keeps the whole list on one line whatever the text scale; the
        // count fallback above still bounds the text for very long lists.
        const partialNoteRow = (horizontal: number, top: number) => partialButton && partialNote
          ? <View testID="option-partial-note-row" style={{ paddingHorizontal: horizontal, ...(top ? { paddingTop: top } : {}) }}>{partialNote}</View>
          : null;
        if (queue) return <View testID="answer-queue-footer" onLayout={queue.onFooterLayout ? event => queue.onFooterLayout!(event.nativeEvent.layout.height) : undefined} style={{ flexShrink: 0, gap: 4, padding: 12, borderTopWidth: 1, borderColor: tokens.border, backgroundColor: fills.raisedFooter }}>
          {nextQuestion}
          {sendError}
          {session.sending ? <Text accessibilityLiveRegion="polite" style={muted}>{t("answerQueue.checking")}</Text> : null}
          {reviewLine}
          {preview}
          {partialNote}
          {stoppedRow}
          {limitRow}
          {holding ? holdRow : <>{sendButton}{partialButton}</>}
        </View>;
        const hint = (Platform.OS === "web" && !compact) || (customOpen && customConfirmed === undefined) ? <Text testID="option-hint" style={{ ...muted, lineHeight: hintHeight, minHeight: hintHeight, fontFamily: customOpen && customConfirmed === undefined ? tokens.fontUi : tokens.fontMono, flexShrink: 1 }}>{customOpen && customConfirmed === undefined
          ? t("answerCard.hintCustom")
          : focused === "option-send"
          ? t("answerCard.hintSend").replace(/^Tab →\s*/, "↵ ").toLowerCase()
          : `${t("answerCard.hintMove").replace(/^↑\s*↓/, "↑↓")} · ↵ ${t("answerCard.hintPick").replace(/^A B C D\s*/, "")}`}</Text> : <View testID="option-hint-slot" style={{ minHeight: hintHeight }} />;
        // The secondary text button keeps its block in Send's row. The block is one flex
        // item: if a narrow width or a larger text scale makes it too wide, the row wraps
        // and only this block moves to the next line; Send is drawn first in a row-reverse
        // row and stays put. The note itself is no longer in this block (see
        // `partialNoteRow`).
        // The block may grow into the free space but must not be squeezed below the
        // secondary button's own width: at a larger text scale that squeeze let the
        // button overlap Send. With no shrink, the row's wrap moves the whole block
        // to its own line instead.
        const partialContent = partialButton ? <>{sendButton}<View testID="option-partial-block" style={{ flexGrow: 1, flexShrink: 0, flexBasis: "auto", minWidth: 0, maxWidth: "100%" }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>{partialButton}</View>
        </View></> : null;
        const hintVisible = (Platform.OS === "web" && !compact) || (customOpen && customConfirmed === undefined);
        if (!pinnedBody) return <View style={{ padding: 16, gap: 8, borderTopWidth: 1, borderColor: tokens.border, borderBottomLeftRadius: 11, borderBottomRightRadius: 11, backgroundColor: fills.raisedFooter }}>
          {reviewLine}
          {limitRow}
          <View style={{ flexDirection: hasCustomAnswer || holding ? "column" : partialButton ? "row-reverse" : "row", alignItems: hasCustomAnswer || holding ? "stretch" : "center", justifyContent: partialButton ? "flex-start" : "space-between", gap: 8, flexWrap: partialButton ? "wrap" : undefined }}>
            {preview}
            {holding ? <>{partialNote ? <View style={{ minHeight: hintHeight, justifyContent: "center" }}>{partialNote}</View> : null}{holdRow}</> : partialButton ? <View style={{ flexDirection: "column", gap: 8, flex: 1 }}>
              {hintVisible ? hint : null}
              {partialNoteRow(0, 0)}
              <View style={{ flexDirection: "row-reverse", alignItems: "center", justifyContent: "flex-start", gap: 8, flexWrap: "wrap" }}>{partialContent}</View>
            </View> : <>{hint}{sendButton}</>}
          </View>
        </View>;
        // One bottom row: progress on the left, Send on the right, and no keyboard hint. A written
        // answer may take its own line above that row. This leaves the question body the height.
        // A partial answer replaces the progress line with a block holding the one-line note and
        // the secondary text button, still inside that same row.
        return <View testID="option-footer" style={{ borderTopWidth: 1, borderColor: tokens.border, borderBottomLeftRadius: 11, borderBottomRightRadius: 11, backgroundColor: "transparent", ...(compactSheet ? { flexShrink: 0 } : {}) }}>
          {reviewLine ? <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>{reviewLine}</View> : null}
          {limitRow ? <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>{limitRow}</View> : null}
          {compactSheet ? null : preview}
          {partialNoteRow(12, 8)}
          {holding && partialNote ? <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>{partialNote}</View> : null}
          <View testID="option-footer-row" style={{ flexDirection: partialButton ? "row-reverse" : "row", alignItems: "center", justifyContent: partialButton ? "flex-start" : undefined, gap: 12, flexWrap: partialButton ? "wrap" : undefined, padding: 12 }}>
            {holding ? holdRow : partialContent ?? <><Text testID="option-progress" style={{ ...muted, flexShrink: 1 }}>{progressText}</Text>{sendButton}</>}
          </View>
        </View>;
      })()}
    </View>
  );
}
