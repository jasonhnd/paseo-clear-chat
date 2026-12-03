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
  <a href="https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.18.2.3"><img alt="Version 0.18.2.3" src="https://img.shields.io/badge/version-0.18.2.3-blue"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://paseo.sh"><img alt="Paseo 0.18.0 or later, tested on 0.18.2" src="https://img.shields.io/badge/Paseo-%3E%3D0.18.0%20%C2%B7%20tested%200.18.2-5b5bd6"></a>
</p>

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.18.2.3
```

<p align="center">Needs Paseo 0.18.0 or later. Clear Chat adds the answer card and the review screens; it does not redraw the conversation.</p>

## Why use it

- **Answer without typing.** Click A, B or C, or choose **Other** and write your own; Clear Chat sends it as one normal message, such as `1B 2A`.
- **Nothing waits in silence.** The sidebar counts the conversations waiting for an answer, and one notification plus optional reminders bring you back to the question.
- **Your words stay findable.** A calendar of what you typed, a search over all of it, **Copy** and **Quote** on every row, and a week of decisions you can paste into a note.

## Install

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.18.2.3
```

1. In Paseo, open **Settings → Plugins → Clear Chat**. The first card is **Answer card**, and the answer card is on by default.
2. Reload the chat so replies that are already there pick up the card.

To update later, with settings and data kept:

```bash
paseo plugin update clear-chat --ref v0.18.2.3 --yes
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

Everything is in **Settings → Plugins → Clear Chat**: the answer card, the five-second undo, notifications and reminders, the sidebar counts, the context lines above the card, the receipt and the last-answer hint. Every switch is on unless you turn it off, except **And again after 2 hours**, which is off by default. Settings are saved on the host and shared by every client connected to it. The full table is in the [guide](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.md#settings).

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
