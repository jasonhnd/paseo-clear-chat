import { z } from "zod";

/**
 * The client's supplementary directory of project-less agents.
 *
 * On Paseo 0.22 the plugin server's daemon connection does not advertise
 * `projectlessWorkspaces`, so `paseo.agents.list()` in the server process hides every agent
 * whose workspace has no project (`entry.project === null`). The app connection the plugin
 * client runs on does see them. The client therefore attaches the project-less entries of
 * its own `agents.list` to the history reads as this optional `projectlessAgents` field.
 *
 * The field is advisory input from the client: every entry is validated here, duplicates are
 * dropped (first one wins — a server directory entry with the same id still wins later in
 * `server/history-conversations.ts`), and the list is capped. A malformed entry is skipped,
 * never allowed to fail the whole history answer; a non-array value is treated as no report.
 * An omitted field means "an older client" and keeps the behaviour exactly as before.
 */

/** Most entries one report may carry; well above any directory a real host holds. */
export const PROJECTLESS_REPORT_LIMIT = 500;

const shortString = z.string().max(200);
const textString = z.string().max(4000);

export const projectlessAgentSchema = z.object({
  id: z.string().min(1).max(200),
  /** `runtimeInfo.sessionId` of the agent, the Hermes session the history reader matches on. */
  sessionId: z.string().max(200).nullable().optional(),
  workspaceId: z.string().max(200).nullable().optional(),
  cwd: textString.nullable().optional(),
  title: textString.nullable().optional(),
  createdAt: z.string().max(64).nullable().optional(),
  updatedAt: z.string().max(64).nullable().optional(),
  lastUserMessageAt: z.string().max(64).nullable().optional(),
  archivedAt: z.string().max(64).nullable().optional(),
  status: shortString.nullable().optional(),
  parentAgentId: z.string().max(200).nullable().optional(),
  background: z.boolean().optional(),
  internal: z.boolean().optional(),
});

export type ProjectlessReportAgent = z.output<typeof projectlessAgentSchema>;

/**
 * Validate, dedupe and cap one report. `undefined` (field omitted), `null` or any non-array
 * value all mean "no report". A row without a usable id or with a wrong field type is
 * dropped; duplicate ids keep the first row.
 */
export function normalizeProjectlessAgents(raw: unknown): ProjectlessReportAgent[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const agents: ProjectlessReportAgent[] = [];
  for (const item of raw) {
    if (agents.length >= PROJECTLESS_REPORT_LIMIT) break;
    const parsed = projectlessAgentSchema.safeParse(item);
    if (!parsed.success) continue;
    const agent = parsed.data;
    if (seen.has(agent.id)) continue;
    seen.add(agent.id);
    agents.push(agent);
  }
  return agents;
}

/**
 * The optional input field every history RPC carries. A transform keeps the parsed output
 * typed and sanitized; the handler normalizes again so a direct handler call (tests) cannot
 * skip the checks. `z.unknown()` accepts a broken client's shape and the transform turns it
 * into "no report" instead of rejecting the whole call.
 */
export const projectlessAgentsInputSchema = z.unknown().optional().transform(
  (raw: unknown): ProjectlessReportAgent[] | undefined => normalizeProjectlessAgents(raw),
);

/**
 * A stable signature of one report, used to decide whether a cached directory/answer (which
 * included an earlier report) may be reused. `null` means no report was given.
 */
export function projectlessReportKey(
  agents: readonly ProjectlessReportAgent[] | undefined | null,
): string | null {
  if (!agents) return null;
  return [...agents]
    .map(agent => [
      agent.id,
      agent.workspaceId ?? "",
      agent.archivedAt ?? "",
      agent.updatedAt ?? "",
      agent.lastUserMessageAt ?? "",
      agent.title ?? "",
    ].join("\u0001"))
    .sort()
    .join("\u0002");
}
