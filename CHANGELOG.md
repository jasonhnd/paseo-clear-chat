## [0.19.1.2] - 2026-12-04

### Added

- **Approvals count as waiting.** A conversation blocked on a permission request now appears in **What I said** under **Waiting for you** as its own row, **Approval needed · <tool>**, with how long it has waited when the host stamps the request, and it counts in the workspace badge and the total. Pressing the row only opens the conversation; the plugin never approves or denies. Approval notifications are a separate switch and are off by default. A background or sub-agent request is not listed. ([PR #{{pr}}](https://github.com/jasonhnd/paseo-clear-chat/pull/{{pr}}))
- **A sub-agent's question reaches the parent workspace.** When a foreground child agent asks a lettered question, the parent's waiting list shows an indented **Sub-agent · <child title>** row under the parent, counted once in the badge. Pressing it opens the child and the answer is sent only to the child. Background helpers stay hidden, and one notification covers the parent workspace rather than one per child. A detached child whose parent label the host has cleared is recognised from the plugin's own placement record. ([PR #{{pr}}](https://github.com/jasonhnd/paseo-clear-chat/pull/{{pr}}))
- **What this conversation already decided.** The answer card gains a grey line above the question, **Decided here: SQLite · Friday · Stripe**, at most three short items and then **+N**. Pressing it opens a small list with the date, the question and the chosen option; a several-answer decision shows **A, C**. It reads the decision ledger filtered by this conversation's agent id through the read-only `decisions.for-agent` RPC, skips rows without an agent id and excludes unresolved bare letters. With no decisions the card is unchanged. ([PR #{{pr}}](https://github.com/jasonhnd/paseo-clear-chat/pull/{{pr}}))
- **What the turn after your answer did.** The receipt gains the outcome of the first completed turn after the answer: **Done 18:52 · 2 files · 3 commands (1 failed)**, **Failed** or **Canceled**. It counts distinct files edited or written, shell commands and failed tool items, never shows file paths by default, and never says the answer caused the work. The result is an optional field on the sent-answer record, so old drafts still load. An unknown failure shows the generic **Failed**, not the error text. ([PR #{{pr}}](https://github.com/jasonhnd/paseo-clear-chat/pull/{{pr}}))
- **Answer queue.** A full screen opened from **What I said** and from a notification lists every conversation waiting on lettered questions, oldest first, and shows one card at a time with large touch targets and a fixed **Send to <conversation>**. After sending it shows the receipt briefly and advances. Before sending it re-checks that the question is still waiting; while **Hold sends for 5 seconds so you can undo** is on (the default), **Undo** takes back that card only. It works in the compact layout and as a centred column on desktop. ([PR #{{pr}}](https://github.com/jasonhnd/paseo-clear-chat/pull/{{pr}}))
- **A read-only project decisions tool for agents.** With **Let the AI look up what this project already decided** on (the default), an interactive agent receives one tool, `clear_chat_project_decisions`. It answers from Clear Chat's own decision ledger for the agent's exact `cwd`, within the last 90 days by default, filtered by an optional query, 20 rows by default (the agent may ask for up to 50 rows and 365 days), and never more than 2,048 UTF-8 bytes. It returns letters and option text, never notes or raw messages, and writes nothing to project folders. The switch is read per conversation. ([PR #{{pr}}](https://github.com/jasonhnd/paseo-clear-chat/pull/{{pr}}))

### Changed

- **The version is 0.19.1.2.** The minimum host is unchanged at Paseo 0.18.0 (`paseo-plugin.json` `requirements.paseo` is still `>=0.18.0`); this release was validated on Paseo 0.19.1. The `description` in `paseo-plugin.json` starts `v0.19.1.2 · ` and names the six additions. ([PR #{{pr}}](https://github.com/jasonhnd/paseo-clear-chat/pull/{{pr}}))
- **One settings switch was added** (**Let the AI look up what this project already decided**, on by default) and no other switch changed. Approval notifications remain off by default. ([PR #{{pr}}](https://github.com/jasonhnd/paseo-clear-chat/pull/{{pr}}))
- **The decisions RPC, the answer-outcome record and the queue row carry optional fields.** A record written before this release still loads; the archive format version is unchanged. ([PR #{{pr}}](https://github.com/jasonhnd/paseo-clear-chat/pull/{{pr}}))

### Known limitations

- **Approval wait time depends on the host.** The row says how long it has waited only when the host stamps the permission request; on the checked Paseo 0.19.1 build it read **Wait time unavailable**. Approval notifications stay off unless switched on. Clear Chat never approves or denies.
- **Sub-agent identity is in-process.** A child whose parent label the host cleared is recognised only while the plugin's bounded placement record exists; after a restart or eviction it can look like an unrelated conversation. Background helpers stay hidden.
- **Decided here reads the ledger, not the card.** A decision appears only after it is recorded; unresolved bare letters are excluded; a month that cannot be read hides the line. The line shows at most three items.
- **The outcome receipt covers one turn.** Only the first completed turn after the answer is attributed. A lossy multi-file projection can omit the file count. An unknown failure shows the generic **Failed**. A long-running turn still says **No new activity**.
- **The queue cannot send atomically.** The host has no conditional send, so a small race remains between the re-check and the host accepting the message. A partial refresh keeps the active card.
- **The lookup tool needs host agent tools.** If the host disables agent tools or MCP injection the tool is not delivered. A real model's decision to call it was not measured. Records without a project or question text never match.
- The checks for this release ran with a synthetic agent on the web interface of an isolated Paseo 0.19.1 daemon, in English: the approval row, the sub-agent row, the Decided-here line, the outcome receipt, the Answer queue and the lookup tool's tool list at 1440×900, and the card footer at 390×844. The settings switch, the desktop app, phones, real providers and Paseo 0.18.x were not checked on a real page for this release.

### Upgrade notes

- Update with `paseo plugin update clear-chat --ref v0.19.1.2 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.1.2`. The install still runs `npm ci --include=dev --ignore-scripts` on the daemon host.
- Clear Chat 0.19.1.2 needs Paseo 0.18.0 or newer. On Paseo 0.19.1, the first run in an app shows Paseo's **Allow plugin in this app?** prompt; until it is allowed, the card cannot be opened. **Settings → General → Run plugins without asking** turns that prompt off. The prompt is asked once per client profile.
- The settings file, drafts, message archive, decision ledger and `question-notifications.json` are kept. No data file is added; the new fields are optional, and the previous release does not read them.

## [0.19.1.1] - 2026-12-04

### Added

- **Send the answers you have already given.** A card with at least one answered question and at least one still open now shows a line of its own above the buttons naming the open questions: `Not answered: Q3`, or `Not answered: Q2, Q3` with more of them open; a run of three or more folds into a range (`Not answered: Q2–Q6`), and a longer list becomes a count (`Not answered: 4 questions`), so the line stays short. The button row then carries a text button beside the main button: **Send answered (2/3)** on a three-question card with two answers. It sends only the answered questions, in the card's existing message shape (`1A 3A`; a written answer keeps its block layout), and holds the send for the same five seconds with **Undo** and **Send now**; with **Hold sends for 5 seconds so you can undo** off, it sends at once. The main button still waits for every question. While the agent is still working on its reply, a card you can still edit has no button above the message box, and an already-open panel says the reply is still running; the button and the answers come back when the agent finishes. The note stays on the card: the message carries only `1A 3A`, with no unanswered question in it, and screen readers also hear that only the answered questions are sent. The line stays visible during the countdown, and **Undo** keeps your answers. ([PR #545](https://github.com/jasonhnd/paseo-clear-chat/pull/545))

- **One question, several answers.** When a question asks for more than one answer — `select all that apply`, `choose all that apply`, `check all that apply`, `tick all that apply`, `all that apply`, `choose all`, `select all`, `select multiple`, `multiple answers`, `multiple choices`, `multiple options`, `multi-select`, `multiselect`, `可多选`, `多选`, `多项选择`, `複数選択`, `複数回答`, `すべて選んで`, `いくつでも選` — the card opens it with checkboxes, and a letter ticks or unticks in place without moving to the next question. Every question also carries a **Multiple** switch, so the wording is only a default: a question the card did not recognise can be switched on, and one it misread can be switched off. A multiple answer is sent as `1A,C 2B`, and a single answer stays `2B`. Every place that reads an answer back shows every letter as `A, C`: the decision cards under **Only decisions**, the search results, the **This week** list, **Copy as Markdown**, **Copy as CSV** (one quoted field, `"A, C"`) and the **Last time** line. Turning **Multiple** off keeps the first letter of the run, so the card never holds an answer its single-choice layout cannot show. A typed `1A,C` or `1A, C` rebuilds the card with the switch on. ([PR #545](https://github.com/jasonhnd/paseo-clear-chat/pull/545))

### Changed

- **The version is 0.19.1.1.** It is the first Clear Chat release for Paseo 0.19. The development SDK is `@getpaseo/plugin` 0.19.1, whose peer dependencies put `@getpaseo/client` and `@getpaseo/protocol` at 0.19.1 as well. The minimum host is unchanged at Paseo 0.18.0 (`paseo-plugin.json` `requirements.paseo` is still `>=0.18.0`); this release was not run on Paseo 0.18.0 or 0.18.1. The `description` in `paseo-plugin.json` now starts `v0.19.1.1 · ` and names both new features. ([PR #545](https://github.com/jasonhnd/paseo-clear-chat/pull/545))
- **No setting was added.** Both features live on the card. The settings page and its switches are unchanged. ([PR #545](https://github.com/jasonhnd/paseo-clear-chat/pull/545))
- **The answer draft gains an optional `multi` record** that keeps a hand-set **Multiple** switch, on or off, per question; a draft written before this release still loads and follows the question's wording. **A decision gains an optional `letters` array** (2–26 of A–Z, its first letter equal to `letter`); a record without it reads as one letter, the archive format version is unchanged, and a record written before this release still passes validation. ([PR #545](https://github.com/jasonhnd/paseo-clear-chat/pull/545))
- **One reader now parses every answer message.** The card, the decision ledger and the partial-send formatter call `shared/answer-text.ts` instead of keeping private scanners. Full-width digits and letters in a typed answer (`１Ａ ２Ｂ`) now select the same options the ledger records, and the compact several-answer form is `1A,C` or `1A, C`. ([PR #545](https://github.com/jasonhnd/paseo-clear-chat/pull/545))

### Known limitations

- The wording only sets the default. An instruction after the options counts only when it starts with `select`, `choose`, `check`, `tick`, `pick` or a CJK phrase such as `可多选` or `複数選択`; any other unusual phrasing stays single until **Multiple** is pressed, and a question that only mentions several answers can be switched back. A negated phrase such as `do not select multiple options` stays single. Turning **Multiple** off keeps the first letter of the run, with no second confirmation.
- A typed several-answer message has one compact form. Only `1A,C` and `1A, C` restore the ticked options and turn **Multiple** on: a comma followed by a space and a word (`1A, B is better`), a full-width comma (`1A，C`) and two spaces after the comma all read as a note on a single answer.
- A partial send leaves the open questions to the agent: it can answer them itself or ask again. The card names the open questions; the message carries only the answers sent, so the message never names the questions that were skipped.
- An older Clear Chat does not read several letters: it shows the first one.
- The checks for this version ran in the web interface of an isolated Paseo 0.19.1 daemon, in English, with a synthetic agent that used no model and no network: partial send at 1440×900 and 390×844, several-answer questions and the ordinary single-choice card at 1440×900 only. The desktop app, phone notifications, a real agent provider and Paseo 0.18.0/0.18.1 were not checked.

### Upgrade notes

- Update with `paseo plugin update clear-chat --ref v0.19.1.1 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.1.1`. The install still runs `npm ci --include=dev --ignore-scripts` on the daemon host.
- Clear Chat 0.19.1.1 needs Paseo 0.18.0 or newer and was built against the 0.19.1 plugin SDK. On Paseo 0.19.1, the first run in an app shows Paseo's **Allow plugin in this app?** prompt; until it is allowed, the card cannot be opened. **Settings → General → Run plugins without asking** turns that prompt off; on Paseo 0.19.1 that switch sits on the **General** page and asks for confirmation before it turns on. The prompt is asked once per client profile, so a new browser profile or device asks again.
- The settings file, the answer drafts, the message archive, the decision ledger and `question-notifications.json` are kept. The new draft and decision fields are optional and additive. A rollback to the previous release shows the first letter of a several-answer decision record; that release does not read the new fields.

## [0.18.2.3] - 2026-12-03

### Added

- **Unanswered counts in the sidebar.** Each workspace row shows a warning badge with the number of conversations whose latest reply is waiting for an answer, and the **What I said** row shows the total. One conversation counts once, however many questions it asks. The count uses the same `history.unanswered` answer as the **Unanswered questions** block, so the seven-day window, the latest-reply rule, the not-running rule and the no-human-message rule are inherited. It refreshes at start, once a minute while the plugin is loaded, and after a turn ends; a hidden page catches up when it returns. A failed or partial read keeps the last known rows instead of showing zero. The workspace badge is a `WorkspaceRowBadge`, which has no press handler in Paseo 0.18.2, so it does not open the list; the **What I said** row does. The switch **Show unanswered counts in the sidebar** is on when no value is stored.
- **What led to the question, above the card.** Two grey lines above the question: **Your last message: …**, the last message the person sent before the reply, expandable up to 4,000 characters; and **This turn: 3 tool calls · 2 files edited · Plan: …**, counting `tool_call` rows between that message and the reply, distinct files an `edit` or `write` detail names, and the first line of a plan. The counts describe one timeline page and never call a model; a turn with no tool calls shows the first line only; a page that does not carry the message that started the turn shows nothing. The compact sheet shows the last message only. The switch **Show what led to the question above the card** is on when no value is stored.
- **A week of decisions with Markdown and CSV copy.** The **Only decisions** row on **What I said** gains a **This week** switch. It opens the local Monday–Sunday ledger in the day-list column, with **‹** and **›**, `Decisions this week: N`, days oldest first, conversations ordered by their earliest decision, and each decision's time, question, letter, option and note. The view opens on the current week; the next arrow is disabled there and a future week is never shown. **Copy as Markdown** writes one `#` week line, one `##` day line and one `-` item per decision, with fixed words in the interface language. **Copy as CSV** writes the fixed header `date,time,conversation,question,letter,option,note`; a field is quoted for a comma, a double quote or a line break, and quotes are doubled. An empty settled week disables both controls. The week reads the existing `history.day` method once per day, not a new range RPC.
- **A receipt after an answer is sent.** The composer pill no longer disappears after a successful send: it becomes a receipt strip reading **Sent**, **Picked up at HH:MM**, **No new activity for 10 minutes** with **Open conversation**, or the agent's own `error` / `closed` state. A pickup hides after ten seconds; the quiet state stays until new activity, the close control, or a newer answer card. An agent already running when the answer left is not a pickup. The receipt is not in the chat transcript, and its display state is not stored on its own: the send time and the confirmed answer are saved with the answer draft in the host settings file, and a reload rebuilds the receipt from that time. The switch **Show whether the agent picked up my answer** is on when no value is stored.
- **How the same question was answered last time.** A grey line under a repeated question in the same project, for example `Last time (Dec 3, “Release plan”): B — SQLite, one file`, with the earlier question and every option on press, and **Different from last time** when the option now chosen has different words. Matching needs the same project (the agent's `cwd`, so a git worktree is its own project), an answer within 90 days, question text equal after NFKC, one leading number, case, punctuation and whitespace normalization, and option sets sharing at least half of the larger set by their own text. The most recent match wins; a miss is preferred to a wrong match. Records written before this release carry no project or question text and never match. The switch **Show how I answered the same question last time** is on when no value is stored.
- **Reminders for a reply that is still waiting.** One merged reminder 30 minutes after the first notification while the reply is unanswered, and an optional second at two hours. **Quiet hours** are two local `HH:MM` settings that hold reminders only; the first notification is unaffected, and nothing is replayed when the window ends. **No more reminders today** on an unanswered row stops reminders for that row's workspace until local midnight; a new question there still gets its first notification. The reminder clock is the plugin's own first-send instant stored beside the identity, so an ACP replay cannot restart it and a restart cannot repeat it. Each level is sent at most once per reply and recorded before the host is asked. An entry written before this release has no first-send time and is never reminded, so an upgrade does not release a burst. The switches **Remind me again after 30 minutes** (on when no value is stored) and **And again after 2 hours** (off unless stored on), and the **Quiet hours** fields, are in the question-notification settings card.

### Changed

- The settings page now has four more switches (sidebar counts, card context, last answer, receipt) and the reminder controls. All are in the existing settings file; a stored value wins. This release adds no data file.
- `question-notifications.json` gains four optional timestamps per remembered reply: `notifiedAt`, `waitingSince`, `remindedAt` and `reminded2At`. A version 2 file without them still loads; its entries are simply never reminded.
- The **Unanswered questions** block, the sidebar badges and the week view read the same shared stores as before; an open **What I said** page adds no second poll for the badges.

### Known limitations

- A sidebar count describes conversations, not questions, and inherits the unanswered list's scope. A conversation the read could not check keeps its last count; the **Unanswered questions** list marks it as possibly out of date, while the badge and the total cannot. A directory page that omits an agent counts that agent's rows in the total only; the workspace badge is not pressable in plugin 0.18.2. Turning the switch off hides the numbers at once on the page that pressed it; a value another client writes is re-read on the visible page once a minute, so those numbers hide within about a minute without a reload. The minute scan stops only while the **Unanswered questions** list is not open. The real-page check wrote the setting from outside and watched for 10 seconds.
- The card context describes one timeline page: a longer turn is not recorded, a sub-agent's inner actions are not counted, and a page that does not reach the turn's first message shows nothing. The last message is kept up to 4,000 characters.
- **This week** reads up to seven days one at a time; a failed day is named and the week is not called empty. The exports carry only what the day answers returned; Markdown flattens line breaks; the CSV header stays in English because the column names are a fixed contract; an unmatched decision leaves the question and option empty. A question answered more than once in one conversation appears once per answer.
- The receipt cannot see the timeline; an answer the host accepted but never turned into a turn stays **Sent**. `lastActivityAt` is host time and the send time is client time. The receipt's display state is not stored; the send time and the confirmed answer stay in the answer draft, and a reload rebuilds it. **Open conversation** needs a composer for that agent. On a fast agent the **Sent** line can be skipped entirely, with the pill going straight to **Picked up at**.
- The last-answer hint matches by text, not meaning. Reworded questions or options, and records written before this release, can miss; a miss is preferred to a wrong pairing.
- A reminder is merged into one message per scan and follows the notification scan's limits: at most the 40 most recently active conversations, a four-second read budget; a conversation outside that set or without a workspace id gets no reminder until a later read. A reminder the host delivered but reported as timed out can be sent again after the host's 60-second window. A card dismissed with **Not options** before a daemon restart can still be reminded.
- **No more reminders today** covers the whole workspace until local midnight, so it also holds reminders for other waiting conversations there; a new question still gets its first notification. If both reminder levels are due, only the higher unsent level is sent.
- The checks for this release ran with a synthetic agent on the web interface of an isolated Paseo 0.18.2 daemon. An operating-system banner, a physical phone, the Paseo 0.18.2 desktop app and a real agent provider were not checked; two clean daemon restarts repeated no notification.

### Upgrade notes

- Update with `paseo plugin update clear-chat --ref v0.18.2.3 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.18.2.3`. The install still runs `npm ci --include=dev --ignore-scripts` on the daemon host.
- The minimum host is unchanged at Paseo 0.18.0, built against the 0.18.2 plugin SDK. A daemon on Paseo 0.16 or 0.17 stays on the previous release.
- The settings file is kept. The seven new settings default as listed above. This release adds no data file; `question-notifications.json` only gains optional timestamps. A rollback to the previous release keeps the settings and data, stops the new surfaces and reminders, and drops the new keys on its next settings write.

## [0.18.2.2] - 2026-12-02

### Added

- **A notification when a reply asks lettered questions.** When an agent's latest reply asks lettered questions and nothing you wrote follows it, Paseo now shows one notification, also while you are looking at another conversation. The title names the conversation (`Questions waiting in “Release plan”`), the body gives the number of questions and the first question's title (`2 questions · Which rollout should we use?`), and opening the notification shows that conversation. Several conversations waiting at once become one notification: the title counts them (`2 conversations are waiting for an answer`), the body names the one that has waited longest with its question count and first question, and ends `and 1 more`. The text follows the app language — English, Simplified Chinese or Japanese — and falls back to English. A reply is announced once, also across restarts: its identity is the conversation, a hash of the reply text and the host's record of the conversation's last user message, kept in `question-notifications.json` with the instant the plugin was first enabled, at most 500 entries; a conversation's entries are dropped once its latest reply is no longer the waiting one. A card dismissed with **Not options** is not announced.
- **A switch for the notification, on by default.** **Notify me when a reply asks lettered questions** sits in the **Answer card** card on the settings page, below **Hold sends for 5 seconds so you can undo**. It is on when no value is stored. Turning it off stops new notifications; replies that are waiting are not marked seen, so turning it back on can announce them.

### Changed

- **Clear Chat 0.18.2.2 needs Paseo 0.18.0 or later**, and builds against the 0.18.2 plugin SDK; the previous release needed Paseo 0.16.0. On a Paseo 0.17.6 daemon the install stops with `Plugin "clear-chat" requires Paseo >=0.18.0. Your daemon is 0.17.6. Use a compatible plugin version or update the daemon.` The two new settings live in the existing settings file, and the plugin data directory gains `question-notifications.json`.
- **Unanswered questions reads up to four conversations at once.** Each read stops at one second, and a read that hits its cap moves that conversation behind the others for a minute, so one slow conversation no longer hides the ones behind it. In the timing check that drove the change, 40 conversations at 100 ms each went from 14 rows listed to 40, and 40 conversations at 200 ms each from 7 to 28; one conversation that never answered left 28 of 40 listed, where before it left none. The block's 1.5-second budget is unchanged, and the notification scan shares the same four read lanes.

### Known limitations

- A notification can arrive while you are already answering: the daemon cannot see the answer card's countdown or a send in flight. Each reply is announced at most once.
- Only the latest reply of a conversation is checked. An earlier reply that asked questions is not announced even when it is still unanswered. Conversations with no activity in the last seven days, archived conversations, and conversations another agent started as a child are out of scope.
- One notification scan reads at most the 40 most recently active conversations within a four-second budget, one second per read and four reads at once. A conversation outside that set is checked once it becomes active again.
- A waiting reply whose conversation has no user message after the plugin was first enabled is treated as old and is not announced. That includes a question already waiting at install, one still being written then, and one a schedule or another agent starts later in a conversation you have not written in since; it stays quiet until you write there again. On first enable this covers every waiting reply.
- Another plugin or a coordinator that submits a message into a conversation moves the host's record of the last user message there. After that, the same question still waiting can be announced once more, even when the agent has not written a new reply, and a question the agent asks again is announced again. Each such message adds at most one notification; it does not loop.
- A reply that arrived while the daemon was stopped is announced after the restart once the plugin has its host handle (a turn ends or a Clear Chat screen asks for history), provided the conversation has a user message newer than the first enable.
- A reply the agent rewrites in place can be announced again, because the reply text is part of its identity. The same words repeated in the same conversation before you answer are one identity, so they are not announced twice.
- The notification follows the interface language last stored on the host, which can differ from the language of the client you are using now; an unknown value reads as English. A reply still being written is announced only after the turn ends, and long text is shortened to fit Paseo’s limits.
- Paseo's own **Agent finished** notice is separate. Clear Chat cannot read or change those preferences and does not suppress that notice; with it on, one question reply can show two banners.
- The checks for this release read Paseo's notification frames in the web interface, not an operating-system banner or a phone.

### Upgrade notes

- Update with `paseo plugin update clear-chat --ref v0.18.2.2 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.18.2.2`. The install still runs `npm ci --include=dev --ignore-scripts` on the daemon host.
- On Paseo 0.16 or 0.17, stay on the previous release until the daemon is updated: this release refuses to install there.
- The settings file is kept. The notification switch is on until a value is stored. This release adds `question-notifications.json` under the plugin data directory: conversation ids, a short hash of announced replies and the host's record of each conversation's last user message, at most 500, plus the first-enable instant. A file that cannot be read or has an unknown shape is treated as absent, logged once and written again. A rollback to the previous release keeps the settings file but leaves that file unread, and that release drops the two notification settings when it next writes settings. Removing the plugin deletes its settings and its data directory.

## [0.18.2.1] - 2026-12-02

### Added

- **The questions you answered are recorded and shown as decisions.** The plugin reads a message that answers a lettered question card and stores what it decided: the conversation, the question's title, the letter, the option's own text, and anything written after the answer. The record is built from the same option-card reader the card uses, so a title, a letter and an option's text mean the same thing here as on screen. **What I said** gains **Only decisions** above the day's list: the list becomes one card per decision with the time, the conversation, the question, `You chose B: SQLite`, `Added: …`, **Copy** and, for a long option, **Show more**. A day with a decision is marked with a small dot in the corner of its calendar cell, and the month panel adds `Decisions this month: N` under its four numbers. An answer that cannot be paired with a question is kept as `Answered 1C (question not matched)`; a bare letter that could have meant several questions says how many. The ledger is written on the daemon host as `decisions-YYYY-MM.json`, with `decisions-backfill.json` for the sweep's progress, and it is filled in the background before the screen is opened.
- **The past is filled in by a slow sweep.** Yesterday and today are kept current by the page and by a background pass; older days are walked from the conversations active in the last 31 days, twenty conversations per run and newest activity first. A day the sweep still covers says `Still recording the decisions from these days…`, and the month's number ends in `+` instead of reading as final.
- **Search what you said.** A search box at the top of **What I said** sends a query after two or more characters and a 250 ms pause. The daemon searches every archived month and every conversation Hermes still has, and answers at most 200 hits, newest first, with the full count. A row shows the date and time, the conversation, and the line around the match with the match highlighted; **Copy** and **Quote** behave as in the day's list, and the row opens the conversation. The date is a control that returns the calendar to that day. **Escape** or the box's **×** clears the query. A decision hit carries a **Decision** tag and shows the question and the choice; a message that is also a decision is listed once, as the decision. The query and the text are folded with NFKC and lower case, so full-width forms and case match; matching is a literal substring, not a regular expression. A truncated answer, an unreadable month, a count-only month, a partly searched conversation and pending decisions are each named above the results.
- **Unanswered questions.** Under the search box, **What I said** lists the conversations whose latest reply asked lettered questions and where nothing written after it follows. The header counts conversations (`Unanswered questions (3)`); a row shows the conversation, the first question's title, the number of questions and the wait (`Waited 4 min`, warning colour at thirty minutes), longest wait first. Five rows are shown, **N more** opens the rest and the header folds the block; a row opens the conversation. A card dismissed with **Not options** and a card whose answer is counting down are not listed. Only the newest reply is read, only conversations active in the last seven days are considered, and the whole answer has a 1.5-second budget; a conversation the budget left unread is counted as not checked.
- **The answer card shows how long the reply has waited.** The button above the message box reads `0/2 · 4m`, and its full name reads `Answer card · 0/2 answered · waiting 4 min`; the panel repeats it as `Waited 4 min`. Under a minute the short form is `<1m`, then minutes, hours and days. An answered card shows no wait.
- **The recommended option is labelled and focused.** An option the reply marks as recommended carries a **Recommended** label, and opening the desktop panel moves keyboard focus to it and scrolls it into view, so **Enter** chooses it. A marker must start its line and name one option; the accepted forms now include `Recommended: A`, `推荐：A`, `推荐B`, `我推荐 A`, `建议：A`, `おすすめ：A`, `推奨：A` and `I recommend A`, and a marker may name a question (`推荐：2A`). Prose that keeps going after the letter (`Recommended: A because …`, `推荐A方案`) stays ordinary text.
- **Five seconds to undo a send, with a setting.** **Send** holds the answer for five seconds and shows `Sending in 5s` with **Undo** and **Send now**. **Undo** keeps the answers and sends nothing; **Send now** sends immediately. The setting **Hold sends for 5 seconds so you can undo** is on when no value is stored; turning it off sends at once, and turning it off during a countdown does not cancel that countdown.
- **A sent answer is remembered across a reload.** The confirmed answer and its choices are stored with the card's draft, so after a reload a message typed later is not taken as that card's answer. A countdown a reload stopped sends nothing; a send restored mid-flight is checked against the conversation for up to fifteen seconds and then says `The last send may not have gone through. You can send again.` when it cannot confirm it. An interrupted countdown says `The last send was interrupted; your answer was not sent.`

### Changed

- **The version is 0.18.2.1.** It is the first Clear Chat release for Paseo 0.18.2; the minimum host stays Paseo 0.16.0. The `description` in `paseo-plugin.json` now starts `v0.18.2.1 · `.
- **The settings page has a second switch.** Under **Show an answer card under replies that ask lettered questions**, the **Answer card** card now holds **Hold sends for 5 seconds so you can undo**, with its own note. The page still shows the installed version and **Report a problem**.
- **The answer card's send state is explicit.** Idle, holding, sending, sent and undone are separate states, and a table in the code documents each transition. A confirmed send freezes its snapshot against later messages, so a message typed during the countdown neither cancels nor replaces the answer that was captured.
- **The recommendation reader accepts more forms and fewer false positives.** Line-start markers in Chinese, English and Japanese are read, including a marker that names a question; a marker inside a sentence, or one whose letter runs into prose, is not.

### Fixed

- **A note after a closing mark no longer swallows the next answer.** `1A！（预算有限）` kept a stray bracket and an answer after it was lost; the note reader now steps over the closing punctuation, so `1A！（预算有限）2B` records both answers.
- **An answer can find the card it belongs to across an ordinary reply.** When the agent said something between its card and the answer, the decision was lost; the pairing now looks back through up to three further agent replies and stops at another of your own answers, so a later answer never reaches past an earlier one.
- **A bare letter belongs to the question that offers it.** With several questions, only the letters actually offered are considered; several possible questions leave one unmatched record with that count, and no card in reach leaves the letter out.
- **Two cards counting down at once no longer drop a send.** Sends are serialized per conversation, so a second card's send waits for the first instead of being lost. A message that repeats the card's captured answer is taken as that answer, and the card sends nothing.

### Upgrade notes

- Clear Chat 0.18.2.1 needs Paseo 0.16.0 or newer. The minimum host is unchanged. The checks for this release ran in the web interface of Paseo 0.18.2 on an isolated daemon. The Paseo 0.18.2 desktop app was not checked, and neither were a real agent provider, a physical phone or tablet, Paseo 0.16.x, or Paseo 0.17.x. On Paseo 0.15.x this version cannot be installed or run normally; stay on Clear Chat 0.15.4.x.
- Update with `paseo plugin update clear-chat --ref v0.18.2.1 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.18.2.1`. The install still runs `npm ci --include=dev --ignore-scripts` on the daemon host.
- The settings file is kept. The new hold switch is on until a value is stored. This release writes the decision ledger (`decisions-YYYY-MM.json`, `decisions-backfill.json`) under the plugin data directory; the search keeps its timelines in memory only. A rollback to the previous release keeps the settings, the calendar, the archive and the quote's blank line, loses the decision view, the search and the unanswered block, and does not read the ledger. Removing the plugin deletes its settings and the ledger.

### What was checked

- The screen checks ran in the interface that the `paseo` command starts, on an isolated daemon running Paseo 0.18.2, in a headless browser at 1280×800 and 390×844, with a synthetic agent that used no model and no network. The settings page and the screen were read in English and Simplified Chinese; the Japanese text was not read on the real page for this release. The Paseo 0.18.2 desktop app was not checked. The unanswered block was read: its rows with their wait and order, a row opening its conversation, a card counting down not being listed, the block being absent when nothing waits, and `The last refresh failed; this may not be current.` after the host stopped. On the same build the search named a conversation whose timeline returned only its newest turn and did not name one whose last user message was a machine message; **Only decisions** showed one label, `✓ Only decisions`, when on; and a decision card's **Copy** read back its line. Conversations with no activity in the last seven days are not listed, and `Still recording the decisions from these days…` appears only on the day before yesterday or earlier; the real page was read on today only, and the automated tests cover both.
- **Answer card.** The button read `0/2 · 4m` and its accessible name `Answer card · 0/2 answered · waiting 4 min`; the panel showed `Waited 4 min`, the **Recommended** label on B, and focus on `option-row-B`. At thirty minutes the panel's wait line changed colour; the button's own text colour did not. **Send** produced `Sending in 5s`, **Undo** and **Send now**; **Undo** restored `2 of 2 answered` with nothing sent six seconds later; a completed countdown added `1A 2B` to the conversation. With the switch off, no countdown appeared and the message arrived within 451 ms. At 390 wide the card opened as a bottom sheet with the same wait, label and focus.
- **Decisions.** Eight decisions were read from `decisions-2026-12.json`, written by the background run at 16:11:06, before the screen was first opened at 16:12. The view showed eight cards; a copy read back `2026-12-01 16:09 <title> chose A: Blue-green added: <note>`; an unmatched `1C` read `Answered 1C (question not matched)`. The month line read `Decisions this month: 8`, and a 4×4 px dot sat in the December 1 cell.
- **Search.** `Blue` returned `Found 4`, four decisions with the **Decision** tag and the question, and no duplicate message rows; `SQLite` returned 3, matching the ledger. `ｑａ`, `qa` and `QA` each found the same message, and a Chinese substring found its message. A new message was found at once; pressing a date returned the calendar; **Copy** read back the message; **Quote** inserted `> …` with a blank line; **Escape** and **×** cleared the query; at 390 wide the results replaced the calendar.
- **Recognition.** A read-only November archive of 1,155 user messages in 15 Hermes databases was parsed at an earlier head of this branch: of 134 messages that were pure answers, 132 were recognised. The script paired each message with its nearest reply only and did no look-back, so this is a lower bound; both misses were bare letters with no card.
- **Search timing.** On one development machine with Node.js v22.22.3, over 20,000 generated messages, the in-memory match and sort took a median of 8.5 ms and a full search call a median of 47 ms, measured on an earlier build of this branch. A probe that read 13,200 source messages and 13,200 archived messages took 136–167 ms for the whole pass. The cache figures for slow conversations were not re-measured on the final build.

### Known limitations

- **Only decisions** reads an answer only when the message starts with it; `选 A` and `就 B 吧` are not read. A message that starts with an answer and continues with a condition (`1A 的话我就不去了`) is kept as the answer plus the person's words. A bare letter with several questions is one unmatched record, and a bare letter with no card in the last few replies is not kept.
- The ledger fills in over time: a day older than yesterday can stay without decisions until the 31-day sweep reaches it, and a day that the sweep still covers says so. A conversation whose timeline cannot be read is skipped whole. A decision needs the agent reply that asked it; when that reply is gone, the message is unmatched or not recorded.
- The decision line under the month keeps the wording `Decisions this month` on another month. A decision is read from the shape of the message, so a message that looks like an answer but was prose can be recorded as one (`Plan 2B` is an example).
- Search matches literal substrings, not words, and a query shorter than two characters is not sent. It lists at most the newest 200 hits while the count reports the full number. Older messages can be missing when a conversation's timeline stopped at a page budget or the deadline; the conversations are named. On a synthetic test agent whose timeline returned only the newest turn and reported no older page, earlier messages were not found and no notice appeared; this was not reproduced with a real provider. A count-only month cannot be searched, and an unmatched decision is not searchable because only its question title and chosen option are searched.
- **Unanswered questions** reads only the latest reply and only conversations active in the last seven days; archived and child conversations are out of scope. A conversation the 1.5-second budget left unread is counted, not listed. A timeline read that runs past the 1.5-second budget is counted as not checked for that poll and read again on the next one. A dismissal older than the newest 100 entries can reappear. After you send an answer, an open block can keep listing that conversation for up to a minute, until its next refresh sees your message.
- The wait line turns to the warning colour at thirty minutes in the panel; the button's own text colour does not change. Two cards counting down at once: a message typed for the later card with the same answer can be taken by the earlier card as its own echo, and that send is skipped. Downgrading to a client without sent-answer records and then writing settings drops them, so upgrading again can rebuild a sent card from the timeline and record an earlier message as its answer. A sent card is not shown again after a reload; if its stored record is missing, the card falls back to the timeline and can record a message that came before the answer. A live send that never resolves stays in **sending** with no timeout.

## [0.18.1.2] - 2026-11-29

### Added

- **The hover bubble is a solid card.** Pointing at a day, or moving the keyboard highlight onto it, now shows an opaque card instead of a tinted one: one step darker than the page on a dark theme, white with dark text on a light theme, with a thin border and a soft shadow. A small point under the card stays on the cell you are pointing at, including a cell in the first or the last column, where the card is pulled back inside the grid. The label is 12 px where the cell's text is 11 px, and it is laid out on one line: the card is about as wide as the label it shows — a conservative character-width estimate plus its padding and border, held between 96 and 420 px and then capped at the measured row width; a row narrower than 96 px pulls the card below that floor and the label is clipped instead. Before a row has reported its width the card takes the whole row. On a row too narrow for the whole label the card drops the weekday first, then the word for `messages`; on the four widths that were read (282, 202, 162 and 122 px) the date and the count stayed readable. Even the shortest form can be wider than a very narrow grid, and the row then clips the card; that width was not read. The year view uses the same shorter forms for a month name. The month, the week strip and the year view use the same card. On a narrow screen the card on the first row opens below its cell; on a wide screen, and on every other row, it opens above the cell. In the browser check, before that first-row change, the point sat within 0.01 px of the middle of its cell, the card's bottom edge was 8–9 px above the cell, and the card stayed inside the grid on the first and the last column.
- **A summary of the month under the calendar.** `This month` counts the month's messages, the days with messages, the busiest day with its count, and the average per day. The average divides by the day number of today in the current month, today included, and by the whole month for a past month. A tie for the busiest day goes to the earlier date. Another month shows its own name in place of `This month` and its own numbers.
- **The five conversations you typed in most.** The list is ordered by messages, then by the most recent message, then by the conversation id. Choosing one filters the selected day's list to that conversation, and the row keeps an outline and a background. A bar above the list reads `Showing only <title> · Clear`; choosing the row again, or the bar, clears the filter. Changing the month clears it too. When that conversation has nothing on the day, the list says `No messages from this conversation on this day`.
- **On a wide screen the calendar stays at the top of the left column.** The column keeps its 320 px width. The calendar and its legend sit outside the scrolling area, and the summary and the ranking scroll under them. At 1280×800 the calendar's top stayed at 91 px while the column scrolled 32 px, and the panel moved up by the same 32 px.
- **On a narrow screen the panel sits between the calendar and the list.** The whole month opens by default; selecting a day and navigating leave an open month expanded. **▴** folds it to the selected week and **▾** opens it again. The four numbers wrap by their own width, and the 390-wide screenshot happens to show two rows of two; the five conversations are one row of chips that scrolls sideways. The calendar, legend, month toggle, full panel and day's list scroll together as one page. Collapsing the month returns the panel to the month the week strip shows and drops a filter chosen in another month.
- **A day you open counts in the ranking too.** A conversation another provider read when you open a day adds its rows to the month's ranking as well as the cell and the summary. The list shows five conversations, so its five rows can add up to less than the month. Re-reading the day replaces its rows instead of adding them twice. A day whose own read fails goes back to the host's count; a conversation that fails leaves that conversation's timeline rows out, while the other conversations' proven rows still add as long as the day's other conditions hold — the host's count and the rows its answer returned stay. The day's rows are merged into the cell, the summary and the ranking only when its own read answered, the answer named the count-only records, every archive shard it needed was read and none was defective, the conversation list it needed was not short, and no conversation holds one instant with both a record and an unmatched row. A day whose own answer failed keeps the host's count, lists what the timeline returns, and says its list may be incomplete; when the conversation list can be read, with no filter it also says its count and the rows it can list were not matched, and the `could not be read` line appears only when the conversation list could not be read and the answer left no rows to show. A host that omits the count-only list, a short conversation list, a missing or defective archive shard, and a same-millisecond ambiguity within one conversation keep the host's count, and with no filter the list says the day's count and the messages it can list were not matched, except when the client's own directory read fails with the host's records named and no archive shard defective, which leaves only the plain may-be-incomplete line. Each of them, once it settles, makes the day and its month say they may be incomplete, and none is kept for the next open, so reopening the day reads it again; the day's difference is not turned into a claim that text was not kept.
- **One rule for `may be incomplete`.** The summary and the ranking say `Some conversations could not be read, so these totals and this list may be incomplete.` when the month's read reported a short conversation list, a failed or unreadable archive, a skipped database or conversations it could only read slowly; when the host sent no per-conversation counts at all; when the cells count more messages than the ranking's conversations add up to (five rows can sum to less than the month without the line); or when a day of that month was left uncertain. On a real machine most conversations are not in the Hermes databases, so the line can stay on. The panel keeps three states apart: reconciled, partial (what has been read, with the may-be-incomplete line), and unavailable (the host sent no per-conversation counts, so the ranking is not available). Only the first can say `No messages in this month`; a month with no rows and an unread conversation says the ranking holds only what has been read. The count-only line under the day's list names only the records the answer returned; a row the answer returned with text is a separate record and costs none of them, and a timeline row at the same instant may be one of them, so only the records beyond it are named. While a conversation is filtered only that conversation's own records are consulted, and a host that cannot name its records does not prove the conversation empty.
- **The new sentences are in English, Simplified Chinese, and Japanese.** Sixteen keys were added to the existing `myMessages.calendar` block, and the three language files hold the same keys. The two newest say that a day's count and its rows were not matched, and that an unread month's ranking holds only what has been read. A past month uses its own name; `No messages in this month` appears only when the ranking is complete and the month holds nothing. The Japanese ranking heading reads `メッセージの多い会話` and the Chinese one `消息最多的对话`, which names the list rather than the current month.

### Changed

- **The version is 0.18.1.2.** It is the second Clear Chat release for Paseo 0.18.1; the minimum host stays Paseo 0.16.0. The `description` in `paseo-plugin.json` now starts `v0.18.1.2 · `. The answer card is unchanged, and this release adds no settings.

### Upgrade notes

- Clear Chat 0.18.1.2 needs Paseo 0.16.0 or newer. The minimum host is unchanged. The browser and desktop checks ran on Paseo 0.18.1. It was not checked on Paseo 0.16.x, 0.17.1, 0.17.2, 0.17.3, or 0.17.4; Paseo 0.17.5 was checked for the previous release, not for this release. On Paseo 0.15.x this version cannot be installed or run normally; stay on Clear Chat 0.15.4.x.
- Update with `paseo plugin update clear-chat --ref v0.18.1.2 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.18.1.2`. The install still runs `npm ci --include=dev --ignore-scripts` on the daemon host.
- The settings file is kept and nothing in it changes for this release. A rollback to the previous release keeps it too, and **Copy** and **Quote** stay. Removing the plugin still deletes its settings.

### What was checked

- The browser checks ran in the interface of Paseo 0.18.1 (the web UI the `paseo` command starts), in a headless browser, on an isolated data folder, at 1280×800 and 390×844, with the plugin running. Six hovers were read: the middle of the month, the first column, the last column, the year view, the light theme, and the week strip at 390 wide. All six showed an opaque card (alpha 1) with a shadow, 12 px text on one line with no truncation, the point on the middle of its cell (0.00–0.01 px), the card inside the grid, and the card above the cell on the wide screen and below it at 390 wide (its edge 8–9 px from the cell, the point 2.3–3.3 px from it).
- The left column was read against the cells. November 2026 on the day of the check: 16 messages, 4 days with messages, busiest Nov 27 · 7, average 0.6, against a cell total of 16. January 2026: 81, 16, Jan 5 · 41, 2.6, against 81. December 2025, reached with the month arrow: 60, 14, Dec 31 · 32, 1.9, against 60. The ranking, the filter and the cancel were checked on 5 January: 41 rows, then 21 rows all from **Project log** after that row was chosen, the bar `Showing only Project log · Clear`, and 41 rows again after the same row was chosen once more. Moving to another month cleared the filter and swapped the panel to that month. On a wide screen the left column's scroll area was 281 px tall with 313 to scroll; at scrollTop 32 the calendar's top was 91 px before and after, the legend's top 484 before and after, and the panel's top moved from 503 to 471. At 390 wide the page scrolls as one column: the month grid, the legend, the month toggle, the full summary and the day's list follow one another, and only the ranking's chips scroll sideways. With the whole month open the page's scroll area read 1365 px of content in a 704 px viewport; the toggle read `▴ Hide the month` at 131.73×44 px with its width set by its text; and scrolling put the summary's title and all four numbers in the viewport, with the day's list below them. A failed day read keeps the host's count, marks the day as possibly incomplete, and is read again when reopened. `Some conversations could not be read, so these totals and this list may be incomplete.` was on the page at both widths.
- The earlier calendar regression suite ran on the 0.18.1.2 candidate at a19ee127 and matched its baseline check for check: 10 passed, 5 failed, one needed a person and four were not run. The same five failed in the baseline. The console showed no plugin errors and no page errors. **Quote** on the slow path ran ten times and kept the draft each time; the archived-conversation case opened the conversation and copied the quote.
- The Paseo 0.18.1 desktop app was checked on an isolated instance on the candidate at a19ee127: the settings page read `Clear Chat version 0.18.1.2`, the sidebar row opened the screen, the month summary, the cells and the ranking all read 16 messages (4 days, busiest Nov 27 · 7, 0.6 a day), choosing a ranking row showed only that conversation and choosing it again cleared the filter, and a bubble and the console were read.
- <img width="520" alt="What I said in the dark theme: November 2026, with a solid dark card above Nov 10 that reads Nov 10 Tue · 0 messages" src="docs/images/what-i-said-bubble-dark.png">
- <img width="520" alt="What I said in the light theme: November 2026, with a white card above Nov 10 that reads Nov 10 Tue · 0 messages" src="docs/images/what-i-said-bubble-light.png">
- <img width="520" alt="What I said in the dark theme: the month summary under the calendar, reading 16 messages, 4 days with messages, busiest day Nov 27 · 7 and 0.6 a day, the may-be-incomplete note, and five conversations ranked from 6 down to 1" src="docs/images/what-i-said-month-panel.png">
- <img width="520" alt="What I said in the dark theme: January 2026 filtered to Project log, with the row outlined in the panel and Showing only Project log · Clear above the list" src="docs/images/what-i-said-filter.png">
- <img width="390" alt="What I said at 390 wide, scrolled to the month summary: the four numbers in two rows in that screenshot, the may-be-incomplete note, one row of conversation chips, and the selected day's heading below" src="docs/images/what-i-said-narrow-month-summary.png">

### Known limitations

- On a real machine most conversations are not in the Hermes databases, so `Some conversations could not be read, so these totals and this list may be incomplete.` can stay on. The rule is the same one the cells use.
- A day has a page budget, and two judgements are separate: whether the rows a read returned may be added to the cell, the summary and the ranking, and whether the read is complete enough to be kept. Rows are added only when reconciliation is certain, and each added row is one the day's answer did not count. A conversation that reaches its page budget keeps the rows it did read, and only those the answer did not count are added; a conversation with no readable history on that day returns nothing; a conversation whose read fails after its retries gives nothing, including the pages it had already returned, but the other conversations' proven rows are still added while the rest of the reconciliation holds. Such a day is marked possibly incomplete, is not kept for the next open, and is read again when you reopen it; its added rows still count in the three places, and it is the detail that is not reused. Counting it as zero instead would leave the cell below the rows the list can show.
- Five settling paths still go wrong in this build. On the same host, a day you are not refreshing, whose count the host still reports unchanged but whose messages now come from a different conversation, can keep an earlier read's added rows after a reload or a refresh: the summary can read one or more messages too high and the ranking can count them under the wrong conversation, with no warning of its own, and opening that day shows the earlier list or text while that read is still reusable. A conversation list with more after its twenty-fifth page, brought back after you moved to another day, can leave the first day unmarked, and a day whose earlier short read is being repeated can keep an added row above the host's count, though a day whose own answer reports the short directory is marked before it waits for anything else. A directory read that started before **Refresh** can put its older notices back, drop the refresh's warning that a database was skipped, and make the next day list the directory again. The screen keeps at most 120 day records, one for each day whose read could add rows — whether or not it added any — and none for a day whose read failed or could not be matched, so once 120 such records exist the next one drops the earliest with its added rows and its detail in the same session, and its cell, the summary and the ranking fall back to the host's count without a new warning. And a conversation that fails on a later page, retries included, loses the rows its earlier pages proved, so a day can read one or more too low; that day's month is marked, and its list offers **Try again** unless the filter hides that conversation. Other paths drop rows too — an unsettled read, an evicted record, and rows the host already counted are never added — but only this one throws away pages the same conversation had already returned.
- This version reads Hermes directly. Opening a day also reads another provider's conversation; its rows join the cell, the summary and the ranking together only when the day's answer and the timeline can be matched. Until then all three can leave it out.
- The shadow on the card was seen in the Paseo 0.18.1 browser and in the Paseo 0.18.1 desktop app. On another host, or outside the web interface, it may not be drawn; the card still has its border and its solid fill.
- On a narrow screen the four numbers wrap by their own width; the 390-wide screenshot happens to show two rows of two. The five conversations are one row of chips that scrolls sideways, so the last one can be cut at the right edge until you scroll.
- A card on the first row of the narrow month opens below its cell and can cover the next row. On a wide screen it still opens above the cell and can cover the weekday names.
- On a narrow screen the header arrows were 44×44 in the browser check. **Today** and **Refresh** were shorter than 44 px in an earlier check and were not measured again.
- When the view changes, the keyboard highlight does not follow. That includes pressing **T** and opening a month from the year view.
- It was not checked on a physical iOS or Android device, on Paseo 0.16.x, 0.17.1–0.17.4 or 0.17.5, on a second connected host, or with a history of several thousand days.
- An accent written as hsl or oklch was not entered in the browser UI. Leaving the calendar open across local midnight was not checked.
- A month file that would pass 20 MB keeps later messages as counts only. A row opens the conversation, not the message. Removing the plugin deletes its settings.

## [0.18.1.1] - 2026-11-28

### Added

- **What I said is a calendar, not only today.** The **What I said** row in the sidebar header still opens the full screen. The screen now opens on today in a month view, so you can see which days you typed more and open any day, not only the device's local today. A host that cannot answer the history calls keeps the previous today-only page instead of an empty grid ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **The month is shaded in four steps.** Days with messages use four steps of the same colour, taken from the host theme (the accent's hue and saturation at four lightness steps), not a fixed palette. The steps follow how busy each day is across the whole history, not only the month on screen. The legend reads **Less** / **More** (`少` / `多` in Simplified Chinese, `少` / `多` in Japanese). A day or a month with no messages is a neutral cell at the quiet end of that scale: darker than the first step on a dark theme, lighter than the first step on a light theme. It is not painted as a busy day. The selected day keeps that day's own step colour. A thin ring sits inside the cell, with a thin gap of the page colour between the fill and the ring. Today is not a box: the date is bold, and a small dot sits under it. A bubble on the hovered or focused cell reads like `Nov 25 Wed · 41 messages` (`Jan 14 Wed · 1 message` was the one-message form on the English page). The bubble stays inside the left and right edges of the grid, including a cell in the second column or the second column from the right. The number on a cell uses whichever of the dark or light text colours reads more clearly on that cell. In the browser check most steps used the dark text on the light theme and the light text on the dark theme; the busiest step used the opposite text on both. Every step was at least 4.5 to 1 (light theme 11.81, 8.41, 5.96 and 4.66; dark theme 11.11, 7.54, 5.17 and 5.18; the lowest step was 4.66 to 1) ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **Arrow keys, Enter, and T.** Arrow keys move the highlight: left and right one day, up and down one week, including into the previous or next month. Enter selects the highlighted day and lists it. **T** selects today. The highlight and the selected day are not the same until Enter. The highlight is a dashed box just outside the cell. It appears only while you are using the keyboard (the arrow keys, Enter, Space, **T**, or Tab into the grid). A mouse or touch press does not show it. The grid has one tab stop. In the year view the arrows move among the months that can be opened, and Enter opens that month ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **A year view of twelve months.** The month title (for example **November 2026**) opens the year: twelve months, four across on a wide screen and two across on a narrow one. Each month shows a short name and its total, shaded the same way, and does not repeat the year. In English the short names are Jan, Feb, and so on; in Simplified Chinese and Japanese they are `1月`, `2月`, and so on. Months in the same row are the same height. The bubble, and the name a screen reader reads, still use the full month and year. The month you are looking at keeps its own step colour, with the same thin inner ring and gap as a selected day. Changing the year does not leave that ring on the month with the same number. Months before the first recorded day and months after the current month are dimmed and cannot be opened. A month inside that range with no messages is an empty cell and can still be opened. **‹** / **›** change the year. A bubble reads like `October 2026 · 18 messages`. Choosing a month returns to that month ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **The month arrows cross the year.** Next after December is January of the next year, and the title follows. Previous from January goes to December of the previous year ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **A narrow screen shows one week.** Below the width the screen already treats as compact, the calendar is the week that contains the selected day, seven days starting on Monday. **▾** expands the whole month; choosing a day collapses it again. If you open the calendar on a wide screen and then make the window narrow, the week does not collapse on its own. The expanded month stays until you press **▾**. The header arrows move by a week and stop at the earliest day and at today. At 390 wide those arrows were 44×44, the day cells were 44 px tall, and the list did not scroll sideways ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **The selected day lists what you typed that day.** The rows are the ones the previous release used: local time, conversation title, up to three lines, **Copy**, **Quote**, and a press that opens the conversation on the same host. The heading is `Nov 25 Wed · 41 messages · 9 conversations`, or `Today · Nov 27 Fri` for today. An empty day says `Nothing from you on this day`. While that day is read it says `Reading this day…` ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **An archive keeps messages after Hermes has deleted the conversation.** The plugin stores, on the daemon host, a copy of the messages it counted, so a later Hermes cleanup does not blank a day that was already stored. A session Hermes still has is updated from the latest read (an edited or withdrawn message is not kept twice). A session Hermes no longer has is left as stored. The files are per UTC month under the plugin data directory. If a month file would pass 20 MB, further messages in that month are stored as counts only, and the screen can say `Some old days are stored as counts only; their message text is no longer available.` ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **The new sentences are in English, Simplified Chinese, and Japanese.** They live in the existing `myMessages.calendar` block. On the English page the legend is **Less** / **More**; the Simplified Chinese page showed `2026年11月`, `今天 · 11月27日 周五`, and `少` / `多`; the Japanese page showed `今日 · 11月27日 金` ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).

### Fixed

- **A quote no longer sticks to the draft.** **Quote** on the today page and on the calendar is the same action. It keeps the conversation's draft and adds the quote after the whole draft, with one blank line between them. An empty draft gets only the quote. A draft that already ends with a blank line does not gain another. The quote is not placed at the cursor, so a cursor in the middle of the draft does not split it. In the previous release the draft was kept, but the quote sat against it with no line break. That was seen on Paseo 0.18.0. This release was checked on Paseo 0.18.1 and Paseo 0.17.5: the draft stayed, then a blank line, then the quote ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).

### Changed

- **The version follows Paseo 0.18.1.** 0.18.1.1 is the first Clear Chat release for Paseo 0.18.1. The first three parts are the Paseo version this release is for, and the fourth counts Clear Chat's releases for it. The minimum host stays Paseo 0.16.0 (`paseo-plugin.json` `requirements.paseo` is still `>=0.16.0`). The answer card is unchanged. The plugin adds no settings ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **The one-line description names the calendar.** This release changes the `description` in `paseo-plugin.json` to: `v0.18.1.1 · Answer an agent's lettered questions with a card, open What I said as a calendar of the days you typed, and copy or quote a message from its row.` ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **Days are still the device's local calendar days.** The grid starts on Monday. Counts are asked for in the time zone `Intl` reports for the page. A message at 07:30 in Japan on 1 January fell on 1 January in a Japan-zone page and on 31 December in a UTC page ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).

### Upgrade notes

- Clear Chat 0.18.1.1 needs Paseo 0.16.0 or newer. The minimum host is unchanged. The browser checks ran on Paseo 0.18.1 and Paseo 0.17.5, both of which showed the calendar. It was not checked on Paseo 0.16.x, 0.17.1, 0.17.2, 0.17.3, or 0.17.4. On Paseo 0.15.x this version cannot be installed or run normally; stay on Clear Chat 0.15.4.x ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- Update with `paseo plugin update clear-chat --ref v0.18.1.1 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.18.1.1`. The install still runs `npm ci --include=dev --ignore-scripts` on the daemon host ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- The settings file is kept. The calendar has no settings of its own: the answer card switch, saved replies, dismissed false detections, and unfinished drafts stay as they are. After the update, **What I said** is the calendar on a host that answers the history calls. A rollback to the previous release keeps the settings and returns that screen to today only; **Copy** and **Quote** stay, because that release already has them. It does not bring back the conversation-header button or the panel beside the conversation. That release does not read the archive this version writes. A rollback to an earlier release still drops **Copy** and **Quote** and can bring the header button and the panel back. Removing the plugin still deletes its settings ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- **How long a read took, and under what conditions.** These figures are not a promise for another machine. They are also not the on-screen time of a history of several hundred conversations.
  - Off the screen, in Paseo's bundled Node 24, a standalone read opened Hermes's databases read-only and did not start a provider. It was not the installed plugin and not the screen. On the conversation set the screen uses (730 conversations, 722 after leaving out sub-agents), three full reads back to back took 0.351 s, 0.365 s, and 0.380 s. The run that also compared every day with Hermes's own replay took 0.388 s; all 52 days matched (1,929 messages each way), from 2026-08-26 through 2026-11-27. Opening the previous day from that run's temporary archive took 0.2 ms (130 messages); reading that day from the database took 222 ms. A day 30 days earlier took 135 ms from the database and had 0 messages, because that history had already been removed. The machine load during these runs was 8–10.
  - On the screen, in a headless browser, with a prepared history of 62 days and 247 messages: opening the earliest day took 239 ms on Paseo 0.18.0 and 342 ms on Paseo 0.17.5. That timing was taken before the later text-colour, empty-month, and narrow-arrow adjustments, which do not change the read. A history of several thousand days was not opened on the screen. A full read inside the installed plugin on a history of several hundred conversations was not timed again for this release.

### What was checked

- The browser checks ran in the interface of Paseo 0.18.1 and of Paseo 0.17.5 (the web UI the `paseo` command starts), in a headless browser, on an isolated data folder, at 1280×800 and 390×844. Both hosts were running the plugin. The calendar opened on the month; dark theme cells used four different fills, all lighter than the page; the legend, the year view (twelve months, four across), the week strip at 390 wide (no sideways overflow, day cells 44 px tall), the cross-year step from December 2025 to January 2026, **Copy** (the clipboard matched the row), and a row press (the conversation opened) were checked on both hosts. Arrow keys moved the highlight without changing the selected day; Enter selected the highlighted day, including after a month change; **T** selected today; the year-view arrows skipped a month that could not be opened. In an earlier pass, a bubble sat above the cell and stayed inside a 360×740 viewport. The day boundary followed the page time zone. A database that could not be opened showed `Some conversations could not be read, so some counts may be incomplete.` and the line went away after that database was removed and **Refresh** was pressed. The console showed no plugin error on either host. The day numbers used whichever text colour read more clearly on each cell; every step was at least 4.5 to 1 (the lowest 4.66 to 1). At 390 wide the header arrows were 44×44. **Quote** kept an existing draft and placed the quote after it, with one blank line between them, on both Paseo 0.18.1 and Paseo 0.17.5, on the today page and on the calendar. Empty days and empty months in range use a neutral fill at the quiet end of the scale. On Paseo 0.18.1, on a day filled in from the timeline, **Quote** was checked for today and for 14 January: an empty draft, a draft that was kept, a draft ending in one line break, and a draft that already ended with a blank line. The draft stayed, then a blank line, then the quote. A cursor in the middle of the draft left the quote at the end. On Paseo 0.18.1, on an archived conversation, **Quote** opened the conversation and copied the quote, with `Can't insert into this conversation — quote copied`. The Paseo 0.18.1 desktop app was checked on an isolated instance: the settings page showed Clear Chat 0.18.1.1, the sidebar row opened the screen, and the month, a day, the keyboard, the year view, a row that opened the conversation, and **Quote** keeping the draft were checked. The console showed no plugin error. It was not checked on a physical iOS or Android device, on Paseo 0.16.x or 0.17.1–0.17.4, with an accent written as hsl or oklch, or on a second connected host. Simplified Chinese and Japanese labels were read on Paseo 0.17.5, and also on Paseo 0.18.0 in an earlier pass. A row with no text was not on the page ([PR #537](https://github.com/jasonhnd/paseo-clear-chat/pull/537)).
- <img width="520" alt="What I said in the dark theme: January 2026 as a month grid, days with messages in green and empty days in grey, and a Less to More legend" src="docs/images/what-i-said-month-dark.png">
- <img width="520" alt="What I said in the light theme: January 2026 as a month grid, days with messages in green and empty days in grey, and a Less to More legend" src="docs/images/what-i-said-month-light.png">
- <img width="520" alt="What I said in the dark theme: the year 2026 as twelve months, busier months greener, months with no messages in grey, and December dimmed" src="docs/images/what-i-said-year-dark.png">
- <img width="520" alt="What I said in the dark theme: the month title reads December 2025, with the later days of that month shaded green" src="docs/images/what-i-said-cross-year.png">
- <img width="520" alt="What I said in the dark theme: one week, Nov 23–29, under the title November 2026" src="docs/images/what-i-said-narrow-week.png">
- <img width="520" alt="What I said in the dark theme: January 2026, with a bubble that reads Jan 5 Mon · 41 messages" src="docs/images/what-i-said-tooltip.png">

### Known limitations

- This version reads Hermes directly. A conversation from another provider is filled in from its timeline when you open that day, and until then that day's cell and the month and year totals can leave it out. The earliest day the calendar can open comes from the Hermes read, so a day that only another provider has can stay closed.
- A conversation Hermes did not return (no session id, or the session was not in a database this read could use) is on that same fill-in path, not only other providers. The fill-in still walks the timeline, so a day with many such conversations can be slow. The older figure — about one second per conversation restored from storage with Codex right after a daemon restart, and about four seconds for a test agent, measured on Paseo 0.17.4 — was for that timeline read. It was not measured again for this calendar.
- If the host cannot make the history calls, **What I said** stays the today-only page. If the calls fail, the screen tries once more; if they still never answer, it uses the today-only page until you open the screen again. Paseo 0.18.1 and 0.17.5 answered the calls, so this fallback was not seen on a real host.
- **Quote** keeps the draft and adds the quote after it, with one blank line between them. It does not place the quote at the cursor. A conversation with no input, including an archived one, is opened and the quote is copied, with `Can't insert into this conversation — quote copied`. That archived case was checked on the calendar, on Paseo 0.18.1.
- The first time **Quote** opens a conversation, the input can take a few seconds to appear. One cold open on Paseo 0.18.0 took about 4.2 seconds; the input appeared already holding the quote. That was only seen on a prepared test conversation, not on an ordinary conversation, and it was not measured again after **Quote** was changed to append after the draft. Opening that same conversation again took about a tenth of a second.
- A row opens the conversation, not the message. On a host without client navigation, a row press copies the message instead.
- A message with no text still answers **Copy** with `This message has no text to copy` and **Quote** with `This message has no text to quote`. That row was not on the page in this check.
- Conversations another agent started are not listed, and nothing typed into them directly is listed either. Conversations whose provider is unavailable are not listed by the host, so they are not read.
- A message is left out when its text starts like a machine message (a host envelope, an instruction tag, a pasted context header, or a delegation wrapper).
- The timeline fill-in reads up to a set number of pages per conversation, so it can stop short of a day. The screen then says the list may be incomplete and offers **Try again**. A partial loss inside one conversation is not always called out; the list shows what came back.
- Days already removed by Hermes and never stored in the archive stay empty. In the off-screen read above, a day 30 days back had 0 messages for that reason.
- A month file that would pass 20 MB keeps later messages as counts only. The screen can say how many, and that the text was not kept.
- The bubble on the first week can cover the weekday names.
- On a narrow screen the header arrows were 44×44 in the browser check. **Today** and **Refresh** were shorter than 44 px in the first check (about 31 px tall) and were not measured again.
- The number on each cell uses whichever of the dark or light text reads more clearly on it. The browser check read at least 4.5 to 1 on every step (the lowest 4.66 to 1). If the accent cannot be parsed, the older per-step colours are used. An accent written as hsl or oklch was not entered in the browser UI. Changing the text-size setting was not shown to change the calendar's type size (both readings were 15 px).
- Leaving the calendar open across local midnight was not checked. The today-only fallback still marks its rows as an earlier day the next time you scroll or press, until **Refresh**.
- The detail list is remembered in memory for up to 120 days. After a restart it is read again. The archive is the copy that survives a restart.
- The Paseo 0.18.1 desktop app was checked on an isolated instance: the settings page showed Clear Chat 0.18.1.1, the sidebar row opened the screen, and the month, a day, the keyboard, the year view, a row that opened the conversation, and **Quote** keeping the draft were checked. The console showed no plugin error. It was not checked on a physical iOS or Android device, on Paseo 0.16.x or 0.17.1–0.17.4, at other window sizes, on a second connected host, or with a history of several thousand days.
- If you open the calendar on a wide screen and then make the window narrow, the week does not collapse on its own. The expanded month stays until you press **▾**.
- When the view changes, the keyboard highlight does not follow. That includes pressing Enter to open a month from the year view, choosing a day on the narrow screen, and pressing **T** to jump to the current month.
- Removing the plugin deletes its settings. Back them up first.

## [0.17.5.2] - 2026-11-27

### Added

- **A What I said row opens its conversation.** On the **What I said** screen, pressing a row opens the conversation the message was sent in, on the same host; the screen passes the row's agent and its host, so a row from a second connected host opens on that host. An archived conversation opens too, with the host's archived notice and no input. On a host without client navigation, pressing a row still copies the message, as before ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- **Copy and Quote on every row of the screen.** **Copy** copies the original message and shows `Copied` (the previous row behaviour). **Quote** focuses that conversation's input and inserts the message as a Markdown quote at the cursor: every line starts with `> `, a blank line becomes `>`, blank lines around the message are dropped, one empty line follows, and the cursor stays in the input. The buttons sit outside the row's press target, so a button press does not open or copy the row, and both are 44 px tall ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- **A conversation without an input keeps the quote.** When the conversation has no input (an archived conversation, or a host that does not expose composers), or focusing fails, the screen opens the conversation and copies the quote instead, with the toast `Can't insert into this conversation — quote copied` ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- **An empty message says what it cannot do.** A message with no text (shown as `(image)`) answers **Copy** with `This message has no text to copy` and **Quote** with `This message has no text to quote` ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).

### Changed

- **The locales gain the row actions in the `myMessages` block.** `copy`, `quote`, `quoteCopied`, `quoteNoText` and `screenOpenHint` are translated in `en`, `zh-CN` and `ja` ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- **The answer card is unchanged, and the plugin adds no settings.** The minimum host version stays Paseo 0.16.0; apart from the version, `package.json` and its host dependencies are unchanged. This is another Clear Chat release for Paseo 0.17.5: the first three parts of the version are the Paseo version, and the fourth counts Clear Chat's releases for it ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- **The plugin's one-line description names the row action and the two buttons.** `paseo-plugin.json` opens with the version and now names opening the conversation from a row and copying or quoting from the sidebar screen ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).

### Removed

- **The conversation header button and the panel beside the conversation are gone.** This release removes the **What I said** button from the conversation header and the panel it opened, including its top line of today's machine-message and own-message counts. Today's messages are on the **What I said** screen, opened from its row in the sidebar header. The panel's strings — `summary`, `loading`, `error`, `partial`, `liveStopped`, `pickConversation` and `stale` — are removed from `en`, `zh-CN` and `ja`; the screen's strings stay ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).

### Upgrade notes

- Clear Chat 0.17.5.2 needs Paseo 0.16.0 or newer. The minimum host version is unchanged: row navigation is feature-detected, and on a host without client navigation a screen row press still copies. The browser checks ran on Paseo 0.17.5; it was not checked on Paseo 0.16.x, 0.17.1, 0.17.2, 0.17.3 or 0.17.4. On Paseo 0.15.x this version cannot be installed or run normally; stay on Clear Chat 0.15.4.x ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- Update with `paseo plugin update clear-chat --ref v0.17.5.2 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.17.5.2` ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- The settings file is kept. The plugin has no settings of its own and writes none: the answer card switch, saved replies, dismissed false detections and unfinished drafts stay as they are. No stored setting belonged to the panel, and the settings parser ignores keys it does not know, so nothing in the file needs migrating. After the update the conversation header no longer has a **What I said** button and there is no panel beside the conversation; to read today's messages, open the **What I said** screen from its row in the sidebar header. A rollback to the previous release keeps the settings and brings the header button and the panel back, and the screen's rows return to copy-only, because that release has no **Copy** or **Quote** buttons. Removing the plugin still deletes its settings ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).

### What was checked

- The browser checks ran in the interface of Paseo 0.17.5 (the web UI the `paseo` command starts), in a headless browser, at 1280×800 and 390×844, with a synthetic provider and a real provider (Codex), on commits f9f0da30 and 56087f61. On the screen: pressing a row opened the conversation, including an archived conversation and one on a second connected host; **Quote** inserted the quote into the conversation of that row and left another conversation's draft untouched; an archived row's **Quote** opened the conversation and copied the quote with its toast; **Copy** copied the message and did not open the row; at 390 wide the buttons were 51×44 and 56×44 and stayed inside the viewport; the Simplified Chinese labels and toasts read as translated; a row with no text (a whitespace-only message, shown as `(image)`) answered **Quote** with a no-text toast; and the console showed no plugin errors. The panel was checked at those commits before it was removed, and it is not part of this release. The first checked commit had 36 px buttons; the second checked commit (`56087f61`) raised them to 44 px, skipped an empty message on **Quote**, trimmed blank lines around the quote and asked for the input again after focusing. After the second checked commit, `6d1e37c` builds the quote line by line, trims blank edges and gives **Quote** its own empty-message toast (covered by unit tests), and `9c40a10` strengthens the test that guards against slow line-break handling. Then `80a0dba` removed the header button and the panel, and `9618fe4` narrowed the quote action's types without changing its behaviour. The browser checks were repeated on `80a0dbaa`, the commit that removed the panel: the conversation header had no **What I said** button and there was no panel, while the sidebar row stayed; a row press opened a conversation and an archived conversation; **Quote** inserted into the conversation of that row and left another conversation's draft untouched; **Copy** copied the message without opening the row; at 390 wide the buttons were 51×44 and 56×44 inside the viewport; the settings page showed version 0.17.5.2; and the console showed no plugin errors ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- Desktop app: Checked in the Paseo 0.17.5 desktop app for macOS (Apple silicon), run isolated with its own data folder and driven through its debugging port, on commits 80a0dbaa and 9618fe47: the conversation header had no **What I said** button and there was no panel; pressing a row opened the conversation, including an archived one; **Quote** inserted into the conversation of that row and left another conversation's draft untouched; an archived row's **Quote** opened the conversation and copied the quote with its toast; **Copy** copied the message without opening the row; a message with no text answered **Quote** with its no-text toast; the settings page showed version 0.17.5.2; and the console showed no plugin errors. No screenshots were taken in the desktop app ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- `npm test` passes 663 of 663 in `TZ=UTC` and in `TZ=Asia/Tokyo`, and `npx tsc --noEmit` exits 0 ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).

### Known limitations

- The screen lists today's messages, the device's local calendar day; nothing from an earlier day is listed ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- Conversations created by another agent are not listed, and nothing typed into them directly is listed either ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- Conversations whose provider is unavailable are not listed by the host, so they are not read ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- Some providers cannot give back the history of a conversation restored from storage. Such conversations are counted as `Conversations without readable history today: N` instead of being listed; they are not cached, and **Refresh** and **Try again** read them again ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- A total loss of today's history is detected; a partial loss is not reported, and the screen lists what the provider gave back without a warning ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- Reading a conversation that is not loaded makes the daemon load it from storage, which takes time and memory until the daemon's idle cleanup ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- A screen row opens the conversation, not the message: the plugin API has no scroll-to-message surface ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- An archived conversation has no input, so **Quote** on the screen opens the conversation and copies the quote ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- **Quote** inserts at the cursor and does not replace an existing draft ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- On a host without client navigation, a screen row press copies the message instead of opening the conversation ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- Right after a daemon restart, opening the screen takes about a second per conversation restored from storage with Codex; a test agent took about 4 s per conversation, so another provider can be slower ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).
- Removing the plugin deletes its settings. Back them up first ([PR #535](https://github.com/jasonhnd/paseo-clear-chat/pull/535)).

## [0.17.5.1] - 2026-11-27

### Added

- **A “What I said” screen for today's messages across this host's conversations.** A **What I said** row in the sidebar header opens a full screen that lists the messages you typed today — the device's local calendar day — across this host's conversations, conversations archived today included; what it leaves out is under Known limitations. Each row shows the conversation title, the local `HH:MM` and up to three lines of the body; pressing a row copies the message exactly as it was sent and shows a **Copied** toast, and a row that holds only an image says there is no text to copy. The top line counts the day, for example `From you today: 12 · Conversations: 3`; while the screen reads it shows `Reading 3 of 7…`. A conversation that could not be read, one that ran out of its page budget, and the count of conversations whose history the host could not give back are reported together: the screen says `This list may be incomplete.` and offers **Try again** ([PR #532](https://github.com/jasonhnd/paseo-clear-chat/pull/532)).
- **Refresh, Try again, and a day that has moved on.** While it reads, rows appear as each conversation is read. **Refresh** and **Try again** list the directory again and start again from an empty list, which refills for conversations already read today; the difference is that **Try again** gives a conversation that was only partly read or failed a doubled page budget, up to a cap. One read runs at a time, and a request that arrives during a read collapses into one follow-up. A screen left open past local midnight marks its rows as an earlier day's the next time it is scrolled or pressed, until **Refresh** ([PR #532](https://github.com/jasonhnd/paseo-clear-chat/pull/532)).
- **The conversation list is read newest first and paging stops early.** The directory is listed with archived conversations included, 200 per page, sorted by update time descending; paging stops at the first page on which no conversation could belong to today, so the length of the archive does not change the work, and reaching the 25-page cap while today's conversations are still showing marks the list partial. Conversations created by another agent are skipped, and nothing typed into them directly is listed either: their prompts were written by an agent, not by you ([PR #532](https://github.com/jasonhnd/paseo-clear-chat/pull/532)).
- **One conversation at a time, cached for the day.** Each kept conversation is read on its own from the timeline tail back to the start of the day, with the same user-message classification as the panel; archived conversations go through the host's history path, and a failed read is retried twice, 250 ms apart. A complete read is cached for the day per conversation while its last user message time is unchanged; the cache holds at most 1,000 conversations and drops entries from an earlier day ([PR #532](https://github.com/jasonhnd/paseo-clear-chat/pull/532)).

### Changed

- **The version follows Paseo 0.17.5.** This is the first Clear Chat release for Paseo 0.17.5. The first three parts of the version are the Paseo version this release is for, and the fourth counts Clear Chat's releases for it. The minimum host version is unchanged at Paseo 0.16.0.
- **The panel beside the conversation and the answer card are unchanged.** The screen registers its own sidebar row and screen, reuses the panel's message classification, and adds no settings of its own ([PR #532](https://github.com/jasonhnd/paseo-clear-chat/pull/532)).
- **The locales gain eight `screen*` keys in the `myMessages` block.** The summary, loading and progress lines, the incomplete-list and unreadable-history notices, the earlier-day notice, **Refresh**, and the untitled-conversation fallback are translated in `en`, `zh-CN` and `ja`; the screen reuses the panel's `myMessages.title` for its name ([PR #532](https://github.com/jasonhnd/paseo-clear-chat/pull/532)).
- **The plugin's one-line description names the screen too.** `paseo-plugin.json` still opens with the version and now reads `… in a panel beside the conversation or a sidebar screen.`

### Upgrade notes

- Clear Chat 0.17.5.1 needs Paseo 0.16.0 or newer. The minimum host version is unchanged: the three host interfaces the screen uses — a sidebar header item, a screen, and an open-screen call — are present since Paseo 0.16.0, and on a host without the first two the screen and its sidebar row are not registered. The browser checks ran on Paseo 0.17.4; it was not checked on Paseo 0.16.x, 0.17.1, 0.17.2 or 0.17.3. On Paseo 0.15.x this version cannot be installed or run normally; stay on Clear Chat 0.15.4.x.
- Update with `paseo plugin update clear-chat --ref v0.17.5.1 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.17.5.1`.
- The settings file is kept. The screen has no settings of its own and writes none: the answer card switch, saved replies, dismissed false detections and unfinished drafts stay as they are. A rollback to the previous release keeps the settings and removes the screen, because that release does not have it. Removing the plugin still deletes its settings.
- **How long the screen takes, measured.** On Paseo 0.17.4 with a real provider (Codex): 20 conversations already loaded were read in 0.38 s; right after a daemon restart, when all 20 had to come back from storage — 5 of them archived — the same list took 20.4 s, about a second each. A test agent that needs no model took about 4 s per conversation restored from storage, so another provider can be slower. Rows appear as each conversation is read. These are measurements under those conditions, not a promise for other hosts or providers.
- **What was checked.** The browser checks ran in the interface of Paseo 0.17.4 (the web UI the `paseo` command starts), in a headless browser, at 1280×800 and 390×844, on commit 0b334a91. The sidebar row opened the screen; rows and conversation titles were right; a row copy was byte-identical and showed its toast; at 390 wide the row is in the sidebar drawer and the list does not overflow sideways; the panel's button beside the conversation was still there; the console showed no plugin errors; a conversation of a real provider (Codex) that had been archived still listed its messages after the daemon restarted; and a conversation of the test agent, which cannot replay its history, was counted as unreadable. The release head was smoke-checked on commit f3e154dd (the code is the same as this version; the commits after it change the version number and documents only) in the browser interface of Paseo 0.17.4: 20 Codex conversations, 5 of them archived, all listed in 19.6 s after a daemon restart with no warning; a row copy was byte-for-byte identical; at 390×844 the entry was in the sidebar drawer; the console showed no plugin errors. The release head was also smoke-checked on commit eacbbc2a (the code is the same as this version; the commits after it change documents only) in the browser interface of Paseo 0.17.5: the settings page reads `Clear Chat version 0.17.5.1` and the plugin list reads `v0.17.5.1`; an answer card was answered and sent; the panel and the screen each copied a row byte-for-byte; at 390 wide the screen's row was in the sidebar drawer; the console showed no plugin errors. It was not checked in the desktop app, on physical iOS or Android devices, in the dark theme, in the Japanese interface, in the Simplified Chinese interface apart from the answer card, or at other viewport sizes. `npm test` passes 726 of 726 in `TZ=UTC` and in `TZ=Asia/Tokyo`, and `npx tsc --noEmit` exits 0.
- Also checked on Paseo 0.17.5: the answer card at 1280×900 and 390×844 and in the Simplified Chinese interface; a half-answered draft and the settings kept across the update from the previous release; the panel beside the conversation; the What I said screen at 1280×800 and 390×844, with its title clear of the sidebar toggle at 1280 wide and of the back button at 390 wide; 6 Codex conversations, 2 of them archived, all listed after a daemon restart; and no plugin errors in the console. How long the screen takes was not measured again on Paseo 0.17.5.

### Known limitations

- The screen lists today's messages, the device's local calendar day; nothing from an earlier day is listed.
- Conversations created by another agent are not listed, and nothing typed into them directly is listed either.
- Some providers cannot give back the history of a conversation restored from storage. Such conversations are counted as `Conversations without readable history today: N` instead of being listed; they are not cached, and **Refresh** and **Try again** read them again.
- Reading a conversation that is not loaded makes the daemon load it from storage, which takes time and memory until the daemon's idle cleanup.
- A total loss of today's history is detected; a partial loss is not reported, and the screen lists what the provider gave back without a warning.
- Conversations whose provider is unavailable are not listed by the host, so they are not read.
- A row copies the message and does not jump back to it: the plugin API has no scroll-to-message surface.
- Right after a daemon restart, opening the screen takes about a second per conversation restored from storage with Codex; a test agent took about 4 s per conversation, so another provider can be slower.
- Removing the plugin deletes its settings. Back them up first.

## [0.17.4.2] - 2026-11-26

### Added

- **A “What I said” panel beside the conversation.** A workspace header button (the message icon, named **What I said**) opens a panel for the conversation in front. Its top line counts today, for example `Machine messages today: 5 · From you: 7`; below it the reader's own messages are listed newest first, each with its local `HH:MM` and at most three lines of the body, in a virtualized list. A row press copies the message exactly as it was sent, spaces and line endings included, and shows a **Copied** toast; it does not jump to the message. A row that holds only an image has no text to copy and says so ([PR #530](https://github.com/jasonhnd/paseo-clear-chat/pull/530)).
- **The panel keeps itself current.** It reads again at the next local midnight and when the app comes back to the foreground, throws away a read that lands after midnight and reads again, and updates the counts and the list when a new message arrives while the panel is open. A warning that new messages are not coming through appears only after the live subscription has failed, not while the first one is still connecting ([PR #530](https://github.com/jasonhnd/paseo-clear-chat/pull/530)).
- **Machine messages are counted, not listed.** Host envelopes, instruction tags, pasted context headers and delegation wrappers are machine messages. A message inserted mid-turn counts as the reader's and is listed with the exact body between its markers, and an image-only message is shown as `(image)`. Only a complete wrapper is unwrapped: the original first line must be the opening marker line ending with `]`, and a closing marker must stand alone on its own line. Text that merely mentions a marker stays the reader's own message, to read and to copy ([PR #530](https://github.com/jasonhnd/paseo-clear-chat/pull/530)).
- **Every read goes through one queue.** The first read, a new message, a restored subscription, midnight, the foreground, and **Try again** are the same read, run one at a time; triggers that arrive while a read runs collapse into one follow-up, and that follow-up still runs after a failed read. A read that runs out of its page budget (40 pages at first) is published as partial with **Try again**, which doubles the budget up to 320 pages; a budget that reached full coverage is kept for later refreshes. A partial read for the day already on screen merges its rows with the rows shown, by key: every row the read found is shown, rows older than the range it covered stay, rows inside that range it no longer found (for example after a rewind) are dropped, and the reader's count is at least the number of rows listed. Counts that belong to an earlier day are marked stale with **Try again** and are never shown as today's ([PR #530](https://github.com/jasonhnd/paseo-clear-chat/pull/530)).
- **The header button resolves the conversation and does not guess.** The button reads the agent directory to its last page (at most 25 pages of 200 entries; past that it says the conversation list could not be read) and compares the focused composer in one synchronous step; the single-conversation fallback runs only on a complete directory. With several conversations in the workspace and none in front, the action rejects with a localized sentence that the host shows as its own toast, before any panel is open. A failed workspace listing is retried (0.5 s, 1 s, 2 s, then every 30 s) until it succeeds or the plugin stops, because workspace updates arrive only through a successful subscribed listing ([PR #530](https://github.com/jasonhnd/paseo-clear-chat/pull/530)).

### Changed

- **The version stays on Paseo 0.17.4.** 0.17.4.2 is the second Clear Chat release for Paseo 0.17.4. The first three parts of the version are the Paseo version the checks ran on, and the fourth counts Clear Chat's releases for it. The minimum host version is unchanged at Paseo 0.16.0.
- **The panel opens beside the conversation, not in the host's tab menu.** It declares the explorer and workspace locations and opens in the explorer pane, which the host places beside the conversation; when the host cannot place it there, the button falls back to a main-pane tab, and when both fail the error reaches the host's action handler. On a compact layout the host reveals its Explorer overlay for it, so the panel covers the conversation while that overlay is open ([PR #530](https://github.com/jasonhnd/paseo-clear-chat/pull/530)).
- **The locales gain a `myMessages` block.** The panel title and button name, the counts line, the copied and copy-failed toasts, the empty, partial, stale, read-error and live-stopped states, and the guidance for a workspace with no conversation in front are translated in `en`, `zh-CN` and `ja` ([PR #530](https://github.com/jasonhnd/paseo-clear-chat/pull/530)).
- **The answer card is unchanged.** Apart from moving the host-envelope check into `client/envelope.ts` and importing it back, the card's code is not touched; the panel registers its own host surface and reads the same projected timeline pages the card reads ([PR #530](https://github.com/jasonhnd/paseo-clear-chat/pull/530)).

### Upgrade notes

- Clear Chat 0.17.4.2 needs Paseo 0.16.0 or newer. The minimum host version is unchanged: the plugin uses no host interface that appeared after 0.16.0. The browser checks ran on Paseo 0.17.4; it was not checked on Paseo 0.16.x, 0.17.1, 0.17.2, or 0.17.3. On Paseo 0.15.x this version cannot be installed or run normally; stay on Clear Chat 0.15.4.x.
- Update with `paseo plugin update clear-chat --ref v0.17.4.2 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.17.4.2`.
- The settings file is kept. The panel has no settings of its own and writes no settings: the answer card switch, saved replies, dismissed false detections and unfinished drafts stay as they are. A rollback to the previous release keeps the settings and removes the panel, because that release does not have it. Removing the plugin still deletes its settings.
- The browser checks ran in the interface of Paseo 0.17.4 (the web UI the `paseo` command starts), in a headless browser, at 1280×800 and 390×844, with a test agent that needs no model, on commit acd5b7e3. The commits after it keep retrying the workspace list and drop rows that a partial read no longer finds; the release head was smoked on commit df6b6258 (the code is the same as this version; the commits after it change documents and the plugin's one-line description only): the same set passed in the browser interface of Paseo 0.17.4, with the host toast confirmed by in-page sampling for the several-conversations cell; the settings page reads `Clear Chat version 0.17.4.2` and the plugin list reads `v0.17.4.2`. The full set ran with the interface in English: the panel opens beside the conversation; no “not coming through” warning appears in the first 3 seconds after it opens; the list holds the reader's messages while machine messages are counted; a real conversation replayed from its original text; a row copy is byte-for-byte identical and shows its toast; live updates while the panel is open; at 390×844 the button is in the **Workspace actions** sheet and the panel opens full screen; the console shows no plugin errors; the answer card still works; and with several conversations and none in front the host shows Clear Chat's message in its own toast and nothing opens. It was not checked in the desktop app, with a real model, on physical iOS or Android devices, on Paseo 0.16.x, 0.17.1, 0.17.2 and 0.17.3, in the dark theme, in other interface languages, or at other viewport sizes. `npm test` passes 696 of 696 in `TZ=UTC` and in `TZ=Asia/Tokyo`, and `npx tsc --noEmit` exits 0.

### Known limitations

- The panel shows today's messages, the device's local calendar day; nothing from an earlier day is listed.
- A row copies the message and does not jump to it: the plugin API has no scroll-to-message surface.
- A machine message is recognised by its leading text, so a message that opens with one of those shapes for another reason is counted as a machine message and is not listed.
- A row that holds only an image has no text to copy; pressing it says so instead of copying.
- A day has a page budget. A read that stops short says it is partial and offers **Try again**, which reads further each time, up to a cap; the counts are then a lower bound, at least the number of rows listed.
- While the panel is open, every timeline event asks for a fresh read of today, and a large conversation may read several pages for one event.
- The button is in the workspace header; with several conversations in the workspace and none in front, it does not guess and the host shows Clear Chat's message in its own toast.
- On a compact layout the panel covers the conversation while the host's Explorer overlay is open. At phone width the header button sits in the **Workspace actions** sheet.
- Removing the plugin deletes its settings. Back them up first.

## [0.17.4.1] - 2026-11-24

### Fixed

- **The composer button follows the agent's running state.** While the agent is answering, the button above the message box is no longer shown for a card the reader can still edit, so it no longer stays there to open onto the “reply is still running” message; it returns with the same progress when the run ends, and a read-only card that is still waiting for an answer keeps its button. A switch away and back, and turning the answer card off and on again, both leave the button in step with the agent. While the host has not reported a status, the button stays visible ([PR #527](https://github.com/jasonhnd/paseo-clear-chat/pull/527)).
- **A continued card survives a reload, a switch away, and an ordinary message.** A successful **Continue answering** now writes an optional `resumed: true` field into the saved draft and unlocks the card only after the write settles; a failed write leaves the card waiting. A reload, a return to the conversation, or another ordinary message in the same conversation then leaves the card editable with its saved choices and position, without a second **Continue answering**. A newer answer card still ends the older card, and a message recognised as this card's answer still replaces those choices ([PR #527](https://github.com/jasonhnd/paseo-clear-chat/pull/527)).
- **Two quick presses on Continue count as one.** The second press shares the call the first one started, so it neither writes again nor rolls back the stored `resumed` field after the first press stored it ([PR #527](https://github.com/jasonhnd/paseo-clear-chat/pull/527)).
- **A draft that could not be read is read again instead of being taken as “no draft”.** A failed read is remembered per card and retried when the saved preferences become ready, on a new reply, and on a new user message. A read that succeeds and finds no draft, or a shape this version rejects, is final and not retried ([PR #527](https://github.com/jasonhnd/paseo-clear-chat/pull/527)).

### Changed

- **The version follows Paseo 0.17.4.** The first three parts of the Clear Chat version are the Paseo version this build was checked with, and the fourth counts Clear Chat's releases for that host version. The minimum host version is unchanged at Paseo 0.16.0: the plugin uses no host interface that appeared after 0.16.0.
- **The host badge still reads tested 0.17.4.** The badge names the browser interface this build was checked in, and `OVERVIEW.md` and `OVERVIEW.zh-CN.md` name the same host version, the viewport and the languages that were measured.
- **The draft schema accepts one new optional field.** `answerDraftSchema` in `shared/settings.ts` accepts `resumed: true` and nothing else. The previous release's schema parses a draft that carries it, keeps the saved choices, and drops the flag, so a rollback keeps the saved choices; the older build does not remember that the reader continued ([PR #527](https://github.com/jasonhnd/paseo-clear-chat/pull/527)).

### Upgrade notes

- Clear Chat 0.17.4.1 needs Paseo 0.16.0 or newer. The minimum host version is unchanged. This build was checked on Paseo 0.17.4, and the same checks also ran on Paseo 0.17.3; it was not checked on Paseo 0.16.x, 0.17.1, or 0.17.2. On Paseo 0.15.x this version cannot be installed or run normally; stay on Clear Chat 0.15.4.x.
- Update with `paseo plugin update clear-chat --ref v0.17.4.1 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.17.4.1`.
- The settings file is kept. The answer card switch, saved replies, dismissed false detections, and unfinished drafts stay as they are. A draft that was continued now also carries `resumed: true`; it is removed with the rest of that draft after a send. Keys for features this version does not show stay in the file and have no controls.
- This build was checked in the browser interface of Paseo 0.17.4 (the web UI the `paseo` command starts), in a headless browser, at 1280×900, with a test agent that needs no model, on commit b8a43a81 (the code is the same as this build; the commits after it change the version and the documents only). The full set ran with the interface in English: the button hiding while the agent answers and returning with the progress when it finishes, both on the conversation and after switching away and back; a continued card after a page reload (the switch away and back was checked for the button, not for the reopen, and both use the same restore path); two quick presses on **Continue answering**; the answer card switched off and on again; the card ending after a send; a settings file whose drafts block is null; and an ordinary message with no draft. One pass ran with the interface in Chinese, covering the button hiding and a continued card after a reload. The same set also ran on Paseo 0.17.3, with the same result. The version line reads 0.17.4.1 in `paseo plugin ls` and on the settings page, and an update from the previous release kept the half-answered draft and the settings unchanged. It was not checked in the desktop app, with a real model, on physical iOS or Android devices, on Paseo 0.16.x, 0.17.1, and 0.17.2, in the dark theme, in other interface languages, or at other viewport sizes. A draft store that fails its first read was exercised by unit tests only, not on a real host.

### Known limitations

- `Plan 2B` can still be read as an answer.
- In the desktop panel a long written answer previews in at most two lines: the whole answer index, then the start of the first written answer. The message that is sent keeps the full answer, and the narrow panel shows the full preview.
- A window shorter than about 117 px is not supported: the panel's footer no longer fits.
- While the agent is answering, a card that can still be edited has no button above the message box, and a panel that is already open says the reply is still running; the button and the answers return when the agent finishes. A read-only card that is still waiting for an answer keeps its button.
- For up to about half a second after the agent starts answering, the button can still be there; a panel opened in that moment can show the wait message.
- A draft read that fails after the saved preferences are ready, and before a new reply or a new message from you arrives, leaves the card out of reach until one of those arrives or you reload; the draft itself is not lost. A read that succeeds and finds no draft, or a shape this version rejects, is final and not retried.
- A rollback to the previous release keeps the saved choices but not the continued state: a card you continued asks for **Continue answering** again after a reload.
- Reconciliation only considers the first user message between a card and the next reply, so an answer typed after a prose message in the same turn is not associated with that card. Nothing is lost: the card stays continuable and the draft is retained.
- At phone width, Enter in Paseo's own input box inserts a newline. Use that box's Send button. This is the host's behaviour.
- At phone width, Esc does not close the answer card; tap outside the panel to close it (the sheet closes about a second after the tap). This is the host's behaviour. **Not options** is not a way to close the card: it dismisses that reply for good, and neither the card nor its button comes back.
- The button above the message box is drawn by Paseo and is 32 px high at tablet and phone widths; the card's option rows and **Send** are at least 44 px.
- Removing the plugin deletes its settings. Startup does not delete older plugin-data files.

## [0.17.3.1] - 2026-11-23

### Fixed

- **A drafted card stays reachable after an ordinary message.** Answer part of a two-question card, close it, then send an ordinary message such as “wait a moment”. The composer button used to disappear, the card could not be opened again, and the saved draft stayed in the settings document with no way back to it. The button now stays above the message box with the saved progress, for example **Answer 1/2**; pressing it opens the card with **Continue answering** and the saved position, for example **You stopped at Q2. Your progress is saved.** when Q1 is the only answer, and the draft is kept ([#458](https://github.com/jasonhnd/paseo-clear-chat/issues/458), [PR #525](https://github.com/jasonhnd/paseo-clear-chat/pull/525)).
- **One damaged saved draft no longer rejects the whole settings document.** A stored draft entry with a future `schema`, an older shape without `schema`, a bare string, or a wrong value type is ignored on its own, and so is an `answerDrafts` block that is not a record at all (`null`, an array, a string, a number); the ignored entries stay in the file until the settings are next written. The settings page no longer reports “Clear Chat settings are invalid or use an unsupported format”, and the stored preferences and every other draft still load. An invalid preference value still rejects the document, as before ([#458](https://github.com/jasonhnd/paseo-clear-chat/issues/458), [PR #525](https://github.com/jasonhnd/paseo-clear-chat/pull/525)).
- **A draft that could not be read no longer hides the card for the rest of the session.** A card whose draft could not be read when the follow-up message was classified is read again on later events in the conversation. When a readable draft comes back, the card returns to waiting with that draft restored. A store that still cannot answer keeps the card read-only with no Continue control, so a failed read is never shown as “no draft” ([#458](https://github.com/jasonhnd/paseo-clear-chat/issues/458), [PR #525](https://github.com/jasonhnd/paseo-clear-chat/pull/525)).

### Changed

- **The version follows Paseo 0.17.3.** The first three parts of the Clear Chat version are the Paseo version this build was checked with, and the fourth counts Clear Chat's releases for that host version. The minimum host version is unchanged at Paseo 0.16.0: the plugin uses no host interface that appeared after 0.16.0.
- **The host badge reads tested 0.17.3.** The README badge in all three languages names Paseo 0.17.3, the browser interface this build was checked in, while the minimum stays Paseo 0.16.0.
- **The install notes match the command, and the lockfile invariant is tested.** `test/install-failures.test.cjs` now asserts that every lockfile package with `hasInstallScript: true` is development-only, so the invariant behind `npm ci --include=dev --ignore-scripts` fails loudly if a production dependency ever needs an install script. The test does not fail when the lockfile records no package with an install script. The comment in `scripts/install.cjs`, the `scripts/install.cjs` line in `docs/DEVELOPMENT.md`, and the sample install output name the same command. No behaviour change ([PR #523](https://github.com/jasonhnd/paseo-clear-chat/pull/523)).
- **The three READMEs say what was not checked.** Each install section says that the command from the previous release was not checked on Paseo 0.16.x, and that Paseo 0.16.0 and 0.16.1 were not checked. The answer-card bullet in the previous section of this changelog now describes the current behaviour ([PR #523](https://github.com/jasonhnd/paseo-clear-chat/pull/523)).

### Documentation

- **The plugin listing keeps to the card.** `OVERVIEW.md` and `OVERVIEW.zh-CN.md` no longer carry the install and update commands or the release history. Each points to the repository README for the commands and for the changes in each release, and keeps what the card does, how to use it, requirements, settings, privacy, and known limitations ([PR #524](https://github.com/jasonhnd/paseo-clear-chat/pull/524)).
- The three READMEs give the version, the install and update commands, a “This version” section, and the known limitations for 0.17.3.1. `OVERVIEW.md` and `OVERVIEW.zh-CN.md` name Paseo 0.17.3 in the check scope.

### Upgrade notes

- Clear Chat 0.17.3.1 needs Paseo 0.16.0 or newer. The minimum host version is unchanged. This build was checked on Paseo 0.17.3 only; it was not checked on Paseo 0.16.x, 0.17.1, or 0.17.2. On Paseo 0.15.x this version cannot be installed or run normally; stay on Clear Chat 0.15.4.x.
- Update with `paseo plugin update clear-chat --ref v0.17.3.1 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.17.3.1`.
- The settings file is kept. The answer card switch, saved replies, dismissed false detections, and unfinished drafts stay as they are. A stored draft entry that is damaged, of an older shape, or of an unknown shape is ignored when the settings are read; it stays in the file until the settings are next written. The other drafts and the preferences still load. Keys for features this version does not show stay in the file and have no controls.
- The button above the message box is drawn by Paseo and is 32 px high at tablet and phone widths; the card's option rows and **Send** are at least 44 px.
- This build was checked in the browser interface of Paseo 0.17.3 (the web UI the `paseo` command starts), in a headless browser, with a test agent that needs no model, on commit d5a7242e (this documentation change is the only difference since): every follow-up-draft check of [#458](https://github.com/jasonhnd/paseo-clear-chat/issues/458), including one pass with the interface in Chinese, and all eight tablet and foldable cells of [#467](https://github.com/jasonhnd/paseo-clear-chat/issues/467) — 820×1180 and 1024×1366, plus the foldable widths 717×512 and 884×1104, in English and Chinese — with the keyboard paths read at 717×512. It was not checked in the desktop app, with a real model, on physical iOS or Android devices, on Paseo 0.16.x, 0.17.1, and 0.17.2, in the dark theme, or with a draft store that fails to answer on a real host.

### Known limitations

- `Plan 2B` can still be read as an answer.
- In the desktop panel a long written answer previews in at most two lines: the whole answer index, then the start of the first written answer. The message that is sent keeps the full answer, and the narrow panel and the timeline show the full preview.
- A window shorter than about 117 px is not supported: the panel's footer no longer fits.
- While a reply is still being written, its button does not appear above the message box. If the card is open when the agent starts answering again, the panel says the reply is still running, and answers cannot be given until it ends.
- The composer button does not read the agent's running state. A continued card that is no longer the conversation's last reply can therefore be pinned while its body shows the wait message.
- Reconciliation only considers the first user message between a card and the next reply, so an answer typed after a prose message in the same turn is not associated with that card. Nothing is lost: the card stays continuable and the draft is retained.
- The recovery of an unreadable draft happens on the next event in the conversation. If the run ends after the ordinary message and no further event arrives, the card stays out of reach until the view is reloaded; the draft is intact either way.
- Draft restore is still one-shot when a reply is first published. A first read that fails before the preferences cache is authoritative is not retried, so that card can render with no answers while the draft is still in storage.
- At phone width, Esc does not close the answer card; tap outside the panel to close it (the sheet closes about a second after the tap). This is the host's behaviour. **Not options** is not a way to close the card: it dismisses that reply for good, and neither the card nor its button comes back.
- Removing the plugin deletes its settings. Startup does not delete older plugin-data files.

## [0.17.2.1] - 2026-11-22

### Fixed

- **The install uses the committed lockfile only and runs no dependency install script.** `scripts/install.cjs` now runs `npm ci --include=dev --ignore-scripts` on the daemon host, so the install resolves only what `package-lock.json` names and executes no install script that a package declares. Before, a package could fetch a binary the lockfile does not cover, and its install script ran on the host. Every package in the lock that declares a lifecycle script is development-only tooling pulled in by the server package and the test toolchain, and the plugin runtime loads host-provided libraries plus `zod`, all plain JavaScript, so no native binary is needed ([#520](https://github.com/jasonhnd/paseo-clear-chat/issues/520), [PR #521](https://github.com/jasonhnd/paseo-clear-chat/pull/521)).
- **A missing required dependency fails the installation with a setup message.** After the install, the plugin resolves `@getpaseo/plugin` and `zod` in the checkout. If either is missing, the installation stops, names the package, and prints the command to run on the daemon host, instead of starting a card that cannot work ([#520](https://github.com/jasonhnd/paseo-clear-chat/issues/520), [PR #521](https://github.com/jasonhnd/paseo-clear-chat/pull/521)).

### Changed

- **The version follows Paseo 0.17.2.** The first three parts of the Clear Chat version are the Paseo version this build was checked with, and the fourth counts Clear Chat's releases for that host version. The minimum host version is unchanged at Paseo 0.16.0: the plugin uses no host interface that appeared after 0.16.0.
- **The host badge reads tested 0.17.2.** The README badge in all three languages names Paseo 0.17.2, the browser interface this build was checked in, while the minimum stays Paseo 0.16.0.
- **The answer card code is the same as the previous release.** Nothing changes in how the card works. The card keeps **Send** in view when it opens in the desktop panel, with the question area scrolling inside the card and the saved replies scrolling with it.
- The dependency pins are unchanged: the install still uses the patched versions of six transitive packages, and CI fails when a production dependency has an advisory.

### Upgrade notes

- Clear Chat 0.17.2.1 needs Paseo 0.16.0 or newer. The minimum host version is unchanged. This build was checked in the browser interface of Paseo 0.17.2 (the web UI the `paseo` command starts) with a test agent that needs no model, using a two-question card at 1280×900 and 390×844, and the version line on the settings page was checked. Its answer card code is the same as the previous release, which was checked in Paseo 0.17.1 at 1280×900, 1280×440, and 390×844, including once in the dark theme. It was not checked in the desktop app, with a real model, or on physical iOS or Android devices.
- Update with `paseo plugin update clear-chat --ref v0.17.2.1 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.17.2.1`.
- The settings file is kept. The answer card switch, saved replies, dismissed false detections, and unfinished drafts stay as they are; keys for features this version does not show stay in the file and have no controls.
- If the install stops with the setup message, run `npm ci --include=dev --ignore-scripts` in the plugin checkout on the daemon host, then retry with the Paseo CLI.
- On Paseo 0.16.x the install requirement still allows this build. The same answer card code was checked in Paseo 0.16.2 in an earlier release. The new install command was not checked on Paseo 0.16.x, and Paseo 0.16.0 and 0.16.1 were not checked. On Paseo 0.15.x, stay on Clear Chat 0.15.4.x.

### Known limitations

- `Plan 2B` can still be read as an answer.
- In the desktop panel a long written answer previews in at most two lines: the whole answer index, then the start of the first written answer. The message that is sent keeps the full answer, and the narrow panel and the timeline show the full preview.
- A window shorter than about 117 px is not supported: the panel's footer no longer fits.
- While a reply is still being written, its button does not appear above the message box. If the card is open when the agent starts answering again, the panel says the reply is still running, and answers cannot be given until it ends.
- This build was checked in the browser interface of Paseo 0.17.2 (the web UI the `paseo` command starts) with a test agent that needs no model, using a two-question card at 1280×900 and 390×844, and the version line on the settings page was checked. Its answer card code is the same as the previous release, which was checked in Paseo 0.17.1 at 1280×900, 1280×440, and 390×844, including once in the dark theme. It was not checked in the desktop app, with a real model, or on physical iOS or Android devices.
- Removing the plugin deletes its settings. Startup does not delete older plugin-data files.

## [0.17.1.1] - 2026-11-22

### Changed

- **The version follows Paseo 0.17.1.** The first three parts of the Clear Chat version are the Paseo version this build was checked with, and the fourth counts Clear Chat's releases for that host version. The minimum host version is unchanged at Paseo 0.16.0: the plugin uses no host interface that appeared after 0.16.0.
- **The host badge reads tested 0.17.1.** The README badge in all three languages names Paseo 0.17.1, the browser interface this build was checked in, while the minimum stays Paseo 0.16.0.
- **The answer card code is the same as the previous release.** Nothing changes in how the card works. The previous release kept **Send** in view when the card opens in the desktop panel, with the question area scrolling inside the card and the saved replies scrolling with it.
- The dependency pins are unchanged: the install still uses the patched versions of six transitive packages, and CI fails when a production dependency has an advisory.

### Upgrade notes

- Clear Chat 0.17.1.1 needs Paseo 0.16.0 or newer. The minimum host version is unchanged. This build was checked in the browser interface of Paseo 0.17.1 (the web UI the `paseo` command starts) with a test agent that needs no model, at 1280×900, 1280×440, and 390×844, and the panel was opened once in the dark theme at 1280×900. Its answer card code is the same as the previous release, which was checked the same way in Paseo 0.16.2. It was not checked in the desktop app, with a real model, or on physical iOS or Android devices.
- Update with `paseo plugin update clear-chat --ref v0.17.1.1 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.17.1.1`.
- The settings file is kept. The answer card switch, saved replies, dismissed false detections, and unfinished drafts stay as they are; keys for features this version does not show stay in the file and have no controls.
- On Paseo 0.16.x the install requirement still allows this build. Its code is the same as the previous release, which was checked in Paseo 0.16.2; Paseo 0.16.0 and 0.16.1 were not checked. On Paseo 0.15.x, stay on Clear Chat 0.15.4.x.

### Known limitations

- `Plan 2B` can still be read as an answer.
- In the desktop panel a long written answer previews in at most two lines: the whole answer index, then the start of the first written answer. The message that is sent keeps the full answer, and the narrow panel and the timeline show the full preview.
- A window shorter than about 117 px is not supported: the panel's footer no longer fits.
- While a reply is still being written, its button does not appear above the message box. If the card is open when the agent starts answering again, the panel says the reply is still running, and answers cannot be given until it ends.
- This build was checked in the browser interface of Paseo 0.17.1 (the web UI the `paseo` command starts) with a test agent that needs no model, at 1280×900, 1280×440, and 390×844, and the panel was opened once in the dark theme at 1280×900. Its answer card code is the same as the previous release, which was checked the same way in Paseo 0.16.2. It was not checked in the desktop app, with a real model, or on physical iOS or Android devices.
- Removing the plugin deletes its settings. Startup does not delete older plugin-data files.

## [0.16.2.3] - 2026-11-22

### Fixed

- **The answer card's Send button stays in view in the desktop panel.** On a desktop-width window the host opens the card in a panel capped at 440 px, and a two-question card is taller than that, so the panel used to scroll as one block and **Send** sat below the fold. The card now fits the panel: the question body scrolls in its own area, and **Send** is visible without scrolling the panel ([#515](https://github.com/jasonhnd/paseo-clear-chat/issues/515), [PR #516](https://github.com/jasonhnd/paseo-clear-chat/pull/516)).
- **The progress line and Send share one row at the bottom.** In the desktop panel the card's footer is one row with the progress on the left and **Send** on the right, and the keyboard hint is not shown ([#515](https://github.com/jasonhnd/paseo-clear-chat/issues/515), [PR #516](https://github.com/jasonhnd/paseo-clear-chat/pull/516)).
- **The saved replies scroll with the questions.** In the desktop panel they sit below the options inside the scrolling question area instead of taking a fixed row ([#515](https://github.com/jasonhnd/paseo-clear-chat/issues/515), [PR #516](https://github.com/jasonhnd/paseo-clear-chat/pull/516)).
- **A short fade marks more content.** A 24 px fade appears at the top or bottom edge of the question area only while content continues in that direction, and the top of the next row shows under the bottom fade ([#515](https://github.com/jasonhnd/paseo-clear-chat/issues/515), [PR #516](https://github.com/jasonhnd/paseo-clear-chat/pull/516)).
- **A focused row scrolls into view inside the question body.** Moving the focus with the keyboard, or an automatic move to the next question, scrolls the row into the question area, clear of both fades, without scrolling the conversation behind the panel. Choosing an answer that moves to another question starts that question at the top ([#515](https://github.com/jasonhnd/paseo-clear-chat/issues/515), [PR #516](https://github.com/jasonhnd/paseo-clear-chat/pull/516)).
- **Question tabs stay in one row.** In the desktop panel the tab strip scrolls sideways instead of wrapping, so a card with many questions keeps room for the question body ([#515](https://github.com/jasonhnd/paseo-clear-chat/issues/515), [PR #516](https://github.com/jasonhnd/paseo-clear-chat/pull/516)).
- **The panel shrinks with a short window.** The card's height cap is `min(408, windowHeight - 16 - 32)`, so the card still fits when the window is short ([#515](https://github.com/jasonhnd/paseo-clear-chat/issues/515), [PR #516](https://github.com/jasonhnd/paseo-clear-chat/pull/516)).
- **A long written answer previews in two lines in the desktop panel.** The first line is the whole answer index, such as `1C 2A`; the second starts the first written answer, such as `1C：…`. The message that is sent keeps the full answer. The narrow panel and the timeline show the full preview; a long preview may need scrolling in the narrow panel ([#515](https://github.com/jasonhnd/paseo-clear-chat/issues/515), [PR #516](https://github.com/jasonhnd/paseo-clear-chat/pull/516)).
- **The focus outline is inset.** Both side edges of the focused row stay visible inside the card ([#515](https://github.com/jasonhnd/paseo-clear-chat/issues/515), [PR #516](https://github.com/jasonhnd/paseo-clear-chat/pull/516)).
- **The narrow panel and the timeline keep their layout.** The bottom sheet and the timeline card keep their single-column layout; only the desktop panel gets the inner scroll and the pinned footer. In the sheet a long written-answer preview is still shown in full, and the sheet may need scrolling to show it ([#515](https://github.com/jasonhnd/paseo-clear-chat/issues/515), [PR #516](https://github.com/jasonhnd/paseo-clear-chat/pull/516)).

### Security

- **The install reported 0 advisories at release.** `npm overrides` pin six transitive packages of the `@getpaseo/server` development dependency: `markdown-it` 15.0.3, `linkify-it` 6.1.0, `@modelcontextprotocol/sdk` 1.32.2, `@hono/node-server` 2.1.11, `uuid` 11.1.1, and `@ai-sdk/provider-utils` 3.0.30. `npm audit` reported 9 advisories (4 high, 2 moderate, 3 low) before these pins and 0 after them, and `npm audit --omit=dev` was 0 before and after ([#474](https://github.com/jasonhnd/paseo-clear-chat/issues/474), [PR #514](https://github.com/jasonhnd/paseo-clear-chat/pull/514)).

### Changed

- **CI now gates on production advisories.** After `npm ci`, the workflow runs `npm audit --omit=dev`, which fails the job when a production dependency has an advisory, and `npm audit` with `continue-on-error`, which keeps development advisories visible in the log without failing the job ([PR #514](https://github.com/jasonhnd/paseo-clear-chat/pull/514)).
- **The install brings the pinned versions to the host.** `scripts/install.cjs` runs `npm ci --include=dev`, so these packages are installed on every host that installs the plugin; the plugin's runtime code does not load any of them ([PR #514](https://github.com/jasonhnd/paseo-clear-chat/pull/514)).

### Upgrade notes

- Clear Chat 0.16.2.3 needs Paseo 0.16.0 or newer. The minimum host version is unchanged. This build was checked in the browser interface of Paseo 0.16.2 (the web UI the `paseo` command starts) with a test agent that needs no model, at 1280×900, 1280×440, and 390×844, and the panel was opened once in the dark theme at 1280×900; on Paseo 0.17.1 the same browser interface was checked at 1280×900 in the light theme only. It was not checked in the desktop app, with a real model, or on physical iOS or Android devices.
- Update with `paseo plugin update clear-chat --ref v0.16.2.3 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.16.2.3`.
- The settings file is kept. The answer card switch, saved replies, dismissed false detections, and unfinished drafts stay as they are; keys for features this version does not show stay in the file and have no controls.
- `@hono/node-server` 2.1.11 declares Node.js 20 or newer. On an older Node, `npm ci` prints an `EBADENGINE` warning and continues, because `engine-strict` is not set; the plugin's runtime does not load this package.

### Documentation

- The English, Simplified Chinese, and Japanese READMEs and both overviews now describe the desktop panel's scrolling question area, its pinned footer, the two-line written-answer preview, and the verification scope of this release.

### Known limitations

- `Plan 2B` can still be read as an answer.
- In the desktop panel a long written answer previews in at most two lines: the whole answer index, then the start of the first written answer. The message that is sent keeps the full answer, and the narrow panel and the timeline show the full preview.
- A window shorter than about 117 px is not supported: the panel's footer no longer fits.
- While a reply is still being written, its button does not appear above the message box. If the card is open when the agent starts answering again, the panel says the reply is still running, and answers cannot be given until it ends.
- This build was checked in the browser interface of Paseo 0.16.2 (the web UI the `paseo` command starts) with a test agent that needs no model, at 1280×900, 1280×440, and 390×844, and the panel was opened once in the dark theme at 1280×900; on Paseo 0.17.1 the same browser interface was checked at 1280×900 in the light theme only. It was not checked in the desktop app, with a real model, or on physical iOS or Android devices.
- Removing the plugin deletes its settings. Startup does not delete older plugin-data files.

## [0.16.2.2] - 2026-11-21

### Upgrade notes

- Clear Chat 0.16.2.2 needs Paseo 0.16.0 or newer. The minimum host version is unchanged. This build was loaded and used in the browser interface of Paseo 0.16.2 (the web UI the `paseo` command starts) with a test agent and no model, at 1280×900 and 390×844; it was not checked in the desktop app, in a dark theme, with a real model, or on physical iOS or Android devices. On Paseo 0.15.x this version cannot be installed or run normally; stay on Clear Chat 0.15.4.x.
- Update with `paseo plugin update clear-chat --ref v0.16.2.2 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.16.2.2`.
- The settings file is kept. The settings page shows the answer card switch, saved replies, the installed version, and **Report a problem**. If the file has no stored switch, the switch defaults to on. A stored value still wins. Saved replies, dismissed false detections, and unfinished answer drafts are kept. Keys for features this version no longer shows stay in the file and have no controls.
- A font saved in an earlier version no longer changes anything. Older builds let you choose an interface font, a code font, and a code-font family; this version draws with the system fonts and stops reading those values. They stay in the settings file ([PR #508](https://github.com/jasonhnd/paseo-clear-chat/pull/508)).
- Clear Chat no longer draws the conversation. For that view, use the separate plugin Better Paseo: https://paseo.sh/plugins/roundreddot/better-paseo
- After updating, Clear Chat's step rows, tool cards, sidebar, search, quote-and-reply, jump chips, and syntax highlighting are gone. The **Answer card** settings page is still there, and the card opens from a button above the message box.
- Startup does not delete anything under the plugin data directory. Older image and history directories are left in place. This version does not use them.

### Removed

- **Conversation rendering.** Clear Chat no longer draws assistant replies, your messages, tool rows, approvals, reasoning, to-do lists, errors, notices, or turn-window cards. The read-only card titled **Workspace changes during this turn** is gone; in Simplified Chinese that title was **这一轮的改动**, and Japanese showed the English title. The conversation is left to Paseo or another plugin ([PR #503](https://github.com/jasonhnd/paseo-clear-chat/pull/503)).
- **Sidebar.** The sidebar, its hint, conversation search, the **Answers waiting** group, the **Errors** group, and finish times on Today rows are gone ([PR #503](https://github.com/jasonhnd/paseo-clear-chat/pull/503)).
- **Composer tools that belonged to this plugin.** Quote-and-reply, the find bar, and jump chips are gone. The answer style selector, which was already hidden, is removed ([PR #503](https://github.com/jasonhnd/paseo-clear-chat/pull/503)).
- **Settings for that rendering.** Accent colour, fonts, text size, folding, frosted glass, pointer glow, the prompt bubble, assistant markdown, markdown style, delegating or hiding tools, code-block delegation, jump chips, and keeping each option on its own line are no longer on the settings page. Stored values remain in the settings file ([PR #503](https://github.com/jasonhnd/paseo-clear-chat/pull/503)).
- **Pasted images and the bundled provider.** Clear Chat no longer adds a provider copy or saves pasted images. Existing plugin-data directories are not deleted ([PR #503](https://github.com/jasonhnd/paseo-clear-chat/pull/503)).
- **Syntax-highlighting packages.** Install no longer fetches the packages this plugin used to colour code in the conversation ([PR #505](https://github.com/jasonhnd/paseo-clear-chat/pull/505)).

### Changed

- **The answer card opens from a button above the message box.** When the latest reply asks lettered questions and has finished, a button sits above the message box with the progress, for example **Answer 0/2** (**回答 0/2** in Simplified Chinese and Japanese). The full name with the same count is in the desktop tooltip and, on a narrow screen, in the panel title: **Answer card · 0/2 answered** (**回答卡片 · 已答 0/2**, **回答カード · 回答済み 0/2**). The host cuts a button label to one short line, so the label itself carries only the count. Pressing it opens the whole card in a panel, a sheet on narrow screens. Choosing an answer updates the count, closing and reopening the panel keeps the answers, and after **Send** the button is gone until another reply asks lettered questions. The button follows the conversation on screen, so another conversation's card never appears, and it stays away while the answer card switch is off. The card is no longer drawn inside the reply. Sending is unchanged: **Send** posts the message through Paseo, not through the message box ([PR #509](https://github.com/jasonhnd/paseo-clear-chat/pull/509)).
- The first settings card is titled **Answer card** (English), **回答卡片** (Simplified Chinese), and **回答カード** (Japanese). It was **Chat presentation** ([PR #506](https://github.com/jasonhnd/paseo-clear-chat/pull/506)).
- The settings introduction says that changes are saved on the selected host and that this page sets the answer card and saved replies ([PR #505](https://github.com/jasonhnd/paseo-clear-chat/pull/505)).
- The plugin-list description is one sentence about answering lettered questions. The version prefix still matches the package version ([PR #505](https://github.com/jasonhnd/paseo-clear-chat/pull/505)).
- When the host is missing a required method, the message names plugin RPC, a settings screen, settings registration, and a request handler. It no longer mentions timeline support ([PR #505](https://github.com/jasonhnd/paseo-clear-chat/pull/505)).
- The answer card switch defaults to on when no value is stored. A stored value still wins ([PR #503](https://github.com/jasonhnd/paseo-clear-chat/pull/503)).
- **Text draws with the system fonts.** The bundled font files are gone: on the web, interface text names a system sans-serif stack and code names a system monospace stack; on iOS and Android the interface font is left to the platform and code keeps Menlo and monospace. A stored interface font, code font, or code-font family is still accepted and stays in the settings file, but it no longer changes anything ([PR #508](https://github.com/jasonhnd/paseo-clear-chat/pull/508)).

### Fixed

- A bare letter inside a sentence is not treated as an answer. “wait a moment” no longer marks the card answered or clears a saved draft. A numbered token such as `1A`, `2b`, or `Q1A` still counts, including when punctuation sits against it (`1A.`). A message that is only an answer is unchanged, including a single-question reply whose whole message is `b`. A message such as `Plan 2B` can still be read as an answer ([PR #502](https://github.com/jasonhnd/paseo-clear-chat/pull/502)).
- **The saved replies box fits four lines.** The box was shorter than the three default replies together, so the last one was cut off. It now shows at least four lines, grows to eight, and scrolls inside the box for a longer list; saving still happens when you leave the box ([PR #508](https://github.com/jasonhnd/paseo-clear-chat/pull/508)).
- **A recommendation on its own line marks one option instead of joining the last one.** A line on its own under the options that names one option and holds nothing else, such as `Recommended: A`, `推荐：A`, `おすすめ：A`, or `オススメ：A`, marks that option as recommended and is no longer shown as part of the option above it; the label may end with a period and may be bold. In Japanese it needs a colon or a space after it. A line such as `不推荐：A` is not read as a recommendation, and the line stays ordinary text. A Japanese reply that only names its recommendation now shows a card where it previously showed none ([PR #510](https://github.com/jasonhnd/paseo-clear-chat/pull/510)).
- **The narrow panel no longer shows the move-and-choose hints.** The `↑↓ move · ↵ choose` line is gone from the panel that opens on a narrow screen. The hint for a written answer, `Enter to confirm · Shift+Enter for a new line`, stays ([PR #510](https://github.com/jasonhnd/paseo-clear-chat/pull/510)).
- **The card's status lines use the same wording as the rest of the page.** Simplified Chinese used a different word for the card than the rest of the interface, and Japanese showed English; both now use the card's own strings from the locale files ([PR #509](https://github.com/jasonhnd/paseo-clear-chat/pull/509)).

### Documentation

- The English, Simplified Chinese, and Japanese READMEs, and the catalog overview, now describe only the answer card, say that the card opens from a button above the message box, and show the button text as it appears in each language. Instructions and screenshots for the removed conversation view are gone.

### Known limitations

- `Plan 2B` can still be read as an answer.
- While a reply is still being written, its button does not appear above the message box. If the card is open when the agent starts answering again, the panel says the reply is still running, and answers cannot be given until it ends.
- This version was checked in the browser interface of Paseo 0.16.2 (the web UI the `paseo` command starts) with a test agent that needs no model, at 1280×900 and 390×844: the button appears and opens the whole card; answers survive closing and reopening the panel; sending posts the message and the button goes away, and a later card brings it back; switching conversations does not carry a card over; the settings switch hides and shows the button; the 390-wide layout uses a bottom sheet without the keyboard hints; a recommendation on its own line, including the Japanese `おすすめ：B`, marks its option and stays out of the option text; the button label fits without ellipsis in all three languages, and in English also with a 12-question card; a desktop tooltip and a narrow-screen panel title carry the full name; the card's progress line, the send button, and the settings page title are translated in Simplified Chinese and Japanese. It was not checked in the desktop app, in a dark theme, with a real model, or on physical iOS or Android devices.
- Removing the plugin deletes its settings. Startup does not delete older plugin-data files.

## [0.16.2.1] - 2026-11-20

### Upgrade notes

- Clear Chat 0.16.2.1 needs Paseo 0.16.0 or newer. This release was validated on Paseo 0.16.2; the plugin interface it uses is unchanged from 0.16.1, so the minimum host version stays 0.16.0. On Paseo 0.15.x this version cannot be installed or run normally; if you are on Paseo 0.15, stay on Clear Chat 0.15.4.x.
- Update with `paseo plugin update clear-chat --ref v0.16.2.1 --yes`, or install with `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.16.2.1`. Settings are kept as they are; this release adds no setting.
- Real-model operation was not part of this release validation.

### Fixed

- **The Answers waiting row clears without a reload.** When you choose the last remaining answer in an answer card, the conversation leaves the sidebar's **Answers waiting** group on the same page instead of staying there until the chat is reloaded. The group counts questions not chosen yet, so the row leaves as soon as that last choice is made, before you press Send. The card's progress is written to the host through one write queue per conversation; each write is waited for up to 10 seconds, a write that settles after that is re-applied through the same queue and refreshes the sidebar once, an older response cannot restore the row, and a failed write is logged without interrupting the answer card ([#464](https://github.com/jasonhnd/paseo-clear-chat/issues/464), [PR #499](https://github.com/jasonhnd/paseo-clear-chat/pull/499)).

### Changed

- **The answer style selector is hidden for now.** The composer no longer registers the answer style selector, because choosing a style had no effect on the message that was sent. The control and the saved preference stay in place, so the stored choice is not lost and bringing the selector back needs no migration ([#466](https://github.com/jasonhnd/paseo-clear-chat/issues/466)).

### Test stability

- Improved the stability of one test; no user-visible change. The Today board fixture is frozen at local midday and the error-row ordering is asserted unconditionally, including when a test overrides the clock near local midnight ([#475](https://github.com/jasonhnd/paseo-clear-chat/issues/475), [PR #498](https://github.com/jasonhnd/paseo-clear-chat/pull/498)).
- Added regression tests for the live Answers waiting update ([#464](https://github.com/jasonhnd/paseo-clear-chat/issues/464), [PR #499](https://github.com/jasonhnd/paseo-clear-chat/pull/499)).

### Documentation

- The Japanese README's answer card steps now say, as the English and Chinese ones do, that the message can be previewed before sending and that switching question tabs shows each answer again, including written answers, also after reloading ([#500](https://github.com/jasonhnd/paseo-clear-chat/issues/500)).

### Known limitations

- The sidebar re-reads a conversation after Clear Chat writes the card's progress to the host. If that write fails, the row stays until the sidebar reads the conversation again, for example after a reload; the failure is logged and the answer card keeps working.
- The same-page update was checked on the Paseo 0.16.1 and 0.16.2 CLI-host web pages with a synthetic agent and no model: the answered conversation left the group on the same page, and another conversation's unanswered row stayed. It was not checked with a real model, on the desktop app host, or in the phone apps.
- Physical iOS and Android devices were not used; tablet and foldable screen sizes were only simulated.

## [0.16.1.1] - 2026-11-18

### Upgrade notes

- Clear Chat 0.16.1.1 needs Paseo 0.16.0 or newer. On Paseo 0.15.x this version cannot be installed or run normally; if you are on Paseo 0.15, stay on Clear Chat 0.15.4.x.
- Validated on Paseo 0.16.1. Real-model operation was not part of this release validation.

### Added

- **Sidebar search.** Search conversation titles and fetched timeline text on the current host. The sidebar fetches up to 100 recent entries per accessible conversation; choosing a result opens that conversation. ([#480](https://github.com/jasonhnd/paseo-clear-chat/issues/480)).
- **Saved replies as buttons in the composer.** Choosing a saved reply inserts it at the cursor, keeps the existing draft, and does not send; choosing it again inserts it again ([#481](https://github.com/jasonhnd/paseo-clear-chat/issues/481)).
- **Workspace changes.** When snapshots identify workspace changes, a read-only card lists the changed files. Available text files can show line counts and an expandable diff. The file list comes from before/after snapshots; counts and diffs compare the end state with Git HEAD and may include edits made before the turn. Binary or untracked files and files beyond the count or size limits may lack counts or diffs. Concurrent conversations can contribute changes; no card appears when no visible change is found. ([#482](https://github.com/jasonhnd/paseo-clear-chat/issues/482), [#485](https://github.com/jasonhnd/paseo-clear-chat/issues/485)).
- **Errors group in the sidebar.** Conversations that stopped because of an error are listed in their own group with an `Error` label and an empty state ([#483](https://github.com/jasonhnd/paseo-clear-chat/issues/483)).
- **Finish time on Today rows.** A finished turn shows `Finished HH:mm` on its Today row, with the note "Observed locally; may be slightly late", in the local time zone ([#470](https://github.com/jasonhnd/paseo-clear-chat/issues/470)).

### Test stability

- Improved the stability of several tests; no user-visible change.

### Known limitations

- Search covers accessible conversation titles and fetched timeline tail pages on this host, up to 100 recent entries per conversation. Archived conversations, other providers, unavailable conversations and older pages that were not fetched are not searched.
- A saved reply is inserted exactly as written; no space is added before or after it.
- The errors group includes only conversations that stopped because of an error. Conversations that finished but have not been viewed are not included, and they are not counted as unread.
- When snapshots identify workspace changes, a read-only card lists the changed files. Available text files can show line counts and an expandable diff. The file list comes from before/after snapshots; counts and diffs compare the end state with Git HEAD and may include edits made before the turn. Binary or untracked files and files beyond the count or size limits may lack counts or diffs. Concurrent conversations can contribute changes; no card appears when no visible change is found.
- A finish time is recorded only when the app observes the turn go from running to finished. After a reload, older turns have no time and show no placeholder; a time outside the current local day is hidden while its row stays in its section.
- Not yet verified on iOS or Android devices; tablet and foldable screen sizes were only simulated in the desktop app.

## [0.15.4.2] - 2026-11-11

### Changed

- The one-line description on the plugin's listing page now names the answer card ([#450](https://github.com/jasonhnd/paseo-clear-chat/issues/450)).

### Fixed

- In the dark theme the **Recommended** badge on the answer card is readable: its text contrast rises from 2.36:1 to 12.99:1, and the light theme stays at 4.63:1 ([#451](https://github.com/jasonhnd/paseo-clear-chat/issues/451)).
- The hint line under the answer card keeps a fixed height, so the card no longer shifts when the hint text changes length ([#454](https://github.com/jasonhnd/paseo-clear-chat/issues/454)).

## [0.15.4.1] - 2026-11-11

### Added

- Each question in the answer card adds a write-your-own option after the listed options, with the next letter. Press Enter to confirm and move on, or Shift+Enter for a new line; choosing a character with an input method does not confirm the answer. An empty answer shows a prompt ([#447](https://github.com/jasonhnd/paseo-clear-chat/issues/447)).
- Preview the message before sending. The Send button shows only the letter indexes. After sending, the grey read-only card lets you switch questions to view each answer; your full written answers remain visible after reloading ([#447](https://github.com/jasonhnd/paseo-clear-chat/issues/447)).
- Fenced code blocks and Mermaid diagrams in replies are drawn by Paseo's own Markdown component, and a code block shows its language in a bar above the code; where the host cannot draw it, the source is shown instead ([#374](https://github.com/jasonhnd/paseo-clear-chat/issues/374), [#375](https://github.com/jasonhnd/paseo-clear-chat/issues/375), [#376](https://github.com/jasonhnd/paseo-clear-chat/issues/376), [#384](https://github.com/jasonhnd/paseo-clear-chat/issues/384)).
- Copying a code block that Clear Chat draws keeps the line break at the end of the code ([#441](https://github.com/jasonhnd/paseo-clear-chat/issues/441)).

### Changed

- In the dark theme, the thin selection border and the keyboard-focus border on the write-your-own row now use the host foreground text colour; the light theme keeps the accent colour, the letter badges keep the accent colour, and there is still a single border ([#447](https://github.com/jasonhnd/paseo-clear-chat/issues/447)).
- On a touch screen, the copy buttons Clear Chat draws are 44 px high ([#388](https://github.com/jasonhnd/paseo-clear-chat/issues/388)).
- After you confirm a written answer, the focus moves to the next question's write-your-own row ([#434](https://github.com/jasonhnd/paseo-clear-chat/issues/434)).
- Opening, editing, confirming and sending the answer card now animate over about 150–220 ms, and with the system's reduced motion setting on they move and fade less ([#436](https://github.com/jasonhnd/paseo-clear-chat/issues/436), [#378](https://github.com/jasonhnd/paseo-clear-chat/issues/378)).
- At phone width the write-your-own input is 16 px, so a phone browser does not zoom when it gets the focus, and the hint line keeps its height ([#436](https://github.com/jasonhnd/paseo-clear-chat/issues/436)).

### Fixed

- When the answer card turns grey read-only after Send, the page's bottom position is no longer clipped by the browser ([#436](https://github.com/jasonhnd/paseo-clear-chat/issues/436)).
- A reply that ends with extra blank lines no longer loses its diagrams and syntax highlighting ([#444](https://github.com/jasonhnd/paseo-clear-chat/issues/444)).
- After **Send** confirms the current written answer, the keyboard focus moves to the first focusable control of the next unanswered question; confirming the last question leaves the focus on the first tab of the read-only answer card, and no focus ring is left behind when Send turns grey ([#449](https://github.com/jasonhnd/paseo-clear-chat/issues/449)).
- An ordinary option answer sent by an older release whose question numbers start at 0 now shows as answered, with the check on the matching row, after the chat is reloaded; the `Answered in the chat: …` text is unchanged and current numbering is not affected ([#448](https://github.com/jasonhnd/paseo-clear-chat/issues/448)).

### Known limitations

- In the read-only answer frame, Space on a focused question tab does not switch questions because Paseo handles the key first. Click the tab or press Enter instead.
- In the checked web cases, if you scroll up above the answer card and then confirm an answer, the page may jump straight back to the bottom; in the checked cases the confirmation was already smooth when the page was at the bottom. The cause is still being investigated ([#436](https://github.com/jasonhnd/paseo-clear-chat/issues/436)).
- In the checked cases, a final line break or two spaces followed by a line break were present in the send preview but absent from the stored message. After reloading, the read-only frame and prompt bubble matched the stored text.
- In a test on Paseo 0.15.3, a host-rendered code block ending in two line breaks was copied with neither line break by the host's **Copy** button ([#441](https://github.com/jasonhnd/paseo-clear-chat/issues/441)).
- In a phone-width simulated touch test, the **Copy** button at the top right of a code block drawn by Paseo measured about 22 × 22 px. It belongs to Paseo's own component; the public plugin types we checked in Paseo v0.15.3 offer no option to resize it. In the same test, the plugin's reply-copy button and its own copy button on a folded long code block were 44 px high ([#388](https://github.com/jasonhnd/paseo-clear-chat/issues/388)).

### Upgrade notes

- Update from an earlier release with `paseo plugin update clear-chat --ref v0.15.4.1 --yes`; a new install uses `paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.15.4.1`.
- Settings are kept as they are; the new row and the border colour need no setting of their own.
- Clear Chat 0.15.4.1 needs Paseo 0.14.0 or later and was tested on Paseo 0.15.4. Upgrade Paseo on the daemon host and on every connected app before updating the plugin.
- This release was checked on isolated hosts with a synthetic provider, not with real models; real devices and the native phone apps were not verified.

## [0.15.3.6] - 2026-11-09

### Changed

- The answer card is a frame beneath the latest assistant reply, in the reply text column at desktop and phone widths; choose there or type in Paseo's normal input box. The existing answer-card setting still controls it, and **Assistant markdown** must be on ([#366](https://github.com/jasonhnd/paseo-clear-chat/issues/366), [#371](https://github.com/jasonhnd/paseo-clear-chat/issues/371), [PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)).
- Choosing an unanswered question moves to the next unanswered one; the last choice (or a single-question choice) focuses **Send**. Revisiting and changing an answered question keeps that question open. Tabs show short question names or `✓` with an answered question's chosen text; Send names any missing answer and stays disabled until all questions are answered ([#364](https://github.com/jasonhnd/paseo-clear-chat/issues/364), [#368](https://github.com/jasonhnd/paseo-clear-chat/issues/368), [PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)).
- After sending from the frame or sending a typed answer, the old frame remains grey and read-only with `Answered in the chat: …`, without Send or a key hint. A later reply can have its own operable frame. **Not options** dismisses a false detection and remembers it after reload ([#369](https://github.com/jasonhnd/paseo-clear-chat/issues/369), [#382](https://github.com/jasonhnd/paseo-clear-chat/issues/382), [PR #383](https://github.com/jasonhnd/paseo-clear-chat/pull/383), [PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)).
- Typing uses Paseo's own input box. Chosen letters are intentionally no longer added to typed text automatically; include them yourself when needed. Selection keys act only within the focused frame and do not take arrow keys from the input box ([#366](https://github.com/jasonhnd/paseo-clear-chat/issues/366), [#369](https://github.com/jasonhnd/paseo-clear-chat/issues/369), [PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)). With focus inside the frame, press an option letter `A–H` (case-insensitive) to choose it directly, with the same auto-advance to the next unanswered question as a click; the last answer focuses Send, and changing an answered question stays there. Letter shortcuts do not act with Ctrl, Alt, Meta or Shift held, during IME composition, on a read-only frame, while sending or the agent is running, for a letter absent from the current question, or with focus in the input box ([#380](https://github.com/jasonhnd/paseo-clear-chat/issues/380), [PR #389](https://github.com/jasonhnd/paseo-clear-chat/pull/389)).

### Removed

- The **Open questions: N** pill above the input box and its question popover, including the bottom sheet at phone width ([PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)).
- The card's **Collapse** / reopen controls, its collapsed summary strip, and the **Options detected in the last reply** heading ([PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)).
- The own-answer entry and note input inside the card; there is no **Or type your own answer…** row in the new frame. Type and send in Paseo's own input box instead ([PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)).
- Number-key (`1–8`) shortcuts for choosing options, left/right arrow shortcuts for changing questions, and Esc to close the question popover. Now click or Tab into an option row, use ↑/↓ to move and Enter to choose; Tab moves between focusable controls rather than acting as a next-question shortcut ([PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)).
- Automatically putting selected letters before a typed answer when it is sent; include any letters you need yourself ([PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)).

### Known limitations

- At phone width, Enter in Paseo's own input box inserts a newline; use its Send button. This was also observed with the previous release and with Clear Chat disabled, so it is host behaviour, not a regression from this change. This change was checked only with synthetic providers on isolated hosts, not real-model acceptance ([PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)).
- Existing limitations for other features remain; see the README ([PR #367](https://github.com/jasonhnd/paseo-clear-chat/pull/367)).

## [0.15.3.5] - 2026-11-09

### Added

- The answer card splits a reply by `A3`-style question numbers: a reply that numbers its questions with a capital letter and digits (`A3 …`, and the bold `**A3**` form too) is read question by question, and each question's own `A`/`B`/`C` options are read; before, such a reply was read as one long run of options and no card appeared ([issue #353](https://github.com/jasonhnd/paseo-clear-chat/issues/353), [PR #355](https://github.com/jasonhnd/paseo-clear-chat/pull/355)). An option list that does not start at `A` or that skips a letter is read as well ([issue #337](https://github.com/jasonhnd/paseo-clear-chat/issues/337), [PR #346](https://github.com/jasonhnd/paseo-clear-chat/pull/346)), and **Not options** still dismisses a list that only looks like options.
- Esc closes the question popover at 390 px, where the key reaches the page: the popover opened from the question pill closes and the input box gets the focus back, as at desktop width ([issue #351](https://github.com/jasonhnd/paseo-clear-chat/issues/351), [PR #352](https://github.com/jasonhnd/paseo-clear-chat/pull/352)).

### Changed

- A dotted option line now needs the neighbouring-line check that the plain-space form already had: with the option-line setting on, a line whose marker is a letter and a dot or a colon (`A.`, `A：` …) keeps its own line only when the line just above or below is the option line of the neighbouring letter, so a lone sentence such as `A. Smith wrote this` stays in its paragraph ([issue #338](https://github.com/jasonhnd/paseo-clear-chat/issues/338), [PR #345](https://github.com/jasonhnd/paseo-clear-chat/pull/345)). The README and the settings table state the rule as it now behaves.

### Internal

- The pre-release check no longer fails on the version file that an install leaves in the checkout ([issue #335](https://github.com/jasonhnd/paseo-clear-chat/issues/335), [PR #347](https://github.com/jasonhnd/paseo-clear-chat/pull/347)).
- `paseo-plugin.json` no longer carries the `translations` block, which the 0.15.3 host ignores; the localised listing text belongs in the plugin-registry submission ([issue #336](https://github.com/jasonhnd/paseo-clear-chat/issues/336), [PR #343](https://github.com/jasonhnd/paseo-clear-chat/pull/343)).
- The answer-card recording in the README was replaced with one recorded at 1280×800 and scaled to 800×500, showing the answers being chosen and Send pressed ([PR #350](https://github.com/jasonhnd/paseo-clear-chat/pull/350), [PR #354](https://github.com/jasonhnd/paseo-clear-chat/pull/354), [PR #356](https://github.com/jasonhnd/paseo-clear-chat/pull/356)).

### Compatibility

- Clear Chat 0.15.3.5 is the Clear Chat release for Paseo 0.15.3.
- The release candidate was checked on an isolated host running Paseo 0.15.3: it installs and loads. The answer card appears on a reply whose questions are numbered `A3`/`A4` and sends the chosen letters, and a lone `A. Smith wrote this` line stays in its paragraph with the option-line setting on. The pre-release check and the manifest change were exercised on the tag-day run. The full test suite (2,111 tests) and the type check pass. Not checked: real model replies, input-method composition, and a run in the native phone apps.

### Known limitations

- At desktop width, in the web page or the desktop app, pressing Space while a jump chip has focus does not scroll: Paseo handles that key first, so the chip does not receive it (Paseo's own buttons behave the same way at that width). Enter and a mouse click work, and at narrow widths Space works too.
- The answer card treats a half-width colon with no space after it as a marker, which the reading behind the option-line setting does not; the two have differed since the card was added and this release does not change that.
- A bold line with trailing spaces after the closing `**` is not taken as an anchor; this can be relaxed in a later release if it gets in the way.
- The limitations listed in the previous release still apply.

## [0.15.3.4] - 2026-11-08

### Added

- **The "Keep each option on its own line" setting reads the markers people actually type.** When the setting is on, a line also keeps its own line when the capital letter is followed by a full-width space (`A　take the first one`), a full-width colon (`A：take the first one`) or a half-width colon and a space (`A: take the first one`); the letter may also be a full-width capital `Ａ` to `Ｈ`, and the dot and bracket forms (`A.`, `B)`, `C）`, `D、`) count as before. A capital letter followed by nothing but a half-width space (`A take the first one`) counts only when a line just above or just below is the next or the previous letter in order, so an ordinary sentence that begins with `A ` is not split from its paragraph on its own. With the setting off the text is drawn exactly as in the previous release. The setting is off by default ([#315](https://github.com/jasonhnd/paseo-clear-chat/issues/315), [PR #319](https://github.com/jasonhnd/paseo-clear-chat/pull/319), [#323](https://github.com/jasonhnd/paseo-clear-chat/issues/323), [PR #327](https://github.com/jasonhnd/paseo-clear-chat/pull/327), [#332](https://github.com/jasonhnd/paseo-clear-chat/issues/332), [PR #333](https://github.com/jasonhnd/paseo-clear-chat/pull/333)).
- **The answer card reads an option written with a full-width space.** An option written `A　take the first one` or `A：take the first one` is now read the way the dot, bracket, `、` and `:` forms already were, so lists typed that way get the card. It is offered on more replies than before; when an ordinary list is taken for options, press **Not options** to dismiss it ([#316](https://github.com/jasonhnd/paseo-clear-chat/issues/316), [PR #320](https://github.com/jasonhnd/paseo-clear-chat/pull/320)).
- **Jump chips on more replies.** A line that is one bold phrase and nothing else now counts as an anchor, so a reply written with bold lead-ins gets a row of chips above it: chips appear from 1,200 characters with at least 2 anchors (before: 3,000 characters with three headings). A bold line counts only when it starts its own paragraph, and the reply marks bold anchors the way it marks headings, so pressing a chip scrolls to the block it was built from. Up to 8 chips, one per anchor, each cut at 24 characters; nothing is folded or removed. It is still drawn in the web page and the desktop app only, not in the native phone apps ([#317](https://github.com/jasonhnd/paseo-clear-chat/issues/317), [PR #321](https://github.com/jasonhnd/paseo-clear-chat/pull/321), [#322](https://github.com/jasonhnd/paseo-clear-chat/issues/322), [PR #325](https://github.com/jasonhnd/paseo-clear-chat/pull/325), [#318](https://github.com/jasonhnd/paseo-clear-chat/issues/318), [PR #329](https://github.com/jasonhnd/paseo-clear-chat/pull/329)).

### Compatibility

- Clear Chat 0.15.3.4 is the Clear Chat release for Paseo 0.15.3.
- The release candidate was checked on an isolated host running Paseo 0.15.3: it installs and loads. With the option-line setting off, a set of fixture replies (lettered lines written with a dot, with a bracket, with a full-width space, with a colon, an ordinary sentence that starts with `A `, lettered lines under a numbered question, and lettered lines inside a quotation and a code fence) gives the same text nodes and the same number of displayed lines as in the previous release, case by case. With the setting on, every marker form listed above keeps its own line and ordinary paragraphs and code fences are unchanged; this was read at desktop width and at 390 px wide, and the page has no horizontal overflow. The settings page still lists 23 settings with their names in English, Chinese and Japanese, and Reset defaults clears them. Jump chips appear on a reply of at least 1,200 characters with two bold anchors and on one with two headings, and pressing a chip scrolls to its block " + M322 + M318 + ". The answer card appears for a reply written with full-width spaces and **Not options** hides it. The full test suite (2,103 tests) and the type check pass. Not checked: real model replies, input-method composition, and a run in the native phone apps.

### Known limitations

- At desktop width, in the web page or the desktop app, pressing Space while a jump chip has focus does not scroll: Paseo handles that key first, so the chip does not receive it (Paseo's own buttons behave the same way at that width). Enter and a mouse click work, and at narrow widths Space works too.
- The answer card treats a half-width colon with no space after it as a marker, which the reading behind the option-line setting does not; the two have differed since the card was added and this release does not change that.
- A bold line with trailing spaces after the closing `**` is not taken as an anchor; this can be relaxed in a later release if it gets in the way.
- The limitations listed in the previous release still apply.

## [0.15.3.3] - 2026-11-08

### Added

- A new setting, "Keep each option on its own line", off by default (English, Simplified Chinese and Japanese; saved and restored like the other settings, cleared by Reset defaults, never imported from a browser snapshot). Clear Chat joins the lines of one paragraph of a reply with a space, so a reply that lists options on separate lines (`A. …`, `B. …`, `C. …`) ran together into one block of text. With the setting on, a line that looks like a lettered option keeps a real line break before it, in three places: in a plain paragraph, in the paragraphs of a quotation, and in the text that continues a list item (for example a numbered question followed by lettered lines). A lettered option line starts, after optional spaces or tabs and optional `*` or `_` marks, with one capital letter from A to H, then `.` or `)` followed by at least one space or tab and then text, or the full-width `）` or `、` followed by text; a closing `*` or `_` right after the marker is allowed, so `**A.** text` counts. Lower-case letters, letters after H and forms such as `e.g.` or `A.B.` do not count, and a line that continues an option line is joined to it with a space as before. Headings, code blocks, rules, tables, lists that start with a marker and quotations are read as before. With the setting off (the default) replies are drawn exactly as in the previous release; replies that are already shown are redrawn after the chat is reloaded, and new replies follow the setting at once ([issue #304](https://github.com/jasonhnd/paseo-clear-chat/issues/304), [PR #308](https://github.com/jasonhnd/paseo-clear-chat/pull/308), [issue #305](https://github.com/jasonhnd/paseo-clear-chat/issues/305), [PR #307](https://github.com/jasonhnd/paseo-clear-chat/pull/307), [issue #306](https://github.com/jasonhnd/paseo-clear-chat/issues/306), [PR #309](https://github.com/jasonhnd/paseo-clear-chat/pull/309)).

### Compatibility

- Clear Chat 0.15.3.3 is the Clear Chat release for Paseo 0.15.3.
- The release candidate was checked on an isolated host running Paseo 0.15.3: it installs and loads. With the setting off, a set of fixture replies (lettered lines one per line, lettered lines under a numbered question, ordinary multi-line paragraphs, lines with `e.g.` and a lower-case `a.`, lettered lines inside a quotation, lettered lines inside a code fence, bold and full-width lettered lines, and a sentence that starts with `A. Smith`) gives the same text nodes and the same number of displayed lines in this release as in the previous release, case by case. With the setting on, each lettered line is on its own line and ordinary paragraphs and code fences are unchanged; this was read at desktop width and at 390 px wide, and the page has no horizontal overflow. The settings page shows the setting name in English, Chinese and Japanese, and it is off by default; the setting is still there after a reload, and Reset defaults turns it off again. The jump chips of the previous release still work in a reply of more than 3,000 characters (a row of 5 chips, and pressing one scrolls to its heading). The full test suite (2,091 tests) and the type check pass. Not checked: real model replies, input-method composition, and a run in the native phone apps.

### Known limitations

- The answer card is off by default, and it works by touch, mouse and keyboard only on the web and desktop; the native phone apps give plugins no key events, so there it works by touch only.
- Key handling and the typed-message prefix rely on the structure of Paseo's page (the marked input box and the chat area). If a Paseo upgrade changes that structure, the keys do nothing and your typed message is sent unchanged, while touch and mouse still work.
- The floating panel relies on the structure of Paseo's page, which a Paseo upgrade can change. When it cannot be placed it is not shown and the card under the reply stays open instead; the panel is tried again the next time the conversation page is shown again (when you switch back to the conversation) or after a reload. A short transient layout, such as a very short window, can also trigger this.
- A plain list can be read as options when it looks like lettered questions with an answer hint or a recommendation; press Not options to dismiss the card.
- On a narrow window (390 px wide), the popover opened from the question pill did not close on Esc in our check; a click outside the popover closes it, and on a wide window Esc closes it. It is not known whether this comes from the host or from Clear Chat.
- With Clear Chat on, Paseo's own Chat display modes (Full, Collapse tool calls, Collapse turns) do not change how the conversations drawn by Clear Chat look, because Clear Chat draws every row itself; it folds finished steps and long output by its own settings. With Clear Chat off, the three modes work as usual.
- At desktop width, in the web page or the desktop app, pressing Space while a jump chip has focus does not scroll: Paseo handles that key first, so the chip does not receive it (Paseo's own buttons behave the same way at that width). Enter and a mouse click work, and at narrow widths Space works too.
- Only a capital letter from A to H counts as an option line for the new setting; lower-case letters, letters after H and forms such as `e.g.` do not.
- The limitations listed in the previous release still apply.

### Upgrading

- Update an existing installation with `paseo plugin update clear-chat --ref v0.15.3.3`; the plugin reloads on its own and the Paseo daemon is not restarted. The new setting is off until you turn it on. Removing a plugin also removes its settings, so back them up before removing.

## [0.15.3.2] - 2026-11-07

### Added

- The "Not options" choice on the answer card is remembered after the chat is reloaded. Before, pressing Not options hid the card only until the chat was reloaded, because the reply is parsed again after a reload. Now the reply is kept in a list in the saved settings on the host: up to 100 replies (each is identified by the agent and the time of the reply), the oldest dropped first. A reply on that list gets no card, no pill and no floating panel after a reload; a newer reply of the same agent is not affected, and two agents do not affect each other. Sending an answer does not add a reply to the list, only the Not options button does. "Reset defaults" empties the list, and a settings snapshot imported from a browser never supplies it. The list is not a visible setting: it has no row on the settings page. If saving fails, the card is still hidden on this page and nothing is shown; a reply that arrives before the saved settings have loaded is removed again when they are ready, so a dismissed card does not show once loading ends ([issue #252](https://github.com/jasonhnd/paseo-clear-chat/issues/252), [PR #287](https://github.com/jasonhnd/paseo-clear-chat/pull/287)).
- A new setting, "Show jump chips on long replies", off by default (English, Simplified Chinese and Japanese; saved and restored like the other settings, cleared by Reset defaults, never imported from a browser snapshot). With it on, a finished reply of at least 3,000 characters with at least three headings (levels 1 to 3, outside fenced code blocks) gets a row of chips above its text: one chip per heading, at most 8, the label cut at 24 characters (with an ellipsis), the row scrolls sideways, and each chip is a button labelled with the heading and at least 44 points high. Pressing a chip scrolls the reply to that heading; if the heading or the scrolling call is not available, nothing happens and no error is shown. No chips are drawn while the reply is still being written, because in our check the host pulled the chat list back to the bottom within a second while the agent was writing; the reply text is never folded, shortened or changed. The chip row is drawn only in the web page and the desktop app; in the native apps nothing is drawn, with the setting on or off, and the reply text is unchanged. With the setting off nothing is drawn ([issue #259](https://github.com/jasonhnd/paseo-clear-chat/issues/259), [PR #292](https://github.com/jasonhnd/paseo-clear-chat/pull/292), [PR #293](https://github.com/jasonhnd/paseo-clear-chat/pull/293), [PR #295](https://github.com/jasonhnd/paseo-clear-chat/pull/295), [issue #296](https://github.com/jasonhnd/paseo-clear-chat/issues/296), [PR #298](https://github.com/jasonhnd/paseo-clear-chat/pull/298)).

### Fixed

- On a phone, the popover opened from the pill (a bottom sheet) keeps the question tabs, with the chosen answers, fixed at its top and the Send row fixed at its bottom, while the question text, the options, Write my own, Next, Not options and the error text scroll in between; the popover's height is limited to a share of the screen height. Before, on a 390 x 844 page the popover was taller than the screen and did not scroll by itself, and the tabs scrolled away with the content. The height limit was lowered once more so that the whole Send row ends inside a phone screen ([issue #294](https://github.com/jasonhnd/paseo-clear-chat/issues/294), [PR #297](https://github.com/jasonhnd/paseo-clear-chat/pull/297)). Touch targets stay at least 44 points; the wide layout, the card under the reply and the floating panel do not change ([issue #258](https://github.com/jasonhnd/paseo-clear-chat/issues/258), [PR #291](https://github.com/jasonhnd/paseo-clear-chat/pull/291)).

### Changed

- The introduction page (OVERVIEW.md and OVERVIEW.zh-CN.md) now says where a pasted image is read from and which data folders are kept. To show a pasted image in the prompt bubble, the server looks the message up in the local conversation records of the provider that runs the chat, read-only and only when exactly one message matches: Codex records under CODEX_HOME (default ~/.codex), Claude records under CLAUDE_CONFIG_DIR (default ~/.claude, the projects folder), and, for a ·CC provider copy, Clear Chat's own image store. It never writes to, copies or locks those records, opens files without following symbolic links, reads only regular image files (png, jpg, jpeg, webp, gif) of at most 8 MiB inside the expected folders, and returns the image only to the Clear Chat page in your Paseo. A ·CC provider copy keeps three things under plugin-data/clear-chat in the Paseo home on the host: a record of the conversation, the images you paste, and the list of model and mode options of that provider. This describes how Clear Chat already worked; no behaviour changed.
- The README table "What a plugin cannot do" now says that, with Clear Chat on, Paseo's own Chat display modes (Full, Collapse tool calls, Collapse turns) do not change the conversations drawn by Clear Chat, and that turning Clear Chat off gives the three modes back. This describes how Clear Chat already worked; no behaviour changed.

### Compatibility

- Clear Chat 0.15.3.2 is the Clear Chat release for Paseo 0.15.3.
- The release candidate was checked on an isolated host running Paseo 0.15.3: it installs and loads; the settings page version line reads 0.15.3.2 in English, Chinese and Japanese; the plugin runs (state running) and the daemon log has no error-level entries; compared with Paseo 0.15.2 the public interface of the plugin and client packages is the same (no export removed). The full test suite (2,073 tests) and the type check pass. The interface was read through item by item in all three languages: failed command steps, a successful command, a failed read, the reasoning card, the time format, the quote panel in dark and light, file paths in inline code, the setting that leaves code blocks to other plugins and the input box. Not checked: real model replies, input-method composition, and a run in the native phone apps.

### Known limitations

- The answer card is off by default, and it works by touch, mouse and keyboard only on the web and desktop; the native phone apps give plugins no key events, so there it works by touch only.
- Key handling and the typed-message prefix rely on the structure of Paseo's page (the marked input box and the chat area). If a Paseo upgrade changes that structure, the keys do nothing and your typed message is sent unchanged, while touch and mouse still work.
- The floating panel relies on the structure of Paseo's page, which a Paseo upgrade can change. When it cannot be placed it is not shown and the card under the reply stays open instead; the panel is tried again the next time the conversation page is shown again (when you switch back to the conversation) or after a reload. A short transient layout, such as a very short window, can also trigger this.
- A plain list can be read as options when it looks like lettered questions with an answer hint or a recommendation; press Not options to dismiss the card.
- On a narrow window (390 px wide), the popover opened from the question pill did not close on Esc in our check; a click outside the popover closes it, and on a wide window Esc closes it. It is not known whether this comes from the host or from Clear Chat.
- With Clear Chat on, Paseo's own Chat display modes (Full, Collapse tool calls, Collapse turns) do not change how the conversations drawn by Clear Chat look, because Clear Chat draws every row itself; it folds finished steps and long output by its own settings. With Clear Chat off, the three modes work as usual.
- At desktop width, in the web page or the desktop app, pressing Space while a jump chip has focus does not scroll: Paseo handles that key first, so the chip does not receive it (Paseo's own buttons behave the same way at that width). Enter and a mouse click work, and at narrow widths Space works too.
- The limitations listed in the previous release still apply, except the one about a card dismissed with Not options appearing again after a reload, which no longer applies.

### Upgrading

- Update an existing installation with `paseo plugin update clear-chat --ref v0.15.3.2`; the plugin reloads on its own and the Paseo daemon is not restarted. The new setting is off until you turn it on. Removing a plugin also removes its settings, so back them up before removing.

## [0.15.3.1] - 2026-11-07

### Added

- A new setting, "Show an answer card under replies that ask lettered questions", off by default. When the latest reply asks numbered questions with lettered options (at least two options per question, starting at A and following without gaps) and either asks for a short-form answer or marks an option as recommended, a card appears under that reply. It has a tab for each question, the options with a Recommended mark, Write my own (a note), Next, Not options, and a Send button that shows the exact text it sends, for example `1B 2A`, and names a question that is still missing. The card is drawn only under the latest reply, only while the agent is not running, and a newer message removes it; a failed send keeps the card and shows the reason. Rows and buttons are at least 44 points high. Questions inside a code block or a quotation are ignored ([issue #235](https://github.com/jasonhnd/paseo-clear-chat/issues/235), [issue #221](https://github.com/jasonhnd/paseo-clear-chat/issues/221), [issue #234](https://github.com/jasonhnd/paseo-clear-chat/issues/234), [PR #242](https://github.com/jasonhnd/paseo-clear-chat/pull/242)).
- Keyboard control of the answer card on the web and desktop. The card takes no keys until it is entered, by a click on the card or the up or down arrow while the input box is empty. Then the arrows move, `A` to `H` and `1` to `8` choose, Enter chooses the highlighted option and goes on (the last Enter sends), Tab or the right arrow goes to the next question (on the last question Tab moves to the Send button) and Shift+Tab or the left arrow goes back, and Esc collapses the card and returns to the input box. As soon as the input box has text, the card collapses and every key goes to the input box; modifier keys and input-method composition are ignored, and keys the card does not use are never blocked ([issue #236](https://github.com/jasonhnd/paseo-clear-chat/issues/236), [PR #246](https://github.com/jasonhnd/paseo-clear-chat/pull/246)).
- A typed message keeps the answers chosen on the card: while the card is available (it collapses by itself as soon as you type), pressing Enter to send your text puts the chosen answers in front of it, followed by a space. The prefix is added only when the input box is not empty, at least one question is chosen, Shift and Alt are not held and no input-method composition is in progress. This works on the web and desktop only; if the text cannot be written or checked, your message is sent unchanged, and if the host does not send within 300 ms the prefix is taken out again. The input box is looked up in the conversation page the card belongs to, so after you have visited another conversation and come back, the chosen answers are still put in front of what you type. ([issue #230](https://github.com/jasonhnd/paseo-clear-chat/issues/230), [PR #245](https://github.com/jasonhnd/paseo-clear-chat/pull/245), [issue #281](https://github.com/jasonhnd/paseo-clear-chat/issues/281), [PR #282](https://github.com/jasonhnd/paseo-clear-chat/pull/282)).
- A pill above the input box reads "Open questions: N", where N is the number of questions not chosen yet, and opens the same picker in a popover (anchored on wide layouts, a bottom sheet on compact layouts) with the full question text, the options, Write my own, Not options and a Send button showing the exact text. Choices are shared with the card. The popover can be opened while the agent is running, with Send disabled. The pill is registered while the answer card is available for the agent and the setting is on, and removed when the session ends, after Not options, when the setting is turned off and when the plugin is unloaded; a host without the composer pill interface, or a failing registration, is ignored without an error ([issue #231](https://github.com/jasonhnd/paseo-clear-chat/issues/231), [PR #249](https://github.com/jasonhnd/paseo-clear-chat/pull/249)).
- A floating answer panel above the input box on the web and desktop, behind the same setting. It has the same content, key handling and Send path as the card, and while it is shown the card under the reply is hidden. The panel is drawn through the structure of Paseo's page, so it falls back to the card, for that card mount only, when the input box is not found or is not the marked element, is hidden or has no size, lies outside the window or has less than 44 pixels above it, is replaced by another element, or when anything fails while the panel is mounted, drawn or positioned; the check runs on layout changes and every 250 ms. The first click on a button in the panel is no longer lost, because redraws are held while a pointer is down inside the panel. The panel, its Send row and the Send button are drawn on opaque backgrounds (a theme colour with transparency is mixed with the theme's base colour), so the rows underneath do not show through. The panel is hidden while the pill's popover is open and comes back when the popover closes. The Send row sits below the scrolling part of the panel, so Send no longer covers Next, Not options or the option rows; a redraw keeps the scroll position and a new question starts at the top. If the input box is not on the page yet when the card appears, the card looks again every 250 ms for up to 3 seconds; a panel that fell back to the card, because the conversation page was hidden or because of a page structure problem, is tried again each time the conversation page is shown again (switching back to the conversation), and after a reload. The strip of the card, shown when there is no panel, no longer cuts off its text ([issue #229](https://github.com/jasonhnd/paseo-clear-chat/issues/229), [PR #248](https://github.com/jasonhnd/paseo-clear-chat/pull/248), [issue #255](https://github.com/jasonhnd/paseo-clear-chat/issues/255), [PR #256](https://github.com/jasonhnd/paseo-clear-chat/pull/256), [issue #261](https://github.com/jasonhnd/paseo-clear-chat/issues/261), [PR #262](https://github.com/jasonhnd/paseo-clear-chat/pull/262), [issue #263](https://github.com/jasonhnd/paseo-clear-chat/issues/263), [PR #268](https://github.com/jasonhnd/paseo-clear-chat/pull/268), [issue #265](https://github.com/jasonhnd/paseo-clear-chat/issues/265), [PR #269](https://github.com/jasonhnd/paseo-clear-chat/pull/269), [issue #264](https://github.com/jasonhnd/paseo-clear-chat/issues/264), [PR #272](https://github.com/jasonhnd/paseo-clear-chat/pull/272), [issue #267](https://github.com/jasonhnd/paseo-clear-chat/issues/267), [PR #271](https://github.com/jasonhnd/paseo-clear-chat/pull/271), [issue #275](https://github.com/jasonhnd/paseo-clear-chat/issues/275), [PR #277](https://github.com/jasonhnd/paseo-clear-chat/pull/277), [issue #276](https://github.com/jasonhnd/paseo-clear-chat/issues/276), [PR #279](https://github.com/jasonhnd/paseo-clear-chat/pull/279), [issue #281](https://github.com/jasonhnd/paseo-clear-chat/issues/281), [PR #282](https://github.com/jasonhnd/paseo-clear-chat/pull/282)).

### Changed

- A mark such as "（推荐）" or "(recommended)" after an option is recognised as a recommendation, and "not recommended", "non-recommended" and "不推荐" are not; a recommendation in a sentence counts only when it names an upper-case letter A to H ([issue #239](https://github.com/jasonhnd/paseo-clear-chat/issues/239), [PR #241](https://github.com/jasonhnd/paseo-clear-chat/pull/241), [PR #238](https://github.com/jasonhnd/paseo-clear-chat/pull/238)).

- The description of the "Assistant markdown" setting now says to list the code block languages that other plugins draw (for example `mermaid`, and `math` for formulas) under "Leave these code blocks to other plugins", and to turn Assistant markdown off only for images and the host's file-path links ([issue #261](https://github.com/jasonhnd/paseo-clear-chat/issues/261), [PR #262](https://github.com/jasonhnd/paseo-clear-chat/pull/262)).

### Fixed

- An answer card is also created when a reply carries the same millisecond as the user message before it; a reply that is earlier than that message gets none. A user message removes the card only when it is strictly later than the card's reply ([issue #266](https://github.com/jasonhnd/paseo-clear-chat/issues/266), [PR #270](https://github.com/jasonhnd/paseo-clear-chat/pull/270)).

### Compatibility

- Clear Chat 0.15.3.1 is the Clear Chat release for Paseo 0.15.3.
- The release candidate was checked on an isolated host running Paseo 0.15.3, in the web app with a synthetic provider (not a real model): it installs and loads; the settings page version line reads 0.15.3.1 in English, Chinese and Japanese; the full regression suite (2,053 tests) and the type check pass; the page layout passes in 18 cases (six widths, three folding modes) and in 6 sub-agent cases, with no overlap, no covered row, no horizontal scrolling and no jump of the click position at 390 px wide; the earlier product spot checks (the reasoning card, the quote panel, failed command steps, file paths in inline code) still pass; 41 items compared with Paseo 0.15.2 are in the same state; compared with Paseo 0.15.2, the public interface of the plugin and client packages differs only in the version number, and the exports are the same. The answer card and the floating panel were checked the same way on Paseo 0.15.3 and on Paseo 0.15.2, with the same results: after choosing 1B and switching to another conversation and back, twice in a row, the panel came back within 3 seconds with B still chosen, and clicking Next, clicking A and typing a message with Enter sent "1B 2A thanks"; with the input box marker broken, the expanded card stayed and the keys A and B still chose, and after the marker was restored the panel came back after switching away and back; the panel and its Send row are opaque and the Send row covers no row, at 1280 x 1000 and 390 x 844; the collapsed strip in the chat is hidden while the panel is shown. A reply that carries the same millisecond as the user message, or a few milliseconds later, got an answer UI in 8 of 8 new conversations, one at a time and all at once, on both hosts.
- Not checked: real model replies; input-method composition; the native phone and tablet apps (only the web app was tested); the three host folding modes beyond reading back the setting values and some items in each mode; on Paseo 0.15.2, the full regression suite and the page layout.

### Known limitations

- The answer card is off by default, and it works by touch, mouse and keyboard only on the web and desktop; the native phone apps give plugins no key events, so there it works by touch only.
- Key handling and the typed-message prefix rely on the structure of Paseo's page (the marked input box and the chat area). If a Paseo upgrade changes that structure, the keys do nothing and your typed message is sent unchanged, while touch and mouse still work.
- The floating panel relies on the structure of Paseo's page, which a Paseo upgrade can change. When it cannot be placed it is not shown and the card under the reply stays open instead; the panel is tried again the next time the conversation page is shown again (when you switch back to the conversation) or after a reload. A short transient layout, such as a very short window, can also trigger this.
- After you reload the chat, a card you dismissed with Not options appears again.
- A plain list can be read as options when it looks like lettered questions with an answer hint or a recommendation; press Not options to dismiss the card.
- On a narrow window (390 px wide), the popover opened from the question pill did not close on Esc in our check; a click outside the popover closes it, and on a wide window Esc closes it. It is not known whether this comes from the host or from Clear Chat.
- The limitations listed in the previous release still apply.

### Upgrading

- Update an existing installation with `paseo plugin update clear-chat --ref v0.15.3.1`; the plugin reloads on its own and the Paseo daemon is not restarted. The new setting is off until you turn it on. Removing a plugin also removes its settings, so back them up before removing.

## [0.15.2.2] - 2026-11-06

### Added

- A new setting, "Hide these tools": a comma-separated list of tool names, empty by default. Clear Chat removes the rows of the tools you list, so a noisy tool, for example a hook that runs on every turn, no longer fills the chat. Names are matched exactly, including upper and lower case, and spaces and empty entries are ignored. A call that failed, an approval row and a call that is waiting for approval are always drawn. When a name is in both this list and "Leave these tools to other plugins", hiding wins. A running call may be hidden; if it later fails, its row appears ([issue #216](https://github.com/jasonhnd/paseo-clear-chat/issues/216), [PR #217](https://github.com/jasonhnd/paseo-clear-chat/pull/217)).
- A new setting, "Leave these code blocks to other plugins": a comma-separated list of code block languages, not case sensitive, empty by default; `ui` and `app` are always included. A reply is left to other plugins when it has a top-level code block (a fence nested inside another code block does not count) whose first word is listed. The special name `math` also leaves replies that contain formulas: `$$ … $$`, `\( … \)`, `\[ … \]` and inline `$ … $` (no space after the opening or before the closing `$`, and the closing `$` is not followed by a digit); code blocks and inline code never count. Reproduced with three plugins that draw diagrams or formulas: with Assistant markdown on, a diagram block showed as a code block and a formula as raw text, while the same reply was drawn by the plugin when Clear Chat was disabled or Assistant markdown was off ([issue #218](https://github.com/jasonhnd/paseo-clear-chat/issues/218), [PR #222](https://github.com/jasonhnd/paseo-clear-chat/pull/222)).
- A new setting, "Fold messages that start with": one message beginning per line, case sensitive, white space at the start of the message ignored, empty by default. A matching user message is drawn as one line (its first line cut at about 120 characters, the time, and a Show button) each time the chat is opened; Show opens the whole message and Hide folds it again, and both buttons have accessible labels and are at least 44 points high. A message that Clear Chat can tell carries an image or another attachment is not folded. The find bar still finds the text of a folded message. The setting needs "Enhanced prompt bubble" to be on ([issue #219](https://github.com/jasonhnd/paseo-clear-chat/issues/219), [PR #224](https://github.com/jasonhnd/paseo-clear-chat/pull/224)).
- A new setting, "Show an Open button on code blocks that hold only a web address", off by default. When it is on, a closed code block whose whole content is exactly one `https://` address gets an Open button beside Copy. There is no button for `http://` addresses, for `localhost`, `127.0.0.1`, `[::1]` and `.local` hosts, for other schemes, for two addresses, for an address with other text, or for a code block that is still being written. Copy is unchanged, and the button is at least 44 points high ([issue #220](https://github.com/jasonhnd/paseo-clear-chat/issues/220), [PR #223](https://github.com/jasonhnd/paseo-clear-chat/pull/223)).

### Fixed

- "Fold messages that start with" now folds a matching message for every provider. At first it folded a message only when the pasted-image lookup could answer, which the lookup does for only some providers, so for the others nothing was folded. A message is now folded unless the lookup finds images; while the lookup is pending the message is drawn folded, and if images then arrive the row opens and stays open ([issue #226](https://github.com/jasonhnd/paseo-clear-chat/issues/226), [PR #228](https://github.com/jasonhnd/paseo-clear-chat/pull/228)).

### Compatibility

- Clear Chat 0.15.2.2 is the Clear Chat release for Paseo 0.15.2.
- The release candidate was checked on an isolated host running Paseo 0.15.2: it installs and loads; the settings page version line reads 0.15.2.2 in English, Chinese and Japanese; the full regression suite (1,961 tests) and the type check pass; the page layout passes in 24 cases (six widths, three folding modes) and in 6 sub-agent cases; the folding row and the Open button were also checked at 390 px wide; a message with an attached image is not folded on a Hermes·CC provider; the earlier product spot checks (command steps, the reasoning card, the quote panel, file paths in inline code, the time format) still pass. With real diagram and formula plugins installed, each on its own (mermaid, pele and a math renderer), listing their names in "Leave these code blocks to other plugins" makes them draw their diagrams and formulas; with the list empty, in plain replies, for a block nested inside another code block and for text such as "costs $5 and $10", nothing changes. "Hide these tools", "Fold messages that start with" (on a base provider and on a Hermes·CC provider, including the find bar) and the Open button were checked at desktop width. Items not listed here have not been checked on Paseo 0.15.2, among them the new settings at phone width other than the folding row and the Open button (both checked at 390 px), and real models and real devices.

### Known limitations

- A matching message that carries pasted images may show folded for a moment before the image lookup answers, and then opens.
- For a provider that gives Clear Chat no information about a message's images and whose image lookup cannot answer, a matching message with an attached image is folded too; Show opens it.
- When no plugin draws a code block that Clear Chat leaves to other plugins, Paseo draws the reply itself and Clear Chat's styling does not apply to it.
- The limitations listed in the previous release still apply.

### Upgrading

- Update an existing installation with `paseo plugin update clear-chat --ref v0.15.2.2`; the plugin reloads on its own and the Paseo daemon is not restarted. The four new settings are empty or off until you change them. Removing a plugin also removes its settings, so back them up before removing.

## [0.15.2.1] - 2026-11-06

### Added

- A new setting, "Leave these tools to other plugins": a comma-separated list of tool names, empty by default. Clear Chat does not draw the rows of the tools you list, so another plugin that draws tool rows can. Names are matched exactly, including upper and lower case, and spaces around a name are ignored. The value is saved with the other settings, and the reset clears it ([issue #207](https://github.com/jasonhnd/paseo-clear-chat/issues/207), [PR #209](https://github.com/jasonhnd/paseo-clear-chat/pull/209)).

### Changed

- A reply that contains a `ui` or `app` code block is left to the plugin that draws such blocks, so it is no longer shown as code. A reply counts when a code fence starts with the word `ui` or `app` (any case, up to three spaces of indentation, backticks or tildes, an unclosed fence counts so a reply that is still streaming already yields); a fence quoted inside another code block does not count. When no plugin draws the block, Paseo draws the reply itself and Clear Chat's styling does not apply to it ([issue #206](https://github.com/jasonhnd/paseo-clear-chat/issues/206), [PR #208](https://github.com/jasonhnd/paseo-clear-chat/pull/208)).
- The README's "what a plugin cannot do" table names, in every row, the issue, pull request or discussion in Paseo's official repository where you can follow the item, and has a new row for opening a file from a path you press on a remote client ([issue #204](https://github.com/jasonhnd/paseo-clear-chat/issues/204), [PR #205](https://github.com/jasonhnd/paseo-clear-chat/pull/205)).
- The README opens with the demo GIF only, and the Paseo badge shows the Paseo version Clear Chat was tested on ([issue #199](https://github.com/jasonhnd/paseo-clear-chat/issues/199), [PR #201](https://github.com/jasonhnd/paseo-clear-chat/pull/201), [PR #202](https://github.com/jasonhnd/paseo-clear-chat/pull/202)).

### Fixed

- Opening a provider sub-agent's read-only pane no longer makes Clear Chat ask the host for the timeline of the pane's synthetic id, which logged "Agent not found" on the host each time ([issue #210](https://github.com/jasonhnd/paseo-clear-chat/issues/210), [PR #212](https://github.com/jasonhnd/paseo-clear-chat/pull/212)).

### Compatibility

- Clear Chat 0.15.2.1 is the Clear Chat release for Paseo 0.15.2. In Paseo 0.15.2, `@getpaseo/plugin` is byte-for-byte the same as in Paseo 0.15.1, and `@getpaseo/client` only gains one method that Clear Chat does not use.
- The previous Clear Chat release was checked on a Paseo 0.15.2 host: the product items passed; the full regression suite passed (1,894 tests) and so did the type check; the page layout passed in 18 cases (six widths, each with the three folding modes). A later development state passed 1,909 tests and the same 18 layout cases. A sub-agent read-only pane was read with a test provider: Clear Chat draws its own rows there, and Paseo's whole-turn folding does not fold them. On phone and iPad widths, Paseo 0.15.2's own toolbar buttons are 28 px tall; that is the host's behaviour and is not counted as a Clear Chat defect.
- The release candidate was checked on an isolated host running Paseo 0.15.2: it installs and loads; the plugin API comparison with Paseo 0.15.1 shows only an added method; the settings page version line reads 0.15.2.1 in English, Chinese and Japanese; the product spot checks (command steps, the reasoning card, the quote panel, file paths in inline code, the time format) pass; the full regression suite (1,914 tests) and the type check pass; the page layout passes in 18 cases (six widths, three folding modes). With a test generative-UI plugin installed, a reply with a `ui` code block is drawn by that plugin; with a test tool-row plugin, listing a tool in the new setting hands that tool's rows to it, after a reload of the chat. In a sub-agent read-only pane opened with a test provider, the host no longer logs "Agent not found". Items not listed here have not been checked on Paseo 0.15.2.

### Known limitations

- Without a plugin that draws `ui` or `app` code blocks, a reply that contains one is drawn by Paseo, and Clear Chat's styling does not apply to it.
- Paseo's whole-turn folding does not fold what Clear Chat draws; see the row about turn folding in the README's "what a plugin cannot do" table.
- The limitations listed in the previous release still apply.

### Upgrading

- Update an existing installation with `paseo plugin update clear-chat --ref v0.15.2.1`; the plugin reloads on its own and the Paseo daemon is not restarted. Removing a plugin also removes its settings, so back them up before removing.

## [0.15.1.1] - 2026-11-05

### Added

- A file path written in inline code in a reply now opens the file, the same way a path in running text does. Only a single path counts (a bare word, text with spaces or a web address stays plain text), and the file must exist inside the agent's workspace; a path to a missing file, or outside the workspace, or through a symbolic link that leaves the workspace, opens nothing and shows the existing "could not be opened" message. Copying a reply still copies the original Markdown unchanged, and paths in tool cards, code blocks and explicit Markdown links keep their current behaviour ([issue #163](https://github.com/jasonhnd/paseo-clear-chat/issues/163), [PR #165](https://github.com/jasonhnd/paseo-clear-chat/pull/165)).

### Changed

- A path with spaces written in inline code in a reply is no longer a link (it used to be); write it as a Markdown link instead. A single path without spaces is a link ([issue #163](https://github.com/jasonhnd/paseo-clear-chat/issues/163), [PR #165](https://github.com/jasonhnd/paseo-clear-chat/pull/165)).
- The settings page version line has a clear hierarchy: the installed version stands out from its label, the note under it is narrower so the Chinese text no longer ends on a very short last line, and the accent colour card no longer has a black border on top ([issue #147](https://github.com/jasonhnd/paseo-clear-chat/issues/147), [PR #164](https://github.com/jasonhnd/paseo-clear-chat/pull/164)).
- The quote panel shows the quoted message as Markdown, with a vertical bar on its left that marks it as a quotation. The text that is sent does not change: it is still the raw quoted text prefixed with `> ` ([issue #166](https://github.com/jasonhnd/paseo-clear-chat/issues/166), [PR #169](https://github.com/jasonhnd/paseo-clear-chat/pull/169)).
- The quote panel uses the conversation font, so bold text is visible on machines whose system font has no bold face, and it follows the Clear Chat font setting ([issue #172](https://github.com/jasonhnd/paseo-clear-chat/issues/172), [PR #175](https://github.com/jasonhnd/paseo-clear-chat/pull/175)).
- The time in a prompt's header uses the same format as the reply footer: it follows the locale, has no seconds, and shows the weekday or date for older messages. Before, the prompt header always printed a 24-hour time with seconds, so the two disagreed within one conversation ([issue #170](https://github.com/jasonhnd/paseo-clear-chat/issues/170), [PR #178](https://github.com/jasonhnd/paseo-clear-chat/pull/178)).
- In a Hermes·CC conversation, a command step is now shown as a shell step, the same as with the base Hermes provider: the command sits in a terminal frame, and the step details show the command, its output and its exit code. When the command fails, the Error line reads "Command exited with code N". The bold asterisks around the labels of Hermes' result in the output are gone, as with the base provider. The wrapper itself (the "terminal result" and "exit_code" lines) is still part of the Output, and Copy gives the original text ([issue #184](https://github.com/jasonhnd/paseo-clear-chat/issues/184), [issue #187](https://github.com/jasonhnd/paseo-clear-chat/issues/187); [PR #185](https://github.com/jasonhnd/paseo-clear-chat/pull/185), [PR #188](https://github.com/jasonhnd/paseo-clear-chat/pull/188)).

### Fixed

- A reasoning card with one step or one token reads "1 step" and "1 token" in English instead of "1 steps". The Chinese and Japanese text is unchanged ([issue #167](https://github.com/jasonhnd/paseo-clear-chat/issues/167), [PR #182](https://github.com/jasonhnd/paseo-clear-chat/pull/182)).
- A failed shell step with a non-zero exit code now reads "Command exited with code N" on its Error line and in Copy error (in English, Chinese and Japanese) instead of "Tool call failed", when the provider gave no error text. Steps with a zero or missing exit code, other tools, and steps that carry a real error text keep their current message ([issue #168](https://github.com/jasonhnd/paseo-clear-chat/issues/168), [issue #180](https://github.com/jasonhnd/paseo-clear-chat/issues/180); [PR #173](https://github.com/jasonhnd/paseo-clear-chat/pull/173), [PR #181](https://github.com/jasonhnd/paseo-clear-chat/pull/181), [PR #185](https://github.com/jasonhnd/paseo-clear-chat/pull/185)).

### Internal

- The pre-release check now fails when the version in `package.json`, the lockfile or the manifest differs from the changelog heading ([issue #161](https://github.com/jasonhnd/paseo-clear-chat/issues/161), [PR #162](https://github.com/jasonhnd/paseo-clear-chat/pull/162)), and when the release date in the changelog heading or the release notes is not the tag day in Japan Standard Time; `--tag-day YYYY-MM-DD` sets the tag day explicitly ([issue #176](https://github.com/jasonhnd/paseo-clear-chat/issues/176), [PR #179](https://github.com/jasonhnd/paseo-clear-chat/pull/179)).

### Compatibility

- Clear Chat 0.15.1.1 is the Clear Chat release for Paseo 0.15.1. Paseo 0.15.1 fixes one problem: on Windows machines where PowerShell 5.1 cannot run `Get-CimInstance`, the daemon did not start when the terminal worker could not read its own process identity. It does not change the plugin interface: `@getpaseo/plugin` and `@getpaseo/client` are byte-for-byte the same as in Paseo 0.15.0, so no export is added or removed, and Clear Chat's behaviour does not change because of it. Clear Chat was installed on a Paseo 0.15.1 host and the following were spot-checked there: the settings page version line, failed and successful command steps, a one-step reasoning card, the quote panel, file paths in inline code and the time format; the full regression suite and the type check pass. The other host-side acceptance items are recorded as not checked, not as passed.

### Upgrading

- Update an existing installation with `paseo plugin update clear-chat --ref v0.15.1.1`; the plugin reloads on its own and the Paseo daemon is not restarted. Removing a plugin also removes its settings, so back them up before removing.
- With a directory install, the version shown on the settings page is the version metadata already in that directory, so it can show an older release than the one you installed.

### Known limitations

- Selecting text on a real iPhone, and an entry point for Rewind, have not been verified and are not part of this release.
- The limitations listed in the first release for Paseo 0.15.0 still apply.

## [0.15.0.2] - 2026-11-04

### Changed

- The quote action under a message is now an icon button beside the copy button, drawn at the same size and colour, instead of a text label. It keeps its accessible name and its hover title in English, Chinese and Japanese; pressing it still opens the quote panel, and it is still greyed out while the agent is busy ([issue #151](https://github.com/jasonhnd/paseo-clear-chat/issues/151), [PR #152](https://github.com/jasonhnd/paseo-clear-chat/pull/152)).

## [0.15.0.1] - 2026-11-03

### Added

- You can quote a message and reply to it: pick the quote action on a message, write your reply in Clear Chat's own composer, and it is sent as the quoted block, a blank line and your reply ([issue #128](https://github.com/jasonhnd/paseo-clear-chat/issues/128), [PR #130](https://github.com/jasonhnd/paseo-clear-chat/pull/130)).
- The settings page shows the version of the installed Clear Chat build, with a line explaining that a directory install keeps the version information already in that directory, so it can show an older release ([issue #84](https://github.com/jasonhnd/paseo-clear-chat/issues/84), [PR #123](https://github.com/jasonhnd/paseo-clear-chat/pull/123)).

### Fixed

- When two writers touched the same conversation at the same moment, Clear Chat could report that conversation as unsafe instead of waiting for the other writer. It now retries for up to 15 seconds; a lock that is genuinely unsafe is still reported ([issue #138](https://github.com/jasonhnd/paseo-clear-chat/issues/138), [PR #139](https://github.com/jasonhnd/paseo-clear-chat/pull/139)).
- The reply elapsed-time label is no longer shown when the displayed whole-second value would be zero, or when the duration is missing or invalid; durations of one second or more keep their existing formatting, and tool-step timing is unchanged ([issue #82](https://github.com/jasonhnd/paseo-clear-chat/issues/82), [PR #140](https://github.com/jasonhnd/paseo-clear-chat/pull/140)).

### Internal

- A release check script keeps the package, lockfile and manifest versions in step, scans for stale version strings outside the changelog history, runs the tests and the type checker, and prints a SHA-256 sheet of the files going into a release ([issue #127](https://github.com/jasonhnd/paseo-clear-chat/issues/127), [PR #129](https://github.com/jasonhnd/paseo-clear-chat/pull/129)). The stale version scan reads the previous two releases off the changelog, stops before the changelog history and its compare links, and still accepts the documented Paseo 0.13 references ([issue #143](https://github.com/jasonhnd/paseo-clear-chat/issues/143), [PR #144](https://github.com/jasonhnd/paseo-clear-chat/pull/144)).
- No-model fixtures now cover the background-task lifecycle, a timeline reset and a gap in sequence numbers, late-idle delivery, multi-source concurrency, and idle protection with a refusal ([issues #91 to #95](https://github.com/jasonhnd/paseo-clear-chat/issues/91), [PR #124](https://github.com/jasonhnd/paseo-clear-chat/pull/124), [PR #125](https://github.com/jasonhnd/paseo-clear-chat/pull/125), [PR #126](https://github.com/jasonhnd/paseo-clear-chat/pull/126), [PR #133](https://github.com/jasonhnd/paseo-clear-chat/pull/133), [PR #134](https://github.com/jasonhnd/paseo-clear-chat/pull/134)).
- The stale-version regression derives its expected prefix from the manifest instead of a literal release string, so it keeps working across releases ([issue #103](https://github.com/jasonhnd/paseo-clear-chat/issues/103), [PR #117](https://github.com/jasonhnd/paseo-clear-chat/pull/117)).
- An investigation records how a synthetic Codex history replay without timestamps changes a rendered "Worked for 21s" reply to "Worked for 0s", together with a reproduction test. The display defect itself is fixed in the entry under Fixed ([issue #82](https://github.com/jasonhnd/paseo-clear-chat/issues/82), [PR #132](https://github.com/jasonhnd/paseo-clear-chat/pull/132)).
- The Paseo server package those fixtures need is a development-only dependency; it is not shipped with the plugin.

### Compatibility

- Compatibility with Paseo 0.15.0 was checked at the source level: 0.15.0 removes no export from `@getpaseo/plugin` or `@getpaseo/client` (it adds nine and seven), every one of the 39 exports Clear Chat imports is present with unchanged declarations, and Clear Chat does not use the lifecycle hooks that were renamed in 0.15.0. Host-side acceptance results are recorded separately (see the next point).
- On Paseo 0.15.0 the plugin installs, builds and loads, and its source-level API surface is unchanged; the remaining host-side acceptance items are listed as not verified in the acceptance record, not as passed.

### Known limitations

- **Sending a quoted reply while the assistant is answering.** When you send a quoted reply, Clear Chat first checks whether the assistant is idle. If it is busy, the message is not sent: your draft is kept and Clear Chat asks you to send it later. In a rare case — the assistant starts answering after that check but before your message arrives — the message can still interrupt that answer. A way to insert a message without interrupting was tested; in that test the original answer was cut off, so Clear Chat does not use it.
- The **·CC** provider list is rebuilt from the current provider configuration when Clear Chat starts or reloads, not while it is running; after changing providers, run `paseo plugin reload clear-chat` to update it ([issue #141](https://github.com/jasonhnd/paseo-clear-chat/issues/141)).
- With a directory install, the version shown on the settings page is the version metadata already in that directory, so it can show an older release than the one you installed ([issue #84](https://github.com/jasonhnd/paseo-clear-chat/issues/84), [PR #123](https://github.com/jasonhnd/paseo-clear-chat/pull/123)).

## [0.14.0.4] - 2026-11-01

### Fixed

- The version shown on Paseo’s plugins page and the package version now match the release they belong to, so an installed build can be identified at a glance ([issue #121](https://github.com/jasonhnd/paseo-clear-chat/issues/121)).

## [0.14.0.3] - 2026-10-31

### Fixed

- Clear Chat now notices when two writers that both carry the new identity information record the same conversation. Instead of mixing their records, that conversation is shown with Hermes’s own text ([issue #110](https://github.com/jasonhnd/paseo-clear-chat/issues/110), [PR #114](https://github.com/jasonhnd/paseo-clear-chat/pull/114)). Records written by earlier versions carry no such identity and replay as ordinary history.
- When a message cannot be written to the saved copy, the window no longer ends. Clear Chat reports that message as not sent, and sending it again works once the storage is available.

### Changed

- Repository text no longer uses a personal name: the contributor guidelines and the licence attribution now use the project’s public account handle ([issue #112](https://github.com/jasonhnd/paseo-clear-chat/issues/112), [PR #118](https://github.com/jasonhnd/paseo-clear-chat/pull/118)).

### Known limitations

- **A storage location Clear Chat cannot write to.** Your conversation is not damaged and nothing has been deleted. When Clear Chat cannot read or update its saved copy of a conversation, it shows that conversation with Hermes's own text instead; a location that is read-only and cannot be written to gives the same result. This is a fallback, not a sign that the record was damaged or that data was lost.
- **What “saved” means.** Clear Chat counts a message as saved only after the storage confirms that the whole message was written. When that confirmation does not arrive, the window stays open and Clear Chat reports the message as not sent, so you can send it again. The exact wording shown at that moment has not been verified on a real host yet. Clear Chat does not promise that content is never lost.
- The read-only case was measured on macOS and on a full volume. The equivalent on Linux has not been tested.

### Upgrading

- Update an existing installation with `paseo plugin update clear-chat --ref v0.14.0.3`; review the README before changing versions. Removing a plugin also removes its settings.

## [0.14.0.2] - 2026-10-31

Needs Paseo 0.14.0 or later.

### Added

- The Clear Chat description shows the installed version on Paseo’s plugins page, so you can identify it at a glance ([issue #99](https://github.com/jasonhnd/paseo-clear-chat/issues/99), [PR #100](https://github.com/jasonhnd/paseo-clear-chat/pull/100)).
- Added a pull request template for linking the issue and documenting scope, risks, rollback and verification ([issue #101](https://github.com/jasonhnd/paseo-clear-chat/issues/101), [PR #102](https://github.com/jasonhnd/paseo-clear-chat/pull/102)).

### Changed

- Improved the existing bug and feature report forms; UI reports request redacted visual evidence, and Chinese and Japanese reports remain welcome ([issue #101](https://github.com/jasonhnd/paseo-clear-chat/issues/101), [PR #102](https://github.com/jasonhnd/paseo-clear-chat/pull/102)). Live GitHub form rendering and submission have not been tested.

### Known limitations

- Paseo 0.14.0 displays the default English description in the plugin list even when the app language is changed; translated listing metadata does not change that display.
- Windows and the production desktop client have not been tested for this change. The isolated host check covered an existing Git installation update and one synthetic setting, not a fresh installation or all settings.
- Paseo’s whole-turn folding and text-size settings do not apply to Clear Chat-drawn content; use Clear Chat’s own text-size setting. Find searches loaded messages only; scroll up to load older ones.
- The documented Paseo 0.13 install and switch commands, their effect on settings and switching from a newer release to the older one have not been tested on Paseo 0.13.

### Upgrading

- Update an existing installation with `paseo plugin update clear-chat --ref v0.14.0.2`; review the README before changing versions. Removing a plugin also removes its settings.

## [0.14.0.1] - 2026-10-30

Needs Paseo 0.14.0 or later.

### Changed

- Clear Chat 0.14.0.1 needs Paseo 0.14.0 or later.
- Added public automated checks for dependency installation, TypeScript and the existing tests on pushes to `pre` and `main`, and on pull requests.

## [0.13.2.2] - 2026-10-29

Needs Paseo 0.13.0 or later.

### Fixed

- Prevents a compatibility issue in which certain failed tool calls with no error message could make a **·CC** conversation's history fail to open. Conversations already affected by this issue may still fail to open after upgrading; there is currently no automatic fix for those affected conversations.

## [0.13.2.1] - 2026-10-28

Built and tested on Paseo 0.13.2. Needs Paseo 0.13.0 or later.

### Fixed

- **·CC** agents can now choose a model and a permission mode, like the original Hermes agents. The permission modes appear in the list after you open a **·CC** window for the first time and Paseo refreshes its options (or after you reload); the models do too, unless your Hermes provider settings already list them.

- **·CC** entries now use the Hermes icon.
- Creating a **·CC** agent with a selected model now works when Hermes reports its models through its native interface. If Hermes rejects a model selection, Clear Chat reports the error instead of silently choosing another model.

## [0.13.1.1] - 2026-10-26

Built and tested on Paseo 0.13.1. Needs Paseo 0.13.0 or later.

### Added

- Images pasted into a prompt now also show in the prompt bubble for Hermes agents, with **Enhanced prompt bubble** on. When you create a new agent in Paseo, choose the **·CC** version of your Hermes provider, for example **Hermes·PP·CC**. Clear Chat saves the pasted images in its own folder before it passes your prompt to Hermes, unchanged, and shows an image only when it matches the exact message. After Paseo's background service restarts, your Mac restarts, you upgrade Paseo, or Paseo is killed or crashes while no reply is in progress, the images and your original prompt text are still there.
  - Only prompts sent in a **·CC** agent with this version or later show images. Agents you started before, and their old messages, do not.
  - If the saved record does not match, has been changed, or you used a slash command or a revert such as `/undo`, Clear Chat falls back to Hermes's own text for that conversation and shows no images.
  - Use one conversation from one window at a time. If a second window sends a prompt to the same conversation, both windows fall back to Hermes's own text.
  - The images take up to 2 GB in Clear Chat's own folder; when it is full, the oldest are deleted first.
- New setting **Hermes·CC providers**, on by default, controls whether the **·CC** versions are added. Changes apply after you reload the host. The **·CC** agents you already created stay in the list, but opening one shows "Failed to load agent" until you turn the setting back on and reload; the conversation is not lost, and its text and images are back when you do.

### Changed

- The README now explains pasted images in Hermes agents, and no longer lists Hermes as unsupported.

## [0.13.0.2] - 2026-10-26

### Added

- With **Enhanced prompt bubble** on, images you paste into a prompt now show in the prompt bubble, for Codex and Claude agents. Up to three thumbnails show, with a count for the rest (for Claude, the count can be too low when one message has more than 20 images); tap one to see it full size. Clear Chat finds the images read-only in the agent's own history on the host, and shows nothing rather than a wrong image when it cannot match them. The images are not sent to any other service. Images larger than 1.5 MB or 24 megapixels are not shown. Hermes agents are not supported yet; turn **Enhanced prompt bubble** off to see their pasted images in Paseo's own bubble.

### Changed

- Long conversations stay smoother, especially on slower devices such as phones. Clear Chat no longer reloads the whole conversation each time an agent starts or finishes a turn; it usually reads only what is new. In our test with a long Codex conversation, the pauses long enough to make the screen stutter dropped from six to two per turn.
- The README is rewritten, with new screenshots for phones, iPad and the settings page, and a list of what a plugin cannot do.

## [0.13.0.1] - 2026-10-25

Needs Paseo 0.13.0 or later. If you still use Paseo 0.12, install Clear Chat 0.12.0.1.

### Added

- Clear Chat's own interface text follows the Paseo app language, in English, Simplified Chinese and Japanese.

### Changed

- Clear Chat now needs Paseo 0.13.0 or later.
- The plugin's short description in Settings → Plugins now says what Clear Chat does. It replaces the description inherited from the original project.
- With **Enhanced prompt bubble** on, images pasted into a prompt no longer show in the prompt bubble, because Paseo 0.13 does not pass them to plugins. The images are still sent to the agent. Turn the setting off to see them in Paseo's own bubble.

### Fixed

- When installation fails, the message now includes the last lines of npm's own error output. Long npm output no longer causes a false "could not start" error, and an empty error stream falls back to npm's normal output.
- An image that is referenced more than once now shows every time.
- MCP tool errors are now also recognised when Paseo reports them in its structured MCP result format, so they show once in the conversation, with the full text in the details and in Copy.
- A file name on its own inside quotes, such as "README.md", is no longer turned into a path link.
- Step details no longer open twice when you narrow the window from desktop to phone width.
- Step details keep your reading position when the window is resized or rotated.

### Security

- Updated dependencies. No dependencies with critical known vulnerabilities remain.

## [0.12.0.1] - 2026-10-23

The first release numbered after the Paseo version. It needs Paseo 0.12.0 or later.

### Added

- **Step details.** Click a collapsed step to see its full input and output, the exit code of a shell command and the duration when the agent reports it, with separate copy buttons, in a bottom sheet on phones, a popover on tablets, or a side panel on desktop. A new setting, **When a collapsed step is pressed**, switches back to expanding steps inside the conversation.
- Step details follow the window width (bottom sheet below 744px, popover from 744 to 1023px, side panel from 1024px) and keep the selected step and reading position when the window is resized, an iPad is rotated or Split View is used. Very long output scrolls smoothly.
- Keyboard controls for steps in browsers and the desktop app: Up and Down move between steps, Enter opens details, Escape closes them and returns focus. Native mobile apps keep touch controls.
- Long code blocks in replies and long prompts now fold by the **Fold long output after** setting, with **Show all N lines** and a full-text **Copy**.
- Hover preview on desktop: rest the mouse on a collapsed step to see its summary and result. File reads show up to 6 lines.
- Step menu: right-click or long-press a step for Copy command, Copy path, Copy result and Open in file manager. Items appear only when they apply, and the menu flips near screen edges.
- **Custom accent colour.** Pick a swatch or enter a HEX value. The colour you see is adjusted when needed to keep text contrast at 4.5:1 or higher; the saved value stays exact.
- **Code font** setting: Default (Iosevka), Iosevka, Menlo, Consolas, Fira Code or Cascadia Code.
- **Highlight text.** `==marked text==` highlights text in replies.
- A **Troubleshooting** section in the README.

### Changed

- Clear Chat now needs Paseo 0.12.0 or later.
- Paths in replies open the file in the host's file manager. On phones, tablets and narrow web windows they are copied to the clipboard instead.
- On phone-width screens, titles, status text, icons and padding are smaller, so more steps fit on one screen. Tap targets keep their size.

### Fixed

- Replies now use Clear Chat styling as soon as a conversation opens. Before, tool rows were styled at once but replies kept Paseo's own look until the window was resized.
- Shell steps now show the exit code when Claude, Codex or Hermes reports one, and a failed step keeps its full error text for display and copying.

## [1.0.1] - 2026-10-22

### Fixed

- Tool rows no longer show image previews for image paths that only appear inside text a tool read, such as a README. Tool output now shows an image only when the tool read or wrote that image file itself, or reported that it generated one. Images written in replies work as before.

## [1.0.0] - 2026-10-22

First release under the name Clear Chat.

### Added

- Dedicated cards for all 12 tool kinds that Paseo reports: shell, read, edit, write, search, fetch, web search, subagent, plan, todo, plain text and unknown. No tool call is shown as an empty box.
- Dedicated rows for Hermes tools: `skill_view` shows **Skill: name**, and tools such as `memory`, `tool_call` and `tool_search` show their name with the key argument, for example **memory · add**.
- Finished tool calls fold into one compact row. Click to open or close a row. The choice is remembered across reloads and history. Running, failed and waiting calls open by default.
- Long code and output fold after 15 lines, with **Show all N lines**. Two new settings: **Fold finished steps** and **Fold long output after**.
- Replies sent through a `wrap_up` tool render as a full reply card, with recap, question, lettered options and a **Blocked** alert.
- Images in replies and from tools: Markdown images, generated images, local paths and image URLs, each with a clickable source. An image written in a reply that cannot load shows why, together with its address.
- Clickable links in replies on desktop, web and iOS, including bare URLs and `mailto:` links.
- Failed tool calls show their error message.
- Prompts with pasted images show the image count, such as "3 images attached", even when an image cannot be previewed.
- Past approvals stay in the conversation as short status rows.

### Changed

- Renamed from Beautiful Chat to Clear Chat. The plugin ID is now `clear-chat`.
- Settings move over from Beautiful Chat on first start. The old settings are kept unchanged.

### Fixed

- [#3](https://github.com/ABorakati/beautiful-chat/issues/3): Markdown images in replies now show as images.
- [#4](https://github.com/ABorakati/beautiful-chat/issues/4): Links in replies can now be clicked.
- [#8](https://github.com/ABorakati/beautiful-chat/issues/8): Edits now show a diff when the tool sends only the old and new text.
- [#12](https://github.com/ABorakati/beautiful-chat/issues/12): Generated images now display, and their address can be clicked.
- [#14](https://github.com/ABorakati/beautiful-chat/issues/14): Edits that report only old and new text now get a diff.
- [#17](https://github.com/ABorakati/beautiful-chat/issues/17): Pasted images no longer disappear silently from the prompt bubble.
- [#19](https://github.com/ABorakati/beautiful-chat/issues/19): Failed tool calls now show their error.

Based on Beautiful Chat by ABorakati.

[0.19.1.2]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.19.1.1...v0.19.1.2
[0.19.1.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.18.2.3...v0.19.1.1
[0.18.2.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.18.1.2...v0.18.2.1
[0.18.1.2]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.18.1.1...v0.18.1.2
[0.18.1.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.17.5.2...v0.18.1.1
[0.17.5.2]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.17.5.1...v0.17.5.2
[0.17.5.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.17.4.2...v0.17.5.1
[0.17.4.2]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.17.4.1...v0.17.4.2
[0.17.4.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.17.3.1...v0.17.4.1
[0.17.3.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.17.2.1...v0.17.3.1
[0.17.2.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.17.1.1...v0.17.2.1
[0.17.1.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.16.2.3...v0.17.1.1
[0.16.2.3]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.16.2.2...v0.16.2.3
[0.16.2.2]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.16.2.1...v0.16.2.2
[0.16.2.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.16.1.1...v0.16.2.1
[0.16.1.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.15.4.2...v0.16.1.1
[0.15.4.2]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.15.4.1...v0.15.4.2
[0.15.4.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.15.3.6...v0.15.4.1
[0.15.3.3]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.15.3.2...v0.15.3.3
[0.15.3.2]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.15.3.1...v0.15.3.2
[0.15.3.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.15.2.2...v0.15.3.1
[0.15.2.2]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.15.2.1...v0.15.2.2
[0.15.2.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.15.1.1...v0.15.2.1
[0.15.1.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.15.0.2...v0.15.1.1
[0.15.0.2]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.15.0.1...v0.15.0.2
[0.15.0.1]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.14.0.4...v0.15.0.1
[0.14.0.4]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.14.0.3...v0.14.0.4
[0.14.0.3]: https://github.com/jasonhnd/paseo-clear-chat/compare/v0.14.0.2...v0.14.0.3
[0.14.0.2]: https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.14.0.2
[0.14.0.1]: https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.14.0.1
[0.13.2.2]: https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.13.2.2
[0.13.2.1]: https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.13.2.1
[0.13.1.1]: https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.13.1.1
[0.13.0.2]: https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.13.0.2
[0.13.0.1]: https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.13.0.1
[0.12.0.1]: https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.12.0.1
[1.0.1]: https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v1.0.1
[1.0.0]: https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v1.0.0