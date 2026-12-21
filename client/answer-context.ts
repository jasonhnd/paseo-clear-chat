import { useCallback, useSyncExternalStore } from "react";
import { classifyUserMessage, isEmptyMessageText } from "../shared/user-message-kind";
import { countDiffLines, displayTurnPath, truncateCommandLine } from "./turn-details";
import type { TurnTps } from "./turn-tps";

/**
 * What led to an answer card, read from the same timeline page as the reply.
 *
 * The card shows two lines above the question:
 *
 * 1. "Your last message: …" — the last message the person sent before this reply. A
 *    user-side row that `shared/user-message-kind.ts` classifies as machine text never
 *    becomes the question, and neither does a blank one. The text is kept truncated to
 *    `ASKED_MAX_CHARS` code points; the collapsed line is the shorter preview.
 * 2. "This turn: …" — facts a reader can check without a model: how many `tool_call` rows
 *    the turn contains, how many distinct files their details name (`edit` or `write` with
 *    a non-empty `filePath`; nothing else counts), and the first non-empty line of a
 *    `plan` detail. A turn with no tool calls has no second line.
 *
 * The same scan feeds the read-only "This turn" panel: up to 200 changed files with
 * `+n −m` only when an edit's `unifiedDiff` proves both counts, the distinct `read` file
 * count, up to 100 shell commands (first line only, with the host's exit code), and the plan
 * line. The panel lists the first 12 files and 8 commands, expands the rest on demand, and
 * marks anything beyond the per-context caps as a remainder. A diff body and a command
 * output are never kept.
 *
 * A turn starts at a human user message. Entries before the first human user message in the
 * page belong to a turn whose start the page does not carry (the pill reads only the tail
 * page), so no context is recorded for a reply there: the card shows nothing rather than a
 * count that cannot be checked. Machine messages neither start a turn nor reset its stats.
 *
 * Counts describe the page, not the whole conversation: a turn longer than the page starts
 * where the page starts and is therefore not recorded. A sub-agent's inner actions are not
 * separate `tool_call` rows and are not counted. Nothing here calls a model or judges what
 * the tools did.
 *
 * The store is bounded twice: per conversation and across all conversations. A feed that
 * stops removes its conversation's entries, so a conversation that is no longer visible
 * does not keep text in memory.
 */

export interface TurnFileDetail {
  /** Relative path, or the tail of an absolute path (never a local user name). */
  path: string;
  /** Lines the unified diff proves were added, or null when no diff was available. */
  added: number | null;
  /** Lines the unified diff proves were deleted, or null when no diff was available. */
  deleted: number | null;
}

export interface TurnCommandDetail {
  /** First line of the command, cut to 120 code points; never an output. */
  command: string;
  /** Exit code the host reported, or null when it reported none. */
  exitCode: number | null;
}

export interface CardTurnContext {
  /** The last message the person sent before this reply, as typed (unwrapped). */
  asked: string;
  /** `tool_call` rows between that message and this reply. */
  toolCalls: number;
  /** Distinct files an edit/write detail named; null when none could be recognized. */
  files: number | null;
  /** First non-empty line of a plan detail in this turn, or null. */
  plan: string | null;
  /** Up to 200 changed files, in the order they first appeared. */
  fileDetails: TurnFileDetail[];
  /** Changed files beyond the 200 kept above. */
  moreFiles: number;
  /** Distinct files a `read` detail named; kept out of the changed-file list. */
  readFiles: number;
  /** Up to 100 shell commands, first line only, with the host's exit code. */
  commands: TurnCommandDetail[];
  /** Shell commands beyond the 100 kept above. */
  moreCommands: number;
  /** True output tokens and speed of this turn, once the feed recorded its turn end. */
  tps?: TurnTps;
}

/** One row the scan needs; the feed maps timeline entries onto this shape. */
export interface ContextEntry {
  at: number;
  type: string;
  text?: string;
  detail?: {
    type?: string;
    filePath?: string;
    text?: string;
    command?: string;
    exitCode?: number | null;
    unifiedDiff?: string;
  } | null;
}

/** The part of a timeline row the context scan reads. */
export interface TimelineContextEntry {
  timestamp: string;
  item: { type: string; text?: string; detail?: unknown };
}

/**
 * Maps one timeline row onto the scan shape. Only a `tool_call` detail carries a file path,
 * a plan, a command, an exit code or a diff; every other row contributes its type and text.
 * A command output is deliberately not copied: the card never shows or keeps one.
 */
export function contextEntryFromTimeline(entry: TimelineContextEntry): ContextEntry {
  const at = Date.parse(entry.timestamp);
  const item = entry.item;
  if (item.type === "user_message" || item.type === "assistant_message") {
    return { at, type: item.type, text: item.text };
  }
  if (item.type === "tool_call") {
    const detail = item.detail as {
      type?: string; filePath?: unknown; text?: unknown; command?: unknown; exitCode?: unknown; unifiedDiff?: unknown;
    } | null | undefined;
    return {
      at,
      type: "tool_call",
      detail: {
        type: detail?.type,
        filePath: typeof detail?.filePath === "string" ? detail.filePath : undefined,
        text: typeof detail?.text === "string" ? detail.text : undefined,
        command: typeof detail?.command === "string" ? detail.command : undefined,
        exitCode: typeof detail?.exitCode === "number" ? detail.exitCode : undefined,
        unifiedDiff: typeof detail?.unifiedDiff === "string" ? detail.unifiedDiff : undefined,
      },
    };
  }
  return { at, type: item.type };
}

export const ASKED_PREVIEW_CHARS = 120;
/** Longest asked text kept for the expandable line, in code points. */
export const ASKED_MAX_CHARS = 4_000;
/** Changed-file rows the panel lists before the reader expands the rest. */
export const TURN_FILE_PREVIEW = 12;
/** Command rows the panel lists before the reader expands the rest. */
export const TURN_COMMAND_PREVIEW = 8;
/**
 * Changed-file rows one context keeps; the rest become a remainder count. With the store's
 * 50-context per-agent cap and 500-context total cap, the larger list stays bounded (worst
 * case 500 × 200 paths and 100 command lines, never a diff body or a command output).
 */
export const TURN_FILE_LIMIT = 200;
/** Command rows one context keeps; the rest become a remainder count. */
export const TURN_COMMAND_LIMIT = 100;
const CONTEXTS_PER_AGENT = 50;
/** Entries kept across every conversation; the oldest are dropped first. */
export const CONTEXT_TOTAL_LIMIT = 500;

/** The first non-empty line of a block of text, trimmed. */
export function firstLine(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

/**
 * One display line for the asked message: runs of whitespace (including no-break spaces)
 * collapse to one space, and a message longer than `maxChars` is cut and ends with an
 * ellipsis. Counting code points keeps a surrogate pair or an emoji whole.
 */
export function previewAsked(text: string, maxChars: number = ASKED_PREVIEW_CHARS): { line: string; truncated: boolean } {
  const line = text.replace(/[\s\u00a0]+/g, " ").trim();
  const points = Array.from(line);
  if (points.length <= maxChars) return { line, truncated: false };
  return { line: `${points.slice(0, maxChars).join("").trimEnd()}…`, truncated: true };
}

/** The longest asked text the store keeps; the expanded line shows at most this much. */
export function storeAsked(text: string, maxChars: number = ASKED_MAX_CHARS): string {
  const points = Array.from(text);
  return points.length <= maxChars ? text : points.slice(0, maxChars).join("");
}

interface TurnFileDraft {
  path: string;
  added: number | null;
  deleted: number | null;
  /** A diff was present but could not be counted exactly (cut or malformed). */
  unknown: boolean;
}

interface TurnDraft {
  asked: string;
  toolCalls: number;
  plan: string | null;
  files: Map<string, TurnFileDraft>;
  readFiles: Set<string>;
  commands: TurnCommandDetail[];
  commandCount: number;
}

function contextFor(turn: TurnDraft): CardTurnContext {
  const files = [...turn.files.values()];
  return {
    asked: turn.asked,
    toolCalls: turn.toolCalls,
    files: files.length > 0 ? files.length : null,
    plan: turn.plan,
    fileDetails: files.slice(0, TURN_FILE_LIMIT).map(file => ({
      path: displayTurnPath(file.path),
      added: file.unknown ? null : file.added,
      deleted: file.unknown ? null : file.deleted,
    })),
    moreFiles: Math.max(0, files.length - TURN_FILE_LIMIT),
    readFiles: turn.readFiles.size,
    commands: turn.commands.map(command => ({ ...command })),
    moreCommands: Math.max(0, turn.commandCount - turn.commands.length),
  };
}

/**
 * Scans timeline rows in order and returns one context per assistant row. Rows before the
 * first human user message are ignored. A later assistant row in the same turn gets the same
 * counts; cards only exist for rows the answer feed publishes.
 */
export function buildCardContexts(entries: readonly ContextEntry[]): Map<number, CardTurnContext> {
  const contexts = new Map<number, CardTurnContext>();
  const ordered = [...entries].sort((a, b) => a.at - b.at);
  let turn: TurnDraft | null = null;
  for (const entry of ordered) {
    if (entry.type === "user_message") {
      const text = entry.text ?? "";
      if (isEmptyMessageText(text)) continue;
      const message = classifyUserMessage(text);
      if (message.kind !== "human" || isEmptyMessageText(message.text)) continue;
      turn = { asked: storeAsked(message.text), toolCalls: 0, plan: null, files: new Map(), readFiles: new Set(), commands: [], commandCount: 0 };
      continue;
    }
    if (!turn) continue;
    if (entry.type === "tool_call") {
      turn.toolCalls += 1;
      const detail = entry.detail;
      const filePath = detail?.filePath?.trim();
      if ((detail?.type === "edit" || detail?.type === "write") && filePath) {
        let file = turn.files.get(filePath);
        if (!file) {
          file = { path: filePath, added: null, deleted: null, unknown: false };
          turn.files.set(filePath, file);
        }
        // A file's +n -m is shown only when every change to it carries a countable diff.
        // A write has no diff, and an edit with no diff or a cut/malformed one makes the
        // whole row a lower bound, so the panel shows the path alone.
        if (detail.type === "write") {
          file.unknown = true;
        } else if (typeof detail.unifiedDiff !== "string" || detail.unifiedDiff.trim() === "") {
          file.unknown = true;
        } else {
          const counts = countDiffLines(detail.unifiedDiff);
          if (counts) {
            file.added = (file.added ?? 0) + counts.added;
            file.deleted = (file.deleted ?? 0) + counts.deleted;
          } else {
            file.unknown = true;
          }
        }
      } else if (detail?.type === "read" && filePath) {
        turn.readFiles.add(filePath);
      } else if (detail?.type === "shell") {
        // Only a command that can be shown is counted; a shell row with no command text
        // must not produce "1 more command" beside the empty state.
        const command = truncateCommandLine(detail.command ?? "");
        if (command !== null) {
          turn.commandCount += 1;
          if (turn.commands.length < TURN_COMMAND_LIMIT) {
            turn.commands.push({ command, exitCode: typeof detail.exitCode === "number" ? detail.exitCode : null });
          }
        }
      } else if (detail?.type === "plan" && detail.text) {
        const line = firstLine(detail.text);
        if (line && !turn.plan) turn.plan = line;
      }
    } else if (entry.type === "assistant_message") {
      contexts.set(entry.at, contextFor(turn));
    }
  }
  return contexts;
}

const contexts = new Map<string, Map<number, CardTurnContext>>();
const listeners = new Set<() => void>();

function sameFiles(left: readonly TurnFileDetail[], right: readonly TurnFileDetail[]): boolean {
  return left.length === right.length && left.every((file, index) =>
    file.path === right[index]!.path && file.added === right[index]!.added && file.deleted === right[index]!.deleted);
}

function sameCommands(left: readonly TurnCommandDetail[], right: readonly TurnCommandDetail[]): boolean {
  return left.length === right.length && left.every((command, index) =>
    command.command === right[index]!.command && command.exitCode === right[index]!.exitCode);
}

function sameTps(a: TurnTps | undefined, b: TurnTps | undefined): boolean {
  return (a?.tokens ?? null) === (b?.tokens ?? null)
    && (a?.tokensPerSecond ?? null) === (b?.tokensPerSecond ?? null);
}

function sameContext(a: CardTurnContext, b: CardTurnContext): boolean {
  return a.asked === b.asked && a.toolCalls === b.toolCalls && a.files === b.files && a.plan === b.plan
    && a.moreFiles === b.moreFiles && a.readFiles === b.readFiles && a.moreCommands === b.moreCommands
    && sameFiles(a.fileDetails, b.fileDetails) && sameCommands(a.commands, b.commands) && sameTps(a.tps, b.tps);
}

/**
 * Merges one page's contexts. An unchanged context keeps its object identity:
 * `useSyncExternalStore` compares snapshots by identity. A page that starts mid-turn never
 * erases a context an earlier page already proved.
 */
export function publishCardContexts(agentId: string, incoming: ReadonlyMap<number, CardTurnContext>): void {
  if (incoming.size === 0) return;
  let stored = contexts.get(agentId);
  if (!stored) contexts.set(agentId, stored = new Map());
  let changed = false;
  for (const [at, incomingContext] of incoming) {
    const previous = stored.get(at);
    // A page scan cannot know a turn's speed: keep a reading the feed already proved.
    const context = previous?.tps && !incomingContext.tps ? { ...incomingContext, tps: previous.tps } : incomingContext;
    if (previous && sameContext(previous, context)) continue;
    stored.set(at, context);
    changed = true;
  }
  if (!changed) return;
  if (stored.size > CONTEXTS_PER_AGENT) {
    const times = [...stored.keys()].sort((a, b) => a - b);
    for (const at of times.slice(0, stored.size - CONTEXTS_PER_AGENT)) stored.delete(at);
  }
  pruneContexts();
  for (const listener of listeners) {
    try { listener(); } catch { /* One subscriber must not block the rest. */ }
  }
}

/** Drops the oldest entries across all conversations once the total cap is exceeded. */
function pruneContexts(): void {
  let total = 0;
  for (const stored of contexts.values()) total += stored.size;
  if (total <= CONTEXT_TOTAL_LIMIT) return;
  const entries: { agentId: string; at: number }[] = [];
  for (const [agentId, stored] of contexts) {
    for (const at of stored.keys()) entries.push({ agentId, at });
  }
  entries.sort((left, right) => left.at - right.at);
  for (const entry of entries.slice(0, total - CONTEXT_TOTAL_LIMIT)) {
    const stored = contexts.get(entry.agentId);
    stored?.delete(entry.at);
    if (stored && stored.size === 0) contexts.delete(entry.agentId);
  }
}

/** Records one turn's token/speed reading on the reply row it belongs to. */
export function attachTurnTps(agentId: string, at: number, tps: TurnTps): void {
  const stored = contexts.get(agentId);
  const previous = stored?.get(at);
  if (!stored || !previous) return;
  if (sameTps(previous.tps, tps)) return;
  stored.set(at, { ...previous, tps });
  for (const listener of listeners) {
    try { listener(); } catch { /* One subscriber must not block the rest. */ }
  }
}

/** A conversation is no longer on screen: its context text is not kept in memory. */
export function clearCardContexts(agentId: string): void {
  if (contexts.delete(agentId)) {
    for (const listener of listeners) {
      try { listener(); } catch { /* One subscriber must not block the rest. */ }
    }
  }
}

export function getCardContext(agentId: string, at: number): CardTurnContext | null {
  return contexts.get(agentId)?.get(at) ?? null;
}

export function subscribeCardContexts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCardContext(agentId: string, at: number | null | undefined): CardTurnContext | null {
  const read = useCallback(() => at == null ? null : getCardContext(agentId, at), [agentId, at]);
  return useSyncExternalStore(subscribeCardContexts, read, read);
}
