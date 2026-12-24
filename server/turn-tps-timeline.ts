import type { PluginServerContext } from "@getpaseo/plugin/server";
import { turnTpsAppendInputSchema, turnTpsAppendRpc } from "../shared/turn-tps";

/**
 * Retired timeline writer.
 *
 * The previous release appended one `turn-tps` row to the agent timeline at the end of a turn. Plugins
 * that read the raw timeline (better-paseo 1.9.0) treat the last row of a turn as that turn's
 * end, so the appended row shifted their duration and footer layout. Current releases never write a
 * timeline row. The RPC stays registered as a validated no-op so a still-loaded older client
 * receives `{ appended: false }` instead of an unknown-method error.
 */
export function registerTurnTpsTimeline(
  server: Pick<PluginServerContext, "handle">,
): boolean {
  if (!server || typeof server.handle !== "function") return false;
  try {
    server.handle(turnTpsAppendRpc, async (rawInput): Promise<{ appended: boolean }> => {
      const parsed = turnTpsAppendInputSchema.safeParse(rawInput);
      if (!parsed.success) throw new Error("Invalid turn TPS request");
      return { appended: false };
    });
    return true;
  } catch {
    return false;
  }
}
