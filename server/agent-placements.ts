import type { PluginHookAgent } from "@getpaseo/plugin/server";
import type { UnansweredAgentPlacement } from "./history-conversations";

/**
 * The lifecycle map is a cache, not a directory. An agent that never archives and never
 * reports again must not keep an entry forever, so the oldest placements leave once the
 * map is full. The limit is far above the agents one host keeps open at a time.
 */
export const AGENT_PLACEMENT_LIMIT = 1024;

/**
 * Remember the parent and background facts the hooks report for one agent. A top-level
 * foreground agent carries nothing worth remembering and is left out. Updating an id keeps
 * its original position, so a long-lived child is not pushed out before newer ones.
 */
export function noteAgentPlacement(
  placements: Map<string, UnansweredAgentPlacement>,
  agent: PluginHookAgent | undefined,
  limit: number = AGENT_PLACEMENT_LIMIT,
): void {
  if (!agent?.id || (!agent.parentAgentId && !agent.background)) return;
  placements.set(agent.id, {
    parentAgentId: agent.parentAgentId ?? null,
    background: agent.background,
  });
  const bounded = Math.max(1, limit);
  while (placements.size > bounded) {
    const oldest = placements.keys().next().value;
    if (oldest === undefined) break;
    placements.delete(oldest);
  }
}
