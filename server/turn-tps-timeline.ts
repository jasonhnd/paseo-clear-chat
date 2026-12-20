import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  TURN_TPS_KIND,
  TURN_TPS_PLUGIN_ID,
  TURN_TPS_VERSION,
  turnTpsAppendInputSchema,
  turnTpsAppendRpc,
  turnTpsItemId,
  type TurnTpsAppendInput,
} from "../shared/turn-tps";

/** How many recent agent+turn keys one plugin process remembers. */
const MAX_SEEN_KEYS = 2000;

/**
 * Appends one `turn-tps` row to an agent's timeline on behalf of a plugin client.
 *
 * Identity limit: the host hands an RPC handler only `{ paseo }` (PluginHandlerContext);
 * it does not say which client or which conversation sent the call. The RPC itself needs
 * daemon.manage on the caller's connection. This handler therefore checks everything the
 * host does expose: the agent exists, is not archived/internal, belongs to a workspace the
 * daemon lists, the turn key matches a real assistant row in that agent's timeline, and the
 * kind, version and data are fixed here (only two positive integers, strict schema). It
 * cannot tell whether the caller is the client showing that agent's conversation.
 */
export function registerTurnTpsTimeline(
  server: Pick<PluginServerContext, "handle">,
): boolean {
  if (!server || typeof server.handle !== "function") return false;
  // One entry per agent and turn for this plugin process. A daemon restart or replay is
  // covered by scanning the appended rows already present in the tail page.
  const seen = new Set<string>();
  const remember = (key: string): void => {
    seen.add(key);
    while (seen.size > MAX_SEEN_KEYS) {
      const oldest = seen.values().next().value;
      if (oldest === undefined) break;
      seen.delete(oldest);
    }
  };
  try {
    server.handle(turnTpsAppendRpc, async (rawInput, context): Promise<{ appended: boolean }> => {
      const parsed = turnTpsAppendInputSchema.safeParse(rawInput);
      if (!parsed.success) throw new Error("Invalid turn TPS request");
      const input: TurnTpsAppendInput = parsed.data;
      const paseo = context?.paseo;
      if (!paseo?.agents || typeof paseo.agents.ref !== "function") throw new Error("Host unavailable");
      const handle = paseo.agents.ref(input.agentId);
      const refreshed = await handle.refresh();
      const agent = refreshed?.agent;
      if (!agent || agent.id !== input.agentId) throw new Error("Unknown agent");
      if (agent.archivedAt || agent.internal || agent.background) throw new Error("Agent is not available");
      const workspaceId = agent.workspaceId;
      if (typeof workspaceId !== "string" || !workspaceId) throw new Error("Agent has no workspace");
      if (!paseo.workspaces || typeof paseo.workspaces.list !== "function") throw new Error("Host unavailable");
      const workspaces = await paseo.workspaces.list();
      const visible = Array.isArray(workspaces?.entries)
        && workspaces.entries.some(entry => entry && entry.id === workspaceId);
      if (!visible) throw new Error("Workspace is not visible");

      const page = await handle.timeline.refetch({ direction: "tail", projection: "projected" });
      if (page?.error) throw new Error("Could not read the timeline");
      const entries = Array.isArray(page?.entries) ? page.entries : [];
      const key = `${input.agentId}\0${input.turnKey}`;
      const itemId = turnTpsItemId(input.turnKey);
      const hasTurn = entries.some(entry => entry?.item?.type === "assistant_message"
        && Date.parse(entry.timestamp) === Number(input.turnKey));
      if (!hasTurn) throw new Error("Unknown turn");
      const existing = entries.some(entry => entry?.item?.type === "plugin"
        && entry.item.pluginId === TURN_TPS_PLUGIN_ID
        && entry.item.kind === TURN_TPS_KIND && entry.item.id === itemId);
      if (existing) {
        remember(key);
        return { appended: false };
      }
      if (seen.has(key)) return { appended: false };

      // Reserve the key synchronously before awaiting append: a concurrent request for the
      // same agent and turn then sees the reservation and returns without a second append.
      remember(key);
      try {
        await handle.timeline.append({
          type: "plugin",
          id: itemId,
          kind: TURN_TPS_KIND,
          version: TURN_TPS_VERSION,
          data: { tokens: input.tokens, tps: input.tps },
        });
      } catch (error) {
        // The append did not land: release the reservation so a later retry can try again.
        seen.delete(key);
        throw error;
      }
      return { appended: true };
    });
    return true;
  } catch {
    return false;
  }
}
