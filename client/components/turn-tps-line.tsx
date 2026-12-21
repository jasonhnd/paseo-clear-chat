import type { z } from "zod";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import type { turnTpsDataSchema } from "../../shared/turn-tps";

type TurnTpsData = z.output<typeof turnTpsDataSchema>;

/**
 * The previous release drew one line under each finished answer from a `turn-tps` timeline row.
 * Later releases no longer write those rows, but rows already stored in a conversation remain.
 * The renderer stays registered and draws nothing, so the host does not fall back to
 * "Plugin timeline item unavailable." for the old rows. Per-turn tokens stay on the answer
 * card and the "this turn" panel, as in earlier releases.
 */
export function TurnTpsLine(_props: PluginTimelineItemProps<TurnTpsData>): null {
  return null;
}
