/**
 * Whether the answer queue screen is mounted in this client instance.
 *
 * A 0.20.0 action's `run` gets no "which screen is open" information: `PluginGlobalCommandContext`
 * (`@getpaseo/plugin/dist/client/contracts.d.ts:452-464`) carries the paseo API, rpc, `openScreen`,
 * `composers` and `openSettings`, and the only `currentScreen` the client package declares is on a
 * sidebar item's props (`:101-107`), not on anything the action can read. Without a check, pressing
 * the open shortcut while the queue is already open makes the host push a second copy of the same
 * surface on top of the first one (observed on 0.20.1: `queues 2 / columns 2 / rows 30`).
 *
 * The screen therefore records its own mount here, and the action opens the screen only when the
 * count is zero. Limits: the count lives in this module, so it belongs to one client instance —
 * another window or tab runs its own copy and tracks its own queue. It also cannot tell a visible
 * queue from one the host keeps mounted underneath another route; both count as open, so the
 * shortcut does nothing rather than stacking. The count never goes below zero, because a count
 * stuck negative would silently disable the guard for the rest of the session.
 */
let mountedScreens = 0;

export function markAnswerQueueScreenMounted(): void {
  mountedScreens += 1;
}

export function markAnswerQueueScreenUnmounted(): void {
  if (mountedScreens > 0) mountedScreens -= 1;
}

/** True while at least one answer queue screen is mounted in this client. */
export function isAnswerQueueScreenMounted(): boolean {
  return mountedScreens > 0;
}
