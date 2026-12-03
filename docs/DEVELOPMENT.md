# Developing Clear Chat

[Back to README](../README.md)

Contributor notes. Installing and using Clear Chat is in the [README](../README.md).

Clear Chat is a Paseo plugin for the answer card and the question notification. It does not register timeline transformers, timeline renderers, a sidebar, or a provider.

## Requirements

`paseo-plugin.json` requires Paseo `>=0.18.0`. The development dependency is `@getpaseo/plugin` 0.18.2.

## What the entries register

`index.client.tsx` checks for plugin RPC and `addSettingsScreen`, then registers one settings screen (`chat-presentation`) whose title comes from `settings.title` (**Answer card** in English) and, when the host exposes `addComposerPill`, the answer card as a composer pill above the input. It stores unfinished answer drafts in host settings and writes answer progress onto the current composer metadata when that API is present. The card itself is mounted in the pill popover (`client/components/answer-pill-content.tsx`); nothing else mounts it. On load the client seeds `preferences.notificationLanguage` when no value is stored, and it writes the value again when the app language changes or the settings page is opened; a plain connect never overwrites a stored language.

`client/components/option-card.tsx` is the card. `client/option-questions.ts` decides which replies are questions. `client/option-session.ts` keeps choices, drafts, and whether a later user message counts as an answer. `client/answer-feed.ts` publishes timeline rows into that session, and the plugin entry calls `startAnswerFeed` for the conversation in front of the user (`history: "tail"`: the pill only needs the newest reply).

`index.server.ts` checks for `registerSettings` and `handle`, copies a Beautiful Chat settings file on first start when Clear Chat has none (`server/settings-migration.ts`), registers the host settings schema in `shared/settings.ts`, and starts the question-notification loop. That loop reuses the unanswered-questions scan (`server/unanswered-questions.ts`), sends through `server.notifications.send`, and keeps its identity set in the plugin data directory (`server/question-notification-state.ts`). A turn-end hook schedules one extra scan; child and background agents do not. `stop()` ends the loop and forbids a send from a scan already running. Startup does not delete plugin-data files. The same loop also sends the reminder ladder: one more notification when a reply is still waiting 30 minutes after its first notification, an optional second one after 2 hours, quiet hours in local time, and a per-workspace "Snooze today". The rules are rule 13 in the shared header.

The settings schema still accepts keys from the old conversation view. The settings page (`client/settings-page.tsx`) renders the answer-card switch, the question-notification switch, the 30-minute and 2-hour reminder switches, the quiet-hours fields, saved replies, the installed version, and **Report a problem**. When `showAnswerCard` or `showQuestionNotifications` is absent, the default in `client/preferences.ts` is on. The 30-minute reminder is on unless stored off; the 2-hour reminder is off unless stored on. A stored value wins. Quiet hours need both `HH:MM` fields; an empty or invalid pair turns them off, and the daemon uses its own local clock.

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
  shared/question-notifications.ts # rules, identity, text in en / zh-CN / ja
  shared/unanswered-questions.ts
  shared/settings.ts         # host settings schema
  shared/startup-diagnostics.ts
  client/settings-page.tsx
  client/preferences.ts
  client/components/option-card.tsx
  client/option-questions.ts
  client/option-session.ts
  client/answer-feed.ts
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

Quiet hours are `preferences.questionNudgeQuietStart` / `questionNudgeQuietEnd`, local `HH:MM`; a window that starts after it ends crosses midnight. Quiet hours only hold reminders — the first notification is unchanged — and nothing is replayed when the window ends. "Snooze today" is per workspace and per local day in `preferences.questionNudgeSnoozes`. It lives on each unanswered row in **What I said**, not in the notification's open handler: `client.onNotificationOpen` receives only the event and navigation actions, so it has no surface on which to draw a button. A snooze suppresses both first notifications and reminders in that workspace until local midnight; a still-waiting question is announced once after the day has passed. Known limits: a reminder that the host actually delivered but reported as timed out can be sent again after its 60-second dedup window; a conversation outside one scan's 40-conversation window, unchecked, or without a workspace id gets no reminder until a later read; a snooze hides new questions in that workspace for the rest of the day; and a card dismissed with "Not options" before a daemon restart can still be reminded afterwards, because the stored dismissal is keyed by a page instant that the replay rewrites.

## Version files

`package.json`, the root `version` fields in `package-lock.json`, and the `vX.Y.Z.W · ` prefix of `paseo-plugin.json` `description` must match. `node scripts/bump-version.cjs <version>` updates those three and prints document lines that still name the old version. It does not rewrite the documents. `npm run manifest:version` rewrites only the manifest description prefix from `package.json`.

## Languages

User-facing strings live in `client/locales/en.json`, `zh-CN.json`, and `ja.json`. The notification's title and body are templates in `shared/question-notifications.ts`, keyed by `en`, `zh-CN` and `ja`; they are not locale files because the daemon, not the client, formats them. The plugin list has no translated description field; it shows the English manifest description.
