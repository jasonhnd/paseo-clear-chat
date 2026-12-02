Clear Chat is a Paseo plugin for the answer card and **What I said**. When a reply asks lettered questions, the card lets you pick an option or write your own, preview the answer, and send it. When the latest reply is still waiting for an answer, Paseo can send one notification that names the conversation and the first question, and pressing it opens that conversation. **What I said** is a full screen, opened from a row in the sidebar header. It is a calendar of the days you typed: a month shaded in four steps, a year of twelve months, and the selected day's messages. The bubble on a cell is a solid card with a point that stays on the cell. Under the calendar, a summary counts the month's messages, the days with messages, the busiest day and the average per day, and ranks the five conversations you typed in most. The selected day keeps its own step colour, with a thin ring inside the cell. Today is a bold date with a small dot under it. Each month in the year view shows a short name and does not repeat the year. Every row has **Copy** and **Quote**, and pressing a row opens the conversation. It does not draw the conversation. For the conversation view, use the separate plugin Better Paseo.

This version is Clear Chat 0.18.2.2, for Paseo 0.18.2. The minimum host is Paseo 0.18.0; a daemon on Paseo 0.16 or 0.17 stays on the previous release. The interface checks ran in the web interface of Paseo 0.18.2; the desktop app was not checked.

The interface text follows the app language: English, Simplified Chinese, or Japanese. The plugin list shows the English description.

## What it does

- Recognises numbered questions with at least two lettered options, plus a recommendation mark or a short-reply hint. A line of its own that names one option, such as `Recommended: A`, also marks that option. Code fences and quotations are ignored.
- The card's controls choose an option, write **Other**, preview a message such as `1B 2A`, and send it. After sending, the card is no longer shown; the message in the chat, such as `1B 2A`, is your answer.
- **Not options** dismisses a false detection and remembers it.
- Saved replies are edited on the settings page. On the card they insert a phrase and do not send.
- A bare letter inside a sentence is not treated as an answer. A numbered token such as `1A` still counts.
- When the latest reply of a conversation asks lettered questions and nothing you wrote follows it, Paseo sends one notification with the conversation's name, the number of questions and the first question's title. Several waiting conversations are merged into one notification that names the one that has waited longest and counts the rest. The text follows the interface language stored on the host. The switch is **Notify me when a reply asks lettered questions**; it is on when no value is stored.

After a reply that asks lettered questions has finished, a button above the message box opens the card. It shows the progress, for example **Answer 0/2**; a desktop tooltip and a narrow screen's panel title carry the full name, for example **Answer card · 0/2 answered**. It opens the whole card in a panel, which is a sheet on a narrow screen. In the desktop panel the question area scrolls inside the card, and the progress line and **Send** stay in one row at the bottom, so **Send** is visible without scrolling the panel. Choosing answers updates the count, closing and reopening the panel keeps them, and the button is gone after **Send** until the next such reply finishes. The button belongs to the conversation on screen.

The settings page can be opened.

The notification runs on the daemon while the plugin is loaded, about once a minute and once more shortly after a turn ends. It checks only the latest reply of a conversation, and only conversations with activity in the last seven days; archived conversations and conversations another agent started as a child are out of scope. The identities of announced replies are kept in `question-notifications.json` under the plugin data directory, so a restart does not replay a question and a reply that arrived while the daemon was stopped is announced once. That file holds conversation ids, a short hash of the reply text, the host's record of each conversation's last user message and the instant the plugin was first enabled, not the reply. A waiting reply whose conversation has no user message after that first enable is treated as old and is not announced until the person writes in that conversation.

**The What I said screen** opens from a row in the sidebar header and takes the full width. It is a calendar of the days you typed across this host's conversations, opened on today: days with messages use four steps of the host's accent taken from the whole history, with a **Less** / **More** legend, and a bubble on a cell reads like `Nov 25 Wed · 41 messages`. The bubble is a solid card with a thin border, a soft shadow and a small point under it that stays on the cell; its label is one size above the cell's text on one line. The month title opens a year of twelve months, four across on a wide screen and two across on a narrow one, each with a short name and its total and no year; a month that cannot be opened is dimmed. Arrow keys move the highlight, Enter selects that day, and **T** selects today. On a narrow screen the whole month opens by default; **▴ Hide the month** folds it to the selected week and **▾ Show the month** expands it again. The selected day lists the messages you typed that day: each row shows the conversation title, the local time and up to three lines, pressing a row opens the conversation the message was sent in, **Copy** copies the message, and **Quote** keeps that conversation's draft and adds the quote after the whole draft, with one blank line between them. Under the calendar, a summary counts the month's messages, the days with messages, the busiest day and the average per day, and ranks the five conversations you typed in most; choosing one filters that day's list to it, the row keeps an outline, and a bar above the list names the conversation it is showing, until you choose it again or change the month. On a wide screen the calendar stays at the top of the left column while the summary and the ranking scroll under it; on a narrow screen the calendar, legend, toggle, full panel and list scroll together as one page. A host that cannot answer the history calls keeps the previous today-only page. This version reads Hermes directly; opening a day also reads the conversations active on it. Under the search box, a block lists the conversations whose latest reply is still waiting for an answer; choosing one opens it.

## Setup

This version needs Paseo 0.18.0 or later. A daemon on Paseo 0.16 or 0.17 refuses it; stay on the previous release until Paseo is updated. On Paseo 0.15.x it cannot run normally; stay on Clear Chat 0.15.4.x.

Installation runs `npm ci --include=dev --ignore-scripts` on the daemon host, so Node.js and npm must be available there and the host must be able to reach the npm registry.

See the repository README for the install and update commands and for what changed in each release.

If you used Beautiful Chat, its settings file is copied on first start when Clear Chat has none yet. Read the upgrade steps in the repository README before removing Beautiful Chat, because removing a plugin also removes its settings. Copied keys for features this version no longer shows stay in the file and have no control.

## Settings

Open **Settings → Plugins → Clear Chat**. The page heading is **Clear Chat**; the first settings card is titled **Answer card**.

- **Show an answer card under replies that ask lettered questions** is on when no value is stored. A stored value still wins.
- **Notify me when a reply asks lettered questions**, below the hold switch in the **Answer card** card, is on when no value is stored. Paseo sends one notification when a reply is waiting for an answer; opening it shows that conversation. Only the latest reply of a conversation is checked.
- **Saved replies** is one phrase per line. The default phrases are `Go with the recommended`, `Leave it for now`, and `Continue`.
- The installed version is shown in the **Answer card** card. A directory install can show an older version from that directory.
- **Report a problem** opens a GitHub issue form in the browser. Nothing is sent unless you submit it.

Settings are saved on the host and shared by every client connected to it.

## Data and permissions

- Clear Chat does not send conversation content off the host, except the message you send yourself. **Send** on the answer card sends one message, written as you, through Paseo to the agent of the current chat.
- The question notification is produced on the daemon and handed to Paseo, which shows it beside Paseo's own notices. It carries the conversation's title, the question count and the first question's title; nothing is sent off the host.
- The plugin data directory holds `question-notifications.json` (conversation ids, a short hash of announced replies, the host's record of each conversation's last user message and the first-enable instant, at most 500), the message archive and the decision ledger. None of them is a setting and none is sent anywhere.
- This version does not read local image files, highlight code, or register a provider copy.
- Startup does not delete anything under the plugin data directory. Older image and history directories are left in place and are not used.
- The only network use by Clear Chat itself is `npm ci` at install time.
- **Report a problem** opens a GitHub issue form. Nothing is sent unless you submit it.

## Limitations

- The notification covers only the latest reply of a conversation and conversations with activity in the last seven days. Archived conversations and conversations another agent started as a child are never checked.
- A notification can arrive while you are already answering: the daemon cannot see the answer card's countdown or a send in flight. Each reply is announced at most once.
- One scan reads at most the 40 most recently active conversations within a four-second budget, one second per read and at most four reads at once. A conversation outside that set is checked once it becomes active again.
- A waiting reply whose conversation has no user message after the plugin was first enabled is treated as old and is not announced. That includes a question already waiting at install, one still being written then, and one a schedule or another agent starts later in a conversation you have not written in since; it stays quiet until you write there again.
- Another plugin or a coordinator that submits a message into a conversation moves the host's record of the last user message there. After that, the same question still waiting can be announced once more, even when the agent has not written a new reply.
- After that, a reply that arrived while the daemon was stopped is announced once the plugin has its host handle — after a turn ends or a Clear Chat screen asks for history — provided the conversation has a user message newer than the first enable.
- A reply still being written is not announced; the notification comes after the turn ends. A reply the agent rewrites in place can be announced again, because the reply text is part of its identity.
- The notification follows the interface language last stored on the host, which can differ from the language of the client you are using now; an unknown value reads as English.
- Paseo's own **Agent finished** notice is separate. Clear Chat cannot read or change those preferences and does not suppress it; with that notice on, one question reply can show two banners.
- The checks read Paseo's notification frames in the web interface, not an operating-system banner or a phone. The Paseo 0.18.2 desktop app, a real provider, Paseo 0.18.0, Paseo 0.18.1 and Paseo 0.17.x were not checked.
- **What I said** is a calendar of local days, not only today. A host that cannot answer the history calls keeps the today-only page. Paseo 0.18.2 answered the calls, so that fallback was not seen on a real host.
- Conversations another agent started are not listed, and nothing typed into them directly is listed either. Conversations whose provider is unavailable are not listed by the host.
- Some providers cannot give back the history of a conversation restored from storage. Such conversations are counted as unreadable instead of listed, are not cached, and are read again on **Refresh** and **Try again**.
- Reading a conversation that is not loaded makes the daemon load it from storage, which takes time and memory until the daemon's idle cleanup.
- A conversation the Hermes read did not return is on that same fill-in. The fill-in still walks the timeline. The older timing — about one second per conversation restored from storage with Codex right after a daemon restart, and about four seconds for a test agent, measured on Paseo 0.17.4 — belongs to that path and was not measured again here.
- A screen row opens the conversation, not the message: the plugin API has no scroll-to-message surface.
- An archived conversation has no input: **Quote** opens the conversation and copies the quote.
- **Quote** does not replace an existing draft.
- On a host without client navigation, a screen row press copies the message instead of opening the conversation.
- A machine message is recognised by its leading text, so a message that opens with one of those shapes for another reason is counted as machine and is not listed.
- A day has a page budget. A read that stops short of a conversation's history says it is partial and offers **Try again**, though a list filtered to another conversation can leave that line off. Rows are added only when reconciliation is certain.
- Clear Chat does not draw the conversation. Use Better Paseo for that view.
- `Plan 2B` can still be read as an answer.
- In the desktop panel a long written answer previews in at most two lines: the whole answer index, then the start of the first written answer. The message that is sent keeps the full answer, and the narrow panel shows the full preview.
- A window shorter than about 117 px is not supported: the panel's footer no longer fits.
- While the agent is answering, a card you can still edit has no button, and an open panel says the reply is still running; the button and the answers come back when it ends. A read-only card that is still waiting for your answer keeps its button.
- For up to about half a second after the agent starts answering, the button can still be there; a panel opened in that moment can show the wait message.
- At phone width, Esc does not close the card; tap outside the panel to close it. **Not options** dismisses that reply for good, card and button alike.
- A draft read that fails after the saved preferences are ready, and before a new reply or a new message from you arrives, leaves the card out of reach until one of those arrives or you reload. The draft itself is not lost.
- A rollback to the previous release keeps the settings, the calendar, the archive and the decisions, stops the notification and the changed read, and leaves `question-notifications.json` unread. The two notification settings are dropped by the next settings write there, so a later upgrade starts with the switch on and the language seeded by the next client.
- On a narrow screen the four numbers in the month summary wrap by their own width; the 390-wide screenshot happens to show two rows of two. The row of conversation chips can cut the last one at the right edge until you scroll it.
- A card on the first row of the narrow month opens below its cell and can cover the next row. On a wide screen it still opens above the cell and can cover the weekday names.
- The bubble's shadow was seen in the Paseo 0.18.1 browser and in the Paseo 0.18.1 desktop app. On another host, or outside the web interface, it may not be drawn; the card keeps its border and its solid fill.
- On a real machine most conversations are not in the Hermes databases, so the summary and the ranking can carry the may-be-incomplete line.
- The browser checks for the calendar layout ran in the interface of Paseo 0.18.1, in a headless browser, on an isolated data folder, at 1280×800 and 390×844. The notification checks for this release ran in the web interface of Paseo 0.18.2 at 1280×800.
- Five settling paths still go wrong in the day view: a day you are not refreshing can keep an earlier read's added rows; a conversation list with more after its twenty-fifth page can leave a day unmarked or keep rows it should have taken back; a directory read that started before **Refresh** can put an older notice back; the 120 day records are one for each day whose read could add rows; and a conversation that fails on a later page loses the rows its earlier pages proved. The repository README lists each one and what you see.
- Removing the plugin deletes its settings and its data directory. Back them up first.

The repository README has the answer-card, notification and **What I said** steps and troubleshooting.
