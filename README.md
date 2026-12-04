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
  <a href="https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.19.1.2"><img alt="Version 0.19.1.2" src="https://img.shields.io/badge/version-0.19.1.2-blue"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://paseo.sh"><img alt="Paseo 0.18.0 or later, tested on 0.19.1" src="https://img.shields.io/badge/Paseo-%3E%3D0.18.0%20%C2%B7%20tested%200.19.1-5b5bd6"></a>
</p>

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.1.2
```

<p align="center">Needs Paseo 0.18.0 or later. Clear Chat adds the answer card and the review screens; it does not redraw the conversation.</p>

## Why use it

- **Answer without typing.** Click A, B or C, tick several when a question allows it, or choose **Other** and write your own; Clear Chat sends it as one normal message, such as `1B 2A` or `1A,C 2B`, and it can send the answers you have while another question is still open.
- **Nothing waits in silence.** The sidebar counts the conversations waiting for an answer, and one notification plus optional reminders bring you back to the question.
- **Your words stay findable.** A calendar of what you typed, a search over all of it, **Copy** and **Quote** on every row, and a week of decisions you can paste into a note.

## Install

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.1.2
```

1. In Paseo, open **Settings → Plugins → Clear Chat**. The first card is **Answer card**, and the answer card is on by default.
2. On Paseo 0.19.1, the first time Clear Chat runs in an app, Paseo asks **Allow plugin in this app?** — choose **Allow**. Until it is allowed, the card cannot be opened. **Settings → General → Run plugins without asking** turns that prompt off; on Paseo 0.19.1 that switch sits on the **General** page and asks for confirmation before it turns on.
3. Reload the chat so replies that are already there pick up the card.

To update later, with settings and data kept:

```bash
paseo plugin update clear-chat --ref v0.19.1.2 --yes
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

When a reply asks numbered questions with lettered options, a button appears above the message box. Press it, pick an option or choose **Other** to write your own, then **Send**. Your answer arrives as a message such as `1B 2A`, and whatever you were typing stays in the box. **Not options** dismisses a reply that only looked like a question.

<img width="800" alt="The answer card with lettered options and a send button" src="docs/images/readme/answer-card.png">

### Send the answers you have

If a reply asks three questions and you want to answer two for now, the card adds a line of its own above the buttons naming the questions that stay open: `Not answered: Q3`, or `Not answered: Q2, Q3` with more of them open. A run of three or more folds into a range (`Not answered: Q2–Q6`), and a longer list becomes a count (`Not answered: 4 questions`), so the line stays short. In the button row, a text button sits beside the main button: **Send answered (2/3)**. It sends just the answers you have, as one normal message such as `1A 3A`, and holds them for five seconds with **Undo** while **Hold sends for 5 seconds so you can undo** is on (the default); with that switch off, it sends at once. The note stays on the card, never in the message; screen readers also hear that only the answered questions are sent. The main button still waits until every question has an answer. While the agent is still working on its reply, a card you can still edit has no button above the message box, and a panel that is already open says the reply is still running; the button and the answers come back when the agent finishes.

<img width="800" alt="An answer card for three questions with two answered: the one-line note “Not answered: Q3” above the button row, then the text button “Send answered (2/3)” and a main button that still asks for an answer to Q3." src="docs/images/readme/send-answered.png">

### A question that takes several answers

When a question asks for more than one answer — **select all that apply**, **可多选**, **複数選択** and similar wording — the card shows checkboxes instead of one-choice rows. Every question also has a **Multiple** switch, so you can turn checkboxes on for a question the card did not recognise, or off for one it did. A multiple answer travels as `1A,C 2B`; a single answer still travels as `2B`. The decision cards on **What I said**, the search results, the **This week** list, both copies and the **Last time** line show it as `A, C`. Turning **Multiple** off keeps the first letter of the run, so the card never holds an answer its single-choice layout cannot show.

<img width="800" alt="An answer card with the Multiple switch on, two options ticked (A Type check, B Build), and a send button reading “Send 1A,B”." src="docs/images/readme/multiple.png">

### Approvals count as waiting

When an agent stops for permission to run a command, the conversation appears in **What I said** under **Waiting for you** as its own row, **Approval needed · execute**, with the tool name and — when the host records when the request arrived — how long it has waited. It also counts in the workspace badge and the **What I said** total. Pressing the row only opens the conversation; Clear Chat never approves or denies. Approval notifications are a separate switch, off by default.

<img width="800" alt="The What I said waiting list with a Production deploy row reading Approval needed · execute." src="docs/images/readme/approvals.png">

### A sub-agent's question reaches the parent

A helper agent's lettered question now appears in the parent's waiting list as an indented **Sub-agent · Cache choice** row under **Release train**, with the child's title and question. Pressing it opens the child, and your answer goes to the child, never to the parent. Background helpers stay hidden, and the conversation counts once in the badge.

<img width="800" alt="A Release train group heading with an indented Sub-agent · Cache choice row underneath it." src="docs/images/readme/subagent.png">

### What this conversation already decided

Above the question, one grey line shows what this conversation already settled: **Decided here: Postgres · Monday**, at most three short items and then **+N**. Press it for the date, the question and the chosen option; a several-answer decision shows **A, C**. With no decisions the card is unchanged.

<img width="800" alt="An answer card with the grey line Decided here: Postgres · Monday above the question tabs." src="docs/images/readme/decided-here.png">

### What the agent did with your answer

After you send, the receipt can add the outcome of the first completed turn: **Done 18:52 · 2 files · 3 commands (1 failed)**, **Failed** or **Canceled**. It counts files edited or written, shell commands and failed tools, and does not show file paths by default. It never says your answer caused the work, and a long-running turn still says **No new activity**.

### Answer several cards in a row

**Answer queue** opens from **What I said** and from a notification: every conversation waiting on lettered questions, oldest first, one card at a time with large targets and a fixed **Send to <conversation>**. After sending it shows the receipt briefly and moves on. Before sending it re-checks that the question is still waiting; while **Hold sends for 5 seconds so you can undo** is on (the default), **Undo** takes back that card only.

### Let the agent check past decisions

With **Let the AI look up what this project already decided** on (the default), an agent gets one read-only tool that answers from Clear Chat's own decision ledger for this project, within the last 90 days by default. It returns letters and option text, never your notes or raw messages, and writes nothing to your project folders.

### Counts in the sidebar

Each workspace row in the sidebar shows how many conversations are waiting for your answer, and the **What I said** row shows the total. The badge is not a button, so open **What I said** to see the list.

<img width="800" alt="Workspace rows in the sidebar with unanswered counts" src="docs/images/readme/sidebar-counts.png">

### A receipt after you answer

After you send, the button turns into a short receipt: **Sent**, then **Picked up at 13:24** once the agent starts on your answer. If nothing happens for ten minutes, it says **No new activity for 10 minutes** and offers **Open conversation**.

<img width="800" alt="The receipt above the message box after an answer is sent" src="docs/images/readme/receipt.png">

### How you answered last time

When the same question comes back in the same project, a grey line under it shows your earlier answer, for example **Last time (Dec 2, “Move orders to Postgres”): A — Yes — one window, no dual writes**. Press it to see the earlier question and all its options; nothing is preselected.

<img width="800" alt="A repeated question with the last answer shown under it" src="docs/images/readme/last-time.png">

### What I said

**What I said** opens from the sidebar header: a calendar of the days you typed, a search over everything you said, **Copy** and **Quote** on every row, and a list of the questions still waiting.

<img width="800" alt="The What I said screen with a calendar and a search box" src="docs/images/readme/what-i-said.png">

### This week's decisions

Under **Only decisions**, press **This week** for the decisions of the local Monday-to-Sunday week, grouped by day and then by conversation. **Copy as Markdown** and **Copy as CSV** put the whole list on your clipboard for a note, a ticket or a report.

<img width="800" alt="The This week list of decisions with copy buttons" src="docs/images/readme/week-decisions.png">

### Question notifications and reminders

When a reply is waiting for an answer, Paseo can send one notification that names the conversation. If it is still waiting 30 minutes later, one reminder follows, with an optional second at two hours. **Quiet hours** hold reminders at night, and **No more reminders today** on a waiting row stops them for that workspace.

<img width="800" alt="The notification and reminder settings" src="docs/images/readme/settings.png">

## Settings

Everything is in **Settings → Plugins → Clear Chat**: the answer card, the five-second undo, notifications and reminders, the sidebar counts, the context lines above the card, the receipt, the last-answer hint, and one read-only lookup for the agent. Every switch is on unless you turn it off, except **And again after 2 hours**, which is off by default. Settings are saved on the host and shared by every client connected to it. The full table is in the [guide](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#settings).

## Known limitations

- **The card reads the wording, not the intent.** Checkboxes turn on for phrases such as **select all that apply**, **可多选** and **複数選択**; a phrase the card does not recognise stays single until you press **Multiple**, and a question that only mentions several answers can be switched back. Turning **Multiple** off keeps the first letter of the run.
- **A typed several-answer message has one compact form.** Type `1A,C` or `1A, C` and the card restores the ticked options and turns **Multiple** on. A comma, a space and then a word — `1A, B is better` — reads as a note on a single answer, and so does a full-width comma (`1A，C`) or two spaces after the comma.
- **A partial send leaves the open questions to the agent.** It can answer them itself or ask again. The card names them; the message carries only the answers you sent.
- **An older Clear Chat knows one letter.** A several-answer record reads as its first letter in a release before this one.
- **An approval's wait time depends on the host.** The row shows **Wait time unavailable** when the host does not stamp the permission request; on Paseo 0.19.1 it did not.
- **A sub-agent's identity is in-process.** A child whose parent label the host cleared is matched from the plugin's own record; after a restart or eviction it can look like an unrelated conversation.
- **The outcome receipt covers one turn.** Only the first completed turn after the answer is attributed, and an unknown failure shows the generic **Failed**.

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
