import { useSyncExternalStore } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { latestConfirmedAnswerChange, sameOriginalAnswer } from "../shared/answer-followup";
import { STARTUP_MESSAGES } from "../shared/startup-diagnostics";
import { isAccessDeniedError } from "../shared/access-denied";
import { noteAccessDenied, noteAccessRestored } from "./access-denied-state";
import { answerTurnOutcomeSchema, type AnswerTurnOutcome } from "../shared/answer-outcome";

/** Fixed plugin-owned diagnostic; `translatedDiagnostic` maps it to `startup.accessDenied`. */
const ACCESS_DENIED_SETTINGS = "On this shared host, Clear Chat needs the daemon.manage permission to read data. Ask the host’s owner to give you this permission.";
import {
  addQueueTriageHash, emptyQueueTriageRecord, removeQueueTriageHashes,
  type QueueTriageKind, type QueueTriageRecord,
} from "../shared/answer-queue-triage";
import { localDateKey } from "../shared/local-day";
import {
  preferenceOverridesSchema,
  presentationSettings,
  presentationSettingsRpc,
  type PresentationSettings,
  type PreferenceOverrides,
  type QuestionNudgeReplyDelay,
  type AnswerDraft,
} from "../shared/settings";

export const ACCENT_PRESETS = {
  host: undefined,
  jade: "#10b981",
  violet: "#8b5cf6",
  amber: "#f59e0b",
  rose: "#f43f5e",
} as const;

export type AccentPreset = keyof typeof ACCENT_PRESETS;
/** Kept so stored settings that name a UI font still load; the UI font follows the host. */
export type UiFontPreference = "inter" | "system";
/** Kept so stored settings that name a code font still load; one system stack draws all code. */
export type CodeFontPreference = "code" | "plain";
export type CodeFontFamilyPreference = NonNullable<PreferenceOverrides["codeFontFamily"]>;
export type MarkdownVariantPreference = "document" | "compact" | "terminal";
export type OutputLineLimit = 10 | 15 | 30 | "never";
export type CollapsedStepAction = "details" | "inline";

export const OUTPUT_LINE_OPTIONS = [
  { value: "10", label: "10 lines" },
  { value: "15", label: "15 lines" },
  { value: "30", label: "30 lines" },
  { value: "never", label: "Never" },
] as const;

/** Multiplier applied to every font size the plugin draws. */
export const TEXT_SIZE_OPTIONS = [
  { value: "0.9", label: "Small" },
  { value: "1", label: "Default" },
  { value: "1.15", label: "Large" },
  { value: "1.3", label: "XL" },
] as const;

export interface EnhancerPreferences {
  accent: AccentPreset;
  customAccent?: string;
  customAccentEnabled?: boolean;
  /** Read and written for older settings files only; it no longer changes the UI font. */
  uiFont: UiFontPreference;
  /** Read and written for older settings files only; it no longer picks a code face. */
  codeFont: CodeFontPreference;
  /** Read and written for older settings files only; code text uses one system stack. */
  codeFontFamily: CodeFontFamilyPreference;
  /** Scales every text style the plugin renders; 1 is the authored size. */
  textScale: number;
  frostedGlass: boolean;
  /**
   * A light that follows the pointer across a card. Web and desktop only:
   * touch platforms have no hover, so the attribute is inert there.
   */
  pointerGlow: boolean;
  /**
   * Style text-only prompts and preserve supplied image metadata. Unsupported
   * attachment kinds remain native. Off hands every prompt back to the host.
   */
  enhancedUserBubble: boolean;
  foldMessagePrefixes: string;
  /**
   * The Copy / Add to chat bar that follows a highlight. Web and desktop only:
   * iOS and Android route selection through the platform's own menu, which the
   * plugin cannot extend, so the toggle has no effect there.
   */
  selectionActions: boolean;
  /**
   * The plugin's own markdown rendering for assistant replies. Off hands the
   * turn back to Paseo's renderer, which is the safety valve: the plugin
   * cannot import the host markdown pipeline, so its version is a reasonable
   * subset rather than a superset.
   */
  assistantMarkdown: boolean;
  codeBlockOpen: boolean;
  /** Which look the markdown renderer uses. */
  markdownVariant: MarkdownVariantPreference;
  foldFinishedSteps: boolean;
  collapsedStepAction: CollapsedStepAction;
  foldLongOutputAfter: OutputLineLimit;
  answerStyle: NonNullable<PreferenceOverrides["answerStyle"]>;
  savedReplies: string[];
  autoFillAnswer: boolean;
  showAnswerCard: boolean;
  /** Keep a sent answer on the card for five seconds so it can be undone. */
  sendHold: boolean;
  cardIntroSeen: boolean;
  /** Show whether the agent picked the sent answer up, and when nothing new happened. */
  showAnswerReceipt: boolean;
  /** Add "Last time (date, conversation): B — option" under a repeated question. */
  showLastDecision: boolean;
  pinnedOptionText: string | null;
  /** Let the agent call one read-only tool that lists this project's earlier decisions. */
  allowProjectDecisionLookup: boolean;
  /** One Paseo notification when a reply asks lettered questions. */
  showQuestionNotifications: boolean;
  /** Also announce a question the plugin watched appear in a conversation with no user message. */
  questionNotifyWithoutUserMessage: boolean;
  showApprovalNotifications: boolean;
  approvalNotificationHintSeen: boolean;
  /** Counts of waiting questions on workspace rows and on the "What I said" row. */
  showUnansweredCounts: boolean;
  /** Use compact rows for confirmed, plain card sends in What I said. */
  foldAnswerCardAnswers: boolean;
  /** Fold identical messages sent more than once on the same day in What I said. */
  foldRepeatedMessages: boolean;
  /** Two grey lines above the card: the last message sent and this turn's tool calls. */
  showAnswerContext: boolean;
  /** The language the notification text follows; written from the connected app's locale. */
  notificationLanguage: "en" | "zh-CN" | "ja";
  /** Remind again after 30 minutes while the reply is still waiting. */
  questionNudgeAfter30Minutes: boolean;
  /** Remind again after 2 hours; off by default. */
  questionNudgeAfter2Hours: boolean;
  /** Local `HH:MM`; empty turns quiet hours off. */
  questionNudgeQuietStart: string;
  questionNudgeQuietEnd: string;
  /** Workspaces muted for the rest of one local day. */
  questionNudgeSnoozes: NonNullable<PreferenceOverrides["questionNudgeSnoozes"]>;
  /** Replies muted for the rest of one local day, keyed by conversation and reply instant. */
  questionNudgeReplySnoozes: NonNullable<PreferenceOverrides["questionNudgeReplySnoozes"]>;
  questionNudgeReplyDelays: QuestionNudgeReplyDelay[];
  showJumpChips: boolean;
  keepItemLineBreaks: boolean;
  dismissedOptionReplies: NonNullable<PreferenceOverrides["dismissedOptionReplies"]>;
  /** The Answer queue's skip and seen marks for one local day. */
  answerQueueTriage?: NonNullable<PreferenceOverrides["answerQueueTriage"]>;
  delegatedTools: string;
  delegatedCodeBlocks: string;
  hiddenTools: string;
}

const STORAGE_KEY = "paseo/clear-chat/preferences/v1";
const LEGACY_STORAGE_KEY = "paseo/beautiful-chat/preferences/v1";

export const DEFAULT_PREFERENCES: Readonly<EnhancerPreferences> = {
  accent: "host",
  customAccent: ACCENT_PRESETS.violet,
  customAccentEnabled: false,
  uiFont: "inter",
  codeFont: "code",
  codeFontFamily: "host",
  textScale: 1,
  frostedGlass: true,
  pointerGlow: true,
  enhancedUserBubble: true,
  foldMessagePrefixes: "",
  selectionActions: true,
  assistantMarkdown: true,
  codeBlockOpen: false,
  markdownVariant: "document",
  foldFinishedSteps: true,
  collapsedStepAction: "details",
  foldLongOutputAfter: 15,
  answerStyle: "none",
  savedReplies: ["Go with the recommended", "Leave it for now", "Continue"],
  autoFillAnswer: true,
  showAnswerCard: true,
  sendHold: true,
  cardIntroSeen: false,
  showAnswerReceipt: true,
  showLastDecision: true,
  pinnedOptionText: null,
  allowProjectDecisionLookup: true,
  showQuestionNotifications: true,
  questionNotifyWithoutUserMessage: true,
  showApprovalNotifications: false,
  approvalNotificationHintSeen: false,
  showUnansweredCounts: true,
  foldAnswerCardAnswers: true,
  foldRepeatedMessages: true,
  showAnswerContext: true,
  notificationLanguage: "en",
  questionNudgeAfter30Minutes: true,
  questionNudgeAfter2Hours: false,
  questionNudgeQuietStart: "",
  questionNudgeQuietEnd: "",
  questionNudgeSnoozes: [],
  questionNudgeReplySnoozes: [],
  questionNudgeReplyDelays: [],
  showJumpChips: false,
  keepItemLineBreaks: false,
  dismissedOptionReplies: [],
  delegatedTools: "",
  delegatedCodeBlocks: "",
  hiddenTools: "",
};

const listeners = new Set<() => void>();

function storage(): Storage | undefined {
  const candidate = globalThis as typeof globalThis & { localStorage?: Storage };
  return candidate.localStorage;
}

function migrateBrowserPreferences(): string | null | undefined {
  try {
    const browserStorage = storage();
    if (!browserStorage) return undefined;
    const current = browserStorage.getItem(STORAGE_KEY);
    // Even an empty or invalid new value is an existing choice and takes precedence.
    if (current !== null) return current;
    const legacy = browserStorage.getItem(LEGACY_STORAGE_KEY);
    // localStorage has no cross-tab compare-and-swap: this best-effort snapshot
    // copy can race another tab's first write. Host settings remain authoritative,
    // with revision-checked writes; this snapshot cannot replace saved host choices.
    if (legacy !== null) browserStorage.setItem(STORAGE_KEY, legacy);
    return legacy;
  } catch {
    // Unavailable storage or a failed copy must not consume the host's migration
    // marker. A later browser initialization can retry; the old key stays intact.
    return undefined;
  }
}

function loadLegacyPreferences(): PreferenceOverrides | undefined {
  const stored = migrateBrowserPreferences();
  if (stored === undefined) return undefined;
  if (!stored) return {};
  try {
    const candidate: unknown = JSON.parse(stored);
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return {};
    const valid: Record<string, unknown> = {};
    for (const [key, schema] of Object.entries(preferenceOverridesSchema.shape)) {
      // New host-only preferences must never come from a browser import snapshot.
      if (key === "pinnedOptionText") continue;
      if (["textScale", "foldFinishedSteps", "foldLongOutputAfter", "codeFontFamily", "customAccent", "customAccentEnabled", "collapsedStepAction", "delegatedTools", "delegatedCodeBlocks", "hiddenTools", "codeBlockOpen", "foldMessagePrefixes", "showAnswerCard", "sendHold", "cardIntroSeen", "showLastDecision", "allowProjectDecisionLookup", "showAnswerReceipt", "showQuestionNotifications", "questionNotifyWithoutUserMessage", "showApprovalNotifications", "approvalNotificationHintSeen", "showUnansweredCounts", "foldAnswerCardAnswers", "foldRepeatedMessages", "showAnswerContext", "notificationLanguage", "showJumpChips", "keepItemLineBreaks", "dismissedOptionReplies", "answerQueueTriage", "answerStyle", "savedReplies", "autoFillAnswer"].includes(key)) continue;
      const parsed = schema.safeParse((candidate as Record<string, unknown>)[key]);
      if (parsed.success && parsed.data !== undefined) valid[key] = parsed.data;
    }
    return preferenceOverridesSchema.parse(valid);
  } catch {
    return {};
  }
}

let preferences: EnhancerPreferences = { ...DEFAULT_PREFERENCES };
/** The values from the most recent validated host read or write. */
let confirmedPreferences: EnhancerPreferences = { ...DEFAULT_PREFERENCES };
let invoke: PluginClientContext["rpc"] | undefined;
let pending = Promise.resolve();
let localVersion = 0;
let resetVersion = 0;
type PreferenceKey = keyof EnhancerPreferences;
const pendingPreferenceVersions = new Map<PreferenceKey, number>();
let ready = false;
let storageError: string | null = null;
/** A language write that arrived before the first settings read answered. */
let pendingLanguageWrite: { locale: string | null | undefined; explicit: boolean } | null = null;
/** The client instance was destroyed; a queued language write must not outlive it. */
let disposed = false;
const dirtyAnswerBlocks = new Map<string, string | undefined>();

class SettingsFailure extends Error {}

/** The cache is stale, but a revision-checked write can still read the host. */
export class DraftCacheUnavailable extends SettingsFailure {}

function parseSettings(values: unknown): PresentationSettings {
  const parsed = presentationSettings.schema.safeParse(values);
  if (!parsed.success) throw new SettingsFailure(STARTUP_MESSAGES.settingsInvalid);
  return parsed.data;
}

function publish(): void {
  for (const listener of listeners) listener();
}

export function getEnhancerPreferences(): EnhancerPreferences {
  return preferences;
}

export function areEnhancerPreferencesReady(): boolean {
  return ready;
}

/** Subscribe once, including a successful Retry after a failed initial read. */
export function onEnhancerPreferencesReady(callback: () => void): () => void {
  const notify = () => {
    if (!ready) return;
    listeners.delete(notify);
    callback();
  };
  listeners.add(notify);
  notify();
  return () => { listeners.delete(notify); };
}

export function getEnhancerPreferencesError(): string | null {
  return storageError;
}

async function readHostSettings(rpc: PluginClientContext["rpc"]) {
  const result = await rpc(presentationSettingsRpc.read, {}).catch((error: unknown) => {
    if (isAccessDeniedError(error)) {
      noteAccessDenied("settings");
      throw new SettingsFailure(ACCESS_DENIED_SETTINGS);
    }
    throw new SettingsFailure(STARTUP_MESSAGES.settingsRead);
  });
  noteAccessRestored("settings");
  if (result.status !== "ready") throw new SettingsFailure(STARTUP_MESSAGES.settingsInvalid);
  const values = parseSettings(result.values);
  confirmedPreferences = { ...DEFAULT_PREFERENCES, ...values.preferences };
  return { revision: result.revision, values };
}

async function savePreferences(
  change: (values: PresentationSettings) => PresentationSettings,
  reconcileUncertainWrite = false,
  includeDirtyBlocks = true,
): Promise<PresentationSettings> {
  const rpc = invoke;
  if (!rpc) throw new SettingsFailure(STARTUP_MESSAGES.incompatibleHost);
  // Every write merges against a fresh revision. Retry bounded conflicts so
  // another client's unrelated changes are retained rather than overwritten.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { revision, values: current } = await readHostSettings(rpc);
    let next = change(current);
    if (includeDirtyBlocks && dirtyAnswerBlocks.size) {
      const drafts = { ...(next.answerDrafts ?? {}) };
      for (const [key, block] of dirtyAnswerBlocks) {
        if (drafts[key]) drafts[key] = { ...drafts[key], block };
      }
      next = { ...next, answerDrafts: drafts };
    }
    if (next === current) return current;
    const saved = await rpc(presentationSettingsRpc.write, {
      revision,
      values: next,
    }).catch(async () => {
      // The write may have reached the host even if its response never reached us.
      if (reconcileUncertainWrite) await readHostSettings(rpc).catch(() => {});
      throw new SettingsFailure(STARTUP_MESSAGES.settingsWrite);
    });
    if (saved.status === "saved") return parseSettings(saved.values);
    if (saved.status === "invalid") throw new SettingsFailure(STARTUP_MESSAGES.settingsInvalid);
  }
  throw new SettingsFailure(STARTUP_MESSAGES.settingsConflict);
}

function applySavedPreferences(
  values: PresentationSettings, version: number, reset: number, editedKeys: readonly PreferenceKey[] = [],
): void {
  answerDrafts = (values.answerDrafts ?? {}) as Record<string, unknown>;
  for (const [key, block] of dirtyAnswerBlocks) {
    const entry = answerDrafts[key] as AnswerDraft | undefined;
    if (entry && entry.block === block) dirtyAnswerBlocks.delete(key);
  }
  draftCacheReliable = true;
  const stored: EnhancerPreferences = { ...DEFAULT_PREFERENCES, ...values.preferences };
  // Remember what the host actually stores even when a newer local edit keeps the display:
  // a failed write must roll its switch back to this value, not to an optimistic guess.
  confirmedPreferences = stored;
  settlePreferenceEdit(editedKeys, version);
  // A queued edit must not be replaced by an older read/write response.
  if (version === localVersion) preferences = stored;
  else if (reset === resetVersion) {
    preferences = {
      ...preferences,
      allowProjectDecisionLookup: stored.allowProjectDecisionLookup,
      dismissedOptionReplies: values.preferences.dismissedOptionReplies ?? [],
    };
  }
  ready = true;
  storageError = null;
  publish();
  if (pendingLanguageWrite !== null) {
    const call = pendingLanguageWrite;
    pendingLanguageWrite = null;
    void rememberNotificationLanguage(call.locale, { explicit: call.explicit });
  }
}

const DRAFT_LIMIT = 40;
/** Sent records are long-lived and must not evict an unfinished draft. */
const SENT_DRAFT_LIMIT = 200;
let answerDrafts: Record<string, unknown> = {};
let draftCacheReliable = false;
let pendingDraftOperations = 0;

/** Last values read from host settings; used to answer a draft read synchronously. */
export function getStoredAnswerDraft(key: string): unknown {
  if (pendingDraftOperations) throw new SettingsFailure(STARTUP_MESSAGES.settingsRead);
  if (!draftCacheReliable) throw new DraftCacheUnavailable(STARTUP_MESSAGES.settingsRead);
  return answerDrafts[key];
}

/**
 * How many questions of one queue row already hold something in its stored draft.
 * The queue asks this per row; a thrown read means "no mark", never a broken row.
 *
 * Rules, applied to the entry `getStoredAnswerDraft` returns for `key`:
 * - A value that is not a plain object, or an empty object: null.
 * - An object carrying a `sentAnswer` object: null (that reply was already sent).
 * - `draft.replyText` and `replyText` both strings and different: null, so a draft of
 *   an earlier reply at the same instant never marks the newer row. A draft written
 *   before replies carried their text has no `replyText` and still counts.
 * - Otherwise every numeric key (`/^\d+$/`) counts once when `choices` (letters),
 *   `customDrafts` (the Other body) or `notes` holds non-whitespace text. Whitespace
 *   alone is not an answer, and a question counts once however many of the three it has.
 * - Zero marks, or a `questionCount` that is not a positive integer: null. The count may
 *   exceed `questionCount` and is shown as it is.
 *
 * Read-only: it never writes the draft or the settings document.
 */
export function answerDraftQuestionCount(key: string, questionCount: number, replyText?: string): number | null {
  if (!Number.isInteger(questionCount) || questionCount <= 0) return null;
  const raw = getStoredAnswerDraft(key);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const draft = raw as Record<string, unknown>;
  if (Object.keys(draft).length === 0) return null;
  if (draft.sentAnswer && typeof draft.sentAnswer === "object" && !Array.isArray(draft.sentAnswer)) return null;
  if (typeof draft.replyText === "string" && typeof replyText === "string" && draft.replyText !== replyText) return null;
  const marked = new Set<string>();
  for (const field of ["choices", "customDrafts", "notes"]) {
    const record = draft[field];
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    for (const [index, text] of Object.entries(record)) {
      if (!/^\d+$/.test(index) || typeof text !== "string" || !text.trim()) continue;
      marked.add(index);
    }
  }
  return marked.size > 0 ? marked.size : null;
}

function claimCovered(
  confirmed: { messageId?: string; changeOrder?: number } | undefined,
  pending: { messageId?: string; changeOrder?: number } | undefined,
): boolean {
  if (!confirmed || !pending) return false;
  if (confirmed.messageId && confirmed.messageId === pending.messageId) return true;
  return typeof confirmed.changeOrder === "number" && typeof pending.changeOrder === "number"
    && confirmed.changeOrder >= pending.changeOrder;
}

/** Keep the newer pending claim. A drop signal removes only that message, and a covering confirmed change removes it too. */
function mergePendingClaim(previous: AnswerDraft | undefined, nextDraft: AnswerDraft): AnswerDraft {
  const signal = nextDraft as AnswerDraft & { dropPendingMessageId?: string };
  const dropId = signal.dropPendingMessageId;
  const { dropPendingMessageId: _drop, ...rest } = signal;
  let chosen = rest.pendingChange ?? previous?.pendingChange;
  if (rest.pendingChange && previous?.pendingChange) {
    chosen = (rest.pendingChange.changeOrder ?? -1) >= (previous.pendingChange.changeOrder ?? -1)
      ? rest.pendingChange : previous.pendingChange;
  }
  if (dropId && chosen?.messageId === dropId) chosen = undefined;
  if (claimCovered(rest.confirmedChange, chosen)) chosen = undefined;
  if (!chosen) {
    const { pendingChange: _pending, ...without } = rest;
    return without;
  }
  return { ...rest, pendingChange: chosen };
}

/** Best effort: a draft write never blocks or breaks the card. */
export function storeAnswerDraft(
  key: string,
  draft: AnswerDraft | ((previous: unknown) => AnswerDraft | undefined),
  includeDirtyBlocks = true,
): Promise<void> {
  return enqueue((values) => {
    const previous = values.answerDrafts?.[key];
    // A recovery merge uses the host value from this revision, not the stale cache.
    const merged = typeof draft === "function" ? draft(previous) : draft;
    // A field-level patch that does not apply leaves the stored draft exactly as it was.
    if (merged === undefined) return values;
    let nextDraft = previous?.block === undefined ? merged : { ...merged, block: previous.block };
    const priorAnswer = previous?.sentAnswer;
    // A stale client may still write the same sent draft. The first saved outcome wins.
    if (priorAnswer?.outcome && priorAnswer.messageId && nextDraft.sentAnswer?.messageId === priorAnswer.messageId) {
      nextDraft = { ...nextDraft, sentAnswer: { ...nextDraft.sentAnswer, outcome: priorAnswer.outcome } };
    }
    // A stale write of the same original answer must not erase a confirmed change.
    if (previous?.confirmedChange && previous.replyText === nextDraft.replyText && sameOriginalAnswer(priorAnswer, nextDraft.sentAnswer)) {
      nextDraft = { ...nextDraft, confirmedChange: latestConfirmedAnswerChange(previous.confirmedChange, nextDraft.confirmedChange) };
    }
    nextDraft = mergePendingClaim(previous, nextDraft);
    const entries = Object.entries({ ...(values.answerDrafts ?? {}), [key]: nextDraft });
    // Count the two kinds separately. A run of sent cards must never push out a draft
    // the reader is still working on; each kind keeps its own newest entries.
    const kept: typeof entries = [];
    let pending = 0;
    let sent = 0;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i]!;
      if (entry[1].sentAnswer) {
        if (sent < SENT_DRAFT_LIMIT) {
          kept.push(entry);
          sent += 1;
        }
      } else if (pending < DRAFT_LIMIT) {
        kept.push(entry);
        pending += 1;
      }
    }
    kept.reverse();
    return { ...values, answerDrafts: Object.fromEntries(kept) };
  }, true, [], includeDirtyBlocks);
}

/**
 * A field-level patch for a saved answer: only the outcome of the same message ID changes.
 * Anything else (a different draft, a different send, an outcome already saved) leaves the
 * stored draft exactly as the host has it, so a late result never replaces a newer draft.
 */
export function patchStoredAnswerOutcome(
  previous: unknown,
  messageId: string,
  outcome: AnswerTurnOutcome,
): AnswerDraft | undefined {
  const draft = previous as AnswerDraft | undefined;
  const sent = draft?.sentAnswer;
  if (!draft || !sent || sent.messageId !== messageId || sent.outcome) return undefined;
  return { ...draft, sentAnswer: { ...sent, outcome } };
}

/** Re-check the send ID against the fresh host revision on every write attempt. */
export function storeAnswerOutcome(key: string, messageId: string, outcome: AnswerTurnOutcome): Promise<void> {
  const safe = answerTurnOutcomeSchema.safeParse(outcome).data;
  if (!safe) return Promise.resolve();
  // The same merge path as any draft write: one revision-checked read, one field-level patch.
  return storeAnswerDraft(key, previous => patchStoredAnswerOutcome(previous, messageId, safe), false);
}

export function clearStoredAnswerDraft(key: string): Promise<void> {
  return enqueue((values) => {
    if (!(key in (values.answerDrafts ?? {}))) return values;
    const next = { ...(values.answerDrafts ?? {}) };
    delete next[key];
    return { ...values, answerDrafts: next };
  }, true);
}

function enqueue(
  change: (values: PresentationSettings) => PresentationSettings,
  propagateFailure = false,
  editedKeys: readonly PreferenceKey[] = [],
  includeDirtyBlocks = true,
): Promise<void> {
  const version = localVersion;
  const reset = resetVersion;
  if (propagateFailure) pendingDraftOperations += 1;
  const operation = pending.then(async () => {
    try {
      const values = await savePreferences(change, editedKeys.length > 0, includeDirtyBlocks);
      applySavedPreferences(values, version, reset, editedKeys);
    } catch (error) {
      if (propagateFailure) draftCacheReliable = false;
      settlePreferenceEdit(editedKeys, version);
      throw error;
    } finally {
      if (propagateFailure) pendingDraftOperations -= 1;
    }
  });
  pending = operation.catch((error: unknown) => {
    storageError = error instanceof SettingsFailure ? error.message : STARTUP_MESSAGES.settingsRead;
    publish();
  });
  // A legacy fire-and-forget caller is observed by pending.catch above; draft
  // callers can still await the original rejection without poisoning the queue.
  return propagateFailure ? operation : pending;
}

export function initializeEnhancerPreferences(rpc: PluginClientContext["rpc"]): Promise<void> {
  invoke = rpc;
  // Copy the browser key even if host settings were already migrated. The host
  // remains authoritative; the new browser key is only the import snapshot.
  const legacy = loadLegacyPreferences();
  return enqueue((values) => {
    if (values.legacyMigrated) return values;
    // Native has no browser storage. Leave migration available until a web
    // client connects, or an explicit edit/reset makes SDK settings authoritative.
    if (legacy === undefined) return values;
    // Existing SDK choices win over legacy values. The host marker prevents
    // stale localStorage from restoring settings after an edit or reset.
    return {
      ...values,
      preferences: { ...legacy, ...values.preferences },
      legacyMigrated: true,
      answerDrafts: values.answerDrafts,
    };
  });
}

export function retryEnhancerPreferences(): Promise<void> {
  if (invoke) return initializeEnhancerPreferences(invoke);
  storageError = STARTUP_MESSAGES.incompatibleHost;
  publish();
  return Promise.resolve();
}

/**
 * Re-read the host settings without writing anything. A plugin client has no settings
 * subscription, so a switch another window wrote reaches this one only when it reads again;
 * the page calls this when it becomes visible. A failed read keeps the last values.
 */
export function refreshEnhancerPreferences(): Promise<void> {
  if (!invoke) return Promise.resolve();
  return enqueue(values => values);
}

/**
 * The language a daemon-side notification should be written in, from the app's locale.
 * Paseo has no server-side locale, so a connected client stores this value on the host and
 * the daemon reads it; an unknown locale reads as English.
 */
export function notificationLanguageFor(locale: string | null | undefined): "en" | "zh-CN" | "ja" {
  const value = (locale ?? "").toLowerCase();
  if (value.startsWith("zh")) return "zh-CN";
  if (value.startsWith("ja")) return "ja";
  return "en";
}

/**
 * The client instance is gone: drop a language call that was waiting for the first settings
 * read. A disposed client must not write to the host settings, and a seed that was already
 * queued must not be replayed by the read that answers after the teardown.
 */
export function discardPendingNotificationLanguage(): void {
  pendingLanguageWrite = null;
  disposed = true;
}

/**
 * Remember the current interface language for the daemon's notifications. Best effort: a
 * failed write leaves the previous value.
 *
 * A plain call (a client load) may seed a missing value but never overwrites a value that
 * is already stored: two clients with different interface languages must not flip the
 * stored language on every connect. An explicit call - the interface language really
 * changed, or the person opened the settings page - may replace it. This is not an explicit
 * settings edit, so it must not close the legacy browser import.
 */
export function rememberNotificationLanguage(
  locale: string | null | undefined,
  options: { explicit?: boolean } = {},
): Promise<void> {
  const explicit = options.explicit === true;
  if (disposed) return Promise.resolve();
  if (!ready) {
    // A settings page can mount before the first read answers. Keep the call and replay it
    // once the preferences are readable instead of silently dropping the seed.
    pendingLanguageWrite = { locale, explicit };
    return Promise.resolve();
  }
  const language = notificationLanguageFor(locale);
  return enqueue((values) => {
    const stored = values.preferences.notificationLanguage;
    if (!explicit && stored !== undefined) return values;
    if (stored === language) return values;
    return {
      ...values,
      preferences: { ...values.preferences, notificationLanguage: language },
      answerDrafts: values.answerDrafts,
    };
  }).catch(() => {});
}

/** Reconcile each settled key unless a newer edit to that key is still queued. */
function settlePreferenceEdit(keys: readonly PreferenceKey[], version: number): void {
  const owned = keys.filter(key => pendingPreferenceVersions.get(key) === version);
  if (!owned.length) return;
  for (const key of owned) pendingPreferenceVersions.delete(key);
  preferences = { ...preferences, ...Object.fromEntries(owned.map(key => [key, confirmedPreferences[key]])) };
}

export function updateEnhancerPreferences(update: Partial<EnhancerPreferences>): Promise<void> {
  const patch = preferenceOverridesSchema.parse(update);
  const keys = Object.keys(patch) as PreferenceKey[];
  localVersion += 1;
  for (const key of keys) pendingPreferenceVersions.set(key, localVersion);
  // Other switches stay responsive, but an unsaved lookup change must not misstate
  // whether the host will attach the tool to the next conversation.
  preferences = { ...preferences, ...patch, allowProjectDecisionLookup: preferences.allowProjectDecisionLookup };
  const saved = enqueue((values) => ({
    ...values,
    preferences: { ...values.preferences, ...patch },
    legacyMigrated: true,
    answerDrafts: values.answerDrafts,
  }), false, keys);
  publish();
  return saved;
}

/** The reply identity a snooze is keyed on (rule 13). `askedAt` only replaces a legacy entry. */
export interface QuestionNudgeReplyTarget {
  agentId: string;
  /** Hash of the reply text. An empty value means the host did not identify the reply. */
  replyFingerprint: string;
  lastUserMessageAt?: number | null;
  /** The workspace, so this finer choice withdraws that workspace's mute for the day. */
  workspaceId?: string | null;
  /** The page instant, only to replace an entry written by the first build. */
  askedAt?: number;
}

type ReplySnoozeEntry = NonNullable<PreferenceOverrides["questionNudgeReplySnoozes"]>[number];

/** Does this stored entry name the same reply as the target? Legacy entries match by instant. */
function sameReplySnooze(entry: ReplySnoozeEntry | QuestionNudgeReplyDelay, target: QuestionNudgeReplyTarget): boolean {
  if (entry.agentId !== target.agentId) return false;
  if ("askedAt" in entry) {
    return target.askedAt !== undefined && entry.askedAt === target.askedAt;
  }
  return target.replyFingerprint.length > 0
    && entry.replyFingerprint === target.replyFingerprint
    && (entry.lastUserMessageAt ?? null) === (target.lastUserMessageAt ?? null);
}

/**
 * Rule 13: hold question reminders in one workspace for the rest of the local day. The first
 * notification for a new waiting question is not affected; only the reminder ladder is held.
 * The current day is passed in so the unanswered list can use its own clock; the daemon
 * compares the stored `YYYY-MM-DD` with its local date and drops the entry after midnight.
 * `reply`, when passed by a "Whole workspace" choice, clears that row's finer entry in the
 * same write: the last choice is the one that applies.
 */
export function snoozeQuestionNudges(
  workspaceId: string,
  day: string = localDateKey(Date.now()),
  reply?: QuestionNudgeReplyTarget,
): Promise<void> {
  if (!workspaceId) return Promise.resolve();
  const version = localVersion;
  const reset = resetVersion;
  pending = pending.then(async () => {
    const values = await savePreferences((current) => ({
      ...current,
      preferences: {
        ...current.preferences,
        questionNudgeSnoozes: [
          ...(current.preferences.questionNudgeSnoozes ?? [])
            .filter(entry => entry.workspaceId !== workspaceId),
          { workspaceId, day },
        ].slice(-100),
        ...(reply ? {
          questionNudgeReplySnoozes: (current.preferences.questionNudgeReplySnoozes ?? [])
            .filter(entry => !sameReplySnooze(entry, reply)),
        } : {}),
      },
      legacyMigrated: true,
    }));
    applySavedPreferences(values, version, reset);
  }).catch(() => { /* A failed write leaves the row unsnoozed; the next attempt can retry. */ });
  return pending;
}

/**
 * Rule 13: hold question reminders for one reply, keyed by the conversation, the reply-text
 * hash and the directory's user message, for the rest of the local day. The key never uses
 * the page instant, so an ACP replay that restamps every row keeps the snooze effective. A
 * new reply (different text) is not held. The first notification is never affected; only
 * the reminder ladder is. Choosing this finer scope also withdraws the workspace's
 * whole-workspace mute for the day, so the person's last choice applies.
 */
export function snoozeQuestionNudgeReply(
  target: QuestionNudgeReplyTarget,
  day: string = localDateKey(Date.now()),
): Promise<void> {
  if (!target.agentId || !target.replyFingerprint) return Promise.resolve();
  const version = localVersion;
  const reset = resetVersion;
  pending = pending.then(async () => {
    const values = await savePreferences((current) => ({
      ...current,
      preferences: {
        ...current.preferences,
        ...(target.workspaceId ? {
          questionNudgeSnoozes: (current.preferences.questionNudgeSnoozes ?? [])
            .filter(entry => entry.workspaceId !== target.workspaceId),
        } : {}),
        questionNudgeReplySnoozes: [
          ...(current.preferences.questionNudgeReplySnoozes ?? [])
            .filter(entry => !sameReplySnooze(entry, target)),
          {
            agentId: target.agentId,
            replyFingerprint: target.replyFingerprint,
            lastUserMessageAt: target.lastUserMessageAt ?? null,
            day,
          },
        ].slice(-100),
      },
      legacyMigrated: true,
    }));
    applySavedPreferences(values, version, reset);
  }).catch(() => { /* A failed write leaves the reply unsnoozed; the next attempt can retry. */ });
  return pending;
}

/** Hold one replay-stable reply until an absolute time, or cancel that hold. */
export function setQuestionNudgeReplyDelay(
  target: QuestionNudgeReplyTarget,
  until: number | null,
  now: number = Date.now(),
): Promise<void> {
  if (!target.agentId || !target.replyFingerprint) return Promise.resolve();
  if (until !== null && (!Number.isFinite(until) || until <= now)) return Promise.resolve();
  const version = localVersion;
  const reset = resetVersion;
  pending = pending.then(async () => {
    const values = await savePreferences(current => {
      const delays = (current.preferences.questionNudgeReplyDelays ?? [])
        .filter(entry => !sameReplySnooze(entry, target) && (until === null || entry.until > now));
      if (until !== null) delays.push({
        agentId: target.agentId,
        replyFingerprint: target.replyFingerprint,
        lastUserMessageAt: target.lastUserMessageAt ?? null,
        until,
      });
      return {
        ...current,
        preferences: { ...current.preferences, questionNudgeReplyDelays: delays },
        legacyMigrated: true,
      };
    });
    applySavedPreferences(values, version, reset);
  }).catch(() => { /* Leave the stored and displayed hold as it was if the write fails. */ });
  return pending;
}

export function saveDismissedOptionReply(agentId: string, at: number): Promise<void> {
  const version = localVersion;
  const reset = resetVersion;
  pending = pending.then(async () => {
    const values = await savePreferences((current) => ({
      ...current,
      preferences: {
        ...current.preferences,
        dismissedOptionReplies: [
          ...(current.preferences.dismissedOptionReplies ?? []).filter(entry => entry.agentId !== agentId || entry.at !== at),
          { agentId, at },
        ].slice(-100),
      },
      legacyMigrated: true,
    }));
    applySavedPreferences(values, version, reset);
  }).catch(() => { /* Dismissal remains effective locally if persistence fails. */ });
  return pending;
}

/**
 * Today's Answer queue triage record, as of the last settings read. Throws while the
 * settings have not answered yet, so the queue keeps this visit's marks instead of
 * treating an unknown record as empty. A record written on another local day is not this
 * day's, so a stale day never marks a row.
 */
export function getStoredQueueTriage(day: string = localDateKey(Date.now())): QueueTriageRecord {
  if (!ready) throw new SettingsFailure(STARTUP_MESSAGES.settingsRead);
  const stored = preferences.answerQueueTriage;
  if (!stored || stored.day !== day) return emptyQueueTriageRecord(day);
  return { day, skipped: [...stored.skipped], seen: [...stored.seen] };
}

/**
 * One revision-checked read-modify-write of today's record. A failed read or write leaves
 * the in-memory marks of the visit untouched: the queue then behaves as it did before the
 * record existed, and it never reports an error for it.
 */
function writeQueueTriage(
  day: string,
  change: (record: QueueTriageRecord) => QueueTriageRecord,
): Promise<void> {
  if (!ready) return Promise.resolve();
  const version = localVersion;
  const reset = resetVersion;
  pending = pending.then(async () => {
    const values = await savePreferences((current) => {
      const stored = current.preferences.answerQueueTriage;
      const base = stored && stored.day === day ? stored : emptyQueueTriageRecord(day);
      const next = change({ day, skipped: [...base.skipped], seen: [...base.seen] });
      return {
        ...current,
        preferences: { ...current.preferences, answerQueueTriage: next },
        legacyMigrated: true,
      };
    });
    applySavedPreferences(values, version, reset);
  }).catch(() => { /* The visit keeps its own marks when the write fails. */ });
  return pending;
}

/** Remember one skipped or opened row for the local day; best effort. */
export function rememberQueueTriage(
  kind: QueueTriageKind,
  hash: string,
  day: string = localDateKey(Date.now()),
): Promise<void> {
  return writeQueueTriage(day, record => (kind === "skipped"
    ? { ...record, skipped: addQueueTriageHash(record.skipped, hash) }
    : { ...record, seen: addQueueTriageHash(record.seen, hash) }));
}

/** Forget the given hashes: those rows are waiting again, or the day was cleared. */
export function forgetQueueTriage(
  kind: QueueTriageKind,
  hashes: readonly string[],
  day: string = localDateKey(Date.now()),
): Promise<void> {
  if (!hashes.length) return Promise.resolve();
  return writeQueueTriage(day, record => (kind === "skipped"
    ? { ...record, skipped: removeQueueTriageHashes(record.skipped, hashes) }
    : { ...record, seen: removeQueueTriageHashes(record.seen, hashes) }));
}

/** Empty today's record; the queue clears its own marks in the same action. */
export function clearQueueTriage(day: string = localDateKey(Date.now())): Promise<void> {
  return writeQueueTriage(day, () => emptyQueueTriageRecord(day));
}

export function getOptionAnswerDraft(agentId: string, at: number): { block?: string } | undefined {
  const key = `${agentId}\u0000${at}`;
  const entry = answerDrafts[key] as AnswerDraft | undefined;
  if (!entry) return undefined;
  return dirtyAnswerBlocks.has(key) ? { ...entry, block: dirtyAnswerBlocks.get(key) } : entry;
}

export function saveOptionAnswerDraft(agentId: string, at: number, block: string | null, draft?: AnswerDraft): Promise<void> {
  const key = `${agentId}\u0000${at}`;
  const value = block ?? undefined;
  if (!answerDrafts[key] && draft) answerDrafts[key] = draft;
  dirtyAnswerBlocks.set(key, value);
  return enqueue(values => {
    const entry = values.answerDrafts?.[key] ?? draft;
    if (!entry) return values;
    return { ...values, answerDrafts: { ...values.answerDrafts, [key]: { ...entry, block: value } } };
  });
}

export function resetEnhancerPreferences(): Promise<void> {
  localVersion += 1;
  resetVersion += 1;
  pendingPreferenceVersions.clear();
  preferences = { ...DEFAULT_PREFERENCES };
  publish();
  // SDK reset would also clear the migration marker, so write an empty set of
  // explicit choices instead. Each platform then uses its own defaults.
  return enqueue(() => ({ preferences: {}, legacyMigrated: true, answerDrafts: {} }));
}

export function subscribeEnhancerPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useEnhancerPreferences(): EnhancerPreferences {
  return useSyncExternalStore(subscribeEnhancerPreferences, getEnhancerPreferences, getEnhancerPreferences);
}

export function useEnhancerPreferencesError(): string | null {
  return useSyncExternalStore(subscribeEnhancerPreferences, getEnhancerPreferencesError, getEnhancerPreferencesError);
}
