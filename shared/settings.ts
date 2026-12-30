import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { confirmedAnswerChangeSchema } from "./answer-followup";
import { answerMessageIdSchema, answerTurnOutcomeSchema } from "./answer-outcome";
import { QUEUE_TRIAGE_HASH_PATTERN, QUEUE_TRIAGE_LIMIT } from "./answer-queue-triage";
import { pinnedOptionKey } from "./pinned-option";

export const PRESENTATION_SETTINGS_SCREEN_ID = "chat-presentation";

export const customAccentSchema = z.string().trim()
  .regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, "Enter a HEX colour as #RGB or #RRGGBB.")
  .transform((value) => {
    const hex = value.slice(1).toLowerCase();
    return `#${hex.length === 3 ? [...hex].map((channel) => channel + channel).join("") : hex}`;
  });

// Store explicit choices only so resets can restore defaults without replaying
// legacy browser settings. Text size is shared by all clients of this host.
const localDayKeySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * One reply snooze. The stable shape (conversation, reply-text hash, directory user
 * message, day) survives a host replay. The second shape is what the first build of this
 * feature wrote; it is still read for the same reply on the same day, and the client
 * replaces it when the person chooses again.
 */
const replySnoozeSchema = z.union([
  z.object({
    agentId: z.string().min(1),
    replyFingerprint: z.string().min(1),
    lastUserMessageAt: z.number().finite().nullable(),
    day: localDayKeySchema,
  }),
  z.object({
    agentId: z.string().min(1),
    askedAt: z.number().finite(),
    day: localDayKeySchema,
  }),
]);

/**
 * The list is capped at the newest 100 entries on read, never rejected for its length: an
 * over-long document (a hand-edited file, or a writer that did not trim) must not make the
 * whole settings document unreadable and stop every notification scan.
 */
const replySnoozeListSchema = z.array(replySnoozeSchema).transform(entries => entries.slice(-100));

const replyDelaySchema = z.object({
  agentId: z.string().min(1),
  replyFingerprint: z.string().min(1),
  lastUserMessageAt: z.number().finite().nullable(),
  until: z.number().finite().positive(),
});

export type QuestionNudgeReplyDelay = z.output<typeof replyDelaySchema>;

export const questionNudgeReplyDelaysSchema = z.array(z.unknown()).transform(entries => {
  const delays: QuestionNudgeReplyDelay[] = [];
  for (const entry of entries) {
    const parsed = replyDelaySchema.safeParse(entry);
    if (parsed.success) delays.push(parsed.data);
  }
  return delays;
}).catch(() => []);

/**
 * The Answer queue's skip and seen marks: the newest 200 hashes are kept, and a longer
 * document (a hand-edited file, or a writer that did not trim) is truncated on read rather
 * than rejected, so a long record can never make the whole settings document unreadable.
 */
const queueTriageHashesSchema = z.preprocess(
  value => Array.isArray(value) ? value.slice(-QUEUE_TRIAGE_LIMIT) : value,
  z.array(z.string().regex(QUEUE_TRIAGE_HASH_PATTERN)).max(QUEUE_TRIAGE_LIMIT),
).default([]);

export const preferenceOverridesSchema = z.object({
  accent: z.enum(["host", "jade", "violet", "amber", "rose"]).optional(),
  // Keep the existing enum readable by older clients; they ignore these fields.
  customAccent: customAccentSchema.optional(),
  customAccentEnabled: z.boolean().optional(),
  // Accepted so settings files written by older builds still parse; the UI font
  // now follows the host and this value changes nothing.
  uiFont: z.enum(["inter", "system"]).optional(),
  // Accepted so settings files written by older builds still parse; code text
  // now uses one system stack and these two values change nothing.
  codeFont: z.enum(["code", "plain"]).optional(),
  codeFontFamily: z.enum(["host", "iosevka", "menlo", "consolas", "fira-code", "cascadia-code"]).optional(),
  textScale: z.number().transform((value) => Math.min(1.35, Math.max(0.85, value))).optional(),
  frostedGlass: z.boolean().optional(),
  pointerGlow: z.boolean().optional(),
  enhancedUserBubble: z.boolean().optional(),
  foldMessagePrefixes: z.string().optional(),
  selectionActions: z.boolean().optional(),
  assistantMarkdown: z.boolean().optional(),
  codeBlockOpen: z.boolean().optional(),
  markdownVariant: z.enum(["document", "compact", "terminal"]).optional(),
  foldFinishedSteps: z.boolean().optional(),
  collapsedStepAction: z.enum(["details", "inline"]).optional(),
  foldLongOutputAfter: z.union([z.literal(10), z.literal(15), z.literal(30), z.literal("never")]).optional(),
  answerStyle: z.enum(["none", "concise", "formal", "casual", "oneLine"]).optional(),
  savedReplies: z.array(z.string()).optional(),
  autoFillAnswer: z.boolean().optional(),
  showAnswerCard: z.boolean().optional(),
  sendHold: z.boolean().optional(),
  cardIntroSeen: z.boolean().optional(),
  /** Show whether the agent picked the sent answer up; on unless stored off. */
  showAnswerReceipt: z.boolean().optional(),
  /** The "last time you answered this" line on an answer card; on unless stored off. */
  showLastDecision: z.boolean().optional(),
  /** One full option sentence for this host, or null when unpinned. */
  pinnedOptionText: z.string().refine(text => pinnedOptionKey(text) !== null).nullable().optional().catch(null),
  /** Let the agent call the read-only project-decisions tool; on unless stored off. */
  allowProjectDecisionLookup: z.boolean().optional(),
  /** One Paseo notification when a reply asks lettered questions; on unless stored off. */
  showQuestionNotifications: z.boolean().optional(),
  /** Also announce a question the plugin watched appear in a conversation with no user
   *  message; on unless stored off. */
  questionNotifyWithoutUserMessage: z.boolean().optional(),
  /** A separate opt-in for new host permission requests. */
  showApprovalNotifications: z.boolean().optional(),
  approvalNotificationHintSeen: z.boolean().optional(),
  /** Sidebar unanswered counts; on unless stored off. */
  showUnansweredCounts: z.boolean().optional(),
  foldAnswerCardAnswers: z.boolean().optional(),
  /** Fold identical messages sent more than once on a day; on unless stored off. */
  foldRepeatedMessages: z.boolean().optional(),
  /** Two grey lines above the card; on unless stored off. */
  showAnswerContext: z.boolean().optional(),
  /** The interface language the notification text follows; written by a connected client. */
  notificationLanguage: z.enum(["en", "zh-CN", "ja"]).optional(),
  /** Remind again after 30 minutes; on unless stored off. */
  questionNudgeAfter30Minutes: z.boolean().optional(),
  /** Remind again after 2 hours; off unless stored on. */
  questionNudgeAfter2Hours: z.boolean().optional(),
  /** Local `HH:MM`; both ends must parse and differ for quiet hours to apply. */
  questionNudgeQuietStart: z.string().max(5).optional(),
  questionNudgeQuietEnd: z.string().max(5).optional(),
  /** Workspaces muted for the rest of one local day. */
  questionNudgeSnoozes: z.array(z.object({
    workspaceId: z.string().min(1),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })).max(100).optional(),
  /** Replies muted for the rest of one local day, keyed by conversation and reply identity.
   *  The newest 100 are kept; a longer document is truncated on read, not rejected. */
  questionNudgeReplySnoozes: replySnoozeListSchema.optional(),
  /** Absolute deadlines for the reminder of one stable reply. */
  questionNudgeReplyDelays: questionNudgeReplyDelaysSchema.optional(),
  showJumpChips: z.boolean().optional(),
  keepItemLineBreaks: z.boolean().optional(),
  dismissedOptionReplies: z.array(z.object({ agentId: z.string(), at: z.number().finite() })).max(100).optional(),
  /** The Answer queue's skip and seen marks for one local day; absent means none. */
  answerQueueTriage: z.object({
    day: localDayKeySchema,
    skipped: queueTriageHashesSchema,
    seen: queueTriageHashesSchema,
  }).optional().catch(undefined),
  delegatedTools: z.string().optional(),
  delegatedCodeBlocks: z.string().optional(),
  hiddenTools: z.string().optional(),
});

// Unfinished answer-card drafts survive a reload here. One entry per card
// (agent plus reply timestamp); the value carries its own schema number so a
// shape change can drop old entries instead of migrating or guessing.
export const answerDraftSchema = z.object({
  schema: z.literal(1),
  replyText: z.string().optional(),
  choices: z.record(z.string(), z.string()).default({}),
  customDrafts: z.record(z.string(), z.string()).default({}),
  customOpen: z.record(z.string(), z.boolean()).default({}),
  /** One note per question index; absent in drafts written before notes existed. */
  notes: z.record(z.string(), z.string()).optional(),
  /** Per-question Multiple overrides, explicit `true` and `false`; absent entries use the question's wording. */
  multi: z.record(z.string(), z.boolean()).optional(),
  activeQuestion: z.number().int().min(0).default(0),
  block: z.string().optional(),
  resumed: z.literal(true).optional(),
  interruptedSend: z.literal(true).optional(),
  pendingSendText: z.string().optional(),
  pendingSendPhase: z.enum(["holding", "sending", "queued"]).optional(),
  pendingSendQueued: z.literal(true).optional(),
  pendingSendAt: z.number().finite().optional(),
  pendingSendMessageId: answerMessageIdSchema.optional().catch(undefined),
  pendingSendChoices: z.record(z.string(), z.string()).optional(),
  /** Notes frozen with `pendingSendText`; the host draft's own notes are not used. */
  pendingSendNotes: z.record(z.string(), z.string()).optional(),
  /** The review segments frozen with `pendingSendText`; absent in older drafts, which hide the review. */
  pendingSendReview: z.object({
    kind: z.enum(["send", "partial"]),
    segments: z.array(z.string()).max(200),
  }).optional(),
  queueRetryMessageId: answerMessageIdSchema.optional().catch(undefined),
  ignoredAnswerTimes: z.array(z.number().finite()).optional(),
  sentAnswer: z.object({
    text: z.string(),
    sentAt: z.number().finite(),
    choices: z.record(z.string(), z.string()).default({}),
    /** Notes frozen with the sent choices; absent in records from before they were kept. */
    notes: z.record(z.string(), z.string()).optional(),
    answerAt: z.number().finite().optional(),
    messageId: answerMessageIdSchema.optional().catch(undefined),
    outcome: answerTurnOutcomeSchema.optional().catch(undefined),
  }).optional(),
  confirmedChange: confirmedAnswerChangeSchema.optional().catch(undefined),
  /** A change that has left this device but whose host row has not been claimed yet. */
  pendingChange: confirmedAnswerChangeSchema.optional().catch(undefined),
  sendUnconfirmed: z.literal(true).optional(),
}).transform(({ pendingSendPhase, ...draft }) => ({
  ...draft,
  // Accept the development build's enum on read without writing it back out.
  ...(pendingSendPhase === "queued"
    ? { pendingSendPhase: "sending" as const, pendingSendQueued: true as const }
    : pendingSendPhase ? { pendingSendPhase } : {}),
}));

export type AnswerDraft = z.output<typeof answerDraftSchema>;

// One draft entry that is not this version's shape is dropped on its own. A single
// bad or older entry must not invalidate the rest of the document: the other drafts
// and the stored preferences keep loading, and the settings page shows no error.
// The record itself is built without a prototype so a stored key such as `__proto__`
// can never reach a setter instead of being kept or dropped.
const answerDraftsSchema = z.record(z.string(), z.unknown()).transform((entries) => {
  const kept = Object.create(null) as Record<string, AnswerDraft>;
  for (const [key, value] of Object.entries(entries)) {
    const parsed = answerDraftSchema.safeParse(value);
    if (parsed.success) kept[key] = parsed.data;
  }
  return kept;
});

const presentationSchema = z.object({
  preferences: preferenceOverridesSchema.default({}),
  legacyMigrated: z.boolean().default(false),
  // A half-written or hand-edited block (null, an array, a string, a number) degrades to
  // "no drafts" instead of rejecting the whole document. The fallback is created per
  // parse: a shared object would let one degraded document write into the next.
  answerDrafts: answerDraftsSchema.optional().catch(() => ({})),
});

export const presentationSettings = defineSettings({
  id: "presentation",
  scope: "host",
  version: 2,
  schema: presentationSchema,
  // Version 1 and 2 values remain explicit choices. Drafts are an optional field
  // so older clients strip them instead of failing the schema.
  migrate: (values) => presentationSchema.parse(values),
});

export type PreferenceOverrides = z.output<typeof preferenceOverridesSchema>;
export type PresentationSettings = z.output<typeof presentationSettings.schema>;
export const presentationSettingsRpc = settingsRpc(presentationSettings.id);
