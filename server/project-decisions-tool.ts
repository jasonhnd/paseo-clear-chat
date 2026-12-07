import {
  defineAgentTool,
  type AgentToolDefinition,
  type PluginHookResult,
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
import { normalizeProjectPath, projectRootOfWorkspace } from "../shared/project-root";
import type { DecisionLedger } from "./decision-recall";
import { canonicalProjectPath } from "./workspace-roots";

/**
 * The agent-facing side of "what did this project already decide?".
 *
 * The tool is attached in `agent.open.before` and only for `purpose: "interactive"`. That hook
 * returns the whole request with only `tools` changed. The plugin never adds system-prompt text.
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

/** On unless stored off; an unreadable store leaves the tool off. */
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

/**
 * The project this conversation belongs to: the repository root of its workspace when the host
 * can name one, otherwise the agent's cwd. A worktree therefore reads the decisions of the
 * checkout it belongs to, and a host without the workspace list behaves exactly as before.
 */
async function projectOfContext(context: {
  agent?: { cwd?: unknown; workspaceId?: unknown } | null;
  paseo?: { workspaces?: { list?: unknown } } | null;
} | null | undefined): Promise<string> {
  // The cwd is a project only when it is the agent's directory, so it keeps the exact
  // comparison old records were written with; a trailing separator is not a different place.
  const cwd = normalizeProjectPath(
    typeof context?.agent?.cwd === "string" ? context.agent.cwd : null,
  ) ?? "";
  const workspaceId = typeof context?.agent?.workspaceId === "string" ? context.agent.workspaceId : "";
  const workspaces = context?.paseo?.workspaces;
  if (!workspaceId || !workspaces || typeof workspaces.list !== "function") return cwd;
  try {
    const result = await (workspaces.list as () => Promise<{ entries?: unknown[] }>)();
    const entries = Array.isArray(result?.entries) ? result.entries : [];
    for (const entry of entries as Array<Record<string, unknown>>) {
      if (entry?.id !== workspaceId) continue;
      const root = await canonicalProjectPath(projectRootOfWorkspace({
        kind: typeof entry.workspaceKind === "string" ? entry.workspaceKind : null,
        projectKind: typeof entry.projectKind === "string" ? entry.projectKind : null,
        projectRootPath: typeof entry.projectRootPath === "string" ? entry.projectRootPath : null,
        directory: typeof entry.workspaceDirectory === "string" ? entry.workspaceDirectory : null,
      }));
      return root ?? cwd;
    }
  } catch {
    // A workspace list this host cannot answer leaves the agent on its cwd, never empty.
  }
  return cwd;
}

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
        const project = await projectOfContext(context);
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringRecord(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every(entry => typeof entry === "string");
}

function isMcpServerConfig(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.alwaysLoad !== undefined && typeof value.alwaysLoad !== "boolean") return false;
  switch (value.type) {
    case "stdio":
      return typeof value.command === "string"
        && (value.args === undefined || (Array.isArray(value.args) && value.args.every(arg => typeof arg === "string")))
        && (value.env === undefined || isStringRecord(value.env));
    case "http":
    case "sse":
      return typeof value.url === "string" && (value.headers === undefined || isStringRecord(value.headers));
    default:
      return false;
  }
}

type OpenResult = Exclude<PluginHookResult<"agent.open.before">, void>;

/**
 * Check the required fields of the request we would return. The SDK allows `metadata`
 * and `background` to be absent in a hook result even though both are required on input.
 */
function isCompleteOpenRequest(value: unknown): value is OpenResult {
  if (!isRecord(value)) return false;
  for (const field of ["agentId", "provider", "cwd"] as const) {
    if (typeof value[field] !== "string" || value[field] === "") return false;
  }
  if (value.workspaceId !== null && typeof value.workspaceId !== "string") return false;
  if (value.title !== null && typeof value.title !== "string") return false;
  if (!isStringRecord(value.labels) || !isStringRecord(value.env)) return false;
  if (value.reason !== "create" && value.reason !== "resume" && value.reason !== "refresh" && value.reason !== "import") return false;
  if (value.purpose !== "interactive" && value.purpose !== "history") return false;
  if (!Array.isArray(value.tools)) return false;
  return isRecord(value.mcpServers) && Object.values(value.mcpServers).every(isMcpServerConfig);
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
): (request: unknown) => Promise<PluginHookResult<"agent.open.before">> {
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
