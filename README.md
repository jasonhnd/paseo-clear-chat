<p align="right"><b>English</b> | <a href="README.zh-CN.md">简体中文</a> | <a href="README.ja.md">日本語</a></p>

<p align="center">
  <img width="96" height="96" alt="Clear Chat icon" src="images/icon.png">
</p>

<h1 align="center">Clear Chat</h1>

<p align="center">Clear Chat is a plugin for <a href="https://paseo.sh">Paseo</a>. It keeps the answer card: when a reply asks lettered questions, the card lets you pick an option or write your own, preview the answer, and send it. <b>What I said</b> is a calendar of the days you typed, with a search over everything you typed, a record of the decisions you made, and the list of questions still waiting for an answer. Each row still has <b>Copy</b> and <b>Quote</b>, and pressing a row opens the conversation. Clear Chat does not draw the conversation. For the conversation view, use the separate plugin <a href="https://paseo.sh/plugins/roundreddot/better-paseo">Better Paseo</a>.</p>

<p align="center">
  <a href="https://github.com/jasonhnd/paseo-clear-chat/releases"><img alt="Version 0.18.2.1" src="https://img.shields.io/badge/version-0.18.2.1-blue"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://paseo.sh"><img alt="Paseo 0.16.0+, tested on 0.18.2" src="https://img.shields.io/badge/Paseo-%3E%3D0.16.0%20%C2%B7%20tested%200.18.2-5b5bd6"></a>
</p>

## This version

Clear Chat 0.18.2.1 follows Paseo 0.18.2: the first three parts of the version are the Paseo version this release is for, and the fourth counts Clear Chat's releases for it. This is the first Clear Chat release for that host. It adds three ways to look at **What I said** — the decisions you made, a search over what you typed, and the questions still waiting for an answer — and four changes to the answer card. The minimum host stays Paseo 0.16.0.

### The decisions you made

**What I said** now keeps a record of the decisions you made, next to the messages. Choose a day and press **Only decisions** above the day's list: the list becomes one card per decision, with the time, the conversation, the question's title, and the option you chose in the option's own words — `You chose B: SQLite`. Anything you wrote after the answer is on the card as `Added: …`. **Copy** copies the whole line; a long option is cut to two lines with **Show more** instead of being cut silently. Pressing the card body opens the conversation.

The month's calendar marks a day that holds a decision with a small dot in the top-right corner of its cell, and the month panel gains a line under its four numbers: `Decisions this month: 8`. The dot is separate from the heat colour: it says you settled something, not that you typed a lot.

The past fills in slowly. The plugin keeps yesterday and today current, then walks the conversations active in the last 31 days, twenty per run, newest first; until that sweep has passed a day, the day's list says `Still recording the decisions from these days…` and the month's number ends in `+` so it is not read as a final count. An answer the plugin could not pair with a question is still kept, as `Answered 1C (question not matched)`, and a bare letter that could have meant any of several questions says how many.

Decisions are stored on the daemon host, in the plugin data directory, one file per month. The ledger is not a setting, and it is filled in the background even when this screen has never been opened.

<p align="center">
  <img width="720" alt="The “Only decisions” filter switched on, showing decision cards with the question, the chosen answer, and a Copy button." src="docs/images/a-01-only-decisions.png">
</p>

<p align="center">
  <img width="420" alt="December 2026 calendar with a small decision marker in the Dec 1 cell." src="docs/images/a-03-calendar-decision-mark.png">
  <img width="420" alt="Month summary showing Messages 5 and Decisions this month: 4." src="docs/images/a-04-month-decisions.png">
</p>

### Search what you said

A search box now sits at the top of **What I said**, above the month title. Type at least two characters and pause: the screen asks the daemon and lists the matches, newest first, with a count such as `Found 4`. Each row shows the date and time, the conversation, and your words around the match, highlighted. **Copy** and **Quote** work as in the day's list, and pressing the row opens the conversation.

The date on a row is its own control: press it and the page returns to the calendar on that day. **Escape**, or the **×** in the box, clears the query and brings the calendar back. On a narrow screen the results replace the calendar while a query is active, so the count stays visible.

A decision is found through its question and the option you chose: a hit that came from a decision carries a **Decision** tag and shows the question and your choice under the snippet. When the same message is both a decision and a message, it is listed once, as the decision.

The search is literal: after folding full-width characters to their ordinary forms and ignoring case, the query is looked up as a substring, so `*`, `(` and `.` are ordinary characters. Older messages can be missing: when a conversation's timeline could not be read to its beginning, the top of the results names the conversations that were only partly searched. A month whose messages were kept as counts only cannot be searched, and the month is named.

<p align="center">
  <img width="720" alt="Wide search results for “rollout”: Found 2, with one message hit and one Decision hit." src="docs/images/b-01-search-results-wide.png">
</p>

<p align="center">
  <img width="720" alt="A Decision search hit showing the “rollout” match highlighted and “You chose B: Canary”." src="docs/images/b-03-search-decision-hit.png">
</p>

<p align="center">
  <img width="340" alt="Narrow-width search for “rollout” with the search box and two matching results." src="docs/images/b-02-search-results-narrow.png">
</p>

### The questions you have not answered

Under the search box, **What I said** lists the conversations whose latest reply asked lettered questions and where nothing you wrote follows. The header counts conversations, not questions: `Unanswered questions (3)`. A row shows the conversation, the first question's title, how many questions there are, and how long the reply has waited — `Waited 4 min`, in the warning colour at thirty minutes. The longest wait comes first.

Five rows are shown; **N more** opens the rest and **Show less** folds them again, and the header folds the whole block. Pressing a row opens the conversation. A card you dismissed with **Not options** is not listed, and a card whose answer is counting down is not listed either.

Only the latest reply is considered, and only conversations with activity in the last seven days are read; archived conversations and conversations another agent started as a child are out of scope. The answer has a 1.5-second budget: a conversation the budget left unread is counted in `3 conversations were not checked.` instead of being shown as answered.

<p align="center">
  <img width="760" alt="The Unanswered questions block listing four conversations with wait time and question count." src="docs/images/c-01-unanswered-block.png">
</p>

<p align="center">
  <img width="760" alt="The Unanswered questions block after the host stopped, showing “The last refresh failed; this may not be current.”" src="docs/images/c-02-unanswered-stale.png">
</p>

### The answer card: waited time, a recommended option, and five seconds to undo

The answer card gains four things. The button above the message box now says how long the reply has waited — `0/2 · 4m` — and the panel repeats it as `Waited 4 min`, in the warning colour after thirty minutes. The option an agent marked as recommended carries a **Recommended** label, and opening the panel moves the keyboard focus to it and scrolls it into view. Pressing **Send** holds the message for five seconds: the card reads `Sending in 5s`, with **Undo** and **Send now**. **Undo** keeps your answers and sends nothing; **Send now** sends at once. The hold is on by default and has its own switch on the settings page.

A send is remembered on the host. After a reload the card does not take a message you type later as its answer, and a send the reload cut off says `The last send was interrupted; your answer was not sent.` A send restored in flight is checked against the conversation for up to fifteen seconds and then says `The last send may not have gone through. You can send again.`

<p align="center">
  <img width="380" alt="A two-question answer card with the Recommended label on option B: Canary." src="docs/images/d-01-card-recommended.png">
</p>

<p align="center">
  <img width="380" alt="The same card in its 5-second hold state, with “Sending in 5s”, Undo, and Send now." src="docs/images/d-02-card-hold-countdown.png">
</p>

The full list of changes is in the [changelog](CHANGELOG.md).

## Answer card

A reply that asks lettered questions gets a button above the message box once that reply has finished. It carries the progress and the wait, for example **0/2 · 4m**; when the wait cannot be read it stays **Answer 0/2**. On a desktop, hovering shows the full name, **Answer card · 0/2 answered · waiting 4 min**; on a narrow screen the panel opens with that full name as its title. Press it to open the whole card in a panel; on a narrow screen the panel rises from the bottom. In the desktop panel the question area scrolls inside the card, and the progress line and **Send** stay in one row at the bottom, so **Send** is visible without scrolling the panel. Choose your answers there and press **Send** on the card: the message goes to the chat as if you had sent it, and the message box keeps what you were writing. The count follows your answers (**1/2 · 4m**), closing the panel keeps them, and after **Send** the button is gone until another reply asks lettered questions. If you send an ordinary message with part of the card answered, the button stays above the message box with that progress; pressing it opens the card with **Continue answering**, and that button restores the saved draft. The button belongs to the conversation on screen, so switching chats shows that chat's own card, or none.

<p align="center">
  <img width="520" alt="The answer card button above the message box, showing Answer 0/2" src="docs/images/answer-pill.png">
  <img width="360" alt="The answer card open in Paseo: two question tabs, options A to D, saved replies, and a send button that names the missing question until every question is answered" src="docs/images/answer-card.png">
  <img width="320" alt="The answer card as a bottom sheet on a 390-wide screen" src="docs/images/answer-sheet-narrow.png">
</p>

Open **Settings → Plugins → Clear Chat**. The page heading is **Clear Chat**; the first settings card is titled **Answer card**. The switch **Show an answer card under replies that ask lettered questions** is on when the settings file has no stored value. A stored on or off value still wins. The note under that switch says to reload the chat to update existing replies.

The card's controls are:

A reply is recognised only when it has numbered questions, each with at least two lettered options (`A`–`H`, including full-width `Ａ`–`Ｈ`), and either a recommendation mark or a short-reply hint such as “reply with” or “answer with”. Lines inside code fences and quotations are ignored. Letters must move forward in each question (`A` then `C` counts; `B` then `A` does not). A mark such as `（推荐）` or `(recommended)` is read; “not recommended” and `不推荐` are not. A line that starts with a recommendation marker and names one option marks that option and is not part of the option above it: `Recommended: A`, `推荐：A`, `推荐B`, `我推荐 A`, `建议：A`, `おすすめ：A`, `推奨：A`, and `I recommend A` all count. The marker may carry a question number, as in `推荐：2A`, and then it names that question’s option; without a number it belongs to the question it sits under. The line may end with punctuation or one short parenthetical note, and it may be bold. A marker inside a sentence, or prose that keeps going after the letter (`Recommended: A because …`, `推荐A方案`), stays ordinary text, as does `不推荐：A`.

1. Choose an option by clicking it, or, with focus inside the card, press its letter. You can also move with **↑/↓** and press **Enter**. Keys typed in Paseo's input box stay in that box.
2. Choosing an unanswered question moves to the next unanswered question. The last choice moves focus to **Send**. Until every question has an answer, **Send** names the missing question and cannot be used.
3. Question tabs show a short name. An answered tab that is not current shows `✓` and the answer text. Changing an answered question stays on that question.
4. To write your own answer, choose **Other**. Press **Enter** to confirm and move on, or **Shift+Enter** for a new line. Choosing a character with an input method does not confirm. An empty answer shows a prompt.
5. **Send** shows the letter indexes, such as `1B 2A`. A written answer is included in the message as you confirmed it. In the desktop panel a written answer is previewed above the footer row in at most two lines: the whole answer index, then the start of the first written answer; the message that is sent keeps the full answer. After a successful send the button is gone and the card is no longer shown; the message in the chat, for example `1B 2A`, is your answer.
6. If an ordinary list was mistaken for questions, press **Not options**. That reply stays dismissed after reloading. The button is not shown while sending.
7. Saved replies that you edit on the settings page appear on the card as buttons. In the desktop panel they sit below the options and scroll with the question. Choosing one inserts the phrase at the cursor and does not send.

A bare letter inside a sentence (for example “wait a moment”) is not treated as an answer. A numbered token such as `1A`, `2b`, or `Q1A` still counts, including when punctuation sits against it (`1A.`). A message that is only an answer is unchanged, including a single-question reply whose whole message is `b`. A message such as `Plan 2B` can still be read as an answer.

### How long the card has waited

The button above the message box carries the wait next to the progress: `0/2 · 4m`. Its full name — shown on hover and read by a screen reader — is `Answer card · 0/2 answered · waiting 4 min`. Under a minute the short form is `<1m`; then minutes, hours, and days. The panel repeats the wait on its own line, `Waited 4 min`, and turns that line to the warning colour once the reply has waited thirty minutes or longer; the button’s own text colour does not change. The wait is measured from the reply that asked. An answered card shows no wait, and a card whose answer is being sent shows none either.

### The recommended option

When the reply marks one option as recommended, the card puts a **Recommended** label on that row. Opening the panel on a desktop moves the keyboard focus to that option and scrolls it into view, so **Enter** chooses it. Moving the focus yourself works as before, and choosing another option is unaffected. The forms of the marker line that count are listed above.

### Five seconds to undo a send

**Send** no longer sends at once. The card holds the answer for five seconds and reads `Sending in 5s`, with **Undo** and **Send now**. **Undo** puts the card back with your answers kept and sends nothing; **Send now** sends immediately. If you type in the chat during the countdown, the card still sends the answer it captured when you pressed **Send**, and your typed message stays in the conversation.

The hold is controlled by **Hold sends for 5 seconds so you can undo** on the settings page, and it is on when no value is stored. Turning it off makes **Send** send at once; turning it off while a countdown is running does not cancel that countdown.

<p align="center">
  <img width="760" alt="The Clear Chat setting “Hold sends for 5 seconds so you can undo”, switched on." src="docs/images/d-03-settings-hold-switch.png">
</p>

The answer a card sent is stored with the card’s draft, so after a reload a message you type is not taken as that card’s answer. A countdown a reload stopped sends nothing, and the card is waiting again with your answers; a send that was already leaving when the page went away is checked against the conversation for up to fifteen seconds, and the card then says `The last send may not have gone through. You can send again.` when it cannot confirm it.

## What I said

**What I said** lists what you typed, by day, across this host’s conversations, and the decisions you made. It is a full screen, opened from its row in the sidebar header. It opens on today, with a search box at the top and, under it, the conversations whose latest reply is still waiting for an answer. Every row of the selected day has **Copy** and **Quote**, and pressing a row opens the conversation the message was sent in. On a host without client navigation, pressing a row copies the message. A host that cannot answer the history calls keeps the previous today-only page, and a host that does not offer the search method does not show the search box.

### Search what you said

The box at the top of the page searches every message in the archive and every conversation Hermes still has on this host. Type at least two characters; after a pause of a quarter of a second the screen asks the daemon, so typing does not send one request per key. While it waits the page reads `Searching…`, then `Found 4` (or `Found 1 match`), and lists the matches newest first, at most 200. When there are more, a line says `Showing the latest 200 only`, and the count still says how many matched in all.

Each row has the date and time, the conversation’s title, and the line around the match with the match highlighted. **Copy** and **Quote** behave as they do in the day’s list, and pressing the row opens the conversation. The date is a button: it clears the query and returns the calendar to that day. **Escape** clears the query from anywhere on the page, and the **×** in the box does the same; an Escape that an input method uses to cancel a candidate does not clear it. On a narrow screen the results replace the calendar while a query is active, so the count and the rows are what you see.

Matching ignores case and folds full-width forms to their ordinary ones, so `ｑａ`, `qa` and `QA` find the same message, and a Chinese or Japanese substring works the same way. The query is matched literally, not as a regular expression. A decision is found through its question’s title and the option you chose: such a hit carries a **Decision** tag and shows the question and `You chose A: Blue-green` under the snippet. When the same message is also in the archive, it is listed once, as the decision.

The top of the results says when the answer is not complete. `Some months could not be read: 2026-03.` names an archive month that failed. `Some messages in 2026-03 are stored as counts only; other messages in those months can still be searched.` marks a month that ran past its size cap. `Some conversations were not fully searched: <names>. Their older messages may be missing.` names conversations whose timeline stopped at a page budget or at the deadline, five names and then a count. `Some older decisions are still being recorded.` appears while the decision sweep still covers older days.

### Unanswered questions

Under the search box, a block lists the conversations whose latest agent reply asked lettered questions and where nothing you wrote follows it; the block is hidden while a search is active. The header counts conversations: `Unanswered questions (3)`, or `Unanswered question (1)`. Each row shows the conversation’s title, the first question’s title shortened for the row, the number of questions, and how long the reply has waited; the longest wait is first. Waits use the same clock as the answer card and turn to the warning colour at thirty minutes. Pressing a row opens that conversation.

Five rows are shown; **N more** opens the rest and **Show less** folds them. The header folds the whole block. The block asks once when the page opens and once a minute while it stays open; a refresh that fails keeps the last rows and says `The last refresh failed; this may not be current.`

The list covers conversations with activity in the last seven days. It reads one latest page per conversation within a 1.5-second budget for the whole answer; a conversation that budget left unread is counted in `3 conversations were not checked.` rather than shown as answered. A conversation whose latest reply carries no lettered questions is not listed even when an earlier reply did, and archived conversations and child conversations another agent started are out of scope. A card dismissed with **Not options** leaves the block at once, and a card whose answer is counting down, or is being sent, is not listed.

### Only decisions

The day panel has a switch above the day’s summary: **Only decisions**. Press it and the day’s list becomes the decisions recorded on that day, newest first, and the switch shows a tick, `✓ Only decisions`; press it again to bring the messages back. A conversation filter chosen in the month ranking applies to the decisions too, so a decision from another conversation does not sit under a bar that says one conversation is shown.

A decision card shows the time and the conversation, the question’s title, and `You chose B: SQLite`; a note you wrote after the answer is on the card as `Added: …`. A long option is cut to two lines with **Show more**; nothing is cut silently. **Copy** copies a whole line, for example `2026-12-01 16:09 <title> chose A: Blue-green added: <note>`; the words follow the app language. Pressing the card body opens the conversation. An answer the plugin could not pair with a question reads `Answered 1C (question not matched)`, and a bare letter that could have meant several questions reads `Answered a (3 questions, cannot tell which one)`.

A day the slow sweep still covers says `Still recording the decisions from these days…` above the list, so a short list is not read as a day without decisions. When the ledger itself cannot be read, the panel says `Decisions are not available right now.` When some conversations of the last two days were unread, it says `Some conversations could not be read, so some decisions may be missing.`

In the calendar, a day with a decision has a small dot in the top-right corner of its cell, at the accent colour. Under the month’s four numbers the panel adds `Decisions this month: 8`; while the sweep still covers that month the line ends in `+`, as in `8+`, so the number is not read as final.

### The month

The wide screen keeps the whole month on one side and the selected day on the other. The grid starts on Monday. A day with no messages is a neutral cell, at the quiet end of the scale: darker than the first step on a dark theme, lighter than the first step on a light theme. Days with messages use four steps of the host's accent, from the whole history, not only the month you are looking at. The legend is **Less** / **More**. A bubble on the hovered or focused cell reads like `Nov 25 Wed · 41 messages` (one message: `Jan 14 Wed · 1 message`). The bubble stays inside the left and right edges of the grid, including a cell in the second column or the second column from the right. The bubble is a solid card with a thin border, a soft shadow and a small point under it that stays on the cell, and its label is one size larger than the cell's text on one line; on a light theme the card is white with dark text. Arrow keys move the highlight one day or one week, including into the next month. Enter selects that day. **T** selects today. The highlight moves before the selection does. The highlight is a dashed box just outside the cell. It appears only while you are using the keyboard (the arrow keys, Enter, Space, **T**, or Tab into the grid). A mouse or touch press does not show it. The selected day keeps that day's own step colour. A thin ring sits inside the cell, with a thin gap of the page colour between the fill and the ring. Today is not a box: the date is bold, and a small dot sits under it.

**‹** / **›** change the month, and December goes on to January of the next year. **Today** returns to today. **Refresh** reads again.

The month title, such as **November 2026**, opens the year: twelve months, four across on a wide screen and two across on a narrow one. Each month shows a short name and its total, and uses the same four steps. The short name does not repeat the year: Jan, Feb, and so on in English, and `1月`, `2月`, and so on in Simplified Chinese and Japanese. Months in the same row are the same height. The bubble, and the name a screen reader reads, still use the full month and year. Months before the first recorded day, and months after the current month, are dimmed and cannot be opened. A month in between with no messages is a neutral cell and can still be opened. A bubble reads like `October 2026 · 18 messages`. The month you are looking at keeps its own step colour, with the same thin inner ring and gap as a selected day. Changing the year does not leave that ring on the month with the same number. Enter opens that month.

On a narrow screen, the whole month opens by default and stays open when you choose a day or navigate. **▴** folds it to the selected week, and **▾** opens it again. In the week view the header arrows move a week and stop at the earliest day and at today. The list does not scroll sideways.

<img width="520" alt="What I said in the dark theme: January 2026 as a month grid, days with messages in green and empty days in grey, and a Less to More legend" src="docs/images/what-i-said-month-dark.png">

<img width="520" alt="What I said in the light theme: January 2026 as a month grid, days with messages in green and empty days in grey, and a Less to More legend" src="docs/images/what-i-said-month-light.png">

<img width="520" alt="What I said in the dark theme: the year 2026 as twelve months, busier months greener, months with no messages in grey, and December dimmed" src="docs/images/what-i-said-year-dark.png">

<img width="520" alt="What I said in the dark theme: the month title reads December 2025, with the later days of that month shaded green" src="docs/images/what-i-said-cross-year.png">

<img width="520" alt="What I said in the light theme on a phone: the whole month, November 2026, with its six week rows, the Less-to-More legend, and a button reading ▴ Hide the month" src="docs/images/what-i-said-narrow-month.png">

<img width="520" alt="What I said in the dark theme: November 2026, with a solid dark card above Nov 10 that reads Nov 10 Tue · 0 messages" src="docs/images/what-i-said-bubble-dark.png">

<img width="520" alt="What I said in the light theme: November 2026, with a white card pointing down at Nov 10 that reads Nov 10 Tue · 0 messages" src="docs/images/what-i-said-bubble-light.png">

### This month

Under the calendar, **This month** counts what you typed in the month on screen: `Messages`, `Days with messages`, `Busiest day` with that day's count, and `Average per day`. The average divides by the day number of today in the current month, so today counts, and by the whole month for a month that has ended. When two days tie for the busiest, the earlier one is named. Another month shows its own name in place of `This month` and that month's numbers.

`Most talked-to conversations` lists up to five conversations by messages in that month, then by the most recent message. Choose one to show only that conversation in the day's list: the row keeps an outline and a background, and a bar above the list reads `Showing only <title> · Clear`. Choose the row again, or the bar, to show every conversation. Changing the month clears the filter. When that conversation has nothing on the selected day, the list says `No messages from this conversation on this day`.

On a wide screen the left column is 320 px wide, the calendar and its legend stay at the top, and only the summary and the ranking scroll under them. On a narrow screen the calendar, legend, month toggle, full panel and day's list scroll together as one page. The four numbers wrap by their own width — the 390-wide screenshot below happens to show two rows of two — and the five conversations are one row of chips that scrolls sideways. A card on the first row of the narrow calendar opens below its cell instead of above it. Collapsing the month returns the panel to the month the week strip shows; a filter chosen in that month stays, and one chosen in another month is dropped.

The summary and the ranking say `Some conversations could not be read, so these totals and this list may be incomplete.` when the history read reported a short conversation list, a failed or unreadable archive, a skipped database, or conversations it could only read slowly; when the host sent no per-conversation counts at all; when the cells count more messages than the ranking's own conversations add up to (the list shows five, so five rows can sum to less than the month without this line); or when a day of that month was left uncertain. That line, the numbers and the list are three different states, and the panel keeps them apart: reconciled (the ranking and the cells were read from the same records), partial (what it shows is what has been read, and the may-be-incomplete line says so), or unavailable (the host sent no per-conversation counts, and the panel says the ranking is not available). A month with nothing in it says `No messages in this month` only in the first state; a month with no rows yet but an unread conversation says the ranking holds only what has been read. A conversation read by opening a day counts in the ranking as well as in the cell and the summary. The list shows five conversations, so its five rows can add up to less than the month. The day's rows are merged into the cell, the summary and the ranking only when all of these hold: its own read answered, the answer named the count-only records, every archive shard the day needed was read and none was defective, the conversation list it needed could be read and was not short, and no conversation holds one instant with both a record and an unmatched row. A shard that could not be read, or one that was defective, leaves the day on the host's count even when the answer came back and named its records; the text it could read is still listed. A day whose own answer failed keeps the host's count without adding or subtracting, lists whatever the conversation timelines return, and says its list may be incomplete; when the conversation list can be read, with no filter it also says its count and the rows it can list were not matched, and the line that says the day's messages could not be read appears only when the conversation list could not be read and the answer left no rows to show. A host that omits the count-only list, a short conversation list, a missing or defective archive shard, and a same-millisecond ambiguity within one conversation also leave the day on the host's count, and with no filter the list says `This day's count and the messages it can list were not matched, so the list may be short and the total may include messages it cannot show.`, except when the client's own directory read fails with the host's records named and no archive shard defective, which leaves only the plain may-be-incomplete line. Each of these days marks its month once its read settles, and is not kept for the next open, so opening it again reads it again; a day you leave before that settlement keeps no mark (the settling paths below say which ones). A filtered list answers only for the conversation it shows: it names an unmatched instant only when that conversation holds one, and a directory or archive problem still shows there as the plain may-be-incomplete line. The day's own difference is not turned into a claim that text was not kept. The count-only line under the list names only records the answer itself returned. A row the answer returned with text is a separate record and costs none of them; a row read from the timeline at the same conversation and instant may be one of them, so only the records beyond that row are named. While a conversation is filtered it counts that conversation's own records, so another conversation's record does not stand in for its empty answer. Most conversations on a real machine are not in the Hermes databases, so the may-be-incomplete line can stay on.

<img width="520" alt="What I said in the dark theme: the month summary under the calendar, reading 16 messages, 4 days with messages, busiest day Nov 27 · 7 and 0.6 a day, the may-be-incomplete note, and five conversations ranked from 6 down to 1" src="docs/images/what-i-said-month-panel.png">

<img width="720" alt="What I said in the dark theme: January 2026 filtered to Project log, with that row outlined in the ranking and Showing only Project log · Clear above the list" src="docs/images/what-i-said-filter.png">

<img width="340" alt="What I said at 390 wide, scrolled to the month summary: This month reads 15 messages, 4 days with messages, busiest day Nov 27 · 6 and 0.5 a day, with the may-be-incomplete note, one row of conversation chips, and the selected day's heading below" src="docs/images/what-i-said-narrow-month-summary.png">

### The selected day

The heading is `Nov 25 Wed · 41 messages · 9 conversations`, or `Today · Nov 27 Fri` for today. Each row shows the conversation title, the local time, and up to three lines. Press the row to open that conversation on the same host. **Copy** copies the message and shows `Copied`. **Quote** keeps that conversation's draft and adds the quote after the whole draft, with one blank line between them. An empty draft gets only the quote. The quote is not placed at the cursor. Every line of the quote starts with `> `, a blank line in the message becomes `>`, and one empty line follows the quote. When the conversation has no input, **Quote** opens the conversation and copies the quote, with `Can't insert into this conversation — quote copied`. A message with no text says `This message has no text to copy` or `This message has no text to quote`. This was checked on Paseo 0.18.1. An empty day says `Nothing from you on this day`. While the day is read it says `Reading this day…`.

This version reads Hermes directly. Opening a day also reads the timeline of the conversations active on it. Those rows are added to that day's cell, the summary and the ranking only when the day's own answer named its count-only records, every archive shard it needed was read and none was defective, the conversation list it needed was not short, and no conversation holds one instant with both a record and an unmatched row; otherwise the day keeps the host's count, says it may be incomplete, and is read again the next time you open it. Until a day is opened, its cell and the month and year totals can leave another provider's conversation out.

If some conversations could not be read, a line says `Some conversations could not be read, so some counts may be incomplete.` A day can also say `Conversations without readable history on this day: N`. If older text was not kept, it says `Some old days are stored as counts only; their message text is no longer available.`

Days follow the clock of the page. The same message can fall on different dates in different time zones.

## Install

Clear Chat 0.18.2.1 needs Paseo 0.16.0 or later. On Paseo 0.15.x this version cannot be installed or run normally; stay on Clear Chat 0.15.4.x. The checks for this release ran in the web interface that the `paseo` command starts, on an isolated daemon running Paseo 0.18.2, in a headless browser at 1280×800 and 390×844, with a synthetic agent that used no model and no network. They covered the answer card’s wait line, its recommendation label and focus, the five-second undo and its settings switch; the decision ledger, the decision cards, the card’s copy line, the calendar dot, the month’s decision line, and **Only decisions** showing one label with the tick; the search box with its results, decision hits, copy, quote, date jump and Escape at both widths, the notice that names a conversation that was only partly searched, and the same state not naming a conversation whose newest message is a machine message; and the unanswered block’s header, rows, wait and order, the row that opens its conversation, a card counting down not being listed, the block staying away when nothing is unanswered, and `The last refresh failed; this may not be current.` after the host stopped. The decision archive was written by the background run before the screen was opened for the first time, and eight decisions were read back from it. Two things were not read on the real page: conversations with no activity in the last seven days are not listed, and `Still recording the decisions from these days…` appears only on the day before yesterday or earlier, on a day the backfill has not reached — the real page was read on today only, and the automated tests cover both. The Paseo 0.18.2 desktop app was not checked for this release. A real agent provider, a physical phone or tablet, Paseo 0.16.x and Paseo 0.17.x were not checked either; the synthetic agent’s replies were two lettered questions each, so another reply shape and a structured question were not checked, and recalling or rewinding a message was not checked because the host’s web interface has no control for it. The screen and the settings page were read in English and Simplified Chinese; the Japanese text was not read on the real page for this release.

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.18.2.1
```

Installation runs `npm ci --include=dev --ignore-scripts` on the daemon host, so Node.js and npm must be available there and the host must be able to reach the npm registry.

To update an existing install to this version:

```bash
paseo plugin update clear-chat --ref v0.18.2.1 --yes
```

Open **Settings → Plugins → Clear Chat** and read the version line in the **Answer card** card. A directory install keeps the version information already in that directory, so it can show an older release. If the build carries no usable version, the line shows **Unknown**.

> [!IMPORTANT]
> Already using Beautiful Chat? Read [Upgrading from Beautiful Chat](#upgrading-from-beautiful-chat) **before** you install or remove anything. Removing a plugin in Paseo also deletes its settings.

<details>
<summary><b>Older Paseo versions (0.13 / 0.12), and how version numbers work</b></summary>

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
paseo plugin update clear-chat --ref v0.18.2.1 --yes
```

An update keeps the settings file. Values for the answer card, saved replies, dismissed false detections, and unfinished drafts are kept, and the new **Hold sends for 5 seconds so you can undo** switch is on until you store a value for it. A stored draft entry that is damaged, of an older shape, or of an unknown shape is ignored when the settings are read; it stays in the file until the settings are next written. The other drafts and your preferences still load, and the settings page no longer reports the whole file as invalid because of it. Keys for features this version no longer shows stay in the file and have no control on the settings page. A rollback to an earlier ref also keeps the file, but the effect of a specific rollback on settings is not guaranteed, so back the file up first if the settings matter. This release writes two new things under the plugin data directory on the daemon host: the decision ledger (`decisions-YYYY-MM.json` and `decisions-backfill.json`), and nothing else; the search keeps its timelines in memory only. After this update, **What I said** is the calendar with a search box, the unanswered block, and **Only decisions** on each day. A rollback to the previous release keeps the settings, the calendar, the archive and the quote’s blank line, and loses the decision view, the search, the unanswered block, and the wait line, recommendation label and undo countdown; it does not read the decision ledger. **Copy** and **Quote** stay. A rollback to a release before the calendar returns that screen to today only, does not read the archive this version writes, and does not bring back the conversation-header button or the panel beside the conversation. A rollback to a release older than 0.17.4.1 keeps the saved choices, but that version ignores `resumed: true`, so a card you continued asks for **Continue answering** again after a reload, and the screen’s rows return to copy-only if that release has no **Copy** or **Quote** buttons. Removing the plugin deletes its settings and the ledger.

After this update the conversation is no longer drawn by Clear Chat. Use [Better Paseo](https://paseo.sh/plugins/roundreddot/better-paseo) for that view. You will not see Clear Chat's step rows, tool cards, or sidebar.

The answer card opens from the button above the message box. After the update, a reply that asks lettered questions shows the button, for example **0/2 · 4m**, when that reply has finished; on a desktop, hover it for the full name, **Answer card · 0/2 answered · waiting 4 min** (on a narrow screen the panel opens with that title), and press it to open the card.

Startup does not delete anything under the plugin's data directory. Older image and history directories are left in place. This version does not use them.

## Settings

The page heading is **Clear Chat**; the first settings card is titled **Answer card**.

| Setting | Effect |
|---|---|
| Show an answer card under replies that ask lettered questions | On when no value is stored. A stored value still wins. The note under the switch says to reload the chat to update existing replies. |
| Hold sends for 5 seconds so you can undo | On when no value is stored. **Send** holds the answer for five seconds with **Undo** and **Send now**. Turning it off sends at once; turning it off while a countdown is running does not cancel that countdown. |
| Saved replies | One phrase per line. The default phrases are `Go with the recommended`, `Leave it for now`, and `Continue`. On the answer card, choosing a phrase inserts it and does not send. Editing here is saved on blur. |

**Installed version.** In the **Answer card** card, Clear Chat shows the version of the build this install was made from. A directory install keeps the version information already in that directory, so it can show an older release. If the build carries no usable version, the line shows **Unknown**.

**Report a problem** opens a GitHub issue form in your browser. Nothing is sent unless you submit that form.

Settings are saved on the host and shared by every client connected to that host.

## Languages

Clear Chat’s own text follows the Paseo app language: English, Simplified Chinese, and Japanese. The settings page, the answer card and the **What I said** screen are translated. This release’s new sentences — the decision cards and the month’s decision line, the search box and its notices, the unanswered block, the wait line and the undo countdown — are in all three language files. Paseo’s own text keeps Paseo’s language, and agent output is never translated. The plugin list shows the English description.

## Known limitations

- **Only decisions** reads an answer only when the message starts with it. Lines such as `选 A` or `就 B 吧` are not read as answers.
- A message that starts with an answer and goes on with a condition (`1A 的话我就不去了`) is kept as the answer plus the person’s words.
- A bare letter that answers a card with several questions is kept as one unmatched record, and a bare letter with no card in the last few replies is not kept at all.
- The decision list fills in over time. The plugin keeps yesterday and today current, then walks the conversations active in the last 31 days, twenty per run and newest activity first, so a day older than yesterday can stay without decisions until the sweep reaches it. A day the sweep still covers says so, and the month’s number ends in `+`. A conversation whose timeline cannot be read is skipped whole, so its decisions are missing rather than guessed.
- A decision needs the agent reply that asked it. When that reply is no longer on the host, the message is recorded as unmatched or not at all, and a day Hermes deleted before the reply was read keeps no decisions even when its messages are in the archive.
- The decision line under the month keeps the wording `Decisions this month` when you move to another month.
- A decision is read from the shape of your message, so a message that looks like an answer but was meant as prose can be recorded as a decision (`Plan 2B` is an example).
- Search matches literal substrings after folding case and width; it does not match by word, and a query shorter than two characters is not sent.
- Search lists at most the newest 200 matches. The count still says how many matched in all.
- Search can miss older messages: a conversation whose timeline stopped at its page budget or at the deadline is named at the top of the results, and its older messages may be missing. On a synthetic test agent whose timeline returned only the newest turn and reported no older page, earlier messages were not found and no notice appeared; this was not reproduced with a real provider.
- A message a month file kept as a count only cannot be searched, and the month is named.
- A decision the ledger could not pair with a question is not searchable, because a decision is searched by its question’s title and the chosen option’s text. Its message can still be found when its text is in the archive.
- A host that does not offer the search method does not show the search box.
- **Unanswered questions** reads only the latest reply of a conversation, and only conversations with activity in the last seven days. An earlier unanswered reply is not listed, and archived conversations and child conversations another agent started are out of scope.
- After you send an answer, a block that is already open can keep listing that conversation for up to a minute, until its next refresh sees your message.
- The unanswered block reads one latest page per conversation within a 1.5-second budget. A conversation the budget left unread is counted as not checked rather than listed, and the next refresh reads it again.
- A dismissal older than the newest 100 entries in the settings can reappear in the unanswered list.
- The wait line turns to the warning colour at thirty minutes in the panel; the button’s own text colour does not change.
- Two cards counting down at the same time: when the same answer is typed into the chat for the later card, the earlier card can take that message as its own echo and skip sending.
- Downgrading to a client without sent-answer records and then writing settings drops those records, so upgrading again can rebuild a sent card from the timeline and record an earlier message as its answer.
- A sent card is not shown again after a reload; the stored record is what keeps a later message from being read as its answer. If that record is missing — an older write, a failed write, or an eviction — the card falls back to the timeline and can record a message that came before the answer as its answer.
- A live send that never resolves stays in **sending** with no timeout; the fifteen-second confirmation applies only to a send restored after a reload.
- A countdown that a reload stops sends nothing and the card waits again; a reload cannot undo a send that has already left.
- **What I said** is a calendar of local days, not only today. A host that cannot answer the history calls keeps the today-only page. Paseo 0.18.2 answered the calls, so that fallback was not seen on a real host. Paseo 0.16.x was not checked.
- This version reads Hermes directly. Opening a day also reads the conversations active on it; their rows join the cell, the summary and the ranking only when the day's answer and the timeline can be matched, and the day says so when they cannot. Until a day is opened, its cell and the month and year totals can leave another provider's conversation out, and a day that only that provider has can stay closed. The earliest day you can open comes from the Hermes read.
- A conversation the Hermes read did not return is on that same fill-in. The fill-in still walks the timeline. The older timing — about one second per conversation restored from storage with Codex right after a daemon restart, and about four seconds for a test agent, measured on Paseo 0.17.4 — belongs to that path and was not measured again here.
- Hermes deletes old conversations. A day stays only if this plugin had already stored it. A month file that would pass 20 MB keeps later messages as counts only (`Some old days are stored as counts only; their message text is no longer available.`).
- **Quote** keeps the draft and adds the quote after it, with one blank line between them. It does not place the quote at the cursor. Two releases ago the quote sat against the draft with no line break; that was seen on Paseo 0.18.0. That fix was checked on Paseo 0.18.1. An archived conversation has no input, so **Quote** opens it and copies the quote. The archived case was checked on the calendar: the screen showed that sentence, and the quote was copied.
- The first time **Quote** opens a conversation, the input can take a few seconds to appear. One cold open on Paseo 0.18.0 took about 4.2 seconds. That was only seen on a prepared test conversation, not on an ordinary conversation, and it was not measured again after this fix.
- A row opens the conversation, not the message. On a host without client navigation, a row press copies the message.
- A message with no text still has nothing to copy or quote. That row was not on the page in this check.
- Conversations another agent started are not listed, and nothing typed into them directly is listed either. Conversations whose provider is unavailable are not listed by the host.
- A message that opens with a machine shape is not listed.
- A card on the first row of the narrow month opens below its cell and can cover the next row of the month. On a wide screen it still opens above the cell and can cover the weekday names.
- On a narrow screen the header arrows were 44×44 in the browser check. **Today** and **Refresh** were shorter than 44 px in the first check and were not measured again.
- On a narrow screen the four numbers behind **This month** wrap by their own width; the 390-wide screenshot happens to show two rows of two, and a wider row can show them on one. The row of conversation chips can cut the last one at the right edge until you scroll it.
- The bubble's shadow was seen in the Paseo 0.18.1 browser and in the Paseo 0.18.1 desktop app. On another host, or outside the web interface, it may not be drawn; the card keeps its border and its solid fill.
- On a real machine most conversations are not in the Hermes databases, so `Some conversations could not be read, so these totals and this list may be incomplete.` can stay on between the four numbers and the ranking.
- The number on each cell uses whichever of the dark or light text reads more clearly on it. The browser check read at least 4.5 to 1 on every step (the lowest 4.66 to 1). An accent written as hsl or oklch was not entered in the browser UI. The text-size setting was not shown to change the calendar's type size.
- Leaving the calendar open across local midnight was not checked.
- The browser checks for this release ran in the web interface that the `paseo` command starts, on an isolated daemon running Paseo 0.18.2, in a headless browser at 1280×800 and 390×844. They read the answer card’s wait line (`0/2 · 4m`, `Answer card · 0/2 answered · waiting 4 min`), the **Recommended** label and the keyboard focus on the recommended option at both widths and in Simplified Chinese, the five-second countdown with **Undo** and **Send now**, the settings switch on and off, and eight decisions in the day view with their copy text, the calendar dot and `Decisions this month: 8`. The search box was read at both widths with `Found 4`, a decision tag and its question and choice, an NFKC and case match on `ｑａ` and `qa`, the date jump, Copy, Quote, the clear control and Escape. The console showed no plugin error and the daemon log held no error line. The Paseo 0.18.2 desktop app was not checked for this release, and neither were a real provider, a physical phone or tablet, Paseo 0.16.x, or Paseo 0.17.x.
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
- Removing the plugin deletes its settings. Back them up first. Startup does not delete older files in the plugin data directory.

## Privacy and data on the host

- Clear Chat does not send conversation content off the host, to agent providers, or to any other service, except the message you send yourself. **Send** on the answer card sends one message, written as you, through Paseo to the agent of the current chat, like a message you type.
- **What I said** reads Hermes's databases read-only and does not write them. It stores a local archive of messages it has already counted, under the plugin data directory on the daemon host, so a day can still be opened after Hermes has deleted the conversation. A month that would pass 20 MB stops storing new text and keeps counts. The archive is not a setting. **Copy** puts a message on your clipboard. **Quote** adds the quote after that conversation's draft, without sending it, or copies the quote when it cannot be inserted. The screen sends nothing.
- The decision ledger is a local archive of the questions you answered, in the plugin data directory on the daemon host: `decisions-YYYY-MM.json` holds the records and `decisions-backfill.json` holds how far the slow sweep has got. It is not a setting and it is never sent anywhere. The search runs on the daemon: the query and the matched text are read there and only the hits cross to the screen. The unanswered list reads conversation timelines through Paseo and stores no copy of them.
- **Send** on the answer card still sends one message as you, through Paseo, like a message you type. The five-second hold runs on the client; **Undo** cancels that send before it leaves.
- This version does not read local image files, highlight code, or register a provider copy.
- The only network use by Clear Chat itself is `npm ci` at install time.
- **Report a problem** opens a GitHub issue form in your browser. Nothing is sent unless you submit it.
- An existing plugin data directory is left in place. This version does not write an image store; the only new things it writes are the message archive and the decision ledger described above.

## FAQ

**Does Clear Chat still draw the conversation?** No. Step rows, tool cards, the sidebar, search, quote-and-reply, jump chips, and syntax highlighting are gone. The **Workspace changes during this turn** card is gone. Use [Better Paseo](https://paseo.sh/plugins/roundreddot/better-paseo) for the conversation view.

**Why do I not see the answer card?** Turn on **Show an answer card under replies that ask lettered questions**. The latest reply must have numbered questions, each with at least two lettered options, and either a recommendation mark or a short-reply hint such as “reply with” or “answer with”. The button for a reply appears above the message box when that reply has finished; press it to open the card.

**Which replies would the card recognise?** Numbered questions with at least two lettered options each, plus a recommendation mark or a short-reply hint. Code fences and quotations are ignored.

**Do I have to change how my agents are set up?** No. This version does not add a provider copy. Pasted-image handling from earlier releases is gone.

**Why is a message missing from What I said?** The calendar lists the messages it decides are yours, on the selected local day. A message that opens with a machine shape is not listed. Conversations another agent started are skipped, including text typed into them. Opening a day also reads another provider's conversation; its rows count only when the day's answer and the timeline can be matched, and an unopened day can look empty of it. A day Hermes deleted before this plugin stored it stays empty.

**Why is a decision missing from Only decisions?** The ledger records a message only when it starts with an answer to a question card, and the reply that asked has to be on the host. A day older than yesterday stays empty until the slow sweep reaches it, and the day says `Still recording the decisions from these days…` while that is true. Lines such as `选 A` are not read, and a bare letter with no card in reach is not kept.

**Why can’t I find an older message in search?** The search reads the archive and the conversations Hermes still has. A conversation whose timeline stopped before its beginning is named at the top of the results, and its older messages may be missing; a month kept as counts only cannot be searched at all. Both cases are named above the results rather than shown as `No matches`.

**Which Paseo versions work?** 0.16.0 or later. This release was checked in the web interface of Paseo 0.18.2 on an isolated daemon; the Paseo 0.18.2 desktop app was not checked. On Paseo 0.15.x this version cannot run normally: stay on Clear Chat 0.15.4.x. Older install paths for Paseo 0.13 and 0.12 are under [Install](#install); the 0.13 commands are still untested.

**What happens to my settings if I remove the plugin?** They are deleted with the plugin. Back them up first. See [Upgrading from Beautiful Chat](#upgrading-from-beautiful-chat).

**Does Clear Chat send my conversation anywhere?** No, except the answer you send yourself, which goes through Paseo like any message you type. The full statement is in [OVERVIEW](OVERVIEW.md).

## Troubleshooting

| Problem | What to do |
|---|---|
| Installing through the Cafe plugin fails. | Retry with the Paseo CLI command in [Install](#install), using the same repository and release ref. Clear Chat installs its dependencies with `npm ci --include=dev --ignore-scripts`, so Node.js and npm must be available on the daemon host, and its network must reach the npm registry. If you manage the checkout yourself, run `npm ci --include=dev --ignore-scripts` there before retrying. |
| Installation stops because the plugin needs a newer Paseo version. | Clear Chat 0.18.2.1 needs Paseo 0.16.0 or newer on the daemon host and on every connected app. On Paseo 0.15.x, stay on Clear Chat 0.15.4.x. For older hosts, see the [Install](#install) section. |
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
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.18.2.1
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

Something wrong, or an idea? [Open an issue on GitHub](https://github.com/jasonhnd/paseo-clear-chat/issues/new/choose). You can also use **Report a problem** at the bottom of the settings page. Chinese and Japanese are welcome too. Every release is listed in the [changelog](CHANGELOG.md).

The bug form asks for a redacted screenshot or video for a UI problem; if you cannot provide one, say why. For a non-UI problem, enter `N/A — not a UI issue` if no image is relevant. Give the installed product version if known; an installed Git revision is a commit, not a product version. The feature form asks for the use case and the expected result. The forms' live GitHub rendering and submission have not been tested.

## Credits

Clear Chat is based on [Beautiful Chat](https://github.com/ABorakati/beautiful-chat) by ABorakati, under the MIT License. The original copyright notice is kept in [LICENSE](LICENSE).

For developers: build steps and project layout are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## License

[MIT](LICENSE)
