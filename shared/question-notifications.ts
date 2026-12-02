/**
 * "Question notifications" rules (v1).
 *
 * Scope: one Paseo notification when an agent reply that asks lettered questions is
 * waiting for an answer. The daemon sends it in the background, without a screen being
 * open. The plugin does not render the conversation and does not answer anything.
 *
 * 1. What counts as a new question. The question set is exactly the one the "unanswered
 *    questions" rules (v2, `shared/unanswered-questions.ts`) already recognise, read from
 *    one latest timeline page per conversation: the conversation is a top-level agent with
 *    activity inside the seven-day window, its agent is not `running`, its latest assistant
 *    reply is accepted by the shared option-card reader, and no human user message follows
 *    that reply. This module never re-parses a reply and never adds a second definition of
 *    a card. A conversation whose latest reply carries no lettered questions is never
 *    notified, even when an earlier reply carried some.
 *
 * 2. State the server cannot see. Two answer-card states live only in the client:
 *    - "Not options" (a dismissed card). The dismissal list is written to host settings
 *      (`preferences.dismissedOptionReplies`), so the daemon reads it at send time and a
 *      card dismissed before the scan is not notified. A dismissal made after a
 *      notification was sent cannot recall it.
 *    - A send that is counting down or in flight. The daemon cannot see it; a notification
 *      can therefore arrive while the person is holding or sending an answer. It is sent
 *      at most once per reply (rule 4) and changes nothing in the card or the block.
 *
 * 3. Startup baseline: identity, never time. A waiting reply's identity is its conversation,
 *    a hash of the reply text and the person's own message sequence (rule 4); its own
 *    timestamp and the host's activity stamps are never compared with the start instant. Two
 *    cases decide whether a waiting reply was already there when the plugin was installed:
 *    - The identity file (rule 4) names the reply: it has been seen and is not notified. This
 *      is the normal case across a restart.
 *    - The file does not name it. The plugin records the instant it was first installed in
 *      the file: the first scan writes it, and every later start reads it back instead of
 *      using its own start instant. The reply is old when the last message the person wrote
 *      before it, read from the latest page, is at or before that instant. When the page
 *      carries only automation on the user side, the reply is old too: the host moves
 *      `lastUserMessageAt` for any user message, including one another plugin or a
 *      coordinator submits (`packages/server/src/server/agent/agent-manager.ts:5886` for a
 *      live user message and `:6252` for any submitted prompt, Paseo v0.18.2), so that stamp
 *      alone cannot tell the person's message from automation. A page with no user message at
 *      all falls back to `lastUserMessageAt` against the install instant. A reply not in the
 *      file whose person's message is after the install instant is new, including one that
 *      arrived while the plugin was off; its identity is put in the file before the
 *      notification is sent.
 *    `lastUserMessageAt` is a host fact that an ACP `session/load` replay does not touch: the
 *    replay goes through the `fromHistory` branch, which records the timeline and returns
 *    before the assignment (`:5875-5886`). A reload restores it from the stored record
 *    (`packages/server/src/server/agent/agent-loading.ts:116-120` passes
 *    `extractTimestamps(record)`, `persistence-hooks.ts:146-148` reads
 *    `record.lastUserMessageAt`, `agent-manager.ts:5046` initialises it), and the projections
 *    carry it unchanged (`agent-projections.ts:95` for a live agent, `:293` and `:316` for a
 *    stored one).
 *    Known limitation: any reply whose person's last message is at or before the install
 *    instant is treated as old and is never announced, even when the reply itself is newer:
 *    a turn that was already running when the plugin was installed, or one a schedule
 *    started while the plugin was off without the person writing during that time. Once the
 *    identity file names a reply, later starts announce replies that arrived while the
 *    plugin was off when the person's message is later than the install instant.
 *    The first scan no longer has to read every conversation to build this baseline: with a
 *    state file the identity set decides, and without one the recorded install instant
 *    decides whenever a conversation is finally read. A conversation outside the
 *    steady-state window is therefore still classified correctly when a later scan reads it,
 *    in the same process or after a restart.
 *
 * 4. Once per reply, across restarts. A reply's identity is `agentId` and a hash of the reply
 *    text together with the number of the person's own messages that precede it on the latest
 *    page (`questionNotificationKey`). That number moves exactly when the person speaks, so
 *    the same words asked again after an answer are a new question; an ACP replay reproduces
 *    the message sequence unchanged even though it rewrites the reply instant and the
 *    activity stamps, so a replay keeps the same identity. The reply instant, the
 *    conversation's activity and every other clock value are not part of the identity. The
 *    newest 500 identities are kept in a small JSON file in the plugin's
 *    data directory (`<Paseo home>/plugin-data/clear-chat/question-notifications.json`,
 *    beside the history archive); it is not part of the person's settings. The file is
 *    written through a same-directory temporary file, fsynced and renamed into place, like
 *    the decision ledger's `decisions-YYYY-MM.json` (`server/history-archive.ts`), and
 *    writes are debounced within one scan. A write failure is logged once and the in-memory
 *    set stays authoritative, so a read-only data directory never stops a notification. A
 *    file whose bytes do not parse, carry another version or shape, or cannot be read at all
 *    is treated as no file (rule 3) and logged once; it is never half-trusted. When the set
 *    grows past 500, the oldest identity is dropped first, except one whose conversation is
 *    still waiting in the scan that caused the write: a waiting reply never loses its
 *    identity to the cap. An identity is put in the set before the host is asked to send,
 *    so two scans cannot both send it. When a scan successfully reads a conversation and its
 *    latest reply is no longer the waiting reply whose identity was stored (the person
 *    answered, or the agent replied again), that conversation's identities are dropped, so
 *    the same words asked again later are a new question. A read that failed or was left
 *    unchecked drops nothing. The file lives in the plugin's data directory and has no
 *    separate cleanup step; the history archive stored there has none either.
 *
 * 5. Several at once. One scan sends at most one notification. When more than one
 *    conversation has a new question set, they are merged: the longest wait is named in
 *    the title and body, and the rest are counted. The count is conversations, not
 *    questions; the named conversation's own question count is written next to it.
 *
 * 6. Title and body. The text follows the interface language stored in
 *    `preferences.notificationLanguage`: `en`, `zh-CN`, `ja`, falling back to English when
 *    the value is missing or unknown. A client load never overwrites a stored language; when
 *    no value is stored it seeds its own interface language on connect, so a first
 *    notification is written in the language the person is using. The stored value is
 *    replaced only when the interface language actually changes or when the settings page is
 *    opened. Two clients with different languages therefore do not flip the value on every
 *    load, and the last explicit choice wins. The title carries the
 *    conversation's title (or a language's "a conversation" when the host has none) or, for
 *    several, the number of conversations. The body carries the number of questions and the
 *    first question's title. The first question's title is cut to 80 units and the whole
 *    title and body are cut below the host's limits (160 and 500 UTF-16 units, the unit the
 *    host counts), never splitting a surrogate pair.
 *
 * 7. The tap opens the conversation: `open: { type: "agent", agentId }` of the named row.
 *    The host suppresses the banner while a visible client that was active in the last
 *    three minutes is already focused on that agent, so the person is not told about the
 *    reply they are reading.
 *
 * 8. The setting. `preferences.showQuestionNotifications` on (the default) allows the
 *    notification; an explicit off stops it. Settings that cannot be read are treated as
 *    off for this scan: a person who turned the switch off is never notified because the
 *    file was temporarily unreadable. Nothing else is gated on the setting.
 *
 * 9. Host answers and failures. `sent` and `deduplicated` count as delivered and mark the
 *    reply seen. `rate_limited`, a thrown error, a send that has not answered after ten
 *    seconds, and any other status only write one log line: no immediate retry and no loop.
 *    The next scheduled scan may try the same reply once more, and after two failed attempts
 *    the reply is marked seen so a broken sender cannot be retried for the life of the
 *    process.
 *
 * 10. Frequency and budget. A scan runs about every minute, and one extra scan is
 *     scheduled two seconds after an agent turn ends (the moment a reply lands), coalesced
 *     so a burst of turns adds at most one; a child or background agent's turn adds none.
 *     Scans never overlap within the notification loop: a scan already running answers a
 *     second request with its own result. One scan may spend 4 seconds reading timelines and
 *     reads one latest page per conversation, never an older page. Every scan reads at most
 *     the 40 most recently active candidates; rule 3 no longer needs a special first scan
 *     that reads every conversation, because an old reply is recognised by identity in the
 *     state file (or by `lastUserMessageAt` on a first install) whenever its conversation is
 *     read. The directory is asked for non-archived entries only and the walk stops at the
 *     seven-day edge; its answer is reused for a few seconds, unless a turn just
 *     ended in an agent the reused answer does not carry. A conversation outside the cap
 *     has no new reply by definition (a new reply moves its activity stamp to the top).
 *     Every candidate read has a fixed cap (one second, never past the scan deadline) and at
 *     most four reads run at once across the whole process: the screen's RPC and this scan
 *     share the same four lanes, and time a scan spends queued for a lane counts against its
 *     own deadline. A lane belongs to the host read, not to the scan that asked for it: a read
 *     the scan stopped waiting for keeps its lane until the host answers it or the host's own
 *     request timeout ends, and a later scan shares that read instead of starting a duplicate.
 *     One conversation whose read never settles occupies one lane while the candidates behind
 *     it are still read. A read whose cap runs out is named unchecked and its conversation
 *     moves behind the others for a minute, so a later scan reads it again; a candidate the
 *     deadline leaves unread, including one the cooldown moved behind the others, is named
 *     unchecked too. A directory that was only partly listed, and the
 *     number of reads that did not finish, are written to the log once per scan. `stop()` ends
 *     the plugin's work at once: a scan already running checks before it asks the host for
 *     anything, so no notification is sent after the plugin stopped, and the loop timer is not
 *     rescheduled.
 *
 * 11. Paseo's own notification. The host itself announces a finished agent, and its defaults
 *     are the same on web, desktop and the mobile app: every event is on except
 *     `agentFinished` and `terminalFinished` (`packages/protocol/src/notification-preferences.ts:39-52`,
 *     `packages/app/src/hooks/use-settings/storage.ts:182`). One surface differs: a mobile
 *     push token registered without preferences (an app older than 0.18) keeps the legacy
 *     filter, where `agentFinished` is true (`packages/server/src/server/push/index.ts:17-33,66-75`).
 *     The `shouldNotify` field on an `agent_attention_required` frame is not the popup
 *     decision. The server builds a plan over the clients that subscribed to notifications
 *     (`packages/server/src/server/websocket-server.ts:3156-3199`): a client counts as present
 *     for 180 seconds after its last activity, a present client that is app-visible and
 *     focused on that agent suppresses the notice entirely, otherwise the most recently
 *     active present client is the in-app recipient and its frame carries `shouldNotify:
 *     true`, and with no present client the server pushes to phones
 *     (`packages/server/src/server/agent-attention-policy.ts:3,42-76`). The app turns such a
 *     frame into an OS notification only when the app is not actively visible on that
 *     agent, the `agentFinished` preference is on, that finish has not been shown yet, and
 *     the surface can show one (desktop host or granted browser permission; native apps
 *     receive remote push only) (`packages/app/src/contexts/session-context.tsx:401-407`,
 *     `packages/app/src/contexts/session-notifications.ts:108-172`,
 *     `packages/app/src/utils/os-notifications.ts:144-171`). A plugin notification becomes one
 *     only when its frame says `shouldNotify` and plugin notifications are enabled and not
 *     muted (`packages/app/src/contexts/session-context.tsx:601-608`,
 *     `packages/app/src/contexts/session-notifications.ts:205-234`), which is the default. This
 *     plugin cannot read those client-side preferences, so it does not try to suppress the
 *     host's notice. It says something else instead: it fires only for a latest reply the
 *     option-card reader accepts (the host's notice covers every finished turn), its body is
 *     the question count and the first question's title rather than the reply text, and the
 *     host suppresses this plugin's notification while a visible client is focused on the
 *     target agent. With the defaults a question reply raises one banner, this plugin's; a
 *     person who turns the host's finished notice on, or a pre-0.18 mobile token without
 *     stored preferences, can see two: a generic one and one that names the questions. That
 *     is the one overlap this feature accepts.
 *
 * 12. Not in this feature: push-notification registration, per-conversation muting, an
 *     in-app banner, a notification for a reply without lettered questions, or a guarantee
 *     that a reply edited in place never sends a second notification (the reply text is
 *     part of the identity, so an edit is a new key).
 */

/** One scan about every minute (rule 10). */
export const QUESTION_NOTIFICATION_INTERVAL_MS = 60_000;
/** The first scan waits while the daemon finishes starting (rule 10). */
export const QUESTION_NOTIFICATION_FIRST_DELAY_MS = 15_000;
/** An agent turn ended: look for its reply once, shortly after. */
export const QUESTION_NOTIFICATION_TRIGGER_DELAY_MS = 2_000;
/** Milliseconds one scan may spend reading timelines (rule 10). */
export const QUESTION_NOTIFICATION_BUDGET_MS = 4_000;
/** A host send that has not answered in this long counts as a failed attempt (rule 9). */
export const QUESTION_NOTIFICATION_SEND_TIMEOUT_MS = 10_000;
/** The most recently active conversations one scan reads (rule 10). */
export const QUESTION_NOTIFICATION_MAX_CONVERSATIONS = 40;
/** Reply identities kept in the state file; the oldest not-waiting one is dropped first (rule 4). */
export const QUESTION_NOTIFICATION_SEEN_LIMIT = 500;
/** Failed sends tolerated per reply before it is marked seen (rule 9). */
export const QUESTION_NOTIFICATION_MAX_ATTEMPTS = 2;

/** One conversation's new question set, as the daemon scan reports it. */
export interface QuestionNotificationRow {
  agentId: string;
  title: string | null;
  /** Milliseconds of the reply that asked. */
  askedAt: number;
  questionCount: number;
  firstQuestionTitle: string;
  /** Hash of the reply text; with `agentId` it names one reply, whatever its timestamp. */
  replyFingerprint: string;
  /** The person's last own message before the reply, read from the page (rule 3). */
  lastHumanMessageAt: number | null;
  /** The page carries an automation message on the user side (rule 3). */
  sawMachineMessage: boolean;
  /** The directory's latest user message, automation included (rule 3). */
  lastUserMessageAt: number | null;
}

export type QuestionNotificationLanguage = "en" | "zh-CN" | "ja";

/** One answer-card dismissal, as the client stores it in host settings. */
export interface QuestionNotificationDismissal {
  agentId: string;
  at: number;
}

/** Rule 4: the conversation and the reply text hash, never a clock value. */
export function questionNotificationKey(row: {
  agentId: string;
  replyFingerprint: string;
}): string {
  return `${row.agentId}\u0000${row.replyFingerprint}`;
}

/**
 * Rule 3, first install only: a waiting reply was already there when this process started
 * when the conversation's last user message is null or not later than the start instant.
 * A missing field is treated as "before start-up": the plugin must not announce an old
 * question because the host could not tell it when the person last spoke.
 */
export function questionWasWaitingAtStartup(
  lastUserMessageAt: number | null | undefined,
  startedAt: number,
): boolean {
  if (lastUserMessageAt === null || lastUserMessageAt === undefined) return true;
  if (!Number.isFinite(lastUserMessageAt) || !Number.isFinite(startedAt)) return true;
  return lastUserMessageAt <= startedAt;
}

/**
 * Rule 3: was this waiting reply already there when the plugin was installed?
 *
 * The directory's `lastUserMessageAt` is the host's reply-stable stamp, but the host moves
 * it for any user message, including one another plugin or a coordinator submits. The
 * person's own messages read from the page are the only ones that can make an old card new:
 * when the page carries one, its instant decides; when the page carries only automation, the
 * card is old; only a page with no user message at all falls back to the directory stamp.
 */
export function questionWasWaitingBefore(
  row: {
    lastUserMessageAt: number | null | undefined;
    lastHumanMessageAt: number | null | undefined;
    sawMachineMessage?: boolean;
  },
  installedAt: number,
): boolean {
  const human = row.lastHumanMessageAt;
  if (human !== null && human !== undefined) {
    if (!Number.isFinite(human) || !Number.isFinite(installedAt)) return true;
    return human <= installedAt;
  }
  if (row.sawMachineMessage === true) return true;
  return questionWasWaitingAtStartup(row.lastUserMessageAt, installedAt);
}

/** Rule 8: a missing value is on; only an explicit false turns the notification off. */
export function questionNotificationsEnabled(value: unknown): boolean {
  return value !== false;
}

/** Rule 6: the interface language, or English when the stored value is unknown. */
export function questionNotificationLanguage(value: unknown): QuestionNotificationLanguage {
  return value === "zh-CN" || value === "ja" ? value : "en";
}

/**
 * Rules 3, 4 and 2: the rows a scan may notify. The caller passes every row the scan
 * found; this keeps the ones not already in the identity set and not dismissed.
 */
export function selectNewQuestionRows(
  rows: readonly QuestionNotificationRow[],
  options: {
    seen: { has(key: string): boolean };
    dismissed?: readonly QuestionNotificationDismissal[];
  },
): QuestionNotificationRow[] {
  const dismissed = options.dismissed ?? [];
  return rows.filter(row => {
    const key = questionNotificationKey(row);
    if (options.seen.has(key)) return false;
    return !dismissed.some(entry => entry.agentId === row.agentId && entry.at === row.askedAt);
  });
}

const FIRST_QUESTION_MAX = 80;
/**
 * The title and body are cut below the host's own limits (160 and 500 characters). They are
 * exported so a test can pin them; with one conversation name capped at 80 code points a
 * normal title never reaches 150, so only the constant itself proves the margin.
 */
export const QUESTION_NOTIFICATION_TITLE_MAX = 150;
export const QUESTION_NOTIFICATION_BODY_MAX = 480;

interface LanguageText {
  titleOne: string;
  titleMany: string;
  bodyOne: string;
  bodyMany: string;
  bodyOneNoFirst: string;
  bodyManyNoFirst: string;
  untitled: string;
  questionOne: string;
  questionMany: string;
}

const TEXT: Record<QuestionNotificationLanguage, LanguageText> = {
  en: {
    titleOne: "Questions waiting in “{title}”",
    titleMany: "{count} conversations are waiting for an answer",
    bodyOne: "{questions} · {first}",
    bodyMany: "“{title}” · {questions} · {first} · and {more} more",
    bodyOneNoFirst: "{questions}",
    bodyManyNoFirst: "“{title}” · {questions} · and {more} more",
    untitled: "a conversation",
    questionOne: "1 question",
    questionMany: "{count} questions",
  },
  "zh-CN": {
    titleOne: "「{title}」有题在等你回答",
    titleMany: "有 {count} 个对话在等你回答",
    bodyOne: "{questions} · {first}",
    bodyMany: "「{title}」· {questions} · {first} · 另有 {more} 个",
    bodyOneNoFirst: "{questions}",
    bodyManyNoFirst: "「{title}」· {questions} · 另有 {more} 个",
    untitled: "一个对话",
    questionOne: "1 道题",
    questionMany: "{count} 道题",
  },
  ja: {
    titleOne: "「{title}」に回答待ちの質問があります",
    titleMany: "{count} 件の会話が回答を待っています",
    bodyOne: "{questions} · {first}",
    bodyMany: "「{title}」· {questions} · {first} · ほかに {more} 件",
    bodyOneNoFirst: "{questions}",
    bodyManyNoFirst: "「{title}」· {questions} · ほかに {more} 件",
    untitled: "ある会話",
    questionOne: "質問 1 件",
    questionMany: "質問 {count} 件",
  },
};

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
}

/**
 * Cut to `max` UTF-16 units (the unit the host's 160/500 limits count), never splitting a
 * surrogate pair, with one ellipsis when something was cut.
 */
export function truncateNotificationText(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const budget = Math.max(0, max - 1);
  let kept = "";
  for (const character of flat) {
    if (kept.length + character.length > budget) break;
    kept += character;
  }
  return `${kept}…`;
}

function conversationName(row: QuestionNotificationRow, text: LanguageText): string {
  const title = row.title?.replace(/\s+/g, " ").trim();
  return title ? truncateNotificationText(title, FIRST_QUESTION_MAX) : text.untitled;
}

function questionPhrase(row: QuestionNotificationRow, text: LanguageText): string {
  return fill(row.questionCount === 1 ? text.questionOne : text.questionMany, { count: row.questionCount });
}

/**
 * Rule 6. The rows are expected longest wait first (`sortUnansweredRows`). Returns null for
 * an empty list; the caller never sends an empty notification.
 */
export function formatQuestionNotification(
  rows: readonly QuestionNotificationRow[],
  language: QuestionNotificationLanguage,
): { title: string; body: string; agentId: string } | null {
  const first = rows[0];
  if (!first) return null;
  const text = TEXT[language] ?? TEXT.en;
  const name = conversationName(first, text);
  const questions = questionPhrase(first, text);
  const firstQuestion = first.firstQuestionTitle
    ? truncateNotificationText(first.firstQuestionTitle, FIRST_QUESTION_MAX)
    : "";
  const more = rows.length - 1;
  const titleTemplate = rows.length === 1 ? text.titleOne : text.titleMany;
  const title = fill(titleTemplate, { title: name, count: rows.length });
  const bodyTemplate = rows.length === 1
    ? (firstQuestion ? text.bodyOne : text.bodyOneNoFirst)
    : (firstQuestion ? text.bodyMany : text.bodyManyNoFirst);
  const body = fill(bodyTemplate, { title: name, questions, first: firstQuestion, more });
  return {
    title: truncateNotificationText(title, QUESTION_NOTIFICATION_TITLE_MAX),
    body: truncateNotificationText(body, QUESTION_NOTIFICATION_BODY_MAX),
    agentId: first.agentId,
  };
}
