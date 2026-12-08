export const ANSWER_QUEUE_SCREEN_ID = "answer-queue";
/** The scope the queue screen activates so its own card actions only run while it is open. */
export const ANSWER_QUEUE_SCOPE = "answer-queue";
export const OPEN_ANSWER_QUEUE_ACTION = "open-answer-queue";
export const NEXT_CARD_ACTION = "next-card";
export const PREVIOUS_CARD_ACTION = "previous-card";
/**
 * Host-level default key; this is an in-app shortcut, not an operating-system hotkey.
 *
 * Chosen so it is not one of Paseo's own default keys: `Cmd+Shift+A` / `Ctrl+Shift+A` is the
 * host's New agent, so the queue never opened. `test/answer-queue-shortcut.test.cjs` keeps the
 * host's default table (0.20.0 and 0.20.1) and fails if this value appears in it. Users can
 * rebind it, and the host shows a collision in Settings → Shortcuts.
 */
export const OPEN_ANSWER_QUEUE_COMBO = "Mod+Shift+Y";
