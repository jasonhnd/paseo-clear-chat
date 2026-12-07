<p align="right"><b>English</b> | <a href="https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md">简体中文</a> | <a href="https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.ja.md">日本語</a></p>

<p align="center">
  <img width="72" height="72" alt="Clear Chat icon" src="../images/icon.png">
</p>

<h1 align="center">Clear Chat — Guide</h1>

<p align="center">How the answer card, <b>What I said</b> and the settings work, with install details, known limitations and answers to common questions. For the short introduction, see the <a href="https://github.com/jasonhnd/paseo-clear-chat/blob/main/README.md">README</a>.</p>

## Answer card

A reply that asks lettered questions gets a button above the message box once that reply has finished. It carries the progress and the wait, for example **0/2 · 4m**; when the wait cannot be read it stays **Answer 0/2**. On a desktop, hovering shows the full name, **Answer card · 0/2 answered · waiting 4 min**; on a narrow screen the panel opens with that full name as its title. Press it to open the whole card in a panel; on a narrow screen the panel rises from the bottom. In the desktop panel the question area scrolls inside the card, and the progress line and **Send** stay in one row at the bottom, so **Send** is visible without scrolling the panel; when the partial-send controls are showing, they replace that progress line. Choose your answers there and press **Send** on the card: the message goes to the chat as if you had sent it, and the message box keeps what you were writing. The count follows your answers (**1/2 · 4m**), closing the panel keeps them, and after **Send** the card is no longer shown: the button becomes a short receipt, and a newer answer card takes it back. If you send an ordinary message with part of the card answered, the button stays above the message box with that progress; pressing it opens the card with **Continue answering**, and that button restores the saved draft. The button belongs to the conversation on screen, so switching chats shows that chat's own card, or none.

<p align="center">
  <img width="520" alt="The answer card button above the message box, showing Answer 0/2" src="images/answer-pill.png">
  <img width="360" alt="The answer card open in Paseo: options A to D, saved replies, and a send button that names the missing question until every question is answered" src="images/answer-card.png">
  <img width="320" alt="The answer card as a bottom sheet on a 390-wide screen" src="images/answer-sheet-narrow.png">
</p>

Open **Settings → Plugins → Clear Chat**. The page heading is **Clear Chat**; the first settings card is titled **Answer card**. The switch **Show an answer button above the message box** is on when the settings file has no stored value. A stored on or off value still wins. The note under that switch says: “It appears after a reply asks lettered questions; press it to open the answer card. Answered questions are recorded in What I said on the left.”

The card's controls are:

A reply is recognised only when it has numbered questions, each with at least two lettered options (`A`–`H`, including full-width `Ａ`–`Ｈ`), and either a recommendation mark or a short-reply hint such as “reply with” or “answer with”. Lines inside code fences and quotations are ignored. Letters must move forward in each question (`A` then `C` counts; `B` then `A` does not). A mark such as `（推荐）` or `(recommended)` is read; “not recommended” and `不推荐` are not. A line that starts with a recommendation marker and names one option marks that option and is not part of the option above it: `Recommended: A`, `推荐：A`, `推荐B`, `我推荐 A`, `建议：A`, `おすすめ：A`, `推奨：A`, and `I recommend A` all count. The marker may carry a question number, as in `推荐：2A`, and then it names that question’s option; without a number it belongs to the question it sits under. The line may end with punctuation or one short parenthetical note, and it may be bold. A marker inside a sentence, or prose that keeps going after the letter (`Recommended: A because …`, `推荐A方案`), stays ordinary text, as does `不推荐：A`.

1. Choose an option by clicking it, or, with focus inside the card, press its letter. You can also move with **↑/↓** and press **Enter**. Keys typed in Paseo's input box stay in that box.
2. Choosing an unanswered question moves to the next unanswered question. The last choice moves focus to **Send**. Until every question has an answer, **Send** names the missing question and cannot be used.
3. The questions are numbered steps. Up to three show **Q1 Q2 Q3** with the current one highlighted; four or more show **‹ 2/5 ›**, where the arrows move one question and pressing the position opens a list of every question to jump to. An answered step that is not current shows `✓` and the answer text, labels wrap instead of scrolling sideways, and changing an answered question stays on that question.
4. To write your own answer, choose **Other**. Press **Enter** to confirm and move on, or **Shift+Enter** for a new line. Choosing a character with an input method does not confirm. An empty answer shows a prompt.
5. **Send** shows the letter indexes, such as `1B 2A`. A written answer is included in the message as you confirmed it. In the desktop panel a written answer is previewed above the footer row in at most two lines: the whole answer index, then the start of the first written answer; the message that is sent keeps the full answer. After a successful send the card is no longer shown and the button becomes a receipt strip; the message in the chat, for example `1B 2A`, is your answer.
6. If an ordinary list was mistaken for questions, press **Not options** and then **Yes, close**. That reply stays dismissed after reloading. The button is not shown while sending.
7. Saved replies that you edit on the settings page appear on the card as buttons. In the desktop panel they sit below the options and scroll with the question. Choosing one inserts the phrase at the cursor and does not send.

A bare letter inside a sentence (for example “wait a moment”) is not treated as an answer. A numbered token such as `1A`, `2b`, or `Q1A` still counts, including when punctuation sits against it (`1A.`). A message that is only an answer is unchanged, including a single-question reply whose whole message is `b`. A message such as `Plan 2B` can still be read as an answer.

### Code blocks and tables on the card

A closed code fence between the question and its options is drawn as a block instead of disappearing: monospace, not bold, on the code surface, scrolling sideways and, after about eight lines, up and down. A line that starts with `-` or `+` keeps its diff colour. Consecutive pipe rows in a question are drawn in the same block as a table, with the pipes kept as text rather than laid out as columns. A fence that hangs under an option moves out of the option row into a block beneath it, so a long diff does not stretch one row; the option is still recognised by its own text. Letters inside a fence are still not options, an unclosed fence still makes no card, and the sent message, the draft and the decision record keep the original text. A screen reader hears the block labelled **Code block** or **Table**.

### Dock the card beside the conversation

On a wide window in the web client, the card's header offers **Dock to the side** when the host offers a workspace split. The card moves into a panel beside the conversation with the same answers, draft and **Send**; the question area scrolls inside the card while the send controls stay at the bottom. Closing the panel returns the card to the button above the message box with the draft kept.

The choice belongs to the conversation and the client session: a conversation's first card is never docked by itself, later cards there open docked while the window stays wide, and a reload forgets the choice. Narrow layouts and hosts without the workspace layout API keep the popover or the sheet. A card tab the host restores without an active dock is closed once the layout is available; if the host never allows closing it, the tab is left for you.

<p align="center">
  <img width="800" alt="The answer card in its own pane to the right of the conversation, with Q1, Q2 and Q3 ticked across the top, 3/3 beside them and Send 1A 2A 3B at the bottom." src="images/f-15-dock.png">
</p>

### How long the card has waited

The button above the message box carries the wait next to the progress: `0/2 · 4m`. Its full name — shown on hover and read by a screen reader — is `Answer card · 0/2 answered · waiting 4 min`. Under a minute the short form is `<1m`; then minutes, hours, and days. The panel repeats the wait on its own line, `Waited 4 min`, and turns that line to the warning colour once the reply has waited thirty minutes or longer; the button’s own text colour does not change. The wait is measured from the reply that asked. An answered card shows no wait, and a card whose answer is being sent shows none either.

### The recommended option

When the reply marks one option as recommended, the card puts a **Recommended** label on that row. Opening the panel on a desktop moves the keyboard focus to that option and scrolls it into view, so **Enter** chooses it. Moving the focus yourself works as before, and choosing another option is unaffected. The forms of the marker line that count are listed above.

### Five seconds to undo a send

**Send** no longer sends at once. The card holds the answer for five seconds and reads `Sending in 5s`, with **Undo** and **Send now**. **Undo** puts the card back with your answers kept and sends nothing; **Send now** sends immediately. If you type in the chat during the countdown, the card still sends the answer it captured when you pressed **Send**, and your typed message stays in the conversation.

The hold is controlled by **Hold sends for 5 seconds so you can undo** on the settings page, and it is on when no value is stored. Turning it off makes **Send** send at once; turning it off while a countdown is running does not cancel that countdown.

<p align="center">
  <img width="760" alt="The Clear Chat setting “Hold sends for 5 seconds so you can undo”, switched on." src="images/d-03-settings-hold-switch.png">
</p>

The answer a card sent is stored with the card’s draft, so after a reload a message you type is not taken as that card’s answer. A countdown a reload stopped sends nothing, and the card is waiting again with your answers; a send that was already leaving when the page went away is checked against the conversation for up to fifteen seconds, and the card then says `The last send may not have gone through. You can send again.` when it cannot confirm it.

### After the undo window: a note, or a change

Once the five-second hold has passed, a read-only card that is the latest answer in a conversation that is still open adds **Add a note** and **Change answer** under the answered line. **Add a note** opens one line and **Send** waits until it has text; **Change answer** reopens the options. Both wait five seconds again, then post a new message — `Note: Ship after the freeze window ends.` or `Change to: 1B`, with the prefix in the interface language — and leave the message already in the chat alone. A change is recorded as a later decision in the conversation, and the earlier one stays. An ended card, an archived or closed conversation, or a newer question removes both buttons.

An answered card is no longer drawn at 55% opacity: the question, the options and **Answered · read-only** keep their normal colours, and the chosen option keeps its tick. Each read-only option is exposed to a screen reader as a radio button, or a checkbox on a several-answer question, named **B: Wait for review**, with whether it is selected and the hint **This option can’t be changed.** The rows are still not pressable; the two buttons above are the only way to add to or change the answer.

If a settings write fails, one line under the card says **This choice may not be saved. Details are in Settings.**; the raw reason stays on the settings page, **Send** keeps working, and the line goes away after the next successful save. A saved draft that cannot be read back says **This draft could not be read back. Please choose again.** and is not filled with guessed letters.

### What led to the question

The card reads this context from the same timeline page as the reply, so the pill and the full card show the same lines. **Your last message** never takes a machine message or a blank one for the question, and the stored text stops at 4,000 characters. **This turn** counts `tool_call` rows between your message and the reply; a file counts once per turn when an `edit` or `write` detail names a path, and a sub-agent's inner actions are not separate rows. Counts describe the page, not the whole conversation: a turn longer than the page starts where the page starts and gets no context. A page that does not carry the message that began the turn shows nothing rather than an unverifiable count.

### Files and commands behind the turn

The **This turn** line is a button. It opens a read-only panel built from the same stored context, so the panel keeps no diff body and no command output: **Files** lists each changed path, with `+n −m` only when the diff has countable hunks, because a diff the host cut would present a lower bound as exact; a line under the files counts the files the turn read; **Commands** lists each command's first non-blank line, masked and cut to 120 code points, with its exit code, and a non-zero exit uses the warning colour. A command that carried no exit code reads `exit —`. A file changed without a diff is listed by its path alone. A home-absolute path loses its home prefix and another absolute path keeps its last two segments, so a local user name never reaches the panel. The panel and **Copy summary** read one masked result, so the screen and the clipboard cannot disagree; masking covers known secret names, flags, headers, URL parameters, `-u`/`--user` and a quoted `sh -c` body, and the rules are listed in **Known limitations**. Closing the panel returns focus to that line on the web, so a letter key answers without another press; a native card does not move focus. A narrow sheet draws the short line **3 files · 2 commands** and opens the same panel. An Answer queue card carries the line too, published from the same read that draws its **Your last message** line, and a card with no tool calls draws no **This turn** line; its **Your last message** line can still be there.

### A receipt after you answer

The receipt starts only after the undo window has passed and the host accepted the message. It follows the agent's own status and last-activity time, never the timeline; its display state is not saved, while the send time and the confirmed answer live in the answer draft and rebuild it after a reload. One timer serves every tracked card, armed for the earliest pending deadline. A pickup stands even if the agent later turns idle; a later error or closed state is still shown. **Open conversation** focuses that conversation's composer through the host; a host that exposes no composer for the agent has no open action from the receipt. With the switch off, a sent card leaves no button.

### How you answered last time

The hint costs one daemon call per card open. The daemon keeps one copy of the decision archive and a per-project index, both dropped when the ledger's decision revision changes, so opening another card re-reads the month files only after a decision was written. Options compare by their own text, not by their letters. A record whose letter matched no option, or that has no stored question and options to compare, never matches. An unreadable ledger or a missing RPC draws no line and reports no error.

### What this project already decided

Under **Decided here**, the card adds **This project: Postgres · Mon**: a decision another conversation in the same project made about a related question, with the chosen option and its weekday. Related means the question or one of its options shares at least two strong terms: a Latin word of at least four letters (`Postgres`) that is not a generic word (`test`, `data`, `code`, `build`, `file`, `user`, `update`, `change`, `value`, `main`), or a three-character Han run (`数据库`) that contains no grammar character (`的`, `个`, `这`…), with common question windows such as `要不要` or `为什么` ignored. A single shared term is not enough, and overlapping windows of one phrase count once. At most two are shown on the line, with a count of the rest; pressing it opens every match with its date, conversation title, question and the options it offered. The line never preselects, sends or writes anything. It has its own daemon read: if that read fails, **Decided here** still draws. It takes the same **card top context** switch as **Decided here**: turning it off hides both lines, and there is no separate setting; the settings row **Let the AI look up what this project already decided** controls the agent's own lookup tool, not this line. This conversation's own decisions stay in **Decided here**, and the same question stays in **Last time**, even when its options changed enough for that hint to stay silent. A record older than 90 days, or one written before the ledger carried a project or question, is not shown. Matching is by text, not meaning: a reworded question, a three-letter word such as `sql`, or a Japanese subject written only in katakana does not tie two questions.

### Pin one option sentence

On an editable card, a selected option of at least twelve characters offers **Pin this option**. The sentence is stored on the host: any card in any conversation or project whose option has the same text shows **You pinned: Postgres primary cluster** and **Select A**, which selects that option on that card only and never sends. **Unpin option** clears it, and the settings page shows the sentence with the same button. Short options such as **Types** or **No** cannot be pinned. One pin is kept per host and shared by every client connected to it.

### See what a send will carry

Once at least one question has an answer, the card draws a line above the send controls naming what the available action would carry. A whole-card line reads `Sending: Q1 B Stable · Q2 A Monday` and exists only when the card is really sendable; a partial line reads `Send answered: …` and lists only the questions that have an answer. When both actions would carry different answers, each gets its own line. The collapsed line is one or two lines; pressing it expands the segments in a capped scrolling area labelled for a screen reader, while **Send** stays outside that scroll. The line comes from the same formatter Send uses, so a draft that would not complete the card is not shown as a whole-card send. A note appears in parentheses after the option text.

During the five-second hold, a send in progress and a queued answer, the line is built from the frozen answers stored with that message; an older draft with no frozen line shows none until the next send. Once the host confirms the queue, the card shows **Queued** above that line and reads `Queued: Q1 B Stable · Q2 A Monday`, with **Withdraw** below it; a reload keeps the line word for word once the host's queue read confirms the entry again, and the card has no note field, **Send** or **Add a note**. If you leave the answer queued, the turn ending sends exactly those answers; **Withdraw** removes the line and returns the card to editable with the `Sending:` line, without sending them. While the host is still checking, the line keeps its `Sending:` label (or `Send answered:` for a partial send) and the status area reads **Checking queue…**. On a real page the card is already **Queued** the first time it appears after a reload, with the line as it was when queued. A restored queue card starts out unconfirmed, so a slow queue read can briefly show **The last send may not have gone through.** above the `Sending:` label; that slow case was not produced on a real page. The state where the host reads the queue and does not find the entry, and the queued card on the desktop app or a phone, were not checked on a real page.

### Read this turn's reply

The entry exists only while the stored reply text has content. It sits beside the context lines when they are drawn, otherwise in the card header, so a queue card without a cached context block still offers it. It opens the host's Markdown in a read-only modal, mounted only while open; the modal has no answer or send control. Closing it returns focus to the entry. A newer reply or a card that goes away closes it. A replacement published at the same turn is covered by a component test but was not checked on a real page (see Known limitations). The entry's own state belongs to the card and the reply object it was opened on.

### Not options asks once

The first press on **Not options** arms an inline confirmation, **Not an options card?**, with **Yes, close** and **Cancel**, and moves focus to **Yes, close**. The confirmation is pinned to the card, its question and the newest reply it was opened on: a newer reply or a replaced question set clears it, and so does leaving the card's editable state. **Cancel** returns focus to **Not options**; Esc cancels it in the docked card. In the floating panel, Paseo closes the panel first (see Known limitations). Letter keys do not answer or advance while it is open. Only **Yes, close** calls the same dismissal as before, which is permanent for that reply.

### Put a note on one question

The note control appears on the current question when it has a letter answer, no confirmed or open **Other** answer, and the card is editable. **Add a note** opens a one-line field capped at 200 characters; a stored note shows its text with **Edit** and **Clear**. The field keeps exactly what you type, including half-finished brackets; the note is normalised when it leaves the card for the message or the draft: line breaks fold to spaces, the text is cut to 200 characters, `(` and `)` become `（` and `）`, and a bracket that still cannot pair becomes `﹙` or `﹚`. The note joins the answer as `1B (back up first)` in both the message and the frozen send line. It is stored per question in the answer draft, so it survives a reload and travels to other clients through the host; taking the question's answer back deletes it.

### Take back one question's answer

A question with a letter or a confirmed **Other** answer shows **Unanswer this question**, or **Clear this question** when several answers are allowed. It clears that question's letters, confirmed **Other** answer and note, leaves the other questions, **Multiple** and the card untouched, and does not send, close or ask for confirmation. On the web, focus returns to the first option of that question. The control is hidden on a read-only card, while sending, during the countdown and while the answer is queued. The draft write happens shortly after the change; a reload before it lands can restore the old answer.

### Show long options as titles first

When any option on the current question has an explanation, the question header shows **Titles only**, off by default. With it on, an option keeps its letter, tick, recommendation badge or checkbox and the first line of its text; the rest of that block and any following block are hidden, and **Show details** below the option opens that one explanation and changes to **Hide details**. The reveal control is a sibling of the option row, not inside it, so it never selects or sends; it has a 44-point target and an expanded state for a screen reader. The accessible name and the option label keep the full text. The switch and the opened explanations belong to the open card and the question visit: a new card or a replaced reply starts expanded, and changing the question hides what was opened on the previous one. A collapse or expansion keeps the pressed control at its offset inside the card's scroll area.

### When the question caps how many you may pick

A question that asks for several answers can also say how many: `choose at most 3`, `pick up to 2`, `最多选 2 个`, `2つまで選`. Only that shape counts — the cap phrase has to follow a selection verb, and after that verb the number may be followed by any noun (`Pick up to two files`, `Choose at most 3 regions`). A phrase with no verb before it is ordinary prose and leaves the card unlimited: `up to 2 minutes`, `at most 2 files`, `up to one hundred`, and a bare `At most two.` or `Up to 2.` A time or size after the number is never a cap, even with the verb (`pick up to 2 minutes`, `check up to 1 hour`, `choose at most 50 MB`). The cap never changes whether a question is multiple: only wording such as **Select all that apply** does, and a capped question shows **At most 2 per answer** under the rows. Once that many are ticked, the other rows are drawn muted and a screen reader reads the cap on each of them, but they still respond: the extra tick enters the answer and Send then asks — **The question asks for at most 2; 3 are selected** with **Keep only 2** and **Send 3 anyway**, the second needing one more press. That is the way out if the cap is wrong, so a misread can never leave a question impossible to answer. A single-answer question is unaffected by a cap, and turning Multiple off removes the cap because a single answer is one letter. If an older draft holds more letters than the cap, the card keeps the first ones and says **Kept the first 2 (the question's limit)** rather than dropping them silently; any later change to that answer clears the note. What was already sent is never rewritten, and the read-only card showing a sent answer does not repeat the cap.

### Restating a question

If a question is unclear, press **Restate this question…** next to **Not options**, optionally write what is unclear, and send. Clear Chat posts a normal chat message naming the question, for example **Please restate Q2: what is the difference between B and C?**; it is not an answer. Your answers stay on the old card, which becomes read-only with its draft kept. When the agent's new card arrives within ten minutes, the answers for questions whose wording and options did not change are filled in for you as a draft: nothing is confirmed or sent. A question whose text was reworded without its options changing stays empty, and the card says the earlier answers were not carried over; a question whose options changed is left empty and names the letters that changed. The new card says **Restated — earlier wording kept**, or **Answers not carried over — earlier wording kept** when nothing could be carried; press it to read the old wording. The request and the old wording live only in this app session.

## Approvals in the waiting list

When an agent stops for permission to run a command, the conversation joins **What I said** under **Waiting for you** as a row reading **Approval needed · execute**, with the tool name when the host supplies one; when the host stamps the request, the row also says how long it has waited. The row counts in the workspace badge and in the **What I said** total.

A sub-agent's request appears indented under its parent as **Sub-agent · Cache choice**, with the tool name when the host supplies one. It counts once in the same badge and total, even when the child has several requests or also has a waiting question. Pressing the row opens the child; the arrow shows the request title, the description and any shell command the host supplies. A background helper without a parent is not listed.

### Allow once or deny from the list

An expanded **tool** row offers **Allow once**, **Deny** and **Open conversation** when the request carries text the list can show and either has a clear one-shot pair or no provider actions. A native tool request without provider actions uses the host's own **Allow once** and **Deny** defaults, so the answer applies to that request only: no session-wide or always-allow response is sent, and no updated input or permissions. An action the provider marks as destructive asks for a second tap, with the button reading **Confirm allow once** or **Confirm deny**; the default **Deny** is a single tap.

A request with no text the list can show, with provider actions that have no clear one-shot pair, or of a kind other than a tool offers only **Open conversation**; so does a host that does not expose the permission-response API. While a sub-agent's lead is still running, the row says **The lead agent may handle this** and hides the response buttons; that hint cannot confirm whether the lead already acted. A response that fails or is not confirmed is not retried.

The request text is held in memory for the list: it is not written to disk, not logged, and not put into a notification. Approval notifications keep their own switch, off by default, and carry no request text.

### Approvals are named by kind

A waiting request reads **Plan waiting for approval**, **Question waiting for an answer**, **Mode change waiting**, or **Approval needed · execute** for a tool. A plan, a question or a mode change offers only **Open conversation**; **Allow once** and **Deny** remain the tool request's actions. A question request does not produce a second notification from Clear Chat, because Paseo already announces its own question card. If the conversation whose card is open also has a plan or a question waiting, the card adds **This conversation is also waiting for you: question** with **Open conversation**, and never approves anything itself.

## Question notifications and reminders

When the latest reply of a conversation asks lettered questions and nothing you wrote follows it, Paseo can send one notification that names the conversation, counts the questions, gives the first question's title and shows up to three options from that question, for example **2 questions · Which rollout? · A Full · B 10% · C 1%**. Letters and option text stay as written and are not translated; each preview is at most four words and 28 UTF-16 units and is cut with an ellipsis, and trailing options are dropped before the title, so the body keeps its existing limit. Pressing it opens the **Answer queue** and highlights the named conversation when it is still listed. Several waiting conversations become one notification that names the one that has waited longest and counts the rest. The switch is **Notify me when a reply asks lettered questions**, in the **Answer card** card; it is on when no value is stored.

If the reply is still unanswered 30 minutes after that first notification, Paseo sends one more; an optional second reminder follows at the two-hour mark. The reminder names the conversation that has waited longest, counts the others, carries the same option preview, and opens the **Answer queue**.

The switches are **Remind me again after 30 minutes** (on when no value is stored), **And again after 2 hours** (off unless stored on), and **Quiet hours**, two local `HH:MM` fields. Quiet hours need both fields and a start that differs from the end; a window that starts after it ends crosses midnight. They hold reminders only: the first notification is always sent, and nothing is replayed when the window ends.

On a row in **Unanswered questions**, **No more reminders today** opens a small menu with **Only this one** (the first, default choice) and **Whole workspace**. **Only this one** stops reminders for that reply until local midnight; a newer reply in the same conversation is reminded normally, and a host restart keeps the snooze because it follows the reply text and the conversation's last user message, not the page time. **Whole workspace** stops reminders for every waiting conversation in that workspace, as earlier releases did. Choosing **Only this one** after **Whole workspace** narrows the earlier mute to that row. Either way the first notification for a new question is still sent. The row then reads **No more reminders for this reply today** or **No more reminders for this workspace today**, and at midnight the entry stops matching. Snoozes are per local day and shared through the host settings like the other preferences. It is on the list because a notification cannot draw its own button.

The reminder clock is the plugin's own record of when it sent the first notification, not a page timestamp, so a restart or a replayed conversation cannot restart it. Each level is sent at most once per reply, and a record with no first-send time is never reminded, so an upgrade does not release a burst of old reminders. A scan that sends a first notification does not also send a reminder; the next scan handles it.

## What I said

**What I said** lists what you typed, by day, across this host’s conversations, and the decisions you made. It is a full screen, opened from its row in the sidebar header. It opens on today, with a search box at the top and, under it, the conversations whose latest reply is still waiting for an answer. Every row of the selected day has **Copy** and **Quote**, and pressing a row opens the conversation the message was sent in. On a host without client navigation, pressing a row copies the message. A host that cannot answer the history calls keeps the previous today-only page, and a host that does not offer the search method does not show the search box.

### Counts in the sidebar

A workspace badge counts conversations, not questions: a conversation with three waiting questions is one. Every workspace row and the **What I said** row read one store, so drawing several badges costs one daemon read. The store asks for a fresh agent directory at a turn end, so a reply that has just finished is not hidden behind a reused `running` snapshot. A failed or partial answer keeps the last rows (the unanswered list marks them stale; the badges and the total keep their last numbers); only a conversation read successfully with no waiting reply loses its row. A conversation whose agent is not in the directory page is counted in the total and in no workspace badge; a short page keeps mappings already known. The two states that live only in the client — a card dismissed with **Not options**, and a card whose send is counting down or in flight — are removed from both surfaces while the page is open.

### Search what you said

The box at the top of the page searches every message in the archive and every conversation Hermes still has on this host. Type at least two characters; after a pause of a quarter of a second the screen asks the daemon, so typing does not send one request per key. While it waits the page reads `Searching…`, then `Found 4` (or `Found 1 match`), and lists the matches newest first, at most 200. When there are more, a line says `Showing the latest 200 only`, and the count still says how many matched in all.

Each row has the date and time, the conversation’s title, and the line around the match with the match highlighted. **Copy** and **Quote** behave as they do in the day’s list, and pressing the row opens the conversation. The date is a button: it clears the query and returns the calendar to that day. **Escape** clears the query from anywhere on the page, and the **×** in the box does the same; an Escape that an input method uses to cancel a candidate does not clear it. On a narrow screen the results replace the calendar while a query is active, so the count and the rows are what you see.

Matching ignores case and folds full-width forms to their ordinary ones, so `ｑａ`, `qa` and `QA` find the same message, and a Chinese or Japanese substring works the same way. The query is matched literally, not as a regular expression. A decision is found through its question’s title and the option you chose: such a hit carries a **Decision** tag and shows the question and `You chose A: Blue-green` under the snippet. When the same message is also in the archive, it is listed once, as the decision.

The top of the results says when the answer is not complete. `Some months could not be read: 2026-03.` names an archive month that failed. `Some messages in 2026-03 are stored as counts only; other messages in those months can still be searched.` marks a month that ran past its size cap. `Some conversations were not fully searched: <names>. Their older messages may be missing.` names conversations whose timeline stopped at a page budget or at the deadline, five names and then a count. `Some older decisions are still being recorded.` appears while the decision sweep still covers older days.

### Unanswered questions

Under the search box, a block lists the conversations whose latest agent reply asked lettered questions and where nothing you wrote follows it; the block is hidden while a search is active. The header counts conversations: `Unanswered questions (3)`, or `Unanswered question (1)`. Each row shows the conversation’s title, the first question’s title shortened for the row, the number of questions, and how long the reply has waited; the longest wait is first. Waits use the same clock as the answer card and turn to the warning colour at thirty minutes. Pressing a row opens that conversation.

Five rows are shown; **N more** opens the rest and **Show less** folds them. The header folds the whole block. The block asks once when the page opens and once a minute while it stays open; a refresh that fails keeps the last rows and says `The last refresh failed; this may not be current.`

The list covers conversations with activity in the last seven days. It reads one latest page per conversation within a 1.5-second budget for the whole answer; a conversation that budget left unread is counted in `3 conversations were not checked.` rather than shown as answered. A conversation whose latest reply carries no lettered questions is not listed even when an earlier reply did, and archived conversations and child conversations another agent started are out of scope. A card dismissed with **Not options** leaves the block at once, and a card whose answer is counting down, or is being sent, is not listed.

**No more reminders today** on a row opens a menu with **Only this one** (the first choice) and **Whole workspace**. **Only this one** stops reminders for that reply until local midnight, so a newer reply in the same conversation is reminded; a host restart keeps the snooze because it follows the reply text and the conversation's last user message, not the page time. **Whole workspace** stops reminders for every waiting conversation there, as before; choosing **Only this one** afterwards narrows that mute to the row. Either way the first notification for a new question is still sent. The row then reads **No more reminders for this reply today** or **No more reminders for this workspace today**; at midnight the entry stops matching. A row without a workspace id draws no snooze control.

### Order and the keyboard in the waiting list

The waiting list puts the workspace of the conversation you are looking at first, when the page can identify that conversation; the rest stay oldest first. **Only this one** leaves the order alone by itself; a workspace muted with **Whole workspace** moves below the others for the day without leaving the list or the counts. Choosing **Only this one** afterwards narrows that mute and returns the workspace to its wait order. When the page cannot tell which conversation is in front, only muted workspaces move. The first approval row that Clear Chat would notify about carries **Approvals don't notify by default. Turn it on in Settings.**, with a **×** to dismiss it; it appears only while approval notifications are off and only until it is dismissed, and a host question row never carries it.

Opening the **Answer queue** puts the keyboard on the recommended option, or on the first option when none is recommended; **J** and **K** move to another card and the focus follows to its options, so a letter answers without a mouse. The docked panel does the same on the open that follows a closed panel, except while you are typing in the message box. While a card is open the queue shows **J / K to switch cards. Press an option’s letter to choose it.** The chips above the card can narrow the queue to one workspace; if a notification then names a conversation in another workspace, the queue switches back to **All** so that card is shown. The row appears only when more than one workspace has a waiting card: **All N**, then one chip per workspace, with **Other** for rows whose workspace the page cannot name and an **Untitled workspace** label when the workspace has no title. A chip counts conversation rows, not questions, and the number comes from the same list the screen draws, so sending a card or dismissing it with **Not options** drops its row and the number at once, while **Skip for now** leaves both alone. A card in its five-second hold or already sending stays drawn whichever chip is chosen. The filter is not stored: closing the queue and opening it again starts on **All**. Two workspaces with the same title are told apart by the last segment of their directory, or by the last six characters of the id when the directory is unknown; two with the same title and the same directory segment still read alike.

### Only decisions

The day panel has a switch above the day’s summary: **Only decisions**. Press it and the day’s list becomes the decisions recorded on that day, newest first, and the switch shows a tick, `✓ Only decisions`; press it again to bring the messages back. A conversation filter chosen in the month ranking applies to the decisions too, so a decision from another conversation does not sit under a bar that says one conversation is shown.

A decision card shows the time and the conversation, the question’s title, and `You chose B: SQLite`; a note you wrote after the answer is on the card as `Added: …`. A long option is cut to two lines with **Show more**; nothing is cut silently. **Copy** copies a whole line, for example `2026-12-01 16:09 <title> chose A: Blue-green added: <note>`; the words follow the app language. Pressing the card body opens the conversation. An answer the plugin could not pair with a question reads `Answered 1C (question not matched)`, and a bare letter that could have meant several questions reads `Answered a (3 questions, cannot tell which one)`.

A day the slow sweep still covers says `Still recording the decisions from these days…` above the list, so a short list is not read as a day without decisions. When the ledger itself cannot be read, the panel says `Decisions are not available right now.` When some conversations of the last two days were unread, it says `Some conversations could not be read, so some decisions may be missing.`

In the calendar, a day with a decision has a small dot in the top-right corner of its cell, at the accent colour. Under the month’s four numbers the panel adds `Decisions this month: 8`; while the sweep still covers that month the line ends in `+`, as in `8+`, so the number is not read as final.

### Filter this conversation's decisions

The **Decided here** list gains a filter box. Two characters or more keep the decisions whose question or chosen option contains them, using the card's existing normalisation; an empty box shows every decision, and a filter with no hit says **No matching decisions**. It filters this conversation's list only: it does not search the rest of **What I said** and does not jump to a message.

### This week

The **This week** button on the **Only decisions** row opens the local Monday-to-Sunday week in the day-list column. The week line reads like `Nov 30 – Dec 6`; the count reads `Decisions this week: 8`; days run oldest first, a day with no decisions is left out, conversations are ordered by their earliest decision, and each conversation's decisions run by time. The view reads the same day method as the day list, once per day and only up to today, so it adds no range call to the daemon. A day whose answer failed is named under the count and the week is not called empty; a host that answers without decisions shows the day view's **not available** line; a day the slow sweep still covers shows **still recording**.

**Copy as Markdown** writes a `#` week line, a `##` day line and a `-` item per decision. Line breaks inside an option or note become spaces so an item cannot split. **Copy as CSV** writes `date,time,conversation,question,letter,option,note`; a field is quoted when it holds a comma, a double quote or a line break, and its quotes are doubled. Full-width `，` is ordinary text, not a separator. Both use Paseo's clipboard and the page's **Copied** toast. An empty settled week disables both controls.

### The month

The wide screen keeps the whole month on one side and the selected day on the other. The grid starts on Monday. A day with no messages is a neutral cell, at the quiet end of the scale: darker than the first step on a dark theme, lighter than the first step on a light theme. Days with messages use four steps of the host's accent, from the whole history, not only the month you are looking at. The legend is **Less** / **More**. A bubble on the hovered or focused cell reads like `Nov 25 Wed · 41 messages` (one message: `Jan 14 Wed · 1 message`). The bubble stays inside the left and right edges of the grid, including a cell in the second column or the second column from the right. The bubble is a solid card with a thin border, a soft shadow and a small point under it that stays on the cell, and its label is one size larger than the cell's text on one line; on a light theme the card is white with dark text. Arrow keys move the highlight one day or one week, including into the next month. Enter selects that day. **T** selects today. The highlight moves before the selection does. The highlight is a dashed box just outside the cell. It appears only while you are using the keyboard (the arrow keys, Enter, Space, **T**, or Tab into the grid). A mouse or touch press does not show it. The selected day keeps that day's own step colour. A thin ring sits inside the cell, with a thin gap of the page colour between the fill and the ring. Today is not a box: the date is bold, and a small dot sits under it.

**‹** / **›** change the month, and December goes on to January of the next year. **Today** returns to today. **Refresh** reads again.

The month title, such as **November 2026**, opens the year: twelve months, four across on a wide screen and two across on a narrow one. Each month shows a short name and its total, and uses the same four steps. The short name does not repeat the year: Jan, Feb, and so on in English, and `1月`, `2月`, and so on in Simplified Chinese and Japanese. Months in the same row are the same height. The bubble, and the name a screen reader reads, still use the full month and year. Months before the first recorded day, and months after the current month, are dimmed and cannot be opened. A month in between with no messages is a neutral cell and can still be opened. A bubble reads like `October 2026 · 18 messages`. The month you are looking at keeps its own step colour, with the same thin inner ring and gap as a selected day. Changing the year does not leave that ring on the month with the same number. Enter opens that month.

On a narrow screen, the whole month opens by default and stays open when you choose a day or navigate. **▴** folds it to the selected week, and **▾** opens it again. In the week view the header arrows move a week and stop at the earliest day and at today. The list does not scroll sideways.

<img width="520" alt="What I said in the dark theme: January 2026 as a month grid, days with messages in green and empty days in grey, and a Less to More legend" src="images/what-i-said-month-dark.png">

<img width="520" alt="What I said in the light theme: January 2026 as a month grid, days with messages in green and empty days in grey, and a Less to More legend" src="images/what-i-said-month-light.png">

<img width="520" alt="What I said in the dark theme: the year 2026 as twelve months, busier months greener, months with no messages in grey, and December dimmed" src="images/what-i-said-year-dark.png">

<img width="520" alt="What I said in the dark theme: the month title reads December 2025, with the later days of that month shaded green" src="images/what-i-said-cross-year.png">

<img width="520" alt="What I said in the light theme on a phone: the whole month, November 2026, with its six week rows, the Less-to-More legend, and a button reading ▴ Hide the month" src="images/what-i-said-narrow-month.png">

<img width="520" alt="What I said in the dark theme: November 2026, with a solid dark card above Nov 10 that reads Nov 10 Tue · 0 messages" src="images/what-i-said-bubble-dark.png">

<img width="520" alt="What I said in the light theme: November 2026, with a white card pointing down at Nov 10 that reads Nov 10 Tue · 0 messages" src="images/what-i-said-bubble-light.png">

### This month

Under the calendar, **This month** counts what you typed in the month on screen: `Messages`, `Days with messages`, `Busiest day` with that day's count, and `Average per day`. The average divides by the day number of today in the current month, so today counts, and by the whole month for a month that has ended. When two days tie for the busiest, the earlier one is named. Another month shows its own name in place of `This month` and that month's numbers.

`Most talked-to conversations` lists up to five conversations by messages in that month, then by the most recent message. Choose one to show only that conversation in the day's list: the row keeps an outline and a background, and a bar above the list reads `Showing only <title> · Clear`. Choose the row again, or the bar, to show every conversation. Changing the month clears the filter. When that conversation has nothing on the selected day, the list says `No messages from this conversation on this day`.

On a wide screen the left column is 320 px wide, the calendar and its legend stay at the top, and only the summary and the ranking scroll under them. On a narrow screen the calendar, legend, month toggle, full panel and day's list scroll together as one page. The four numbers wrap by their own width — the 390-wide screenshot below happens to show two rows of two — and the five conversations are one row of chips that scrolls sideways. A card on the first row of the narrow calendar opens below its cell instead of above it. Collapsing the month returns the panel to the month the week strip shows; a filter chosen in that month stays, and one chosen in another month is dropped.

The summary and the ranking say `Some conversations could not be read, so these totals and this list may be incomplete.` when the history read reported a short conversation list, a failed or unreadable archive, a skipped database, or conversations it could only read slowly; when the host sent no per-conversation counts at all; when the cells count more messages than the ranking's own conversations add up to (the list shows five, so five rows can sum to less than the month without this line); or when a day of that month was left uncertain. That line, the numbers and the list are three different states, and the panel keeps them apart: reconciled (the ranking and the cells were read from the same records), partial (what it shows is what has been read, and the may-be-incomplete line says so), or unavailable (the host sent no per-conversation counts, and the panel says the ranking is not available). A month with nothing in it says `No messages in this month` only in the first state; a month with no rows yet but an unread conversation says the ranking holds only what has been read. A conversation read by opening a day counts in the ranking as well as in the cell and the summary. The list shows five conversations, so its five rows can add up to less than the month. The day's rows are merged into the cell, the summary and the ranking only when all of these hold: its own read answered, the answer named the count-only records, every archive shard the day needed was read and none was defective, the conversation list it needed could be read and was not short, and no conversation holds one instant with both a record and an unmatched row. A shard that could not be read, or one that was defective, leaves the day on the host's count even when the answer came back and named its records; the text it could read is still listed. A day whose own answer failed keeps the host's count without adding or subtracting, lists whatever the conversation timelines return, and says its list may be incomplete; when the conversation list can be read, with no filter it also says its count and the rows it can list were not matched, and the line that says the day's messages could not be read appears only when the conversation list could not be read and the answer left no rows to show. A host that omits the count-only list, a short conversation list, a missing or defective archive shard, and a same-millisecond ambiguity within one conversation also leave the day on the host's count, and with no filter the list says `This day's count and the messages it can list were not matched, so the list may be short and the total may include messages it cannot show.`, except when the client's own directory read fails with the host's records named and no archive shard defective, which leaves only the plain may-be-incomplete line. Each of these days marks its month once its read settles, and is not kept for the next open, so opening it again reads it again; a day you leave before that settlement keeps no mark (the settling paths below say which ones). A filtered list answers only for the conversation it shows: it names an unmatched instant only when that conversation holds one, and a directory or archive problem still shows there as the plain may-be-incomplete line. The day's own difference is not turned into a claim that text was not kept. The count-only line under the list names only records the answer itself returned. A row the answer returned with text is a separate record and costs none of them; a row read from the timeline at the same conversation and instant may be one of them, so only the records beyond that row are named. While a conversation is filtered it counts that conversation's own records, so another conversation's record does not stand in for its empty answer. Most conversations on a real machine are not in the Hermes databases, so the may-be-incomplete line can stay on.

<img width="520" alt="What I said in the dark theme: the month summary under the calendar, reading 16 messages, 4 days with messages, busiest day Nov 27 · 7 and 0.6 a day, the may-be-incomplete note, and five conversations ranked from 6 down to 1" src="images/what-i-said-month-panel.png">

<img width="720" alt="What I said in the dark theme: January 2026 filtered to Project log, with that row outlined in the ranking and Showing only Project log · Clear above the list" src="images/what-i-said-filter.png">

<img width="340" alt="What I said at 390 wide, scrolled to the month summary: This month reads 15 messages, 4 days with messages, busiest day Nov 27 · 6 and 0.5 a day, with the may-be-incomplete note, one row of conversation chips, and the selected day's heading below" src="images/what-i-said-narrow-month-summary.png">

### The selected day

The heading is `Nov 25 Wed · 41 messages · 9 conversations`, or `Today · Nov 27 Fri` for today. Each row shows the conversation title, the local time, and up to three lines. Press the row to open that conversation on the same host. **Copy** copies the message and shows `Copied`. **Quote** keeps that conversation's draft and adds the quote after the whole draft, with one blank line between them. An empty draft gets only the quote. The quote is not placed at the cursor. Every line of the quote starts with `> `, a blank line in the message becomes `>`, and one empty line follows the quote. When the conversation has no input, **Quote** opens the conversation and copies the quote, with `Can't insert into this conversation — quote copied`. A message with no text says `This message has no text to copy` or `This message has no text to quote`. This was checked on Paseo 0.18.1. An empty day says `Nothing from you on this day`. While the day is read it says `Reading this day…`.

This version reads Hermes directly. Opening a day also reads the timeline of the conversations active on it. Those rows are added to that day's cell, the summary and the ranking only when the day's own answer named its count-only records, every archive shard it needed was read and none was defective, the conversation list it needed was not short, and no conversation holds one instant with both a record and an unmatched row; otherwise the day keeps the host's count, says it may be incomplete, and is read again the next time you open it. Until a day is opened, its cell and the month and year totals can leave another provider's conversation out.

If some conversations could not be read, a line says `Some conversations could not be read, so some counts may be incomplete.` A day can also say `Conversations without readable history on this day: N`. If older text was not kept, it says `Some old days are stored as counts only; their message text is no longer available.`

Days follow the clock of the page. The same message can fall on different dates in different time zones.

## Install

Clear Chat 0.19.3.3 needs Paseo 0.18.0 or later. A daemon on Paseo 0.16 or 0.17 refuses it and keeps working with Clear Chat 0.18.2.1; on Paseo 0.15.x neither version runs, so stay on Clear Chat 0.15.4.x.

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.3.3
```

Installation runs `npm ci --include=dev --ignore-scripts` on the daemon host, so Node.js and npm must be available there and the host must be able to reach the npm registry.

To update an existing install to this version:

```bash
paseo plugin update clear-chat --ref v0.19.3.3 --yes
```

Open **Settings → Plugins → Clear Chat** and read the version line in the **Answer card** card. A directory install keeps the version information already in that directory, so it can show an older release. If the build carries no usable version, the line shows **Unknown**.

> [!IMPORTANT]
> Already using Beautiful Chat? Read [Upgrading from Beautiful Chat](#upgrading-from-beautiful-chat) **before** you install or remove anything. Removing a plugin in Paseo also deletes its settings.

<details>
<summary><b>Older Paseo versions (0.17 / 0.16 / 0.13 / 0.12), and how version numbers work</b></summary>

On Paseo 0.16 or 0.17, stay on Clear Chat 0.18.2.1 until the daemon is updated. That release still installs there; update to it with its own tag before updating Paseo.

Still on Paseo 0.13? Clear Chat 0.13.2.2 is already released and declares support for Paseo 0.13.0 or later. The exact installation command below has not yet been tested on Paseo 0.13:

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.13.2.2
```

If Clear Chat is already installed, the proposed way to select that release is shown below. **This exact switch and its effect on settings have not yet been verified on Paseo 0.13; switching from the new version to the old one is also untested.**

```bash
paseo plugin update clear-chat --ref v0.13.2.2 --yes
```

On Paseo 0.12, install Clear Chat 0.12.0.1 instead:

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.12.0.1
```

If Clear Chat is already installed, `install` stops with `Plugin ID clear-chat is already configured`. Switch versions with `update` instead; it keeps your settings:

```bash
paseo plugin update clear-chat --ref v0.12.0.1 --yes
```

A Clear Chat version is the Paseo version it is built for, plus one more number that counts Clear Chat's releases for that Paseo version. For example, 0.13.0.1 is the first Clear Chat release for Paseo 0.13.0, and 0.13.0.2 is the second. Clear Chat does not release a new version just because Paseo did. Releases 1.0.0 and 1.0.1 came out before this rule; 0.12.0.1 is newer than both.

</details>

## Upgrade and rollback

```bash
paseo plugin update clear-chat --ref v0.19.3.3 --yes
```

An update keeps the settings file, the message archive, the decision ledger and `question-notifications.json`. No data file and no switch are added. Earlier releases held the dock choice, the request text shown in the list and the option excerpts in memory, kept approval notifications off by default, and added an optional `multi` record to the answer draft for a hand-set **Multiple** switch per question, an optional `letters` array to a decision record, and the pinned option sentence and the dismissed approval hint as two optional keys in the settings file (the pin survives a restart and is shared by every client on the host). The release before it added an optional `notes` record to the answer draft for one note per question, and froze the notes with a queued send in `pendingSendNotes` and on the sent record in `sentAnswer.notes`. This release adds optional single-reply reminder entries to the settings file (`questionNudgeReplySnoozes`), next to the per-workspace ones; a client on an earlier release cannot read them and drops them when it saves any setting. All of these fields are optional, so a draft or record written before this release still loads. A draft entry that is damaged or of an unknown shape is still ignored when the settings are read and stays in the file until the next write; the other drafts and preferences load.

A rollback to the previous release shows only the first letter of a several-answer decision record, and that release does not read the new optional fields. Removing the plugin deletes its settings and its data directory.

After this update the conversation is still not drawn by Clear Chat. Use [Better Paseo](https://paseo.sh/plugins/roundreddot/better-paseo) for that view.

Startup does not delete anything under the plugin's data directory. Older image and history directories are left in place. This version does not use them.

## Settings

The page heading is **Clear Chat**; the first settings card is titled **Answer card**.

| Setting | Effect |
|---|---|
| Show an answer button above the message box | On when no value is stored. A stored value still wins. The note under the switch says: “It appears after a reply asks lettered questions; press it to open the answer card. Answered questions are recorded in What I said on the left.” |
| Hold sends for 5 seconds so you can undo | On when no value is stored. **Send** holds the answer for five seconds with **Undo** and **Send now**. Turning it off sends at once; turning it off while a countdown is running does not cancel that countdown. |
| Notify me when a reply asks lettered questions | On when no value is stored. Paseo sends one notification when a reply is waiting for an answer. Opening it shows the **Answer queue**. Only the latest reply of a conversation is checked. |
| Notify me about approvals | Off unless stored on. One notification when a new request needs approval. It carries no request text. |
| Show unanswered counts in the sidebar | On when no value is stored. A badge on each workspace row and a total on the **What I said** row, counting waiting conversations; hidden at zero. Turning it off hides both; the minute scan stops only while the unanswered list is not open. |
| Show what led to the question above the card | On when no value is stored. Two grey lines above the question: your last message, and the turn's tool calls, files edited and plan. The compact sheet shows the last message only. |
| Show whether the agent picked up my answer | On when no value is stored. A receipt where the answer button was: sent, picked up at a time, no new activity for ten minutes, or the agent's error or closed state. |
| Show how I answered the same question last time | On when no value is stored. A grey line under a repeated question in the same project within 90 days, with the earlier answer, its date and conversation. |
| Remind me again after 30 minutes | On when no value is stored. One more notification while the reply is still waiting. The first notification is always sent. |
| And again after 2 hours | Off unless stored on. A second reminder at the two-hour mark. |
| Quiet hours | Two local `HH:MM` fields. No reminders between them; a start after the end crosses midnight; both empty turns this off. The first notification is not affected. |
| Saved replies | One phrase per line. The default phrases are `Go with the recommended`, `Leave it for now`, and `Continue`. On the answer card, choosing a phrase inserts it and does not send. Editing here is saved on blur. |

When an option is pinned, this page shows the pinned sentence and **Unpin option**.

**Installed version.** In the **Answer card** card, Clear Chat shows the version of the build this install was made from. A directory install keeps the version information already in that directory, so it can show an older release. If the build carries no usable version, the line shows **Unknown**.

**Report a problem** opens a GitHub issue form in your browser. Nothing is sent unless you submit that form.

Settings are saved on the host and shared by every client connected to that host.

## Languages

Clear Chat’s own text follows the Paseo app language: English, Simplified Chinese, and Japanese. The settings page, the answer card, the **What I said** screen and the question notification are translated. The sentences added in earlier releases — the dock button, **Allow once**, **Deny** and **Open conversation** in the list, the one-tap reuse button, the option preview in a notification, **Add a note**, **Change answer**, **Pin this option**, **Unpin option**, the approval kinds and the **Decided here** filter — are in all three language files. The notification follows the interface language last stored on the host, not the language of every connected client; a client that connects with another language does not change it, and opening the settings page or switching the app language writes the new value. Paseo’s own text keeps Paseo’s language, and agent output is never translated. The plugin list shows the English description.

## Known limitations

- A question's option cap is read from its wording, not from intent: a selection verb followed by `at most 2` can cap a card that did not mean it, and wording the parser does not know leaves the question unlimited. The verb is required: a bare `At most two.` or `Up to 2.` with no selection verb is not read as a cap, and neither is a time or size after the number (`pick up to 2 minutes`, `check up to 1 hour`). The cap never changes whether a question is multiple, and it never blocks a tick: an over-cap answer asks once at Send, and nothing rewrites an answer that already left.
- A question notification can arrive while you are already answering: the daemon cannot see the card’s countdown or a send in flight. It is sent at most once per reply, so the same reply is not announced again after your answer lands.
- Only the latest reply of a conversation is checked. An earlier reply that asked questions is not announced even when it is still unanswered.
- Conversations with no activity in the last seven days are skipped. Archived conversations and conversations another agent started as a child are never checked.
- One notification scan reads at most the 40 most recently active conversations within a 4-second read budget; each read stops at one second and at most four run at once. A conversation outside that window is checked once it becomes active again. A read that hits its cap is logged as not checked and that conversation is read behind the others for a minute.
- A waiting reply whose conversation has no user message after the plugin was first enabled is treated as old and is not announced. That includes a question already waiting at install, one that was still being written then, and one a schedule or another agent starts later in a conversation you have not written in since; it stays quiet until you write in that conversation again. On first enable this covers every waiting reply.
- Another plugin or a coordinator that submits a message into a conversation moves the host's record of the last user message there. After that, the same question still waiting can be announced once more, even when the agent has not written a new reply, and a question the agent asks again is announced again. Each such message adds at most one notification; it does not loop.
- The background scan needs the host handle Paseo hands the plugin. After a daemon restart it has none until a turn ends or a Clear Chat screen asks for history, so a reply that landed during downtime in a conversation you have written in since the install is announced only after that happens.
- Replies that arrived while the switch was off are not marked seen. Turning the switch back on can announce any that are still the latest reply and still waiting.
- A reply the agent rewrites in place can be announced again: the reply text is part of how a reply is recognised. A reply that repeats the same words in the same conversation before you answer is the same identity, so it is not announced twice.
- A notification already sent cannot be recalled by dismissing the card afterwards. A dismissal made before the scan is respected.
- The notification text follows the last language a client stored, which can differ from the language of the client you are using now; an unknown value reads as English.
- A reply that is still being written is not announced; the notification comes after the turn ends.
- A long conversation title, first question or body is shortened with an ellipsis so the notification stays inside Paseo’s size limits.
- When the settings cannot be read, that scan sends nothing. Nothing is sent while the plugin is not loaded or Paseo is closed.
- Whether a banner appears is Paseo’s decision: a visible window already focused on that conversation suppresses it, notification permissions apply, and Paseo’s own **Agent finished** notice can add a second banner.
- **Only decisions** reads an answer only when the message starts with it. Lines such as `选 A` or `就 B 吧` are not read as answers.
- A message that starts with an answer and goes on with a condition (`1A 的话我就不去了`) is kept as the answer plus the person’s words.
- A bare letter that answers a card with several questions is kept as one unmatched record, and a bare letter with no card in the last few replies is not kept at all.
- The decision list fills in over time. The plugin keeps yesterday and today current, then walks the conversations active in the last 31 days, twenty per run and newest activity first, so a day older than yesterday can stay without decisions until the sweep reaches it. A day the sweep still covers says so, and the month’s number ends in `+`. A conversation whose timeline cannot be read is skipped whole, so its decisions are missing rather than guessed.
- A decision needs the agent reply that asked it. When that reply is no longer on the host, the message is recorded as unmatched or not at all, and a day Hermes deleted before the reply was read keeps no decisions even when its messages are in the archive.
- The decision line under the month keeps the wording `Decisions this month` when you move to another month.
- A decision is read from the shape of your message, so a message that looks like an answer but was meant as prose can be recorded as a decision (`Plan 2B` is an example).
- Search matches literal substrings after folding case and width; it does not match by word, and a query shorter than two characters is not sent.
- Search lists at most the newest 200 matches. The count still says how many matched in all.
- Search can miss older messages: a conversation whose timeline stopped at its page budget or at the deadline is named at the top of the results, and its older messages may be missing.
- A message a month file kept as a count only cannot be searched, and the month is named.
- A decision the ledger could not pair with a question is not searchable, because a decision is searched by its question’s title and the chosen option’s text. Its message can still be found when its text is in the archive.
- A host that does not offer the search method does not show the search box.
- **Unanswered questions** reads only the latest reply of a conversation, and only conversations with activity in the last seven days. An earlier unanswered reply is not listed, and archived conversations and child conversations another agent started are out of scope.
- After you send an answer, a block that is already open can keep listing that conversation for up to a minute, until its next refresh sees your message.
- The unanswered block reads one latest page per conversation within a 1.5-second budget. Up to four reads run at once and each stops at one second. A conversation the read cap or the budget left unread is still counted as not checked, and up to three names are listed; **Check these again** rereads only those conversations, including names that were not shown. It does not reread the other timelines or rescan approvals. A finished scan with no waiting rows and nothing unchecked says only conversations active in the last 7 days are checked; with waiting rows that sentence is behind **?**. Approvals are not limited to those seven days. A conversation whose read hit its one-second cap is put behind the others for a minute.
- A dismissal older than the newest 100 entries in the settings can reappear in the unanswered list.
- The wait line turns to the warning colour at thirty minutes in the panel; the button’s own text colour does not change.
- Two cards counting down at the same time: when the same answer is typed into the chat for the later card, the earlier card can take that message as its own echo and skip sending.
- Downgrading to a client without sent-answer records and then writing settings drops those records, so upgrading again can rebuild a sent card from the timeline and record an earlier message as its answer.
- A sent card is not shown again after a reload; the stored record is what keeps a later message from being read as its answer. If that record is missing — an older write, a failed write, or an eviction — the card falls back to the timeline and can record a message that came before the answer as its answer.
- A live send that never resolves keeps the card locked with **Check now** after fifteen seconds; the same fifteen-second window applies to a send restored after a reload. Check now reads up to three timeline pages and compares the host's message numbers with the newest one recorded when the send left, so an older answer with the same text never counts as this send even when a replay restamped its time. If it cannot finish — a failed read, a rebuilt timeline, or no recorded number — it offers **Check again** / **Open conversation** / **Back to editing** instead of claiming anything. Nothing is resent automatically: **Send again** is manual and warns that a second copy may arrive.
- A countdown that a reload stops sends nothing and the card waits again; a reload cannot undo a send that has already left.
- **What I said** is a calendar of local days, not only today. A host that cannot answer the history calls keeps the today-only page. Paseo 0.18.2 answered the calls, so that fallback was not seen on a real host.
- This version reads Hermes directly. Opening a day also reads the conversations active on it; their rows join the cell, the summary and the ranking only when the day's answer and the timeline can be matched, and the day says so when they cannot. Until a day is opened, its cell and the month and year totals can leave another provider's conversation out, and a day that only that provider has can stay closed. The earliest day you can open comes from the Hermes read.
- A conversation the Hermes read did not return is on that same fill-in. The fill-in still walks the timeline. The older timing — about one second per conversation restored from storage right after a daemon restart, and about four seconds for a test agent, measured on Paseo 0.17.4 — belongs to that path and was not measured again here.
- Hermes deletes old conversations. A day stays only if this plugin had already stored it. A month file that would pass 20 MB keeps later messages as counts only (`Some old days are stored as counts only; their message text is no longer available.`).
- **Quote** keeps the draft and adds the quote after it, with one blank line between them. It does not place the quote at the cursor. Two releases ago the quote sat against the draft with no line break; that was seen on Paseo 0.18.0. That fix was checked on Paseo 0.18.1. An archived conversation has no input, so **Quote** opens it and copies the quote. The archived case was checked on the calendar: the screen showed that sentence, and the quote was copied.
- The first time **Quote** opens a conversation, the input can take a few seconds to appear.
- A row opens the conversation, not the message. On a host without client navigation, a row press copies the message.
- A message with no text still has nothing to copy or quote. That row was not on the page in this check.
- Conversations another agent started are not listed, and nothing typed into them directly is listed either. Conversations whose provider is unavailable are not listed by the host.
- A message that opens with a machine shape is not listed.
- A card on the first row of the narrow month opens below its cell and can cover the next row of the month. On a wide screen it still opens above the cell and can cover the weekday names.
- On a narrow screen the header arrows are 44 px; **Today** and **Refresh** are smaller than 44 px.
- On a narrow screen the four numbers behind **This month** wrap by their own width; the 390-wide screenshot happens to show two rows of two, and a wider row can show them on one. The row of conversation chips can cut the last one at the right edge until you scroll it.
- The bubble's shadow was seen in the Paseo 0.18.1 browser and in the Paseo 0.18.1 desktop app. On another host, or outside the web interface, it may not be drawn; the card keeps its border and its solid fill.
- On a real machine most conversations are not in the Hermes databases, so `Some conversations could not be read, so these totals and this list may be incomplete.` can stay on between the four numbers and the ranking.
- The number on each cell uses whichever of the dark or light text reads more clearly on it. The calendar's type size does not follow the text-size setting.
- Leaving the calendar open across local midnight was not checked.

- If you open the calendar on a wide screen and then make the window narrow, the month stays open until you press **▴**.
- When the view changes, the keyboard highlight does not follow. That includes pressing Enter to open a month from the year view and pressing **T** to jump to the current month.
- Reading a conversation that is not loaded makes the daemon load it from storage, which takes time and memory until the daemon's idle cleanup.
- **Quote** does not replace an existing draft.
- On a host without client navigation, a screen row press copies the message instead of opening the conversation.
- A day has a page budget. A read that stops short of a conversation's history says the list may be incomplete and offers **Try again**, though a list filtered to another conversation can leave that line off. Two judgements are separate: whether the rows a read returned may be added to the cell, the summary and the ranking, and whether the read is complete enough to be kept for the next open. Rows are added only when reconciliation is certain, and each added row is one the day's answer did not count. A conversation that reaches its page budget keeps the rows it did read, and only those the day's answer did not count are added; a conversation with no readable history on that day returns no rows, and the day says how many such conversations it found. A conversation whose read fails after its retries gives nothing, including the pages it had already returned, but the other conversations' proven rows are still added while the rest of the reconciliation holds. Such a day is marked possibly incomplete and is not kept for the next open, so opening it again reads it again; the rows it added still count in the cell, the summary and the ranking, and it is the detail that is not reused. Counting it as zero instead would leave the cell below the rows the list can show. When the day could not be matched with its rows at all — a host that omits the count-only list, a short conversation list, a missing or defective archive shard, or a same-millisecond ambiguity within one conversation — the cell stays on the host's count and the list can be shorter than the count.
- Five settling paths still go wrong in this build. **A day can be counted twice when its host count stays the same.** On the same host, close the screen and open it again or press **Refresh**, and a day you are not on, whose count the host still reports unchanged, can keep the rows an earlier read added, though those messages now come from a different conversation: the month summary can read one or more messages too high and the ranking can count them under the wrong conversation. That defect raises no warning of its own. Opening that day shows the earlier list while that read is still reusable; a read that stopped short is read again when you open it, and **Refresh** reads the day you are on again. A day whose text changed under the same count also shows the earlier text while its read is reusable. **A conversation list that stops at its own page limit while you are on another day can leave a day unmarked, or keep rows it should have taken back.** The screen reads the directory at most 25 pages; a listing that still has more after the twenty-fifth page is short, and one with more inside those pages is not. Open a day, move to another before a short listing comes back, and the first day keeps no mark, because its settlement is dropped when the day changes, though the directory read itself carries on for the session. Open again a day that already shows an added row, whose earlier read stopped short and is read again, let that read reach a short directory, and move away before its timeline read finishes: the old row stays above the host's count. A day whose own answer reports the short directory is marked before it waits for anything else. **A read that started before Refresh can put an older notice back, and make the next day list the directory again.** Open a day, move to another, then press **Refresh**: if that earlier directory read — of the conversation list, not of a timeline — fails afterwards, the notices it captured when it started replace the newer ones, so the refresh's report that a database was skipped can disappear from the line under the toolbar and the month panel's may-be-incomplete line can come back. The same failure throws away the directory the refresh had just read, so the next day you open lists the whole directory again. This is a race inside one visit to the screen; closing and opening it starts clean. **Opening many days in one session can drop a day that was counted correctly.** The screen keeps at most 120 day records, one for each day whose read could add rows, whether or not it added any, and not one for each day you opened; a read that failed or could not be matched leaves no record and takes no slot. Once 120 such records exist, the next one drops the earliest with its added rows and its detail: its cell, the summary and the ranking fall back to the host's count without a new warning. The host's own count stays, and opening that day again can read the rows again. **A conversation that fails on a later page loses the rows its earlier pages proved.** With the day's own read answered, its count-only records named as none, the directory complete and no ambiguous instant, a conversation can return a first page with one row, then fail on the page after it and fail again on the retry: that conversation's rows are dropped, so the cell, the summary and the ranking can read one or more too low, and the month is marked as possibly incomplete. The day's list says `This list may be incomplete.` and offers **Try again** unless you have filtered to a conversation that did not fail. Other paths drop rows too: a day you leave before its read settles is never counted, an evicted record takes its added rows with it, and a row the host already counted is never added at all; what is special here is that the pages this conversation had already returned go too.
- `Plan 2B` can still be read as an answer. A bare letter inside a sentence is not.
- In the desktop panel a long written answer previews in at most two lines: the whole answer index, then the start of the first written answer. The message that is sent keeps the full answer, and the narrow panel shows the full preview; a long preview may need scrolling there.
- A window shorter than about 117 px is not supported: the panel's footer no longer fits.
- While the agent is answering, a card you can still edit has no button above the message box, and a panel that is already open says the reply is still running; the button and the answers come back when the agent finishes. A read-only card that is still waiting for your answer keeps its button.
- For up to about half a second after the agent starts answering, the button can still be there; a panel opened in that moment can show the wait message.
- A draft read that fails after the saved preferences are ready, and before a new reply or a new message from you arrives, leaves the card out of reach until one of those arrives or you reload; the draft itself is not lost. A read that succeeds and finds no draft, or a shape this version rejects, is final and not retried.
- A rollback to a release older than 0.17.4.1 keeps your saved choices but not the continued state: a card you continued asks for **Continue answering** again after a reload.
- An answer typed after an ordinary message in the same turn is not linked to the card. Nothing is lost: the card stays continuable and the draft is kept.
- At phone width, Enter in Paseo's own input box inserts a newline. Use that box's Send button. This is the host's behaviour.
- At phone width, Esc does not close the answer card; tap outside the panel to close it (the sheet closes about a second after the tap). This is the host's behaviour. **Not options** is not a way to close the card: it dismisses that reply for good, and neither the card nor its button comes back.
- The button above the message box is drawn by Paseo and is 32 px high at tablet and phone widths; the card's option rows and **Send** are at least 44 px.
- Removing the plugin deletes its settings and its data directory. Back them up first. Startup does not delete older files in the plugin data directory.

- A sidebar count describes conversations, not questions, and inherits the unanswered block's scope: latest reply only, top-level conversations active in the last seven days, not running, no human message after the reply. A conversation the read could not check keeps its last known count; the **Unanswered questions** list marks it as possibly out of date, while the badge and the total cannot. A directory page that omits an agent counts that agent's rows in the total only. The workspace badge has no press handler in Paseo 0.18.2, so it does not open the list. A dismissal made in another client reaches this one only through the shared settings read.
- The card context describes one timeline page. A turn longer than the page is not recorded, a sub-agent's inner actions are not counted, and a page that does not reach the message that began the turn shows nothing. The last message is kept up to 4,000 characters; the collapsed line shows 120. The compact sheet shows the last message only.
- **The turn panel is a rule-based view of one page.** A turn longer than the page is incomplete, a file whose diff the host cut or a change recorded without a diff shows its path alone, and a command shows its first blank-free line cut at 120 characters. The panel lists at most 12 files and 8 commands, with a count for the rest. Masking covers known secret names, flags, headers, URL parameters, `-u`/`--user` and a quoted `sh -c` body; forms outside those rules, such as `--proxy-user`, a password after `-p`, a URL credential with no user name, or a second level of escaped quoting inside `sh -c`, can still reach the panel and **Copy summary**. The panel opens only while the card holds the stored context of its reply; a card whose read failed shows no line.
- **The two context lines can start above a queue card.** Opening a card in a long queue scrolls to the first option, so **Your last message** and **This turn** sit just above the visible area; they exist and open normally after one scroll up.
- **This week** reads up to seven days one at a time, so moving between weeks costs up to seven archive reads. A failed day is left out and named, and the week is not called empty. The exports carry only what the day answers returned; Markdown flattens line breaks; the CSV header stays in English because the column names are a fixed contract. A decision whose question could not be matched keeps its letter and note and leaves the question and option empty.
- The receipt cannot see the timeline: an answer the host accepted but never turned into a turn stays **Sent** until the agent's status or activity changes. `lastActivityAt` is host time and the send time is client time, so a host clock behind the client can hide a pickup until the next activity. The receipt's display state is not saved; a reload rebuilds it from the send time and the confirmed answer kept in the answer draft, and a card older than ten minutes shows the quiet note at once. An agent already running when the answer left is not a pickup. **Open conversation** needs a composer for that agent.
- The last-answer hint matches by text, not meaning. A question that differs only by wording does not match, reworded options can push a real repeat below the half-overlap bar, and records without the stored question and options never match. A miss is chosen over a wrong match on purpose.
- A reminder is merged into one message per scan and follows the notification scan's limits: at most the 40 most recently active conversations, a four-second read budget, and a conversation outside that set or without a workspace id gets no reminder until a later read. Quiet hours use the daemon's local clock. A reminder the host delivered but reported as timed out can be sent again after the host's 60-second window. A card dismissed with **Not options** before a daemon restart can still be reminded, because the stored dismissal is keyed by a page instant the replay rewrites.
- **No more reminders today** opens a menu with **Only this one** (the default) and **Whole workspace**. **Only this one** holds that reply's reminders; a new question still gets its first notification, and a host restart does not lose the snooze because the entry follows the reply-text hash and the conversation's last user message, not the page time. **Whole workspace** also holds reminders for other waiting conversations there. Choosing **Only this one** after **Whole workspace** narrows the mute to that row. Entries expire at local midnight; a client with a different local day can disagree about when that is. A client on an older release does not read the single-reply entries, and saving any setting there drops them.
- **A workspace chip counts conversation rows.** A conversation with several questions counts once, and two workspaces with the same title and the same last directory segment still read the same; a chip whose workspace has no title reads **Untitled workspace**, and rows the page cannot place sit under **Other**.
- If both reminder levels are due when a scan runs, only the higher unsent level is sent. A reply whose stored record has no first-send time is never reminded, so an upgrade does not release old reminders.
- The counts follow the settings switch by design: pressing **Show unanswered counts in the sidebar** on that page hides the workspace badges and the total at once, and a value another client wrote is re-read on the visible page once a minute, so those numbers hide within about a minute without a reload. The minute scan stops only while the **Unanswered questions** list is not open; an open list keeps updating with the switch off. The real-page check wrote the setting from outside the page and watched for 10 seconds, so the one-minute pickup was not observed there.
- The receipt's **Sent** line can be too brief to see: on a fast agent the pill goes from the answer card straight to **Picked up at** in the same refresh.
- A question answered more than once in one conversation appears once per answer in **This week**, in the week's count and in both copies.
- **Dock needs a wide web window and the host layout API.** Narrow layouts, native tablets and hosts without it keep the popover or the sheet, and the choice is forgotten when the client reloads.
- **Approval buttons depend on the request.** A request without text the list can show, or with provider actions that have no clear one-shot pair, offers only **Open conversation**; a running lead hides the buttons and that hint cannot confirm whether the lead acted; a response that fails or is not confirmed is not retried.
- **Reuse follows option text, not the letter.** A reworded option, an ambiguous match or an already answered question hides **Use last time's …**; it selects only and never copies a note.
- **Code and tables on the card are plain blocks.** Only a closed fence is drawn, and only between the question and its options or under an option; headings, lists and images are not drawn, the block is not syntax-highlighted beyond the `+` and `-` lines, and a table keeps its pipes as text. A very long line scrolls inside the block.
- **A follow-up is a second message.** It appears only on the latest answer of a conversation that is still open; an ended card, an archived or closed conversation, or a newer question removes it. It never edits the message already in the chat, and a note is sent only when it has text.
- **An answered card is readable, not editable.** Its rows are radio buttons or checkboxes for a screen reader, not controls that can be pressed; adding a note or changing the answer are the two actions it offers, and only when they are available.
- **A save warning cannot retry by itself.** The card reports that the last write failed and leaves **Send** usable; the reason stays on the settings page, and the line clears only after a successful save. A draft that cannot be read back has to be chosen again. On Paseo 0.19.2 this line was not produced: it needs a failed settings write or a malformed draft, and the run did not create either without changing the plugin or the host; the unreadable-draft half rests on its component test.
- **A pin is one exact sentence.** It needs at least twelve characters and matches an option by its normalised text, not by meaning or by the question; a reworded option does not match, one pin is kept per host, and **Select** only selects.
- **Queue and dock focus belong to the web client.** The queue takes the keyboard when its card is current, the dock only on the open that follows a closed panel, and neither takes it from a text field. A read-only card takes no focus.
- **Approval kinds follow what the host reports.** A request without a kind still reads **Approval needed**, and plans, questions and mode changes offer no **Allow once** or **Deny** from the list. The line on the card opens the conversation; it does not approve.
- **The decision filter needs two characters.** It matches this conversation's question and option text only, does not search the rest of **What I said**, and does not jump to a message.
- **The waiting order needs to know the current conversation.** When the page cannot tell which conversation is in front, only silenced workspaces move to the end; they stay in the list and in the counts. On Paseo 0.19.2 only the silenced-workspace half was checked; the current-workspace-first half could not be, because the web client cannot identify the current conversation.
- **The approval hint appears once, and only while notifications are off.** A host question row never carries it, so a list with only questions waiting shows no line; the sentence opens settings only when the host exposes that.
- **Notification previews are short.** Up to three options from the first question, at most four words and 28 UTF-16 units each, cut with an ellipsis; how much a phone banner or lock screen shows was not checked.
- **Two devices on one card.** If the same card is open on two devices, a save on the other device replaces this device's copy of the host draft: an in-flight or already-sent record here can be removed, and **Other** text typed here can be overwritten with the older text there. The message already in the chat does not change. A note change alone triggers that save, and notes do not merge between devices.
- **A note is one line of up to 200 characters, for letter answers only.** Half-width `(` and `)` become full-width `（` and `）` when the note leaves the card, and a bracket that still has no pair becomes `﹙` or `﹚`; the input keeps the typed text. **Other** answers have no separate note.
- **Titles only is a reading aid.** A new card or a replaced reply starts expanded, and changing the question hides the explanations opened on the previous one. Folding an explanation shorter than the reveal button does not always make the card shorter, and code inside a hidden explanation has to be shown again before it can be selected.
- **A cleared answer can come back if the page reloads before the draft write lands.** Once the write is stored, a reload keeps the question unanswered.
- **Esc in the floating panel closes the host's panel first.** **Cancel** always cancels the dismissal confirmation; Esc cancels it in the docked card.
- **The reply window was not checked against a reply replaced at the same turn.** A new reply (a new turn) closes it; replacing the text at the same turn while it is open could not be produced on Paseo 0.19.2.
- **Earlier releases' checks.** They ran in the web interface of an isolated Paseo 0.19.1 daemon, in English, with a synthetic agent that used no model and no network. They covered docking the card beside the conversation at 1440×900, and in the same web interface a sub-agent's approval row under its parent (no response buttons while its lead ran), **Allow once** and **Deny** on a separate request that carries provider actions (with **Open conversation**), **Use last time's …** and the notification body with the first question's options; the numbered steps were checked at 390×844 on a three-question and a five-question card, including the **‹ 2/5 ›** arrows and the jump list. Not checked: the default **Allow once** and **Deny** on native tool requests from a real agent provider, which the synthetic agent cannot produce; the revised approval hint placement; the desktop app; a phone; Paseo 0.18.x; and how much of a notification a phone banner or lock screen shows. Five items were re-checked on Paseo 0.19.2 and passed: sending an answer from the card, **Other** text, queueing behind a running turn from the card and from the Answer queue screen, a saved reply that inserts into the message box and closes the panel, and **Send** visible on a narrow 390×844 window; the ten changes added later and the queue fix were also re-checked on Paseo 0.19.2; the approval-kind check covered tool and question requests only, and plan and mode requests were not produced; the two exceptions are named with the later checks below. The changes added later in the earlier release were checked on Paseo 0.19.1 at 1440×900 too: a diff fence and a four-row table on the card, **Add a note** and **Change answer** as second messages, the answered card at full opacity with named read-only options, the save warning with **Send** usable, a pinned sentence on another conversation's card, the queue and dock focus, **Question waiting for an answer** with only **Open conversation** and no second plugin notification, the **Decided here** filter, and a silenced workspace moving last; On Paseo 0.19.2 the same web interface was used again: eight of the ten changes passed; the waiting-order change passed for silenced workspaces only, while the current-workspace-first half was not checked because the web client cannot identify the current conversation; the save-warning / unreadable-draft change was not verified on the real page because it needs a failed settings write or a malformed draft and the run did not create either without changing the plugin or the host; and the queue fix passed. The revised approval hint placement passed too: the hint appeared under the tool approval, not on the question row. Not checked there: **This conversation is also waiting for you** on the card, the current-workspace-first order, **This draft could not be read back. Please choose again.** (component test only), the desktop app, a phone, Paseo 0.18.x and a real agent provider. On Paseo 0.19.3 the same web interface was used again: the plugin loaded and ran with no error, the five items re-checked on Paseo 0.19.2 passed again, and eight of the ten changes added later passed; the approval-kind check covered tool requests only, because a question request could not be produced on that host, and plan and mode requests were not produced; the waiting-order change passed for silenced workspaces only, while the current-workspace-first half was not checked because the web client cannot identify the current conversation; the save-warning / unreadable-draft change was not verified on the real page for the same reason as before; and the queue fix passed. A finished sub-agent left an **Agent finished** entry in the parent conversation rather than a message from the user, and, in this web-timeline check, **What I said** did not list it as one. Not checked on Paseo 0.19.3: queueing while such a notice is in the conversation, a sub-agent's approval under its parent, whether **What I said** keeps it out when it reads a Hermes conversation's own history, the desktop app and a phone.
- **What the previous release's checks covered.** The six changes were checked in the same kind of web interface, in English, with the same synthetic agent: on isolated Paseo 0.19.3 the send line before and during the hold, a note typed and kept across a reload, a change of answer that carried it, a queued send that delivered it, unanswering a question, **Titles only** at 1440×900 and 390×844 with a note row and the unanswer button still usable, the reply window and the dismissal confirmation; on Paseo 0.19.2 the send line, the reply window and the dismissal confirmation. Not checked for that release: two devices on one card, a reply replaced at the same turn while the reply window is open, the desktop app, a phone, Paseo 0.18.x and a real agent provider.
- **The 0.19.3.3 checks.** The three changes were checked in the web interface of an isolated Paseo 0.19.3 daemon, in English, with the same synthetic agent that used no model and no network: the turn panel at 1440×900 and 390×844, with two files carrying `+3 −1` and `+2 −1` respectively, and one file with its path alone, a command with `exit 0` and one with `exit 7` in the warning colour, a masked key value and a masked home path, and a copied summary that matched the panel word for word; the reminder menu with its two choices, a mute on one reply, a mute on the workspace and the narrowing back to one row, read back from the host settings and after a daemon restart; and the queue chips at 1440×900 and 390×844, including a send inside a filter, a countdown while switching chips, a reopening that returned to **All**, and chips scrolling sideways on a narrow window. Not checked: a notification from another workspace (covered by a component test, not the real page); a real `write` tool call, which that host cannot produce, so a change with a path and no diff was used for the same path-only row; whether the 30-minute and 2-hour reminders arrive; the desktop app; a phone; Paseo 0.18.x; a real agent provider; and two clients in different time zones. The turn panel, the reminder menu and the queue buttons were checked in the first pass. The queue card's two context lines and the focus return were added later and checked on the final build; the first pass was not repeated on that build.

## Privacy and data on the host

- Clear Chat does not send conversation content off the host, to agent providers, or to any other service, except the message you send yourself. **Send** on the answer card sends one message, written as you, through Paseo to the agent of the current chat, like a message you type.
- **What I said** reads Hermes's databases read-only and does not write them. It stores a local archive of messages it has already counted, under the plugin data directory on the daemon host, so a day can still be opened after Hermes has deleted the conversation. A month that would pass 20 MB stops storing new text and keeps counts. The archive is not a setting. **Copy** puts a message on your clipboard. **Quote** adds the quote after that conversation's draft, without sending it, or copies the quote when it cannot be inserted. The screen sends nothing.
- The decision ledger is a local archive of the questions you answered, in the plugin data directory on the daemon host: `decisions-YYYY-MM.json` holds the records and `decisions-backfill.json` holds how far the slow sweep has got. It is not a setting and it is never sent anywhere. The search runs on the daemon: the query and the matched text are read there and only the hits cross to the screen. The unanswered list reads conversation timelines through Paseo and stores no copy of them.
- The question notification is produced on the daemon and handed to Paseo, which shows it beside Paseo’s own notices. It carries the conversation’s title, the question count, the first question’s title and up to three of its options; Clear Chat sends none of that off the host. `question-notifications.json` holds conversation ids, a short hash of each announced reply and the host's record of the conversation's last user message, not the reply, the question text or the option excerpts. The switch and the notification language are host settings shared by the clients connected to that host.
- **Send** on the answer card still sends one message as you, through Paseo, like a message you type. The five-second hold runs on the client; **Undo** cancels that send before it leaves.
- This version does not read local image files, highlight code beyond the `+` and `-` lines of a diff block, or register a provider copy. A pinned option sentence is kept in the settings file on the host, which is shared by the clients connected to it.
- The only network use by Clear Chat itself is `npm ci` at install time.
- **Report a problem** opens a GitHub issue form in your browser. Nothing is sent unless you submit it.
- An existing plugin data directory is left in place. This version adds no file: the only things it writes are the message archive, the decision ledger and `question-notifications.json`. The sidebar counts, the week view and the last-answer hint read those stores through the daemon and keep no copy; the receipt's display state and the card context are not saved, while the receipt rebuilds from the send time and the confirmed answer kept in the answer draft; snoozes and the reminder times are settings, shared by the clients on the host.

## FAQ

**Does Clear Chat still draw the conversation?** No. Step rows, tool cards, the sidebar, search, quote-and-reply, jump chips, and syntax highlighting are gone. The **Workspace changes during this turn** card is gone. Use [Better Paseo](https://paseo.sh/plugins/roundreddot/better-paseo) for the conversation view.

**Why do I not see the answer card?** Turn on **Show an answer button above the message box**. The latest reply must have numbered questions, each with at least two lettered options, and either a recommendation mark or a short-reply hint such as “reply with” or “answer with”. The button for a reply appears above the message box when that reply has finished; press it to open the card.

**Which replies would the card recognise?** Numbered questions with at least two lettered options each, plus a recommendation mark or a short-reply hint. Code fences and quotations are ignored.

**Do I have to change how my agents are set up?** No. This version does not add a provider copy. Pasted-image handling from earlier releases is gone.

**Why is a message missing from What I said?** The calendar lists the messages it decides are yours, on the selected local day. A message that opens with a machine shape is not listed. Conversations another agent started are skipped, including text typed into them. Opening a day also reads another provider's conversation; its rows count only when the day's answer and the timeline can be matched, and an unopened day can look empty of it. A day Hermes deleted before this plugin stored it stays empty.

**Why is a decision missing from Only decisions?** The ledger records a message only when it starts with an answer to a question card, and the reply that asked has to be on the host. A day older than yesterday stays empty until the slow sweep reaches it, and the day says `Still recording the decisions from these days…` while that is true. Lines such as `选 A` are not read, and a bare letter with no card in reach is not kept.

**Why can’t I find an older message in search?** The search reads the archive and the conversations Hermes still has. A conversation whose timeline stopped before its beginning is named at the top of the results, and its older messages may be missing; a month kept as counts only cannot be searched at all. Both cases are named above the results rather than shown as `No matches`.

**Why did a question notification appear?** An agent reply that asks lettered questions is waiting for your answer, and nothing you wrote follows it. Clear Chat asks Paseo for one notification. Opening it shows the **Answer queue**. The switch is **Notify me when a reply asks lettered questions** on the settings page, and it is on when no value is stored.

**Why did two notifications appear for one reply?** Paseo has its own **Agent finished** notice, with its own preferences. Clear Chat cannot read or change them and does not suppress that notice. If it is on, a reply that asks questions can raise a generic banner and this one.

**Which Paseo versions work?** 0.18.0 or later. On Paseo 0.16 or 0.17, stay on Clear Chat 0.18.2.1 until the daemon is updated; on Paseo 0.15.x no current version runs normally, so stay on Clear Chat 0.15.4.x. Older install paths for Paseo 0.13 and 0.12 are under [Install](#install); the 0.13 commands are still untested.

**What happens to my settings if I remove the plugin?** They are deleted with the plugin. Back them up first. See [Upgrading from Beautiful Chat](#upgrading-from-beautiful-chat).

**Does Clear Chat send my conversation anywhere?** No, except the answer you send yourself, which goes through Paseo like any message you type. The full statement is in [OVERVIEW](https://github.com/jasonhnd/paseo-clear-chat/blob/main/OVERVIEW.md).

## Troubleshooting

| Problem | What to do |
|---|---|
| Installing through the Cafe plugin fails. | Retry with the Paseo CLI command in [Install](#install), using the same repository and release ref. Clear Chat installs its dependencies with `npm ci --include=dev --ignore-scripts`, so Node.js and npm must be available on the daemon host, and its network must reach the npm registry. If you manage the checkout yourself, run `npm ci --include=dev --ignore-scripts` there before retrying. |
| Installation stops because the plugin needs a newer Paseo version. | Clear Chat 0.19.3.3 needs Paseo 0.18.0 or newer on the daemon host. A 0.17.6 daemon answers `Plugin "clear-chat" requires Paseo >=0.18.0. Your daemon is 0.17.6. Use a compatible plugin version or update the daemon.` On Paseo 0.16 or 0.17, stay on Clear Chat 0.18.2.1; on Paseo 0.15.x, stay on Clear Chat 0.15.4.x. For older hosts, see the [Install](#install) section. |
| No notification appears for a reply that asks questions. | Check the switch on the settings page, then check that the reply is the latest one in its conversation, that nothing you wrote follows it, and that the conversation had activity in the last seven days. A visible window already focused on that conversation suppresses the banner, and Paseo must be running with notifications allowed. A conversation outside the 40 most recently active ones is checked when it becomes active again. |
| Two notifications appear for one question reply. | Paseo’s own **Agent finished** notice is on as well as Clear Chat’s question notification. Clear Chat cannot read or change Paseo’s notification preferences. |
| Clear Chat says it requires plugin RPC, a settings screen, settings registration, and a request handler. | Update Paseo on the daemon host and in every connected app, then reload Clear Chat. The Paseo version Clear Chat needs is declared in `paseo-plugin.json`. |
| Clear Chat cannot start because plugin registration failed. | Update Paseo and reload Clear Chat. If it still fails, back up the plugin settings before you reinstall from the CLI. |
| Clear Chat cannot read its settings from the host. | Reconnect to the host and choose **Retry** on the settings page. If it still fails, check that the daemon can access the plugin settings folder. |
| Clear Chat says its settings are invalid or in an unsupported format. | Back up the settings first. Restore a valid backup, or repair the settings file on the daemon host, then choose **Retry**. Clear Chat never erases the file by itself. |
| Clear Chat cannot save settings. | Check write permission and free disk space on the daemon host, reconnect, then make the change again. **Retry** reloads the settings; it does not resend a change that failed. |
| Settings keep changing because of another client. | Wait until the other edits finish, then make the change again. |
| Beautiful Chat settings were not copied. | Keep Beautiful Chat's original settings and back them up. Check read and write access to both plugin settings folders and free disk space, then reload Clear Chat to try again. A failed copy leaves a recovery message in the daemon log; an existing Clear Chat settings file is never overwritten. |

If Paseo cannot run the build command or load the plugin bundle, Clear Chat cannot show a message of its own. Check Node.js, npm, and the Paseo version on the daemon host, then retry from the CLI. If the problem stays, use **Report a problem** on the settings page and include the recovery message and your Paseo version. Remove private paths and conversation content before you share any logs.

## Upgrading from Beautiful Chat

1. **Back up** your Beautiful Chat settings.
2. **Install Clear Chat** while Beautiful Chat is still installed. On first start, if Clear Chat has no settings file yet, it copies Beautiful Chat's file.
3. **Check** that the file arrived, then remove Beautiful Chat. The settings page will only show the answer card switch and saved replies. Other copied keys stay in the file and have no control.

<details>
<summary><b>Exact commands, rollback, and how the copy works</b></summary>

The commands use `PASEO_HOME` and fall back to `$HOME/.paseo`. If your daemon uses only `--home`, set `PASEO_HOME` to that path first. Stop if a backup or check fails.

**1. Back up**

```bash
legacy_backup="${PASEO_HOME:-$HOME/.paseo}/backups/plugin-settings-beautiful-chat-$(date +%Y%m%d-%H%M%S)"
mkdir -p "${PASEO_HOME:-$HOME/.paseo}/backups"
cp -a "${PASEO_HOME:-$HOME/.paseo}/plugin-settings/beautiful-chat" "$legacy_backup"
```

If the `beautiful-chat` settings folder does not exist, you never changed Beautiful Chat's settings, and you can skip this step.

**2. Install**

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.3.3
```

**3. Check, then remove the old plugin**

Confirm that `${PASEO_HOME:-$HOME/.paseo}/plugin-settings/clear-chat/presentation.json` exists and matches `$legacy_backup/presentation.json`. An existing Clear Chat settings file is never overwritten. If the file is missing or differs, keep Beautiful Chat and the backup, and check the copy error in the log.

```bash
paseo plugin remove beautiful-chat
```

Keep the backup.

**Rollback**

Back up Clear Chat's current settings, then remove it. Removing Clear Chat deletes all of its settings; `update` does not. If the `clear-chat` settings folder does not exist, skip the `cp` line.

```bash
clear_chat_backup="${PASEO_HOME:-$HOME/.paseo}/backups/plugin-settings-clear-chat-$(date +%Y%m%d-%H%M%S)"
mkdir -p "${PASEO_HOME:-$HOME/.paseo}/backups"
cp -a "${PASEO_HOME:-$HOME/.paseo}/plugin-settings/clear-chat" "$clear_chat_backup"
paseo plugin remove clear-chat
```

If Beautiful Chat's settings folder is gone, restore it from the upgrade backup. Replace `YYYYMMDD-HHMMSS` with your backup's timestamp. An existing folder is never overwritten.

```bash
legacy_backup="${PASEO_HOME:-$HOME/.paseo}/backups/plugin-settings-beautiful-chat-YYYYMMDD-HHMMSS"
test ! -e "${PASEO_HOME:-$HOME/.paseo}/plugin-settings/beautiful-chat" &&
  cp -a "$legacy_backup" "${PASEO_HOME:-$HOME/.paseo}/plugin-settings/beautiful-chat"
```

Then install the last Beautiful Chat version:

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref 2bf25e8
```

Changes made in Clear Chat do not sync back to Beautiful Chat. Keep both backups.

**How the copy works**

- On first start, if Clear Chat has no settings file yet, the server copies Beautiful Chat's `presentation.json` into Clear Chat's settings folder. It never deletes or overwrites either file.
- If copying fails, the error is logged, and Clear Chat starts with default settings. The next start tries again.
- The file is then read with the current settings schema. Answer-card values in it are kept. Keys for features this version no longer shows are still accepted and are not shown as controls.
- In a browser, older preferences stored in the browser are imported once. Settings saved on the host always win.
- The copy expects the default installation ids. An installation with a custom `--id`, or a daemon home set only with `--home`, needs its settings copied by hand.

</details>

## Reporting problems

Something wrong, or an idea? [Open an issue on GitHub](https://github.com/jasonhnd/paseo-clear-chat/issues/new/choose). You can also use **Report a problem** at the bottom of the settings page. Chinese and Japanese are welcome too. Every release is listed in the [changelog](https://github.com/jasonhnd/paseo-clear-chat/blob/main/CHANGELOG.md).

The bug form asks for a redacted screenshot or video for a UI problem; if you cannot provide one, say why. For a non-UI problem, enter `N/A — not a UI issue` if no image is relevant. Give the installed product version if known; an installed Git revision is a commit, not a product version. The feature form asks for the use case and the expected result. The forms' live GitHub rendering and submission have not been tested.

## Credits

Clear Chat is based on [Beautiful Chat](https://github.com/ABorakati/beautiful-chat) by ABorakati, under the MIT License. The original copyright notice is kept in [LICENSE](../LICENSE).

For developers: build steps and project layout are in [docs/DEVELOPMENT.md](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/DEVELOPMENT.md).

## License

[MIT](../LICENSE)
