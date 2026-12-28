import { useCallback, useSyncExternalStore } from "react";
import type { PaseoAgentHandle, PaseoAgentTimelineRefetchOptions } from "@getpaseo/client";
import { containsAnswerShape, matchCardRestore, normalizeNote } from "../shared/answer-text";
import {
  answerFollowupId, confirmedAnswerChangeSchema, formatAnswerFollowup, hasHostDelivery, latestConfirmedAnswerChange,
  readAnswerFollowup, sameOriginalAnswer, type AnswerFollowupKind, type ConfirmedAnswerChange,
} from "../shared/answer-followup";
import { classifyUserMessage } from "../shared/user-message-kind";
import { choiceLetters, formatPartialAnswers, parseAnswerCardQuestions, questionNumber } from "./option-questions";
import type { OptionQuestionSet, PartialAnswerChoice } from "./option-questions";
import {
  carryRephraseAnswers, formatRephraseMessage, rephraseLooksLikeAnswer, rephraseQuestionsFromSet,
  REPHRASE_WINDOW_MS, type RephraseCardTrace, type RephraseDraftSnapshot, type RephraseLanguage,
  type RephraseQuestionSnapshot,
} from "../shared/rephrase";
import { customAnswerLetter, formatCustomAnswers } from "./option-custom-answer";
import type { ConfirmedOptionAnswer } from "./option-custom-answer";
import { parseCustomAnswerHistory } from "./option-custom-history";
import { isSystemEnvelope } from "../shared/envelope";
import { DraftCacheUnavailable, getEnhancerPreferences, onEnhancerPreferencesReady, patchStoredAnswerOutcome, saveDismissedOptionReply, updateEnhancerPreferences } from "./preferences";
import { AnswerNotDispatchedError, describeSendError } from "./answer-send-error";
import {
  answerQueueHandle, checkAnswerQueueSupport, isUnsupportedQueueError, markQueueUnsupported, QUEUE_READ_TIMEOUT_MS,
} from "./host-answer-queue";
import {
  ANSWER_OUTCOME_HISTORY_LIMIT, answerCardTime, answerMessageId, answerMessageIdSchema, answerTurnOutcomeSchema,
  type AnswerOutcomeEvent, type AnswerTurnOutcome,
} from "../shared/answer-outcome";

/**
 * Answer-card send state. This table is the contract; `test/answer-card-state-table.test.cjs`
 * has one row per transition.
 *
 * States: `idle` (editable or unconfirmed), `holding`, `sending` (live or restored
 * checking), `queued` (awaiting host delivery or withdrawal), `sent`, `undone`.
 * A card key is `agentId + reply time`.
 *
 *  1. `idle` + ordinary chat message -> readOnly; the message is the recorded answer
 *     (`waiting` with a recoverable draft, `unsafe` while unverified, otherwise `ended`).
 *  2. `undone` + reload -> `idle`; `ignoredAnswerTimes` comes back from the draft and
 *     no interruption notice is shown.
 *  3. `undone` + a message after Undo -> readOnly; only the messages present at Undo
 *     are ignored, later messages classify normally.
 *  4. `idle` + `sendUnconfirmed` + a different typed answer -> clear the pending
 *     snapshot and adopt the chat answer, exactly like an idle card. This includes an
 *     answer typed during the checking window: the timeout itself adopts it.
 *  5. `holding` + the same text in chat -> do not send twice; `sent` records that
 *     message as its answer.
 *  6. `holding` + a different answer in chat -> still send the captured snapshot;
 *     the hand-typed message can coexist in the transcript.
 *  7. live `sending` + abort -> `sending` + `restoredSendCheck` (re-check on reload).
 *  8. restored `sending`/checking + abort -> stays `sending` with its timer cleared;
 *     the next client load re-checks from the persisted draft. Teardown path only.
 *  9. `holding` + switching the hold setting off -> the running countdown continues
 *     and sends; turning the setting off does not cancel an existing hold.
 * 10. `sent` + missing record (legacy write, failed write, or evicted) -> fall back to
 *     the timeline; it can mis-record a pre-answer message. See known limitations.
 * 11. a new assistant reply (new card) during `holding`/`sending`/`sent` -> the old
 *     card keeps its state; the new card is independent.
 * 12. live `sending`: the non-queued host send starts a 15 s check window when the host
 *     call is issued (not at the Send press, so a send waiting behind an earlier one is
 *     not warned early). A queue dispatch has its own watch and does not start this timer.
 *     When it expires the card stays locked and offers Check now / Open conversation.
 * 13. send identity: when the host call is issued, both whole-card and partial sends
 *     record the newest timeline number the client has read (`sendBaselineEpoch` +
 *     `sendBaselineSeq`, from the page window) and persist it with the pending send.
 *     The number is the host's own sequence, not a clock: a reload keeps it. A send
 *     without a number can still succeed through the host result, but it is never
 *     confirmed from the timeline and Check now is `failed`.
 * 14. live Check now reads the projected tail page (`direction: "tail"`, `projection:
 *     "projected"`, `wholeTurns: true`) and walks back at most three pages. A match is
 *     a `user_message` row whose epoch equals the recorded one, whose `seqStart` is
 *     greater than `sendBaselineSeq`, and whose text is exactly the snapshot. A change
 *     follow-up also requires its own message ID. Rows at or before the baseline are
 *     never evidence, even when a replay restamped their time;
 *     they are not published into the feed. A page reaches the send when it holds a row
 *     at or before the baseline, or when `hasOlder === false`; a check that reaches the
 *     send with no match is `missed` and offers Back to editing / Send again with the
 *     duplicate warning. An epoch change, a missing number, an incomplete/failed read,
 *     a page with no row number, a tail page with `hasNewer`, or three pages that never
 *     reach the baseline is `failed` and offers Check again / Open conversation / Back
 *     to editing; it never offers Send again and never claims the message is missing.
 *     The whole read has a card-level cap (5 s): when it passes the card is `failed`,
 *     not left in `checking`, and a late page cannot change it.
 * 15. released after Back to editing: `releasedSendToken` keeps the identity of the old
 *     attempt; a newer `sendToken` makes its late result irrelevant. If the old attempt
 *     succeeds while idle and the answer is unchanged -> `settleSent`. If the answer
 *     changed -> keep the draft, set `lateSendNotice`, clear `sendUnconfirmed` /
 *     `interruptedSend`, and persist that outcome so a reload keeps the confirmed
 *     notice instead of falling back to `sendUnconfirmed` (a follow-up card has no draft
 *     of its own, so its notice stays in memory). If a new hold started after
 *     the release:
 *       a. frozen hold text equals the old text -> take and clear the hold timer, then
 *          `settleSent` with `lateSendNotice`; the countdown does not send again.
 *       b. frozen hold text differs -> keep the hold running, set `lateSendNotice`, and
 *          let the new hold send its own answer; the old text never overwrites the draft.
 *     The old text is remembered as `lastConfirmedText` and persisted with the notice; a
 *     later successful send clears both, a failed send keeps them.
 *     Sending that exact text again first shows `duplicateSendWarningFor` and sends
 *     nothing; the next Send press sends the duplicate. This applies to whole-card and
 *     partial sends alike; the card draws the same warning line for either, comparing it
 *     with the text that press would send. A late success for an attempt whose token is
 *     not the card's current attempt is ignored. If an ordinary chat message takes a
 *     released card over as its answer, that adoption clears `sendUnconfirmed` and
 *     `interruptedSend`.
 * 16. reload while live `timedOut` / `checking` / `missed` / `failed`: the persisted draft
 *     is still an in-flight `sending` one, so the new client restores `sending` with
 *     `restoredSendCheck`, the persisted number, and a fresh 15 s window; at that deadline
 *     it becomes `idle` + `sendUnconfirmed` with the choices kept unless a row after the
 *     number matches. A released card restores `idle` + `sendUnconfirmed` and stays
 *     editable; a persisted late notice restores `idle` + `lateSendNotice` without
 *     `sendUnconfirmed`. `releasedSendToken` is not persisted.
 * 17. a host rejection after the 15 s window (including while `checking`/`missed`/`failed`)
 *     still runs `setSendError`: the card becomes `idle` with the error and keeps its
 *     choices; the check row and `missed` choice disappear. After a release
 *     (`sending: false`) the old attempt's rejection is ignored for card state: the card
 *     stays `idle` + `sendUnconfirmed` because the reader already owns it; it is not a
 *     confirmed send.
 * 18. two releases on the same card: the second release overwrites `releasedSendToken`.
 *     The first attempt's late success then matches neither the current token nor the
 *     released one, so it is ignored and cannot clear the second release's unconfirmed
 *     state; a third Send still works. Only the most recently released attempt may set
 *     `lateSendNotice`.
 * 19. a live `send()` that never returns keeps `sending` until the reader checks or
 *     reloads; nothing is ever resent automatically.
 * 20. `cancelSendHold` always enters `undone`, never `idle`; `idle` is the initial
 *     state, a send failure, a restored countdown, or the post-timeout state.
 * 21. `queued` ignores human chat messages. An exact host delivery advances it to
 *     `sent`, a confirmed withdrawal restores `undone`, and inconclusive reads keep it locked.
 *     A recovery check unlocks an unconfirmed send only when the queue and complete history lack its ID.
 * 22. follow-up `Send again` after a `missed` check starts the follow-up hold, not the
 *     whole-card hold: the card keeps its sent record, the countdown sends the follow-up
 *     text once, and a second press while it runs does nothing.
 * 23. restored `sending`: only a row after the persisted number in the same epoch confirms
 *     it, so a replayed older answer cannot. A draft written before numbers existed is
 *     never confirmed once its window has run: it waits out the window and unlocks as
 *     `idle` + `sendUnconfirmed` (or takes over a typed message), never as `sent`. If no
 *     host result arrives and no row matches, the card also unlocks as `idle` +
 *     `sendUnconfirmed`. The rule stops at the window: a snapshot that never reached the
 *     host - a draft whose `sending` phase carries no send time - comes back as a stopped
 *     countdown and may still settle as `sent` from a same-text row while it has not
 *     reported `sendUnconfirmed` and the card still holds exactly its selection.
 *
 * Persistence: unfinished choices/custom text and the confirmed `sentAnswer` record
 * share one draft entry, but `preferences.ts` caps them separately (40 live drafts,
 * 200 sent records). A pending send stores its captured text, choices and the timeline
 * number together (`pendingSendText`/`pendingSendChoices`/`pendingSendSeq`); an immediate
 * Send captures both at the press. A late notice stores `lateSendNotice` and
 * `lastConfirmedText`. A sent record wins over the timeline on reload.
 */
export interface SentAnswerRecord {
  text: string;
  sentAt: number;
  choices: Record<string, string>;
  /** The notes frozen with the letters at Send; absent in records from before they were kept. */
  notes?: Record<string, string>;
  answerAt?: number;
  messageId?: string;
  outcome?: AnswerTurnOutcome;
}

export interface AnswerDraftV1 {
  schema: 1;
  /** Exact reply identity. Older drafts without it are usable only by the ordinary card. */
  replyText?: string;
  choices: Record<string, string>;
  customDrafts: Record<string, string>;
  customOpen: Record<string, boolean>;
  /** One note per question index; absent in drafts written before notes were stored. */
  notes?: Record<string, string>;
  activeQuestion: number;
  /** The reader already pressed Continue. Survives a client remount; history cannot say this. */
  resumed?: true;
  /** A send was in progress when the client went away; nothing may have left the machine. */
  interruptedSend?: true;
  /** The snapshot captured when Send was pressed, so a restored card can check the timeline. */
  pendingSendText?: string;
  /** The old schema must see a queued send as an in-flight send. */
  pendingSendPhase?: "holding" | "sending";
  pendingSendQueued?: true;
  /** Local time the countdown or send started, used to find the card's own message. */
  pendingSendAt?: number;
  /** The host's newest timeline number when the send left; rows after it are the echo. */
  pendingSendSeq?: number;
  pendingSendEpoch?: string;
  pendingSendMessageId?: string;
  /** Choices captured with the pending text; kept apart from later edits. */
  pendingSendChoices?: Record<string, string>;
  /** Notes captured with the pending text; the host draft's own notes are not used. */
  pendingSendNotes?: Record<string, string>;
  /** The review segments captured with the pending message; absent in older drafts. */
  pendingSendReview?: { kind: "send" | "partial"; segments: string[] };
  /** Reuse the original ID after an inconclusive queue send is unlocked. */
  queueRetryMessageId?: string;
  /** User messages present when a hold was undone; they are not the card's answer. */
  ignoredAnswerTimes?: number[];
  /** The card's own confirmed send. This record wins over the timeline on reload. */
  sentAnswer?: SentAnswerRecord;
  /** Latest confirmed change, for the card display only. */
  confirmedChange?: ConfirmedAnswerChange;
  /** A change queued on this device whose host row has not been claimed yet. */
  pendingChange?: ConfirmedAnswerChange;
  /** Write-only signal: drop a stored pending claim for this message. Not reloaded. */
  dropPendingMessageId?: string;
  /** A restored send waited out its confirmation window without finding the answer. */
  sendUnconfirmed?: true;
  /** A late host result confirmed an earlier attempt; persists so a reload keeps it. */
  lateSendNotice?: true;
  /** The exact text of that late-confirmed attempt, for the repeat warning after reload. */
  lastConfirmedText?: string;
  /** Questions the reader switched to Multiple; absent in drafts from before it existed. */
  multi?: Record<string, boolean>;
}

export interface AnswerDraftStore {
  /** Returns whatever was stored; the caller validates before using it. */
  read(key: string): unknown;
  /** This store can apply a draft merge to each fresh host revision, even on a cache hit. */
  mergeOnWrite?: true;
  /**
   * A store that reports DraftCacheUnavailable must support merging against a fresh read.
   * The callback may return undefined to leave the stored draft untouched; `false` keeps a
   * pending preview block out of this write.
   */
  write(
    key: string,
    draft: AnswerDraftV1 | ((previous: unknown) => AnswerDraftV1 | undefined),
    includeDirtyBlocks?: boolean,
  ): void | Promise<void>;
  clear?(key: string): void | Promise<void>;
}

let draftStore: AnswerDraftStore | null = null;

/** Wire the host-backed store once at startup. Without one, drafts stay in memory only. */
export function setAnswerDraftStore(store: AnswerDraftStore | null): void {
  draftStore = store;
}

export function answerDraftKey(agentId: string, at: number): string {
  return `${agentId}\u0000${at}`;
}

function stringRecord(value: unknown): Record<string, string> | null {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!/^\d+$/.test(key) || typeof entry !== "string") return null;
    out[key] = entry;
  }
  return out;
}

function booleanRecord(value: unknown): Record<string, boolean> | null {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, boolean> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!/^\d+$/.test(key) || typeof entry !== "boolean") return null;
    out[key] = entry;
  }
  return out;
}

/** A stored Multiple switch record: explicit true and false entries survive a reload. */
function multiRecordFromDraft(value: unknown): Record<string, boolean> | null {
  if (value === undefined) return {};
  return booleanRecord(value);
}

/** The Multiple switches worth storing: every explicit on/off choice, keyed by index. */
function multiRecord(session: OptionSession): Record<string, boolean> | undefined {
  const entries = Object.entries(session.multi).filter(([, on]) => typeof on === "boolean").map(([index, on]) => [index, on] as const);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** A shape we do not recognise is dropped, never migrated and never guessed at. */
function decodeDraft(raw: unknown): AnswerDraftV1 | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.schema !== 1) return null;
  if (!["choices", "customDrafts", "customOpen", "activeQuestion"].every(key => Object.prototype.hasOwnProperty.call(value, key))) return null;
  const choices = stringRecord(value.choices);
  const customDrafts = stringRecord(value.customDrafts);
  const customOpen = booleanRecord(value.customOpen);
  const notes = stringRecord(value.notes);
  const activeQuestion = value.activeQuestion;
  if (!choices || !customDrafts || !customOpen || !notes) return null;
  if (typeof activeQuestion !== "number" || !Number.isInteger(activeQuestion) || activeQuestion < 0) return null;
  const resumed = value.resumed === true ? true as const : undefined;
  const interruptedSend = value.interruptedSend === true ? true as const : undefined;
  const pendingSendText = typeof value.pendingSendText === "string" ? value.pendingSendText : undefined;
  const pendingSendPhase = value.pendingSendPhase === "queued" ? "sending"
    : value.pendingSendPhase === "holding" || value.pendingSendPhase === "sending" ? value.pendingSendPhase : undefined;
  const pendingSendQueued = value.pendingSendPhase === "queued" || (pendingSendPhase === "sending" && value.pendingSendQueued === true);
  const pendingSendAt = typeof value.pendingSendAt === "number" && Number.isFinite(value.pendingSendAt) ? value.pendingSendAt : undefined;
  const pendingSendSeq = typeof value.pendingSendSeq === "number" && Number.isFinite(value.pendingSendSeq) ? value.pendingSendSeq : undefined;
  const pendingSendEpoch = typeof value.pendingSendEpoch === "string" && value.pendingSendEpoch ? value.pendingSendEpoch : undefined;
  const pendingSendMessageId = answerMessageIdSchema.safeParse(value.pendingSendMessageId).data;
  const pendingSendChoices = value.pendingSendChoices === undefined ? undefined : stringRecord(value.pendingSendChoices);
  const pendingSendNotes = value.pendingSendNotes === undefined ? undefined : stringRecord(value.pendingSendNotes);
  let pendingSendReview: { kind: "send" | "partial"; segments: string[] } | undefined;
  if (value.pendingSendReview && typeof value.pendingSendReview === "object" && !Array.isArray(value.pendingSendReview)) {
    const review = value.pendingSendReview as Record<string, unknown>;
    if ((review.kind === "send" || review.kind === "partial") && Array.isArray(review.segments)
      && review.segments.length <= 200 && review.segments.every(segment => typeof segment === "string")) {
      pendingSendReview = { kind: review.kind, segments: review.segments as string[] };
    }
  }
  const queueRetryMessageId = answerMessageIdSchema.safeParse(value.queueRetryMessageId).data;
  const ignoredAnswerTimes = Array.isArray(value.ignoredAnswerTimes)
    ? value.ignoredAnswerTimes.filter((time): time is number => typeof time === "number" && Number.isFinite(time))
    : undefined;
  let sentAnswer: SentAnswerRecord | undefined;
  if (value.sentAnswer && typeof value.sentAnswer === "object" && !Array.isArray(value.sentAnswer)) {
    const raw = value.sentAnswer as Record<string, unknown>;
    const answerChoices = stringRecord(raw.choices);
    const answerAt = typeof raw.answerAt === "number" && Number.isFinite(raw.answerAt) ? raw.answerAt : undefined;
    if (typeof raw.text === "string" && typeof raw.sentAt === "number" && Number.isFinite(raw.sentAt) && answerChoices) {
      const messageId = answerMessageIdSchema.safeParse(raw.messageId).data;
      const outcome = answerTurnOutcomeSchema.safeParse(raw.outcome).data;
      const answerNotes = raw.notes === undefined ? undefined : stringRecord(raw.notes);
      sentAnswer = { text: raw.text, sentAt: raw.sentAt, choices: answerChoices,
        ...(answerNotes && Object.keys(answerNotes).length ? { notes: answerNotes } : {}),
        ...(answerAt !== undefined ? { answerAt } : {}), ...(messageId ? { messageId } : {}), ...(outcome ? { outcome } : {}) };
    }
  }
  const confirmedChange = sentAnswer ? confirmedAnswerChangeSchema.safeParse(value.confirmedChange).data : undefined;
  const pendingParsed = sentAnswer ? confirmedAnswerChangeSchema.safeParse(value.pendingChange).data : undefined;
  const pendingChange = pendingParsed && pendingParsed.messageId !== confirmedChange?.messageId ? pendingParsed : undefined;
  const sendUnconfirmed = value.sendUnconfirmed === true ? true as const : undefined;
  const lateSendNotice = value.lateSendNotice === true ? true as const : undefined;
  const lastConfirmedText = typeof value.lastConfirmedText === "string" && value.lastConfirmedText ? value.lastConfirmedText : undefined;
  const multi = multiRecordFromDraft(value.multi);
  if (!multi) return null;
  return {
    schema: 1, choices, customDrafts, customOpen, activeQuestion,
    ...(Object.keys(notes).length ? { notes } : {}),
    ...(typeof value.replyText === "string" ? { replyText: value.replyText } : {}),
    ...(Object.keys(multi).length ? { multi } : {}),
    ...(resumed ? { resumed } : {}),
    ...(interruptedSend ? { interruptedSend } : {}),
    ...(pendingSendText !== undefined ? { pendingSendText } : {}),
    ...(pendingSendPhase ? { pendingSendPhase } : {}),
    ...(pendingSendQueued ? { pendingSendQueued: true as const } : {}),
    ...(pendingSendAt !== undefined ? { pendingSendAt } : {}),
    ...(pendingSendSeq !== undefined ? { pendingSendSeq } : {}),
    ...(pendingSendSeq !== undefined && pendingSendEpoch ? { pendingSendEpoch } : {}),
    ...(pendingSendMessageId ? { pendingSendMessageId } : {}),
    ...(pendingSendChoices ? { pendingSendChoices } : {}),
    ...(pendingSendNotes && Object.keys(pendingSendNotes).length ? { pendingSendNotes } : {}),
    ...(pendingSendReview ? { pendingSendReview } : {}),
    ...(queueRetryMessageId ? { queueRetryMessageId } : {}),
    ...(ignoredAnswerTimes?.length ? { ignoredAnswerTimes } : {}),
    ...(sentAnswer ? { sentAnswer } : {}),
    ...(confirmedChange ? { confirmedChange } : {}),
    ...(pendingChange ? { pendingChange } : {}),
    ...(sendUnconfirmed ? { sendUnconfirmed } : {}),
    ...(lateSendNotice ? { lateSendNotice } : {}),
    ...(lateSendNotice && lastConfirmedText ? { lastConfirmedText } : {}),
  };
}

type DraftRead = { kind: "valid"; value: AnswerDraftV1 } | { kind: "absent" | "invalid" | "unavailable" | "stale" };
function inspectDraft(agentId: string, at: number): DraftRead {
  if (!draftStore) return { kind: "unavailable" };
  try {
    const raw = draftStore.read(answerDraftKey(agentId, at));
    if (raw === undefined || raw === null) return { kind: "absent" };
    const value = decodeDraft(raw);
    return value ? { kind: "valid", value } : { kind: "invalid" };
  } catch (error) {
    return { kind: DraftCacheUnavailable && error instanceof DraftCacheUnavailable ? "stale" : "unavailable" };
  }
}

/** Resolve unfinished answers and their modes together for both write and restore. */
function mergeDraftQuestions(session: OptionSession, draft: AnswerDraftV1 | null, skipChoices?: ReadonlySet<number>, skipMulti?: ReadonlySet<number>) {
  const choices = { ...session.choices };
  const multi = { ...session.multi };
  const customConfirmed = { ...session.customConfirmed };
  const trimmed = new Set<number>();
  let touched = false;
  session.set.questions.forEach((question, index) => {
    const local = choices[index];
    const choiceEdited = skipChoices?.has(index);
    const switchEdited = skipMulti?.has(index);
    const localRun = choiceLetters(local ?? "").length > 1;
    const mode = choiceEdited || switchEdited || localRun ? multi[index] : draft?.multi?.[index] ?? multi[index];
    if (mode !== undefined && mode !== multi[index]) {
      multi[index] = mode;
      touched = true;
    }
    const stored = draft?.choices[index];
    if (local !== undefined || choiceEdited || stored === undefined) return;
    const letters = choiceLetters(stored);
    // An explicit local switch-off rejects a late run, not just its extra letters.
    if (switchEdited && mode !== true && letters.length > 1) return;
    const draftText = draft?.customDrafts[index];
    if (customAnswerLetter(question) === stored && draftText !== undefined) {
      if (!draftText.trim()) return;
      choices[index] = stored;
      customConfirmed[index] = draftText;
    } else {
      if (!letters.length || letters.some(candidate => !question.options.some(option => option.letter === candidate))) return;
      // A cap the question states wins over a stored run that predates it. The cut is
      // reported through `trimmed`, so the card can say it kept the first N instead of
      // quietly dropping letters.
      const limit = question.maxChoices;
      if (mode === true && limit !== undefined && letters.length > limit) {
        choices[index] = letters.slice(0, limit).join(",");
        trimmed.add(index);
      } else {
        choices[index] = mode === true ? letters.join(",") : letters[0]!;
      }
    }
    touched = true;
  });
  return { choices, multi, customConfirmed, touched, trimmed };
}

/** Notes a draft brings to questions the reader has not edited in this client. */
function notesFromDraft(
  session: OptionSession,
  draft: AnswerDraftV1 | null,
  skipNotes?: ReadonlySet<number>,
): { notes: OptionSession["notes"]; touched: boolean } {
  const notes = { ...session.notes };
  let touched = false;
  for (const [key, text] of Object.entries(draft?.notes ?? {})) {
    const index = Number(key);
    if (!session.set.questions[index] || notes[index] !== undefined || skipNotes?.has(index)) continue;
    const value = normalizeNote(text);
    if (!value) continue;
    notes[index] = value;
    touched = true;
  }
  return { notes, touched };
}

/**
 * Fill what history left open from a draft. History wins on any question it
 * answered; nothing is invented for a question the user never touched.
 * `skipChoices` holds questions the reader answered or cleared in this client;
 * `skipMulti` holds questions whose Multiple switch they flipped. The two are
 * kept apart so a switch edit does not also discard a stored single answer.
 */
function mergeDraft(session: OptionSession, draft: AnswerDraftV1, skipChoices?: ReadonlySet<number>, skipMulti?: ReadonlySet<number>, skipNotes?: ReadonlySet<number>): OptionSession | null {
  // A draft written before replies carried their text has no identity to check; the queue
  // never prefills from one, while an ordinary card still restores it.
  const legacyDraft = draft.replyText === undefined ? { restoredUnboundDraft: true as const } : {};
  if (draft.sentAnswer) {
    const sent = draft.sentAnswer;
    const change = draft.confirmedChange;
    const confirmedChange = change && readAnswerFollowup(change.messageId, change.text)?.at === session.at ? change : undefined;
    const pendingRaw = draft.pendingChange;
    const pendingChange = pendingRaw && readAnswerFollowup(pendingRaw.messageId, pendingRaw.text)?.at === session.at
      && pendingRaw.messageId !== confirmedChange?.messageId ? pendingRaw : undefined;
    const choices: Record<number, string | undefined> = {};
    const customConfirmed: Record<number, string> = {};
    const multi = { ...session.multi };
    for (const [index, on] of Object.entries(draft.multi ?? {})) {
      const i = Number(index);
      if (session.set.questions[i]) multi[i] = on;
    }
    for (const [index, letter] of Object.entries(sent.choices)) {
      const i = Number(index);
      const question = session.set.questions[i];
      if (!question) continue;
      const letters = choiceLetters(letter);
      const draftText = draft.customDrafts[index];
      const custom = letters.length === 1 && customAnswerLetter(question) === letters[0] && draftText !== undefined;
      if (custom) {
        if (!draftText.trim()) continue;
        choices[i] = letters[0];
        customConfirmed[i] = draftText;
        continue;
      }
      if (!letters.length || letters.some(candidate => !question.options.some(option => option.letter === candidate))) continue;
      choices[i] = letters.join(",");
      if (letters.length > 1) multi[i] = true;
    }
    const restoredSentNotes = sent.notes
      ? normalizedNoteRecord(sent.notes)
      : notesFromFrozenText(session.set, sent.text);
    return {
      ...session,
      ...legacyDraft,
      choices,
      multi,
      // The editable draft stays the host's ordinary notes; the sent record above is a
      // separate view of what actually left.
      notes: notesFromDraft(session, draft, skipNotes).notes,
      ...(Object.keys(restoredSentNotes).length ? { sentNotes: restoredSentNotes } : {}),
      customDrafts: { ...session.customDrafts, ...draft.customDrafts },
      customOpen: { ...session.customOpen, ...draft.customOpen },
      customConfirmed,
      activeQuestion: draft.activeQuestion < session.set.questions.length ? draft.activeQuestion : session.activeQuestion,
      readOnly: true,
      sendState: "sent",
      sentText: sent.text,
      sentAt: sent.sentAt,
      sentMessageId: sent.messageId,
      sentOutcome: sent.outcome ?? (sent.messageId && sent.messageId === session.sentMessageId ? session.sentOutcome : undefined),
      answeredText: sent.text,
      confirmedChange,
      ...(pendingChange ? { pendingChange } : {}),
      answerAt: sent.answerAt ?? null,
      interruptedSend: false,
      sendUnconfirmed: false,
      restoredSendCheck: false,
      ignoredAnswerTimes: undefined,
      followupStatus: undefined,
      draftUnread: false,
      resumed: false,
    };
  }
  let { choices, multi, customConfirmed, touched, trimmed } = mergeDraftQuestions(session, draft, skipChoices, skipMulti);
  const limitNotices = { ...session.limitNotices };
  for (const index of trimmed) limitNotices[index] = "trimmed";
  const draftNotes = notesFromDraft(session, draft, skipNotes);
  if (draftNotes.touched) touched = true;
  // A sending snapshot froze its notes with its letters and text. Keep those beside the
  // draft's notes, never in place of them: a locked card still shows what left, while an
  // editable one keeps the note its reader saved afterwards.
  const frozenSentNotes = draft.interruptedSend
    ? draft.pendingSendNotes ? normalizedNoteRecord(draft.pendingSendNotes)
      : draft.pendingSendText !== undefined ? notesFromFrozenText(session.set, draft.pendingSendText) : {}
    : undefined;
  const customDrafts = { ...session.customDrafts };
  for (const [index, text] of Object.entries(draft.customDrafts)) {
    const i = Number(index);
    if (customDrafts[i] !== undefined || !session.set.questions[i]) continue;
    customDrafts[i] = text;
    touched = true;
  }
  const customOpen = { ...session.customOpen };
  for (const [index, open] of Object.entries(draft.customOpen)) {
    const i = Number(index);
    if (customOpen[i] !== undefined || !session.set.questions[i]) continue;
    customOpen[i] = open;
    touched = true;
  }
  const active = draft.activeQuestion < session.set.questions.length ? draft.activeQuestion : session.activeQuestion;
  if (active !== session.activeQuestion) touched = true;
  const interruptedSend = draft.interruptedSend === true;
  if (interruptedSend && session.interruptedSend !== true) touched = true;
  if (draft.pendingSendText !== undefined && session.sentText !== draft.pendingSendText) touched = true;
  if (draft.queueRetryMessageId && session.queueRetryMessageId !== draft.queueRetryMessageId) touched = true;
  if (draft.ignoredAnswerTimes?.length) touched = true;
  if (draft.lateSendNotice && session.lateSendNotice !== true) touched = true;
  if (draft.lastConfirmedText !== undefined && session.lastConfirmedText !== draft.lastConfirmedText) touched = true;
  // A phase-`sending` draft always records when the host call was issued; without that
  // time it never left the countdown, so it comes back as a stopped snapshot.
  const restoredPhase = draft.pendingSendQueued && draft.pendingSendMessageId && draft.pendingSendText !== undefined
    ? "queued" : draft.sendUnconfirmed ? "idle"
      : draft.pendingSendPhase === "sending" && draft.pendingSendAt !== undefined ? "sending" : "idle";
  if (!touched) return null;
  // The editable notes always come from the host draft (plus this client's unsaved edits);
  // the frozen notes are a separate record used by the locked and sent views. Neither
  // record ever stands in for the other.
  const restoredNotes = draftNotes.notes;
  const snapshotChoices: Record<number, string> | undefined = draft.pendingSendChoices
    ? Object.fromEntries(Object.entries(draft.pendingSendChoices).flatMap(([index, letter]) => {
        if (typeof letter !== "string") return [];
        const i = Number(index);
        const question = session.set.questions[i];
        if (!question) return [];
        const picked = choiceLetters(letter);
        const draftText = draft.customDrafts[index];
        if (picked.length === 1 && customAnswerLetter(question) === picked[0] && draftText !== undefined) {
          return draftText.trim() ? [[i, picked[0]!]] : [];
        }
        if (!picked.length || picked.some(candidate => !question.options.some(option => option.letter === candidate))) return [];
        const on = draft.multi?.[index];
        const kept = picked.length > 1 && on !== true ? picked[0]! : picked.join(",");
        return [[i, kept]];
      }))
    : restoredPhase === "idle" && !draft.sendUnconfirmed
      ? Object.fromEntries(Object.entries(choices).filter((entry): entry is [string, string] => typeof entry[1] === "string").map(([index, letter]) => [Number(index), letter]))
      : undefined;
  return {
    ...session, choices, multi, notes: restoredNotes, customConfirmed, customDrafts, customOpen, activeQuestion: active,
    ...legacyDraft,
    ...(Object.keys(limitNotices).length ? { limitNotices } : {}),
    ...(draft.lateSendNotice ? {
      lateSendNotice: true as const,
      ...(draft.lastConfirmedText !== undefined ? { lastConfirmedText: draft.lastConfirmedText } : {}),
    } : {}),
    ...(draft.ignoredAnswerTimes?.length ? { ignoredAnswerTimes: draft.ignoredAnswerTimes } : {}),
    ...(draft.queueRetryMessageId ? { queueRetryMessageId: draft.queueRetryMessageId, sendUnconfirmed: draft.sendUnconfirmed === true } : {}),
    ...(interruptedSend ? {
      interruptedSend: true as const,
      sendState: restoredPhase,
      ...(draft.pendingSendText !== undefined ? { sentText: draft.pendingSendText } : {}),
      ...(draft.pendingSendAt !== undefined ? { sentAt: draft.pendingSendAt } : {}),
      ...(draft.pendingSendSeq !== undefined && draft.pendingSendEpoch
        ? { sendBaselineSeq: draft.pendingSendSeq, sendBaselineEpoch: draft.pendingSendEpoch } : {}),
      ...(draft.pendingSendMessageId ? { sentMessageId: draft.pendingSendMessageId } : {}),
      sentReview: restoredPhase === "sending" || restoredPhase === "queued" ? draft.pendingSendReview : undefined,
      ...(draft.sendUnconfirmed ? { sendUnconfirmed: true as const } : {}),
      ...(snapshotChoices ? { sentChoices: snapshotChoices } : {}),
      ...(frozenSentNotes && Object.keys(frozenSentNotes).length ? { sentNotes: frozenSentNotes } : {}),
      ...(restoredPhase === "sending" || restoredPhase === "queued" ? { restoredSendCheck: true } : {}),
      ...(restoredPhase === "queued" ? { hostQueue: "unconfirmed" as const } : {}),
    } : {}),
  };
}

function draftMatchesReply(session: OptionSession, draft: AnswerDraftV1): boolean {
  return draft.replyText === undefined ? !session.queueReply : draft.replyText === session.replyText;
}

/** Restore a draft onto a freshly published card. A read that cannot answer is marked and tried again. */
const pendingDraftReads = new Set<string>();

/** Test-only: how many cards are still waiting on a draft read. */
export function __testPendingDraftReadCount(): number {
  return pendingDraftReads.size;
}

/** Questions the reader has edited, so a late draft must not overwrite that question. */
const clearedDraftChoices = new Map<string, Set<number>>();

/** Questions whose Multiple switch the reader flipped, tracked apart from their answer. */
const editedMultiSwitches = new Map<string, Set<number>>();

/** Questions whose note this client wrote or cleared and has not yet written to the host. */
const editedNotes = new Map<string, Map<number, number>>();
let noteEditStamp = 0;

/** Cards whose draft this client has read or written, so a later failed read is transient. */
const savedDraftCards = new Set<string>();

/** Remember that the reader now owns this question's answer and switch. */
function markQuestionEdited(agentId: string, at: number, questionIndex: number): void {
  if (getOptionSessionAt(agentId, at)?.postSend) return;
  const key = answerDraftKey(agentId, at);
  const edited = clearedDraftChoices.get(key) ?? new Set<number>();
  edited.add(questionIndex);
  clearedDraftChoices.set(key, edited);
}

/**
 * Remember only the switch. A switch edit must keep the question's stored single answer:
 * the reader changed how many answers the question takes, not which one they gave.
 */
function markMultiEdited(agentId: string, at: number, questionIndex: number): void {
  if (getOptionSessionAt(agentId, at)?.postSend) return;
  const key = answerDraftKey(agentId, at);
  const edited = editedMultiSwitches.get(key) ?? new Set<number>();
  edited.add(questionIndex);
  editedMultiSwitches.set(key, edited);
}

/**
 * Remember that this client wrote or cleared one question's note, with a stamp. A note the
 * reader never touched stays with the host draft, and a stamp only counts until the write
 * that carried it lands: another client's later value is never overwritten by this client's
 * older copy.
 */
function markNoteEdited(agentId: string, at: number, questionIndex: number): void {
  if (getOptionSessionAt(agentId, at)?.postSend) return;
  const key = answerDraftKey(agentId, at);
  const edited = editedNotes.get(key) ?? new Map<number, number>();
  noteEditStamp += 1;
  edited.set(questionIndex, noteEditStamp);
  editedNotes.set(key, edited);
}

/** Drop the edits a successful write carried, keeping any stamp made while it was in flight. */
function consumeNoteEdits(key: string, stamps: ReadonlyMap<number, number>): void {
  const edited = editedNotes.get(key);
  if (!edited) return;
  for (const [index, stamp] of stamps) if (edited.get(index) === stamp) edited.delete(index);
  if (!edited.size) editedNotes.delete(key);
}

/** The edited questions as a set, and the stamps that a successful write may consume. */
function noteEdits(key: string): { indexes: ReadonlySet<number>; stamps: ReadonlyMap<number, number> } {
  const stamps = new Map(editedNotes.get(key) ?? []);
  return { indexes: new Set(stamps.keys()), stamps };
}

/**
 * Delete one question's answer and record the edit. Every path that leaves a question
 * empty goes through here, so a draft that arrives late cannot paint the letter back.
 */
function clearQuestion(
  snapshot: OptionSession,
  agentId: string,
  questionIndex: number,
  change: Partial<OptionSession> = {},
): OptionSession {
  const choices = { ...snapshot.choices };
  const customConfirmed = { ...snapshot.customConfirmed };
  const notes = { ...snapshot.notes };
  const limitNotices = { ...snapshot.limitNotices };
  delete choices[questionIndex];
  delete customConfirmed[questionIndex];
  delete notes[questionIndex];
  delete limitNotices[questionIndex];
  markQuestionEdited(agentId, snapshot.at, questionIndex);
  markNoteEdited(agentId, snapshot.at, questionIndex);
  return { ...snapshot, ...change, choices, customConfirmed, notes, ...(snapshot.limitNotices ? { limitNotices } : {}) };
}

/**
 * Drop one question's "kept the first N" note. Every path that changes that question's
 * answer calls this, so the note cannot outlive the cut it describes.
 */
function withoutLimitNotice(snapshot: OptionSession, questionIndex: number): OptionSession["limitNotices"] {
  if (!snapshot.limitNotices?.[questionIndex]) return snapshot.limitNotices;
  const limitNotices = { ...snapshot.limitNotices };
  delete limitNotices[questionIndex];
  return Object.keys(limitNotices).length ? limitNotices : undefined;
}

/** The reader has moved this card since it was published, so a late draft must not take their place. */
function readerHasAnswered(session: OptionSession): boolean {
  if (session.activeQuestion !== 0) return true;
  if (Object.values(session.customOpen).some(Boolean)) return true;
  for (const value of Object.values(session.choices)) if (value !== undefined) return true;
  for (const value of Object.values(session.customConfirmed)) if (value !== undefined) return true;
  for (const value of Object.values(session.customDrafts)) if (value) return true;
  for (const value of Object.values(session.notes)) if (value) return true;
  return false;
}

function restoreDraft(agentId: string, at: number): boolean {
  const key = answerDraftKey(agentId, at);
  const sessions = snapshots.get(agentId);
  const session = sessions?.get(at);
  if (!sessions || !session || session.dismissed) {
    pendingDraftReads.delete(key);
    return false;
  }
  // A read-only card is not restored here. Drop the pending key unless the card
  // is still unread; that recovery reads the draft later. Absence and a rejected
  // shape are final only while the card is still editable.
  if (session.readOnly || session.sendState === "queued") {
    if (session.draftUnread !== true) pendingDraftReads.delete(key);
    return false;
  }
  const inspected = inspectDraft(agentId, at);
  // A failed read is not "no draft". Remember the card and try again when the
  // store can answer. A successful absence or a rejected shape is final.
  if (inspected.kind === "unavailable" || inspected.kind === "stale") {
    pendingDraftReads.add(key);
    return false;
  }
  pendingDraftReads.delete(key);
  if (inspected.kind !== "valid" || !draftMatchesReply(session, inspected.value)) {
    savedDraftCards.delete(key);
    if (inspected.kind === "invalid" && session.invalidDraft === undefined) {
      sessions.set(at, { ...session, invalidDraft: true });
      return true;
    }
    return false;
  }
  savedDraftCards.add(key);
  const merged = mergeDraft(session, inspected.value, clearedDraftChoices.get(key), editedMultiSwitches.get(key), noteEdits(key).indexes);
  const resumed = inspected.value.resumed === true;
  if (!merged && !resumed) return false;
  const next = readerHasAnswered(session) && merged ? { ...merged, activeQuestion: session.activeQuestion } : (merged ?? session);
  const applied = next.sendState === "sent"
    ? next
    : resumed ? { ...next, readOnly: false, resumed: true, followupStatus: undefined, draftUnread: false,
      ...(inspected.value.replyText === undefined ? { restoredUnboundDraft: true as const } : {}) } : next;
  sessions.set(at, attachSavedAnswerOutcome(agentId, applied));
  if (applied.sendState === "sending" && applied.restoredSendCheck) scheduleRestoredSendCheck(agentId, at);
  if (applied.sendState === "queued") resumeQueuedAnswer(agentId, at, composerQueueAgent(agentId));
  return true;
}

/** Re-read cards whose first draft read failed. Skips a card this turn already read. */
function retryPendingDraftReads(skipAgentId?: string, skipAt?: number): boolean {
  let changed = false;
  for (const key of [...pendingDraftReads]) {
    const splitAt = key.lastIndexOf("\u0000");
    const agentId = splitAt > 0 ? key.slice(0, splitAt) : "";
    const at = Number(key.slice(splitAt + 1));
    if (!agentId || !Number.isFinite(at)) {
      pendingDraftReads.delete(key);
      continue;
    }
    if (agentId === skipAgentId && at === skipAt) continue;
    if (restoreDraft(agentId, at)) changed = true;
  }
  return changed;
}

/** Sidebar hint: how many questions of this card are still open. Carries no draft text. */
export interface AnswerStatePublisher {
  publish(agentId: string, pending: number, total: number): void;
  initialize?(agentId: string, pending: number, total: number): void;
}

let answerStatePublisher: AnswerStatePublisher | null = null;

/** Wire once at startup; without one the sidebar simply learns nothing. */
export function setAnswerStatePublisher(publisher: AnswerStatePublisher | null): void {
  answerStatePublisher = publisher;
}

function publishAnswerState(agentId: string, session: OptionSession): void {
  if (!answerStatePublisher || session.postSend) return;
  const total = session.set.questions.length;
  const answered = Object.keys(partialAnswers(session)).length;
  try { answerStatePublisher.publish(agentId, Math.max(0, total - answered), total); } catch { /* A hint must never break the card. */ }
}

/** Initialise an unanswered card once it mounts; the publisher checks existing metadata. */
export function initializeAnswerState(agentId: string, at: number): void {
  const session = getOptionSessionAt(agentId, at);
  if (!session || session.postSend || session.readOnly || session.dismissed || !answerStatePublisher?.initialize) return;
  const total = session.set.questions.length;
  const answered = Object.keys(partialAnswers(session)).length;
  try { answerStatePublisher.initialize(agentId, Math.max(0, total - answered), total); } catch { /* A hint must not break rendering. */ }
}

type DraftWrite = { value: AnswerDraftV1; previous: AnswerDraftV1 | null };
type DraftPending = { timer: ReturnType<typeof setTimeout>; completion: Promise<DraftWrite | null>; cancel(): void; deferring: boolean };
const draftTimers = new Map<string, DraftPending>();
/** Writes that have not landed, including edits whose bounded retry window expired. */
const unsavedDrafts = new Set<string>();

/** A queued write that cannot read the stored draft waits this long before trying again. */
const DRAFT_WRITE_READ_RETRY_MS = 200;
/** Attempts (the first one included) to read before a write is dropped rather than blind. */
const DRAFT_WRITE_READ_ATTEMPTS = 10;

/** Normalized notes for a draft record; string keys, no empty value. */
function frozenNoteRecord(notes: Record<number, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(notes).flatMap(([index, text]) => {
    const value = typeof text === "string" ? normalizeNote(text) : "";
    return value ? [[index, value] as [string, string]] : [];
  }));
}

/** A stored note record with numeric keys and normalized values. */
function normalizedNoteRecord(raw: Record<string, string>): Record<number, string> {
  const notes: Record<number, string> = {};
  for (const [index, text] of Object.entries(raw)) {
    const value = normalizeNote(text);
    if (value) notes[Number(index)] = value;
  }
  return notes;
}

/**
 * The notes a send freezes beside its letters and text: only the questions whose answers
 * this message actually carries. A note typed on an unanswered question stays in the
 * editable draft instead of joining a snapshot that never mentions it.
 */
function frozenNotes(snapshot: OptionSession): Record<number, string> | undefined {
  const notes = Object.fromEntries(Object.entries(partialAnswers(snapshot)).flatMap(([index, answer]) =>
    answer.note ? [[Number(index), answer.note] as [number, string]] : []));
  return Object.keys(notes).length ? notes : undefined;
}

/** The notes an old snapshot did not store: read them back from the message it froze. */
function notesFromFrozenText(set: OptionQuestionSet, text: string): Record<number, string> {
  const notes: Record<number, string> = {};
  const parsed = parseCustomAnswerHistory(set, text);
  if (parsed) {
    for (const [index, answer] of Object.entries(parsed)) {
      if (answer.kind === "option" && answer.note) notes[Number(index)] = answer.note;
    }
    return notes;
  }
  for (const [index, note] of Object.entries(typedChoiceRestore(set, text).notes)) notes[Number(index)] = note;
  return notes;
}

/** The draft a session snapshot would write on its own. */
function buildDraft(session: OptionSession): AnswerDraftV1 {
  const writtenChoices = Object.fromEntries(Object.entries(session.choices).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  const frozenChoices = session.sentChoices
    ? Object.fromEntries(Object.entries(session.sentChoices).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    : writtenChoices;
  const sentAnswer: SentAnswerRecord | undefined = session.sendState === "sent" && session.answeredText !== null
    ? {
      text: session.answeredText,
      sentAt: session.sentAt ?? Date.now(),
      choices: frozenChoices,
      ...(session.sentNotes ? { notes: frozenNoteRecord(session.sentNotes) } : {}),
      ...(session.answerAt !== null ? { answerAt: session.answerAt } : {}),
      ...(session.sentMessageId ? { messageId: session.sentMessageId } : {}),
      ...(session.sentOutcome ? { outcome: session.sentOutcome } : {}),
    }
    : undefined;
  const multi = multiRecord(session);
  const notes = Object.fromEntries(Object.entries(session.notes)
    .map(([index, text]) => [index, typeof text === "string" ? normalizeNote(text) : ""] as const)
    .filter(([, text]) => text !== ""));
  return {
    schema: 1,
    ...draftReplyIdentity(session),
    choices: writtenChoices,
    customDrafts: { ...session.customDrafts }, customOpen: { ...session.customOpen }, activeQuestion: session.activeQuestion,
    ...(Object.keys(notes).length ? { notes } : {}),
    ...(multi ? { multi } : {}),
    ...(session.resumed ? { resumed: true as const } : {}),
    ...(session.interruptedSend ? { interruptedSend: true as const } : {}),
    ...(session.interruptedSend && session.sentText !== undefined ? { pendingSendText: session.sentText } : {}),
    ...(session.interruptedSend && session.sendState === "holding" ? { pendingSendPhase: "holding" as const } : {}),
    ...(session.interruptedSend && (session.sendState === "sending" || session.sendState === "queued") ? { pendingSendPhase: "sending" as const } : {}),
    ...(session.sendState === "queued" || (session.sendState === "sending" && session.queueRetryMessageId)
      ? { pendingSendQueued: true as const } : {}),
    ...(session.interruptedSend && session.sentAt !== undefined ? { pendingSendAt: session.sentAt } : {}),
    ...(session.interruptedSend && session.sendBaselineSeq !== undefined && session.sendBaselineEpoch
      ? { pendingSendSeq: session.sendBaselineSeq, pendingSendEpoch: session.sendBaselineEpoch } : {}),
    ...(session.interruptedSend && session.sentMessageId ? { pendingSendMessageId: session.sentMessageId } : {}),
    ...(session.interruptedSend && session.sentChoices
      ? { pendingSendChoices: Object.fromEntries(Object.entries(session.sentChoices).filter((entry): entry is [string, string] => typeof entry[1] === "string")) }
      : {}),
    ...(session.interruptedSend && session.sentNotes
      ? { pendingSendNotes: frozenNoteRecord(session.sentNotes) }
      : {}),
    ...(session.interruptedSend && session.sentReview ? { pendingSendReview: session.sentReview } : {}),
    ...(session.queueRetryMessageId ? { queueRetryMessageId: session.queueRetryMessageId } : {}),
    ...(session.ignoredAnswerTimes?.length ? { ignoredAnswerTimes: session.ignoredAnswerTimes } : {}),
    ...(sentAnswer ? { sentAnswer } : {}),
    ...(sentAnswer && session.confirmedChange ? { confirmedChange: session.confirmedChange } : {}),
    ...(sentAnswer && session.pendingChange && session.pendingChange.messageId !== session.confirmedChange?.messageId
      ? { pendingChange: session.pendingChange } : {}),
    ...(session.dropPendingMessageId ? { dropPendingMessageId: session.dropPendingMessageId } : {}),
    ...(session.sendUnconfirmed ? { sendUnconfirmed: true as const } : {}),
    ...(session.lateSendNotice ? { lateSendNotice: true as const } : {}),
    ...(session.lateSendNotice && session.lastConfirmedText !== undefined ? { lastConfirmedText: session.lastConfirmedText } : {}),
  };
}

/** Question fields this client has edited; used to tell an untouched answer from a cleared one. */
function draftEdits(key: string): { choices: ReadonlySet<number>; multi: ReadonlySet<number>; notes: ReadonlySet<number>; noteStamps: ReadonlyMap<number, number> } {
  const notes = noteEdits(key);
  return {
    choices: new Set(clearedDraftChoices.get(key)),
    multi: new Set(editedMultiSwitches.get(key)),
    notes: notes.indexes,
    noteStamps: notes.stamps,
  };
}

/**
 * Ordinary notes for a stored draft: the host's current copy per question, plus only the
 * questions this client edited or cleared and has not written yet. This is the one merge
 * every draft write uses, including the sent-record write.
 */
function mergedOrdinaryNotes(snapshot: AnswerDraftV1, base: AnswerDraftV1 | null, edits: ReturnType<typeof draftEdits>): Record<string, string> | undefined {
  // A note belongs to the question this client wrote it on; another client's untouched
  // questions keep the host's copy. Only an explicit edit or clear here may change one,
  // which is also what makes a cleared note stay cleared instead of returning from the
  // stored draft. The frozen snapshot's notes live in `pendingSendNotes` and never stand
  // in for the editable draft.
  const notes: Record<string, string> = { ...(base?.notes ?? {}) };
  const writtenNotes = snapshot.notes ?? {};
  if (!base) for (const [index, text] of Object.entries(writtenNotes)) {
    const value = normalizeNote(text);
    if (value) notes[index] = value;
  }
  for (const index of edits.notes) {
    const text = typeof writtenNotes[index] === "string" ? normalizeNote(writtenNotes[index]) : "";
    if (text) notes[index] = text;
    else delete notes[index];
  }
  return Object.keys(notes).length ? notes : undefined;
}

/** A sent record keeps its own `notes`; only the draft's ordinary notes need the merge. */
function withMergedOrdinaryNotes(session: OptionSession, snapshot: AnswerDraftV1, stored: AnswerDraftV1 | null, edits: ReturnType<typeof draftEdits>): AnswerDraftV1 {
  const base = stored && draftMatchesReply(session, stored) ? stored : null;
  const next = { ...snapshot };
  const notes = mergedOrdinaryNotes(snapshot, base, edits);
  if (notes) next.notes = notes; else delete next.notes;
  return next;
}

function mergeWrittenDraft(session: OptionSession, snapshot: AnswerDraftV1, stored: AnswerDraftV1 | null, edits: ReturnType<typeof draftEdits>): AnswerDraftV1 {
  const base = stored && draftMatchesReply(session, stored) ? stored : null;
  const { choices, multi } = mergeDraftQuestions(session, base, edits.choices, edits.multi);
  const next: AnswerDraftV1 = {
    ...snapshot,
    choices: Object.fromEntries(Object.entries(choices).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    customDrafts: { ...base?.customDrafts, ...snapshot.customDrafts },
    customOpen: { ...base?.customOpen, ...snapshot.customOpen },
  };
  const notes = mergedOrdinaryNotes(snapshot, base, edits);
  if (notes) next.notes = notes; else delete next.notes;
  // Merging a legacy draft does not establish its identity. An explicit queue send
  // does bind the captured answer and message ID to the reply the reader just saw.
  if (base && base.replyText === undefined && !snapshot.pendingSendQueued) delete next.replyText;
  if (Object.keys(multi).length) next.multi = multi; else delete next.multi;
  return next;
}

function nextChangeOrder(previous: ConfirmedAnswerChange | undefined): number {
  return (typeof previous?.changeOrder === "number" ? previous.changeOrder : 0) + 1;
}

function withChangeOrder(change: ConfirmedAnswerChange, previous: ConfirmedAnswerChange | undefined): ConfirmedAnswerChange {
  return typeof change.changeOrder === "number" ? change : { ...change, changeOrder: nextChangeOrder(previous) };
}

/** A queued change on a merging store keeps a pending claim. A note, a direct send, and a plain map do not. */
function followupPending(session: OptionSession): ConfirmedAnswerChange | undefined {
  const followup = session.postSend;
  const change = followup?.change;
  if (!followup || followup.kind !== "change" || !change || !draftStore?.mergeOnWrite) return undefined;
  if (session.sendState !== "queued") return undefined;
  const seq = change.claimSeq ?? session.sendBaselineSeq;
  const epoch = change.claimEpoch ?? session.sendBaselineEpoch;
  return withChangeOrder({
    ...change,
    ...(seq !== undefined && epoch ? { claimSeq: seq, claimEpoch: epoch } : {}),
  }, followup.original.confirmedChange);
}

/** Withdraw and send failure drop the pending claim. Back to editing keeps it. */
function shouldClearFollowupPending(session: OptionSession): string | undefined {
  const followup = session.postSend;
  const messageId = followup?.change?.messageId;
  if (!followup || followup.kind !== "change" || !messageId) return undefined;
  if (session.sendUnconfirmed) return undefined;
  if (session.sendState === "holding" || session.sendState === "sending" || session.sendState === "queued") return undefined;
  return session.sendState === "idle" || session.sendState === "undone" ? messageId : undefined;
}

function persistDraft(agentId: string, session: OptionSession, immediate = false, retryFollowup = false): void {
  if (session.postSend) {
    const pending = followupPending(session);
    if (pending) {
      persistDraft(agentId, { ...session.postSend.original, pendingChange: pending }, immediate);
      const live = getOptionSessionAt(agentId, session.at);
      const change = live?.postSend?.change;
      if (live?.postSend && change && change.messageId === pending.messageId
        && (change.changeOrder !== pending.changeOrder || change.claimSeq !== pending.claimSeq)) {
        replaceSession(agentId, session.at, current => current.postSend?.change ? {
          ...current,
          postSend: {
            ...current.postSend,
            change: { ...current.postSend.change, changeOrder: pending.changeOrder, claimSeq: pending.claimSeq, claimEpoch: pending.claimEpoch },
          },
        } : current);
      }
      return;
    }
    const dropId = shouldClearFollowupPending(session);
    if (dropId) persistDraft(agentId, { ...session.postSend.original, pendingChange: undefined, dropPendingMessageId: dropId }, immediate);
    return;
  }
  const store = draftStore;
  if (!store || typeof store.write !== "function") return;
  const key = answerDraftKey(agentId, session.at);
  draftTimers.get(key)?.cancel();
  let settle!: (written: DraftWrite | null) => void;
  const completion = new Promise<DraftWrite | null>(resolve => { settle = resolve; });
  const draft = buildDraft(session);
  const sentAnswer = draft.sentAnswer;
  const clear = session.readOnly && !sentAnswer && !retryFollowup;
  if (!clear && !sentAnswer) unsavedDrafts.add(key);
  const edits = draftEdits(key);
  const entry: DraftPending = {
    completion,
    timer: undefined as unknown as ReturnType<typeof setTimeout>,
    deferring: false,
    cancel: () => { clearTimeout(entry.timer); settle(null); },
  };
  const finish = (written: DraftWrite | null, saved: boolean) => {
    settle(written);
    if (draftTimers.get(key) !== entry) return;
    draftTimers.delete(key);
    if (!saved || draftStore !== store) return;
    unsavedDrafts.delete(key);
    if (written) consumeNoteEdits(key, edits.noteStamps);
    if (written) savedDraftCards.add(key); else savedDraftCards.delete(key);
    const current = getOptionSessionAt(agentId, session.at);
    const repaired = !!written && current?.invalidDraft === true;
    if (repaired) snapshots.get(agentId)?.set(session.at, { ...current, invalidDraft: false });
    const reconciled = !resumeInFlight.has(key) && (current?.followupStatus === "waiting" || current?.draftUnread) && reconcileAnswers(agentId);
    if (repaired || reconciled) notify();
  };
  const arm = (attempt: number) => {
    entry.deferring = attempt > 0;
    entry.timer = setTimeout(() => { void run(attempt); }, attempt === 0 ? (session.readOnly || immediate ? 0 : 400) : DRAFT_WRITE_READ_RETRY_MS);
  };
  const run = async (attempt: number) => {
    try {
      if (draftStore !== store) { finish(null, false); return; }
      if (clear) {
        await store.clear?.(key);
        finish(null, true);
        return;
      }
      const stored: DraftRead = inspectDraft(agentId, session.at);
      // A queued write must not replace a draft it cannot read: that is how a question
      // saved before the read failed used to lose its answer. Wait for the store, then
      // merge; if it never answers, keep the stored draft instead of guessing.
      if (stored.kind === "unavailable" && attempt + 1 < DRAFT_WRITE_READ_ATTEMPTS) { arm(attempt + 1); return; }
      if (stored.kind === "unavailable") { finish(null, false); return; }
      let written: DraftWrite | null = null;
      const merge = (previous: AnswerDraftV1 | null) => {
        // A sent record writes its own `sentAnswer.notes`; the draft's ordinary notes still
        // merge per question against the host copy, like every other draft write.
        if (draft.confirmedChange && previous && (previous.replyText !== draft.replyText
          || !sameOriginalAnswer(previous.sentAnswer, sentAnswer))) return undefined;
        const incoming = draft.confirmedChange;
        const savedChange = previous?.confirmedChange;
        const confirmedChange = latestConfirmedAnswerChange(savedChange, incoming);
        let value = incoming && previous
          ? { ...previous, confirmedChange }
          : sentAnswer ? withMergedOrdinaryNotes(session, draft, previous, edits)
            : mergeWrittenDraft(session, draft, previous, edits);
        if (draft.pendingChange) value = { ...value, pendingChange: draft.pendingChange };
        // A follow-up must not rewrite the stored sent answer. answerAt learned later
        // stays off that record; order and the pending claim carry the new attempt.
        if (previous?.sentAnswer && (draft.confirmedChange || draft.pendingChange || draft.dropPendingMessageId)) {
          value = { ...value, sentAnswer: previous.sentAnswer };
        }
        if (value.pendingChange && value.confirmedChange && (value.pendingChange.messageId === value.confirmedChange.messageId
          || (typeof value.confirmedChange.changeOrder === "number" && typeof value.pendingChange.changeOrder === "number"
            && value.confirmedChange.changeOrder >= value.pendingChange.changeOrder))) {
          const { pendingChange: _covered, ...rest } = value;
          value = rest;
        }
        if (draft.dropPendingMessageId) {
          if (value.pendingChange?.messageId === draft.dropPendingMessageId) {
            const { pendingChange: _dropped, ...rest } = value;
            value = rest;
          }
          value = { ...value, dropPendingMessageId: draft.dropPendingMessageId };
        }
        written = { value, previous };
        return value;
      };
      if (stored.kind === "stale" || store.mergeOnWrite) {
        // Merge again if the host rejects a revision, not just when the local cache is stale.
        await store.write(key, previous => merge(decodeDraft(previous)));
      } else {
        const value = merge(stored.kind === "valid" ? stored.value : null);
        if (value) {
          const { dropPendingMessageId: dropId, ...storedDraft } = value;
          const withoutSignal = dropId && storedDraft.pendingChange?.messageId === dropId
            ? (({ pendingChange: _pending, ...rest }) => rest)(storedDraft)
            : storedDraft;
          await store.write(key, withoutSignal);
        }
      }
      finish(written, written !== null);
    } catch { finish(null, false); }
  };
  draftTimers.set(key, entry);
  arm(0);
}

function draftReplyIdentity(session: OptionSession): { replyText?: string } {
  // Do not certify answers that an ordinary card restored from an unidentified reply.
  return session.restoredUnboundDraft ? {} : { replyText: session.replyText };
}

function canonicalDraft(draft: AnswerDraftV1): string {
  function sort<T>(obj: Record<string, T>) { return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b))); }
  const change = draft.confirmedChange;
  const confirmedChange = change ? { ...change, choices: sort(change.choices), multi: sort(change.multi),
    customConfirmed: sort(change.customConfirmed), notes: sort(change.notes) } : null;
  const pending = draft.pendingChange;
  const pendingChange = pending ? { ...pending, choices: sort(pending.choices), multi: sort(pending.multi),
    customConfirmed: sort(pending.customConfirmed), notes: sort(pending.notes) } : null;
  return JSON.stringify({ schema: draft.schema, confirmedChange, pendingChange, replyText: draft.replyText, choices: sort(draft.choices), customDrafts: sort(draft.customDrafts), customOpen: sort(draft.customOpen), notes: sort(draft.notes ?? {}), activeQuestion: draft.activeQuestion, multi: sort(draft.multi ?? {}), interruptedSend: draft.interruptedSend === true, pendingSendText: draft.pendingSendText, pendingSendPhase: draft.pendingSendPhase, pendingSendQueued: draft.pendingSendQueued, queueRetryMessageId: draft.queueRetryMessageId, pendingSendAt: draft.pendingSendAt, pendingSendSeq: draft.pendingSendSeq, pendingSendEpoch: draft.pendingSendEpoch, pendingSendMessageId: draft.pendingSendMessageId, pendingSendChoices: draft.pendingSendChoices ? sort(draft.pendingSendChoices) : null, pendingSendNotes: draft.pendingSendNotes ? sort(draft.pendingSendNotes) : null, pendingSendReview: draft.pendingSendReview ? { kind: draft.pendingSendReview.kind, segments: draft.pendingSendReview.segments } : null, ignoredAnswerTimes: draft.ignoredAnswerTimes ?? [], sentAnswer: draft.sentAnswer ? { text: draft.sentAnswer.text, sentAt: draft.sentAnswer.sentAt, answerAt: draft.sentAnswer.answerAt, messageId: draft.sentAnswer.messageId, outcome: draft.sentAnswer.outcome, choices: sort(draft.sentAnswer.choices), notes: draft.sentAnswer.notes ? sort(draft.sentAnswer.notes) : null } : null, sendUnconfirmed: draft.sendUnconfirmed === true, lateSendNotice: draft.lateSendNotice === true, lastConfirmedText: draft.lastConfirmedText });
}

function sameWrittenDraft(stored: AnswerDraftV1, written: AnswerDraftV1): boolean {
  return canonicalDraft(stored) === canonicalDraft(written) && stored.resumed === written.resumed;
}

function mergeFollowupDraft(session: OptionSession, draft: AnswerDraftV1, key: string): OptionSession {
  return mergeDraft(session, draft, clearedDraftChoices.get(key), editedMultiSwitches.get(key), noteEdits(key).indexes) ?? session;
}

/** One resume per card. An overlapping press shares that call and must not write again. */
const resumeInFlight = new Map<string, Promise<boolean>>();

/** Resume exactly this card only if its draft and identity remain stable. */
export function resumeAnswerDraft(agentId: string, at: number): Promise<boolean> {
  const key = answerDraftKey(agentId, at);
  const existing = resumeInFlight.get(key);
  if (existing) return existing;
  const run = runResumeAnswerDraft(agentId, at);
  resumeInFlight.set(key, run);
  void run.finally(() => {
    if (resumeInFlight.get(key) === run) resumeInFlight.delete(key);
  });
  return run;
}

async function runResumeAnswerDraft(agentId: string, at: number): Promise<boolean> {
  const original = getOptionSessionAt(agentId, at);
  const store = draftStore;
  const latest = replies.get(agentId);
  if (!original || original.followupStatus !== "waiting" || !store || hasNewerAnswerCard(agentId, at)) return false;
  const key = answerDraftKey(agentId, at);
  const before = inspectDraft(agentId, at);
  const pending = draftTimers.get(key);
  if (before.kind !== "valid" && !pending) return false;
  // Also yields once when there is no pending write so click-time mutations are visible.
  const settled = await (pending?.completion ?? Promise.resolve(null));
  if ((pending && !settled) || draftStore !== store || replies.get(agentId) !== latest || getOptionSessionAt(agentId, at) !== original || hasNewerAnswerCard(agentId, at) || draftTimers.has(key) || unsavedDrafts.has(key)) return false;
  const after = inspectDraft(agentId, at);
  if (after.kind !== "valid" || after.value.sentAnswer) return false;
  // The queue refuses to continue a draft that belongs to a replaced reply.
  if (!draftMatchesReply(original, after.value)) return false;
  if (settled) {
    // Verify the actual queued merge, including any stored answers uncovered by a retry.
    if (!sameWrittenDraft(settled.value, after.value)) return false;
    if (before.kind === "valid" && !sameWrittenDraft(before.value, after.value)
      && (!settled.previous || !sameWrittenDraft(before.value, settled.previous))) return false;
    if (before.kind === "absent" && settled.previous) return false;
  } else if (before.kind !== "valid" || !sameWrittenDraft(before.value, after.value)) {
    return false;
  }
  const sessions = snapshots.get(agentId);
  if (!sessions || sessions.get(at) !== original) return false;
  const preImage = after.value;
  const edits = draftEdits(key);
  const initial = mergeWrittenDraft(original, { ...preImage, resumed: true }, preImage, edits);
  // Continue writes only its own fields on top of the host's current revision: the
  // ordinary notes merge per question, so another client's note on a question this device
  // never edited survives. The live stores merge inside their revision callback; a simple
  // store falls back to the value just read.
  let written: AnswerDraftV1 | null = null;
  const merge = (previous: AnswerDraftV1 | null) => {
    written = withMergedOrdinaryNotes(original, initial, previous, edits);
    return written;
  };
  try {
    if (store.mergeOnWrite) {
      await store.write(key, previous => {
        const base = decodeDraft(previous);
        if (previous !== undefined && previous !== null && (!base || !draftMatchesReply(original, base))) return undefined;
        return merge(base);
      });
    } else {
      await store.write(key, merge(preImage));
    }
  } catch { return false; }
  if (!written) return false;
  const postCheckFailed = draftStore !== store || replies.get(agentId) !== latest || sessions.get(at) !== original || hasNewerAnswerCard(agentId, at);
  if (postCheckFailed) {
    const current = sessions.get(at);
    const unlocked = !current || current.readOnly === false;
    if (!unlocked && draftStore === store) {
      try {
        const now = inspectDraft(agentId, at);
        // Only the value this call just wrote may be replaced, and only while the card is still locked.
        if (now.kind === "valid" && written && sameWrittenDraft(now.value, written)) {
          if (store.mergeOnWrite) {
            await store.write(key, previous => {
              const stored = decodeDraft(previous);
              if (!stored || !written || !sameWrittenDraft(stored, written)) return undefined;
              if (preImage.resumed === true) return stored;
              const { resumed, ...rest } = stored;
              return rest;
            });
          } else if (preImage.resumed === true) {
            await store.write(key, now.value);
          } else {
            const { resumed, ...rest } = now.value;
            await store.write(key, rest);
          }
        }
      } catch { /* A failed rollback must not surface. */ }
    }
    return false;
  }
  pendingDraftReads.delete(key);
  sessions.set(at, { ...mergeFollowupDraft(original, preImage, key), readOnly: false, followupStatus: undefined, draftUnread: false, resumed: true });
  notify();
  return true;
}

/**
 * The card's own send lifecycle:
 *
 *   idle --Send (hold on)--> holding --deadline / Send now--> sending --ok--> sent
 *   holding --Undo--> undone --Send--> holding
 *   sending --host error--> idle (choices kept, error shown)
 *   sending --15 s live window--> sending + Check now / Open conversation
 *                                   --Check now, tail page has it--> sent
 *                                   --complete page, no match--> still locked: Back to editing / Send again
 *                                   --read failed--> still locked: Check again
 *   sending --reload--> sending (checking, Send disabled) --answer found--> sent
 *                                                          --15 s--> idle + "may not have sent"
 *   holding --reload--> idle + interruption notice; a different typed answer in the chat wins
 *
 * `sent` is terminal: `answeredText` and the choices are the frozen snapshot, and no
 * later user message may replace them. The sent record is persisted in the answer draft,
 * so a reload restores it directly instead of guessing from the timeline. `undone`
 * ignores the messages that were already present during the countdown.
 */
export type CardSendState = "idle" | "holding" | "sending" | "queued" | "sent" | "undone";

export interface OptionSession {
  at: number;
  /** The exact reply rendered by this session, used by the queue's send check. */
  replyText: string;
  /** A queue-verified card must not subsequently restore an unidentified draft. */
  queueReply?: true;
  /** Some of this card's state came from a legacy draft with no reply identity. */
  restoredUnboundDraft?: true;
  set: OptionQuestionSet;
  /** One letter, or a comma run (`A,C`) when the question is Multiple. */
  choices: Record<number, string | undefined>;
  /** Questions the reader switched to multiple answers; absent means single. */
  multi: Record<number, boolean>;
  /** A restored answer was longer than the question's own cap and was cut to it. */
  limitNotices?: Record<number, "trimmed">;
  notes: Record<number, string | undefined>;
  customDrafts: Record<number, string>;
  customConfirmed: Record<number, string>;
  customOpen: Record<number, boolean>;
  activeQuestion: number;
  cursor: number[];
  dismissed: boolean;
  readOnly: boolean;
  /** The card's own send lifecycle. A card answered outside the card stays idle. */
  sendState: CardSendState;
  /** Queue acknowledgement is separate from delivery to the conversation. */
  hostQueue?: "checking" | "confirmed" | "unconfirmed";
  withdrawing?: boolean;
  withdrawFailed?: boolean;
  /** The snapshot captured at Send; frozen as the card's recorded answer once sent. */
  sentText?: string;
  /** The choices captured at Send; frozen with the snapshot once sent. */
  sentChoices?: Record<number, string>;
  /** The notes captured at Send, normalized; frozen with the snapshot once sent. */
  sentNotes?: Record<number, string>;
  /**
   * The review segments frozen with the message at Send. The countdown and the sending
   * state render these instead of reading the live card (a still-open draft is not in it).
   */
  sentReview?: { kind: "send" | "partial"; segments: string[] };
  /** Local time the card's countdown or send started. */
  sentAt?: number;
  /**
   * The host's newest timeline number when this send's host call was issued. Only rows
   * after it (`seqStart > sendBaselineSeq`, same epoch) can be this send's echo.
   */
  sendBaselineSeq?: number;
  sendBaselineEpoch?: string;
  /** Host echo identity and the terminal outcome of the matching turn. */
  sentMessageId?: string;
  /** The ID of an unconfirmed queue send, retained across retry, Undo, and reload. */
  queueRetryMessageId?: string;
  sentOutcome?: AnswerTurnOutcome;
  /** Queue delivery already has the timestamp of the exact host message. */
  sentFromQueue?: true;
  /** A reload restored an in-flight send; the timeline decides whether it already landed. */
  restoredSendCheck?: boolean;
  /** A queue send is confirmed by its guarded dispatch, not by a matching remote echo. */
  guardedSend?: boolean;
  /** Messages already present when a hold was undone; they are not this card's answer. */
  ignoredAnswerTimes?: number[];
  /** A send waiting out its undo window; the card is locked until it fires or is cancelled. */
  holdUntil: number | null;
  /** A reload stopped a countdown before its answer left; the card says so once. */
  interruptedSend: boolean;
  /** A restored send timed out without finding its snapshot; the card may not have left. */
  sendUnconfirmed?: boolean;
  /**
   * A live send check: the 15 s window elapsed (`timedOut`), a manual check is running
   * (`checking`), it could not read the timeline (`failed`), or a complete page had no
   * match (`missed`). Only the live path sets this; the restored path keeps its own flag.
   */
  liveSendCheck?: "timedOut" | "checking" | "failed" | "missed";
  /** The reader chose Back to editing after a missed live check. */
  releasedSendToken?: number;
  /** A late host result proved an earlier (possibly abandoned) send was delivered. */
  lateSendNotice?: true;
  /** The exact answer text of that late-confirmed send, for the repeat warning. */
  lastConfirmedText?: string;
  /** The text for which one more Send press is armed against a confirmed duplicate. */
  duplicateSendWarningFor?: string;
  /** Monotonic identity of the send attempt that owns this card; a later attempt wins. */
  sendToken?: number;
  followupStatus?: "waiting" | "ended" | "unsafe";
  /** The `unsafe` state came from an unreadable draft store, not from a parsing failure. */
  draftUnread?: boolean;
  /** True for a rejected saved draft. False after a new answer or a successful rewrite. */
  invalidDraft?: boolean;
  resumed?: boolean;
  superseded?: boolean;
  /** The reader sent a restatement request from this card; the local instant the host accepted it. */
  rephrasePendingAt?: number;
  /** This card answers a restatement request: the old wording and what moved over. */
  rephrase?: RephraseCardTrace;
  sending: boolean;
  error: string | null;
  /** A new failure gets a new disclosure, even if the transport repeats the same error. */
  sendError?: Omit<ReturnType<typeof describeSendError>, "reason">;
  answeredText: string | null;
  answerAt: number | null;
  confirmedChange?: ConfirmedAnswerChange;
  /** Restored with the sent draft until its host row is claimed. */
  pendingChange?: ConfirmedAnswerChange;
  /** Present only on the object passed to a draft write that clears one pending claim. */
  dropPendingMessageId?: string;
  postSend?: {
    original: OptionSession;
    kind: AnswerFollowupKind;
    note: string;
    attempt?: { text: string; messageId: string };
    change?: Omit<ConfirmedAnswerChange, "confirmedAt" | "deliverySeq" | "deliveryEpoch">;
  };
}

type Sender = (agentId: string, text: string, messageId?: string) => Promise<unknown>;
type OutcomeRegistration = boolean | {
  ready(): boolean;
  register(agentId: string, messageId: string): Promise<boolean>;
};
const replies = new Map<string, number>();
const messages = new Map<string, Map<number, string>>();
/** The host row number each published user message carried, when the page supplied one. */
const messageMeta = new Map<string, Map<number, { seq: number; epoch: string; messageId?: string }>>();
/** The card named by each credentialed timeline message, by message time. */
const cardSendOwners = new Map<string, Map<number, number>>();
/** Cards whose answer was handed to the host sender or queue in this client. */
const dispatchedCardSends = new Set<string>();
/** The newest timeline window the feed has read for an agent, captured at send start. */
const timelineWindows = new Map<string, { epoch: string; seq: number }>();
const replyTimes = new Map<string, Set<number>>();
const answerCardTimes = new Map<string, Set<number>>();
const snapshots = new Map<string, Map<number, OptionSession>>();
const listeners = new Set<() => void>();
const answerConfirmedListeners = new Set<(agentId: string, at: number) => void>();
let sender: { send: Sender; registerOutcome: OutcomeRegistration; agent?: (id: string) => PaseoAgentHandle } | null = null;
const composerAgents = new Map<string, PaseoAgentHandle>();
const composerStatuses = new Map<string, string>();
const archivedConversations = new Set<string>();

interface PendingRephrase {
  /** The card the request was made from. */
  cardAt: number;
  /** Local instant the host accepted the request; the 10-minute window starts here. */
  requestedAt: number;
  questions: RephraseQuestionSnapshot[];
  draft: RephraseDraftSnapshot;
}
const pendingRephrases = new Map<string, PendingRephrase>();
/** One request per conversation may be in flight; a later card may still replace the pending one. */
const rephraseInFlight = new Set<string>();
let rephraseClock = () => Date.now();

/** Test-only: a fixed clock for the request window and the one-shot carry. */
export function __setRephraseClockForTests(clock: (() => number) | null): void {
  rephraseClock = clock ?? (() => Date.now());
}

export function composerQueueAgent(agentId: string): PaseoAgentHandle | null {
  if (!sender?.agent) return null;
  try {
    const agent = composerAgents.get(agentId) ?? sender.agent(agentId);
    if (agent.id === agentId && answerQueueHandle(agent)) {
      composerAgents.set(agentId, agent);
      return agent;
    }
  } catch { /* An unavailable handle cannot queue an answer. */ }
  return null;
}

export function noteComposerAnswerStatus(agentId: string, status: string | null, archived?: boolean): void {
  const wasArchived = archivedConversations.has(agentId);
  if (archived === true) archivedConversations.add(agentId);
  else if (archived === false) archivedConversations.delete(agentId);
  const previous = composerStatuses.get(agentId);
  if (status !== null) composerStatuses.set(agentId, status);
  if (previous === "running" && status !== null && status !== "running") {
    for (const [at, card] of snapshots.get(agentId) ?? []) {
      if (card.sendState === "queued") recheckUnconfirmedQueuedAnswer(agentId, at);
    }
  }
  if (wasArchived !== archivedConversations.has(agentId)
    || (status !== null && (status === "closed") !== (previous === "closed"))) notify();
}
let sessionVersion = 0;

// The hook can finish before send() resolves or before a replayed draft is read.
const receivedOutcomes = new Map<string, AnswerTurnOutcome>();
const outcomeKey = (agentId: string, messageId: string) => `${agentId}\u0000${messageId}`;

function withAnswerOutcome(agentId: string, session: OptionSession): OptionSession {
  if (session.sendState !== "sent" || !session.sentMessageId || session.sentOutcome) return session;
  const outcome = receivedOutcomes.get(outcomeKey(agentId, session.sentMessageId));
  if (!outcome) return session;
  return { ...session, sentOutcome: outcome };
}

/** A late outcome can amend only an already-saved answer with the same send ID. */
function attachSavedAnswerOutcome(agentId: string, session: OptionSession): OptionSession {
  const next = withAnswerOutcome(agentId, session);
  const store = draftStore;
  const messageId = next.sentMessageId;
  const outcome = next.sentOutcome;
  if (next === session || !store || !messageId || !outcome) return next;
  const key = answerDraftKey(agentId, session.at);
  // Let any in-flight save of this card finish before attempting the patch.
  void Promise.resolve(draftTimers.get(key)?.completion).then(() => {
    if (draftStore === store) {
      // The store reads the host revision and merges, so this never overwrites a newer draft.
      return store.write(key, previous => patchStoredAnswerOutcome(previous, messageId, outcome), false);
    }
  }).catch(() => { /* The receipt still works in this client. */ });
  return next;
}

export function receiveAnswerOutcome({ agentId, messageId, outcome }: AnswerOutcomeEvent): void {
  const at = answerCardTime(messageId);
  const safe = answerTurnOutcomeSchema.safeParse(outcome).data;
  if (at === undefined || !safe) return;
  const key = outcomeKey(agentId, messageId);
  if (receivedOutcomes.has(key)) return;
  receivedOutcomes.set(key, safe);
  if (receivedOutcomes.size > ANSWER_OUTCOME_HISTORY_LIMIT) receivedOutcomes.delete(receivedOutcomes.keys().next().value!);
  const current = getOptionSessionAt(agentId, at);
  const session = current?.postSend?.original ?? current;
  if (!current || !session || session.sentMessageId !== messageId) return;
  const next = attachSavedAnswerOutcome(agentId, session);
  if (next !== session) {
    snapshots.get(agentId)!.set(at, current.postSend ? { ...current, postSend: { ...current.postSend, original: next } } : next);
    notify();
  }
}

export function hasNewerAnswerCard(agentId: string, at: number): boolean {
  return [...(answerCardTimes.get(agentId) ?? [])].some(time => time > at);
}

function notify(): void {
  sessionVersion += 1;
  for (const listener of listeners) {
    try { listener(); } catch { /* One subscriber must not block the rest. */ }
  }
}

/**
 * A value that changes on every card-session notification. `useSyncExternalStore` compares it
 * by identity; a consumer that calls `subscribeOptionSession` re-renders when any card's
 * draft, dismissal, countdown or send state changes.
 */
export function optionSessionVersion(): number {
  return sessionVersion;
}

/** Test hook: how many components are subscribed to answer-card changes. */
export function __optionSessionListenerCount(): number {
  return listeners.size;
}

export function subscribeOptionSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Notified when a card's own send is confirmed, with the conversation and the reply time
 * of the card. Count surfaces use it to recheck that one conversation at once.
 */
export function subscribeAnswerConfirmed(listener: (agentId: string, at: number) => void): () => void {
  answerConfirmedListeners.add(listener);
  return () => { answerConfirmedListeners.delete(listener); };
}

function notifyAnswerConfirmed(agentId: string, at: number): void {
  for (const listener of [...answerConfirmedListeners]) {
    try { listener(agentId, at); } catch { /* One subscriber must not block the rest. */ }
  }
}

export function getOptionSessionAgents(): string[] { return [...snapshots.keys()]; }

/** The reply time of the newest reply that carried an answer card, or null. */
function latestAnswerCardReplyAt(agentId: string): number | null {
  let latest: number | null = null;
  for (const time of answerCardTimes.get(agentId) ?? []) {
    if (latest === null || time > latest) latest = time;
  }
  return latest;
}

/** A published user message after this reply means the reader has spoken since. */
function userMessageAfter(agentId: string, at: number): boolean {
  for (const time of messages.get(agentId)?.keys() ?? []) {
    if (time > at) return true;
  }
  return false;
}

/**
 * Whether this reply is the one whose card the conversation is currently waiting on. The
 * newest assistant reply always is. When one or more later replies carry no card (prose),
 * the newest card-bearing reply stays current while the reader has not written since; once
 * the reader writes, the walk back stops so an old card never returns.
 */
export function isCurrentAnswerReply(agentId: string, at: number): boolean {
  if (at === replies.get(agentId)) return true;
  return latestAnswerCardReplyAt(agentId) === at && !userMessageAfter(agentId, at);
}

/** The reply time a default card lookup should read: the latest reply, or the waiting card behind it. */
function currentSessionAt(agentId: string): number | undefined {
  const latestReply = replies.get(agentId);
  const latestCard = latestAnswerCardReplyAt(agentId);
  if (latestCard !== null && latestCard !== latestReply && !userMessageAfter(agentId, latestCard)) return latestCard;
  return latestReply;
}

export function getOptionSession(agentId: string, at = currentSessionAt(agentId)): OptionSession | null {
  if (at === undefined) return null;
  const session = snapshots.get(agentId)?.get(at);
  return session && !session.superseded && (isCurrentAnswerReply(agentId, at) || session.readOnly || session.sendState === "queued" || session.postSend) ? session : null;
}

function sessionForOperation(agentId: string, at?: number): OptionSession | null {
  return at === undefined ? getOptionSession(agentId) : getOptionSessionAt(agentId, at);
}

/** Retrieve a specific card, including earlier unanswered cards. */
export function getOptionSessionAt(agentId: string, at: number): OptionSession | null {
  return snapshots.get(agentId)?.get(at) ?? null;
}

/** Every card recorded for this agent, including earlier ones that are not current. */
export function listOptionSessions(agentId: string): OptionSession[] {
  return [...(snapshots.get(agentId)?.values() ?? [])];
}

/**
 * The reply time of the newest sent card that still owns the receipt, or null.
 * A newer answer card takes over even if it is no longer openable or was dismissed.
 */
export function latestSentAnswerAt(agentId: string): number | null {
  let best: number | null = null;
  for (const current of listOptionSessions(agentId)) {
    const session = current.postSend?.original ?? current;
    if (session.dismissed || session.superseded) continue;
    if (session.sendState !== "sent" || session.sentAt === undefined || !Number.isFinite(session.sentAt)) continue;
    if (best === null || session.at > best) best = session.at;
  }
  return best !== null && !hasNewerAnswerCard(agentId, best) ? best : null;
}

export function useLatestSentAnswer(agentId: string): number | null {
  const read = useCallback(() => latestSentAnswerAt(agentId), [agentId]);
  return useSyncExternalStore(subscribeOptionSession, read, read);
}

export function canFollowUpOnAnswer(agentId: string, at: number, status?: string | null): boolean {
  const current = getOptionSessionAt(agentId, at);
  const original = current?.postSend?.original ?? current;
  if (original?.readOnly !== true || original.followupStatus || latestSentAnswerAt(agentId) !== at) return false;
  if (archivedConversations.has(agentId) || status === "closed" || composerStatuses.get(agentId) === "closed") return false;
  try {
    const agent = sender?.agent?.(agentId);
    if (agent?.archivedAt || agent?.status === "closed") return false;
  } catch { /* The send path reports a missing transport. */ }
  return true;
}

export function useAnswerFollowupAvailable(agentId: string, at: number, status?: string | null): boolean {
  const read = useCallback(() => canFollowUpOnAnswer(agentId, at, status), [agentId, at, status]);
  return useSyncExternalStore(subscribeOptionSession, read, read);
}

/** Re-read follow-up eligibility whenever the card snapshot changes. */
export function useFollowupRevision(agentId: string, at: number): number {
  const read = useCallback(() => optionSessionVersion(), [agentId, at]);
  return useSyncExternalStore(subscribeOptionSession, read, read);
}

export function openAnswerFollowup(agentId: string, at: number, kind: AnswerFollowupKind): boolean {
  const current = getOptionSessionAt(agentId, at);
  if (!current || current.postSend || !canFollowUpOnAnswer(agentId, at)) return false;
  // Seed a new edit from the last confirmed change. Keep the original record intact
  // so cancelling or sending a note can restore it without altering its receipt.
  const change = kind === "change" ? current.confirmedChange : undefined;
  replaceSession(agentId, at, original => ({
    ...original,
    ...(change ? {
      choices: { ...change.choices }, multi: { ...change.multi },
      customConfirmed: { ...change.customConfirmed }, customDrafts: { ...change.customConfirmed },
      customOpen: Object.fromEntries(Object.keys(change.customConfirmed).map(index => [index, true])),
    } : {}),
    postSend: { original, kind, note: "" },
    sendState: "idle",
    readOnly: kind === "note",
    sentText: undefined, sentAt: undefined, sentChoices: undefined, sentNotes: undefined, sentMessageId: undefined,
    sentOutcome: undefined, sentFromQueue: undefined, sendError: undefined,
  }));
  return true;
}

export function updateAnswerFollowupNote(agentId: string, at: number, note: string): void {
  const card = getOptionSessionAt(agentId, at);
  const followup = card?.postSend;
  if (!card || followup?.kind !== "note" || card.holdUntil !== null || card.sending || card.sendState === "queued" || !canFollowUpOnAnswer(agentId, at)) return;
  replaceSession(agentId, at, current => ({
    ...current, postSend: { ...followup, note: note.replace(/[\r\n\u2028\u2029]+/g, " ") },
  }));
}

export function closeAnswerFollowup(agentId: string, at: number): void {
  const card = getOptionSessionAt(agentId, at);
  const followup = card?.postSend;
  if (!card || !followup || card.holdUntil !== null || card.sending || card.sendState === "queued") return;
  replaceSession(agentId, at, () => followup.original);
}

/** The newest assistant reply recorded for this conversation, or null. */
export function latestAssistantReplyAt(agentId: string): number | null {
  return replies.get(agentId) ?? null;
}

/**
 * The newest assistant reply, re-read on every card notification. A card that keeps an
 * older editable question subscribes here so a newer reply that does not replace the
 * card still redraws it; the card can then drop state that belonged to the older reply.
 */
export function useLatestAssistantReplyAt(agentId: string): number | null {
  const read = useCallback(() => latestAssistantReplyAt(agentId), [agentId]);
  return useSyncExternalStore(subscribeOptionSession, read, read);
}

function isDismissed(agentId: string, at: number): boolean {
  return getEnhancerPreferences().dismissedOptionReplies.some(entry => entry.agentId === agentId && entry.at === at);
}

onEnhancerPreferencesReady(() => {
  let changed = false;
  for (const [agentId, sessions] of snapshots) {
    for (const [at] of sessions) {
      if (isDismissed(agentId, at)) changed = sessions.delete(at) || changed;
    }
  }
  if (retryPendingDraftReads()) changed = true;
  for (const agentId of snapshots.keys()) if (reconcileAnswers(agentId)) changed = true;
  if (changed) notify();
});

export function useOptionSession(agentId: string, at?: number): OptionSession | null {
  const read = useCallback(() => at === undefined ? getOptionSession(agentId) : getOptionSessionAt(agentId, at), [agentId, at]);
  return useSyncExternalStore(subscribeOptionSession, read, read);
}

// Only recognize complete, unambiguous letter answers; arbitrary chat text remains prose.
function typedChoiceRestore(set: OptionQuestionSet, text: string): { choices: Record<number, string>; notes: Record<number, string> } {
  const current = matchTypedRestore(set, text, false);
  return Object.keys(current.choices).length ? current : matchTypedRestore(set, text, true);
}

function typedChoices(set: OptionQuestionSet, text: string): Record<number, string> {
  return typedChoiceRestore(set, text).choices;
}

function matchTypedRestore(set: OptionQuestionSet, text: string, legacyIdentifiers: boolean) {
  const questions = set.questions.map((question, i) => ({
    identifier: String(legacyIdentifiers ? question.number ?? "" : questionNumber(set, i)).toUpperCase(),
    letters: question.options.map(option => option.letter),
  }));
  if (legacyIdentifiers && (questions.some(question => !/^(?:[0-9]+|[A-Z][0-9]+)$/.test(question.identifier))
    || new Set(questions.map(question => question.identifier)).size !== questions.length)) return { choices: {}, notes: {} };
  return matchCardRestore(text, questions);
}

/** The card's own questions, as the shared shape test sees them. */
function cardQuestionRefs(set: OptionQuestionSet) {
  return set.questions.map((question, index) => ({
    identifier: String(questionNumber(set, index)).toUpperCase(),
    letters: question.options.map(option => option.letter),
  }));
}

/** Main's shape test; a recognized comma run counts only when the card restores the whole message. */
function containsCardAnswerShape(set: OptionQuestionSet, text: string): boolean {
  return containsAnswerShape(text, cardQuestionRefs(set));
}

/** A message that names a choice for at least one question of this card. */
function isTypedAnswer(set: OptionSession["set"], text: string): boolean {
  try {
    return parseCustomAnswerHistory(set, text) !== null || Object.keys(typedChoices(set, text)).length > 0;
  } catch {
    return false;
  }
}

/** Programmatic mutators obey the same lock the UI shows: editable only when idle or undone. */
function isCardLocked(snapshot: OptionSession): boolean {
  return snapshot.readOnly || snapshot.sending || snapshot.sendState === "sending" || snapshot.sendState === "queued" || snapshot.sendState === "holding" || snapshot.holdUntil !== null;
}

/** Chat that is not a typed choice, a custom answer, or the send already in flight. */
function isOrdinaryFollowup(session: OptionSession, text: string): boolean {
  try {
    const parsed = parseCustomAnswerHistory(session.set, text);
    const typed = typedChoices(session.set, text);
    const sent = (session.sending || (session.answerAt === null && session.answeredText === text)) && sessionAnswerText(session) === text;
    return !parsed && Object.keys(typed).length === 0 && !sent && !containsCardAnswerShape(session.set, text);
  } catch { return false; }
}

/** `unsafe` means storage cannot yet confirm that the draft is waiting or ended. */
function inspectFollowup(agentId: string, at: number): { status: "waiting" | "ended" | "unsafe"; draft: AnswerDraftV1 | null; canRetry: boolean } {
  if (hasNewerAnswerCard(agentId, at)) return { status: "ended", draft: null, canRetry: false };
  const draft = inspectDraft(agentId, at);
  if (draft.kind === "valid") {
    // A draft restores only for the reply that asked it; a replaced reply has no waiting draft.
    const session = getOptionSessionAt(agentId, at);
    if (!session || !draftMatchesReply(session, draft.value)) return { status: "ended", draft: null, canRetry: false };
    return { status: "waiting", draft: draft.value, canRetry: true };
  }
  // A write that is merely waiting for an unreadable store is not the "write in flight"
  // that promises a draft; the card stays unsafe until a read succeeds.
  const key = answerDraftKey(agentId, at);
  const pending = draftTimers.get(key);
  if (pending && !pending.deferring) return { status: "waiting", draft: null, canRetry: false };
  const unsafe = draft.kind === "unavailable" || draft.kind === "stale" || unsavedDrafts.has(key);
  return { status: unsafe ? "unsafe" : "ended", draft: null, canRetry: draft.kind !== "unavailable" };
}

function reconcileAnswers(agentId: string): boolean {
  const sessions = snapshots.get(agentId);
  if (!sessions) return false;
  const times = [...(replyTimes.get(agentId) ?? [])].sort((a, b) => a - b);
  const userMessages = [...(messages.get(agentId) ?? [])].sort(([a], [b]) => a - b);
  let changed = false;
  let confirmedSend = false;
  // A chat message that becomes this card's answer ends any "may not have sent" notice:
  // the card now shows the message the reader actually sent. Persist the cleared flags so
  // a reload cannot bring the notice back from an old draft.
  const adopt = (next: OptionSession): OptionSession => {
    if (!next.sendUnconfirmed && !next.interruptedSend) return next;
    const cleared: OptionSession = { ...next, interruptedSend: false, sendUnconfirmed: false };
    persistDraft(agentId, cleared, true);
    return cleared;
  };
  for (const [at, entry] of sessions) {
    let session = entry;
    if (session.postSend) {
      if (hasNewerAnswerCard(agentId, at) && !session.sending && session.sendState !== "queued") {
        takeSendHold(agentId, at);
        sessions.set(at, session.postSend.original);
        changed = true;
      } else {
        // The new message has its own identity and must never be adopted as the original.
        const original = session.postSend.original;
        const echo = original.answeredText === null || original.sentFromQueue ? null : findAnswerMessage(agentId, at, original.answeredText);
        if (echo && original.answerAt !== echo.time) {
          sessions.set(at, { ...session, postSend: { ...session.postSend, original: { ...original, answerAt: echo.time } } });
          changed = true;
        }
      }
      continue;
    }
    // The card's own send state decides what a user message may mean.
    if (session.sendState === "holding" || session.sendState === "queued") continue;
    if (session.sendState === "sending" && session.sending) {
      // The host echo of the card's own answer may arrive before send() resolves. It is
      // the same text, so confirm the card; any other message waits for the send result.
      // A numbered send only accepts a row after its baseline (rule 13).
      const echo = session.sentText === undefined ? undefined
        : findAnswerMessage(agentId, at, session.sentText, { seq: session.sendBaselineSeq, epoch: session.sendBaselineEpoch });
      if (!session.guardedSend && echo && session.sentText !== undefined && cardSendDispatched(agentId, at)) {
        clearSendCheckTimer(agentId, at);
        dispatchedCardSends.delete(sendHoldKey(agentId, at));
        sessions.set(at, sentSession(agentId, session, session.sentText, session.sentAt ?? echo.time, echo.time));
        notifyAnswerConfirmed(agentId, at);
        confirmedSend = true;
        changed = true;
      }
      continue;
    }
    const nextReply = times.find(time => time > at) ?? Infinity;
    const candidates = userMessages.filter(([time]) => time > at && time < nextReply && !session.ignoredAnswerTimes?.includes(time)
      && messageIsAfterSendBaseline(agentId, time, session));
    if (session.sendState === "sent") {
      // The snapshot is frozen. A later message may attach the real timeline time,
      // but it can never replace the answer the card recorded. A message another card
      // sent is that card's own answer, not this send's row.
      const match = session.answeredText === null || session.sentFromQueue
        ? undefined : userMessages.find(([time, text]) => time > at && text === session.answeredText
          && !messageSentByOtherCard(agentId, time, at));
      if (match && session.answerAt !== match[0]) {
        session = { ...session, answerAt: match[0] };
        sessions.set(at, session);
        changed = true;
      }
      // A direct send can settle before its timeline row exists. When that row arrives,
      // keep its host sequence. Never invent one, and never switch to a different change.
      const change = session.confirmedChange;
      if (change && !hasHostDelivery(change)) {
        const seq = change.claimSeq ?? session.sendBaselineSeq;
        const epoch = change.claimEpoch ?? session.sendBaselineEpoch;
        const found = changeDelivery(agentId, at, change.text, change.messageId, seq !== undefined && epoch ? { seq, epoch } : undefined);
        if (found) {
          const { claimSeq: _claimSeq, claimEpoch: _claimEpoch, ...rest } = change;
          session = {
            ...session,
            confirmedChange: { ...rest, deliverySeq: found.seq, deliveryEpoch: found.epoch },
            sendBaselineSeq: undefined,
            sendBaselineEpoch: undefined,
          };
          sessions.set(at, session);
          persistDraft(agentId, session, true);
          changed = true;
        }
      }
      const pending = session.pendingChange;
      if (pending && pending.messageId !== session.confirmedChange?.messageId) {
        const seq = pending.claimSeq ?? session.sendBaselineSeq;
        const epoch = pending.claimEpoch ?? session.sendBaselineEpoch;
        const hasBaseline = seq !== undefined && !!epoch;
        const found = changeDelivery(agentId, at, pending.text, pending.messageId, hasBaseline ? { seq: seq!, epoch: epoch! } : undefined, true);
        if (found) {
          const { claimSeq: _claimSeq, claimEpoch: _claimEpoch, ...rest } = pending;
          session = {
            ...session,
            confirmedChange: latestConfirmedAnswerChange(session.confirmedChange, { ...rest, deliverySeq: found.seq, deliveryEpoch: found.epoch }),
            pendingChange: undefined,
            dropPendingMessageId: pending.messageId,
            sendBaselineSeq: undefined,
            sendBaselineEpoch: undefined,
          };
          sessions.set(at, session);
          persistDraft(agentId, session, true);
          changed = true;
        }
      }
      continue;
    }
    if (session.sendState === "sending") {
      // A restored send waits for the timeline to say whether its snapshot landed. Only a
      // numbered send may be confirmed from the timeline; a draft written before numbers
      // existed is never settled this way (rule 23).
      const numbered = session.sendBaselineSeq !== undefined && !!session.sendBaselineEpoch;
      const match = session.sentText === undefined || session.queueRetryMessageId || !numbered
        ? undefined : findAnswerMessage(agentId, at, session.sentText, { seq: session.sendBaselineSeq, epoch: session.sendBaselineEpoch });
      if (match && session.sentText !== undefined) {
        sessions.set(at, sentSession(agentId, session, session.sentText, session.sentAt ?? match.time, match.time));
        notifyAnswerConfirmed(agentId, at);
        confirmedSend = true;
        changed = true;
      }
      continue;
    }
    let preferTyped = false;
    if (session.interruptedSend && session.sentText !== undefined) {
      // Old drafts and a reloaded countdown carry the snapshot that never left the client.
      // A numbered snapshot must be a row after its baseline. An old one keeps the
      // time-and-text rule only while the card has not already reported `sendUnconfirmed`
      // and still holds exactly that selection, which is how the reader's manual repeat of
      // the frozen answer still lands; after a send window it never becomes `sent`.
      const numbered = session.sendBaselineSeq !== undefined && !!session.sendBaselineEpoch;
      const legacy = !numbered && !session.sendUnconfirmed && snapshotSelectionHeld(session)
        ? userMessages.find(([time, text]) => time > at && text === session.sentText
          && !messageSentByOtherCard(agentId, time, at))
        : undefined;
      const match = numbered
        ? findAnswerMessage(agentId, at, session.sentText, { seq: session.sendBaselineSeq, epoch: session.sendBaselineEpoch })
        : legacy ? { time: legacy[0], text: legacy[1] } : null;
      if (match) {
        sessions.set(at, sentSession(agentId, session, session.sentText, session.sentAt ?? match.time, match.time));
        notifyAnswerConfirmed(agentId, at);
        confirmedSend = true;
        changed = true;
        continue;
      }
      if (session.sendUnconfirmed) {
        // The confirmation window expired. A different answer typed in the chat is
        // the reader's answer, exactly as it would be on an idle card.
        const typed = candidates.find(([, text]) => isTypedAnswer(session.set, text));
        if (!typed) continue;
        session = { ...session, interruptedSend: false, sendState: "idle", sentText: undefined, sentAt: undefined, sentMessageId: undefined, sentChoices: undefined, sentNotes: undefined, sendUnconfirmed: false };
        sessions.set(at, session);
        preferTyped = true;
        changed = true;
      } else {
        // The countdown was stopped by a reload, so nothing left. A different answer the
        // reader typed in the chat is theirs; pick it over the message that arrived while
        // the countdown was running.
        const typed = candidates.find(([, text]) => isTypedAnswer(session.set, text));
        if (!typed) continue;
        session = { ...session, interruptedSend: false, sendState: "idle", sentText: undefined, sentAt: undefined, sentMessageId: undefined, sentChoices: undefined, sentNotes: undefined, sendUnconfirmed: false };
        sessions.set(at, session);
        preferTyped = true;
        changed = true;
      }
    }
    const answer = (session.answeredText === null ? undefined : candidates.find(([, text]) => text === session.answeredText))
      ?? (preferTyped ? candidates.find(([, text]) => isTypedAnswer(session.set, text)) : undefined)
      ?? candidates[0];
    const key = answerDraftKey(agentId, at);
    if (answer && session.answerAt === answer[0] && session.answeredText === answer[1] && (session.followupStatus === "waiting" || session.resumed) && hasNewerAnswerCard(agentId, at)) {
      sessions.set(at, { ...session, readOnly: true, resumed: false, followupStatus: "ended" });
      clearedDraftChoices.delete(key);
      editedMultiSwitches.delete(key);
      editedNotes.delete(key);
      pendingDraftReads.delete(key);
      unsavedDrafts.delete(key);
      changed = true;
      continue;
    }
    // Reconcile the same ordinary message after a store recovery or queued save.
    // A Continue already waiting for that save owns its own identity check and merge.
    if (answer && (session.followupStatus === "waiting" || (session.followupStatus === "unsafe" && session.draftUnread)) && session.answerAt === answer[0] && session.answeredText === answer[1]) {
      if (resumeInFlight.has(key)) continue;
      const { status, draft, canRetry } = inspectFollowup(agentId, at);
      const unsaved = unsavedDrafts.has(key);
      if (unsaved && canRetry && !draftTimers.has(key)) persistDraft(agentId, session, true, true);
      if (status === "waiting" && draft) {
        const base = attachSavedAnswerOutcome(agentId, mergeFollowupDraft(session, draft, key));
        // A stored Continue survives a failed first read, but cannot bypass this
        // client's unsaved edits or stand in for a Continue on an already waiting card.
        if (session.draftUnread && draft.resumed && !unsaved && isOrdinaryFollowup(session, answer[1])) {
          sessions.set(at, { ...base, readOnly: false, resumed: true, followupStatus: undefined, draftUnread: false });
          changed = true;
        } else if (base !== session || session.followupStatus !== "waiting") {
          sessions.set(at, { ...base, readOnly: true, followupStatus: "waiting", draftUnread: false });
          changed = true;
        }
        pendingDraftReads.delete(key);
      } else if (status === "ended") {
        sessions.set(at, { ...session, ...(unsaved ? {} : { choices: {}, customConfirmed: {}, customOpen: {} }), readOnly: true, followupStatus: "ended", draftUnread: false });
        pendingDraftReads.delete(key);
        unsavedDrafts.delete(key);
        changed = true;
      } else if (status === "unsafe" && session.followupStatus !== "unsafe") {
        sessions.set(at, { ...session, followupStatus: "unsafe", draftUnread: true });
        changed = true;
      }
      continue;
    }
    if (answer && (session.answerAt !== answer[0] || session.answeredText !== answer[1])) {
      try {
        const parsed = parseCustomAnswerHistory(session.set, answer[1]);
        const typed = typedChoices(session.set, answer[1]);
        const sent = (session.sending || (session.answerAt === null && session.answeredText === answer[1])) && sessionAnswerText(session) === answer[1];
        if (!parsed && !Object.keys(typed).length && !sent && !containsCardAnswerShape(session.set, answer[1])) {
          if (session.resumed && !hasNewerAnswerCard(agentId, at)) {
            sessions.set(at, { ...session, readOnly: false, followupStatus: undefined, draftUnread: false, answeredText: answer[1], answerAt: answer[0], error: null });
            changed = true;
            continue;
          }
          const { status, draft, canRetry } = inspectFollowup(agentId, at);
          // A store that threw is not "no draft": keep the local snapshot so a later
          // successful read can resume it instead of opening Continue on an empty card.
          // A host without draft persistence keeps the legacy blank presentation.
          const keepLocal = status === "waiting" || unsavedDrafts.has(key) || draftTimers.has(key) || (status === "unsafe" && savedDraftCards.has(key));
          const base = draft ? mergeFollowupDraft(session, draft, key) : session;
          sessions.set(at, adopt({ ...base, ...(keepLocal ? {} : { choices: {}, customConfirmed: {}, customOpen: {} }), readOnly: true, superseded: false, followupStatus: status, draftUnread: status === "unsafe", answeredText: answer[1], answerAt: answer[0], error: null }));
          if (unsavedDrafts.has(key) && canRetry && !draftTimers.has(key)) persistDraft(agentId, session, true, true);
          changed = true;
          continue;
        }
      } catch {
        // The message could not be classified. This is intentionally not `draftUnread`:
        // the draft may be perfectly readable, so re-reading it must never lift the card
        // out of the read-only presentation. It stays until the conversation changes.
        sessions.set(at, adopt({ ...session, readOnly: true, followupStatus: "unsafe", answeredText: answer[1], answerAt: answer[0] }));
        changed = true;
        continue;
      }
    }
    if (answer && (session.answerAt !== answer[0] || session.answeredText !== answer[1])) {
      const sent = (session.sending || (session.answerAt === null && session.answeredText === answer[1])) && sessionAnswerText(session) === answer[1];
      const parsed = sent ? null : parseCustomAnswerHistory(session.set, answer[1]);
      const restored = parsed;
      const choices: Record<number, string> = {};
      const customConfirmed: Record<number, string> = {};
      const customOpen: Record<number, boolean> = {};
      const notes: Record<number, string> = {};
      if (restored) {
        for (const [index, value] of Object.entries(restored)) {
          const i = Number(index);
          choices[i] = value.letter;
          if (value.kind === "custom") {
            customConfirmed[i] = value.content;
            customOpen[i] = true;
          } else if (value.note) {
            notes[i] = value.note;
          }
        }
      }
      const typedRestore = restored ? null : typedChoiceRestore(session.set, answer[1]);
      const restoredChoices = restored ? choices : typedRestore!.choices;
      // A comma run in the person's own message is a multiple answer even when the question
      // was not marked Multiple: the card rebuilds with those options ticked and the switch on.
      const answerMulti: Record<number, boolean> = {};
      for (const [index, value] of Object.entries(restoredChoices)) if (value.includes(",")) answerMulti[Number(index)] = true;
      sessions.set(at, adopt({
        ...session,
        choices: sent ? session.choices : restoredChoices,
        multi: { ...session.multi, ...answerMulti },
        notes: sent ? session.notes : restored ? notes : typedRestore!.notes,
        customConfirmed: sent ? session.customConfirmed : customConfirmed,
        customDrafts: sent ? session.customDrafts : restored ? { ...customConfirmed } : session.answerAt === null && session.answeredText === null ? session.customDrafts : {},
        customOpen: sent ? session.customOpen : customOpen,
        readOnly: true, superseded: false, followupStatus: undefined, answeredText: answer[1], answerAt: answer[0], error: null,
      }));
      changed = true;
    } else if (!answer && session.answerAt !== null) {
      sessions.set(at, { ...session, choices: {}, notes: {}, customConfirmed: {}, customDrafts: {}, customOpen: {}, readOnly: false, answeredText: null, answerAt: null });
      changed = true;
    }
  }
  if (confirmedSend) markCardIntroSeen();
  return changed;
}

/**
 * Bring the old card's unfinished answers onto the card that answers a restatement request.
 * Only an in-memory request can do this; a reload has none. The first later card that pairs
 * at least one question consumes the request, and the reader's own edit on the new card wins.
 */
function applyRephraseCarry(agentId: string, session: OptionSession): OptionSession {
  const pending = pendingRephrases.get(agentId);
  if (!pending) return session;
  if (session.at <= pending.cardAt) return session;
  if (rephraseClock() - pending.requestedAt > REPHRASE_WINDOW_MS) {
    pendingRephrases.delete(agentId);
    return session;
  }
  const result = carryRephraseAnswers(pending.questions, pending.draft, session.set, index =>
    session.choices[index] !== undefined
    || session.customConfirmed[index] !== undefined
    || (session.customDrafts[index] ?? "").trim().length > 0);
  if (!result.matched) return session;
  const choices = { ...session.choices };
  for (const [index, value] of Object.entries(result.choices)) choices[Number(index)] = value;
  const notes = { ...session.notes };
  for (const [index, value] of Object.entries(result.notes)) if (value) notes[Number(index)] = value;
  const multi = { ...session.multi, ...result.multi };
  const limitNotices = { ...session.limitNotices };
  // A cap the new card states wins over the run the old card carried, exactly as it does
  // when a stored draft is restored: keep the first letters and say which ones. Leaving
  // three ticks beside "At most 2 per answer" would tell the reader nothing until Send.
  for (const entry of result.applied) {
    const limit = session.set.questions[entry.newIndex]?.maxChoices;
    if (limit === undefined || multi[entry.newIndex] !== true) continue;
    const letters = choiceLetters(choices[entry.newIndex] ?? "");
    if (letters.length <= limit) continue;
    choices[entry.newIndex] = letters.slice(0, limit).join(",");
    entry.letters = letters.slice(0, limit);
    limitNotices[entry.newIndex] = "trimmed";
  }
  pendingRephrases.delete(agentId);
  return {
    ...session,
    choices,
    notes,
    customDrafts: { ...session.customDrafts, ...result.customDrafts },
    customOpen: { ...session.customOpen, ...result.customOpen },
    multi,
    ...(Object.keys(limitNotices).length ? { limitNotices } : {}),
    rephrase: {
      requestedAt: pending.requestedAt,
      oldQuestions: pending.questions,
      carried: result.applied.map(({ number, letters }) => ({ number, letters })),
      changed: result.changed.map(({ number, letters }) => ({ number, letters })),
      uncarried: result.uncarried,
    },
  };
}

export function publishAssistantReply(agentId: string, reply: { at: number; text: string }, queue = false): void {
  if (!Number.isFinite(reply.at)) return;
  let times = replyTimes.get(agentId);
  if (!times) replyTimes.set(agentId, times = new Set());
  const alreadySeen = times.has(reply.at);
  if (alreadySeen) {
    if (!queue) return;
    const existing = getOptionSessionAt(agentId, reply.at);
    if (existing?.replyText === reply.text && !existing.restoredUnboundDraft) {
      if (!existing.queueReply) {
        snapshots.get(agentId)?.set(reply.at, { ...existing, queueReply: true });
        notify();
      }
      return;
    }
    // Do not replace an in-flight session under a send that still owns it.
    if (existing?.sending || existing?.sendState === "queued") return;
    const key = answerDraftKey(agentId, reply.at);
    takeSendHold(agentId, reply.at);
    sendGraceWaits.get(key)?.finish(false);
    clearSendCheckTimer(agentId, reply.at);
    draftTimers.get(key)?.cancel();
    draftTimers.delete(key);
    clearedDraftChoices.delete(key);
    editedMultiSwitches.delete(key);
    editedNotes.delete(key);
    pendingDraftReads.delete(key);
    forgetCardSend(agentId, reply.at);
    snapshots.get(agentId)?.delete(reply.at);
  }
  times.add(reply.at);
  const latest = replies.get(agentId) ?? -Infinity;
  if (reply.at > latest) {
    replies.set(agentId, reply.at);
  }
  const parsed = parseAnswerCardQuestions(reply.text);
  if (parsed) {
    let cardTimes = answerCardTimes.get(agentId);
    if (!cardTimes) answerCardTimes.set(agentId, cardTimes = new Set());
    cardTimes.add(reply.at);
  }
  const set = !isDismissed(agentId, reply.at) ? parsed : null;
  if (set) {
    let sessions = snapshots.get(agentId);
    if (!sessions) snapshots.set(agentId, sessions = new Map());
    sessions.set(reply.at, {
      at: reply.at, replyText: reply.text, set,
      ...(queue ? { queueReply: true as const } : {}),
      choices: {},
      multi: Object.fromEntries(set.questions.map((question, index) => [index, question.multi === true]).filter(([, on]) => on)) as Record<number, boolean>,
      notes: {}, customDrafts: {}, customConfirmed: {}, customOpen: {}, activeQuestion: 0,
      cursor: set.questions.map(question => Math.max(0, question.options.findIndex(option => option.recommended))),
      dismissed: false, readOnly: false, holdUntil: null, sendState: "idle", interruptedSend: false, sending: false, error: null, answeredText: null, answerAt: null,
    });
  }
  let changed = !!set && restoreDraft(agentId, reply.at);
  if (set) {
    const current = getOptionSessionAt(agentId, reply.at);
    if (current) {
      const carried = applyRephraseCarry(agentId, current);
      if (carried !== current) {
        snapshots.get(agentId)!.set(reply.at, carried);
        persistDraft(agentId, carried, true);
        publishAnswerState(agentId, carried);
        changed = true;
      }
    }
  }
  if (retryPendingDraftReads(set ? agentId : undefined, set ? reply.at : undefined)) changed = true;
  if (reconcileAnswers(agentId)) changed = true;
  if (reply.at > latest || changed || alreadySeen) notify();
}

export function publishUserMessage(agentId: string, at: number, text = "", meta?: { seq?: number; epoch?: string; messageId?: string }): void {
  if (!Number.isFinite(at)) return;
  rememberCardSendOwner(agentId, at, meta?.messageId);
  let userMessages = messages.get(agentId);
  if (!userMessages) messages.set(agentId, userMessages = new Map());
  if (meta && typeof meta.seq === "number" && Number.isFinite(meta.seq) && typeof meta.epoch === "string" && meta.epoch) {
    let metas = messageMeta.get(agentId);
    if (!metas) messageMeta.set(agentId, metas = new Map());
    const messageId = typeof meta.messageId === "string" && meta.messageId ? meta.messageId : undefined;
    metas.set(at, { seq: meta.seq, epoch: meta.epoch, ...(messageId ? { messageId } : {}) });
  }
  if (userMessages.get(at) === text) return;
  userMessages.set(at, text);
  const recovered = retryPendingDraftReads();
  const reconciled = reconcileAnswers(agentId);
  if (recovered || reconciled) notify();
}

/**
 * Record the newest host timeline window this client has read. A send captures it just
 * before the host call, so only rows numbered after it can be that send's echo. The
 * epoch guards a rebuilt timeline, whose numbers are not comparable.
 */
export function noteTimelineWindow(agentId: string, epoch: string | undefined, maxSeq: number | undefined): void {
  if (typeof epoch !== "string" || !epoch || typeof maxSeq !== "number" || !Number.isFinite(maxSeq)) return;
  timelineWindows.set(agentId, { epoch, seq: maxSeq });
}

function update(agentId: string, change: (snapshot: OptionSession) => OptionSession, at?: number): void {
  const previous = at === undefined ? getOptionSession(agentId) : getOptionSessionAt(agentId, at);
  if (!previous) return;
  const next = change(previous);
  if (next === previous) return;
  snapshots.get(agentId)!.set(previous.at, next);
  persistDraft(agentId, next);
  publishAnswerState(agentId, next);
  notify();
}

export function choose(agentId: string, questionIndex: number, letter: string, at?: number, advance = true): void {
  update(agentId, snapshot => {
    const question = snapshot.set.questions[questionIndex];
    if (isCardLocked(snapshot) || !question?.options.some(option => option.letter === letter)) return snapshot;
    if (snapshot.multi[questionIndex] === true) {
      // Multiple: a letter ticks or unticks its option and the card stays on this question.
      const chosen = choiceLetters(snapshot.customConfirmed[questionIndex] !== undefined ? "" : snapshot.choices[questionIndex] ?? "");
      // A cap never swallows a tick. Once the run is full the row is drawn muted with a
      // hint, but the letter still enters; Send then asks once before mailing more than the
      // question allows, which is the way out of a cap the parser misread.
      const next = chosen.includes(letter) ? chosen.filter(candidate => candidate !== letter) : [...chosen, letter].sort();
      if (!next.length) {
        // The last letter was unticked. A late draft must not paint it back.
        return clearQuestion(snapshot, agentId, questionIndex, { invalidDraft: false, customOpen: { ...snapshot.customOpen, [questionIndex]: false } });
      }
      const choices = { ...snapshot.choices, [questionIndex]: next.join(",") };
      const customConfirmed = { ...snapshot.customConfirmed };
      delete customConfirmed[questionIndex];
      markQuestionEdited(agentId, snapshot.at, questionIndex);
      return { ...snapshot, invalidDraft: false, choices, customConfirmed, customOpen: { ...snapshot.customOpen, [questionIndex]: false }, limitNotices: withoutLimitNotice(snapshot, questionIndex) };
    }
    if (snapshot.choices[questionIndex] === letter) return snapshot;
    markQuestionEdited(agentId, snapshot.at, questionIndex);
    const wasAnswered = snapshot.choices[questionIndex] !== undefined;
    const choices = { ...snapshot.choices, [questionIndex]: letter };
    const count = snapshot.set.questions.length;
    const next = advance && !wasAnswered
      ? Array.from({ length: count }, (_, offset) => (questionIndex + 1 + offset) % count)
        .find(i => choices[i] === undefined) ?? -1
      : -1;
    const customConfirmed = { ...snapshot.customConfirmed };
    delete customConfirmed[questionIndex];
    return { ...snapshot, invalidDraft: false, choices, customConfirmed, customOpen: { ...snapshot.customOpen, [questionIndex]: false }, activeQuestion: next < 0 ? snapshot.activeQuestion : next, limitNotices: withoutLimitNotice(snapshot, questionIndex) };
  }, at);
}

/** Fill one open question in a single edit, without toggling letters or advancing the card. */
export function reuseOptionAnswer(agentId: string, questionIndex: number, letters: readonly string[], at: number): void {
  update(agentId, snapshot => {
    const question = snapshot.set.questions[questionIndex];
    if (isCardLocked(snapshot) || snapshot.dismissed || snapshot.superseded || snapshot.activeQuestion !== questionIndex
      || snapshot.choices[questionIndex] !== undefined || snapshot.customConfirmed[questionIndex] !== undefined
      || !question || !letters.length || !letters.every(letter => question.options.some(option => option.letter === letter))) return snapshot;
    markQuestionEdited(agentId, snapshot.at, questionIndex);
    return {
      ...snapshot,
      invalidDraft: false,
      choices: { ...snapshot.choices, [questionIndex]: [...letters].sort().join(",") },
      multi: letters.length > 1 ? { ...snapshot.multi, [questionIndex]: true } : snapshot.multi,
      customOpen: { ...snapshot.customOpen, [questionIndex]: false },
      limitNotices: withoutLimitNotice(snapshot, questionIndex),
    };
  }, at);
}

/**
 * Switch one question between a single answer and several. Turning Multiple off keeps the
 * first chosen letter, so the card never holds an answer its own radio layout cannot show.
 */
export function toggleMulti(agentId: string, questionIndex: number, at?: number): void {
  update(agentId, snapshot => {
    const question = snapshot.set.questions[questionIndex];
    if (isCardLocked(snapshot) || !question) return snapshot;
    const on = snapshot.multi[questionIndex] === true;
    const multi = { ...snapshot.multi };
    // Keep an explicit switch value both ways: a keyword question turned off must not
    // come back on after a reload, and a plain question turned on must stay on.
    multi[questionIndex] = !on;
    const choices = { ...snapshot.choices };
    const limitNotices = { ...snapshot.limitNotices };
    if (on) {
      // Turning Multiple off keeps one letter. The trim note described a run that is gone,
      // so it goes with it.
      const chosen = choiceLetters(choices[questionIndex] ?? "");
      if (chosen.length > 1) choices[questionIndex] = chosen[0]!;
      delete limitNotices[questionIndex];
    } else {
      // Turning Multiple on re-applies the question's cap to whatever is already chosen.
      const chosen = choiceLetters(choices[questionIndex] ?? "");
      const limit = question.maxChoices;
      if (limit !== undefined && chosen.length > limit) {
        choices[questionIndex] = chosen.slice(0, limit).join(",");
        limitNotices[questionIndex] = "trimmed";
      }
    }
    // The switch is an edit of its own. A draft saved before the reader turned Multiple
    // off must not restore the run and turn it on, but the same draft's single answer (or
    // the one saved before they turned it on) still belongs to this question.
    markMultiEdited(agentId, snapshot.at, questionIndex);
    return { ...snapshot, multi, choices, ...(Object.keys(limitNotices).length ? { limitNotices } : {}) };
  }, at);
}

/**
 * Questions whose chosen run is longer than the cap the question's wording states.
 * Only a Multiple question can be over its cap; a single answer is one letter by
 * construction, and a read-only card reports what was actually sent.
 */
export function overLimitQuestions(agentId: string, at?: number): { index: number; limit: number; letters: string[] }[] {
  const session = sessionForOperation(agentId, at);
  if (!session || session.readOnly) return [];
  return session.set.questions.flatMap((question, index) => {
    const limit = question.maxChoices;
    if (limit === undefined || session.multi[index] !== true) return [];
    const letters = choiceLetters(session.choices[index] ?? "");
    return letters.length > limit ? [{ index, limit, letters }] : [];
  });
}

/**
 * Cut every over-cap question back to its first letters, in option order. This is the
 * "remove the extras" path behind the send warning; it records the same notice the draft
 * restore uses, so the card says what it kept instead of dropping letters silently.
 */
export function trimToLimit(agentId: string, at?: number): void {
  update(agentId, snapshot => {
    if (isCardLocked(snapshot)) return snapshot;
    let choices = snapshot.choices;
    let changed = false;
    const limitNotices = { ...snapshot.limitNotices };
    snapshot.set.questions.forEach((question, index) => {
      const limit = question.maxChoices;
      if (limit === undefined || snapshot.multi[index] !== true) return;
      const letters = choiceLetters(snapshot.choices[index] ?? "");
      if (letters.length <= limit) return;
      if (!changed) { choices = { ...snapshot.choices }; changed = true; }
      choices[index] = letters.slice(0, limit).join(",");
      limitNotices[index] = "trimmed";
      markQuestionEdited(agentId, snapshot.at, index);
    });
    if (!changed) return snapshot;
    return { ...snapshot, choices, limitNotices };
  }, at);
}

export function openCustom(agentId: string, questionIndex: number, at?: number): void {
  update(agentId, snapshot => {
    if (isCardLocked(snapshot) || !snapshot.set.questions[questionIndex]) return snapshot;
    if (snapshot.customOpen[questionIndex] && snapshot.choices[questionIndex] === undefined && snapshot.customConfirmed[questionIndex] === undefined) return snapshot;
    // Opening the written answer clears the tick or confirmed text; a late draft must
    // not reselect the old option behind the open input.
    return clearQuestion(snapshot, agentId, questionIndex, { customOpen: { ...snapshot.customOpen, [questionIndex]: true } });
  }, at);
}

export function setCustomDraft(agentId: string, questionIndex: number, text: string, at?: number): void {
  update(agentId, snapshot => {
    if (isCardLocked(snapshot) || !snapshot.set.questions[questionIndex] || snapshot.customDrafts[questionIndex] === text) return snapshot;
    const customDrafts = { ...snapshot.customDrafts, [questionIndex]: text };
    if (snapshot.customConfirmed[questionIndex] === undefined || snapshot.customConfirmed[questionIndex] === text) return { ...snapshot, customDrafts };
    // Editing a confirmed written answer removes that answer; a late draft must not
    // restore the old confirmation or its letter.
    return clearQuestion({ ...snapshot, customDrafts }, agentId, questionIndex);
  }, at);
}

export function confirmCustom(agentId: string, questionIndex: number, at?: number): "confirmed" | "blank" | "ignored" {
  let result: "confirmed" | "blank" | "ignored" = "ignored";
  update(agentId, snapshot => {
    const question = snapshot.set.questions[questionIndex];
    if (isCardLocked(snapshot) || !question) return snapshot;
    const draft = snapshot.customDrafts[questionIndex] ?? "";
    if (!draft.trim()) {
      result = "blank";
      if (snapshot.customConfirmed[questionIndex] === undefined) return snapshot;
      // Leaving a confirmed written answer blank is the same edit as clearing it: the
      // synthetic letter goes too, and a late draft must not paint it back.
      return clearQuestion(snapshot, agentId, questionIndex);
    }
    result = "confirmed";
    markQuestionEdited(agentId, snapshot.at, questionIndex);
    const wasAnswered = snapshot.choices[questionIndex] !== undefined;
    const choices = { ...snapshot.choices, [questionIndex]: customAnswerLetter(question) };
    const count = snapshot.set.questions.length;
    const next = Array.from({ length: count }, (_, offset) => (questionIndex + 1 + offset) % count)
      .find(i => choices[i] === undefined) ?? -1;
    return { ...snapshot, invalidDraft: false, choices, customConfirmed: { ...snapshot.customConfirmed, [questionIndex]: draft }, customOpen: { ...snapshot.customOpen, [questionIndex]: true }, activeQuestion: wasAnswered || next < 0 ? snapshot.activeQuestion : next, limitNotices: withoutLimitNotice(snapshot, questionIndex) };
  }, at);
  return result;
}

export function customLetterFor(agentId: string, questionIndex: number, at?: number): string | null {
  const question = sessionForOperation(agentId, at)?.set.questions[questionIndex];
  return question ? customAnswerLetter(question) : null;
}

export function clearChoice(agentId: string, questionIndex: number, at?: number): void {
  update(agentId, snapshot => {
    if (isCardLocked(snapshot) || (snapshot.choices[questionIndex] === undefined && snapshot.customConfirmed[questionIndex] === undefined)) return snapshot;
    // A confirmed written answer leaves its text in the field. Close it so the question is
    // unanswered again and Send cannot carry the old draft; the text stays for editing.
    return clearQuestion(snapshot, agentId, questionIndex, { customOpen: { ...snapshot.customOpen, [questionIndex]: false } });
  }, at);
}

export function setNote(agentId: string, questionIndex: number, note: string, at?: number): void {
  update(agentId, snapshot => {
    // The input keeps what the reader types, half-finished brackets and a trailing space
    // included. `normalizeNote` runs when the note leaves the card (message and draft).
    if (isCardLocked(snapshot) || !snapshot.set.questions[questionIndex] || (snapshot.notes[questionIndex] ?? "") === note) return snapshot;
    const notes = { ...snapshot.notes };
    if (note) notes[questionIndex] = note; else delete notes[questionIndex];
    markNoteEdited(agentId, snapshot.at, questionIndex);
    return { ...snapshot, notes };
  }, at);
}

export function setActiveQuestion(agentId: string, questionIndex: number, at?: number): void {
  update(agentId, snapshot => {
    if (isCardLocked(snapshot) || !Number.isInteger(questionIndex) || !snapshot.set.questions[questionIndex] || snapshot.activeQuestion === questionIndex) return snapshot;
    return { ...snapshot, activeQuestion: questionIndex };
  }, at);
}

export function moveCursor(agentId: string, questionIndex: number, delta: number, at?: number): void {
  update(agentId, snapshot => {
    const question = snapshot.set.questions[questionIndex];
    const current = snapshot.cursor[questionIndex];
    if (isCardLocked(snapshot) || !question || current === undefined || !Number.isInteger(delta)) return snapshot;
    const next = Math.max(0, Math.min(question.options.length - 1, current + delta));
    if (next === current) return snapshot;
    const cursor = snapshot.cursor.slice();
    cursor[questionIndex] = next;
    return { ...snapshot, cursor };
  }, at);
}

export function retireOptionSession(agentId: string, at = replies.get(agentId)): void {
  if (at === undefined) return;
  forgetCardSend(agentId, at);
  if (snapshots.get(agentId)?.delete(at)) notify();
}

export function dismiss(agentId: string, at?: number): void {
  const session = sessionForOperation(agentId, at);
  if (!session || session.postSend || isCardLocked(session)) return;
  takeSendHold(agentId, session.at);
  pendingDraftReads.delete(answerDraftKey(agentId, session.at));
  clearedDraftChoices.delete(answerDraftKey(agentId, session.at));
  editedMultiSwitches.delete(answerDraftKey(agentId, session.at));
  editedNotes.delete(answerDraftKey(agentId, session.at));
  unsavedDrafts.delete(answerDraftKey(agentId, session.at));
  retireOptionSession(agentId, session.at);
  void saveDismissedOptionReply(agentId, session.at);
}

/** The answers a partial send would carry, validated once for the count, the note and the payload. */
function partialAnswers(snapshot: OptionSession): Record<number, PartialAnswerChoice> {
  const answers: Record<number, PartialAnswerChoice> = {};
  snapshot.set.questions.forEach((question, index) => {
    const letter = snapshot.choices[index];
    if (letter === undefined) return;
    const content = snapshot.customConfirmed[index];
    if (content !== undefined) {
      const last = question.options[question.options.length - 1];
      if (!last || letter !== String.fromCharCode(last.letter.charCodeAt(0) + 1) || !content.trim()) return;
      answers[index] = { letter, content };
      return;
    }
    const letters = choiceLetters(letter);
    if (!letters.length || letters.some(candidate => !question.options.some(option => option.letter === candidate))) return;
    const sentLetter = letters.length > 1 && snapshot.multi[index] !== true ? letters[0]! : letters.join(",");
    const note = normalizeNote(snapshot.notes[index] ?? "");
    answers[index] = { letter: sentLetter, ...(note ? { note } : {}) };
  });
  return answers;
}

/** Choices a send may freeze: the same validated answers the count and the message use. */
function validatedChoices(snapshot: OptionSession): Record<number, string> {
  return Object.fromEntries(Object.entries(partialAnswers(snapshot)).map(([index, choice]) => [Number(index), choice.letter]));
}

export function missingQuestion(agentId: string, at?: number): number | null {
  const snapshot = sessionForOperation(agentId, at);
  if (!snapshot) return null;
  const answers = partialAnswers(snapshot);
  const index = snapshot.set.questions.findIndex((_, i) => answers[i] === undefined);
  return index < 0 ? null : index;
}

/** How many questions a partial send would carry, from the same validated answers. */
export function answeredQuestionCount(agentId: string, at?: number): number {
  const snapshot = sessionForOperation(agentId, at);
  return snapshot ? Object.keys(partialAnswers(snapshot)).length : 0;
}

/** Question numbers a partial send would leave off, from the same validated answers. */
export function unansweredQuestionNumbers(agentId: string, at?: number): number[] {
  const snapshot = sessionForOperation(agentId, at);
  if (!snapshot) return [];
  const answers = partialAnswers(snapshot);
  return snapshot.set.questions.map((_, index) => index).filter(index => answers[index] === undefined).map(index => questionNumber(snapshot.set, index));
}

function sessionAnswer(snapshot: OptionSession): ReturnType<typeof formatCustomAnswers> {
  const choices: Record<number, ConfirmedOptionAnswer> = {};
  snapshot.set.questions.forEach((_, index) => {
    const letter = snapshot.choices[index];
    const content = snapshot.customConfirmed[index];
    if (letter !== undefined) choices[index] = content !== undefined
      ? { kind: "custom", letter, content }
      : { kind: "option", letter, note: normalizeNote(snapshot.notes[index] ?? "") || undefined };
  });
  return formatCustomAnswers(snapshot.set, choices);
}

function sessionAnswerText(snapshot: OptionSession): string | null {
  return sessionAnswer(snapshot)?.message ?? null;
}

export function answerText(agentId: string, at?: number): string | null {
  const snapshot = sessionForOperation(agentId, at);
  return snapshot ? sessionAnswerText(snapshot) : null;
}

export function answerIndex(agentId: string, at?: number): string | null {
  const snapshot = sessionForOperation(agentId, at);
  return snapshot ? sessionAnswer(snapshot)?.index ?? null : null;
}

/** The still-open custom input: Send confirms it on the way out, so the review must name it. */
export interface PendingAnswerDraft {
  index: number;
  letter: string;
  text: string;
}

/** What each send action would carry right now. Empty when that action cannot leave. */
export interface SendReview {
  /** Segments the whole-card Send would carry; empty while any question is unanswered. */
  send: string[];
  /** Segments the secondary "send answered" action would carry; empty when it is unavailable. */
  partial: string[];
  /** Both actions are available and their messages differ, so both lines must be shown. */
  differs: boolean;
}

function reviewSegmentsFor(snapshot: OptionSession, answers: Record<number, PartialAnswerChoice>): string[] {
  const segments: string[] = [];
  snapshot.set.questions.forEach((question, index) => {
    const answer = answers[index];
    if (!answer) return;
    const number = questionNumber(snapshot.set, index);
    if (answer.content !== undefined) {
      // Keep the body exactly as the message carries it: the collapsed state builds its
      // own one-line summary, so expanding can restore line breaks and indentation.
      if (!answer.content.trim()) return;
      segments.push(`Q${number} ${answer.letter} ${answer.content}`);
      return;
    }
    const letters = choiceLetters(answer.letter);
    const texts = letters.map(letter => question.options.find(option => option.letter === letter)?.text ?? "").filter(Boolean);
    // Same whitespace rule as the message's note suffix: fold line breaks, trim the ends,
    // keep repeated spaces, and never show the protocol's backslash escapes.
    const note = answer.note?.replace(/\r\n|\r|\n/g, " ").trim();
    segments.push(`Q${number} ${letters.join(",")} ${texts.join(", ")}${note ? ` (${note})` : ""}`.trimEnd());
  });
  return segments;
}

/**
 * The answers each send action would carry, one `Q2 B option text` segment per question.
 *
 * Both lists are built from the same validated answers as the message: `partialAnswers` for
 * the secondary action and `sessionAnswer` (the whole-card formatter) for Send. A draft is
 * only previewed for Send when confirming it would make the whole card sendable; it never
 * enters the partial list, because that action leaves without it. During the countdown and
 * the send itself the segments frozen at Send time are returned, so a live input can never
 * change what the preview claims is leaving.
 */
export function sendReview(agentId: string, at?: number, draft?: PendingAnswerDraft): SendReview {
  const snapshot = sessionForOperation(agentId, at);
  if (!snapshot) return { send: [], partial: [], differs: false };
  // A frozen send reads only the snapshot stored with its message. Older drafts carry
  // the message but no review, and the live card may hold answers that message never
  // had; showing them would claim the wrong content is on its way.
  const frozenState = snapshot.holdUntil !== null || snapshot.sendState === "holding"
    || snapshot.sendState === "sending" || snapshot.sendState === "queued";
  if (frozenState) {
    if (!snapshot.sentReview) return { send: [], partial: [], differs: false };
    const send = snapshot.sentReview.kind === "send" ? snapshot.sentReview.segments : [];
    const partial = snapshot.sentReview.kind === "partial" ? snapshot.sentReview.segments : [];
    return { send, partial, differs: false };
  }
  const answered = partialAnswers(snapshot);
  const partialText = formatPartialAnswers(snapshot.set, answered);
  const partial = partialText.trim() ? reviewSegmentsFor(snapshot, answered) : [];
  const withDraft = !frozenState && draft && draft.text.trim() && snapshot.customConfirmed[draft.index] === undefined
    ? {
        ...snapshot,
        choices: { ...snapshot.choices, [draft.index]: draft.letter },
        customConfirmed: { ...snapshot.customConfirmed, [draft.index]: draft.text },
      }
    : snapshot;
  // The whole-card formatter is the only gate: it rejects a missing or invalid answer, so
  // the review cannot promise a message Send refuses.
  const sendable = sessionAnswer(withDraft) !== null;
  const send = sendable ? reviewSegmentsFor(withDraft, partialAnswers(withDraft)) : [];
  return {
    send,
    partial,
    differs: send.length > 0 && partial.length > 0 && send.join("\u0000") !== partial.join("\u0000"),
  };
}

/** Release only this registration, never a newer contribution's sender. */
export function setOptionSender(next: Sender | null, registerOutcome: OutcomeRegistration = false, agent?: (id: string) => PaseoAgentHandle): () => boolean {
  const owner = next ? { send: next, registerOutcome, agent } : null;
  composerAgents.clear();
  composerStatuses.clear();
  archivedConversations.clear();
  sender = owner;
  if (agent) for (const [id, sessions] of snapshots) {
    for (const [at, session] of sessions) {
      if (session.sendState === "queued") resumeQueuedAnswer(id, at, composerQueueAgent(id));
    }
  }
  return () => {
    if (!owner || sender !== owner) return false;
    sender = null;
    composerAgents.clear();
    composerStatuses.clear();
    archivedConversations.clear();
    return true;
  };
}

/** Five seconds between pressing Send and the message leaving for the chat. */
export const SEND_HOLD_MS = 5000;

/** A queue dispatch performs its own fresh check and is already bound to one card. */
export type GuardedOptionSender = (text: string, queueAnswer: (handle: PaseoAgentHandle) => Promise<void>, retryMessageId?: string) => Promise<void>;

interface SendHold {
  timer: ReturnType<typeof setTimeout>;
  deadline: number;
  /** The answer as it was when Send was pressed; later edits or messages cannot change it. */
  text: string;
  /** The review segments frozen with that same answer. */
  review: { kind: "send" | "partial"; segments: string[] };
  guardedSend?: GuardedOptionSender;
}

const sendHolds = new Map<string, SendHold>();
const sendHoldKey = (agentId: string, at: number) => `${agentId}\u0000${at}`;

/** How long a live or restored in-flight send may wait for its timeline message. */
const SEND_CONFIRM_TIMEOUT_MS = 15_000;
let sendConfirmTimeoutMs = SEND_CONFIRM_TIMEOUT_MS;

/** Test-only: shorten the confirmation window without waiting fifteen seconds. */
export function __setRestoredSendTimeoutForTests(ms: number): void {
  sendConfirmTimeoutMs = Math.max(0, ms);
}
export const __setSendCheckTimeoutForTests = __setRestoredSendTimeoutForTests;
/** A short window after the deadline so a same answer typed at the last instant is not doubled. */
const SEND_DUPLICATE_GRACE_MS = 100;

const sendChains = new Map<string, Promise<void>>();
/** The attempt that owns the current per-agent chain, so an old release cannot drop a new one. */
const sendChainTokens = new Map<string, number>();
let sendAttemptSeq = 0;
/** One agent-level send gate per attempt; value is the attempt token. */
const sendGates = new Map<string, number>();
const sendGraceWaits = new Map<string, { timer: ReturnType<typeof setTimeout>; finish(proceed: boolean): void }>();
/** Both the live send window and the restored-send check use this one timer per card. */
const sendCheckTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearSendCheckTimer(agentId: string, at: number): void {
  const key = sendHoldKey(agentId, at);
  const timer = sendCheckTimers.get(key);
  if (!timer) return;
  clearTimeout(timer);
  sendCheckTimers.delete(key);
}

function queueSend(agentId: string, task: () => Promise<void>, token?: number): Promise<void> {
  const previous = sendChains.get(agentId);
  // An idle conversation starts its send in the same turn, so the old-card tests and
  // the UI see `sending` and the sender call immediately; a busy one waits its turn.
  const run = previous ? previous.catch(() => {}).then(task) : task();
  sendChains.set(agentId, run);
  if (token !== undefined) sendChainTokens.set(agentId, token);
  void run.finally(() => {
    if (sendChains.get(agentId) !== run) return;
    sendChains.delete(agentId);
    if (token !== undefined && sendChainTokens.get(agentId) === token) sendChainTokens.delete(agentId);
  });
  return run;
}

function takeSendHold(agentId: string, at: number): SendHold | null {
  const key = sendHoldKey(agentId, at);
  const entry = sendHolds.get(key);
  if (!entry) return null;
  clearTimeout(entry.timer);
  sendHolds.delete(key);
  return entry;
}

function waitForDuplicateWindow(key: string, ms: number): Promise<boolean> {
  return new Promise(resolve => {
    const entry = {
      timer: setTimeout(() => { sendGraceWaits.delete(key); resolve(true); }, ms),
      finish: (proceed: boolean) => { clearTimeout(entry.timer); sendGraceWaits.delete(key); resolve(proceed); },
    };
    (entry.timer as unknown as { unref?: () => void }).unref?.();
    sendGraceWaits.set(key, entry);
  });
}

/**
 * Drop every countdown timer at client teardown. A plugin reload must not leave
 * a timer that could fire after the next client wires a sender; the persisted
 * draft keeps the choices and the interruption notice for the restored card.
 */
export function abortSendHolds(): void {
  for (const key of queueWatches.keys()) stopQueueWatch(key);
  for (const entry of sendHolds.values()) clearTimeout(entry.timer);
  sendHolds.clear();
  cardSendOwners.clear();
  dispatchedCardSends.clear();
  for (const entry of sendGraceWaits.values()) entry.finish(false);
  sendGraceWaits.clear();
  for (const timer of sendCheckTimers.values()) clearTimeout(timer);
  sendCheckTimers.clear();
  for (const [agentId, sessions] of snapshots) {
    for (const [at, session] of sessions) {
      if (session.postSend) {
        sessions.set(at, session.postSend.original);
        notify();
        continue;
      }
      if (session.holdUntil === null && !(session.sendState === "sending" && session.sending)) continue;
      const next: OptionSession = session.sendState === "sending"
        ? { ...session, sending: false, sendState: "sending", restoredSendCheck: true, liveSendCheck: undefined, releasedSendToken: undefined, lateSendNotice: undefined, interruptedSend: false, sendUnconfirmed: false }
        : { ...session, holdUntil: null, sending: false, sendState: "idle", liveSendCheck: undefined, releasedSendToken: undefined, lateSendNotice: undefined, interruptedSend: true, sendUnconfirmed: false, sentReview: undefined };
      sessions.set(at, next);
      if (next.sendState === "sending" && next.restoredSendCheck) scheduleRestoredSendCheck(agentId, at);
      notify();
    }
  }
}

function replaceSession(agentId: string, at: number, change: (session: OptionSession) => OptionSession): void {
  const session = getOptionSessionAt(agentId, at);
  if (!session) return;
  snapshots.get(agentId)?.set(at, change(session));
  notify();
}

/**
 * A frozen snapshot still names what the card holds. When the reader has since changed a
 * question it names, a same-text row is a different answer, not this snapshot landing.
 */
function snapshotSelectionHeld(session: OptionSession): boolean {
  if (!session.sentChoices) return false;
  return Object.entries(session.sentChoices).every(([index, letter]) => session.choices[Number(index)] === letter);
}

/** Remember which card a credentialed timeline message names; rows without an ID have no owner. */
function rememberCardSendOwner(agentId: string, time: number, messageId: string | undefined): void {
  const owner = messageId ? answerCardTime(messageId) : undefined;
  if (owner === undefined || !Number.isFinite(time)) return;
  let owners = cardSendOwners.get(agentId);
  if (!owners) cardSendOwners.set(agentId, owners = new Map());
  owners.set(time, owner);
}

function cardSendOwner(agentId: string, time: number): number | undefined {
  return cardSendOwners.get(agentId)?.get(time);
}

function messageSentByOtherCard(agentId: string, time: number, at: number): boolean {
  const owner = cardSendOwner(agentId, time);
  return owner !== undefined && owner !== at;
}

function markCardSendDispatched(agentId: string, at: number): void {
  dispatchedCardSends.add(sendHoldKey(agentId, at));
}

function cardSendDispatched(agentId: string, at: number): boolean {
  return dispatchedCardSends.has(sendHoldKey(agentId, at));
}

/** Forget both tracking rows for one card when it ends; nothing old may name it later. */
function forgetCardSend(agentId: string, at: number): void {
  const owners = cardSendOwners.get(agentId);
  if (owners) {
    for (const [time, owner] of [...owners]) if (owner === at) owners.delete(time);
    if (!owners.size) cardSendOwners.delete(agentId);
  }
  dispatchedCardSends.delete(sendHoldKey(agentId, at));
}

/** Test-only: how many owner rows and dispatched markers this conversation still holds. */
export function __cardSendTrackingForTests(agentId: string): { owners: number; dispatched: number } {
  let dispatched = 0;
  const prefix = `${agentId}\u0000`;
  for (const key of dispatchedCardSends) if (key.startsWith(prefix)) dispatched += 1;
  return { owners: cardSendOwners.get(agentId)?.size ?? 0, dispatched };
}

function findAnswerMessage(agentId: string, at: number, text: string, baseline?: { seq?: number; epoch?: string }): { time: number; text: string; delivery?: { seq: number; epoch: string } } | null {
  const strict = baseline !== undefined && typeof baseline.seq === "number" && Number.isFinite(baseline.seq) && !!baseline.epoch;
  const metas = messageMeta.get(agentId);
  const found = [...(messages.get(agentId) ?? [])]
    .filter(([time, value]) => {
      if (time <= at || value !== text) return false;
      if (messageSentByOtherCard(agentId, time, at)) return false;
      if (!strict) return true;
      const meta = metas?.get(time);
      // A row the feed did not number predates the sequence (or the host has none): keep
      // the old time rule for it. A numbered row must be newer than the send baseline.
      if (!meta) return true;
      return meta.epoch === baseline!.epoch && Number.isFinite(meta.seq) && meta.seq > baseline!.seq!;
    })
    .sort(([a], [b]) => a - b)[0];
  return found ? { time: found[0], text: found[1], delivery: messageMeta.get(agentId)?.get(found[0]) } : null;
}

/**
 * A replayed row keeps its old number even when its time was restamped. A card that
 * recorded a send baseline may not adopt a row numbered at or before it.
 */
function messageIsAfterSendBaseline(agentId: string, time: number, session: OptionSession): boolean {
  if (session.sendBaselineSeq === undefined || !session.sendBaselineEpoch) return true;
  const meta = messageMeta.get(agentId)?.get(time);
  if (!meta) return true; // a synthetic or pre-number row keeps the old rule
  return meta.epoch === session.sendBaselineEpoch && Number.isFinite(meta.seq) && meta.seq > session.sendBaselineSeq;
}

/** A live feed may have seen a response while the queue's latest-page request was in flight. */
export function hasObservedHumanResponse(agentId: string, at: number): boolean {
  const observed = messages.get(agentId);
  if (!observed) return false;
  for (const [time, text] of observed) {
    if (time > at && classifyUserMessage(text).kind === "human") return true;
  }
  return false;
}

function sentSession(agentId: string, session: OptionSession, text: string, sentAt: number, answerAt: number | null = null, lateNotice = false): OptionSession {
  // The sent view keeps its own frozen notes; the session's ordinary `notes` stay the
  // editable draft and are never replaced by this read-only view.
  const sentNotes = session.sentNotes ?? notesFromFrozenText(session.set, text);
  return withAnswerOutcome(agentId, {
    ...session,
    choices: session.sentChoices ?? session.choices,
    ...(Object.keys(sentNotes).length ? { sentNotes } : {}),
    sending: false,
    readOnly: true,
    holdUntil: null,
    sendState: "sent",
    ...(session.sendState === "queued" ? { sentFromQueue: true as const } : {}),
    queueRetryMessageId: undefined,
    sentText: text,
    sentAt,
    sendBaselineSeq: undefined,
    sendBaselineEpoch: undefined,
    sentReview: undefined,
    restoredSendCheck: false,
    liveSendCheck: undefined,
    releasedSendToken: undefined,
    lateSendNotice: lateNotice ? true : undefined,
    lastConfirmedText: lateNotice ? text : undefined,
    duplicateSendWarningFor: undefined,
    guardedSend: undefined,
    hostQueue: undefined,
    withdrawing: undefined,
    withdrawFailed: undefined,
    ignoredAnswerTimes: undefined,
    interruptedSend: false,
    sendUnconfirmed: false,
    answeredText: text,
    answerAt,
    followupStatus: undefined,
    draftUnread: false,
    resumed: false,
    error: null,
  });
}

/**
 * The host row for this send. A row whose message id is this send is claimed even when
 * the send has no baseline. Any other row still needs a baseline, and a baseline keeps
 * only a later sequence in that epoch. Without a baseline, an earlier same-text row is
 * never copied.
 */
function changeDelivery(agentId: string, at: number, text: string, messageId: string, baseline?: { seq: number; epoch: string }, claimOwnIdWithoutBaseline = false): { seq: number; epoch: string } | undefined {
  const metas = messageMeta.get(agentId);
  const numbered = [...(messages.get(agentId) ?? [])].flatMap(([time, value]) => {
    if (time <= at || value !== text) return [];
    const meta = metas?.get(time);
    if (!meta || !hasHostDelivery({ deliverySeq: meta.seq, deliveryEpoch: meta.epoch })) return [];
    return [{ seq: meta.seq, epoch: meta.epoch, messageId: meta.messageId }];
  });
  const tagged = numbered.filter(row => row.messageId);
  const mine = tagged.filter(row => row.messageId === messageId);
  if (mine.length) {
    if (!baseline) return claimOwnIdWithoutBaseline ? mine.sort((left, right) => left.seq - right.seq).at(-1) : undefined;
    const later = mine.filter(row => row.epoch === baseline.epoch && row.seq > baseline.seq);
    return later.sort((left, right) => left.seq - right.seq).at(-1);
  }
  if (!baseline) return undefined;
  const pool = tagged.length ? [] : numbered.filter(row => !row.messageId);
  const later = pool.filter(row => row.epoch === baseline.epoch && row.seq > baseline.seq);
  return later.sort((left, right) => left.seq - right.seq).at(-1);
}

function observedDelivery(agentId: string, at: number, text: string): { seq: number; epoch: string } | undefined {
  const session = getOptionSessionAt(agentId, at);
  const change = session?.postSend?.change;
  const seq = session?.sendBaselineSeq ?? (change?.text === text ? change.claimSeq : undefined);
  const epoch = session?.sendBaselineEpoch ?? (change?.text === text ? change.claimEpoch : undefined);
  const messageId = change?.text === text ? change.messageId : "";
  return changeDelivery(agentId, at, text, messageId, seq !== undefined && epoch ? { seq, epoch } : undefined);
}

function confirmedAnswerChange(change: NonNullable<OptionSession["postSend"]>["change"], delivery: { seq: number; epoch: string } | undefined, _previous: ConfirmedAnswerChange | undefined): ConfirmedAnswerChange {
  if (delivery && hasHostDelivery({ deliverySeq: delivery.seq, deliveryEpoch: delivery.epoch })) {
    return { ...change!, deliverySeq: delivery.seq, deliveryEpoch: delivery.epoch };
  }
  return { ...change! };
}

function rememberConfirmedChange(agentId: string, at: number, change: NonNullable<OptionSession["postSend"]>["change"], delivery?: { seq: number; epoch: string }): void {
  const current = getOptionSessionAt(agentId, at);
  const followup = current?.postSend;
  if (!current || !followup || !change) return;
  let confirmedChange = withChangeOrder(confirmedAnswerChange(change, delivery, followup.original.confirmedChange), followup.original.confirmedChange);
  const seq = change.claimSeq;
  const epoch = change.claimEpoch;
  if (!hasHostDelivery(confirmedChange) && seq !== undefined && epoch) {
    confirmedChange = { ...confirmedChange, claimSeq: seq, claimEpoch: epoch };
  }
  const original = { ...followup.original, confirmedChange, pendingChange: undefined, dropPendingMessageId: change.messageId };
  replaceSession(agentId, at, session => session.postSend ? { ...session, postSend: { ...session.postSend, original } } : session);
  persistDraft(agentId, original, true);
}

/** Use the same host preference for a dismissed intro and a completed send. */
export function markCardIntroSeen(): void {
  if (getEnhancerPreferences().cardIntroSeen === false) void updateEnhancerPreferences({ cardIntroSeen: true });
}

/** The card's own send is confirmed: the snapshot is frozen as the recorded answer. */
function settleSent(agentId: string, at: number, text: string, sentAt = Date.now(), answerAt: number | null = null, lateNotice = false, delivery?: { seq: number; epoch: string }): void {
  const current = getOptionSessionAt(agentId, at);
  clearSendCheckTimer(agentId, at);
  dispatchedCardSends.delete(sendHoldKey(agentId, at));
  if (!current) return;
  if (current.postSend) {
    const { original, change } = current.postSend;
    if (change?.text === text) {
      let confirmedChange = withChangeOrder(confirmedAnswerChange(change, delivery, original.confirmedChange), original.confirmedChange);
      const seq = current.sendBaselineSeq ?? change.claimSeq;
      const epoch = current.sendBaselineEpoch ?? change.claimEpoch;
      if (!hasHostDelivery(confirmedChange) && seq !== undefined && epoch) {
        confirmedChange = { ...confirmedChange, claimSeq: seq, claimEpoch: epoch };
      }
      const settled = {
        ...original,
        confirmedChange,
        pendingChange: undefined,
        dropPendingMessageId: change.messageId,
        ...(!hasHostDelivery(confirmedChange) && seq !== undefined && epoch
          ? { sendBaselineSeq: seq, sendBaselineEpoch: epoch }
          : {}),
      };
      replaceSession(agentId, at, () => settled);
      persistDraft(agentId, settled, true);
    } else {
      replaceSession(agentId, at, () => original);
    }
    return;
  }
  const settled = sentSession(agentId, current, text, sentAt, answerAt, lateNotice);
  snapshots.get(agentId)!.set(at, settled);
  // An echo that arrived before the send call returned already announced this card.
  if (current.sendState !== "sent") notifyAnswerConfirmed(agentId, at);
  clearedDraftChoices.delete(answerDraftKey(agentId, at));
  editedMultiSwitches.delete(answerDraftKey(agentId, at));
  // Note edit stamps stay until the write that carries them lands: the sent record's
  // ordinary-notes merge must still see what this client changed.
  pendingDraftReads.delete(answerDraftKey(agentId, at));
  // The sent view shows the frozen notes, but the stored draft's ordinary notes are still
  // the editable draft that was on the card before the send (including notes on questions
  // this message did not carry). Persist that, with sentAnswer.notes frozen separately.
  persistDraft(agentId, { ...settled, notes: current.notes });
  publishAnswerState(agentId, settled);
  markCardIntroSeen();
  notify();
}

function setSendError(agentId: string, at: number, error: unknown): void {
  const session = getOptionSessionAt(agentId, at);
  clearSendCheckTimer(agentId, at);
  dispatchedCardSends.delete(sendHoldKey(agentId, at));
  // An echo can already have confirmed the send, or teardown may be checking it.
  if (!session?.sending) return;
  const { reason, kind } = describeSendError(error);
  replaceSession(agentId, at, current => ({
    ...current,
    sending: false,
    sendState: "idle",
    sentText: undefined,
    sentAt: undefined,
    sendBaselineSeq: undefined,
    sendBaselineEpoch: undefined,
    sentMessageId: undefined,
    sentOutcome: undefined,
    sentChoices: undefined, sentNotes: undefined,
    sentReview: undefined,
    restoredSendCheck: false,
    liveSendCheck: undefined,
    releasedSendToken: undefined,
    lateSendNotice: undefined,
    guardedSend: undefined,
    hostQueue: undefined,
    withdrawing: undefined,
    withdrawFailed: undefined,
    interruptedSend: false,
    sendUnconfirmed: false,
    error: reason,
    sendError: { kind },
  }));
  const current = getOptionSessionAt(agentId, at);
  if (current) persistDraft(agentId, current, true);
}

type QueueWatch = {
  handle: PaseoAgentHandle;
  messageId: string;
  revision: number;
  dispatching?: boolean;
  recoverAfterDispatch?: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
const queueWatches = new Map<string, QueueWatch>();
const QUEUE_POLL_MS = 2_000;
const QUEUE_RECHECK_MS = 10_000;
// 20 bounded host pages (200 rows / 512 KiB each since Paseo 0.23.0) cover up to 4,000
// rows or about 10 MiB of rows written after the send baseline: enough for a send's echo.
const QUEUED_ANSWER_PAGE_CAP = 20;

function stopQueueWatch(key: string): void {
  clearTimeout(queueWatches.get(key)?.timer);
  queueWatches.delete(key);
}

function watchMatches(agentId: string, at: number, watch: QueueWatch): boolean {
  const card = getOptionSessionAt(agentId, at);
  return queueWatches.get(sendHoldKey(agentId, at)) === watch
    && card?.sendState === "queued" && card.sentMessageId === watch.messageId && !card.withdrawing;
}

/** A match proves delivery. Null means proven absent and undefined means not fully checked. */
async function queuedAnswerEcho(watch: QueueWatch, recover: boolean, isCurrent: () => boolean): Promise<{ answerAt: number | null; delivery?: { seq: number; epoch: string } } | null | undefined> {
  let request: PaseoAgentTimelineRefetchOptions = { direction: "tail", projection: "projected", wholeTurns: true };
  let tailWindow: { minSeq: number; maxSeq: number } | undefined;
  let complete = true;
  for (let n = 0; n < QUEUED_ANSWER_PAGE_CAP && isCurrent(); n++) {
    const page = await watch.handle.timeline.refetch(request);
    if (!page || page.agentId !== watch.handle.id || page.error || page.gap || page.staleCursor) return undefined;
    const echo = page.entries.find(({ item }) => item.type === "user_message"
      && (item.clientMessageId === watch.messageId || item.messageId === watch.messageId));
    if (echo) {
      const at = Date.parse(echo.timestamp);
      const seq = typeof echo.seqStart === "number" && Number.isFinite(echo.seqStart) ? echo.seqStart : typeof echo.seqEnd === "number" && Number.isFinite(echo.seqEnd) ? echo.seqEnd : undefined;
      return { answerAt: Number.isFinite(at) ? at : null, ...(seq !== undefined && page.epoch ? { delivery: { seq, epoch: page.epoch } } : {}) };
    }
    if (!recover) return undefined;
    const from = request.cursor;
    if (from) {
      // A before page normally has newer rows. Its coverage must end just before
      // the previous page starts, without any overlap or change in the window.
      const end = page.endCursor;
      if (!end || end.epoch !== from.epoch || end.seq !== from.seq - 1
        || page.entries.some(entry => entry.seqEnd >= from.seq)
        || (tailWindow && page.window
          && (page.window.minSeq !== tailWindow.minSeq || page.window.maxSeq !== tailWindow.maxSeq))) complete = false;
    } else {
      tailWindow = page.window;
      if (page.hasNewer) complete = false;
    }
    if (page.hasOlder === false) return complete ? null : undefined;
    const cursor = page.startCursor;
    if (page.hasOlder !== true || !cursor || !Number.isFinite(cursor.seq)) return undefined;
    if (from && (cursor.epoch !== from.epoch || cursor.seq >= from.seq)) return undefined;
    request = { ...request, direction: "before", cursor };
  }
  return undefined;
}

async function readQueuedAnswer(agentId: string, at: number, watch: QueueWatch, firstRead = false, recover = false): Promise<void> {
  if (!watchMatches(agentId, at, watch)) return;
  clearTimeout(watch.timer);
  const revision = ++watch.revision;
  const isCurrent = () => watch.revision === revision && watchMatches(agentId, at, watch);
  let found: boolean | undefined;
  try {
    const state = await answerQueueHandle(watch.handle)?.list({ timeout: QUEUE_READ_TIMEOUT_MS });
    found = state?.items.some(item => ((item as { messageId?: string }).messageId ?? item.id) === watch.messageId);
  } catch { /* An unavailable read is not an empty queue. */ }
  if (!isCurrent()) return;
  const card = getOptionSessionAt(agentId, at)!;
  const hostQueue = found ? "confirmed" : "unconfirmed";
  if (card.hostQueue !== hostQueue) replaceSession(agentId, at, current => ({ ...current, hostQueue }));
  if ((recover || (!firstRead && !found)) && card.sentText !== undefined) {
    const echo = await queuedAnswerEcho(watch, recover, isCurrent).catch(() => undefined);
    if (!isCurrent()) return;
    if (echo) {
      stopQueueWatch(sendHoldKey(agentId, at));
      settleSent(agentId, at, card.sentText, echo.answerAt ?? card.sentAt, echo.answerAt, false, echo.delivery);
      return;
    }
    if (recover && found === false && echo === null) {
      stopQueueWatch(sendHoldKey(agentId, at));
      const next: OptionSession = {
        ...getOptionSessionAt(agentId, at)!,
        sendState: "idle", hostQueue: undefined, withdrawFailed: undefined,
        sentText: undefined, sentAt: undefined, sentChoices: undefined, sentNotes: undefined, sentMessageId: undefined,
        sentReview: undefined,
        guardedSend: undefined, restoredSendCheck: false, interruptedSend: false, sendUnconfirmed: true,
        queueRetryMessageId: watch.messageId,
        ignoredAnswerTimes: [...(messages.get(agentId)?.keys() ?? [])].filter(time => time > at),
      };
      snapshots.get(agentId)!.set(at, next);
      persistDraft(agentId, next, true);
      notify();
      return;
    }
  }
  if (!isCurrent()) return;
  watch.timer = setTimeout(() => { void readQueuedAnswer(agentId, at, watch); }, firstRead || found ? QUEUE_POLL_MS : QUEUE_RECHECK_MS);
  (watch.timer as unknown as { unref?: () => void }).unref?.();
}

export function resumeQueuedAnswer(agentId: string, at: number, handle: PaseoAgentHandle | null): void {
  const card = getOptionSessionAt(agentId, at);
  const key = sendHoldKey(agentId, at);
  if (card?.sendState !== "queued" || !card.sentMessageId || !handle || !answerQueueHandle(handle) || queueWatches.has(key)) return;
  const watch = { handle, messageId: card.sentMessageId, revision: 0 };
  queueWatches.set(key, watch);
  void readQueuedAnswer(agentId, at, watch);
}

/** Reopening a card or ending a turn can resolve an inconclusive queue read. */
export function recheckUnconfirmedQueuedAnswer(agentId: string, at: number): void {
  const card = getOptionSessionAt(agentId, at);
  // The last confirmed queue entry may already have drained at turn end.
  if (card?.sendState !== "queued" || !card.sentMessageId) return;
  const key = sendHoldKey(agentId, at);
  let watch = queueWatches.get(key);
  if (!watch) {
    let handle: PaseoAgentHandle | undefined;
    try { handle = sender?.agent?.(agentId); } catch { return; }
    if (handle?.id !== agentId) return;
    watch = { handle, messageId: card.sentMessageId, revision: 0 };
    queueWatches.set(key, watch);
  }
  if (watch.dispatching) {
    watch.recoverAfterDispatch = true;
    return;
  }
  void readQueuedAnswer(agentId, at, watch, false, true);
}

async function dispatchQueuedAnswer(agentId: string, at: number, text: string, handle: PaseoAgentHandle, messageId: string): Promise<void> {
  const card = getOptionSessionAt(agentId, at);
  if (!card?.sending) return;
  const key = sendHoldKey(agentId, at);
  const watch: QueueWatch = { handle, messageId, revision: 0, dispatching: true };
  queueWatches.set(key, watch);
  const queued: OptionSession = { ...card, sending: false, sendState: "queued", sentMessageId: messageId, hostQueue: "checking" };
  snapshots.get(agentId)!.set(at, queued);
  persistDraft(agentId, queued, true);
  notify();
  try {
    markCardSendDispatched(agentId, at);
    await handle.send(text, { messageId, activeTurnBehavior: "queue" });
  } catch (error) {
    if (!watchMatches(agentId, at, watch)) return;
    const unsupported = isUnsupportedQueueError(error);
    if (unsupported) markQueueUnsupported(handle);
    if (unsupported || describeSendError(error).kind !== "unconfirmed") {
      stopQueueWatch(key);
      replaceSession(agentId, at, current => ({ ...current, sendState: "sending", sending: true }));
      setSendError(agentId, at, unsupported ? new AnswerNotDispatchedError("The host cannot queue human messages") : error);
      return;
    }
    // The request may have reached the host even though its acknowledgement did not.
  }
  watch.dispatching = false;
  await readQueuedAnswer(agentId, at, watch, true, watch.recoverAfterDispatch);
}

export async function withdrawQueuedAnswer(agentId: string, at: number): Promise<void> {
  const key = sendHoldKey(agentId, at);
  const watch = queueWatches.get(key);
  const card = getOptionSessionAt(agentId, at);
  if (!watch || card?.hostQueue !== "confirmed" || !watchMatches(agentId, at, watch)) return;
  watch.revision++;
  clearTimeout(watch.timer);
  replaceSession(agentId, at, current => ({ ...current, withdrawing: true, withdrawFailed: false }));
  let withdrawn = false;
  try { withdrawn = (await answerQueueHandle(watch.handle)!.withdraw(watch.messageId, { timeout: QUEUE_READ_TIMEOUT_MS })).withdrawn; }
  catch { /* Keep the draft locked if the host cannot prove that Undo worked. */ }
  if (queueWatches.get(key) !== watch) return;
  const current = getOptionSessionAt(agentId, at);
  if (!current || current.sentMessageId !== watch.messageId) return;
  if (!withdrawn) {
    replaceSession(agentId, at, snapshot => ({ ...snapshot, withdrawing: false, withdrawFailed: true }));
    await readQueuedAnswer(agentId, at, watch);
    return;
  }
  stopQueueWatch(key);
  const ignored = [...(messages.get(agentId)?.keys() ?? [])].filter(time => time > at);
  const next: OptionSession = {
    ...current, sendState: "undone", hostQueue: undefined, withdrawing: undefined, withdrawFailed: undefined,
    sentText: undefined, sentAt: undefined, sendBaselineSeq: undefined, sendBaselineEpoch: undefined, sentMessageId: undefined, sentChoices: undefined, sentNotes: undefined, guardedSend: undefined,
    sentReview: undefined,
    interruptedSend: false, sendUnconfirmed: false, ignoredAnswerTimes: ignored, queueRetryMessageId: undefined,
    ...(current.postSend ? { postSend: { ...current.postSend, attempt: undefined } } : {}),
  };
  snapshots.get(agentId)!.set(at, next);
  persistDraft(agentId, next, true);
  notify();
}

/** Capture the newest host number the client has read; the send's echo must come after it. */
function captureSendBaseline(agentId: string, at: number): boolean {
  const known = timelineWindows.get(agentId);
  const session = getOptionSessionAt(agentId, at);
  if (!session || !session.sending || !known) return false;
  if (session.sendBaselineSeq === known.seq && session.sendBaselineEpoch === known.epoch) return false;
  snapshots.get(agentId)?.set(at, { ...session, sendBaselineSeq: known.seq, sendBaselineEpoch: known.epoch });
  return true;
}

/** Move a card into `sending` and persist the snapshot before the host call can race a reload. */
function markSending(agentId: string, at: number, text: string, guardedSend?: GuardedOptionSender, review?: { kind: "send" | "partial"; segments: string[] }, token?: number): void {
  const now = Date.now();
  clearSendCheckTimer(agentId, at);
  dispatchedCardSends.delete(sendHoldKey(agentId, at));
  replaceSession(agentId, at, current => ({
    ...current,
    holdUntil: null,
    sending: true,
    sendState: "sending",
    sentText: text,
    sentAt: now,
    sendBaselineSeq: undefined,
    sendBaselineEpoch: undefined,
    sentMessageId: current.queueRetryMessageId,
    sentOutcome: undefined,
    sentChoices: validatedChoices(current),
    sentNotes: frozenNotes(current),
    sentReview: review,
    restoredSendCheck: false,
    liveSendCheck: undefined,
    releasedSendToken: undefined,
    lateSendNotice: undefined,
    duplicateSendWarningFor: undefined,
    sendToken: token ?? ++sendAttemptSeq,
    ...(guardedSend || current.queueRetryMessageId || composerQueueAgent(agentId) ? { guardedSend: true } : {}),
    interruptedSend: true,
    sendUnconfirmed: false,
    error: null,
  }));
  captureSendBaseline(agentId, at);
  const current = getOptionSessionAt(agentId, at);
  if (current) persistDraft(agentId, current, true);
}

async function runSend(agentId: string, at: number, text: string, guardedSend?: GuardedOptionSender): Promise<void> {
  // A queued task may have waited behind an earlier send while the plugin was unloaded.
  const current = getOptionSessionAt(agentId, at);
  const followup = current?.postSend;
  if ((guardedSend || followup) && !current?.sending) return;
  const checkFollowup = () => {
    if (!followup) return true;
    const live = getOptionSessionAt(agentId, at);
    if (live?.postSend?.attempt !== followup.attempt || !live?.sending) return false;
    if (canFollowUpOnAnswer(agentId, at)) return true;
    replaceSession(agentId, at, () => live.postSend!.original);
    return false;
  };
  if (!checkFollowup()) return;
  replaceSession(agentId, at, current => ({ ...current, sending: true, sendState: "sending", sentText: text, error: null }));
  const dispatch = sender;
  const attempt = getOptionSessionAt(agentId, at)?.sendToken;
  const retryMessageId = getOptionSessionAt(agentId, at)?.queueRetryMessageId;
  if (!guardedSend && !dispatch) { setSendError(agentId, at, "Sender unavailable"); return; }
  let liveSentAt = Date.now();
  try {
    if (guardedSend) {
      let queued = false;
      await guardedSend(text, async handle => {
        const messageId = retryMessageId ?? answerMessageId(at);
        if (!messageId) throw new AnswerNotDispatchedError("The card has no queue message ID");
        queued = true;
        await dispatchQueuedAnswer(agentId, at, text, handle, messageId);
      }, retryMessageId);
      if (queued) return;
    } else {
      const { send, registerOutcome } = dispatch!;
      const trackingReady = () => getEnhancerPreferences().showAnswerReceipt !== false
        && (typeof registerOutcome === "boolean" ? registerOutcome : registerOutcome.ready());
      const candidate = !followup && trackingReady() ? retryMessageId ?? answerMessageId(at) : undefined;
      let messageId = followup?.attempt?.messageId ?? retryMessageId;
      if (candidate) {
        let registered = false;
        try { registered = typeof registerOutcome === "boolean" ? registerOutcome : await registerOutcome.register(agentId, candidate); }
        catch { /* Registration is optional. */ }
        if (sender !== dispatch) { setSendError(agentId, at, "Sender unavailable"); return; }
        if (registered && trackingReady()) {
          messageId = candidate;
          replaceSession(agentId, at, current => ({ ...current, sentMessageId: messageId }));
          const current = getOptionSessionAt(agentId, at);
          if (current) persistDraft(agentId, current, true);
        }
      }
      const agent = composerQueueAgent(agentId);
      let status = composerStatuses.get(agentId) ?? agent?.status;
      // The normal idle path does not add a host read. A held queue action can
      // outlive its turn, so refresh a running or as-yet unknown snapshot.
      if (agent && (status === "running" || status == null) && typeof agent.refresh === "function") {
        const fresh = await agent.refresh().catch(() => null);
        if (!fresh?.agent) throw new AnswerNotDispatchedError("Could not verify the agent status");
        status = fresh.agent.status;
        if (followup && (fresh.agent.archivedAt || status === "closed")) {
          noteComposerAnswerStatus(agentId, status, !!fresh.agent.archivedAt);
        }
      }
      if (sender !== dispatch || !getOptionSessionAt(agentId, at)?.sending || !checkFollowup()) return;
      if (status === "running") {
        const queuedId = messageId ?? answerMessageId(at);
        if (!agent || !queuedId || !await checkAnswerQueueSupport(agent)) throw new AnswerNotDispatchedError("The host cannot queue this answer");
        if (sender !== dispatch || !getOptionSessionAt(agentId, at)?.sending || !checkFollowup()) return;
        await dispatchQueuedAnswer(agentId, at, text, agent, queuedId);
        return;
      }
      if (agent && !retryMessageId) replaceSession(agentId, at, current => ({ ...current, guardedSend: undefined }));
      liveSentAt = getOptionSessionAt(agentId, at)?.sentAt ?? Date.now();
      // The live window starts when the host call is issued, not at the Send press,
      // so a send waiting behind an earlier one is not warned early. Queue dispatches
      // above return to their own watch and never reach this line.
      if (captureSendBaseline(agentId, at)) {
        const card = getOptionSessionAt(agentId, at);
        if (card) persistDraft(agentId, card, true);
      }
      markCardSendDispatched(agentId, at);
      scheduleLiveSendCheck(agentId, at);
      if (messageId) await send(agentId, text, messageId);
      else await send(agentId, text);
    }
    if (getOptionSessionAt(agentId, at)?.sendToken !== attempt) {
      // A newer attempt (Send again after a stuck check) owns the card now. Its own
      // check timer and hold must be left alone.
      return;
    }
    if (getOptionSessionAt(agentId, at)?.postSend?.attempt !== followup?.attempt) return;
    const settledFrom = getOptionSessionAt(agentId, at);
    if (!settledFrom) return;
    if (settledFrom.releasedSendToken === attempt) {
      // This result belongs to the attempt the reader released. The release may have
      // been followed by edits or a new hold; settle only this old attempt.
      if (settledFrom.sendState === "holding") {
        if (settledFrom.sentText === text) {
          takeSendHold(agentId, at);
          settleSent(agentId, at, text, settledFrom.sentAt ?? liveSentAt, null, true, observedDelivery(agentId, at, text));
        } else {
          markLateDelivered(agentId, at, text);
        }
        return;
      }
      if (settledFrom.sendState === "idle") {
        const sentChange = followup?.change?.text === text ? followup.change : undefined;
        const body = sentChange ? readAnswerFollowup(sentChange.messageId, sentChange.text)?.body : undefined;
        if (sentChange && body !== undefined && sessionAnswerText(settledFrom) !== body) {
          rememberConfirmedChange(agentId, at, sentChange, observedDelivery(agentId, at, text));
          return;
        }
        if (sentChange || sessionAnswerText(settledFrom) === text) {
          settleSent(agentId, at, text, settledFrom.sentAt ?? liveSentAt, null, false, observedDelivery(agentId, at, text));
        } else {
          markLateDelivered(agentId, at, text);
        }
        return;
      }
      markLateDelivered(agentId, at, text);
      return;
    }
    const sentAt = settledFrom?.sentAt ?? liveSentAt;
    settleSent(agentId, at, text, sentAt, null, false, observedDelivery(agentId, at, text));
  } catch (error) {
    if (getOptionSessionAt(agentId, at)?.sendToken !== attempt) return;
    if (getOptionSessionAt(agentId, at)?.postSend?.attempt !== followup?.attempt) return;
    setSendError(agentId, at, error);
  }
}

function scheduleRestoredSendCheck(agentId: string, at: number): void {
  const key = sendHoldKey(agentId, at);
  const existing = sendCheckTimers.get(key);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    sendCheckTimers.delete(key);
    const session = getOptionSessionAt(agentId, at);
    if (!session || session.sendState !== "sending" || session.sending) return;
    const numbered = session.sendBaselineSeq !== undefined && !!session.sendBaselineEpoch;
    const match = session.sentText === undefined || session.queueRetryMessageId || !numbered ? null
      : findAnswerMessage(agentId, at, session.sentText, { seq: session.sendBaselineSeq, epoch: session.sendBaselineEpoch });
    if (match && session.sentText !== undefined) {
      settleSent(agentId, at, session.sentText, session.sentAt ?? match.time, match.time, false, match.delivery);
      return;
    }
    const next: OptionSession = { ...session, sending: false, sendState: "idle", restoredSendCheck: false, interruptedSend: true, sendUnconfirmed: true, sentNotes: undefined, sentReview: undefined };
    snapshots.get(agentId)?.set(at, next);
    // The timeout is a state event: adopt a different answer that arrived while checking,
    // exactly as a later timeline event would.
    reconcileAnswers(agentId);
    const current = getOptionSessionAt(agentId, at);
    if (current) persistDraft(agentId, current, true);
    notify();
  }, sendConfirmTimeoutMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  sendCheckTimers.set(key, timer);
}

/**
 * The 15 s window for a live, non-queued send. It starts when the host call is issued.
 * At the deadline the card stays locked (`sending`) and offers Check now / Open
 * conversation; nothing is sent again. A result that arrives first clears the timer.
 */
function scheduleLiveSendCheck(agentId: string, at: number): void {
  const key = sendHoldKey(agentId, at);
  const existing = sendCheckTimers.get(key);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    sendCheckTimers.delete(key);
    const session = getOptionSessionAt(agentId, at);
    if (!session || session.sendState !== "sending" || !session.sending) return;
    // A queue retry already has its own watch; a manual check owns the card after this.
    if (session.queueRetryMessageId || session.liveSendCheck) return;
    snapshots.get(agentId)?.set(at, { ...session, liveSendCheck: "timedOut" });
    notify();
  }, sendConfirmTimeoutMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  sendCheckTimers.set(key, timer);
}

function markLiveCheckFailed(agentId: string, at: number): void {
  const session = getOptionSessionAt(agentId, at);
  if (!session || session.sendState !== "sending" || !session.sending) return;
  snapshots.get(agentId)?.set(at, { ...session, liveSendCheck: "failed" });
  notify();
}

/**
 * A late success confirmed the old attempt while the current card is editable or
 * holding a different answer. The confirmed notice and the unconfirmed warning are
 * mutually exclusive: the old message is known to be delivered.
 */
function markLateDelivered(agentId: string, at: number, text: string): void {
  replaceSession(agentId, at, session => ({
    ...session,
    lateSendNotice: true,
    lastConfirmedText: text,
    sendUnconfirmed: false,
    interruptedSend: false,
    duplicateSendWarningFor: undefined,
  }));
  // The confirmed notice and the cleared unconfirmed flag must survive a reload; without
  // this write the card falls back to "may not have sent" and invites a second copy.
  const current = getOptionSessionAt(agentId, at);
  if (current) persistDraft(agentId, current, true);
}

/** The host row number of a projected page entry, or undefined when the page carries none. */
function entryRowNumber(entry: { seqStart?: number; seqEnd?: number }): number | undefined {
  if (typeof entry.seqStart === "number" && Number.isFinite(entry.seqStart)) return entry.seqStart;
  if (typeof entry.seqEnd === "number" && Number.isFinite(entry.seqEnd)) return entry.seqEnd;
  return undefined;
}

/** True when this page, or the absence of older rows, reaches the send's baseline number. */
function checkPageReachesBaseline(
  page: { entries?: readonly { seqStart?: number; seqEnd?: number }[]; hasOlder?: boolean },
  baselineSeq: number,
): boolean {
  if (page.hasOlder === false) return true;
  return (page.entries ?? []).some(entry => {
    const seq = entryRowNumber(entry);
    return seq !== undefined && seq <= baselineSeq;
  });
}

const LIVE_CHECK_TIMEOUT_MS = 5_000;
// Three pages (600 rows / 1.5 MiB since Paseo 0.23.0) could not cover one long turn;
// twenty match the queue-echo walk and stay inside the card's 5 s timer.
const LIVE_CHECK_PAGE_CAP = 20;
let liveCheckTimeoutMs = LIVE_CHECK_TIMEOUT_MS;

/** Test-only: shorten the card-level cap on one Check now read; returns the previous value. */
export function __setLiveCheckTimeoutForTests(ms: number): number {
  const previous = liveCheckTimeoutMs;
  liveCheckTimeoutMs = Math.max(1, ms);
  return previous;
}

/**
 * Check now for a live send that passed its window. It reads the projected tail page and
 * walks back at most twenty bounded pages. Only a `user_message` row with the recorded epoch, a
 * number after the send baseline, and the exact snapshot text is the send's echo; a
 * replayed older answer keeps its old number and cannot match. A page reaches the send
 * when it holds a row at or before the baseline, or when `hasOlder === false`. A covered
 * check without a match is `missed`; a missing number, epoch change, incomplete read, or
 * an unreached baseline is `failed`. The whole read is capped so the card never sits in
 * `checking`.
 */
export async function checkStuckLiveSend(agentId: string, at: number): Promise<void> {
  const session = getOptionSessionAt(agentId, at);
  if (!session || session.sendState !== "sending" || !session.sending) return;
  if (session.liveSendCheck !== "timedOut" && session.liveSendCheck !== "failed") return;
  const text = session.sentText;
  const baselineSeq = session.sendBaselineSeq;
  const baselineEpoch = session.sendBaselineEpoch;
  if (text === undefined || typeof baselineSeq !== "number" || !Number.isFinite(baselineSeq) || !baselineEpoch) {
    markLiveCheckFailed(agentId, at);
    return;
  }
  // A follow-up change has its own host ID. Text-only feed echoes cannot
  // distinguish a matching message from another device or an earlier change.
  const changeId = session.postSend?.kind === "change" ? session.postSend.attempt?.messageId : undefined;
  const sameChangeAttempt = () => !changeId || getOptionSessionAt(agentId, at)?.sendToken === session.sendToken;
  replaceSession(agentId, at, current => ({ ...current, liveSendCheck: "checking" }));
  let finished = false;
  const stop = () => {
    if (finished) return false;
    finished = true;
    clearTimeout(timer);
    return sameChangeAttempt();
  };
  const timer = setTimeout(() => {
    if (finished || !sameChangeAttempt()) return;
    const current = getOptionSessionAt(agentId, at);
    if (!current || current.liveSendCheck !== "checking") return;
    finished = true;
    markLiveCheckFailed(agentId, at);
  }, liveCheckTimeoutMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  try {
    const local = changeId ? null : findAnswerMessage(agentId, at, text, { seq: baselineSeq, epoch: baselineEpoch });
    if (local) {
      stop();
      settleSent(agentId, at, text, session.sentAt ?? local.time, local.time, false, local.delivery);
      return;
    }
    let handle: PaseoAgentHandle | undefined;
    try { handle = sender?.agent?.(agentId); } catch { handle = undefined; }
    if (!handle || handle.id !== agentId || typeof handle.timeline?.refetch !== "function") {
      stop();
      markLiveCheckFailed(agentId, at);
      return;
    }
    let request: PaseoAgentTimelineRefetchOptions = { direction: "tail", projection: "projected", wholeTurns: true };
    let previousCursor: { epoch: string; seq: number } | undefined;
    for (let pageNumber = 0; pageNumber < LIVE_CHECK_PAGE_CAP; pageNumber++) {
      let page;
      try {
        page = await handle.timeline.refetch(request);
      } catch {
        if (stop()) markLiveCheckFailed(agentId, at);
        return;
      }
      if (finished || !sameChangeAttempt()) return;
      const current = getOptionSessionAt(agentId, at);
      if (!current || current.sendState !== "sending" || current.liveSendCheck !== "checking") return;
      if (!page || page.agentId !== agentId || page.error || page.gap || page.staleCursor) {
        stop();
        markLiveCheckFailed(agentId, at);
        return;
      }
      if (typeof page.epoch !== "string" || !page.epoch || page.epoch !== baselineEpoch) {
        stop();
        markLiveCheckFailed(agentId, at);
        return;
      }
      if (pageNumber === 0 && page.hasNewer === true) {
        // The first page is not the newest one; "nothing after the baseline" is unproven.
        stop();
        markLiveCheckFailed(agentId, at);
        return;
      }
      const entries = page.entries ?? [];
      let matched: { time: number; delivery?: { seq: number; epoch: string } } | null = null;
      for (const entry of entries) {
        if (entry.item.type !== "user_message") continue;
        const rowNumber = entryRowNumber(entry);
        if (rowNumber === undefined) {
          // A page without host numbers cannot prove which row is newer than the send.
          stop();
          markLiveCheckFailed(agentId, at);
          return;
        }
        if (rowNumber <= baselineSeq) continue;
        if (isSystemEnvelope(entry.item.text)) continue;
        if (entry.item.text === text && (!changeId || entry.item.clientMessageId === changeId || entry.item.messageId === changeId)) {
          const parsed = Date.parse(entry.timestamp);
          matched = { time: Number.isFinite(parsed) ? parsed : current.sentAt ?? at, delivery: { seq: rowNumber, epoch: page.epoch } };
          break;
        }
        const parsed = Date.parse(entry.timestamp);
        const rowId = typeof entry.item.clientMessageId === "string" && entry.item.clientMessageId ? entry.item.clientMessageId
          : typeof entry.item.messageId === "string" ? entry.item.messageId : undefined;
        if (Number.isFinite(parsed)) publishUserMessage(agentId, parsed, entry.item.text, { seq: rowNumber, epoch: page.epoch, ...(rowId ? { messageId: rowId } : {}) });
      }
      if (matched) {
        stop();
        settleSent(agentId, at, text, current.sentAt ?? matched.time, matched.time, false, matched.delivery);
        return;
      }
      const after = getOptionSessionAt(agentId, at);
      if (!after) { stop(); return; }
      if (after.sendState !== "sending" || !after.sending) { stop(); return; }
      if (checkPageReachesBaseline(page, baselineSeq)) {
        stop();
        snapshots.get(agentId)?.set(at, { ...after, liveSendCheck: "missed" });
        notify();
        return;
      }
      if (page.hasOlder !== true) { stop(); markLiveCheckFailed(agentId, at); return; }
      const cursor = page.startCursor;
      if (!cursor || !Number.isFinite(cursor.seq) || cursor.epoch !== baselineEpoch) { stop(); markLiveCheckFailed(agentId, at); return; }
      if (previousCursor && (cursor.epoch !== previousCursor.epoch || cursor.seq >= previousCursor.seq)) {
        stop();
        markLiveCheckFailed(agentId, at);
        return;
      }
      previousCursor = cursor;
      request = { direction: "before", projection: "projected", wholeTurns: true, cursor };
    }
    stop();
    markLiveCheckFailed(agentId, at);
  } finally {
    stop();
  }
}

/**
 * Back to editing after a missed live check. The card unlocks but keeps every choice;
 * the possible send is marked unconfirmed and the late host result may still settle it
 * while the answer is unchanged.
 */
export function releaseStuckLiveSend(agentId: string, at: number): boolean {
  const session = getOptionSessionAt(agentId, at);
  if (!session || session.sendState !== "sending") return false;
  if (session.liveSendCheck !== "missed" && session.liveSendCheck !== "failed") return false;
  const token = session.sendToken;
  clearSendCheckTimer(agentId, at);
  // Release only this attempt's placeholders. A newer attempt has a different token and
  // must keep its gate and chain; the old promise keeps running and cannot settle it.
  if (token !== undefined && sendGates.get(agentId) === token) sendGates.delete(agentId);
  if (token !== undefined && sendChainTokens.get(agentId) === token) {
    sendChains.delete(agentId);
    sendChainTokens.delete(agentId);
  }
  const change = session.postSend?.kind === "change" ? session.postSend.change : undefined;
  const stamped = change ? {
    ...change,
    ...(change.claimSeq === undefined && session.sendBaselineSeq !== undefined && session.sendBaselineEpoch
      ? { claimSeq: session.sendBaselineSeq, claimEpoch: session.sendBaselineEpoch } : {}),
    ...(change.changeOrder === undefined ? { changeOrder: nextChangeOrder(session.postSend?.original.confirmedChange) } : {}),
  } : undefined;
  const next: OptionSession = {
    ...session,
    ...(stamped && session.postSend ? { postSend: { ...session.postSend, change: stamped } } : {}),
    sending: false,
    sendState: "idle",
    liveSendCheck: undefined,
    releasedSendToken: token,
    lateSendNotice: undefined,
    duplicateSendWarningFor: undefined,
    restoredSendCheck: false,
    interruptedSend: true,
    sendUnconfirmed: true,
    sentText: undefined,
    sentAt: undefined,
    sendBaselineSeq: undefined,
    sendBaselineEpoch: undefined,
    sentMessageId: undefined,
    sentOutcome: undefined,
    sentChoices: undefined,
    sentNotes: undefined,
    sentReview: undefined,
    guardedSend: undefined,
  };
  snapshots.get(agentId)!.set(at, next);
  persistDraft(agentId, next, true);
  notify();
  return true;
}

/**
 * Send again after a missed live check. Manual only: it never runs on a timer. It uses
 * the normal undo window (or the immediate path when that setting is off), and the
 * caller shows the duplicate warning before this is pressed.
 */
export function resendStuckLiveSend(agentId: string, at: number, guardedSend?: GuardedOptionSender, locale = "en"): boolean {
  const session = getOptionSessionAt(agentId, at);
  if (!session || session.sendState !== "sending" || session.liveSendCheck !== "missed") return false;
  // A follow-up card keeps its sent record; Send again repeats the follow-up message, not
  // the original card answer, through the follow-up hold (the whole-card hold refuses it).
  const followup = session.postSend !== undefined;
  if (!releaseStuckLiveSend(agentId, at)) return false;
  if (followup) return startAnswerFollowupHold(agentId, at, locale);
  if (getEnhancerPreferences().sendHold !== false) return startSendHold(agentId, at, SEND_HOLD_MS, guardedSend);
  void sendAnswer(agentId, at, guardedSend);
  return true;
}

/** One extra press is required before sending the exact text a late result confirmed. */
function guardDuplicateSend(agentId: string, session: OptionSession, text: string): boolean {
  if (session.lastConfirmedText !== text) return false;
  if (session.duplicateSendWarningFor === text) {
    replaceSession(agentId, session.at, current => ({ ...current, duplicateSendWarningFor: undefined }));
    return false;
  }
  replaceSession(agentId, session.at, current => ({ ...current, duplicateSendWarningFor: text }));
  notify();
  return true;
}

/**
 * Lock the card for an undo window. The answer text is captured now: a message
 * the reader sends during the countdown, or a reloaded card, cannot change what
 * leaves or what the card records as its answer. The timer belongs to the
 * store, so closing the panel or switching conversations cannot drop it.
 * Passing `delayMs` is for tests; the card always uses `SEND_HOLD_MS`.
 */
export function startSendHold(agentId: string, at?: number, delayMs = SEND_HOLD_MS, guardedSend?: GuardedOptionSender): boolean {
  const session = sessionForOperation(agentId, at);
  if (!session || session.postSend || isCardLocked(session)) return false;
  const text = sessionAnswerText(session);
  if (text === null) return false;
  if (guardDuplicateSend(agentId, session, text)) return false;
  return beginSendHold(agentId, session, text, delayMs, guardedSend, { kind: "send", segments: sendReview(agentId, session.at).send });
}

/**
 * The body a follow-up would send right now: the live choices, and for a change message
 * the frozen notes of the answer that actually left. The ordinary `notes` of the card are
 * its editable draft and never enter a change message.
 */
function answerFollowupBody(card: OptionSession, followup: NonNullable<OptionSession["postSend"]>): string {
  if (followup.kind === "note") return followup.note.trim();
  return sessionAnswerText({ ...card, notes: answerFollowupNotes(followup.original) }) ?? "";
}

/** Notes attached to the effective answer, never the original card's editable draft. */
export function answerFollowupNotes(original: OptionSession): Record<number, string> {
  return original.confirmedChange?.notes ?? original.sentNotes
    ?? (original.sentText !== undefined ? notesFromFrozenText(original.set, original.sentText) : {});
}

/** The exact follow-up message, prefix included; the card preview uses the same text. */
export function answerFollowupText(agentId: string, at: number, locale: string): string | null {
  const card = getOptionSessionAt(agentId, at);
  const followup = card?.postSend;
  if (!card || !followup) return null;
  const body = answerFollowupBody(card, followup);
  return body ? formatAnswerFollowup(followup.kind, locale, body) : null;
}

export function startAnswerFollowupHold(agentId: string, at: number, locale: string): boolean {
  const card = getOptionSessionAt(agentId, at);
  const followup = card?.postSend;
  if (!card || !followup || card.holdUntil !== null || card.sending || card.sendState === "queued"
    || !canFollowUpOnAnswer(agentId, at)) return false;
  const body = answerFollowupBody(card, followup);
  if (!body) return false;
  const text = formatAnswerFollowup(followup.kind, locale, body);
  const attempt = followup.attempt?.text === text ? followup.attempt : undefined;
  const messageId = attempt?.messageId ?? answerFollowupId(followup.kind, at);
  if (!messageId) return false;
  const change = followup.kind === "change" ? {
    text, messageId, choices: validatedChoices(card), multi: { ...card.multi },
    customConfirmed: { ...card.customConfirmed },
    notes: frozenNotes({ ...card, notes: answerFollowupNotes(followup.original) }) ?? {},
  } : undefined;
  return beginSendHold(agentId, { ...card, postSend: { ...followup, attempt: attempt ?? { text, messageId }, change } }, text, SEND_HOLD_MS, undefined, { kind: "send", segments: [] });
}

/**
 * The message for a partial send: only the questions that already have an answer, in the
 * card's own `1A 3C` shape, with a written answer keeping its block layout. Null when
 * nothing is answered.
 */
export function partialAnswerText(agentId: string, at?: number): string | null {
  const session = sessionForOperation(agentId, at);
  if (!session) return null;
  const text = formatPartialAnswers(session.set, partialAnswers(session));
  return text || null;
}

/**
 * Start the same five-second undo window for a partial send. Only a card with at least one
 * answer and at least one open question qualifies: an empty card has nothing to send, and a
 * fully answered card goes through Send. The unanswered questions stay off the message.
 */
export function startPartialSendHold(agentId: string, at?: number, delayMs = SEND_HOLD_MS, guardedSend?: GuardedOptionSender): boolean {
  const session = sessionForOperation(agentId, at);
  if (!session || session.postSend || isCardLocked(session)) return false;
  if (missingQuestion(agentId, session.at) === null) return false;
  const text = partialAnswerText(agentId, session.at);
  if (text === null) return false;
  if (guardDuplicateSend(agentId, session, text)) return false;
  return beginSendHold(agentId, session, text, delayMs, guardedSend, { kind: "partial", segments: sendReview(agentId, session.at).partial });
}

function beginSendHold(agentId: string, session: OptionSession, text: string, delayMs: number, guardedSend: GuardedOptionSender | undefined, review: { kind: "send" | "partial"; segments: string[] }): boolean {
  const key = sendHoldKey(agentId, session.at);
  if (sendHolds.has(key)) return false;
  clearSendCheckTimer(agentId, session.at);
  const delay = Math.max(0, delayMs);
  const deadline = Date.now() + delay;
  const timer = setTimeout(() => { void expireSendHold(agentId, session.at, deadline); }, delay);
  (timer as unknown as { unref?: () => void }).unref?.();
  sendHolds.set(key, { timer, deadline, text, review, guardedSend });
  const held: OptionSession = {
    ...session,
    holdUntil: deadline,
    sendState: "holding",
    sentText: text,
    sentAt: Date.now(),
    sentMessageId: undefined,
    sentOutcome: undefined,
    sentChoices: validatedChoices(session),
    sentNotes: frozenNotes(session),
    sentReview: review,
    restoredSendCheck: false,
    liveSendCheck: undefined,
    lateSendNotice: undefined,
    duplicateSendWarningFor: undefined,
    ignoredAnswerTimes: undefined,
    interruptedSend: true,
    sendUnconfirmed: false,
    error: null,
  };
  snapshots.get(agentId)?.set(session.at, held);
  // The marker survives a plugin reload; the restored card says the send did not go.
  persistDraft(agentId, held, true);
  notify();
  return true;
}

async function expireSendHold(agentId: string, at: number, deadline: number): Promise<void> {
  const key = sendHoldKey(agentId, at);
  const entry = sendHolds.get(key);
  if (!entry || entry.deadline !== deadline) return;
  sendHolds.delete(key);
  const followup = getOptionSessionAt(agentId, at)?.postSend;
  markSending(agentId, at, entry.text, entry.guardedSend, entry.review);
  if (entry.guardedSend || followup) {
    await dispatchHeldSend(agentId, at, entry.text, entry.guardedSend, followup);
    return;
  }
  // Let a same answer typed at the last instant reach the timeline before sending.
  if (!(await waitForDuplicateWindow(key, SEND_DUPLICATE_GRACE_MS))) return;
  const duplicate = !getOptionSessionAt(agentId, at)?.queueRetryMessageId && findAnswerMessage(agentId, at, entry.text);
  if (duplicate) {
    settleSent(agentId, at, entry.text, duplicate.time, duplicate.time, false, duplicate.delivery);
    return;
  }
  const token = getOptionSessionAt(agentId, at)?.sendToken;
  await queueSend(agentId, () => runSend(agentId, at, entry.text), token);
}

/** Take the card back before the countdown ends. Choices and custom text stay as they were. */
export function cancelSendHold(agentId: string, at?: number): boolean {
  return clearSendHold(agentId, at, true);
}

function clearSendHold(agentId: string, at: number | undefined, ignoreObserved: boolean): boolean {
  const session = sessionForOperation(agentId, at);
  if (!session || session.holdUntil === null) return false;
  takeSendHold(agentId, session.at);
  const ignored = ignoreObserved
    ? [...(messages.get(agentId) ?? [])].map(([time]) => time).filter(time => time > session.at)
    : session.ignoredAnswerTimes;
  const next: OptionSession = {
    ...session,
    holdUntil: null,
    sendState: "undone",
    sentText: undefined,
    sentAt: undefined,
    sendBaselineSeq: undefined,
    sendBaselineEpoch: undefined,
    sentMessageId: undefined,
    sentChoices: undefined, sentNotes: undefined,
    sentReview: undefined,
    restoredSendCheck: false,
    ignoredAnswerTimes: ignored,
    interruptedSend: false,
    sendUnconfirmed: false,
    error: null,
  };
  snapshots.get(agentId)?.set(session.at, next);
  persistDraft(agentId, next, true);
  notify();
  return true;
}

/** Retiring a queue card must not cancel a countdown started in the composer pill. */
export function cancelQueueSendHold(agentId: string, at: number): void {
  if (sendHolds.get(sendHoldKey(agentId, at))?.guardedSend) clearSendHold(agentId, at, false);
}

/** Send the held answer now; the snapshot from Send time leaves, not a later edit. */
export async function sendHeldAnswer(agentId: string, at?: number, guardedSend?: GuardedOptionSender): Promise<void> {
  const session = sessionForOperation(agentId, at);
  if (!session || session.holdUntil === null) return;
  const entry = takeSendHold(agentId, session.at);
  if (!entry) { cancelSendHold(agentId, session.at); return; }
  const dispatch = entry.guardedSend ?? guardedSend;
  markSending(agentId, session.at, entry.text, dispatch, entry.review);
  const duplicate = dispatch || session.queueRetryMessageId || session.postSend ? null : findAnswerMessage(agentId, session.at, entry.text);
  if (duplicate) {
    settleSent(agentId, session.at, entry.text, duplicate.time, duplicate.time, false, duplicate.delivery);
    return;
  }
  await dispatchHeldSend(agentId, session.at, entry.text, dispatch, session.postSend);
}

function dispatchHeldSend(agentId: string, at: number, text: string, guarded?: GuardedOptionSender, followup?: OptionSession["postSend"]): Promise<void> {
  const token = getOptionSessionAt(agentId, at)?.sendToken;
  return queueSend(agentId, async () => {
    if (followup && getOptionSessionAt(agentId, at)?.postSend?.attempt !== followup.attempt) return;
    await runSend(agentId, at, text, guarded);
  }, token);
}

/** Whole seconds left in the undo window, or null when nothing is held. */
export function sendHoldRemaining(agentId: string, at: number, now = Date.now()): number | null {
  const deadline = getOptionSessionAt(agentId, at)?.holdUntil;
  if (deadline === null || deadline === undefined) return null;
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

/** Send only the answered questions at once, for a reader who turned the undo window off. */
export async function sendPartialAnswer(agentId: string, at?: number, guardedSend?: GuardedOptionSender): Promise<void> {
  const snapshot = sessionForOperation(agentId, at);
  if (!snapshot || snapshot.postSend || isCardLocked(snapshot) || sendGates.has(agentId)) return;
  if (missingQuestion(agentId, snapshot.at) === null) return;
  const text = partialAnswerText(agentId, snapshot.at);
  if (text === null) return;
  if (guardDuplicateSend(agentId, snapshot, text)) return;
  const token = ++sendAttemptSeq;
  sendGates.set(agentId, token);
  markSending(agentId, snapshot.at, text, guardedSend, { kind: "partial", segments: sendReview(agentId, snapshot.at).partial }, token);
  try {
    await queueSend(agentId, () => runSend(agentId, snapshot.at, text, guardedSend), token);
  } finally {
    if (sendGates.get(agentId) === token) sendGates.delete(agentId);
  }
}

export type RephraseRequestResult =
  | { ok: true; text: string }
  | { ok: false; reason: "unavailable" | "answerShape" | "send" };

/**
 * The queue screen's own gate, handed to the request unchanged. `blocked` is the reason its
 * send button is disabled; `isCurrent` is the check its guarded dispatch would run. A queue
 * card cannot route an ordinary message through `queue.send` (that transport binds the message
 * to the card's answer id and requires the card's answer send to be in flight), so the request
 * consults the same gate itself and otherwise uses the ordinary sender.
 */
export interface RephraseQueueGate {
  blocked: "running" | "archived" | null;
  isCurrent(): boolean;
}

/**
 * Ask the agent to restate the current question. The message is an ordinary chat message:
 * the card is not put into a send state, and the existing ordinary-follow-up rule keeps the
 * draft and makes the card read-only. Nothing is carried until a later card arrives.
 */
export async function sendRephraseRequest(
  agentId: string,
  at: number,
  detail: string,
  language: RephraseLanguage,
  queueGate?: RephraseQueueGate,
): Promise<RephraseRequestResult> {
  const session = getOptionSessionAt(agentId, at);
  if (!session || session.postSend || isCardLocked(session) || session.superseded
    || hasNewerAnswerCard(agentId, at)
    || session.rephrasePendingAt !== undefined || rephraseInFlight.has(agentId)) {
    return { ok: false, reason: "unavailable" };
  }
  if (queueGate && (queueGate.blocked || !queueGate.isCurrent())) {
    return { ok: false, reason: "unavailable" };
  }
  const number = questionNumber(session.set, session.activeQuestion);
  const text = formatRephraseMessage(language, number, detail);
  // The ledger must never see an answer shape in this message. The shared gate checks the
  // composed text, its NFKC fold (full-width digits and letters), and the typed detail.
  if (rephraseLooksLikeAnswer(cardQuestionRefs(session.set), text, detail)) {
    return { ok: false, reason: "answerShape" };
  }
  const dispatch = sender;
  if (!dispatch) return { ok: false, reason: "send" };
  // The unfinished answers must survive the ordinary message that follows.
  persistDraft(agentId, session, true);
  rephraseInFlight.add(agentId);
  try {
    // The queue card may have been retired while this call was being prepared.
    if (queueGate && (queueGate.blocked || !queueGate.isCurrent())) {
      return { ok: false, reason: "unavailable" };
    }
    await dispatch.send(agentId, text);
  } catch {
    return { ok: false, reason: "send" };
  } finally {
    rephraseInFlight.delete(agentId);
  }
  const requestedAt = rephraseClock();
  pendingRephrases.set(agentId, {
    cardAt: session.at,
    requestedAt,
    questions: rephraseQuestionsFromSet(session.set),
    draft: {
      choices: { ...session.choices },
      notes: { ...session.notes },
      customDrafts: { ...session.customDrafts },
      customConfirmed: { ...session.customConfirmed },
      customOpen: { ...session.customOpen },
      multi: { ...session.multi },
    },
  });
  replaceSession(agentId, session.at, current => ({ ...current, rephrasePendingAt: requestedAt }));
  notify();
  return { ok: true, text };
}

export async function sendAnswer(agentId: string, at?: number, guardedSend?: GuardedOptionSender): Promise<void> {
  const snapshot = sessionForOperation(agentId, at);
  const text = snapshot ? sessionAnswerText(snapshot) : null;
  if (!snapshot || snapshot.postSend || isCardLocked(snapshot) || text === null || sendGates.has(agentId)) return;
  if (guardDuplicateSend(agentId, snapshot, text)) return;
  const token = ++sendAttemptSeq;
  sendGates.set(agentId, token);
  markSending(agentId, snapshot.at, text, guardedSend, { kind: "send", segments: sendReview(agentId, snapshot.at).send }, token);
  try {
    await queueSend(agentId, () => runSend(agentId, snapshot.at, text, guardedSend), token);
  } finally {
    if (sendGates.get(agentId) === token) sendGates.delete(agentId);
  }
}
