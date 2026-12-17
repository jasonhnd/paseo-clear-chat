import type { QuestionNudgeReplyDelay } from "./settings";

/**
 * "Question notifications" rules (v1).
 *
 * Scope: one Paseo notification when an agent reply that asks lettered questions is
 * waiting for an answer. The daemon sends it in the background, without a screen being
 * open. The plugin does not render the conversation and does not answer anything.
 *
 * 1. What counts as a new question. The question set is exactly the one the "unanswered
 *    questions" rules (v2, `shared/unanswered-questions.ts`) already recognise, read from
 *    one latest timeline page per top-level or foreground child agent with activity inside
 *    the seven-day window, the agent is not `running`, the newest reply that carries
 *    lettered questions is accepted by the shared option-card reader, and no human user
 *    message follows it (prose assistant replies after it do not hide it while the reader
 *    has not spoken). This module never re-parses a reply and never adds a second
 *    definition of a card. A conversation whose replies since the last human user message
 *    carry no lettered questions is never notified.
 *
 * 2. State the server cannot see. Two answer-card states live only in the client:
 *    - "Not options" (a dismissed card). The dismissal list is written to host settings
 *      (`preferences.dismissedOptionReplies`), so the daemon reads it at scan start and a
 *      card dismissed before the scan is not notified. A dismissal made while the scan is
 *      reading is seen by the next one. The scan records that reply's
 *      identity as seen as well, because the dismissal itself is keyed by the page's reply
 *      instant, which a restart's replay rewrites. A dismissal made after a notification was
 *      sent cannot recall it.
 *    - A send that is counting down or in flight. The daemon cannot see it; a notification
 *      can therefore arrive while the person is holding or sending an answer. It is sent
 *      at most once per reply (rule 4) and changes nothing in the card or the block.
 *
 * 3. Startup baseline: the directory's last user message, never a page clock. A waiting
 *    reply's identity is its conversation, a hash of the reply text and the directory's
 *    `lastUserMessageAt` (rule 4). Two cases decide whether a waiting reply was already
 *    there when the plugin was installed:
 *    - The identity file (rule 4) names the reply: it has been seen and is not notified. This
 *      is the normal case across a restart.
 *    - The file does not name it. The plugin records the instant it was first installed in
 *      the file: the first scan writes it, and every later start reads it back instead of
 *      using its own start instant. The reply is old when the conversation's
 *      `lastUserMessageAt` is null or at or before that instant. A reply whose
 *      `lastUserMessageAt` is later than the install instant is news, including one that
 *      arrived while the plugin was off; its identity is put in the file before the
 *      notification is sent.
 *    A foreground child with no user message uses its host creation instant for the
 *    install comparison only. Its reply identity still uses its own last user message.
 *    The page's row timestamps cannot answer this. A daemon restart or a cold load rebuilds
 *    the conversation through an ACP `session/load` replay, and replayed rows carry no
 *    provider instant: `acp-agent.ts:2411-2421` yields only the item, `agent-manager.ts:5472-5478`
 *    records it without a timestamp, and the timeline store stamps every row with the load
 *    instant (`agent-timeline-store.ts:155`, `timestamp: options?.timestamp ??
 *    new Date().toISOString()`). The latest page is also cut from the newest 200 projected
 *    rows, and the cut widens to the start of the span it lands in, so a rebuild can change
 *    the split (`agent-timeline-store.ts:25`, `timeline-projection.ts:467-478`); neither a
 *    page time nor a page count is stable.
 *    The directory's `lastUserMessageAt` is the host's own record and a replay does not touch
 *    it: the replay goes through the `fromHistory` branch, which records the timeline and
 *    returns before the assignment (`agent-manager.ts:5875-5886`). A reload restores it from
 *    the stored record (`agent-loading.ts:116-120` passes `extractTimestamps(record)`,
 *    `persistence-hooks.ts:146-148` reads `record.lastUserMessageAt`, `agent-manager.ts:5046`
 *    initialises it), and the projections carry it unchanged (`agent-projections.ts:95` for
 *    a live agent, `:293` and `:316` for a stored one).
 *    A conversation whose last user message is null or at or before the install instant is
 *    old unless rule 14 watched the wait appear. Once a conversation has a rule 14 marker, a
 *    moved `lastUserMessageAt` does not re-announce the same waiting reply; the first scan
 *    after an upgrade from a file without markers still follows rule 3 and can repeat one
 *    reply that was already announced if its stamp moved before the upgrade.
 *
 * 4. Once per reply, across restarts. A reply's identity is `agentId`, a hash of the reply
 *    text and the directory's `lastUserMessageAt` in milliseconds (the word `null` when the
 *    host has no user message), joined by `questionNotificationKey`. A person's answer
 *    writes a user message, so the same words asked again after an answer are a new identity
 *    and a new question; an ACP replay leaves the directory stamp alone, so a restart keeps
 *    the identity even though every page row is restamped. The reply instant, the page's row
 *    split and every other clock value are not part of the identity. The stamp is read from a
 *    listing that is not older than the reply: a scan that finds a waiting reply whose page
 *    instant is later than the listing it started with lists the directory once more (one
 *    extra listing for every row that needs it) and takes the stamp from there; a reply the
 *    second listing does not name waits for the next scan. The page instant only decides
 *    whether to look again, never what the identity is. The newest 500
 *    identities are kept in a small JSON file in the plugin's data directory
 *    (`<Paseo home>/plugin-data/clear-chat/question-notifications.json`, beside the history
 *    archive); it is not part of the person's settings. The file is written through a
 *    same-directory temporary file, fsynced and renamed into place, like the decision
 *    ledger's `decisions-YYYY-MM.json` (`server/history-archive.ts`), and writes are debounced
 *    within one scan. A write failure is logged once and the in-memory set stays
 *    authoritative, so a read-only data directory never stops a notification. A file whose
 *    bytes do not parse, carry another version or shape, or cannot be read at all is treated
 *    as no file (rule 3) and logged once; it is never half-trusted, and a file written before
 *    the install instant was recorded (version 1) is such a file too. When the set grows past
 *    500, the oldest identity is dropped first, except one whose conversation is still
 *    waiting in the scan that caused the write: a waiting reply never loses its identity to
 *    the cap. An identity is put in the set before the host is asked to send, so two scans
 *    cannot both send it; a send cancelled by `stop()` after that write is withdrawn again
 *    (rule 10). When a scan successfully reads a conversation and its latest reply is no
 *    longer the waiting reply whose identity was stored (the person answered, or the agent
 *    replied again), that conversation's identities are dropped, so the same words asked
 *    again later are a new question. A read that failed or was left unchecked drops nothing.
 *    The host is asked to send with a digest of the identity as its dedup key, so a replay
 *    that rewrites the page instant cannot make the same reply look new to the host's
 *    sixty-second window; the host rejects a key over 128 characters
 *    (`packages/server/src/server/plugins/notifications.ts:10-15,230-258`).
 *    The file lives in the plugin's data directory and has no separate cleanup step; the
 *    history archive stored there has none either.
 *
 * 5. Several at once. A workspace with new child questions gets one batch including its
 *    other new questions. Other conversations keep the single merged notification.
 *    A child that joins an already announced, still-waiting child in the same workspace
 *    shares its alert and reminder schedule.
 *    Within each batch the longest wait is named in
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
 *    several, the number of conversations. When one conversation and its project name are
 *    known, the title is `<project> · <conversation>` and a cut keeps the project name first
 *    (rule 14); a project name that cannot be read leaves the earlier sentence. The body
 *    carries the number of questions, the
 *    first question's title and previews of up to three of its options. The first question's
 *    title keeps its 80-unit cap. The whole title and body stay below the host's limits (160
 *    and 500 UTF-16 units), never splitting a surrogate pair. Option previews are dropped
 *    from the end before they can crowd out the question title or the rest of the message.
 *
 * 7. The tap opens the Answer queue with the named conversation marked, without changing
 *    which card comes first. Because the tap no longer focuses the conversation, the host's
 *    rule that hides a banner while that agent is already on screen does not cover the queue:
 *    a person reading the queue can still receive the banner for a reply waiting in it. That
 *    is accepted; the queue cannot report which conversation it is showing to the sender of
 *    the notification.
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
 *     so a burst of turns adds at most one; a background agent's turn adds none.
 *     Scans never overlap within the notification loop: a scan already running answers a
 *     second request with its own result. One scan may spend 4 seconds reading timelines and
 *     reads one latest page per conversation, never an older page. Every scan reads at most
 *     the 40 most recently active candidates; rule 3 no longer needs a special first scan
 *     that reads every conversation, because an old reply is recognised by identity in the
 *     state file (or by `lastUserMessageAt` on a first install) whenever its conversation is
 *     read. The directory is asked for non-archived entries only and the walk stops at the
 *     seven-day edge; its answer is reused for a few seconds by the screen's poll, while a
 *     turn-end scan lists the directory again. The reused answer can carry the person's
 *     message instant from before the turn that just ended, and that instant is part of the
 *     reply identity: recording it would make the next fresh listing look like a new reply.
 *     A conversation outside the cap has no new reply by definition (a new reply moves its
 *     activity stamp to the top).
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
 *
 * 13. Reminders for a reply that is still waiting (the nudge ladder). One reply gets the
 *     first notification (rule 4); a reminder is a second, differently worded notification
 *     while the reply is still waiting. Two levels: level 1 at 30 minutes after the first
 *     notification (`preferences.questionNudgeAfter30Minutes`, on by default), level 2 at
 *     2 hours (`preferences.questionNudgeAfter2Hours`, off by default). The clock is the
 *     plugin's own record of when it sent the first notification (`notifiedAt` in the state
 *     file), never a page timestamp: an ACP replay that rewrites `askedAt`/`updatedAt` cannot
 *     move it. A reply whose state entry has no `notifiedAt` (a file written before this
 *     version) is never reminded, so upgrading does not release a burst of old reminders.
 *     Due conversations are merged using the same workspace batches as first notifications.
 *     The conversation that has waited longest in a batch is named and opened, and its wait is
 *     measured from the directory's user message recorded when the first notification was
 *     sent (`waitingSince`), not from a page clock. A scan that sends a first notification
 *     does not also send a reminder; the next scan handles it. Each level is sent at most once
 *     per identity and is persisted before the host is asked, so a restart does not repeat it.
 *     If both levels are already due (the plugin was stopped), only the higher unsent level is
 *     sent. A reminder uses its own host key (`n1:`/`n2:` plus a digest) so the host's
 *     60-second window can never confuse it with the first notification.
 *     Quiet hours: `preferences.questionNudgeQuietStart`/`questionNudgeQuietEnd` are local
 *     `HH:MM` values; both must parse and differ, otherwise quiet hours are off. A reminder
 *     is not sent while the local clock is inside the window (a window that starts after it
 *     ends crosses midnight). The first notification is not affected. When the window ends,
 *     nothing is replayed: the next scan that finds a due reminder applies the normal batching.
 *     Snooze: the unanswered list offers "No more reminders today" per row. Tapping it first
 *     opens the reminder menu. "Only this one" (the first choice) stores
 *     `preferences.questionNudgeReplySnoozes` with a stable reply identity: `agentId`, the
 *     reply-text hash (`replyFingerprint`, the same value the scan row carries) and the
 *     directory's `lastUserMessageAt` (null when the host has none), plus the local `day`.
 *     The key is `agentId\0replyFingerprint\0lastUserMessageAt\0day`, with an empty string for
 *     a missing user message. Page timestamps are not part of it, so an ACP `session/load`
 *     replay that restamps every row leaves the snooze matching. A new reply with different
 *     text is a new identity and is announced and reminded normally; an edited reply also
 *     stops matching, because its text hash changed. A rewrite that keeps the same text and
 *     the same directory stamp is the same row and stays snoozed. Entries written by the
 *     first build of this feature used `askedAt` instead; those are still read for the same
 *     reply on the same local day (a replay can stop that legacy match, which is accepted
 *     for old entries) and are dropped by the same 100-entry cap. Choosing "Only this one"
 *     after "Whole workspace" withdraws that workspace's mute for the day, so the person's
 *     last choice is the one that applies; choosing "Whole workspace" clears this row's
 *     finer entry. The row label follows the effective scope: a muted workspace reads as a
 *     muted workspace even when an older reply entry also exists.
 *     "Whole workspace" keeps the earlier behavior: `preferences.questionNudgeSnoozes` as
 *     `{ workspaceId, day }` holds every reminder in that workspace for the local day. The
 *     scan checks the reply list first and then the workspace list; only a row in neither is
 *     reminded. Both lists are bounded at 100 entries, oldest first, and an entry stops
 *     matching after local midnight. A client from before this change does not know the
 *     reply list: the settings schema drops the unknown key, so it behaves as if no reply
 *     were snoozed instead of failing. The first question notification is not affected by
 *     either list: a new waiting question is still announced, and only its reminder ladder
 *     is held. The same menu can delay one stable reply for 1 or 3 hours, or cancel that
 *     delay. The absolute deadline crosses midnight and neither action alters the daily
 *     lists. A scan after the deadline still checks quiet hours and the normal reminder
 *     levels. The button lives in the list because
 *     `client.onNotificationOpen` receives only an event and navigation actions; it has no
 *     rendering surface for a button. The master switch (rule 8) off stops reminders too. A
 *     reminder send follows rule 9: `sent`/`deduplicated` count, any other answer is logged
 *     and retried by a later scan, and after two failed attempts that level is given up.
 *     Known limitations: a reminder that was actually delivered but timed out may be sent
 *     again by a later scan after the host's 60-second window; a conversation the scan does
 *     not read this time (outside the 40-conversation window, unchecked, or not naming a
 *     workspace) gets no reminder until a later read; and a card dismissed with "Not options"
 *     before a daemon restart can still be reminded afterwards, because the stored dismissal
 *     is keyed by the page's reply instant, which the replay rewrites.
 *
 * 14. A question the plugin watched appear. Every scan that reads a conversation successfully
 *     records what it saw there: either the reply-text fingerprint of the waiting reply, or
 *     "nothing waiting". When the previous record says "nothing waiting" and this scan finds
 *     a waiting reply, that reply is a new question even when the conversation's last user
 *     message is null or before the install instant; the person does not have to have written
 *     in the conversation. A conversation the plugin has never read (first install, an upgrade
 *     from a file without these markers, or a conversation outside the 40-conversation window)
 *     is only recorded: its waiting reply still follows rules 3 and 4, never this rule. A scan
 *     that read the conversation and found nothing waiting clears its record, so a later reply
 *     is a fresh appearance. The record carries the reply-text fingerprint, the page instant of
 *     that reply and the directory's user message at the same scan. When the fingerprint is
 *     unchanged and the user message has not moved, the same reply is still waiting. A moved
 *     user message (another plugin or a coordinator submitted one) is still the same wait
 *     unless the page shows a reply newer than the one recorded: an answer followed by the
 *     agent asking the same words again is a new reply and a new question. The new identity is
 *     recorded as seen instead of announcing the same wait. `preferences.questionNotifyWithoutUserMessage` (on unless
 *     stored off) gates this rule only. Off keeps the earlier behaviour, and a wait recorded
 *     while it was off is not replayed when it is turned back on. Markers live in the same
 *     state file as rule 4's identities; each set is bounded at 500 entries, and the least
 *     recently scanned marker is dropped first. A read that failed, hit its cap, or was left
 *     unchecked changes no marker. A conversation's first scan after an upgrade from a file
 *     without markers has no marker: it follows rules 3 and 4, so a reply that was already
 *     announced can be announced once more if another plugin moved its stamp before the
 *     upgrade. That scan records the marker; later scans keep the same wait quiet.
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
/** Level 1 of the reminder ladder: the reply is still waiting this long after its first
 * notification (rule 13). */
export const QUESTION_NUDGE_FIRST_LEVEL_MS = 30 * 60_000;
/** Level 2 of the reminder ladder, off by default (rule 13). */
export const QUESTION_NUDGE_SECOND_LEVEL_MS = 2 * 60 * 60_000;

/** The letter and a short excerpt, not the full parsed option. */
export interface QuestionOptionPreview {
  letter: string;
  text: string;
}

/** One conversation's new question set, as the daemon scan reports it. */
export interface QuestionNotificationRow {
  /** Children share their visible parent's workspace batch without sharing reply identity. */
  parent?: { agentId: string; title: string | null };
  agentId: string;
  title: string | null;
  /** Milliseconds of the reply that asked. */
  askedAt: number;
  questionCount: number;
  firstQuestionTitle: string;
  firstQuestionOptionPreviews?: readonly QuestionOptionPreview[];
  /** Hash of the reply text; with `agentId` and `lastUserMessageAt` it names one reply. */
  replyFingerprint: string;
  /** The directory's latest user message, automation included (rules 3 and 4). */
  lastUserMessageAt: number | null;
  /** The workspace the conversation belongs to; a snooze is keyed by it (rule 13). */
  workspaceId?: string | null;
  /** The project's display name for the title (rule 14); absent when it could not be read. */
  projectName?: string | null;
}

export type QuestionNotificationLanguage = "en" | "zh-CN" | "ja";

/** One answer-card dismissal, as the client stores it in host settings. */
export interface QuestionNotificationDismissal {
  agentId: string;
  at: number;
}

/** Rule 4: the conversation, the reply-text hash and the directory's user message. */
export function questionNotificationKey(row: {
  agentId: string;
  replyFingerprint: string;
  lastUserMessageAt?: number | null;
}): string {
  const stamp = row.lastUserMessageAt === null || row.lastUserMessageAt === undefined
    ? "null"
    : String(row.lastUserMessageAt);
  return `${row.agentId}\u0000${row.replyFingerprint}\u0000${stamp}`;
}

/**
 * Rule 3: a waiting reply was already there when the plugin was installed when the
 * conversation's last user message is null or at or before the install instant. A missing
 * field is treated as "before the install": the plugin must not announce an old question
 * because the host could not tell it when the person last wrote.
 */
export function questionWasWaitingBefore(
  lastUserMessageAt: number | null | undefined,
  installedAt: number,
): boolean {
  if (lastUserMessageAt === null || lastUserMessageAt === undefined) return true;
  if (!Number.isFinite(lastUserMessageAt) || !Number.isFinite(installedAt)) return true;
  return lastUserMessageAt <= installedAt;
}

/**
 * Rule 14: what one scan saw in one conversation. `undefined` means the plugin has never read
 * it; `null` fingerprint means it read the conversation and nothing was waiting; a string is
 * the reply-text fingerprint that was waiting. `askedAt` and `lastUserMessageAt` are recorded
 * with a fingerprint so the next scan can tell the same waiting reply from the same words
 * asked again after a human answer.
 */
export interface QuestionConversationObservation {
  replyFingerprint: string | null;
  /** Milliseconds of the page reply when it was observed waiting; null when nothing waited. */
  askedAt: number | null;
  /** The directory's user message at the same scan; null when the host has none. */
  lastUserMessageAt: number | null;
}

export type QuestionWaitingFingerprint = QuestionConversationObservation | undefined;

/** Rule 14: the previous scan saw this conversation with nothing waiting. */
export function questionAppearanceIsWatched(
  previous: QuestionWaitingFingerprint,
  row: Pick<QuestionNotificationRow, "replyFingerprint">,
): boolean {
  return previous !== undefined && previous.replyFingerprint === null
    && typeof row.replyFingerprint === "string" && row.replyFingerprint.length > 0;
}

/**
 * Rule 14: this exact reply is the one the previous scan saw waiting. The same fingerprint and
 * the same directory stamp is the same wait. A moved stamp is a different identity: it is new
 * only when the page reply is newer than the recorded one, which is how the same words asked
 * again after a human answer are told apart from a stamp another plugin moved under an
 * unchanged reply.
 */
export function questionReplyStillWaiting(
  previous: QuestionWaitingFingerprint,
  row: Pick<QuestionNotificationRow, "replyFingerprint" | "askedAt" | "lastUserMessageAt">,
): boolean {
  if (!previous || typeof previous.replyFingerprint !== "string"
    || previous.replyFingerprint.length === 0 || previous.replyFingerprint !== row.replyFingerprint) {
    return false;
  }
  const stamp = row.lastUserMessageAt ?? null;
  if (previous.lastUserMessageAt === stamp) return true;
  const askedAt = typeof row.askedAt === "number" && Number.isFinite(row.askedAt) ? row.askedAt : 0;
  return !(askedAt > (previous.askedAt ?? 0));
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
 * Rule 2: the row's card was dismissed with "Not options" on the page that shows it. The
 * client stores the page's reply instant, which a replay rewrites, so this only matches a
 * live page; a notifier that sees a match records the row's identity as well (rule 4).
 */
export function questionNotificationDismissed(
  row: Pick<QuestionNotificationRow, "agentId" | "askedAt">,
  dismissed: readonly QuestionNotificationDismissal[] | undefined,
): boolean {
  return (dismissed ?? []).some(entry => entry.agentId === row.agentId && entry.at === row.askedAt);
}

/** One workspace's snooze for one local calendar day (rule 13). */
export interface QuestionNudgeSnooze {
  workspaceId: string;
  /** `YYYY-MM-DD` on the daemon's local calendar. */
  day: string;
}

/** One reply's snooze for one local calendar day (rule 13). The identity is stable across
 * a host replay: the conversation, the reply-text hash and the directory's user message. */
export interface QuestionNudgeReplySnooze {
  agentId: string;
  /** Hash of the reply text, the same value as `replyFingerprint` on the scan row. */
  replyFingerprint: string;
  /** The directory's latest user message; null when the host has none. */
  lastUserMessageAt: number | null;
  /** `YYYY-MM-DD` on the daemon's local calendar. */
  day: string;
}

/** An entry written by the first build of this feature, keyed by the page instant. It is
 * still honoured for the same reply on the same day, but a replay can stop the match. */
export interface QuestionNudgeLegacyReplySnooze {
  agentId: string;
  askedAt: number;
  day: string;
}

export type QuestionNudgeReplySnoozeEntry = QuestionNudgeReplySnooze | QuestionNudgeLegacyReplySnooze;

/** The reminder settings a scan reads (rule 13). */
export interface QuestionNudgeSettings {
  replyDelays?: readonly QuestionNudgeReplyDelay[];
  after30Minutes: boolean;
  after2Hours: boolean;
  /** Local `HH:MM`; empty or invalid with the end means quiet hours are off. */
  quietStart: string | null;
  quietEnd: string | null;
  snoozes: readonly QuestionNudgeSnooze[];
  replySnoozes: readonly QuestionNudgeReplySnoozeEntry[];
}

/** The state file's reminder clocks for one identity (rule 13). */
export interface QuestionReminderClock {
  /** When this plugin sent the first notification; null for a pre-upgrade identity. */
  notifiedAt: number | null;
  /** The directory's user message when the first notification was sent; display only. */
  waitingSince: number | null;
  /** When the 30-minute reminder was sent, or null. */
  remindedAt: number | null;
  /** When the 2-hour reminder was sent, or null. */
  reminded2At: number | null;
}

/** `HH:MM` (or `H:MM`) on a 24-hour clock, in minutes after local midnight. */
export function parseQuietClock(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Rule 13: true while the local clock is inside the quiet window. Both ends must parse and
 * differ; a start later than the end is a window that crosses midnight. An end equal to the
 * start is an empty window (off), never a whole day.
 */
export function quietHoursActive(
  start: string | null | undefined,
  end: string | null | undefined,
  at: number,
): boolean {
  const from = parseQuietClock(start);
  const to = parseQuietClock(end);
  if (from === null || to === null || from === to) return false;
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return false;
  const minute = date.getHours() * 60 + date.getMinutes();
  return from < to ? minute >= from && minute < to : minute >= from || minute < to;
}

/** Rule 13: the workspace was snoozed for this local day. A missing id never matches. */
export function questionNudgeSnoozed(
  workspaceId: string | null | undefined,
  snoozes: readonly QuestionNudgeSnooze[] | undefined,
  day: string,
): boolean {
  if (!workspaceId) return false;
  return (snoozes ?? []).some(entry => entry.workspaceId === workspaceId && entry.day === day);
}

/**
 * Rule 13: the stable key of one reply's snooze, with the local day. The directory's user
 * message is the empty string when the host has none, matching the notification identity.
 */
export function questionNudgeReplyKey(row: {
  agentId: string;
  replyFingerprint?: string | null;
  lastUserMessageAt?: number | null;
}, day: string): string {
  const stamp = row.lastUserMessageAt === null || row.lastUserMessageAt === undefined
    ? ""
    : String(row.lastUserMessageAt);
  return `${row.agentId}\u0000${row.replyFingerprint ?? ""}\u0000${stamp}\u0000${day}`;
}

/**
 * Rule 13: this reply was snoozed for this local day. The key follows the conversation, the
 * reply-text hash and the directory's user message, never the page instant, so an ACP replay
 * that restamps every row cannot release the reminder. A legacy entry written by the first
 * build still matches its own page instant on the same day.
 */
export function questionNudgeReplySnoozed(
  row: {
    agentId: string;
    askedAt?: number;
    replyFingerprint?: string | null;
    lastUserMessageAt?: number | null;
  },
  replySnoozes: readonly QuestionNudgeReplySnoozeEntry[] | undefined,
  day: string,
): boolean {
  if (!row.agentId) return false;
  const stable = typeof row.replyFingerprint === "string" && row.replyFingerprint.length > 0;
  const key = stable ? questionNudgeReplyKey(row, day) : null;
  return (replySnoozes ?? []).some(entry => {
    if (entry.agentId !== row.agentId || entry.day !== day) return false;
    if ("askedAt" in entry) {
      return typeof row.askedAt === "number" && entry.askedAt === row.askedAt;
    }
    return key !== null && questionNudgeReplyKey(entry, entry.day) === key;
  });
}

/** The latest active deadline for this replay-stable reply, in epoch milliseconds. */
export function questionNudgeReplyDelayedUntil(
  row: { agentId: string; replyFingerprint?: string | null; lastUserMessageAt?: number | null },
  delays: readonly QuestionNudgeReplyDelay[] | undefined,
  now: number,
): number | undefined {
  if (!row.replyFingerprint || !delays) return undefined;
  for (let index = delays.length - 1; index >= 0; index--) {
    const entry = delays[index];
    if (entry && entry.agentId === row.agentId && entry.replyFingerprint === row.replyFingerprint
      && entry.lastUserMessageAt === (row.lastUserMessageAt ?? null)) {
      return entry.until > now ? entry.until : undefined;
    }
  }
  return undefined;
}

/**
 * Rule 13: the highest reminder level that is due and not yet sent for one identity, or null.
 * The 2-hour level wins when both marks are already past, so a plugin that was stopped sends
 * one escalation rather than two.
 */
export function questionReminderLevel(
  clock: QuestionReminderClock | null | undefined,
  settings: Pick<QuestionNudgeSettings, "after30Minutes" | "after2Hours">,
  now: number,
): 1 | 2 | null {
  const notifiedAt = clock?.notifiedAt;
  if (typeof notifiedAt !== "number" || !Number.isFinite(notifiedAt) || notifiedAt <= 0) return null;
  if (!Number.isFinite(now)) return null;
  const waited = now - notifiedAt;
  if (settings.after2Hours && !clock?.reminded2At && waited >= QUESTION_NUDGE_SECOND_LEVEL_MS) {
    return 2;
  }
  if (settings.after30Minutes && !clock?.remindedAt && waited >= QUESTION_NUDGE_FIRST_LEVEL_MS) {
    return 1;
  }
  return null;
}

/** One due conversation, as the scan and the reminder text need it. */
export interface QuestionReminderCandidate {
  row: QuestionNotificationRow;
  level: 1 | 2;
  /** The stable waiting start used for display and ordering. */
  waitingSince: number;
}

/**
 * Rule 13: the reminders one scan may batch, longest wait first.
 * Quiet hours, a reply snooze, a workspace snooze and a dismissed card are filtered here; a
 * row without a first-send clock (an upgraded state file) is never returned.
 */
export function selectQuestionReminders(
  rows: readonly QuestionNotificationRow[],
  options: {
    clockFor: (row: QuestionNotificationRow) => QuestionReminderClock | null;
    settings: QuestionNudgeSettings;
    now: number;
    /** The daemon's local `YYYY-MM-DD`. */
    day: string;
    dismissed?: readonly QuestionNotificationDismissal[];
  },
): QuestionReminderCandidate[] {
  if (quietHoursActive(options.settings.quietStart, options.settings.quietEnd, options.now)) {
    return [];
  }
  const found: QuestionReminderCandidate[] = [];
  for (const row of rows) {
    if (questionNotificationDismissed(row, options.dismissed)) continue;
    // Rule 13: the finer key first, then the workspace. Both must miss for a reminder.
    if (questionNudgeReplySnoozed(row, options.settings.replySnoozes, options.day)) continue;
    if (questionNudgeReplyDelayedUntil(row, options.settings.replyDelays, options.now) !== undefined) continue;
    if (questionNudgeSnoozed(row.workspaceId, options.settings.snoozes, options.day)) continue;
    const clock = options.clockFor(row);
    const level = questionReminderLevel(clock, options.settings, options.now);
    if (level === null || !clock) continue;
    const waitingSince = clock.waitingSince ?? clock.notifiedAt ?? 0;
    found.push({ row, level, waitingSince });
  }
  return found.sort((left, right) => left.waitingSince - right.waitingSince
    || (left.row.agentId < right.row.agentId ? -1 : left.row.agentId > right.row.agentId ? 1 : 0));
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
  return rows.filter(row => {
    const key = questionNotificationKey(row);
    if (options.seen.has(key)) return false;
    return !questionNotificationDismissed(row, options.dismissed);
  });
}

const FIRST_QUESTION_MAX = 80;
const OPTION_PREVIEW_COUNT = 3;
const OPTION_PREVIEW_WORDS = 4;
const OPTION_PREVIEW_MAX = 28;
/**
 * The title and body are cut below the host's own limits (160 and 500 UTF-16 units).
 */
export const QUESTION_NOTIFICATION_TITLE_MAX = 150;
export const QUESTION_NOTIFICATION_BODY_MAX = 480;

interface LanguageText {
  titleOne: string;
  titleMany: string;
  titleManyWithProject: string;
  bodyOne: string;
  bodyMany: string;
  bodyOneNoFirst: string;
  bodyManyNoFirst: string;
  untitled: string;
  questionOne: string;
  questionMany: string;
  reminderTitle: string;
  reminderTitleSecond: string;
  reminderOne: string;
  reminderMany: string;
  minuteShort: string;
  hourShort: string;
  hourMinuteShort: string;
}

const TEXT: Record<QuestionNotificationLanguage, LanguageText> = {
  en: {
    titleOne: "Questions waiting in “{title}”",
    titleMany: "{count} conversations are waiting for an answer",
    titleManyWithProject: "Longest-waiting conversation in the “{project}” project · {count} conversations waiting in this batch",
    bodyOne: "{questions} · {first}",
    bodyMany: "“{title}” · {questions} · {first} · and {more} more",
    bodyOneNoFirst: "{questions}",
    bodyManyNoFirst: "“{title}” · {questions} · and {more} more",
    untitled: "a conversation",
    questionOne: "1 question",
    questionMany: "{count} questions",
    reminderTitle: "Still waiting for an answer",
    reminderTitleSecond: "Still waiting after 2 hours",
    reminderOne: "“{title}” · {questions} · waiting {waited}",
    reminderMany: "Still {count} conversations waiting · longest {longest} in “{title}”",
    minuteShort: "{count} min",
    hourShort: "{count} h",
    hourMinuteShort: "{hours} h {minutes} min",
  },
  "zh-CN": {
    titleOne: "「{title}」有题在等你回答",
    titleMany: "有 {count} 个对话在等你回答",
    titleManyWithProject: "最久的对话在『{project}』项目 · 本批共 {count} 个对话在等",
    bodyOne: "{questions} · {first}",
    bodyMany: "「{title}」· {questions} · {first} · 另有 {more} 个",
    bodyOneNoFirst: "{questions}",
    bodyManyNoFirst: "「{title}」· {questions} · 另有 {more} 个",
    untitled: "一个对话",
    questionOne: "1 道题",
    questionMany: "{count} 道题",
    reminderTitle: "还在等你回答",
    reminderTitleSecond: "等了 2 小时还没答",
    reminderOne: "「{title}」· {questions} · 已等 {waited}",
    reminderMany: "还有 {count} 个对话在等 · 最久等了 {longest}的是『{title}』",
    minuteShort: "{count} 分钟",
    hourShort: "{count} 小时",
    hourMinuteShort: "{hours} 小时 {minutes} 分钟",
  },
  ja: {
    titleOne: "「{title}」に回答待ちの質問があります",
    titleMany: "{count} 件の会話が回答を待っています",
    titleManyWithProject: "最も長く待っている会話は「{project}」プロジェクト · 今回は計 {count} 件が回答待ち",
    bodyOne: "{questions} · {first}",
    bodyMany: "「{title}」· {questions} · {first} · ほかに {more} 件",
    bodyOneNoFirst: "{questions}",
    bodyManyNoFirst: "「{title}」· {questions} · ほかに {more} 件",
    untitled: "ある会話",
    questionOne: "質問 1 件",
    questionMany: "質問 {count} 件",
    reminderTitle: "まだ回答を待っています",
    reminderTitleSecond: "2 時間たっても回答待ちです",
    reminderOne: "「{title}」· {questions} · 待ち時間 {waited}",
    reminderMany: "まだ {count} 件の会話が回答待ちです · 最長 {longest}は「{title}」",
    minuteShort: "{count} 分",
    hourShort: "{count} 時間",
    hourMinuteShort: "{hours} 時間 {minutes} 分",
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

/** Project the parser's first question into the only option data the scan cache needs. */
export function previewQuestionOptions(options: readonly QuestionOptionPreview[]): QuestionOptionPreview[] {
  return options.slice(0, OPTION_PREVIEW_COUNT).map(({ letter, text }) => {
    const flat = text.replace(/\s+/g, " ").trim();
    const words = flat.split(" ", OPTION_PREVIEW_WORDS + 1);
    if (words.length <= OPTION_PREVIEW_WORDS && flat.length <= OPTION_PREVIEW_MAX) return { letter, text: flat };
    const budget = Math.min(OPTION_PREVIEW_MAX - 1, words.slice(0, OPTION_PREVIEW_WORDS).join(" ").length);
    return { letter, text: `${flat.slice(0, notificationGraphemeEnd(flat, budget))}…` };
  });
}

const previewSegmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined;
const previewBase = /^[\x20-\x7e\u3041-\u3096\u30a1-\u30fa\p{Unified_Ideograph}\p{Extended_Pictographic}\p{Regional_Indicator}]$/u;
const previewExtension = /^[\p{Grapheme_Extend}\p{Emoji_Modifier}]$/u;
const regionalIndicator = /^\p{Regional_Indicator}$/u;

function notificationGraphemeEnd(text: string, budget: number): number {
  let end = 0;
  if (previewSegmenter) {
    for (const { index, segment } of previewSegmenter.segment(text)) {
      if (index + segment.length > budget) break;
      if (segment !== " ") end = index + segment.length;
    }
    return end;
  }
  // Only cut at known boundaries on older runtimes. Unknown script runs stay intact.
  let index = 0, previous = "", regionalRun = 0;
  for (const next of text) {
    if (index > budget) break;
    const regional = regionalIndicator.test(next);
    if (previous !== " " && previewBase.test(next) && (previewBase.test(previous) || previewExtension.test(previous))
      && (!regional || regionalRun % 2 === 0)) end = index;
    regionalRun = regional ? regionalRun + 1 : 0;
    index += next.length;
    previous = next;
  }
  return end;
}

/** Fit an already flattened batch name to the host's UTF-16 budget at a grapheme boundary. */
function truncateBatchName(name: string, max: number): string {
  if (name.length <= max) return name;
  return `${name.slice(0, notificationGraphemeEnd(name, max - 1))}…`;
}

/** Fit whole previews in order, keeping the base body and its question title intact. */
function bodyWithOptionPreviews(
  question: string,
  options: QuestionNotificationRow["firstQuestionOptionPreviews"],
  bodyFor: (questionAndOptions: string) => string,
): string {
  let segment = question;
  let body = bodyFor(segment);
  for (const option of options?.slice(0, OPTION_PREVIEW_COUNT) ?? []) {
    if (!option.text) continue;
    const preview = `${option.letter} ${option.text}`;
    const nextSegment = segment ? `${segment} · ${preview}` : preview;
    const candidate = bodyFor(nextSegment);
    if (candidate.length > QUESTION_NOTIFICATION_BODY_MAX) break;
    segment = nextSegment;
    body = candidate;
  }
  return truncateNotificationText(body, QUESTION_NOTIFICATION_BODY_MAX);
}

function conversationName(row: QuestionNotificationRow, text: LanguageText, batchReminder = false): string {
  const title = row.title?.replace(/\s+/g, " ").trim();
  if (!title) return text.untitled;
  return batchReminder ? truncateBatchName(title, FIRST_QUESTION_MAX) : truncateNotificationText(title, FIRST_QUESTION_MAX);
}

/**
 * Rule 14: `<project> · <conversation>`. The project name is laid down first and the
 * conversation name gets what is left; only a project name that alone exceeds the title
 * budget is cut, and then the conversation name is what disappears.
 */
function projectConversationTitle(project: string, conversation: string): string {
  const separator = " · ";
  const budget = QUESTION_NOTIFICATION_TITLE_MAX - project.length - separator.length;
  if (budget < 1) {
    return truncateNotificationText(`${project}${separator}${conversation}`, QUESTION_NOTIFICATION_TITLE_MAX);
  }
  return `${project}${separator}${truncateNotificationText(conversation, budget)}`;
}

function questionPhrase(row: QuestionNotificationRow, text: LanguageText): string {
  return fill(row.questionCount === 1 ? text.questionOne : text.questionMany, { count: row.questionCount });
}

/**
 * Rule 13: "32 min", "2 h", "2 h 5 min" in the notification's language. Whole minutes,
 * rounded down, never below one.
 */
export function formatReminderWait(ms: number, language: QuestionNotificationLanguage): string {
  const text = TEXT[language] ?? TEXT.en;
  const minutes = Math.max(1, Math.floor(Math.max(0, ms) / 60_000));
  if (minutes < 60) return fill(text.minuteShort, { count: minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest === 0) return fill(text.hourShort, { count: hours });
  return fill(text.hourMinuteShort, { hours, minutes: rest });
}

/**
 * Rule 13. The reminder text is deliberately different from the first notification: it says
 * that the wait continues and gives the longest wait. `rows` is expected longest wait first
 * (`selectQuestionReminders`); `longestMs` is that first row's wait. Returns null for an
 * empty list.
 */
export function formatQuestionReminder(
  rows: readonly QuestionNotificationRow[],
  language: QuestionNotificationLanguage,
  level: 1 | 2,
  longestMs: number,
): { title: string; body: string; agentId: string } | null {
  const first = rows[0];
  if (!first) return null;
  const text = TEXT[language] ?? TEXT.en;
  const name = conversationName(first, text, rows.length > 1);
  const questions = questionPhrase(first, text);
  const waited = formatReminderWait(longestMs, language);
  const title = level === 2 ? text.reminderTitleSecond : text.reminderTitle;
  const body = rows.length === 1
    ? fill(text.reminderOne, { title: name, questions, waited })
    : fill(text.reminderMany, { count: rows.length, longest: waited, title: name });
  const previews = first.firstQuestionOptionPreviews;
  const question = previews?.length ? truncateNotificationText(first.firstQuestionTitle ?? "", FIRST_QUESTION_MAX) : "";
  return {
    title: truncateNotificationText(title, QUESTION_NOTIFICATION_TITLE_MAX),
    body: bodyWithOptionPreviews(question, previews, segment => segment ? `${body} · ${segment}` : body),
    agentId: first.agentId,
  };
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
  const firstQuestion = truncateNotificationText(first.firstQuestionTitle ?? "", FIRST_QUESTION_MAX);
  const more = rows.length - 1;
  const titleTemplate = rows.length === 1 ? text.titleOne : text.titleMany;
  const project = first.projectName?.replace(/\s+/g, " ").trim() ?? "";
  let title = fill(titleTemplate, { title: name, count: rows.length });
  if (project) {
    if (rows.length === 1) {
      title = projectConversationTitle(project, name);
    } else {
      const count = rows.length;
      // Fit the project into the title while keeping the whole-batch count visible.
      const fixedLength = fill(text.titleManyWithProject, { count }).length;
      const projectLabel = truncateBatchName(project, QUESTION_NOTIFICATION_TITLE_MAX - fixedLength);
      title = fill(text.titleManyWithProject, { count, project: projectLabel });
    }
  }
  const body = bodyWithOptionPreviews(firstQuestion, first.firstQuestionOptionPreviews, segment => {
    const template = rows.length === 1
      ? (segment ? text.bodyOne : text.bodyOneNoFirst)
      : (segment ? text.bodyMany : text.bodyManyNoFirst);
    return fill(template, { title: name, questions, first: segment, more });
  });
  return {
    title: truncateNotificationText(title, QUESTION_NOTIFICATION_TITLE_MAX),
    body,
    agentId: first.agentId,
  };
}
