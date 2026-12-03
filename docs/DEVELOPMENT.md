# Developing Clear Chat

[Back to README](../README.md)

Contributor notes. Installing and using Clear Chat is in the [README](../README.md).

Clear Chat is a Paseo plugin for the answer card and the question notification. It does not register timeline transformers, timeline renderers, a sidebar, or a provider.

## Requirements

`paseo-plugin.json` requires Paseo `>=0.18.0`. The development dependency is `@getpaseo/plugin` 0.18.2.

## What the entries register

`index.client.tsx` checks for plugin RPC and `addSettingsScreen`, then registers one settings screen (`chat-presentation`) whose title comes from `settings.title` (**Answer card** in English) and, when the host exposes `addComposerPill`, the answer card as a composer pill above the input. It stores unfinished answer drafts in host settings and writes answer progress onto the current composer metadata when that API is present. The card itself is mounted in the pill popover (`client/components/answer-pill-content.tsx`); nothing else mounts it. On load the client seeds `preferences.notificationLanguage` when no value is stored, and it writes the value again when the app language changes or the settings page is opened; a plain connect never overwrites a stored language.

`client/components/option-card.tsx` is the card. `client/option-questions.ts` decides which replies are questions. `client/option-session.ts` keeps choices, drafts, and whether a later user message counts as an answer. `client/answer-feed.ts` publishes timeline rows into that session, and the plugin entry calls `startAnswerFeed` for the conversation in front of the user (`history: "tail"`: the pill only needs the newest reply).

`index.server.ts` checks for `registerSettings` and `handle`, copies a Beautiful Chat settings file on first start when Clear Chat has none (`server/settings-migration.ts`), registers the host settings schema in `shared/settings.ts`, and starts the question-notification loop. That loop reuses the unanswered-questions scan (`server/unanswered-questions.ts`), sends through `server.notifications.send`, and keeps its identity set in the plugin data directory (`server/question-notification-state.ts`). A turn-end hook schedules one extra scan; child and background agents do not. `stop()` ends the loop and forbids a send from a scan already running. Startup does not delete plugin-data files.

The settings schema still accepts keys from the old conversation view. The settings page (`client/settings-page.tsx`) renders the answer-card switch, the undo switch, the question-notification switch, the answer-receipt switch, saved replies, the installed version, and **Report a problem**. When `showAnswerCard` or `showQuestionNotifications` is absent, the default in `client/preferences.ts` is on. A stored value wins.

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
  client/answer-receipt.ts  # post-send receipt rules and its one shared timer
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

The question-notification rules live in the header comment of `shared/question-notifications.ts`; read that before changing the scan. A reply's identity is its conversation, a hash of the reply text and the host's record of the conversation's last user message — never a page timestamp — so a host replay that rewrites `askedAt` does not make an old reply new. A waiting reply whose conversation has no user message after the first enable is old and is not announced. `server/question-notification-state.ts` stores the set as version 2, written private (0600) through a same-directory temporary file, with the first-enable instant; a version 1 file or one without `installedAt` is treated as absent and logged once.

## Answer receipt

`client/answer-receipt.ts` keeps one line where the answer button was: `Sent`, `Picked up at HH:MM`, `No new activity for 10 minutes`, or the agent's own `error` / `closed` state. The rules and their known limits live in that file's header comment; read it before changing the receipt. The receipt starts only at `option-session`'s `sent`, uses the saved `sentAt` as its reference, and follows the agent snapshot's `status` and `lastActivityAt` — it never reads the timeline and is not persisted. An agent that was already running when the answer left is not counted as a pickup. After a pickup the strip hides ten seconds later; the quiet state stays with `Open conversation` until new activity, the close control, or a newer answer card takes the pill. The composer pin observes the focused conversation and keeps the pill after a send, so the receipt is visible without opening the card; a newer answer card turns the same pill back into the answer button. Every tracked card shares one timer, armed for the earliest quiet or pickup-hide deadline. `Open conversation` focuses the conversation's composer through `useComposers`. With the answer-receipt switch off, a sent card leaves no button, as before. The receipt is not in the chat transcript.

## Version files

`package.json`, the root `version` fields in `package-lock.json`, and the `vX.Y.Z.W · ` prefix of `paseo-plugin.json` `description` must match. `node scripts/bump-version.cjs <version>` updates those three and prints document lines that still name the old version. It does not rewrite the documents. `npm run manifest:version` rewrites only the manifest description prefix from `package.json`.

## Languages

User-facing strings live in `client/locales/en.json`, `zh-CN.json`, and `ja.json`. The notification's title and body are templates in `shared/question-notifications.ts`, keyed by `en`, `zh-CN` and `ja`; they are not locale files because the daemon, not the client, formats them. The plugin list has no translated description field; it shows the English manifest description.
