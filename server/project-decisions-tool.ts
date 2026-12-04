import {
  defineAgentTool,
  type AgentToolDefinition,
  type PluginHookResult,
  type PluginSessionOpenRequest,
} from "@getpaseo/plugin/server";
import {
  formatProjectDecisions,
  projectDecisionsInputSchema,
  selectProjectDecisions,
  PROJECT_DECISION_DEFAULT_DAYS,
  PROJECT_DECISIONS_TOOL_DESCRIPTION,
  PROJECT_DECISIONS_TOOL_NAME,
  PROJECT_DECISIONS_TOOL_TITLE,
} from "../shared/project-decisions";
import type { DecisionLedger } from "./decision-recall";

/**
 * The agent-facing side of "what did this project already decide?".
 *
 * The tool is attached in `agent.open.before` and only for `purpose: "interactive"`. That hook
 * returns `tools` and nothing else: no `appendSystemPrompt`, so the plugin never adds text to a
 * system prompt, and an agent that does not call the tool costs nothing.
 *
 * The tool is read-only. It reads the plugin's ledger through the same revision-checked copy
 * the "last time" hint uses, never touches the person's project directory, and returns either a
 * short list or an `isError` result. A read failure is never reported as "no decisions": the
 * text says the ledger could not be read, because an agent must not turn a broken read into a
 * claim that nothing was decided.
 *
 * The setting is read per open, so turning the switch off reaches the next conversation without
 * reloading the plugin. An unreadable settings store leaves the tool off for that open rather
 * than guessing the person's choice.
 */

export interface ProjectDecisionSettings {
  read(): Promise<
    | { status: "ready"; values: { preferences: { allowProjectDecisionLookup?: boolean } } }
    | { status: "invalid"; revision: string; error: string }
  >;
}

/** On unless stored off; a stores that cannot be read leaves the tool off. */
export async function projectDecisionLookupEnabled(settings: ProjectDecisionSettings): Promise<boolean> {
  const state = await settings.read();
  return state.status === "ready" && state.values.preferences.allowProjectDecisionLookup !== false;
}

export interface ProjectDecisionToolOptions {
  ledger: DecisionLedger;
  /** Injected clock, so tests can pin the 90-day window. */
  now?: () => number;
  log?: (message: string, error?: unknown) => void;
}

const READ_FAILED_TEXT =
  "Clear Chat could not read its decision ledger just now. Treat earlier decisions as unknown, not as absent.";

export function createProjectDecisionTool(options: ProjectDecisionToolOptions): AgentToolDefinition {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string, error?: unknown) => {
    try {
      console.warn(`[clear-chat] ${message}`, error ?? "");
    } catch {
      // Logging must never take the plugin down.
    }
  });
  return defineAgentTool({
    name: PROJECT_DECISIONS_TOOL_NAME,
    title: PROJECT_DECISIONS_TOOL_TITLE,
    description: PROJECT_DECISIONS_TOOL_DESCRIPTION,
    input: projectDecisionsInputSchema,
    async execute(input, context) {
      try {
        const project = typeof context?.agent?.cwd === "string" ? context.agent.cwd : "";
        if (!project) {
          return {
            isError: true,
            text: "Clear Chat cannot tell which project this conversation belongs to, so it will not guess.",
          };
        }
        const read = await options.ledger.projectRows(project);
        if (read.cacheError) {
          log("the project decisions tool could not read the ledger");
          return { isError: true, text: READ_FAILED_TEXT };
        }
        const selection = selectProjectDecisions(read.rows, {
          project,
          now: now(),
          days: input.days,
          limit: input.limit,
          query: input.query,
        });
        return {
          text: formatProjectDecisions(selection, {
            days: input.days ?? PROJECT_DECISION_DEFAULT_DAYS,
            query: input.query,
          }),
        };
      } catch (error) {
        log("the project decisions tool failed", error);
        return { isError: true, text: READ_FAILED_TEXT };
      }
    },
  });
}

export interface ProjectDecisionOpenHookOptions {
  /** Reads the switch; anything it throws leaves the tool off. */
  readEnabled: () => Promise<boolean>;
  tool: AgentToolDefinition;
}

/**
 * The required fields of a launch request, checked before the hook echoes anything back.
 * A payload that misses one is dropped, never returned for the host to reject: the host
 * treats a returned object as the whole request.
 */
function isCompleteOpenRequest(request: unknown): request is PluginSessionOpenRequest {
  if (!request || typeof request !== "object" || Array.isArray(request)) return false;
  const value = request as Record<string, unknown>;
  for (const field of ["agentId", "provider", "cwd", "reason"] as const) {
    if (typeof value[field] !== "string" || value[field] === "") return false;
  }
  if (value.workspaceId !== null && typeof value.workspaceId !== "string") return false;
  if (value.purpose !== "interactive" && value.purpose !== "history") return false;
  if (!Array.isArray(value.tools)) return false;
  if (!value.env || typeof value.env !== "object" || Array.isArray(value.env)) return false;
  if (!value.mcpServers || typeof value.mcpServers !== "object" || Array.isArray(value.mcpServers)) return false;
  return true;
}

/**
 * The `agent.open.before` handler. The host validates the returned object as the whole
 * launch request, so the request is echoed with only `tools` replaced. `appendSystemPrompt`
 * is never added here: it is passed through only when another plugin put one on the request.
 *
 * The payload itself is never assumed: a missing envelope or an incomplete request opens
 * without the tool instead of throwing or handing the host an object it must reject.
 */
export function createProjectDecisionOpenHook(
  options: ProjectDecisionOpenHookOptions,
): (request: PluginSessionOpenRequest | null | undefined) => Promise<PluginHookResult<"agent.open.before">> {
  return async request => {
    try {
      if (!isCompleteOpenRequest(request) || request.purpose !== "interactive") return;
      if (!(await options.readEnabled())) return;
      return { ...request, tools: [...request.tools, options.tool] };
    } catch {
      // A hook that throws fails the host's open; this feature is optional and must never do
      // that. A failed setting read or a malformed request simply opens without the tool.
      return;
    }
  };
}
