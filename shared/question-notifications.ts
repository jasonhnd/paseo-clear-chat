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
 * 3. Startup baseline. A waiting reply counts as already there when the plugin started, and
 *    is never notified, when either holds:
 *    - its own timestamp is at or before the start instant and its conversation's activity
 *      time - the directory stamp this feature sorts by - is also at or before the start
 *      instant; or
 *    - its own timestamp is at or before the start instant and an earlier scan of this
 *      process already put that same reply in the baseline because its conversation's
 *      activity was at or before the start instant then.
 *    Every other waiting reply is new, including one whose timestamp is earlier than the
 *    start instant but whose conversation first shows activity after start-up and that no
 *    earlier scan has seen: a clock that moved backwards, a provider stamp from another
 *    machine, or a turn that finished just after the plugin started must not be swallowed.
 *    The activity stamp is the later of the last user message and the host's `updatedAt`,
 *    and the host touches `updatedAt` when a foreground turn finalizes, so a reply that
 *    lands after start-up moves its conversation to the top of the directory
 *    (`packages/server/src/server/agent/agent-manager.ts:1273-1280` defines
 *    `touchUpdatedAt`; `:3815-3859` `finalizeForegroundTurn` calls it at `:3857`;
 *    `packages/server/src/server/agent/agent-projections.ts:87-95` copies the stamp into
 *    `updatedAt` and `lastActivityAt`). This covers a plugin reload, a daemon restart, and a
 *    reply that arrived while the daemon was down; no history file is needed (rule 4).
 *    One case remains: when the person opens an old conversation that no scan had listed
 *    before start-up, the host may refresh its activity stamp, so its old question can be
 *    announced once. The host suppresses the banner while that conversation is on screen.
 *    The first scan that lists the whole directory reads every candidate, so a reply that
 *    was already waiting is seen and put in the baseline even when it sits outside the
 *    steady-state 40-conversation window (rule 10).
 *
 * 4. Once per reply. A reply's identity is `agentId`, the reply timestamp, and a hash of
 *    the reply text (`questionNotificationKey`). One key is sent once while it stays in the
 *    bounded in-memory set (the newest 500 keys); it is put in the set before the host is
 *    asked, so two scans cannot both send it. A reply old enough to be pushed out of that
 *    window can be sent again. Across a restart the set is empty, but rule 3 makes every
 *    reply whose stamp and conversation activity both predate start-up a baseline, so a
 *    restart cannot repeat a notification. The set is not written to disk: there is no file
 *    to grow, corrupt, or lock, and a reply whose provider timestamp is later than the start
 *    instant, or whose conversation first shows activity after start-up without an earlier
 *    scan having seen it, is the way a restart can repeat a notification.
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
 *     reads one latest page per conversation, never an older page. The first scan that lists
 *     the whole directory reads every candidate, so the startup baseline sees every waiting
 *     reply (rule 3); after that a scan reads at most the 40 most recently active candidates.
 *     The directory is asked for non-archived entries only and the walk stops at the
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
/** Reply identities kept in memory; the oldest is dropped first (rule 4). */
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
  /** Hash of the reply text; with `agentId` and `askedAt` it names one reply. */
  replyFingerprint: string;
}

export type QuestionNotificationLanguage = "en" | "zh-CN" | "ja";

/** One answer-card dismissal, as the client stores it in host settings. */
export interface QuestionNotificationDismissal {
  agentId: string;
  at: number;
}

/** Minutes of wait are not part of the identity: the reply's own instant is. */
export function questionNotificationKey(row: {
  agentId: string;
  askedAt: number;
  replyFingerprint: string;
}): string {
  return `${row.agentId}\u0000${row.askedAt}\u0000${row.replyFingerprint}`;
}

/** Rule 3: a reply seen in the first scan at or before the start instant is a baseline. */
export function isStartupBaseline(askedAt: number, startedAt: number): boolean {
  return Number.isFinite(askedAt) && Number.isFinite(startedAt) && askedAt <= startedAt;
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
 * found; this keeps the ones that are not in the startup baseline, not already seen, and
 * not dismissed.
 */
export function selectNewQuestionRows(
  rows: readonly QuestionNotificationRow[],
  options: {
    baseline: ReadonlySet<string> | ReadonlyMap<string, number>;
    seen: ReadonlySet<string> | ReadonlyMap<string, number>;
    dismissed?: readonly QuestionNotificationDismissal[];
  },
): QuestionNotificationRow[] {
  const dismissed = options.dismissed ?? [];
  return rows.filter(row => {
    const key = questionNotificationKey(row);
    if (options.baseline.has(key)) return false;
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
