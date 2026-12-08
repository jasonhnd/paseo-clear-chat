export const ANSWER_QUEUE_SCREEN_ID = "answer-queue";
/** The scope the queue screen activates so its own card actions only run while it is open. */
export const ANSWER_QUEUE_SCOPE = "answer-queue";
export const OPEN_ANSWER_QUEUE_ACTION = "open-answer-queue";
export const NEXT_CARD_ACTION = "next-card";
export const PREVIOUS_CARD_ACTION = "previous-card";
/**
 * Host-level default key; this is an in-app shortcut, not an operating-system hotkey.
 *
 * Chosen so it collides with neither table: Paseo binds `Cmd+Shift+A` / `Ctrl+Shift+A` to New
 * agent (the old default, so the queue never opened), and the browsers Paseo's web UI runs in
 * keep their own `Mod+Shift` keys — Edge uses `Ctrl+Shift+Y` for Collections, so the obvious
 * mnemonic was out too. `test/answer-queue-shortcut.test.cjs` holds both tables and fails when
 * this value appears in either. Users can rebind it, and the host shows a collision in
 * Settings → Shortcuts.
 */
export const OPEN_ANSWER_QUEUE_COMBO = "Mod+Shift+X";
