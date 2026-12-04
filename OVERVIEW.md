Clear Chat is a Paseo plugin for the answer card and **What I said**. When a reply asks lettered questions, the card lets you pick an option or write your own, preview the answer, and send it. When the latest reply is still waiting for an answer, Paseo can send one notification that names the conversation and the first question, and pressing it opens that conversation. **What I said** is a full screen, opened from a row in the sidebar header: a calendar of the days you typed, a search over everything you typed, a record of the decisions you made, and the list of questions still waiting for an answer. The sidebar can count what is waiting. Every row has **Copy** and **Quote**, and pressing a row opens the conversation. Clear Chat does not draw the conversation; use the separate plugin Better Paseo for that view.

This version is Clear Chat 0.19.1.2, for Paseo 0.19.1. The minimum host is Paseo 0.18.0; a daemon on Paseo 0.16 or 0.17 stays on Clear Chat 0.18.2.1. Partial send was checked in the web interface of an isolated Paseo 0.19.1 daemon at 1440×900 and 390×844, and several-answer questions and the ordinary single-choice card at 1440×900 only, in English, with a synthetic agent that used no model and no network; the desktop app, phone notifications, a real agent provider and Paseo 0.18.0/0.18.1 were not checked.

The interface text follows the app language: English, Simplified Chinese, or Japanese. The plugin list shows the English description.

## What it does

- Recognises numbered questions with at least two lettered options, plus a recommendation mark or a short-reply hint. A line of its own that names one option, such as `Recommended: A`, also marks that option. Code fences and quotations are ignored.
- The card's controls choose an option, write **Other**, preview a message such as `1B 2A`, and send it. After sending, the card is no longer shown; the message in the chat, such as `1B 2A`, is your answer.
- **Not options** dismisses a false detection and remembers it.
- Saved replies are edited on the settings page. On the card they insert a phrase and do not send.
- A bare letter inside a sentence is not treated as an answer. A numbered token such as `1A` still counts.
- When the latest reply of a conversation asks lettered questions and nothing you wrote follows it, Paseo sends one notification with the conversation's name, the number of questions and the first question's title. Several waiting conversations are merged into one notification that names the one that has waited longest and counts the rest. The switch is **Notify me when a reply asks lettered questions**; it is on when no value is stored.
- The sidebar counts waiting conversations: a badge on each workspace row and a total on the **What I said** row. The count is conversations, not questions, and the badge is not a button.
- Above the card, two grey lines say **Your last message: …** and **This turn: 3 tool calls · 2 files edited**. They are read from the same timeline page as the reply, never from a model.
- On **What I said**, the **Only decisions** row has a **This week** button: a local Monday-to-Sunday ledger with **Copy as Markdown** and **Copy as CSV**.
- After a send, the answer button becomes a receipt: **Sent**, **Picked up at 13:24**, **No new activity for 10 minutes** with **Open conversation**, or the agent's error or closed state.
- A repeated question in the same project shows **Last time (Dec 3, “Release plan”): B — SQLite, one file** under the question, with the earlier question and options on press.
- A reply still waiting 30 minutes after its first notification gets one more notification; an optional second follows at two hours. **Quiet hours** hold reminders, and **No more reminders today** on an unanswered row stops reminders for that workspace until local midnight.

After a reply that asks lettered questions has finished, a button above the message box opens the card. It shows the progress, for example **Answer 0/2**; a desktop tooltip and a narrow screen's panel title carry the full name, for example **Answer card · 0/2 answered**. It opens the whole card in a panel, which is a sheet on a narrow screen. Choosing answers updates the count, closing and reopening the panel keeps them, and after **Send** the same pill becomes a receipt (**Sent**, then **Picked up at HH:MM**, hidden 10 seconds later; a newer reply that asks questions takes the button back at once); with the receipt switch off it leaves no button. The button belongs to the conversation on screen.

The notification runs on the daemon while the plugin is loaded, about once a minute and once more shortly after a turn ends. It checks only the latest reply of a conversation, and only conversations with activity in the last seven days; archived conversations and conversations another agent started as a child are out of scope. The identities of announced replies are kept in `question-notifications.json` under the plugin data directory, so a restart does not replay a question and a reply that arrived while the daemon was stopped is announced once. That file holds conversation ids, a short hash of the reply text, the host's record of each conversation's last user message, the first-send and reminder instants, at most 500 entries. A waiting reply whose conversation has no user message after the first enable is treated as old and is not announced until the person writes in that conversation.

**The What I said screen** opens from a row in the sidebar header and takes the full width: a calendar of the days you typed across this host's conversations, opened on today, with four steps of the host's accent, a **Less** / **More** legend, and a bubble such as `Nov 25 Wed · 41 messages`. The month title opens a year of twelve months. On a narrow screen the whole month opens by default; **▴ Hide the month** folds it to the selected week. The selected day lists the messages you typed that day, each row with the conversation title, the local time and up to three lines; pressing a row opens the conversation, **Copy** copies the message, and **Quote** keeps that conversation's draft and adds the quote after it. Under the calendar, a summary counts the month's messages, the days with messages, the busiest day and the average per day, and ranks the five conversations you typed in most. A host that cannot answer the history calls keeps the previous today-only page.

## Setup

This version needs Paseo 0.18.0 or later. A daemon on Paseo 0.16 or 0.17 refuses it; stay on Clear Chat 0.18.2.1 until Paseo is updated. On Paseo 0.15.x it cannot run normally; stay on Clear Chat 0.15.4.x.

Installation runs `npm ci --include=dev --ignore-scripts` on the daemon host, so Node.js and npm must be available there and the host must be able to reach the npm registry.

See the repository README for the install and update commands and for what changed in each release.

If you used Beautiful Chat, its settings file is copied on first start when Clear Chat has none yet. Read the upgrade steps in the repository README before removing Beautiful Chat, because removing a plugin also removes its settings.

## Settings

Open **Settings → Plugins → Clear Chat**. The page heading is **Clear Chat**; the first settings card is titled **Answer card**.

- **Show an answer card under replies that ask lettered questions** is on when no value is stored. A stored value still wins.
- **Hold sends for 5 seconds so you can undo** is on when no value is stored.
- **Notify me when a reply asks lettered questions** is on when no value is stored.
- **Remind me again after 30 minutes** is on when no value is stored; **And again after 2 hours** is off unless stored on; **Quiet hours** needs two local `HH:MM` fields and is off when they are empty.
- **Show what led to the question above the card**, **Show unanswered counts in the sidebar**, **Show whether the agent picked up my answer** and **Show how I answered the same question last time** are each on when no value is stored.
- **Saved replies** is one phrase per line. The default phrases are `Go with the recommended`, `Leave it for now`, and `Continue`.
- The installed version is shown in the **Answer card** card. **Report a problem** opens a GitHub issue form in the browser. Nothing is sent unless you submit it.

Settings are saved on the host and shared by every client connected to it.

## Data and permissions

- Clear Chat does not send conversation content off the host, except the message you send yourself. **Send** on the answer card sends one message, written as you, through Paseo to the agent of the current chat.
- The question notification and its reminders are produced on the daemon and handed to Paseo. They carry the conversation's title, the question count and the first question's title; nothing is sent off the host.
- The plugin data directory holds `question-notifications.json` (conversation ids, a short hash of announced replies, the host's record of each conversation's last user message, first-send and reminder instants, at most 500), the message archive and the decision ledger. None of them is a setting and none is sent anywhere.
- The sidebar counts, the week view and the last-answer hint read those stores through the daemon and keep no copy. The receipt's display state and the card context are not saved; the send time and the confirmed answer stay in the answer draft and rebuild the receipt. Snoozes are host settings.
- This version does not read local image files, highlight code, or register a provider copy.
- The only network use by Clear Chat itself is `npm ci` at install time.
- **Report a problem** opens a GitHub issue form. Nothing is sent unless you submit it.

## Limitations

- The notification and its reminders cover only the latest reply of a conversation and conversations with activity in the last seven days. Archived conversations and conversations another agent started as a child are never checked.
- A notification can arrive while you are already answering: the daemon cannot see the answer card's countdown or a send in flight. Each reply is announced at most once, and one scan sends at most one notification.
- One scan reads at most the 40 most recently active conversations within a four-second budget, one second per read and at most four reads at once. A conversation outside that set gets no reminder until a later read.
- A waiting reply whose conversation has no user message after the plugin was first enabled is treated as old and is not announced. A reply whose stored record has no first-send time is never reminded, so an upgrade does not release old reminders.
- **Quiet hours** uses the daemon's local clock; nothing is replayed when the window ends. **No more reminders today** covers the whole workspace until local midnight; a new question there still gets its first notification.
- The sidebar counts conversations, not questions, and inherits the unanswered list's scope. A conversation the read could not check keeps its last count; the **Unanswered questions** list marks it as possibly out of date, while the badge and the total cannot. The workspace badge has no press handler in Paseo 0.18.2.
- The card context describes one timeline page: a longer turn is not recorded, a sub-agent's inner actions are not counted, and a page that does not reach the turn's first message shows nothing. The last message is kept up to 4,000 characters.
- The receipt cannot see the timeline, its display state is not saved (the send time and the confirmed answer stay in the answer draft and rebuild it), and it does not count an already-running agent as a pickup. **Open conversation** needs a composer for that agent.
- The last-answer hint matches by text, not meaning. Reworded options or questions miss on purpose, and records without the stored question and options never match; a miss is preferred to a wrong pairing.
- **This week** reads up to seven days one at a time; a failed day is named and the week is not called empty. The CSV header stays in English because the column names are a fixed contract. A question answered more than once in one conversation appears once per answer.
- The counts follow the settings switch by design: pressing **Show unanswered counts in the sidebar** on that page hides the numbers at once, and a value another client wrote is re-read on the visible page once a minute, so they hide within about a minute without a reload. The minute scan stops only while the **Unanswered questions** list is not open; an open list keeps updating with the switch off. The real-page check wrote the setting from outside and watched for 10 seconds.
- The receipt's **Sent** line can be too brief to see on a fast agent, which goes straight to **Picked up at**.
- The checks behind this version used a synthetic agent and the Paseo 0.19.1 web interface only; the desktop app, phone notifications, a real agent provider and Paseo 0.18.0/0.18.1 were not checked.
- Clear Chat does not draw the conversation. Use Better Paseo for that view.
- Paseo's own **Agent finished** notice is separate and can add a second banner. The checks read Paseo's notification frames in the web interface, not an operating-system banner or a phone.
- Removing the plugin deletes its settings and its data directory. Back them up first.

The repository README has the answer-card, notification, week-view and troubleshooting steps.
