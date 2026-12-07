<p align="right"><b>English</b> | <a href="https://github.com/jasonhnd/paseo-clear-chat/blob/main/README.zh-CN.md">简体中文</a> | <a href="https://github.com/jasonhnd/paseo-clear-chat/blob/main/README.ja.md">日本語</a></p>

<p align="center">
  <img width="96" height="96" alt="Clear Chat icon" src="images/icon.png">
</p>

<h1 align="center">Clear Chat</h1>

<p align="center">A plugin for <a href="https://paseo.sh">Paseo</a> for people who work in chat all day: an agent's lettered questions become a card you click, and a calendar keeps what you said and what you decided.</p>

<p align="center">
  <img width="800" alt="Clear Chat in Paseo: an answer card with lettered options above the message box." src="docs/images/readme/hero.png">
</p>

<p align="center">
  <a href="https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.19.3.4"><img alt="Version 0.19.3.4" src="https://img.shields.io/badge/version-0.19.3.4-blue"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://paseo.sh"><img alt="Paseo 0.18.0 or later, new checks tested on Paseo 0.19.3" src="https://img.shields.io/badge/Paseo-%3E%3D0.18.0%20%C2%B7%20new%20checks%20tested%200.19.3-5b5bd6"></a>
</p>

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.3.4
```

<p align="center">Needs Paseo 0.18.0 or later. Clear Chat adds the answer card and the review screens; it does not redraw the conversation.</p>

## Why use it

- **Answer without typing.** Click A, B or C, tick several when a question allows it, or choose **Other** and write your own; Clear Chat sends it as one normal message, such as `1B 2A` or `1A,C 2B`, and it can send the answers you have while another question is still open.
- **Nothing waits in silence.** The sidebar counts the conversations waiting for an answer or permission, and one notification plus optional reminders bring you back to the question.
- **Your words stay findable.** A calendar of what you typed, a search over it, **Copy** and **Quote** on every row, and a week of decisions to paste into a note.

## Install

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.3.4
```

1. In Paseo, open **Settings → Plugins → Clear Chat**. The first card is **Answer card**, and the answer card is on by default.
2. On Paseo 0.19.1, 0.19.2 and 0.19.3, the first time Clear Chat runs in an app, Paseo asks **Allow plugin in this app?** — choose **Allow**. Until it is allowed, the card cannot be opened. On Paseo 0.19.1, **Settings → General → Run plugins without asking** turns that prompt off, and that switch sits on the **General** page and asks for confirmation before it turns on.
3. Reload the chat so replies that are already there pick up the card.

To update later, with settings and data kept:

```bash
paseo plugin update clear-chat --ref v0.19.3.4 --yes
```

Older Paseo versions, a rollback and upgrading from Beautiful Chat are in the [guide](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#install).

<details>
<summary><b>Still on an older Paseo (0.13 or 0.12)</b></summary>

Still on Paseo 0.13? Clear Chat 0.13.2.2 is already released and declares support for Paseo 0.13.0 or later. The exact installation command below has not yet been tested on Paseo 0.13:

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.13.2.2
```

If Clear Chat is already installed, switch with:

```bash
paseo plugin update clear-chat --ref v0.13.2.2 --yes
```

On Paseo 0.12, install Clear Chat 0.12.0.1 instead; the command and the rollback steps are in the [guide](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#install).

</details>


## What you get

### Answer card

When a reply asks numbered questions with lettered options, a button appears above the message box. Press it, pick an option or choose **Other** to write your own, then **Send**. Your answer arrives as a message such as `1B 2A`, and whatever you were typing stays in the box. **Not options** asks once, then dismisses a reply that only looked like a question.

<img width="800" alt="The answer card with lettered options and a send button" src="docs/images/readme/answer-card.png">

### Not options asks once

**Not options** now asks before it dismisses a reply. The first press turns the button into an inline **Not an options card?** with **Yes, close** and **Cancel**; the rest of the card stays where it is and the keyboard focus moves to **Yes, close**. **Cancel**, or Esc in the docked card, brings **Not options** back with your answers and draft untouched, and only **Yes, close** dismisses the reply for good. While the question is showing, a letter key does not answer or move on, and a newer reply or a different set of questions clears it.

<img width="800" alt="The inline “Not an options card?” confirmation with “Yes, close” and “Cancel”, the rest of the card still open." src="docs/images/readme/r1314-not-options.png">

### Restate a question you did not follow

When a question is unclear, **Restate this question…** sits beside **Not options**. Write what is unclear if you want to, then **Send restatement request**: Clear Chat posts one ordinary chat message naming the question, such as **Please restate Q2: what is the difference between B and C?**, in the app's language. It is not an answer, and the ledger records none. The old card becomes read-only and keeps its draft. When the agent's next card arrives within ten minutes, a question whose wording is the same or only a small rewording apart, and whose options are the same, comes back filled in as a draft, with the letters and the note you had chosen, and the new card says **Restated — earlier wording kept**; press it to read the earlier wording and which questions were carried over. A question whose wording no longer matches stays empty and is named as not carried over, and when no question is carried over at all the banner reads **Answers not carried over — earlier wording kept**; one whose options changed is left empty with **Question changed: A / B changed. Please re-read it.** Nothing is confirmed or sent for you.

<img width="800" alt="A restated card: the banner Restated — earlier wording kept, Q1 and Q3 ticked with the earlier answer in the send line, and Q2 still open." src="docs/images/readme/r16-rephrase.png">

### Bold, code and links on the card

**Bold**, *italics*, `code` and links in a question or an option are drawn as formatting on the ordinary card, in the docked panel and in the Answer queue. Code is monospace and can be selected so you can copy it; a long span wraps instead of widening the card. A link is underlined. Pressing it opens the address the same way Clear Chat opens other links, and does not select the option; pressing the rest of the row still does. Only `http`, `https` and `mailto` links open. An image is not drawn as a picture: it stays as the characters you were sent. A closed code fence in a question or under an option is drawn as a block on the card; see **Code blocks and tables on the card**. The message you send, the draft and the decision record keep the original text. A screen reader hears the words with the markers removed. Question titles are plain words, without the markers, on an Answer queue row and, in What I said, on a waiting row, on a decision card and on a search row. An Answer queue row and a waiting row stay one line. The question on a decision card or a search row stays up to two lines. When the search hit is the question title itself, the row keeps the original marked snippet and does not add a separate plain line.

<img width="800" alt="An answer card whose question is bold with an underlined link, and an option whose inline code is monospace." src="docs/images/readme/r78-card-markdown.png">

### Numbered steps

The questions above the options are numbered steps: up to three show **Q1 Q2 Q3**, with the current one highlighted and answered ones ticked; four or more show **‹ 2/5 ›**, where the arrows move one question and pressing the position opens a list to jump from. Labels wrap instead of scrolling sideways, and changing the question never answers it.

<img width="390" alt="The answer card on a narrow screen: a ‹ 1/5 ⌄ › control above the first question, with the options below it." src="docs/images/f-16-stepper.png">

### Read this turn's reply

When the reply has text, **Read this turn's reply** sits beside the grey context lines, or in the card header when those lines are not shown. It opens a read-only window with the whole reply as it was written — the paragraphs before and after the questions included — and a close control; the card, its answers and its draft stay behind it. A newer reply, or a card that goes away, closes the window, and the window never selects an option or sends anything.

<img width="800" alt="The read-only “This turn's reply” window with the whole reply, both questions and a single Close control." src="docs/images/readme/r1314-turn-reply.png">

### Files and commands behind this turn

The grey **This turn: 5 tool calls · 3 files edited** line above the question is a button. It opens a read-only panel: **Files** lists the files the turn changed, with `+3 −1` when the diff has countable hunks and the path alone when it did not, and a line counting the files it read; **Commands** lists each command by its first line and its exit code, so a failure reads `exit 7` in the warning colour. Command output is never shown. Before a command reaches the panel or **Copy summary**, a key's value becomes `***` and a home directory becomes `~/`. In the web client, closing the panel puts the keyboard back on that line, so a letter answers without another click. On a narrow window the line shortens to **3 files · 2 commands** and opens the same panel. A card opened in the Answer queue carries this line too, under **Your last message: …**.

<img width="800" alt="The read-only “This turn” panel: three files, two with +3 −1 and +2 −1 and one with its path only, then two commands with exit 0 and exit 7 in red, and a Copy summary button." src="docs/images/readme/r15-turn-details.png">

### A click stays on this question

A mouse or touch press selects that option and stays on the current question; the row stays highlighted. **Next question ›** appears when the question on screen is already answered and another is still open, and moves to the next unanswered one, wrapping past the last. The numbered steps still jump. On the last unanswered question, **Next question ›** is not shown. A letter key or Enter still moves on. Changing an answer you already gave does not move on, and **Multiple** still stays where it is. One press still answers only the question on screen.

### When sending does not go through

The main line no longer prints the raw host message. If Clear Chat never reached Paseo, it says **Couldn't reach Paseo. Your answer was not sent and is still on the card; press Send again when connected.** If the conversation has ended or been archived, it says **This conversation has ended, so the answer was not sent. Open the conversation to check.** A guard that rejects the send before asking the host says **Your answer was not sent. Press Send to try again.** If the host may already have accepted it — the outcome is unknown, the reply was lost, or the error is not one of those cases — the card keeps **The last send may not have gone through. You can send again.** and does not say the answer was not sent. **Details**, collapsed until you open it, holds the raw reason, cut at 160 characters. The draft and the selection stay. **Send** is the retry. The agent's own failure receipt is unchanged.

### When a send does not come back

If a send does not come back, the card no longer stays locked for good. Fifteen seconds after the send leaves, it keeps the answer locked and adds **Still sending — checking the conversation…**, with **Check now** and **Open conversation**. **Check now** reads the conversation and compares Paseo's message numbers with the newest one recorded when the send left, so an older answer with the same text never counts as this one. If the check cannot finish — a failed read, a rebuilt conversation, or no recorded number — the card says `Couldn't check whether this message was sent.` and offers **Check again**, **Open conversation** and **Back to editing**; **Back to editing** gives the card back with the answers still chosen and `The last send may not have gone through. You can send again.` above the question. **Open conversation** returns you to the conversation with the card one press away. Nothing is resent automatically, and a message Paseo confirms is taken as the answer without a warning left beside it.

<img width="600" alt="An answer card reading “Still sending — checking the conversation…” above Check now and Open conversation, with the answer A Beta still selected and Send greyed out." src="docs/images/readme/r15-send-stuck.png">

### One line on the first card

Until you dismiss it, the card shows one quiet line under the header: **Pick an option and press Send. Your answer is sent as a chat message.** When **Hold sends for 5 seconds so you can undo** is on, the line adds that you can undo it for 5 seconds. **Got it**, or the first send that actually completes, stores that you have seen it, and later cards stay quiet, including after a reload. Undo, and a send that fails or is not confirmed, do not count. The line is not shown in the Answer queue, not on a conversation that already has a decision, and not while that read failed or has not returned: only a successful empty read shows it.

<img width="800" alt="The first answer card with the intro line under the header, Got it beside it, and Next question at the side of the options." src="docs/images/readme/r78-first-card-intro.png">

### Send the answers you have

If a reply asks three questions and you want to answer two for now, the card adds a line of its own above the buttons naming the questions that stay open: `Not answered: Q3`, or `Not answered: Q2, Q3` with more of them open. In the button row, a text button sits beside the main button: **Send answered (2/3)**. It sends just the answers you have, as one normal message such as `1A 3A`, and holds them for five seconds with **Undo** while **Hold sends for 5 seconds so you can undo** is on (the default); with that switch off, it sends at once.

<img width="800" alt="An answer card for three questions with two answered: the note “Not answered: Q3” above the button row and the text button “Send answered (2/3)”." src="docs/images/readme/send-answered.png">

### See what a send will carry

Once at least one question has an answer, a line above the buttons names every answer the available action would send, with its question number and option text: **Sending: Q1 B Stable · Q2 A Monday**. A press expands the full list in a small scrolling area; **Send** stays outside that scroll. A partly answered card shows what **Send answered** would carry, and when the two actions would send different answers each gets its own line. The five-second countdown keeps the same line and the answers it froze. A queued send shows that frozen line under **Queued** as `Queued: Q1 B Stable · Q2 A Monday`, with **Withdraw** below it; a reload keeps it word for word once the host's queue read confirms the entry again, and the card has no note field, **Send** or **Add a note**. **Withdraw** removes the line and returns the card to editable without sending those answers; if the answer stays queued, the turn ending sends exactly those answers. Until the host confirms the queue, the line keeps its ordinary label (`Sending:`, or `Send answered:` for a partial send), and while the host checks it the status area reads **Checking queue…**. On a real page the card is already **Queued** the first time it appears after a reload, with the line as it was when queued. A restored queue card starts out unconfirmed, so a slow queue read can briefly show **The last send may not have gone through.** above the `Sending:` label; that slow case was not produced on a real page. The only part of that state not checked on a real page is the host reading the queue and not finding the entry, which shows the same warning.

<img width="800" alt="The answer card with both questions answered: the line above the Send button reads “Sending: Q1 B Stable · Q2 A Monday”, and the button reads “Send 1B 2A”." src="docs/images/readme/r1314-send-preview.png">

### Put a note on one question

When the current question has a letter answer and no **Other** text, **Add a note** opens one line of up to 200 characters; the card then shows the note with **Edit** and **Clear**. The note goes inside the same message — `1B (back up first)` — not into a second one, and it appears in the send line and the countdown. It belongs to that question, stays in the draft when you switch questions or reload, and is removed when you take that question's answer back. An **Other** answer has no separate note.

<img width="800" alt="Question 1 answered with “B Stable” and a note reading “wait for the docs”, with Edit and Clear beside it." src="docs/images/readme/r1314-question-note.png">

<img width="560" alt="The queued answer card: “Queued” above “Queued: Q1 B Stable (wait for the docs) · Q2 A Monday”, with “Withdraw” below." src="docs/images/readme/r1314-queued-note.png">

### Take back one question's answer

A question that already has a letter or a confirmed **Other** answer offers **Unanswer this question**, or **Clear this question** when several answers are allowed. One press clears only that question — its letter, confirmed **Other** answer and note — and leaves the other questions, **Multiple** and the card open. Progress, **Send answered** and the unanswered line update at once, so a partial send carries only the questions that still have an answer. Nothing is sent and no confirmation appears; the button is hidden while the card is read-only, sending, counting down or queued.

<img width="800" alt="A three-question card with every answer ticked, “Unanswer this question” beside question 2, and “Sending: Q1 A Beta · Q2 B Tuesday · Q3 A Me” above “Send 1A 2B 3A”." src="docs/images/readme/r1314-clear-question.png">

### Show long options as titles first

When an option carries an explanation, the question header offers **Titles only**. With it on, every option keeps its letter, tick, recommendation badge or checkbox and its first line; the explanation is hidden and **Show details** under that option opens it and becomes **Hide details**. The control sits outside the option row, so pressing it never selects the option or sends. It is a reading aid for the open card, not a setting: a new card or a replaced reply starts expanded, and changing the question hides the explanations you opened on the previous one. A screen reader still hears the full option.

<img width="800" alt="A long-option card with “Titles only” on: five rows show only their titles, each with a “Show details” link." src="docs/images/readme/r1314-titles-only.png">

### A question that takes several answers

When a question asks for more than one answer — **select all that apply**, **可多选**, **複数選択** and similar wording — the card shows checkboxes instead of one-choice rows. Every question also has a **Multiple** switch, so you can turn checkboxes on for a question the card did not recognise, or off for one it did. A multiple answer travels as `1A,C 2B`; a single answer still travels as `2B`.

<img width="800" alt="An answer card with the Multiple switch on, two options ticked (A Type check, B Build), and a send button reading “Send 1A,B”." src="docs/images/readme/multiple.png">

### When the question caps how many you may pick

A question that takes several answers can say how many: `pick up to 2`, `choose at most 3`, `最多选 2 个`, `2つまで選`. The card then shows **At most 2 per answer** under the options. The cap has to follow a selection verb, so `pick up to two files` and `choose at most 3 regions` count, while `up to 2 minutes`, `at most 2 files` and a bare `At most two.` are ordinary prose and leave the card unlimited. Once that many are ticked, the other rows are drawn muted but still respond: the extra tick enters the answer, and **Send** asks once with **The question asks for at most 2; 3 are selected.**, **Keep only 2** and **Send 3 anyway**, the second needing one more press. A cap never makes a question multiple — only wording such as **Select all that apply** does, and turning **Multiple** off removes the cap. A draft that already holds more letters than the cap keeps the first ones and says **Kept the first 2 (the question's limit)**.

<img width="800" alt="A card whose answer is over the limit: the warning The question asks for at most 2; 3 are selected, above Keep only 2 and Send 3 anyway." src="docs/images/readme/r16-pick-limit.png">

### Dock the card beside the conversation

On a wide window in the web client the card's header offers **Dock to the side**: the card moves into a panel beside the conversation with the same answers, draft and **Send**; closing the panel brings it back without losing the draft. The first card docks only after you choose it, and the choice lasts until you reload the client.

<img width="800" alt="The answer card in its own pane to the right of the conversation, with Q1, Q2 and Q3 ticked and 3/3, and Send 1A 2A 3B at the bottom." src="docs/images/f-15-dock.png">

### Approvals count as waiting

When an agent stops for permission to run a command, the conversation appears in **What I said** under **Waiting for you** as a row, **Approval needed · execute**, with the tool name when the host supplies one and, when it records the request time, how long it has waited. It counts in the workspace badge and the **What I said** total, and a sub-agent's request appears indented under its parent as **Sub-agent · Cache choice** with the tool name when available.

<img width="800" alt="The What I said waiting list with a Production deploy row reading Approval needed · execute." src="docs/images/readme/approvals.png">

### Allow once or Deny from the list

When a waiting **tool** request carries text the list can show, and either a clear one-shot pair or no provider actions, the expanded row offers **Allow once**, **Deny** and **Open conversation**; such a request uses Paseo's own one-shot defaults, so nothing is allowed for the session and no updated input or permissions are sent. A plan, a question or a mode change offers only **Open conversation**, the request text stays in memory, and while a sub-agent's lead is still running the row says **The lead agent may handle this** and hides the buttons.

<img width="800" alt="The Staging migration approval row expanded in What I said: the request, the command and Allow once, Deny and Open conversation buttons." src="docs/images/f-17-approval-act.png">

### A sub-agent's question reaches the parent

A helper agent's lettered question now appears in the parent's waiting list as an indented **Sub-agent · Cache choice** row under **Release train**, with the child's title and question. Pressing it opens the child, and your answer goes to the child, never to the parent. Background helpers stay hidden, and the conversation counts once in the badge.

<img width="800" alt="A Release train group heading with an indented Sub-agent · Cache choice row underneath it." src="docs/images/readme/subagent.png">

### What this conversation already decided

Above the question, one grey line shows what this conversation already settled: **Decided here: Postgres · Monday**, at most three short items and then **+N**. Press it for the date, the question and the chosen option; a several-answer decision shows **A, C**. With no decisions the card is unchanged.

<img width="800" alt="An answer card with the grey line Decided here: Postgres · Monday above the question tabs." src="docs/images/readme/decided-here.png">

### What this project already decided

Under **Decided here**, a second grey line reads **This project: Postgres · Mon**: a decision another conversation in the same project made about a related question, with the option it chose and the weekday. Press it for the date, the conversation, the question, the options that card offered and **Your answer then: A**. Related means the question or one of its options shares at least two strong terms with the earlier one — a Latin word of four letters or more such as `Postgres`, or a three-character run of Han characters such as `数据库` — while generic words (`test`, `build`, `file`, `user`, `update` and the like) and grammar characters do not count; one shared word is not enough. The line previews two decisions and says **N more** for the rest, where N is the number left over, and the opened list holds every match from the last 90 days, newest first. It never preselects, sends or records anything; it has no switch of its own, and it lives in the same context block as **Decided here**, so turning those lines off or opening a card without that block hides it. This line only adds another conversation's related decision: a question this project asked before belongs to **Last time**, and this conversation's own answers belong to **Decided here**.

<img width="800" alt="The answer card with the grey line This project: Postgres · Mon above the question." src="docs/images/readme/r16-project-decision.png">

### What the agent did with your answer

After you send, the receipt can add the outcome of the first completed turn: **Done 18:52 · 2 files · 3 commands (1 failed)**, **Failed** or **Canceled**. It counts files edited or written, shell commands and failed tools, without file paths by default. It never says your answer caused the work, and a long-running turn still says **No new activity**.

### Answer several cards in a row

**Answer queue** opens from **What I said**, from a notification, and from the host's command center when the host has one (on a Mac that list is usually **⌘K**). Opened from a notification, the card is that conversation, the list scrolls to the row and highlights it, and the header reads **From notification: <title> · answering**. A normal opening still starts at the oldest waiting card. Press any row to switch. Every card has **Skip for now**: a skipped card stays in the list and moves to the end for this visit. When every remaining card is skipped, the queue says **You skipped N questions** (or **You skipped 1 question**) and **Go through them again**, which restarts from those cards. On the web, **J** and **K** move between cards and **L** skips; inside the list the arrow keys also move. These keys do nothing while you are typing, including in **Other**, and nothing while an input method is composing. Switching or skipping during the five-second hold cancels that hold and keeps the draft; a send already being checked or handed to the host is not interrupted. Each row shows the conversation title, cut before the counts, with **3 questions · 2 h** on the right, and on the second line the workspace name and the first question's title. If the workspace name is missing, that part is left out, with no empty separator. The list grows with the rows up to about 40% of the screen. Before sending, the queue still re-checks that the question is waiting; **Undo** still takes back that card only.

A notification whose conversation is in its undo hold or is already sending still opens that card; it is not reported as answered. Until a finished scan says the conversation is absent, the queue does not say **The question from the notification was already answered**. A partial or failed scan that has not found it leaves picking and skipping usable; once the row is in the scan, or the scan has finished, the queue lands and those controls wait for that landing. When a finished scan does say it is gone, the header says it was already answered. If you had already picked another card, you stay on it, countdown included; only when no card is open does it fall back to the oldest waiting card. A later scan that finds the notified conversation still lands on it. The notification carries the conversation only, not which card inside it, so a newer waiting card in the same conversation is the one you get.

<img width="800" alt="The Answer queue: each waiting row shows the conversation, question count, wait, workspace and the first question in plain words, above the selected card." src="docs/images/readme/r78-answer-queue.png">

### One workspace at a time in the Answer queue

When more than one workspace has a waiting card, a row of buttons above the queue reads **All 5**, **Alpha 2**, **Beta 2**, **Detail 1**. The numbers count conversations, not questions: a conversation with three questions counts once. Choosing one narrows the list to that workspace; a card you send or dismiss there takes its row out and the numbers drop at once, while **Skip for now** leaves them alone. A card that is counting down or already sending is not hidden when you switch, and leaving the queue and opening it again starts on **All**. A notification that names a conversation in another workspace brings the queue back to **All** so that card is shown. Two workspaces with the same name are told apart by the last part of their folder.

<img width="800" alt="The Answer queue with the buttons All 5, Alpha 2, Beta 2 and Detail 1 above five waiting rows." src="docs/images/readme/r15-queue-workspaces.png">

### Let the agent check past decisions

With **Let the AI look up what this project already decided** on (the default), an agent gets one read-only tool that answers from Clear Chat's own decision ledger for this project, within the last 90 days by default. It returns letters and option text, never your notes or raw messages, and writes nothing to your project folders.

### Counts in the sidebar

Each workspace row in the sidebar shows how many conversations are waiting for your answer or a permission, and the **What I said** row shows the total. The badge is not a button.

<img width="800" alt="Workspace rows in the sidebar with unanswered counts" src="docs/images/readme/sidebar-counts.png">

### A receipt after you answer

After you send, the button turns into a short receipt: **Sent**, then **Picked up at 13:24** once the agent starts on your answer. After ten quiet minutes it says **No new activity for 10 minutes** and offers **Open conversation**.

<img width="800" alt="The receipt above the message box after an answer is sent" src="docs/images/readme/receipt.png">

### How you answered last time

When the same question comes back in the same project, a grey line under it shows your earlier answer, for example **Last time (Dec 2, “Move orders to Postgres”): A — Yes — one window, no dual writes**. Beside it, **Use last time's B** (or **A, C**) selects the option with the same text here and only selects: nothing is sent and no note is copied. Press the line to see the earlier question and all its options; nothing is preselected.

<img width="800" alt="A docked Answer card with a repeated question: the grey Last time line reads A — Redis, and Use last time's A is beside it." src="docs/images/f-18-reuse.png">

### What I said

**What I said** opens from the sidebar header: a calendar of the days you typed, a search over everything you said, **Copy** and **Quote** on every row, and a list of the questions still waiting.

<img width="800" alt="The What I said screen with a calendar and a search box" src="docs/images/readme/what-i-said.png">

### Fold an answer-card answer

A message that is only an answer sent from the card — no note, no **Other** text, and a decision record for the same conversation and time that matches the text and carries the card's send mark — folds to one line, such as **18:32 · Answered 2 questions · 1B 2A**. The count is questions, so a several-letter answer is still one question. Press the arrow to show the original text with **Copy** and **Quote**; press again to fold. **Copy** on the folded line copies the original text. **Fold answer-card answers** at the top of the page is on unless you turn it off, and the choice is kept. Search still matches the original text and tags a confirmed hit **Answer-card answer**; search results are not folded. The same letters typed by hand, a note, **Other**, a time or conversation that does not match, two identical messages at the same instant, or a day whose ledger is not finished, stay as ordinary rows. An older record that only says the text looked like a card, without the send mark, is not folded.

### Shorter rows, and a name for the decision dot

Titles take one line and end in an ellipsis; the full title stays in the screen-reader label. **Copy** and **Quote** sit at the end of the row as **Copy · Quote**, each still a 44-point target. On a wide web window they appear when the pointer or keyboard focus is on the row; on a narrow window and on the native layout they stay visible. This is the calendar day list, Today and search. Beside the heat legend, **Has decisions** names the dot. A day's tooltip and screen-reader label include the count, such as **Dec 3 · 43 messages · 2 decisions**, and leave that part out when there are none. The dot itself and the navigation are unchanged.

<img width="800" alt="What I said: a card answer folded into one line, Answered 1 question · 1A, under a typed message, and Has decisions beside the calendar legend." src="docs/images/readme/r78-my-messages-fold.png">

### Conversations the scan did not reach

**Waiting for you** still says how many conversations were not checked, and now names up to three of them: **Not checked: A, B, C** and **(and 2 more)** when there are more. Press a name to open that conversation. An empty title reads **Untitled conversation**. A host that cannot open a conversation shows the name as plain text. **Check these again** rereads only those conversations, including names that did not fit on the line. It keeps the same limits: 1.5 seconds for the whole answer, one second per read, and four reads at once. It does not reread the other timelines and does not rescan approvals. What it confirms is merged into the list and the sidebar counts; anything still unread stays under **Not checked**. When a finished scan has no waiting rows and nothing unchecked, the block says **Only conversations active in the last 7 days are checked**. When there are waiting rows, that sentence sits behind **?**. An empty list that is not finished yet keeps the old status line and does not show that sentence. Pending approvals are not limited to those seven days.


### This week's decisions

Under **Only decisions**, press **This week** for the decisions of the local Monday-to-Sunday week, grouped by day and then by conversation. **Copy as Markdown** and **Copy as CSV** put the whole list on your clipboard for a note, a ticket or a report.

<img width="800" alt="The This week list of decisions with copy buttons" src="docs/images/readme/week-decisions.png">

### Question notifications and reminders

When a reply is waiting, Paseo can send one notification that names the conversation and shows up to three options from its first question, as in **2 questions · Which rollout? · A Full · B 10% · C 1%**. If it is still waiting 30 minutes later, one reminder follows, with an optional second at two hours; both carry the same option preview. **Quiet hours** hold reminders at night, and **No more reminders today** on a waiting row stops them for that reply or for its whole workspace.

<img width="800" alt="The notification and reminder settings" src="docs/images/readme/settings.png">

### Turn off reminders for one reply

**No more reminders today** on a waiting row asks first: it opens **Only this one**, the first and default choice, and **Whole workspace**, which behaves as earlier releases did. **Only this one** stops the reminders for that reply until local midnight; the last choice you make wins, so choosing **Whole workspace** and then **Only this one** narrows the mute to that row, and the row returns to its wait order. The row then reads **No more reminders for this reply today** or **No more reminders for this workspace today**. The reply is recognised by its conversation, its own text, and the last user message it answered, so a Paseo restart keeps the mute and a newer reply in the same conversation is reminded normally. The first notification for a new question is unchanged, in timing and in wording.

<img width="800" alt="A waiting row opened into the reminder menu: Only this one with its hint highlighted above Whole workspace." src="docs/images/readme/r15-reminder-one.png">

### Answer while the agent is still working

On a host that can queue messages, when a reply starts running before you have answered, once every question is answered, the card's main button becomes **Queue · sends after this turn** (a partly answered card shows **Queue answered (2/3)**): your answer waits behind the turn instead of interrupting it. Once the host’s queue lists the message, the card says **Queued** and offers **Withdraw**, and the answers unlock only after the host confirms the message is gone. On a host that cannot queue messages, the card stays hidden during the turn, as before.

<img width="800" alt="An answer card for a running turn after the answer was queued: the footer reads Queued with a Withdraw button, and the queued 1A sits above the message box." src="docs/images/readme/r910-queue-while-running.png">

### Options after H

When a question lists more than eight options, the card draws A–H as buttons and puts the later letters on one line: **Also I, J — not shown as buttons. Use Other or reply in the conversation.** The letters after H are not folded into H's text; **Other** and a reply typed in the conversation keep their usual meaning.

<img width="800" alt="An answer card with A–H buttons and one line reading Also I, J — not shown as buttons. Use Other or reply in the conversation." src="docs/images/readme/r910-options-past-h.png">

### Waiting, working, still holding — and which AI each row is

**What I said** opens with three groups: **Waiting for me** holds questions and approvals, **Working** holds conversations running right now, and **Still holding** holds conversations with background work still going after the turn. An empty group says **None**; **Still holding** is left out when no snapshot reports background work. Waiting, status and Answer queue rows carry the host's provider icon before the name, so a mixed workspace shows which AI each row belongs to; a provider without an icon stays plain.

<img width="800" alt="The three status groups in What I said, with a provider icon before each conversation name." src="docs/images/readme/r910-status-groups.png">

### What came of each decision

Under a decision in **What I said**, one line says what happened in that turn: **Changed: src/app.ts**, **No files changed**, **This turn failed**, **This turn was cancelled**, **File list incomplete** or **In progress**. At most three file names are shown, then **and N more**; a file outside the project shows only its name.

<img width="800" alt="Two decision cards in What I said, their outcome lines reading Changed: src/app.ts and This turn failed." src="docs/images/readme/r910-decision-outcome.png">

### Copy today's handoff

With this week open in **What I said**, **Copy today's handoff** puts a plain-text summary on the clipboard: **Decided today** with today's decisions, then **Still waiting** with every waiting question and approval, including rows folded out of sight. If the copy fails, the button reads **Not copied** until the pointer or focus leaves, or you try again.

<img width="800" alt="Copy today's handoff above the waiting list, with the week's decision cards beside it." src="docs/images/readme/r910-day-handoff.png">

### A newer question waits its turn

If another question arrives while the answer panel is open, the panel keeps the card you are on and shows **A newer question is waiting · Show it**. Choosing it switches to the newest card without clearing the draft you already typed.

<img width="800" alt="An open answer panel still on the earlier card, with the link A newer question is waiting · Show it inside the card above the question." src="docs/images/readme/r910-newer-question.png">

### A narrow panel that keeps the first option and Send in reach

When the web panel opens, the keyboard focus lands on the recommended option, or on the first option when none is recommended. On a narrow sheet the question and options scroll inside the card while **Send**, **Send answered** and **Undo** stay pinned at the bottom; the **Other** field grows to about six lines and then scrolls inside itself.

<img width="800" alt="A narrow answer sheet with option A selected and Send 1A pinned at the bottom." src="docs/images/readme/r910-narrow-send.png">

### Saved phrases land in the message box

A **Saved replies** phrase still inserts at the cursor in the message box without sending; in the floating panel, choosing one now closes the panel so you can see and edit the draft.

<img width="800" alt="A saved reply being inserted into the message box after the answer panel closes." src="docs/images/readme/r910-phrase-insert.png">

### Code blocks and tables on the card

A code fence between the question and its options is now drawn on the card as a block: monospace, not bold, on its own background, scrolling sideways and, after about eight lines, up and down. A line that starts with `-` or `+` keeps its diff colour. Consecutive table rows in a question are drawn in the same block instead of a line of bold pipes, and the pipes stay as text rather than becoming columns. A fence hanging under an option moves out of the row into the same block, so a long diff no longer stretches one option. The letters inside a fence are still not options, an unclosed fence still does not make a card, and the answer, the draft and the decision record keep the original text. The block is labelled **Code block** or **Table** for a screen reader.

<img width="800" alt="The Answer queue on the Lock change card: the question, a diff block with a red minus line and a green plus line, then options A Keep the old lock and B Take the next lock." src="docs/images/readme/r1112-code-block.png">

### Add a note or change the answer after sending

Once the five-second undo has passed, the read-only card adds **Add a note** and **Change answer** under **Answered in the chat: 1A**. **Add a note** opens one line, and **Send** waits until it has text; **Change answer** reopens the options. Either one still waits five seconds, then posts a new message — `Note: Ship after the freeze window ends.` or `Change to: 1B` — and leaves the message already in the chat alone. A change is recorded as a later decision in this conversation; the earlier one stays. The two buttons appear only on the latest answer of a conversation that is still open: an ended card, an archived or closed conversation, or a newer question takes them away.

<img width="800" alt="The read-only card in Release plan: option A ticked, Answered · read-only, Answered in the chat: 1A, and Add a note and Change answer below it." src="docs/images/readme/r1112-followup.png">

### An answered card stays readable

An answered card is no longer drawn at 55% opacity. The question, the options and **Answered · read-only** keep their normal colours, and the chosen option keeps its tick. A screen reader finds each read-only option as a radio button, or a checkbox on a several-answer question, named **B: Wait for review**, hears whether it is selected and is told **This option can’t be changed.** The rows still cannot be pressed; the two actions above are the only way to add to or change the answer. Muted text on the card is also adjusted to the card's own background instead of being used unchanged.

<img width="800" alt="The read-only card in Release plan: option B ticked, Answered · read-only in its normal colour, and Answered in the chat: 1B." src="docs/images/readme/r1112-answered-card.png">

### When a choice may not be saved

The card no longer looks fine while a setting write failed. If Clear Chat could not store your choice, one line under the card says **This choice may not be saved. Details are in Settings.**; the raw error stays on the settings page, and **Send** keeps working. The line goes away after the next successful save. If a saved draft cannot be read back, the card says **This draft could not be read back. Please choose again.** and does not guess the letters; choosing again clears it.

### Pin one option sentence

On an editable card, a selected option of at least twelve characters offers **Pin this option**. The sentence is remembered on the host: when another card, in any conversation or project, has an option with the same text, a grey line reads **You pinned: Postgres primary cluster**, and **Select A** selects that option on this card only — nothing is sent. **Unpin option** clears it, and the settings page shows the pinned sentence with the same button. Short options such as **Types** or **No** cannot be pinned, so the line does not light up everywhere.

<img width="800" alt="The Export choice card in the Answer queue: You pinned: Postgres primary cluster, Unpin option, option A Postgres primary cluster selected, and Send to Export choice." src="docs/images/readme/r1112-pinned.png">

### The keyboard lands on the options

Opening the Answer queue puts the keyboard on the recommended option, or on the first option when none is recommended; **J** and **K** move to another card and the focus follows to that card's options, so a letter answers without a mouse. The docked panel does the same when it opens beside the conversation, except when you are typing in the message box. While a card is open, the queue shows one line: **J / K to switch cards. Press an option’s letter to choose it.**

### Approvals are named by kind

A waiting request now says what it is: **Plan waiting for approval**, **Question waiting for an answer**, **Mode change waiting**, or **Approval needed · execute** for a tool. A plan, a question or a mode change offers only **Open conversation**; **Allow once** and **Deny** stay with tool requests. A question request no longer gets a second notification from Clear Chat, because Paseo already announces its own question card. If the conversation whose card you are on also has a plan or a question waiting, the card adds one line, **This conversation is also waiting for you: question**, with **Open conversation**; it never approves from the card.

<img width="800" alt="What I said with two waiting rows: Release plan expanded to Question waiting for an answer, Choose a release channel, and Open conversation; Deploy check reads Question waiting for an answer." src="docs/images/readme/r1112-approval-kind.png">

### Filter this conversation's decisions

The **Decided here** list gains a filter box. Two characters or more keep the decisions whose question or chosen option contains them, using the same normalisation as the rest of the card; an empty box shows every decision, and a filter with no hit says **No matching decisions**. It filters this conversation's list only: it does not search the rest of **What I said** and does not jump to a message.

<img width="800" alt="The Decided here dialog with review typed in the filter and two rows left, both reading B — Wait for review." src="docs/images/readme/r1112-decided-filter.png">

### The conversation you are looking at comes first

**What I said** now puts the workspace of the conversation you are looking at first in the waiting list, when the page can tell which conversation that is. The rest stay oldest first, and a workspace you silenced with **No more reminders today** moves below the others for the day without leaving the list or the counts. When the page cannot tell which conversation is in front, only the silenced workspaces move.

### Approvals do not notify by default

The first approval row that Clear Chat would notify about carries one line, **Approvals don't notify by default. Turn it on in Settings.**, with an **×** to put it away; pressing the line opens the plugin's settings when the host allows it. It appears only while approval notifications are off and only until you dismiss it or turn the switch on. A host question row does not carry it, because Paseo already announces that card; when only questions are waiting, the line does not appear.

<img width="800" alt="What I said: the Release plan row reads Question waiting for an answer; below it the Deploy check row reads Approval needed with the line Approvals don't notify by default. Turn it on in Settings. and a dismiss ×." src="docs/images/readme/r1112-approval-hint.png">

## Settings

Everything is in **Settings → Plugins → Clear Chat**. The first switch is **Show an answer button above the message box**: it appears after a reply asks lettered questions, and pressing it opens the card; answered questions are recorded in **What I said** on the left. **Text size** is **Small**, **Default**, **Large** or **Extra large** (0.9, 1, 1.15 or 1.3). The choice applies at once, including on this page, and is saved on the host. The same page still holds the five-second undo, question and approval notifications, reminders, the sidebar counts, the context lines above the card, the receipt, the last-answer hint and its one-tap reuse, and one read-only lookup for the agent. **Fold answer-card answers** is on **What I said**, not on this page. When an option is pinned, this page shows the sentence and **Unpin option**. Every switch is on by default, except **And again after 2 hours** and **Notify me about approvals**. On a host that offers a command center, **Answer queue** is listed with no waiting count, and choosing it opens the queue; a host without that entry point adds nothing and raises no error. Settings are saved on the host and shared by every client connected to it. The full table is in the [guide](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#settings).

<img width="800" alt="The Clear Chat settings page with Text size set out as Small, Default, Large and Extra large, and the first switch reading Show an answer button above the message box." src="docs/images/readme/r78-text-size.png">

## Known limitations

- **The card reads the wording, not the intent.** Checkboxes turn on for phrases such as **select all that apply**, **可多选** and **複数選択**; an unrecognised phrase stays single until you press **Multiple**, and a question that only mentions several answers can be switched back. Turning **Multiple** off keeps the first letter of the run.
- **A typed several-answer message has one compact form.** Type `1A,C` or `1A, C` and the card restores the ticked options and turns **Multiple** on. A comma, a space and then a word — `1A, B is better` — reads as a note on a single answer, and so does a full-width comma (`1A，C`) or two spaces after the comma.
- **A partial send leaves the open questions to the agent.** It can answer them itself or ask again. The card names them; the message carries only the answers you sent.
- **An older Clear Chat knows one letter.** A several-answer record reads as its first letter in a release before this one.
- **Dock needs a wide web window and the host layout API.** Narrow layouts, native tablets and hosts without it keep the popover or the sheet, and the choice is forgotten when the client reloads.
- **Approval buttons depend on the request.** A request without text the list can show, with provider actions that have no clear one-shot pair, or of a kind other than a tool offers only **Open conversation**; a running lead hides the buttons, and that hint cannot confirm whether the lead already acted. A host that does not stamp the request shows **Wait time unavailable**; on Paseo 0.19.1 it did not.
- **A sub-agent's identity is in-process.** A child whose parent label the host cleared is matched from the plugin's own record; after a restart or eviction it can look like an unrelated conversation.
- **Reuse follows option text, not the letter.** A reworded option, an ambiguous match or an already answered question hides **Use last time's …**; it selects only and never copies a note.
- **Notification previews are short.** Up to three options from the first question, each at most four words and 28 UTF-16 units and cut with an ellipsis; how much a phone banner or lock screen shows was not checked.
- **The outcome receipt covers one turn.** Only the first completed turn after the answer counts, and an unknown failure shows **Failed**.
- **Copying code has its limits.** Copying code does not insert a break character; wrapping of a very long span was checked in a component, not in a real browser, and long-press copy on a phone was not checked.
- **A click and a key do different things.** Only a pointer or touch press stays on the question. A letter key or Enter still advances. **Next question ›** is hidden once every question is answered.
- **An uncertain send is not called unsent.** Only a failure before the host is asked, a failure to reach Paseo, or an ended conversation, says the answer was not sent. Anything else uses **The last send may not have gone through.** The raw reason stays under **Details**.
- **The first-card line is easy to miss, on purpose.** It never shows in the Answer queue, never shows when a decision read failed, and never shows again after **Got it** or one completed send. A conversation that already has a decision does not show it.
- **The queue's skip order is this visit.** Leaving the Answer queue forgets which cards you skipped. Picking and skipping wait only while the queue is landing: the notified row is already in the scan, or the scan has finished. A partial or failed scan that has not found that conversation does not lock them. The header never names one conversation while the card is another.
- **Folding needs the card's own send mark.** Hand-typed letters that look the same, a note, **Other**, a duplicate at the same instant, or a day whose ledger is unfinished, stay as full rows. Search hits are labelled, not folded.
- **Text size does not shrink the targets.** Small, Default, Large and Extra large scale the plugin's text, including the settings page. Minimum touch targets and the calendar's seven columns do not get smaller. At Large and Extra large, a compact calendar wraps the conversation ranking. A real phone at 390 points was not measured; the check was the component layout.
- **Unchecked names are a sample.** At most three names are shown; **Check these again** still includes the ones past that. A name opens the conversation only when the host can navigate. The seven-day line does not apply to approvals.
- **Queueing needs a host that can list and withdraw queued messages.** On a host without it, an editable card is still hidden while the turn runs. A missing, failed or mismatched queue read never says **Queued**, and **Withdraw** unlocks the answers only after the host confirms removal.
- **The status groups follow the host's last report.** **Still holding** is left out when no snapshot reports background work, and **Working** reflects the host's running state at its last update.
- **A decision's outcome needs a turn the host recorded.** A restart or an unread turn can leave the line absent; an edit without a file path shows **File list incomplete**, and at most three names are shown.
- **The handoff is two snapshots.** Today's decisions and the waiting list may have been read at different times, and copying refreshes neither.
- **Focus, the pinned footer and the newer-question prompt belong to the web panel.** A saved reply needs a composer to insert into.
- **A saved reply with two Paseo windows open was not checked on Paseo 0.19.2.** On Paseo 0.19.2, with two Paseo windows open in the same browser, whether the text inserted by a saved reply stays in the message box was not verified.
- **Two devices on one card.** If the same card is open on two devices, a save on the other device replaces this device's copy of the host draft. That can remove an in-flight or already-sent record here, or overwrite **Other** text typed here with the older text there; the message already in the chat does not change. A note change alone counts as a save, so it can happen without changing a letter.
- **Notes do not merge between devices.** Each device saves the notes it read plus the questions it edited; a note typed on one device after the other read the draft can be lost when that other device saves.
- **A note is one line of plain words.** Up to 200 characters. Half-width `(` and `)` become full-width `（` and `）` when the note leaves the card, and a bracket that still has no pair becomes the small form `﹙` or `﹚`; the input keeps what you typed. Notes are offered only for letter answers, not for **Other**.
- **Titles only is a reading aid.** It resets on a new card or a replaced reply, and moving to another question hides the explanations you opened there. Folding an explanation shorter than the reveal button does not always make the card shorter. Code inside a hidden explanation has to be shown again before it can be selected.
- **A cleared answer can come back if you reload at once.** The card saves the draft shortly after a change; clearing a question and reloading before that write lands can restore the old answer. A reload after the draft is stored keeps the question unanswered.
- **Esc in the floating panel closes the host panel first.** The inline **Cancel** always cancels the confirmation; Esc cancels it in the docked card. This is Paseo's own panel behaviour.
- **The reply window was not checked against a replaced reply at the same turn.** On Paseo 0.19.2, replacing the reply text at the same turn while the window was open could not be produced. A new reply (a new turn) closes the window as described.

- **Code and tables on the card are plain blocks.** Only a closed fence is drawn, and only between the question and its options or under an option; an unclosed fence still does not make a card, and letters inside a fence are still not options. Headings, lists and images are not drawn, the block is not syntax-highlighted beyond the `+` and `-` lines, and a table is monospaced text with its pipes rather than columns. A very long line scrolls inside the block.
- **A follow-up is a second message.** It appears only on the latest answer of a conversation that is still open; an ended card, an archived or closed conversation, or a newer question removes it. It never edits the message already in the chat, and a note is sent only when it has text.
- **An answered card is readable, not editable.** Its rows are radio buttons or checkboxes for a screen reader, not controls you can press; adding a note or changing the answer are the two actions it offers, and only when they are available.
- **A save warning cannot retry by itself.** The card reports that the last write failed and leaves **Send** usable; the reason stays on the settings page, and the line clears only after a successful save. A draft that cannot be read back has to be chosen again. On Paseo 0.19.2 this line was not produced: it needs a failed settings write or a malformed draft, and the run did not create either without changing the plugin or the host; the unreadable-draft half rests on its component test.
- **A pin is one exact sentence.** It needs at least twelve characters and matches an option by its normalised text, not by meaning or by the question; a reworded option does not match, one pin is kept per host, and **Select** only selects.
- **Queue and dock focus belong to the web client.** The queue takes the keyboard when its card is current, the dock only on the open that follows a closed panel, and neither takes it from a text field. A read-only card takes no focus.
- **Approval kinds follow what the host reports.** A request without a kind still reads **Approval needed**, and plans, questions and mode changes offer no **Allow once** or **Deny** from the list. The line on the card opens the conversation; it does not approve.
- **The decision filter needs two characters.** It matches this conversation's question and option text only, does not search the rest of **What I said**, and does not jump to a message.
- **The waiting order needs to know the current conversation.** When the page cannot tell which conversation is in front, only silenced workspaces move to the end; they stay in the list and in the counts. On Paseo 0.19.2 only the silenced-workspace half was checked; the current-workspace-first half could not be, because the web client cannot identify the current conversation.
- **The approval hint appears once, and only while notifications are off.** A host question row never carries it, so a list with only questions waiting shows no line; the sentence opens settings only when the host exposes that.
- **Command masking follows rules, not the shell.** A value is masked when its name is a known secret name such as `KEY`, `TOKEN` or `PASSWORD`, a known flag such as `--token` or `-u`, a `Name: value` header, or a URL parameter with one of those names. A form outside those rules can still reach the panel and **Copy summary**, for example `--proxy-user`, a password written after `-p`, credentials in a URL that has no user name, or a second level of escaped quoting inside `sh -c`. A command shows its first line only, cut at 120 characters, and a file whose diff the host cut shows its path without `+n −m`.
- **The turn panel describes one page of the timeline.** A turn longer than the page the card read starts where the page starts, so its list can be incomplete, and a file changed without a diff is listed by path only. The panel lists at most 12 files and 8 commands, with a count for the rest.
- **The two context lines can start above the card in a full Answer queue.** Opening a card in a long queue scrolls to the first option, and **Your last message** and **This turn** sit just above that point; the lines are there and open normally once you scroll up.
- **Only this one follows the reply's own text.** A reply the host rewrites in place counts as a new reply, so the reminder can come back. Two clients in different time zones can disagree about when the day ends, and a client on an older release that saves any setting drops the single-reply mutes it cannot read.
- **The workspace buttons count conversations.** A conversation with several questions counts once, and two workspaces with the same name and the same last folder segment still read the same.
- **This project is matched by text and by folder.** A decision counts only when the project directory is exactly the same, so a git worktree is its own project; two shared ordinary words can still tie questions that differ, and the line shows the chosen option and the weekday rather than the question, so open it to check. A question reworded so that it shares fewer than two strong terms, a word of three letters or fewer such as `sql`, a two-character Han subject such as `缓存`, a Japanese subject written only in katakana, or a question with a single shared subject draws nothing. A decision older than 90 days, one without a project, question text or option text, and one recorded before the ledger carried those fields are never shown; the ledger is written by a background scan, so an answer sent a moment ago may not appear yet. The line is drawn only when the card has its context block and is not opened in the Answer queue.
- **Restating sends a normal message.** The request appears in the chat and the agent may answer it however it likes: it can restate, answer, or do something else, and a card that never arrives carries nothing. Answers are carried by question number, wording and option text, not by meaning: a small rewording is accepted, so a changed qualifier can still look close enough to carry an answer (`Deploy now?` and `Don't deploy now?` are one question at the threshold), while a one-word change in Chinese or Japanese can be far enough apart to carry nothing. If what you typed looks like an answer, such as `2B`, nothing is sent and the card asks you to reword it. One request is kept per conversation, only the first later card from the same conversation within ten minutes that pairs at least one question can receive it, and your own answer or draft on the new card is never overwritten. The request and the earlier wording live only in this app session: a reload or a plugin restart loses the banner and the old wording, though the answers carried into the draft are saved.
- **The restatement editor's send button can sit slightly clipped when it opens.** In the checks, at 1440×900 its lower edge was clipped by about 4 px the moment the editor opened; pressing its centre still sent, and scrolling cleared the overlap.
- **A choice cap is read from the wording.** It needs a selection verb right before the phrase and a number from one to eight; wording the parser does not know, a bare `At most two.` or `Up to 2.`, and `at least`, `exactly` or `2 or more` leave the question unlimited. A verb in a sentence about something else can cap a card that did not mean it, which is why a tick is never blocked and Send always offers the override, and a time or size after the number is never a cap. A question that says `pick up to two` without multiple-answer wording starts as a single answer, so press **Multiple** before the cap line appears. In Chinese and Japanese, the screen-reader hint on a muted row still asks you to remove one first, although the row accepts the extra tick. On a keyboard, opening this warning leaves focus on **Send**, and its four buttons draw no focus ring; use Shift+Tab to reach them. A card with more than one over-limit question warns about the first one at a time.
- **A Paseo restart drops a send that is still waiting.** If Paseo restarts while the card is waiting for the message, the pending send is dropped and the card comes back editable with its answers, `The last send may not have gone through. You can send again.` above the question, and no **Check now** to press. The card does not claim the answer was sent.
- **A confirmation that arrives after the card has been given back was not checked on a real page.** In the checks, a send held open for longer than the fifteen-second window was dropped before Paseo could answer, so the card stayed on `The last send may not have gone through. You can send again.` and `The earlier message has now been confirmed as sent.` never appeared. If a send has waited that long, look at the conversation before sending it again.
- **A check that reads the conversation and finds no matching message was not produced on a real page.** The card then reads `The host has not confirmed this message.` and offers **Back to editing**, **Send again** and **Open conversation**, with a warning that a second copy may arrive. It never says the message is missing.
- **What earlier releases' checks covered.** They ran in the web interface of an isolated Paseo 0.19.1 daemon, in English, with a synthetic agent that used no model and no network, at 1440×900. They covered a diff fence and a four-row table on the card, including a block that scrolls sideways and the `+` and `-` colours; **Add a note** and **Change answer** after the undo window, each as a second message with the first one unchanged; the answered card at full opacity, with its read-only options named and marked as selected for a screen reader; the save warning after a failed settings write, with **Send** still usable; a pinned sentence appearing on another conversation's card, **Select** selecting without sending, and a short option not pinnable; the queue opening on the first option, **J** moving to the next card with focus on its options, and the dock not taking focus from the message box; **Question waiting for an answer** with only **Open conversation** and no second plugin notification for a question; the **Decided here** filter matching a question and an option text, **No matching decisions** and a one-character filter; and a silenced workspace moving to the end while its row and the counts stayed. Not checked on that page: **This conversation is also waiting for you** on the card, because a pending question keeps the turn running and the card hidden; the workspace-you-are-looking-at order, because **What I said** cannot see the current conversation in the web client; **This draft could not be read back. Please choose again.**, which was checked only by a component test; the approval hint after the change that keeps it off question rows, where a reading showed it under the first tool approval and no line at all when only a question was waiting; the desktop app; a phone; Paseo 0.18.x; and a real agent provider. Five checks passed on Paseo 0.19.2: sending from the card, sending Other text, queueing from both the card and the Answer queue screen during a running turn, inserting a saved reply and closing the panel, and seeing Send at 390×844. On Paseo 0.19.2 the same web interface was used again: eight of the ten changes passed; the approval-kind check covered tool and question requests only, and plan and mode requests were not produced; the waiting-order change passed for silenced workspaces only, while the current-workspace-first half was not checked because the web client cannot identify the current conversation; the save-warning / unreadable-draft change was not verified on the real page because it needs a failed settings write or a malformed draft and the run did not create either without changing the plugin or the host; and the queue fix passed. On Paseo 0.19.3 the same web interface was used again: the plugin loaded and ran with no error, the five items re-checked on Paseo 0.19.2 passed again, and eight of the ten changes added later passed; the approval-kind check covered tool requests only, because a question request could not be produced on that host, and plan and mode requests were not produced; the waiting-order change passed for silenced workspaces only, while the current-workspace-first half was not checked because the web client cannot identify the current conversation; the save-warning / unreadable-draft change was not verified on the real page for the same reason as before; and the queue fix passed. A finished sub-agent left an **Agent finished** entry in the parent conversation rather than a message from the user, and, in this web-timeline check, **What I said** did not list it as one. Not checked on Paseo 0.19.3: queueing while such a notice is in the conversation, a sub-agent's approval under its parent, whether **What I said** keeps it out when it reads a Hermes conversation's own history, the desktop app and a phone. The six changes in the next release were checked in the same kind of web interface, in English, with a synthetic agent that used no model and no network: on isolated Paseo 0.19.3 the send line before and during the hold, a note typed and kept across a reload, a change of answer that carried it, a queued send that delivered it, unanswering a question, **Titles only** at 1440×900 and 390×844, the reply window and the dismissal confirmation; on Paseo 0.19.2 the send line, the reply window and the dismissal confirmation. Not checked for that release: the host reading the queue and not finding the entry, a slow queue read after a reload that can briefly show **The last send may not have gone through.**, two devices on one card, a reply replaced at the same turn while the reply window is open, the desktop app, a phone, Paseo 0.18.x and a real agent provider.
- **What the previous release's checks covered.** The three changes were checked in the web interface of an isolated Paseo 0.19.3 daemon, in English, with a synthetic agent that used no model and no network: the turn panel at 1440×900 and 390×844, with a file that carried no diff, a failed command, and a key's value and a home path that were masked; the reminder menu, both choices, the narrowing and a daemon restart; and the queue buttons at 1440×900 and 390×844, including a send inside a filter, a countdown while switching, a reopening, and a chip row that scrolls sideways on a narrow window. Not checked: a notification from another workspace (covered by a component test, not the real page); a real `write` tool call, which that host cannot produce, so a file without a diff was used for the same path-only row; whether the 30-minute and 2-hour reminders actually arrive; the desktop app; a phone; Paseo 0.18.x; a real agent provider; and two clients in different time zones. The turn panel, the reminder menu and the queue buttons were checked in the first pass. The queue card's two context lines and the focus return were added later and checked on the final build; the first pass was not repeated on that build.

- **What the 0.19.3.4 checks covered.** All four changes were checked in the web interface of an isolated Paseo 0.19.3 daemon, in English, with a synthetic agent that used no model and no network. At 1440×900: a related decision from another conversation drew **This project: Postgres · Mon** and opened with its date, question and options; an unrelated question that shared one word drew nothing; a decision from another project did not appear; the restatement button sent **Please restate Q2: …** as a normal message, the old card became read-only with its draft kept, and the next card carried Q1 and Q3 with their note under **Restated — earlier wording kept**, with nothing sent; a card whose questions had changed carried nothing and said so; a question reading **Pick up to two files** showed **At most 2 per answer**, let a third tick in, and on **Send** offered **Keep only 2** and **Send 3 anyway**, with **Keep only 2** sending `1A,B`; and a card whose only 'up to 2' was about minutes stayed unlimited. At 390×844 the project line was checked on the first build, and the restated card with its carried answers and the cap with a third tick and the same two choices were checked on the build that followed the fixes. The restatement editor's send button was fixed and checked at both widths on the build that followed the fixes, and the trim of a carried answer that exceeded the new card's cap was checked at 1440×900. An earlier build put the next-question button and the send-error notice inside the question area and scrolls each into view when it appears; both were checked on a real page at 1440×900 and 390×844. The 0.19.3.4 build did not re-run those two rows. At 1440×900 that build also re-ran the project line, the unrelated question, the restated card with its carried answers, the trim and the cap, and checked the restatement editor's send button; the other-project case, the changed-question card and the narrow project line, restated card and cap were not re-run. One check run saw the plugin process exit once; Paseo kept no exit code, so the cause was not determined; after a reload the remaining checks passed. Not checked: the **Send 3 anyway** second confirmation on a real page; the sentence that refuses a request that looks like an answer; the ten-minute expiry; a reload between the request and the new card; more than two related decisions on one line (a component test, not the real page); another interface language; the desktop app; a phone; Paseo 0.18.x; and a real agent provider. That build's real-page readings: at 1440×900 the send-error notice scrolled into view by itself (about 370 px) and the **Next question ›** button scrolled to the bottom of the question area after the first answer; at 390×844 they scrolled about 215 px and to the bottom. Each sat fully inside the question area, clear of the footer. At 1440×900 a second failure scrolled again, a manual scroll up was not undone within five seconds, and a real click on **Next question ›** moved from Q1 to Q2. The restatement editor's send button sent when pressed at its centre. The project line, the unrelated question, the restated card with its carried answers, the trim to the new card's limit and the cap read as in the earlier checks. The send that does not come back was checked again on the 0.19.3.4 build, in four cases: a normal send, which became **Answered · read-only** three seconds after sending and showed no warning within sixteen seconds; a send Paseo never confirmed, where the line and the two buttons appeared at fifteen seconds and a check that could not reach Paseo ended on `Couldn't check whether this message was sent.` with **Back to editing**; the exits, where **Open conversation** returned to the conversation and **Back to editing** kept the answer with the **may not have gone through** line; and a Paseo that answered while the card was still locked, which settled the card as **Answered · read-only** with no contradictory line. At 1440×900 and 390×844 the line with **Check now** and **Open conversation** sat fully inside the viewport, clear of the footer; a restatement sent a normal message and raised no such line within twenty seconds. Not checked on the 0.19.3.4 build: **Check now** after a Paseo restart, because a restart drops the pending send and the card comes back editable with no **Check now** to press; and a confirmation that arrives after the card has been given back, because a send held that long is dropped before it can be confirmed. A check that reads the conversation and finds no matching message was also not produced on the 0.19.3.4 build.

More known limitations, including what this version's checks did not cover, are in the [guide](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#known-limitations).

## More

- [Guide](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md) — using the card and **What I said**, the full settings table, install details
- [Known limitations](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#known-limitations)
- [Privacy and data on the host](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#privacy-and-data-on-the-host)
- [FAQ](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#faq)
- [Troubleshooting](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#troubleshooting)
- [Upgrading from Beautiful Chat](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#upgrading-from-beautiful-chat)
- [Changelog](https://github.com/jasonhnd/paseo-clear-chat/blob/main/CHANGELOG.md)
- [Report a problem](https://github.com/jasonhnd/paseo-clear-chat/issues/new/choose)
- [License (MIT)](LICENSE)

Clear Chat is based on Beautiful Chat by ABorakati, under the MIT License; the original copyright notice is kept in the license file.
