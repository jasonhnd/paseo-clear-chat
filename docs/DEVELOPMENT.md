# Developing Clear Chat

[Back to README](../README.md)

Contributor notes. Installing and using Clear Chat is in the [README](../README.md).

Clear Chat is a Paseo plugin for the answer card, **What I said**, the question notification and the sidebar counts. It does not register timeline transformers, timeline renderers, or a provider.

## Requirements

`paseo-plugin.json` requires Paseo `>=0.18.0`. The development dependency is `@getpaseo/plugin` 0.18.2.

## What the entries register

`index.client.tsx` checks for plugin RPC and `addSettingsScreen`, then registers one settings screen (`chat-presentation`) whose title comes from `settings.title` (**Answer card** in English) and, when the host exposes `addComposerPill`, the answer card as a composer pill above the input. It stores unfinished answer drafts in host settings and writes answer progress onto the current composer metadata when that API is present. The card itself is mounted in the pill popover (`client/components/answer-pill-content.tsx`); nothing else mounts it. On load the client seeds `preferences.notificationLanguage` when no value is stored, and it writes the value again when the app language changes or the settings page is opened; a plain connect never overwrites a stored language. `registerUnansweredBadges` adds one workspace-row badge item and one shared count store; the **What I said** sidebar row draws the total from the same store.

`client/components/option-card.tsx` is the card. `client/option-questions.ts` decides which replies are questions. `client/option-session.ts` keeps choices, drafts, and whether a later user message counts as an answer. `client/answer-feed.ts` publishes timeline rows into that session, and the plugin entry calls `startAnswerFeed` for the conversation in front of the user (`history: "tail"`: the pill only needs the newest reply).

The card's main **Send** is enabled only when every question of the reply has an answer; until then it names the first open question. A second, quieter control, **Send answered (n/total)**, appears as soon as at least one question is answered and at least one is still open. It sends only the answered questions (`1A 3C`), leaves the open ones off the message, and shows a strip naming them (`Unanswered: Q2`) so the explanation never enters the message body that the ledger parses. A note's own parentheses are backslash-escaped in the message, so a note cannot close early and form another question's answer; a written answer's block-looking lines are escaped the same way. Both exits share the same five-second undo window; Undo keeps the answers, so the card returns to its n/total state instead of an empty card. A written answer keeps the card's `1I：` block layout in a partial message (`formatPartialAnswers` in `shared/option-questions.ts`). `decisionsFromExchange` pairs answers by question number, so a partial message records one row per answered question and no row for the rest.

A question can also take more than one answer. Wording that asks for it (`select all that apply`, `choose all`, `可多选`, `多选`, `複数選択`, `すべて選んで`, and similar phrases) starts the question with **Multiple** on, and every question carries a small **Multiple** switch so the reader can flip it either way. A negated phrase (`Do not select multiple options`, `不要多选`) is not an instruction to select several. A multiple question draws checkboxes; a letter ticks or unticks its option and does not move to the next question. `choices` keeps a comma run (`A,C`), the message writes `1A,C 2B` (a single answer keeps `2B`), and turning the switch off keeps the first letter in alphabetical order, because ticking sorts the letters, so the card never holds a multi answer its radio layout cannot show. The draft stores explicit on and off values beside the choices, so a keyword question switched off and a plain question switched on both survive a reload; a draft written before the field reads as a single answer unless the question's own wording asks for several. A sent draft restores every letter of its comma run, and a restored written answer is confirmed from the validated draft so the button count, the open-question list and the message all come from the same answers. A blank written draft is not an answer: it is left off that count, the open-question list, the message and the frozen send. A partial message with a written answer also rebuilds from chat alone when its block layout is intact, including a comma run and a note on an ordinary option. The ledger stores each multiple row's `letters` and joins the chosen options' own texts in `optionText` (`letter` stays the first letter for older readers), and the week list, both exports, search, the decision cards and the last-time hint render it as `A, C`. A hand-typed `1A,C 2B`, `1A, C 2B`, `1A\n2B` or `1A, 2B` rebuilds the card. `1A, Cost matters` does not: the ledger keeps A plus the note, and the card stays unselected, matching main. A comma followed by a word is prose, not another letter, including when that word starts with an option letter (`1A, B is better`, `1A,Cs`). Repeated letters in a run (`1A,A`) collapse to one answer. A written answer escapes a block-looking line as the grammar section describes, so the original text round-trips.

Known limits: an older build that reads and rewrites the settings can strip the Multiple field, so downgrade, rescan and re-upgrade is not supported; an instruction after the options decides the default only when it starts with `select`, `choose`, `check`, `tick`, `pick` or one of the CJK phrases above; and the negation check is a fixed word list, so `You cannot select multiple options` can still open Multiple while `Not only can you select multiple options` can stay single. Holding a letter key ticks once; holding an arrow key still moves.

## Answer text grammar

One tokenizer, `shared/answer-text.ts`, reads every answer message. The ledger, the card and the partial-send formatter call it. They do not keep private scanners.

**Token.** A question number is one or two digits, ASCII or full-width, from 1 to 99. Full-width digits (U+FF10–U+FF19) and full-width Latin letters fold to ASCII before the card or the ledger reads them, the same fold main's ledger already uses: `２` is 2 and `Ｂ` is B. A full-width comma stays a full-width comma. An optional gap of spaces or list punctuation may sit between the number and the letter. The letter is one Latin letter, full-width included, folded to A–Z. The letter ends at the next character. If that character is another Latin letter, the token is a word (`1About`, `1A,Cs`) and is not an answer.

**Separators.** Between tokens the ledger keeps main's separators: whitespace (the ideographic space U+3000 included), newlines, and `,，、;；.。:：|/\\-()（）!！?？…`. So `1A\u30002B`, `1A\n2B` and `1A, 2B` are two answers.

**Multiple, hand-typed.** The only multiple form is `number + letter (, letter)+`. The comma is ASCII. After it there is either no space or exactly one U+0020 (not a tab, not U+3000, not two spaces). Each extra letter must be an option that question offers. After every extra letter the next thing is another such comma, the end of the text, whitespace then the end, whitespace then a parenthetical note, or whitespace then the next numbered token. `1A,C`, `1A, C` and `1A,C 2B` are multiple. `1A, B is better`, `1A, B 是更好的选择`, `1A, Cost matters`, `1A,Cs`, `1A,  C` and `1A，C` are not: they stay a single letter plus a note, the way main read them. A repeated letter aborts the run. With no card in reach there is no option list, so a comma run is not multiple.

**Card restore.** The card restores a hand-typed message only when the message is nothing but answer tokens, after the full-width fold above. Main's whitespace split still wins for `1A 2B` and `1A\u30002B`. Two extensions are added: a comma before the next question number (`1A, 2B`, `1A,2B`), and a conservative multiple run. A run must start at a token boundary (the start, a card gap, or the comma before the next question number) and every extra letter must be one that question offers. When no such run is present, main's two shape checks answer unchanged, so `1A, D 2B` stays a shape because of its later `2B` even when Q1 does not offer D. The same fold means `１Ａ ２Ｂ` and `1A,C ２Ｂ` select the answers the ledger records. Main's card matched ASCII only, so a full-width number left it unselected and, because main did not treat that text as an answer shape, did not lock it. A multiple run must name its question: `Ａ,Ｃ` on a one-question card stays unselected, as it did on main, while a bare single letter still selects on a one-question card. Between tokens the folded path accepts only the ledger's whitespace: space, tab, the ideographic space U+3000, and newlines. A nonbreaking space is not one, so `１Ａ\u00A0２Ｂ` stays unselected while the ledger keeps Q1 and the rest as its note. A parenthetical, trailing prose, or other punctuation leaves the card unselected, as main did for `1A, Cost matters` and `1A (note)`. A conservative run is an answer shape only when this tokenizer restores the whole message. Leftover text (`1A,C hello`, `1A,C 2B hello`) is not an answer shape, and a prefix run cannot lock an empty card. A restored run turns the switch on.

**Notes.** Parentheses use main's depth scan. A backslash is an ordinary character, so `1A (C:\temp\) 2B` is Q1 note `C:\temp\` and Q2 B. The formatter escapes a note only when its own parentheses are unbalanced. The reader decodes that form only when the escaped scan closes later than main's scan and re-encoding the decoded note reproduces the wire bytes. A balanced note, backslashes included, is copied verbatim.

**Written blocks.** A marker is a label at the start of the body or after a blank line: optional letter, digits, letter, then `：`. That includes `2C：` and `A3I：`, full-width digits and letters included. The formatter escapes one with an odd run of at least three backslashes, so a legacy single backslash in front of `：` is left alone and still round-trips when the formatter wrote it. Partial sends keep the body bytes: no trim and no newline rewrite. The synthetic letter after option H is I, and a partial header accepts it.

**Single mode and send freeze.** Single mode never emits more than the first letter. Turning Multiple off keeps that letter. A draft that says `multi: false` while holding `A,C` sends `1A`. A late draft cannot lay `false` over a comma answer the reader already has, and cannot lay a comma answer onto a question that is single. The countdown freezes the validated choices only. When the echo arrives, letters the payload dropped (a blank written answer, an unsent C) are not painted back.

**Not recognized.** `1A,Cs`, a comma then a word in any script, a full-width comma, two spaces after a comma, a duplicate letter, a letter outside that question's options, a bare letter inside a sentence, and anything before the first token.

The same page also feeds `client/answer-context.ts`, which keeps the two grey lines the card shows above the question (see below).

`index.server.ts` checks for `registerSettings` and `handle`, copies a Beautiful Chat settings file on first start when Clear Chat has none (`server/settings-migration.ts`), registers the host settings schema in `shared/settings.ts`, registers `agent.open.before` for the read-only project-decisions tool, and starts the question-notification loop. That loop reuses the unanswered-questions scan (`server/unanswered-questions.ts`), sends through `server.notifications.send`, and keeps its identity set in the plugin data directory (`server/question-notification-state.ts`). A turn-end hook schedules one extra scan; child and background agents do not. `stop()` ends the loop and forbids a send from a scan already running. Startup does not delete plugin-data files. The same loop also sends the reminder ladder: one more notification when a reply is still waiting 30 minutes after its first notification, an optional second one after 2 hours, quiet hours in local time, and a per-workspace "No more reminders today". The rules are rule 13 in the shared header.

The settings schema still accepts keys from the old conversation view. The settings page (`client/settings-page.tsx`) renders the answer-card switch, the five-second-undo switch, the what-led-to-the-question switch, the "last time" switch, the project-decisions switch, the answer-receipt switch, the question-notification switch, the 30-minute and 2-hour reminder switches, the quiet-hours fields, the sidebar-count switch, saved replies, the installed version, and **Report a problem**. When `showAnswerCard`, `sendHold`, `showQuestionNotifications`, `showAnswerContext`, `showLastDecision`, `allowProjectDecisionLookup`, `showAnswerReceipt` or `showUnansweredCounts` is absent, the default in `client/preferences.ts` is on. The 30-minute reminder is on unless stored off; the 2-hour reminder is off unless stored on. A stored value wins. Quiet hours need both `HH:MM` fields; an empty or invalid pair turns them off, and the daemon uses its own local clock.

`client/unanswered-badges.ts` is the one shared count source. It asks `history.unanswered` once at client start, once a minute while the plugin is loaded, and once after a turn ends, then maps each row's agent to a workspace from the agent directory. `client/components/unanswered-badges.tsx` renders one `WorkspaceRowBadge` per workspace row (the waiting-conversation count, hidden at zero) and the total in the "What I said" row's `trailing` slot. The "What I said" block subscribes to the same store, so an open page adds no second poll; every reader costs one RPC, and a failed or partial scan keeps the conversations it could not check. See the header comment of `client/unanswered-badges.ts` for the rules and limits.

## The "last time" hint

`decisions.recall` is registered after the calendar RPCs and is additive: a host that refuses it loses only the line under the question. One call carries every question on the card (`project`, `agentId`, the reply instant and the questions); the daemon keeps one copy of the decision archive and a per-project index, both invalidated by the archive's `decisionRevision`, so a card open re-reads the month files only after a decision was written.

The rules live in the header comment of `shared/decision-recall.ts`; read it before changing the match. In short: the project is the agent's `cwd` from the host snapshot (`PluginAgentSnapshot.cwd`), compared exactly, so a git worktree is its own project; the question text is normalized with NFKC, one leading answer number removed, lower-cased, and all punctuation and whitespace removed; at least half of the larger option set must be identical after the same normalization; only answers inside the last 90 days count, the most recent wins, and a decision from this conversation at or after the card's own reply instant is never shown as "last time". A record whose letter matched no option, or that predates these fields, never matches.

Known limits: old records carry no project or question text, so hints start only as answers are recorded; reworded options can push a real repeat below the half-overlap bar; two genuinely different questions that normalize to the same words and share half their options are treated as one. A miss is chosen over a wrong match on purpose. The line shows the earlier date and conversation name as a fact, and the difference line compares option text, not letters. An unreadable ledger or a missing RPC draws no line and reports no error.

## Project decisions tool

`agent.open.before` attaches one read-only agent tool, `clear_chat_project_decisions`, to interactive opens. When it attaches the tool, it returns the full request with only `tools` changed. Any existing `appendSystemPrompt` is passed through unchanged. History opens get no tool, and only the agent calling the tool reads the ledger for this feature.

`server/project-decisions-tool.ts` wraps `shared/project-decisions.ts`, which holds the rules. The project is the agent's `cwd`, compared as an exact string, the same key the "last time" hint uses. A row is showable only when it names this project, is not `unmatched`, and carries a question and an option text. The window is `days` (1–365, default 90), newest first. `limit` (1–50, default 20) caps the count, and `query` matches normalized question or option text. Each line is a date, the question, and the chosen letters with their option text (`A, C: Basic; Team`). If the person wrote their own answer, its body is the chosen option text. The tool never returns a note or the raw message. Fields are flattened to one line and cut at 160 characters, and the whole answer stays within 2048 UTF-8 bytes. When limits hide matches, the last line says how many of the matches are shown. Empty responses distinguish a project with no records, records that cannot be shown, records outside the window, and a query that matches nothing. An unreadable ledger returns `isError`, never an empty list.

The switch is `allowProjectDecisionLookup` (on unless stored off). It keeps showing the confirmed value while a save is pending. The hook reads the saved setting per open, so saving Off reaches the next conversation without a plugin reload. An unreadable settings store leaves the tool off for that open. The tool and the "last time" hint read through one revision-checked ledger copy (`createDecisionLedger`), so one decision write costs one re-read for both.

Known limits: the ledger is filled by a background scan, so an answer sent a moment ago can be missing; records written before the ledger carried a project or question text never appear; two different projects that share one directory are one project; and the tool travels through the host's agent-tool transport, so a host with agent tools or MCP injection turned off never shows it.

## Project structure

```text
clear-chat/
  paseo-plugin.json          # id, description, Paseo requirement, build command
  index.client.tsx           # settings screen, composer pill, notification language
  index.server.ts            # settings registration, first-run copy, notification loop
  server/settings-migration.ts
  server/unanswered-questions.ts   # one latest page per conversation, four read lanes
  server/question-notifications.ts # scan, merge, send, retry budget
  server/question-notification-state.ts
  server/decision-recall.ts        # shared ledger copy; per-project index over the archive
  server/project-decisions-tool.ts # read-only agent tool + its open hook
  shared/question-notifications.ts # rules, identity, text in en / zh-CN / ja
  shared/unanswered-questions.ts
  shared/decision-week.ts    # one local week: grouping, Markdown and CSV
  shared/decision-recall.ts  # question matching for the "last time" hint
  shared/project-decisions.ts # selection, byte budget and text for the agent tool
  client/unanswered-badges.ts       # shared count store, workspace mapping, hooks
  client/components/unanswered-badges.tsx
  shared/settings.ts         # host settings schema
  shared/startup-diagnostics.ts
  client/settings-page.tsx
  client/preferences.ts
  client/components/option-card.tsx
  client/components/last-decision-hint.tsx
  client/components/answer-pill-content.tsx
  client/my-messages-decision-week.ts          # one week of decisions, one day read per day
  client/components/my-messages-decision-week.tsx
  client/option-questions.ts
  client/option-session.ts
  client/answer-receipt.ts  # post-send receipt rules and its one shared timer
  client/answer-feed.ts
  client/answer-context.ts   # asked + turn lines above the card
  client/locales/            # en, zh-CN, ja
  scripts/install.cjs        # npm ci --include=dev --ignore-scripts, then resolve @getpaseo/plugin and zod
```

## Checks

```bash
npm ci
npm test
npx tsc --noEmit
```

Run `npm test` with `PASEO_HOME` pointed at an empty directory so the suite does not read a real host config.

`node scripts/install.cjs` runs `npm ci --include=dev --ignore-scripts` in the checkout, then resolves `@getpaseo/plugin` and `zod`. It does not install a syntax-highlighting package. Dependency failures use a fixed recovery message.

The manifest requirement is enforced by Paseo before plugin code runs. After load, the client checks `rpc` and `addSettingsScreen`. The server checks `registerSettings` and `handle`. The incompatible-host text names those methods. The SDK does not give the contribution a host version, so the plugin does not guess one.

The question-notification rules live in the header comment of `shared/question-notifications.ts`; read that before changing the scan. A reply's identity is its conversation, a hash of the reply text and the host's record of the conversation's last user message — never a page timestamp — so a host replay that rewrites `askedAt` does not make an old reply new. A waiting reply whose conversation has no user message after the first enable is old and is not announced. `server/question-notification-state.ts` stores the set as version 2, written private (0600) through a same-directory temporary file, with the first-enable instant; a version 1 file or one without `installedAt` is treated as absent and logged once. The reminder ladder adds four optional clocks per identity (`notifiedAt`, `waitingSince`, `remindedAt`, `reminded2At`); an entry without `notifiedAt` was written by an earlier release and is never reminded, so an upgrade does not release a burst. The reminder is due 30 minutes after the plugin's own first-send clock (2 hours for the optional second level), not after a page time, and each level is recorded before the host is asked so a restart cannot repeat it. One scan sends at most one reminder, merging every due conversation; the message names the longest wait and opens that conversation.

Quiet hours are `preferences.questionNudgeQuietStart` / `questionNudgeQuietEnd`, local `HH:MM`; a window that starts after it ends crosses midnight. Quiet hours only hold reminders — the first notification is unchanged — and nothing is replayed when the window ends. "No more reminders today" is per workspace and per local day in `preferences.questionNudgeSnoozes`. It lives on each unanswered row in **What I said**, not in the notification's open handler: `client.onNotificationOpen` receives only the event and navigation actions, so it has no surface on which to draw a button. A snooze suppresses reminders in that workspace until local midnight; the first notification is unaffected, so a new waiting question is still announced, while a still-waiting question is reminded once after the day has passed. Known limits: a reminder that the host actually delivered but reported as timed out can be sent again after its 60-second dedup window; a conversation outside one scan's 40-conversation window, unchecked, or without a workspace id gets no reminder until a later read; and a card dismissed with "Not options" before a daemon restart can still be reminded afterwards, because the stored dismissal is keyed by a page instant that the replay rewrites.

## What the card says above the question

`client/answer-context.ts` scans the same timeline page as the reply and keeps one summary per reply. `option-card.tsx` draws two grey lines above the question, and the settings switch `showAnswerContext` (`settings.answerContext`, on unless stored off) hides them. The lines are display only: they never change what Send writes.

- **Asked line.** The last human user row before the reply, classified by `shared/user-message-kind.ts`: envelopes, bracketed automation, `CONTEXT:` headers and the other machine prefixes are skipped, and so is a blank row. Runs of whitespace collapse to one space and the line is cut at 120 code points with an ellipsis. Pressing the line expands the message exactly as typed; pressing again collapses it.
- **Turn line.** Only facts the page proves: the number of `tool_call` rows after that user message, the number of distinct files whose `edit` or `write` detail names a non-empty `filePath`, and the first non-empty line of a `plan` detail. A turn with no tool call has no second line. A turn with tool calls but no recognizable file edit shows no file count. Nothing calls a model or says what a tool achieved.
- **Where a turn starts.** A human user message starts a turn and resets its counters. A machine message neither starts a turn nor resets one. A reply whose turn has no human user message in the page records nothing, and the card shows no context block instead of a count that cannot be checked.
- **Compact layouts.** The composer sheet (`client/components/answer-pill-content.tsx`, `layout.compact`) draws the asked line only, so the question and its options keep their room. The turn line belongs to the wide popover and the inline card.

Known limits: the counts describe one timeline page, so a turn longer than the page is not summarized; a sub-agent's inner actions are not separate `tool_call` rows and are not counted; a tool call whose detail names no file counts as a call but never as a file; the turn line is capped at two lines; an expanded asked message can be as tall as the message itself; and a page that starts mid-turn leaves the card without context rather than guessing.

## Unanswered sidebar counts

The rules and known limits are the header comment of `client/unanswered-badges.ts`; read that before changing a count. In short: the number is waiting conversations, not questions - one conversation counts once however many questions it asks, on the row title, the sidebar total and the workspace badge alike; the source is the same `history.unanswered` answer the "What I said" block already shows, so the seven-day activity window, the latest-reply rule, the not-running rule and the "no human message after it" rule are inherited unchanged. The two client-only exclusions (a card dismissed with "Not options", a card whose send is counting down or in flight) apply to the counts as well.

One store per client serves every workspace row badge, the "What I said" sidebar row, and the "What I said" unanswered block. It scans at start, every `UNANSWERED_BADGE_REFRESH_MS` (60 s), and once after a turn ends; several turn ends inside `UNANSWERED_BADGE_TURN_END_DELAY_MS` share one scan, and a refresh requested while one runs becomes one follow-up. A turn-end scan asks the daemon to re-list the directory, so a reply that just finished is not hidden behind a reused `running` snapshot. A hidden page skips both the interval and the turn-end scan and catches up once when it returns. A failed or partial RPC keeps the last rows and marks them stale; it never shows zero. Rows are mapped to a workspace through the agent directory's `workspaceId`; directory answers are merged, so a short page keeps the mappings already known. The `showUnansweredCounts` setting (default on) hides only the two count surfaces (the workspace row badges and the "What I said" sidebar count). The scan follows whatever still shows it: while the "What I said" unanswered block is mounted it keeps scanning with the switch off; with the switch off and no block mounted the interval scan stops, and turning the switch back on clears the paused count and scans fresh. A visible page re-reads the host settings on each minute tick (`refreshEnhancerPreferences`), so a switch another client wrote reaches the counts without a reload; the real-page check wrote the value from outside and watched for 10 s, and the automated tests cover that once-a-minute re-read and the immediate same-page toggle. A complete answer (`directoryPartial` false) also carries `listedConversations`, and the client drops rows whose conversation is no longer listed (archived, deleted, or outside the seven-day window); a partial directory or an older daemon that sends no list keeps the previous rows. The screen RPC reuses one whole answer for `UNANSWERED_ANSWER_REUSE_MS` (30 s); a call carrying `fresh` always scans.

Known limits: a conversation the RPC could not check is named in `unchecked`; its last known row stays and the snapshot is marked stale, which the **Unanswered questions** list shows while the badge and the total cannot. The workspace badge is a `WorkspaceRowBadge`, which has no press handler in plugin 0.18.2, so it does not open the list (the sidebar row itself does); and a directory page that omits an agent keeps that agent's last known workspace mapping. The 40-conversation cap belongs to the separate question-notification scan, not to this RPC.

## Decision week

The **Only decisions** row on the What I said screen also carries a **This week** switch. It opens the local Monday–Sunday ledger in the day-list column: a week line, the week's decisions grouped by day and then by conversation, and the week's count. The arrows move one week at a time; the next arrow is disabled on the current week, so a future week is never shown, and opening the view always lands on the current week. A row opens its conversation the same way a day's decision card does and keeps that card's own copy control.

`shared/decision-week.ts` holds the rules and both exports. Weeks are computed on local day keys (`YYYY-MM-DD`) with UTC calendar arithmetic, so a boundary is the reader's own Monday midnight whatever the host zone or a daylight-saving change does. The screen supplies "today"; nothing in the module reads a clock. Only days up to today are read. Days run oldest first and a day with no decisions is left out; within a day, conversations are ordered by their earliest decision and each conversation's decisions by time.

The week reads the same `history.day` method the day list already uses, once per day, rather than adding a range RPC. A day whose answer failed is named under the count and the week is not called empty. A host that answers without the `decisions` field shows the same "not available" line the day view uses. When the slow decision sweep still covers one of the week's days, the panel shows the existing "still recording" line.

**Copy as Markdown** writes one `#` week line, one `##` day line, and one `-` item per decision; the week title, day headings, and the "chose", "answered" and "added" words come from the interface language. Line breaks inside an option or note become spaces so an item cannot split. **Copy as CSV** writes the fixed header `date,time,conversation,question,letter,option,note`; a field is quoted when it contains a comma, a double quote or a line break, and its quotes are doubled. Full-width characters such as `，` are ordinary text and are not separators. Both controls use the plugin's `copyText` and the page's existing "Copied" toast; they never write a file.

An empty settled week says nothing has been decided and disables both copy controls.

Known limits: the week is assembled from up to seven day reads, so moving between weeks costs up to seven archive reads; the exports carry only what the day answers returned, so a failed day or a conversation the day read could not reach is missing from the copy while the panel says the list may be short; Markdown flattens line breaks; the CSV header stays in English because the column names are a fixed contract; a decision whose question could not be matched keeps its letter and note and leaves the question and option empty.
## Answer receipt

`client/answer-receipt.ts` keeps one line where the answer button was: `Sent`, `Picked up at HH:MM`, `No new activity for 10 minutes`, or the agent's own `error` / `closed` state. The rules and their known limits live in that file's header comment; read it before changing the receipt. The receipt starts only at `option-session`'s `sent`, uses the saved `sentAt` as its reference, and follows the agent snapshot's `status` and `lastActivityAt` — it never reads the timeline; its display state is not saved, while `sentAt` and the confirmed answer live in the answer draft and rebuild it after a reload. An agent that was already running when the answer left is not counted as a pickup. After a pickup the strip hides ten seconds later; the quiet state stays with `Open conversation` until new activity, the close control, or a newer answer card takes the pill. The composer pin observes the focused conversation and keeps the pill after a send, so the receipt is visible without opening the card; a newer answer card turns the same pill back into the answer button. Every tracked card shares one timer, armed for the earliest quiet or pickup-hide deadline. `Open conversation` focuses the conversation's composer through `useComposers`. With the answer-receipt switch off, a sent card leaves no button, as before. The receipt is not in the chat transcript.


## Version files

`package.json`, the root `version` fields in `package-lock.json`, and the `vX.Y.Z.W · ` prefix of `paseo-plugin.json` `description` must match. `node scripts/bump-version.cjs <version>` updates those three and prints document lines that still name the old version. It does not rewrite the documents. `npm run manifest:version` rewrites only the manifest description prefix from `package.json`.

## Languages

User-facing strings live in `client/locales/en.json`, `zh-CN.json`, and `ja.json`. The notification's title and body are templates in `shared/question-notifications.ts`, keyed by `en`, `zh-CN` and `ja`; they are not locale files because the daemon, not the client, formats them. The plugin list has no translated description field; it shows the English manifest description.
