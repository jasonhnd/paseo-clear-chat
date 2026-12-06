# Developing Clear Chat

[Back to README](../README.md)

Contributor notes. Installing and using Clear Chat is in the [README](../README.md).

Clear Chat is a Paseo plugin for the answer card, **What I said**, the **Answer queue**, question notifications and sidebar counts. It does not register timeline transformers, timeline renderers, or a provider.

## Requirements

`paseo-plugin.json` requires Paseo `>=0.18.0`. The development dependency is `@getpaseo/plugin` 0.19.1.

## What the entries register

`index.client.tsx` checks for plugin RPC and `addSettingsScreen`, then registers one settings screen (`chat-presentation`) whose title comes from `settings.title` (**Answer card** in English) and, when the host exposes `addComposerPill`, the answer card as a composer pill above the input. It stores unfinished answer drafts in host settings and writes answer progress onto the current composer metadata when that API is present. The pill popover (`client/components/answer-pill-content.tsx`) and the Answer queue each mount the card. On load the client seeds `preferences.notificationLanguage` when no value is stored, and it writes the value again when the app language changes or the settings page is opened; a plain connect never overwrites a stored language. `registerUnansweredBadges` adds one workspace-row badge item and one shared count store; the **What I said** sidebar row draws the total from the same store.

`client/components/option-card.tsx` is the card. `client/option-questions.ts` decides which replies are questions. `client/option-session.ts` keeps choices, drafts, and whether a later user message counts as an answer. `client/answer-feed.ts` publishes timeline rows into that session, and the plugin entry calls `startAnswerFeed` for the conversation in front of the user (`history: "tail"`: the pill only needs the newest reply).

Question navigation uses the same stepper in the card and Answer queue. Up to three questions show their numbered labels and the current position. Longer cards show Previous, position, and Next. Pressing the position opens a host dialog with all the question labels. The labels wrap and never scroll sideways. The position counts questions in display order, while the labels keep the numbers used in answers. Left and Right move between questions when the stepper has keyboard focus. Moving to a question does not answer it.

The card's main **Send** is enabled only when every question of the reply has an answer; until then it names the first open question. A second, quieter control, **Send answered (n/total)**, appears as soon as at least one question is answered and at least one is still open. It sends only the answered questions (`1A 3C`), leaves the open ones off the message, and shows a one-line strip naming them (`Not answered: Q2`, or a count when the folded open questions would take more than two pieces) on its own full-width row above the action row, so the strip never truncates at a narrow width or a larger text scale and the explanation never enters the message body that the ledger parses. A note's own parentheses are backslash-escaped in the message, so a note cannot close early and form another question's answer; a written answer's block-looking lines are escaped the same way. Both exits share the same five-second undo window when **Hold sends for 5 seconds so you can undo** is on; Undo keeps the answers, so the card returns to its n/total state instead of an empty card. A written answer keeps the card's `1I：` block layout in a partial message (`formatPartialAnswers` in `shared/option-questions.ts`). `decisionsFromExchange` pairs answers by question number, so a partial message records one row per answered question and no row for the rest. Before either action the footer names the message it carries: **Sending: Q1 A Server · Q2 B Osaka** for the whole card, **Send answered: …** for the partial action, each using its own label when both are available, and the unanswered note then names the partial action. The line is clamped to two lines (one per action when both are shown); pressing it expands into a capped scroller that keeps a written answer's line breaks, indentation and repeated spaces, while Send, Undo and Send now stay outside it. A countdown and an in-flight send render the segments frozen with the message; a restored send without that stored snapshot shows no review rather than the live draft.

A question can also take more than one answer. Wording that asks for it (`select all that apply`, `choose all`, `可多选`, `多选`, `複数選択`, `すべて選んで`, and similar phrases) starts the question with **Multiple** on, and every question carries a small **Multiple** switch so the reader can flip it either way. A negated phrase (`Do not select multiple options`, `不要多选`) is not an instruction to select several. A multiple question draws checkboxes; a letter ticks or unticks its option and does not move to the next question. `choices` keeps a comma run (`A,C`), the message writes `1A,C 2B` (a single answer keeps `2B`), and turning the switch off keeps the first letter in alphabetical order, because ticking sorts the letters, so the card never holds a multi answer its radio layout cannot show. The draft stores explicit on and off values beside the choices, so a keyword question switched off and a plain question switched on both survive a reload; a draft written before the field reads as a single answer unless the question's own wording asks for several. An unfinished draft uses the same choice-and-mode rule on write and restore. New local choices and explicit clears win, while untouched saved answers fill empty questions. A switch edit keeps a saved single answer. Turning Multiple off keeps the first letter of a visible run but rejects an unseen saved run, and a new local run keeps its local Multiple mode even when the saved switch says off. A sent draft restores every letter of its comma run, and a restored written answer is confirmed from the validated draft so the button count, the open-question list and the message all come from the same answers. A blank written draft is not an answer: it is left off that count, the open-question list, the message and the frozen send. A partial message with a written answer also rebuilds from chat alone when its block layout is intact, including a comma run and a note on an ordinary option. The ledger stores each multiple row's `letters` and joins the chosen options' own texts in `optionText` (`letter` stays the first letter for older readers), and the week list, both exports, search, the decision cards and the last-time hint render it as `A, C`. A hand-typed `1A,C 2B`, `1A, C 2B`, `1A\n2B` or `1A, 2B` rebuilds the card. `1A, Cost matters` does not: the ledger keeps A plus the note, and the card stays unselected, matching main. A comma followed by a word is prose, not another letter, including when that word starts with an option letter (`1A, B is better`, `1A,Cs`). A repeated letter aborts the run: `1A,A` selects nothing, and the ledger keeps A with `A` as its note. A written answer escapes a block-looking line as the grammar section describes, so the original text round-trips.

A queued save reads before merging. If a failed save invalidates the settings cache, the next save can merge with a fresh host revision instead. If the store cannot answer, retries stop without a blind write. An ordinary follow-up keeps unsaved answers on the card instead of treating a missing draft as Ended, and a later timeline event can retry the save when storage recovers. Continue applies the verified merged answers before unlocking the card.

Known limits: an older build that reads and rewrites the settings can strip the Multiple field, so downgrade, rescan and re-upgrade is not supported; an instruction after the options decides the default only when it starts with `select`, `choose`, `check`, `tick`, `pick` or one of the CJK phrases above; and the negation check is a fixed word list, so `You cannot select multiple options` can still open Multiple while `Not only can you select multiple options` can stay single. Holding a letter key ticks once; holding an arrow key still moves.

## Inline Markdown on the answer card

The ordinary card, dock, and Answer queue share one inline text renderer. It renders bold, italics, selectable monospace code, and links without adding block spacing. Links use the plugin's existing external opener and do not choose an answer. Long inline spans wrap at the card width.

Closed fences in the stem or attached to an option render as separate blocks. The option row keeps its accessible name, including its code. Two or more consecutive pipe rows in the stem render as a plain-text table block. Blocks use regular-weight monospace, respect the text-size setting, scroll sideways without wrapping, and scroll vertically after about eight lines. Code lines starting with `+` or `-` use theme diff colors. These blocks are display only. They do not change the parsed question set, the answer message, or the decision ledger.

Question titles in Answer queue rows and in the unanswered, decision, and decision search rows in **What I said** use the card's plain-text Markdown output, keeping link labels and code text without formatting. The unanswered row's copy fallback uses the full plain title, while stored titles, search matching, and highlighted snippets stay unchanged.

## Options after H

When an option-like line labeled I–Z follows H in the same question, the parser keeps its letter in `extraLetters` rather than adding the line to H's text, even across a blank line. The card lists those letters and points to **Other** or the conversation. The usual reply hint or recommendation is still required. Buttons and the decision ledger still match only A–H as offered options, and Other keeps its existing shortcut and message format.

## Text size and command center

The settings page writes `preferences.textScale` through the selected host's settings store. Small, Default, Large, and Extra large update open plugin surfaces immediately. Text and line heights use the theme scale. Touch and calendar grid minimums stay independent of it. On compact layouts, the calendar's monthly conversation ranking wraps when text is larger than Default.

The global **Answer queue** command is registered only when the host supports both command center items and screens. It opens the same screen as the **What I said** entry, without a count or a notification target. The title follows the interface language and all three languages are searchable regardless of that choice.

## Choice pace, send errors, and the first-card intro

Mouse and touch choices stay on the current question. **Next question** moves to the next unanswered question, wrapping if needed, and the stepper still goes to a specific question. Keyboard choices still advance on a first single answer. Edits and Multiple choices do not advance automatically.

Send failures keep the draft. The main message distinguishes a connection failure before sending, a closed conversation, and other failures. When a send may have reached the host but confirmation was lost, the card uses the existing unconfirmed wording. The raw reason is shown only in collapsed-by-default **Details**. Agent receipt failures are unchanged.

The intro below the header follows the Undo setting and does not appear in the Answer queue or in a conversation with recorded decisions. **Got it** and the first completed card send save `preferences.cardIntroSeen` in host settings.

## Taking an answer back

The current question offers **Unanswer this question** beside **Multiple** once it holds a tick or a confirmed written answer; a multiple question says **Clear this question**. One press empties only that question: its letters, its confirmed written answer and its note go, the Multiple switch stays as it was, and focus returns to the first option. No other question changes, the card stays open, nothing is sent, and no confirmation is asked, so choosing again restores the answer. A written answer's text stays in the closed Other field as an unconfirmed draft. The control is not drawn on a read-only card, during the five-second countdown, while a send is in flight or queued, or after the card was sent.

## Draft save warnings

The card shows a fixed warning while the preferences store reports an error and removes it after a successful settings read or write. Details stay in Settings. The warning does not change Send availability or send-error wording.

If the card cannot decode a saved draft, it asks the reader to choose again without restoring any choices from that draft. A new answer or a successful rewrite clears the warning. Missing drafts and valid drafts do not show it.

## Composer answer panel

The web panel focuses the recommended option on open, or the first option if there is no recommendation. A read-only card or a card with a send in progress or on hold does not take option focus.

The narrow web sheet scrolls the question body and keeps Send, Send answered, and Undo outside that scroll. Its height cap follows the window height with room for the host sheet's controls. The Other field grows to about six lines at the selected text size.

Saved replies still insert at the conversation composer's cursor. In the floating panel, the insert closes the panel and reveals the draft without sending it or changing the card's answers.

**Not options** asks first: the first press replaces the **Not options** button in the question-number row with **Yes, close** and **Cancel** in place. In the dock, the queue, the timeline or a wide popover, Escape or **Cancel** returns to the same card, question, choice and draft; only **Yes, close** dismisses it. A newer reply from the conversation, or a replaced question set, drops a pending confirmation before it can close anything.

In the floating panel the host's menu overlay handles Escape before the plugin sees it and closes the whole panel, so the confirmation goes away with the panel; the card itself is not dismissed. Reopen the panel to see the same card again.

Answered cards keep full opacity and show **Answered · read-only** without Send. Their choice rows expose the same letter and plain-text name as before sending, with the saved selection state and no row press handler. The muted text token keeps the host color if it reaches 4.5:1 on all composited answer-card surfaces, including the web-only read-only body layer, native and web rows, and each follow-up card fill, including the light ended card. Otherwise it uses the accent search to blend toward the host foreground or, if that cannot pass, toward black or white. Popover scroll fades use the measured backdrop when available and the host base surface otherwise.

## Newer questions in the composer panel

The composer pill's label still tracks the newest available card. Opening the panel keeps that card in view. If a newer one becomes available, **A newer question is waiting · Show it** switches to the latest card without clearing the earlier draft. An ended card still uses its read-only presentation. A successful send closes the panel when another card is available, and reopening starts with the newest card; **Not options** asks once (see above), and after **Yes, close** the panel closes when another card is available, too. On a host that cannot queue messages, an editable card is still hidden while the agent runs; on a host that can, see “Queueing an answer during a running turn” below.

## Following up on a sent answer

The composer pill still opens the last card after a confirmed send, even when its receipt is hidden. Before the next question, **Add a note** opens a one-line field and **Change answer** reopens the choices. Each uses a separate Send press and the five-second Undo window. Undo or a confirmed host withdrawal restores the follow-up editor. Closed or archived conversations and cards with a newer question no longer offer these actions.

Both actions send new messages. A note does not enter the decision ledger. A change carries a new message ID that links to the original question, so the next ledger scan can append the change without replacing the earlier rows. If the scan cannot reach the exact reply within its budget, it does not substitute another question. Follow-up editors and their countdowns live only in the current client. A reload leaves the saved original answer intact and does not resume a follow-up countdown or queue watch.

## Docked answer card

On a wide web layout with workspace split support, **Dock to the side** moves the popover card into an agent tab beside the conversation. The card shares the same session, timeline feed and sender with the composer pill. The host owns the pane width and the close button. The card uses up to 420 px of that width and keeps the send controls outside the scrolling question body.

Opt-in belongs to the conversation on the current client and lasts until reload. Closing the tab returns the current card to the pill without losing its draft or reopening that card. A later card docks when its conversation is in focus and the host reports a wide layout, unless the popover is already showing a card. A card first offered on a compact layout or while the popover is keeping a card stays in the pill. A sent, dismissed or replaced card closes its tab, leaving the usual composer behavior, including the receipt when enabled. A tab restored by the host without an active dock is closed when its layout becomes available. The close is retried for up to ten seconds, and stopping the plugin cancels pending retries. Hosts without the layout API keep the popover or sheet. If the workspace layout was unavailable when the popover opened, reopening it retries layout discovery.

On web, opening the dock gives keyboard focus to the recommended option, or the first option if none is recommended. If an input or composer has focus when the dock opens or before the focus handoff, that opening skips autofocus. Redrawing or remounting the still-open dock does not take focus again.

## Answer text grammar

One tokenizer, `shared/answer-text.ts`, reads every answer message. The ledger, the card and the partial-send formatter call it. They do not keep private scanners.

**Token.** A question number is one or two digits, ASCII or full-width, from 1 to 99. Full-width digits (U+FF10–U+FF19) and full-width Latin letters fold to ASCII before the card or the ledger reads them, the same fold main's ledger already uses: `２` is 2 and `Ｂ` is B. A full-width comma stays a full-width comma. An optional gap of spaces or list punctuation may sit between the number and the letter. The letter is one Latin letter, full-width included, folded to A–Z. The letter ends at the next character. If that character is another Latin letter, the token is a word (`1About`, `1A,Cs`) and is not an answer.

**Separators.** Between tokens the ledger keeps main's separators: whitespace (the ideographic space U+3000 included), newlines, and `,，、;；.。:：|/\\-()（）!！?？…`. So `1A\u30002B`, `1A\n2B` and `1A, 2B` are two answers.

**Multiple, hand-typed.** The only multiple form is `number + letter (, letter)+`. The comma is ASCII. After it there is either no space or exactly one U+0020 (not a tab, not U+3000, not two spaces). Each extra letter must be an option that question offers. After every extra letter the next thing is another such comma, the end of the text, whitespace then the end, whitespace then a parenthetical note, or whitespace then the next numbered token. `1A,C`, `1A, C` and `1A,C 2B` are multiple. `1A, B is better`, `1A, B 是更好的选择`, `1A, Cost matters`, `1A,Cs`, `1A,  C` and `1A，C` are not: they stay a single letter plus a note, the way main read them. A repeated letter aborts the run. With no card in reach there is no option list, so a comma run is not multiple.

**Card restore.** The card restores a hand-typed message only when the message is nothing but answer tokens, after the full-width fold above. Main's whitespace split still wins for `1A 2B` and `1A\u30002B`. Two extensions are added: a comma before the next question number (`1A, 2B`, `1A,2B`), and a conservative multiple run. A run must start at a token boundary (the start, a card gap, or the comma before the next question number) and every extra letter must be one that question offers. When no such run is present, main's two shape checks answer unchanged, so `1A, D 2B` stays a shape because of its later `2B` even when Q1 does not offer D. The same fold means `１Ａ ２Ｂ` and `1A,C ２Ｂ` select the answers the ledger records. Main's card matched ASCII only, so a full-width number left it unselected and, because main did not treat that text as an answer shape, did not lock it. A multiple run must name its question: `Ａ,Ｃ` on a one-question card stays unselected, as it did on main, while a bare single letter still selects on a one-question card. Between tokens the folded path accepts only the ledger's whitespace: space, tab, the ideographic space U+3000, and newlines. A nonbreaking space is not one, so `１Ａ\u00A0２Ｂ` stays unselected while the ledger keeps Q1 and the rest as its note. A parenthetical, trailing prose, or other punctuation leaves the card unselected, as main did for `1A, Cost matters` and `1A (note)`. A conservative run is an answer shape only when this tokenizer restores the whole message. Leftover text (`1A,C hello`, `1A,C 2B hello`) is not an answer shape, and a prefix run cannot lock an empty card. A restored run turns the switch on.

**Notes.** Parentheses use main's depth scan. A backslash is an ordinary character, so `1A (C:\temp\) 2B` is Q1 note `C:\temp\` and Q2 B. The formatter escapes a note only when its own parentheses are unbalanced. The reader decodes that form only when the escaped scan closes later than main's scan and re-encoding the decoded note reproduces the wire bytes. A balanced note, backslashes included, is copied verbatim.

**Written blocks.** A marker is a label at the start of the body or after a blank line: optional letter, digits, letter, then `：`. That includes `2C：` and `A3I：`, full-width digits and letters included. The formatter escapes one with an odd run of at least three backslashes, so a legacy single backslash in front of `：` is left alone and still round-trips when the formatter wrote it. Partial sends keep the body bytes: no trim and no newline rewrite. The synthetic letter after option H is I, and a partial header accepts it.

**Single mode and send freeze.** Single mode never emits more than the first letter. Turning Multiple off keeps that letter. A switch edit is not a choice edit: a draft saved before the reader turned Multiple on still gives its single letter back under the new mode, while a draft that holds a run cannot paint the run or the old switch state after the reader turned the switch off. A draft that says `multi: false` while holding `A,C` sends `1A`. A late draft cannot lay `false` over a comma answer the reader already has, and cannot lay a comma answer onto a question that is single. The countdown freezes the validated choices only. When the echo arrives, letters the payload dropped (a blank written answer, an unsent C) are not painted back.

**Not recognized.** `1A,Cs`, a comma then a word in any script, a full-width comma, two spaces after a comma, a duplicate letter, a letter outside that question's options, a bare letter inside a sentence, and anything before the first token.

The same page also feeds `client/answer-context.ts`, which keeps the two grey lines the card shows above the question (see below).

`index.server.ts` checks for `registerSettings` and `handle`, copies a Beautiful Chat settings file on first start when Clear Chat has none (`server/settings-migration.ts`), registers the host settings schema in `shared/settings.ts`, registers `agent.open.before` for the read-only project-decisions tool, and starts the question-notification loop. That loop reuses the unanswered-questions scan (`server/unanswered-questions.ts`), sends through `server.notifications.send`, and keeps its identity set in the plugin data directory (`server/question-notification-state.ts`). A foreground turn end, including a child's, can schedule one extra scan. Background turns cannot. `stop()` ends the loop and forbids a send from a scan already running. Startup does not delete plugin-data files. The same loop also sends the reminder ladder: one more notification when a reply is still waiting 30 minutes after its first notification, an optional second one after 2 hours, quiet hours in local time, and a per-workspace "No more reminders today". The rules are rule 13 in the shared header.

The settings schema still accepts keys from the old conversation view. The settings page (`client/settings-page.tsx`) renders the answer-card switch, the five-second-undo switch, the what-led-to-the-question switch, the "last time" switch, the project-decisions switch, the answer-receipt switch, the question-notification switch, the 30-minute and 2-hour reminder switches, the quiet-hours fields, the sidebar-count switch, saved replies, the installed version, and **Report a problem**. When `showAnswerCard`, `sendHold`, `showQuestionNotifications`, `showAnswerContext`, `showLastDecision`, `allowProjectDecisionLookup`, `showAnswerReceipt` or `showUnansweredCounts` is absent, the default in `client/preferences.ts` is on. The 30-minute reminder is on unless stored off; the 2-hour reminder is off unless stored on. A stored value wins. Quiet hours need both `HH:MM` fields; an empty or invalid pair turns them off, and the daemon uses its own local clock.

`client/unanswered-badges.ts` is the one shared count source. It asks `history.unanswered` once at client start, once a minute while the plugin is loaded, and once after a turn ends, then maps each row's agent to a workspace from the agent directory. `client/components/unanswered-badges.tsx` renders one `WorkspaceRowBadge` per workspace row (the waiting-conversation count, hidden at zero) and the total in the "What I said" row's `trailing` slot. The "What I said" block subscribes to the same store, so an open page adds no second poll; every reader costs one RPC, and a failed or partial scan keeps the conversations it could not check. See the header comment of `client/unanswered-badges.ts` for the rules and limits.

## The "last time" hint

`decisions.recall` is registered after the calendar RPCs and is additive: a host that refuses it loses only the line under the question. One call carries every question on the card (`project`, `agentId`, the reply instant and the questions); the daemon keeps one copy of the decision archive and a per-project index, both invalidated by the archive's `decisionRevision`, so a card open re-reads the month files only after a decision was written.

The rules live in the header comment of `shared/decision-recall.ts`; read it before changing the match. In short: the project is the agent's `cwd` from the host snapshot (`PluginAgentSnapshot.cwd`), compared exactly, so a git worktree is its own project; the question text is normalized with NFKC, one leading answer number removed, lower-cased, and all punctuation and whitespace removed; at least half of the larger option set must be identical after the same normalization; only answers inside the last 90 days count, the most recent wins, and a decision from this conversation at or after the card's own reply instant is never shown as "last time". A record whose letter matched no option, or that predates these fields, never matches.

On the ordinary card and in the Answer queue, **Use last time's …** names the earlier letters and selects their current equivalents by normalized option text. Every earlier choice must map to a distinct, unambiguous current option. A match can still show the hint without a reuse button. The button is hidden when the card is not editable or the question already has an answer. Reuse changes only this question, turns on Multiple when necessary, and does not copy notes or send anything. The regular Send action and its Undo setting still apply.

Known limits: old records carry no project or question text, so hints start only as answers are recorded; reworded options can push a real repeat below the half-overlap bar; two genuinely different questions that normalize to the same words and share half their options are treated as one. A miss is chosen over a wrong match on purpose. The line shows the earlier date and conversation name as a fact, and the difference line compares option text, not letters. An unreadable ledger or a missing RPC draws no line and reports no error.

## Pinned option

An editable card offers **Pin this option** below a selected option with at least 12 characters after trimming. The plugin stores one full parsed option text in the host's `preferences.pinnedOptionText`. Pinning another option replaces it. **Unpin option** is available on an editable matching card and in plugin settings.

Each question compares its option text with the pin using `normalizeRecallText`. The question title, project, and decision history do not enter this comparison. If more than one letter matches, the hint offers each unselected letter separately. Pressing one changes only that question's draft and never sends or queues an answer. The pin hint and the **Last time** hint stay separate and can both appear.

## Titles only for long options

An option's first line is its title; the rest of that first block and every following Markdown block are its explanation. When any option on the current question has an explanation, the tab row carries a **Titles only** switch. It starts off, so an ordinary card looks exactly as before.

Turning it on keeps each option's title, letter, tick, Recommended badge and Multiple checkbox, and hides only the explanation. Every option that has one keeps a **Show details** / **Hide details** button directly below its row and outside the row's Pressable, so revealing text never chooses the option and never sends. One reveal opens one option. The accessible name (`optionLabel`) and the card's plain-text option text still carry the whole option while it is folded, so screen readers and copied labels lose nothing.

The switch belongs to the open card: another question on the same card keeps it, while another reply, another timestamp or a replacement reply parsed for the same timestamp starts expanded again. A reveal belongs to one visit of one question, so leaving the question hides it. The switch is not a setting and is not shared between the dock, the panel and the Answer queue.

In the compact sheet and the Answer queue the switch and the reveals scroll with the card body, and the body keeps the pressed control at the same offset instead of jumping to the top. In the popover and the dock the switch sits above the scrolling body, whose scroll position is left alone. Folding only removes height; Send stays outside the scrolling body in every container.

## Project decisions tool

`agent.open.before` attaches one read-only agent tool, `clear_chat_project_decisions`, to interactive opens. When it attaches the tool, it returns the full request with only `tools` changed. Any existing `appendSystemPrompt` is passed through unchanged. History opens get no tool, and only the agent calling the tool reads the ledger for this feature.

`server/project-decisions-tool.ts` wraps `shared/project-decisions.ts`, which holds the rules. The project is the agent's `cwd`, compared as an exact string, the same key the "last time" hint uses. A row is showable only when it names this project, is not `unmatched`, and carries a question and an option text. The window is `days` (1–365, default 90), newest first. `limit` (1–50, default 20) caps the count, and `query` matches normalized question or option text. Each line is a date, the question, and the chosen letters with their option text (`A, C: Basic; Team`). If the person wrote their own answer, its body is the chosen option text. The tool never returns a note or the raw message. Fields are flattened to one line and cut at 160 characters, and the whole answer stays within 2048 UTF-8 bytes. When limits hide matches, the last line says how many of the matches are shown. Empty responses distinguish a project with no records, records that cannot be shown, records outside the window, and a query that matches nothing. An unreadable ledger returns `isError`, never an empty list.

The switch is `allowProjectDecisionLookup` (on unless stored off). It keeps showing the confirmed value while a save is pending. The hook reads the saved setting per open, so saving Off reaches the next conversation without a plugin reload. An unreadable settings store leaves the tool off for that open. The tool and the "last time" hint share one ledger instance (`createDecisionLedger`), and every daemon reader goes through the revision-checked read in `server/decision-ledger-reader.ts`, so one decision write costs one re-read for all of them.

Known limits: the ledger is filled by a background scan, so an answer sent a moment ago can be missing; records written before the ledger carried a project or question text never appear; two different projects that share one directory are one project; and the tool travels through the host's agent-tool transport, so a host with agent tools or MCP injection turned off never shows it.

## Decisions in this conversation

`decisions.for-agent` reads the same archived snapshot as `decisions.recall` without scanning a timeline or writing a file. Paseo's SDK requires lowercase RPC names. The lookup filters by exact conversation ID and returns at most the newest 50 eligible rows. It skips unresolved bare letters with question number zero before applying the limit. An answer that names a question still counts when its original card is unavailable. The archive treats a stored record without a conversation ID as a shard error. Any month read error suppresses the entire line because a partial list could be mistaken for the whole history. A card reads on open and on new conversation activity. Newly answered questions are available once the existing archive runs have recorded them.

The context area gets one line for up to three short choices and a count of the rest. Pressing it opens a host modal with a scrolling list of dates, questions and choices, without taking space from the question body. On a compact layout the line grows to the host's 44-point touch height. If the line disappears, the list closes and stops blocking answer shortcuts. The line belongs to the context area, so turning the context switch off hides it. No rows or an unavailable RPC leave the card unchanged.

The filter above the list checks for a substring in each loaded decision's question or chosen option text using `normalizeRecallText`. A query needs two characters after trimming and after normalization. The filter starts empty each time the list opens and does not make a new request or change how the "last time" hint matches. Decision rows remain display only.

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
  server/decision-ledger-reader.ts # one revision-checked ledger read shared by every reader
  server/decision-recall.ts        # per-project index over that read for the hint
  server/decisions-for-agent.ts    # this conversation's decisions for the card line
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

The question-notification rules live in the header comment of `shared/question-notifications.ts`; read that before changing the scan. A reply's identity is its conversation, a hash of the reply text and the host's record of the conversation's last user message — never a page timestamp — so a host replay that rewrites `askedAt` does not make an old reply new. A waiting reply whose conversation has no user message after the first enable is old and is not announced, except for a foreground child created after first enable with no user message yet. `server/question-notification-state.ts` stores the set as version 2, written private (0600) through a same-directory temporary file, with the first-enable instant; a version 1 file or one without `installedAt` is treated as absent and logged once. The reminder ladder adds four optional clocks per identity (`notifiedAt`, `waitingSince`, `remindedAt`, `reminded2At`); an entry without `notifiedAt` was written by an earlier release and is never reminded, so an upgrade does not release a burst. The reminder is due 30 minutes after the plugin's own first-send clock (2 hours for the optional second level), not after a page time, and each level is recorded before the host is asked so a restart cannot repeat it. One scan sends at most one reminder, merging every due conversation; the message names the longest wait and opens the Answer queue with that conversation named above the list and its row in bold.

Quiet hours are `preferences.questionNudgeQuietStart` / `questionNudgeQuietEnd`, local `HH:MM`; a window that starts after it ends crosses midnight. Quiet hours only hold reminders — the first notification is unchanged — and nothing is replayed when the window ends. "No more reminders today" is per workspace and per local day in `preferences.questionNudgeSnoozes`. It lives on each unanswered row in **What I said**, not in the notification's open handler: `client.onNotificationOpen` receives only the event and navigation actions, so it has no surface on which to draw a button. A snooze suppresses reminders in that workspace until local midnight; the first notification is unaffected, so a new waiting question is still announced, while a still-waiting question is reminded once after the day has passed. Known limits: a reminder that the host actually delivered but reported as timed out can be sent again after its 60-second dedup window; a conversation outside one scan's 40-conversation window, unchecked, or without a workspace id gets no reminder until a later read; and a card dismissed with "Not options" before a daemon restart can still be reminded afterwards, because the stored dismissal is keyed by a page instant that the replay rewrites.

The first alert and both reminder levels show up to three lettered choices from the first question of the conversation the tap opens. The scanner uses the existing card parser and keeps only short, single-line excerpts in its in-memory cache. Later choices are dropped first if the body would exceed 480 UTF-16 units. The existing question-title cap still applies. Excerpts do not enter the notification state file, the unanswered RPC projection, or notification-send logs.

## What the card says above the question

`client/answer-context.ts` scans the same timeline page as the reply and keeps one summary per reply. `option-card.tsx` draws two grey lines above the question, and the settings switch `showAnswerContext` (`settings.answerContext`, on unless stored off) hides them. The lines are display only: they never change what Send writes.

- **Asked line.** The last human user row before the reply, classified by `shared/user-message-kind.ts`: envelopes, bracketed automation, `CONTEXT:` headers and the other machine prefixes are skipped, and so is a blank row. Runs of whitespace collapse to one space and the line is cut at 120 code points with an ellipsis. Pressing the line expands the message exactly as typed; pressing again collapses it.
- **Turn line.** Only facts the page proves: the number of `tool_call` rows after that user message, the number of distinct files whose `edit` or `write` detail names a non-empty `filePath`, and the first non-empty line of a `plan` detail. A turn with no tool call has no second line. A turn with tool calls but no recognizable file edit shows no file count. Nothing calls a model or says what a tool achieved.
- **Where a turn starts.** A human user message starts a turn and resets its counters. A machine message neither starts a turn nor resets one. A reply whose turn has no human user message in the page records nothing, and the card shows no context block instead of a count that cannot be checked.
- **Compact layouts.** The composer sheet (`client/components/answer-pill-content.tsx`, `layout.compact`) draws the asked line only, so the question and its options keep their room. The turn line belongs to the wide popover and the inline card.

Known limits: the counts describe one timeline page, so a turn longer than the page is not summarized; a sub-agent's inner actions are not separate `tool_call` rows and are not counted; a tool call whose detail names no file counts as a call but never as a file; the turn line is capped at two lines; an expanded asked message can be as tall as the message itself; and a page that starts mid-turn leaves the card without context rather than guessing.

## Reading this turn's reply

**Read this turn's reply** appears whenever the stored reply has non-whitespace text: after the two grey context lines when they are drawn, or in the card header when the context block is not drawn (for example an Answer queue card with no cached context, or a reader who turned the context switch off). It opens a read-only viewer that hands the whole reply to the host Markdown renderer without re-parsing or trimming, keeps the choices, drafts and current question, and closes when the card or the reply goes away (a different reply published for the same turn is a different card). Closing the viewer with its own close control gives focus back to the entry only while that same reply is still on the card and the entry is attached and visible; a close caused by the card or reply disappearing, or by the entry being replaced, does not move focus. The viewer carries no send or choice controls and suspends the card's letter shortcuts, the question-tab arrow keys and the Answer queue's J/K/L shortcuts while it is open; the question picker and the viewer never open together.

## Unanswered sidebar counts

Foreground children appear under their parent in **Unanswered questions**, even when the child's own workspace is hidden. A parent with no waiting question is only a heading. Each child counts once in the visible ancestor's workspace and keeps its own conversation and composer for opening and answering. Child questions in the same workspace share an alert while an announced child is still waiting; a sibling that starts waiting after that alert does not send another one, and two parents in one workspace share the workspace's batch. Background helpers remain out of scope. A helper the plugin never saw being created is excluded through the directory's own `background` flag (or its `internal` flag); a host that omits both cannot tell it from a foreground child, so that case is a known limit. The hidden-workspace pass has its own one-second share of the read budget; on a slow directory the answer can be marked partial until a later scan.

The unanswered scan keeps the normal agent directory for top-level conversations and checks hidden workspaces for children. Creation and turn hooks provide in-memory placement facts, with directory labels as a fallback. Archiving a parent clears its cached links to direct children but remembers which were foreground. Once the host clears a remembered child's parent label, the child can appear as a top-level row in its own workspace, even if that workspace is hidden. The same scan feeds notifications, so a detached child with no user message can still qualify using its creation time. The placement is in memory only. An archived child, a known background helper and unrelated hidden top-level agents stay out of scope. A parent absent from the recent directory gets a bounded snapshot lookup for placement only. The calendar and search directory are unchanged. If a live parent and its workspace cannot be resolved, the scan does not put a still-attached child in its own workspace.

The rules and known limits are the header comment of `client/unanswered-badges.ts`; read that before changing a count. In short: the number is waiting conversations, not questions - one conversation counts once however many questions it asks, on the row title, the sidebar total and the workspace badge alike; the source is the same `history.unanswered` answer the "What I said" block already shows, so the seven-day activity window, the latest-reply rule, the not-running rule and the "no human message after it" rule are inherited unchanged. The two client-only exclusions (a card dismissed with "Not options", a card whose send is counting down or in flight) apply to the counts as well.

One store per client serves every workspace row badge, the "What I said" sidebar row, and the "What I said" unanswered block. It scans at start, every `UNANSWERED_BADGE_REFRESH_MS` (60 s), and once after a turn ends; several turn ends inside `UNANSWERED_BADGE_TURN_END_DELAY_MS` share one scan, and a refresh requested while one runs becomes one follow-up. A turn-end scan asks the daemon to re-list the directory, so a reply that just finished is not hidden behind a reused `running` snapshot. A hidden page skips both the interval and the turn-end scan and catches up once when it returns. A failed or partial RPC keeps the last rows and marks them stale; it never shows zero. Rows are mapped to a workspace through the agent directory's `workspaceId`; directory answers are merged, so a short page keeps the mappings already known. The `showUnansweredCounts` setting (default on) hides only the two count surfaces (the workspace row badges and the "What I said" sidebar count). The scan follows whatever still shows it: while the "What I said" unanswered block is mounted it keeps scanning with the switch off; with the switch off and no block mounted the interval scan stops, and turning the switch back on clears the paused count and scans fresh. A visible page re-reads the host settings on each minute tick (`refreshEnhancerPreferences`), so a switch another client wrote reaches the counts without a reload; the real-page check wrote the value from outside and watched for 10 s, and the automated tests cover that once-a-minute re-read and the immediate same-page toggle. A complete answer (`directoryPartial` false) also carries `listedConversations`, and the client drops rows whose conversation is no longer listed (archived, deleted, or outside the seven-day window); a partial directory or an older daemon that sends no list keeps the previous rows. The screen RPC reuses one whole answer for `UNANSWERED_ANSWER_REUSE_MS` (30 s); a call carrying `fresh` always scans.

The composer pill uses the normal directory first, then matches a waiting row to the focused composer's own agent and workspace. Discovery can join or request a shared scan even if the directory is empty and the counts are off. After a miss, the same focused composer can retry discovery once a minute so a later question can still open a card without a focus change.

Known limits: a conversation the RPC could not check is named in `unchecked`; its last known row stays and the snapshot is marked stale, which the **Unanswered questions** list shows while the badge and the total cannot. A child omitted from the client agent stream cannot trigger a turn-end refresh there, so its question may first reach the list and badge on the next minute tick. The workspace badge is a `WorkspaceRowBadge`, which has no press handler in plugin 0.18.2, so it does not open the list (the sidebar row itself does); and a directory page that omits an agent keeps that agent's last known workspace mapping. The 40-conversation cap belongs to the separate question-notification scan, not to this RPC.

### Rechecking conversations

The waiting list names up to three unchecked conversations and shows how many more are unchecked. The names use the same conversation navigation as the waiting rows. **Check these again** sends all unchecked IDs, including those not shown, as `recheckAgentIds` on `history.unanswered`. The scan can reuse the recent directory or list it to determine eligibility and parent placement, but reads timelines for only those IDs within the usual budget and read lanes. It leaves approvals and the rest of the waiting list alone. A retry that cannot confirm an ID keeps it unchecked. It does not replace the full scan or its schedule.

A settled empty list shows the seven-day question-scan scope. When there are waiting rows, the same note is behind the question-scan info button. This window does not apply to approvals.

### Pending approvals

The waiting list and sidebar include live agents with pending host permissions, even while the host reports them as running. Approvals do not expire at the question activity cutoff. The hidden-workspace pass includes linked foreground and background children for approvals only. Archived and internal agents, unrelated hidden agents, and background helpers without a parent stay out. A child uses the workspace of its live lead and is indented under its immediate parent. A question and an approval can both have a row, but the badges and list heading count their conversation once. The directory walk keeps completed pages when a later read times out. A partial walk rechecks previously displayed approvals by agent ID. A resolved or missing approval loses its row, while an inconclusive read keeps the last known row.

Approval rows come from snapshots, not timelines. The wait age uses a usable timestamp on the displayed request first, then permission-specific attention. Other agent activity is not a request timestamp. If neither source has a usable time, the age is unavailable. Permission attention alone still creates a row. The summary names plan approvals, native questions, and mode changes. Tool requests keep the existing wording and verified tool name when available. An unknown or missing kind uses the generic label. Opening a top-level approval with request details expands the row. On a child row, its main area opens the child's conversation and the adjacent disclosure opens the details. Details show the request title, description, and a structured shell command when supplied. Request IDs and actions stay in memory with that projection. The plugin does not store or log approval details. Raw tool input, output, metadata, and permission-update suggestions are not part of the projection.

The expanded row offers **Allow once** and **Deny** only for a tool request that the current handle can respond to. It must supply an unambiguous one-shot pair or omit actions and have displayable request text. Non-tool requests can only be handled in the host conversation. The tool defaults match the host's `accept` and `reject` actions. Provider actions marked `danger` require a second tap, but the default `reject` uses `danger` for styling only. A running ancestor is a hint that the lead may handle the request, not a claim field, and hides both response controls. The client rechecks the live request and its parent chain before using `paseo.agents.ref(...).respondToPermission`. It supplies the selected action ID without changing input or permission settings. The SDK only acknowledges dispatch, so the client checks that the request left the pending snapshot and refreshes the list. A rejected or unconfirmed response shows one short error and is not resent. Permission hooks, agent updates, and polling also refresh the list.

When a letter answer card is already visible, its own conversation's first pending plan approval or native question adds one notice. **Open conversation** only navigates to the host's conversation, or closes the composer popover to reveal the conversation beneath it. The notice is separate from the turn summary and does not override the normal rules for when a letter card appears.

Approval notifications are separately opt-in and only announce new permission hooks. Native questions still refresh the list but do not send a plugin approval notification because the host already notifies. The other kinds use the stored interface language and open the pertinent conversation. Child requests in one lead workspace share a notification while any of its announced batch is still waiting. Resolution or archive clears that request from the batch. Notification keys use hashes, and notification content contains no request text, tool name, or actions. A request that resolves before its notification is handed to the host is not announced.

When approval notifications are off, the first approval row in **Waiting for me** shows a hint after host settings load. On hosts with `openSettings`, the hint opens the plugin's settings page. Otherwise it is plain text. Dismissing it saves `preferences.approvalNotificationHintSeen` alongside `preferences.cardIntroSeen` without changing either the answer-card intro or the notification switch.

## Answer queue

The row in **What I said** and the question notifications open the same full screen. It asks `history.unanswered` for non-archived, non-running conversations with no activity-age cutoff. The existing recent list, badge counts and notification scan keep their own scope. The queue is ordered by the reply time. A partial scan is marked incomplete, and refresh prioritizes conversations not checked on the last pass.

A notification opens the list even in the compact layout and selects and reveals its conversation's row without reordering the list. The banner names the conversation only while its verified card is active, including when the list is collapsed. If the scan does not contain the target or the card check finds that it is no longer waiting, the banner reports it as already answered and the queue starts with the oldest waiting card. Notification links carry only a conversation ID, so a different waiting reply already present at the first scan cannot be distinguished from the original.

Select any row to open its card. On web, J and K move down and up, the up and down arrows also work from a list row, and L skips. These shortcuts do not act in an editor or input. **Skip for now** moves a card to the end of this screen session in skip order, and refresh preserves that order. Skipped rows remain selectable. **Go through them again** restarts with those rows in skip order. Switching or skipping during the Undo countdown cancels the queue's pending send and keeps the draft. Navigation does not interrupt a send check, dispatch, or receipt.

On the visible web queue, a newly loaded card focuses the recommended option, or its first option. J and K hand focus to the destination card after verification, while the list's arrow keys keep focus in the list. The card still handles option letters and moves focus to Send when the last unanswered question is answered from the keyboard.

Each row gives the conversation title, question count and wait age, followed by the workspace title when the host supplies one and the first question title. The list grows with its contents up to 40 percent of the viewport height.

The queue renders one card at a time and pins its send controls outside the scrolling question body. Reordering keeps the active card. A complete refresh that no longer lists that exact card advances the queue. A running or archived update rechecks the active card immediately. If that check is inconclusive, the reader can retry it or skip for now without dismissing the question or losing the draft.

Each send, including a partial answer or Send now, checks a new projected tail from the same agent handle before it dispatches. A reply that changed or was answered is skipped without a receipt. A failed send check leaves the answer editable for retry. The check and send are separate host operations, not an atomic host operation.

Queue rows and new drafts carry the exact reply text as well as the conversation and timestamp. A replacement at the same timestamp starts with a fresh card. The queue does not prefill older drafts without reply text, even if the composer pill has already restored them. The countdown uses the existing Undo setting and per-card send state. The queue shows a short receipt only after sending succeeds, then advances to the next waiting card. It does not create a queue file or write into a project.

Queue scans share timeline read lanes and cooldowns with the other unanswered scans. Overlapping scans can therefore leave more conversations unchecked within their budgets.

### Queueing an answer during a running turn

On a host that can read and withdraw queued messages, an available answer card can queue an answer behind the running turn without interrupting it. This includes the active card in the Answer queue if its conversation starts running. The list scan still discovers non-running conversations, and the send check still rejects a changed or already answered reply. Full and partial answers keep the same five-second Undo setting and frozen message text. Idle sends stay immediate.

The host queue is read back by message ID before the card and composer pill say **Queued**. A missing, failed, or mismatched read cannot confirm the send. Losing the queue entry is not itself a receipt: the projected conversation must also contain the exact user message ID. Later human messages do not clear the queue or replace the pending draft. **Withdraw** unlocks the preserved answers only after the host confirms removal.

Periodic rechecks read only the timeline tail when the queue cannot confirm the ID. A periodic miss never unlocks the card. Only a turn end or reopening the card can walk back through older pages, with up to 20 pages in total and one walk per trigger. An exact ID match confirms delivery even if its timestamp is invalid or the queue cannot be read. A retry uses the original message ID and is allowed only if an explicit queue list and a complete timeline scan both lack that ID. This unlocks the card and stops polling. A tail that reports newer rows cannot prove absence. Older pages normally report newer rows because those rows were already read. Each older page must end just before the cursor used to fetch it, within the same timeline window. If the walk cannot reach the oldest page, crosses a gap or a stale cursor, or either read is otherwise inconclusive, a card without a match stays locked. The timer can still check its tail for a match but will not repeat the walk. On reload, a matching saved card can resume monitoring without sending again. Older settings readers still see a pending queued draft as an in-flight send.

## Decision week

The **Only decisions** row on the What I said screen also carries a **This week** switch. It opens the local Monday–Sunday ledger in the day-list column: a week line, the week's decisions grouped by day and then by conversation, and the week's count. The arrows move one week at a time; the next arrow is disabled on the current week, so a future week is never shown, and opening the view always lands on the current week. A row opens its conversation the same way a day's decision card does and keeps that card's own copy control.

`shared/decision-week.ts` holds the rules and both exports. Weeks are computed on local day keys (`YYYY-MM-DD`) with UTC calendar arithmetic, so a boundary is the reader's own Monday midnight whatever the host zone or a daylight-saving change does. The screen supplies "today"; nothing in the module reads a clock. Only days up to today are read. Days run oldest first and a day with no decisions is left out; within a day, conversations are ordered by their earliest decision and each conversation's decisions by time.

The week reads the same `history.day` method the day list already uses, once per day, rather than adding a range RPC. A day whose answer failed is named under the count and the week is not called empty. A host that answers without the `decisions` field shows the same "not available" line the day view uses. When the slow decision sweep still covers one of the week's days, the panel shows the existing "still recording" line.

**Copy as Markdown** writes one `#` week line, one `##` day line, and one `-` item per decision; the week title, day headings, and the "chose", "answered" and "added" words come from the interface language. Line breaks inside an option or note become spaces so an item cannot split. **Copy as CSV** writes the fixed header `date,time,conversation,question,letter,option,note`; a field is quoted when it contains a comma, a double quote or a line break, and its quotes are doubled. Full-width characters such as `，` are ordinary text and are not separators. Both controls use the plugin's `copyText` and the page's existing "Copied" toast; they never write a file.

An empty settled week says nothing has been decided and disables both copy controls.

Known limits: the week is assembled from up to seven day reads, so moving between weeks costs up to seven archive reads; the exports carry only what the day answers returned, so a failed day or a conversation the day read could not reach is missing from the copy while the panel says the list may be short; Markdown flattens line breaks; the CSV header stays in English because the column names are a fixed contract; a decision whose question could not be matched keeps its letter and note and leaves the question and option empty.
## Today's handoff

With the current week open in **What I said**, **Copy today's handoff** appears above the waiting list once today's decision data is loaded. The plain-text copy uses local time for today's decisions and includes all the current unanswered questions and pending approvals, even when the list is folded. It includes the waiting scan's unchecked count and names when available. The two snapshots may have been read at different times. Copying does not refresh either one or send a notification. Clipboard failure leaves both lists intact and changes the button label until focus or hover leaves it, or the reader retries.

## What I said rows

The calendar's **Fold answer-card answers** switch defaults on and saves to host settings. A folded row represents one original message, and Copy always uses that message's text. The calendar requires a settled day and ledger rows that match the conversation, timestamp, and exact text. The whole body must match the plain selected labels, with no notes or written answers. The ledger's existing `source` describes the text layout, so folding also requires a card-send ID. The Answer queue sends one without registering a turn receipt. Older or untracked sends without a retained ID, days outside known ledger coverage, and ambiguous duplicate messages remain unfolded. Search keeps the literal match and labels proven plain answers without folding results.

Calendar, fallback Today, and search rows keep the full conversation title in the accessible label. Copy and Quote keep separate touch targets and are revealed across the whole row by hover or keyboard focus on wide web layouts. Compact and native layouts show them continuously. The calendar's decision count is separate from the message heat level.

## What I said status groups

**Waiting for me** contains the existing question and approval list. Approval rows open their conversation and a separate control expands the same response actions. The scan and sidebar count rules are unchanged. **Working** uses the host's running status. **Still holding** lists non-running conversations with a positive background-work count. The status groups read the raw host directory because the app's plugin projection can fill in a missing count with zero. If no snapshot reports the field, the last group is hidden. Compact layouts stack the groups in the page's vertical scroll.

Status, unanswered and Answer queue rows use the optional host `ProviderIcon`. The SDK's icon names and the host provider snapshot identify providers with an icon. Unknown providers, and hosts without the component, leave titles unadorned.

### Waiting list order

Before the five-row preview is taken, **Waiting for me** moves the focused conversation's workspace to the front when the composer pill's lookup can identify it. Other workspaces snoozed today go after the rest, and each priority keeps the existing wait order and parent groups. A focused child does not move a group shown under a different workspace. Without a composer match, only the snooze priority applies. The expanded list uses the same order. Snoozed rows still count in the sidebar, and notification timing is unchanged.

## Answer receipt

`client/answer-receipt.ts` keeps one line where the answer button was. Until a turn outcome is recorded, the receipt follows the agent snapshot's status and activity after the card's confirmed send. An agent that was already running when the answer left is not counted as a pickup. The pickup hides after ten seconds. The quiet receipt says only that there has been no new activity and offers **Open conversation**. All cards share one deadline timer. Dismissing the receipt leaves it hidden, and a newer answer card still takes the pill. Switching the receipt off hides it and stops tagging new sends for outcomes.

A card send is eligible for an outcome only if the subscription is ready at dispatch and the daemon acknowledges its `answers.sent` registration within 750 ms. Missing, refused, closed, and timed-out tracking falls back to a send without outcome tracking. Immediate tagged sends explicitly use Paseo's default interrupt behavior for human messages, not steering. Registration holds at most 16 unmatched sends per agent and 512 overall for up to one day.

`server/answer-outcomes.ts` requires a host `agent.turn.before` for the same turn ID, after the exact send was registered. On `agent.turn.after` it reads the latest whole projected turn. Only that turn's first row can match the exact pending agent and message ID. The card and opener timestamps must also be consistent within the clock allowance. A verified registration is consumed once. The hook need not read agents without registrations, but it can inspect an unrelated turn while an agent has pending sends. Missing start evidence, steering into an already-running turn, incomplete history, or an exhausted budget leaves the activity-only receipt. Nothing matches by answer text or infers success from idle status.

Counts use the final tool item for each call ID. Completed edit and write items contribute distinct, lexically normalized paths. A multi-file patch contributes all its paths when the projection carries structured file entries. A projected patch that keeps only an edit path or preview makes the file total unknown, so the receipt omits the file count and keeps command and failure counts. The receipt keeps only the counts. Failed turns show a reviewed fixed summary or a known error code, never free-form provider text. Unrecognized details, including those in old drafts, show only **Failed**.

A short daemon-side replay covers a reconnect. An outcome can patch the existing sent-answer record only when the message ID matches, through the same revision-checked draft merge as any other draft write, and only that field changes. It never replaces the answer or creates a missing draft. Old drafts still load. A result can bring the pill back after pickup fades unless it was dismissed or a newer card is showing. The time is when the plugin observed the terminal event, not the provider's recorded end time. The receipt describes the turn, not what caused it. It does not change the transcript, backfill historical outcomes, or follow nested tool actions.

Known limits: turns that outlive the registration or no longer occupy the latest whole timeline page may not get an outcome. A build that does not know `sentAnswer.outcome` can strip it when rewriting a draft.

## Decision outcomes

The day and week cards show a turn's outcome below each decision when the ledger has evidence. The recent decision scan uses the host's turn hooks and whole projected turns to match the message that opened a turn. This also works for typed answers and is independent of the composer receipt. A later message in the same turn cannot claim its outcome. In-progress status comes from the live hook and is never archived. Terminal facts are written by the existing page-open or background scan to the plugin's decision archive.

Completed turns keep the distinct file count when known and at most three file names. Files in the working tree use relative paths and outside files use basenames. A preview or an edit with no path cannot prove a complete file list. File facts come from projected edit, write and patch tools, not shell commands or nested tool activity. Failed and cancelled turns use fixed text. If the daemon did not observe a turn or restarted before a scan stored its result, the line can be absent. Count-only records remain readable without inventing names. Copy and exports are unchanged.

## Version files

`package.json`, the root `version` fields in `package-lock.json`, and the `vX.Y.Z.W · ` prefix of `paseo-plugin.json` `description` must match. `node scripts/bump-version.cjs <version>` updates those three and prints document lines that still name the old version. It does not rewrite the documents. `npm run manifest:version` rewrites only the manifest description prefix from `package.json`.

## Languages

User-facing strings live in `client/locales/en.json`, `zh-CN.json`, and `ja.json`. The daemon formats notification titles and bodies in `shared/question-notifications.ts`, keyed by `en`, `zh-CN` and `ja`. The settings description is translated, but the option excerpts in the notification are not. The plugin list has no translated description field and shows the English manifest description.
