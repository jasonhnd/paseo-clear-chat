import { useCallback, useSyncExternalStore } from "react";
import { continuesTimelineTurn, isTimelineTurnTrigger } from "@getpaseo/protocol/timeline-turn";
import { isHostAssistantNotice } from "../shared/envelope";
import { classifyUserMessage, isEmptyMessageText } from "../shared/user-message-kind";
import { countDiffLines, displayTurnPath, truncateCommandLine } from "./turn-details";
import type { TurnTps } from "./turn-tps";

/**
 * What led to an answer card, read from the same timeline page as the reply.
 *
 * The card shows up to two lines above the question:
 *
 * 1. "Your last message: …" — the message the person sent that started this turn. A
 *    user-side row that `shared/user-message-kind.ts` classifies as machine text never
 *    becomes the question, and neither does a blank one. A turn started by a machine
 *    message (an envelope or a delivered prompt row) has no such line, even when an
 *    earlier turn on the same page has a human message. The text is kept truncated to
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
 * Turns are split the way the host timeline splits them (`continuesTimelineTurn` and
 * `isTimelineTurnTrigger` from `@getpaseo/protocol/timeline-turn`): when both adjacent
 * rows carry a turn id they stay in one turn only if the ids match; when either id is
 * missing, a trigger row (a user message, a provider switch, or a tool call the daemon
 * projected from a delivered prompt) starts a new turn. A human message still starts a
 * fresh count even inside one host turn id, and a machine message sharing the turn id
 * neither splits the turn nor replaces the human message. Three background-round cases
 * differ from the host rule: an untagged `reasoning`, `tool_call` or `assistant_message`
 * row after a tagged `assistant_message` row starts a new automatic turn; after a tagged
 * user message, tool call or reasoning row an untagged `tool_call` or `reasoning` row
 * 30 s or more later starts a new automatic turn (an untagged reply stays in that turn);
 * and an untagged row 30 s or more after an untagged `assistant_message` starts a new
 * automatic turn, except in a human-started turn whose rows carry no turn id at all.
 * Rows of other types (for example a plugin row) neither start a turn nor move the
 * previous row. Each turn counts only its own tool calls, files, commands and plan; a
 * page that starts mid-turn counts what the page carries for that turn.
 *
 * Rows sharing one millisecond keep their timeline order: `seq` (`seqStart` on the host
 * row) orders them; rows without a seq sort after rows with one and keep their input
 * order among themselves.
 *
 * Counts describe the page, not the whole conversation: a turn that began before the page
 * counts only the rows this page carries. A sub-agent's inner actions are not separate
 * `tool_call` rows and are not counted. Nothing here calls a model or judges what the
 * tools did.
 *
 * The store is bounded twice: per conversation and across all conversations. A feed that
 * stops removes its conversation's entries, so a conversation that is no longer visible
 * does not keep text in memory.
 *
 * Beside the reply-keyed table, the most recently ended turn is kept per conversation under
 * the instant of that turn's last row, together with the user-only turns that ended without
 * a response after it. It uses the same turn split and is what the composer entry reads
 * when the latest turn has no speed reading; a turn without a reply row still has its
 * files, commands and asked line there. A replacement, rewind or restore marks the
 * conversation so its next page replaces the stored turns outright; late older pages and
 * turns that no definite missing-reading marker claims leave them alone. The same
 * per-conversation cap and clear call cover it, and nothing is written to storage or the
 * conversation.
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
  /** The message the person sent that started this turn, or null for an automatic turn. */
  asked: string | null;
  /** `tool_call` rows in this turn. */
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
}

/** One row the scan needs; the feed maps timeline entries onto this shape. */
export interface ContextEntry {
  at: number;
  /** Timeline sequence start, when known; orders rows that share one millisecond. */
  seq?: number;
  type: string;
  text?: string;
  /** Host turn id, when the row carries one. */
  turnId?: string;
  /** Tool name, used only to recognize a delivered-prompt trigger row. */
  name?: string;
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
  seqStart?: number;
  turnId?: string;
  item: { type: string; text?: string; name?: string; detail?: unknown };
}

/**
 * Maps one timeline row onto the scan shape. Only a `tool_call` detail carries a file path,
 * a plan, a command, an exit code or a diff; every other row contributes its type and text.
 * A command output is deliberately not copied: the card never shows or keeps one.
 */
export function contextEntryFromTimeline(entry: TimelineContextEntry): ContextEntry {
  const at = Date.parse(entry.timestamp);
  const item = entry.item;
  const turnId = typeof entry.turnId === "string" && entry.turnId ? entry.turnId : undefined;
  const turn = turnId ? { turnId } : {};
  const seq = typeof entry.seqStart === "number" && Number.isFinite(entry.seqStart) ? entry.seqStart : undefined;
  const order = seq === undefined ? {} : { seq };
  if (item.type === "user_message" || item.type === "assistant_message") {
    return { at, type: item.type, text: item.text, ...turn, ...order };
  }
  if (item.type === "tool_call") {
    const detail = item.detail as {
      type?: string; filePath?: unknown; text?: unknown; command?: unknown; exitCode?: unknown; unifiedDiff?: unknown;
    } | null | undefined;
    return {
      at,
      type: "tool_call",
      ...turn,
      ...order,
      ...(typeof item.name === "string" ? { name: item.name } : {}),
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
  return { at, type: item.type, ...turn, ...order };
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
  asked: string | null;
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

function isTurnTrigger(entry: ContextEntry): boolean {
  return isTimelineTurnTrigger(entry.name === undefined ? { type: entry.type } : { type: entry.type, name: entry.name });
}

/**
 * Gap after a reply that separates consecutive automatic turns with no turn id. The host
 * has no time rule for them: both rows lack an id and the next row is not a trigger, so
 * `continuesTimelineTurn` keeps them in one turn.
 */
const BACKGROUND_TURN_GAP_MS = 30_000;
/** Row types that belong to a turn and move the previous-row pointer. */
const TURN_ROW_TYPES = new Set(["user_message", "assistant_message", "reasoning", "tool_call", "provider_switch"]);
/** Untagged row types that begin a new automatic turn after a tagged row. */
const AUTO_TURN_START_TYPES = new Set(["reasoning", "tool_call", "assistant_message"]);
/** Tagged row types that a late untagged tool call or reasoning row starts a turn after. */
const TAGGED_BACKGROUND_PREVIOUS_TYPES = new Set(["user_message", "tool_call", "reasoning"]);
/** Untagged row types that start a new automatic turn 30 s after a tagged non-reply row. */
const LATE_BACKGROUND_START_TYPES = new Set(["reasoning", "tool_call"]);

/**
 * Host turn rule plus three deviations for background rounds:
 *
 * 1. The host rule treats a row without a turn id after a tagged row as part of that
 *    turn unless it is a trigger. A background round recorded this way often starts
 *    directly after a tagged reply, with `reasoning`, a `tool_call` or an
 *    `assistant_message`, so such a row after a tagged `assistant_message` starts a new
 *    automatic turn here instead (asked is null).
 * 2. After a tagged user message, tool call or reasoning row, an untagged `tool_call` or
 *    `reasoning` row 30 s or more later starts a new automatic turn. An untagged
 *    `assistant_message` stays in the turn, so the reply keeps the turn's asked line and
 *    counts.
 * 3. Untagged turns: a row 30 s or more after an untagged `assistant_message` starts a new
 *    automatic turn, even when the turn already carries a human message or a turn id. A
 *    human-started turn whose rows carry no turn id at all (an old-style timeline) never
 *    splits this way; a shorter gap stays in the same turn (more work after a mid-turn
 *    reply).
 */
function startsNewTurn(previous: ContextEntry, next: ContextEntry, turnHasId: boolean, turnIsHuman: boolean): boolean {
  const previousTurnId = previous.turnId ? previous.turnId : undefined;
  const nextTurnId = next.turnId ? next.turnId : undefined;
  const gap = next.at - previous.at;
  if (previousTurnId !== undefined && nextTurnId === undefined
    && previous.type === "assistant_message" && AUTO_TURN_START_TYPES.has(next.type)) return true;
  if (previousTurnId !== undefined && nextTurnId === undefined && gap >= BACKGROUND_TURN_GAP_MS
    && TAGGED_BACKGROUND_PREVIOUS_TYPES.has(previous.type) && LATE_BACKGROUND_START_TYPES.has(next.type)) return true;
  if (previousTurnId === undefined && nextTurnId === undefined && gap >= BACKGROUND_TURN_GAP_MS
    && previous.type === "assistant_message" && AUTO_TURN_START_TYPES.has(next.type)
    && !(turnIsHuman && !turnHasId)) return true;
  return !continuesTimelineTurn(previousTurnId, nextTurnId, isTurnTrigger(next));
}

/** Row types that answer a turn: an assistant row (including a host notice), a tool call or thinking. */
const RESPONSE_ROW_TYPES = new Set(["assistant_message", "reasoning", "tool_call"]);

/** User-only turns after the last answered turn that one scan keeps; the newest are kept. */
const MAX_UNANSWERED_TURNS = 8;

interface ScannedTurn {
  context: CardTurnContext;
  lastAt: number;
  hasResponse: boolean;
  hasUser: boolean;
  lastReplyAt: number | null;
  lastTurnId: string | null;
  matchedRunning: boolean;
}

interface TurnMeta {
  lastAt: number;
  hasResponse: boolean;
  hasUser: boolean;
  lastReplyAt: number | null;
  lastTurnId: string | null;
  matchedRunning: boolean;
}

/** One ended turn's context, keyed by the instant of the turn's last row. */
export interface LatestTurnContext {
  /** Instant of the last row of this turn; the store key. */
  at: number;
  /** Instant of the newest formal assistant reply row, where a reading attaches; null when none. */
  replyAt: number | null;
  context: CardTurnContext;
}

/** A turn with only user rows and no response row. */
export interface LatestUnansweredTurn extends LatestTurnContext {
  /** Host turn id when its rows carry one. */
  turnId: string | null;
}

/** What one page scan found for the latest-ended selection. */
export interface LatestTurnScan {
  /** Last turn with a response row that does not belong to the running turn. */
  answered: LatestTurnContext | null;
  /**
   * User-only turns after the last answered turn that are not the running turn, oldest
   * first, at most the newest eight. The final turn of the page is included only when no
   * turn is running.
   */
  unansweredTurns: LatestUnansweredTurn[];
  /** True when the page carried at least one turn row. */
  sawTurn: boolean;
  /** True when the page carried at least one timeline row of any type. */
  sawRows: boolean;
  /**
   * True when the running turn matched no row and the final turn carried no turn id at
   * all: the scan cannot tell whether that final turn is the running one, so `answered` is
   * null and the caller decides from what it stored.
   */
  answeredUncertain: boolean;
}

export interface TurnContextScan {
  contexts: Map<number, CardTurnContext>;
  latest: LatestTurnScan;
}

/**
 * Scans timeline rows in order and returns one context per reply row of a turn with
 * something to show. A human message starts its own count; other turns split where the
 * host turn rule splits them. An automatic turn with no tool calls has no asked line and
 * no turn line, so it records no context; its speed reading lives in its own table. A
 * later assistant row in the same turn gets the same counts; cards only exist for rows the
 * answer feed publishes.
 *
 * The same pass also picks the most recently ended turn for the composer entry: the last
 * turn with a response row (an assistant row, a host notice, a tool call or thinking) that
 * does not contain the running turn id, and the user-only turns after it, oldest first,
 * up to the newest eight. A user-only turn counts as ended only when a definite
 * missing-reading marker proves it (same turn id, or a marker end instant not earlier than
 * its last row). Turns belonging to the running turn, including a triggering user message
 * without a turn id, are excluded; the final turn of the page is only collected when no
 * turn is running.
 *
 * An untagged host notice row (`isHostAssistantNotice`) after an existing turn counts as
 * a response row of that turn and moves its last instant; it does not start a new turn,
 * move the previous-row pointer, add a reply-keyed context or set a formal reply instant.
 * A tagged host notice and a notice with no earlier turn follow the normal turn rule.
 */
export function buildTurnContextScan(
  entries: readonly ContextEntry[],
  streamingTurnId: string | null = null,
): TurnContextScan {
  const contexts = new Map<number, CardTurnContext>();
  // Order by time, then by timeline seq for rows in the same millisecond. A row without a
  // seq sorts after every row with one; rows that both lack a seq keep their input order.
  const ordered = entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => {
      const byAt = left.entry.at - right.entry.at;
      if (byAt !== 0) return byAt;
      const leftSeq = left.entry.seq;
      const rightSeq = right.entry.seq;
      if (leftSeq !== undefined && rightSeq !== undefined) {
        const bySeq = leftSeq - rightSeq;
        if (bySeq !== 0) return bySeq;
        return left.index - right.index;
      }
      if (leftSeq !== undefined) return -1;
      if (rightSeq !== undefined) return 1;
      return left.index - right.index;
    })
    .map(item => item.entry);
  let turn: TurnDraft | null = null;
  let turnHasId = false;
  let previous: ContextEntry | null = null;
  let meta: TurnMeta | null = null;
  const scanned: ScannedTurn[] = [];
  const finishTurn = (): void => {
    if (turn === null || meta === null) return;
    scanned.push({
      context: contextFor(turn),
      lastAt: meta.lastAt,
      hasResponse: meta.hasResponse,
      hasUser: meta.hasUser,
      lastReplyAt: meta.lastReplyAt,
      lastTurnId: meta.lastTurnId,
      matchedRunning: meta.matchedRunning,
    });
  };
  for (const entry of ordered) {
    // A row of another type (for example a plugin row added by another plugin) neither
    // starts a turn nor moves the previous-row pointer: the next background row must
    // still compare against the last real turn row.
    if (!TURN_ROW_TYPES.has(entry.type)) continue;
    const turnIsHuman = turn !== null && turn.asked !== null;
    const entryTurnId = typeof entry.turnId === "string" && entry.turnId ? entry.turnId : null;
    const matchesRunning = streamingTurnId !== null && entryTurnId === streamingTurnId;
    if (entry.type === "user_message") {
      const text = entry.text ?? "";
      if (isEmptyMessageText(text)) continue;
      const message = classifyUserMessage(text);
      const humanText = message.kind === "human" && !isEmptyMessageText(message.text) ? message.text : null;
      // A human message always starts a fresh count, even when the host put it in the
      // same turn id; an automatic turn starts with no asked line.
      if (humanText !== null || turn === null || previous === null || startsNewTurn(previous, entry, turnHasId, turnIsHuman)) {
        finishTurn();
        turn = {
          asked: humanText !== null ? storeAsked(humanText) : null,
          toolCalls: 0, plan: null, files: new Map(), readFiles: new Set(), commands: [], commandCount: 0,
        };
        turnHasId = Boolean(entry.turnId);
        meta = {
          lastAt: entry.at, hasResponse: false, hasUser: true, lastReplyAt: null,
          lastTurnId: entryTurnId, matchedRunning: matchesRunning,
        };
      } else {
        if (entry.turnId) turnHasId = true;
        if (meta) {
          meta.lastAt = entry.at;
          meta.hasUser = true;
          if (entryTurnId) meta.lastTurnId = entryTurnId;
          if (matchesRunning) meta.matchedRunning = true;
        }
      }
      previous = entry;
      continue;
    }
    const hostNotice = entry.type === "assistant_message" && isHostAssistantNotice(entry.text ?? "");
    if (hostNotice && entryTurnId === null && turn !== null && previous !== null) {
      // A host notice without a turn id after an existing turn stays in that turn: the turn
      // counts the notice as a response and moves its last instant. It starts no new turn,
      // keeps the previous-row pointer on the row before the notice (a later background row
      // still compares against that row), stores no reply-keyed context and is not a formal
      // reply instant.
      if (meta) {
        meta.lastAt = entry.at;
        meta.hasResponse = true;
      }
      continue;
    }
    if (turn === null || previous === null || startsNewTurn(previous, entry, turnHasId, turnIsHuman)) {
      finishTurn();
      turn = {
        asked: null,
        toolCalls: 0, plan: null, files: new Map(), readFiles: new Set(), commands: [], commandCount: 0,
      };
      turnHasId = Boolean(entry.turnId);
      meta = {
        lastAt: entry.at, hasResponse: RESPONSE_ROW_TYPES.has(entry.type), hasUser: false, lastReplyAt: null,
        lastTurnId: entryTurnId, matchedRunning: matchesRunning,
      };
    } else {
      if (entry.turnId) turnHasId = true;
      if (meta) {
        meta.lastAt = entry.at;
        if (RESPONSE_ROW_TYPES.has(entry.type)) meta.hasResponse = true;
        if (entryTurnId) meta.lastTurnId = entryTurnId;
        if (matchesRunning) meta.matchedRunning = true;
      }
    }
    previous = entry;
    if (entry.type === "assistant_message") {
      if (!isHostAssistantNotice(entry.text ?? "") && meta) meta.lastReplyAt = entry.at;
    }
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
      if (turn.asked !== null || turn.toolCalls > 0) contexts.set(entry.at, contextFor(turn));
    }
  }
  finishTurn();
  let answered: LatestTurnContext | null = null;
  const unansweredTurns: LatestUnansweredTurn[] = [];
  const lastTurn = scanned.length > 0 ? scanned[scanned.length - 1]! : null;
  // A running turn whose rows carry no turn id cannot be told apart from the final turn:
  // when no turn matched the running id and the final turn has no turn id at all, the
  // scan cannot name an answered turn and returns null.
  const runningUnmatched = streamingTurnId !== null && !scanned.some(scannedTurn => scannedTurn.matchedRunning);
  const answeredUncertain = runningUnmatched && lastTurn !== null && lastTurn.lastTurnId === null;
  let lastAnsweredIndex = -1;
  if (!answeredUncertain) {
    for (let index = 0; index < scanned.length; index += 1) {
      const scannedTurn = scanned[index]!;
      if (streamingTurnId !== null && scannedTurn.matchedRunning) continue;
      if (scannedTurn.hasResponse) {
        answered = { at: scannedTurn.lastAt, replyAt: scannedTurn.lastReplyAt, context: scannedTurn.context };
        lastAnsweredIndex = index;
      }
    }
  }
  for (let index = lastAnsweredIndex + 1; index < scanned.length; index += 1) {
    const scannedTurn = scanned[index]!;
    if (scannedTurn.hasResponse || !scannedTurn.hasUser) continue;
    if (streamingTurnId !== null && scannedTurn.matchedRunning) continue;
    // A final turn with no response may be the running one: collect it only when idle.
    if (streamingTurnId !== null && index === scanned.length - 1) continue;
    unansweredTurns.push({
      at: scannedTurn.lastAt,
      replyAt: null,
      context: scannedTurn.context,
      turnId: scannedTurn.lastTurnId,
    });
  }
  const keptUnanswered = unansweredTurns.slice(-MAX_UNANSWERED_TURNS);
  return {
    contexts,
    latest: {
      answered,
      unansweredTurns: keptUnanswered,
      sawTurn: scanned.length > 0,
      sawRows: ordered.length > 0,
      answeredUncertain,
    },
  };
}

export function buildCardContexts(entries: readonly ContextEntry[]): Map<number, CardTurnContext> {
  return buildTurnContextScan(entries, null).contexts;
}

const contexts = new Map<string, Map<number, CardTurnContext>>();
const listeners = new Set<() => void>();
const latestTpsSnapshots = new Map<string, LatestTurnTps | null>();
// The most recently ended turn per conversation, kept beside the reply-keyed table.
// `answered` is the last turn with a response row; `unansweredTurns` holds the user-only
// turns after it, oldest first, that a definite missing-reading marker may prove ended.
interface StoredUnansweredTurn {
  turn: LatestTurnContext;
  turnId: string | null;
}
const latestTurns = new Map<string, {
  answered: LatestTurnContext | null;
  unansweredTurns: StoredUnansweredTurn[];
}>();
// Conversations whose timeline was just replaced, rewound or restored: the next page
// publish decides the latest turn from that page alone instead of merging with the old one.
const latestTurnInvalidated = new Set<string>();

/**
 * The turn TPS readings live in their own table, keyed by conversation and reply instant,
 * independent of CardTurnContext. A round started by a machine envelope has no context
 * block (no "your last message" line), but its turn still has a reading: the answer card,
 * the "This turn" panel, the copy summary and the composer pill all read this one table.
 * Readings survive a page reload in the browser's own storage, keyed the same way. Nothing
 * here touches the conversation: a missing or unreadable storage just means no restore, and
 * a browser without localStorage keeps the in-memory copy only.
 */
const TPS_STORAGE_KEY = "paseo/clear-chat/turn-tps/v2";
// The previous release stored readings under v1; some of those numbers came from the
// cumulative-difference path and cannot be trusted, so v1 is deleted rather than migrated.
const LEGACY_TPS_STORAGE_KEY = "paseo/clear-chat/turn-tps/v1";
const PERSISTED_TPS_PER_AGENT = 300;
// The reading table has its own caps: the context table (tool details) keeps its own
// smaller limits and must not bound the readings.
const PERSISTED_TPS_TOTAL = 3_000;
// A write that still fails at the caps (storage full) retries with the oldest entries
// dropped until only the newest this many readings remain.
const PERSISTED_TPS_MIN_ON_FULL = 50;
const turnTpsByAgent = new Map<string, Map<number, TurnTps>>();
let turnTpsLoaded = false;

function tpsStorage(): Storage | undefined {
  try {
    const candidate = globalThis as typeof globalThis & { localStorage?: Storage };
    return candidate.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

function loadTurnTps(): void {
  if (turnTpsLoaded) return;
  turnTpsLoaded = true;
  const storage = tpsStorage();
  if (!storage) return;
  try {
    storage.removeItem(LEGACY_TPS_STORAGE_KEY);
  } catch {
    // A storage that refuses the removal simply keeps an unused key.
  }
  let raw: string | null = null;
  try {
    raw = storage.getItem(TPS_STORAGE_KEY);
  } catch {
    return;
  }
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as { readings?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.readings)) return;
    for (const entry of parsed.readings) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const agentId = record.agentId;
      const at = record.at;
      const tokens = record.tokens;
      const tokensPerSecond = record.tokensPerSecond;
      if (typeof agentId !== "string" || !agentId) continue;
      if (typeof at !== "number" || !Number.isFinite(at)) continue;
      if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) continue;
      if (typeof tokensPerSecond !== "number" || !Number.isFinite(tokensPerSecond) || tokensPerSecond <= 0) continue;
      let stored = turnTpsByAgent.get(agentId);
      if (!stored) turnTpsByAgent.set(agentId, stored = new Map());
      stored.set(at, { tokens, tokensPerSecond });
    }
    // Old data or another writer may exceed the caps: trim on load as well as on write.
    pruneTurnTps();
  } catch {
    // A corrupt snapshot is ignored; the page simply shows no restored line.
  }
}

function pruneTurnTps(): void {
  for (const [agentId, stored] of turnTpsByAgent) {
    if (stored.size > PERSISTED_TPS_PER_AGENT) {
      const times = [...stored.keys()].sort((a, b) => a - b);
      for (const at of times.slice(0, stored.size - PERSISTED_TPS_PER_AGENT)) stored.delete(at);
    }
    if (stored.size === 0) turnTpsByAgent.delete(agentId);
  }
  let total = 0;
  for (const stored of turnTpsByAgent.values()) total += stored.size;
  if (total <= PERSISTED_TPS_TOTAL) return;
  const entries: { agentId: string; at: number }[] = [];
  for (const [agentId, stored] of turnTpsByAgent) {
    for (const at of stored.keys()) entries.push({ agentId, at });
  }
  entries.sort((left, right) => left.at - right.at);
  for (const entry of entries.slice(0, total - PERSISTED_TPS_TOTAL)) {
    const stored = turnTpsByAgent.get(entry.agentId);
    stored?.delete(entry.at);
    if (stored && stored.size === 0) turnTpsByAgent.delete(entry.agentId);
  }
}

/**
 * Persists one table snapshot whose entries are given oldest first. When storage is full,
 * retries with the oldest half of the persisted copy dropped, down to the newest
 * PERSISTED_TPS_MIN_ON_FULL entries; the in-memory table is never trimmed by a failed
 * write, and a successful write keeps the table's own key and JSON shape.
 */
function writeTableSnapshot<T>(
  storage: Storage,
  key: string,
  serialise: (entries: readonly T[]) => string,
  sorted: readonly T[],
): void {
  let persisted = sorted;
  for (;;) {
    try {
      storage.setItem(key, serialise(persisted));
      return;
    } catch {
      // Storage full or unavailable. Drop the oldest half and retry, down to the newest
      // PERSISTED_TPS_MIN_ON_FULL entries; when even that fails, the page keeps its own.
      if (persisted.length <= PERSISTED_TPS_MIN_ON_FULL) return;
      const keep = Math.max(PERSISTED_TPS_MIN_ON_FULL, Math.floor(persisted.length / 2));
      persisted = persisted.slice(persisted.length - keep);
    }
  }
}

function writeTurnTps(): void {
  const storage = tpsStorage();
  if (!storage) return;
  const readings: { agentId: string; at: number; tokens: number; tokensPerSecond: number }[] = [];
  for (const [id, entries] of turnTpsByAgent) {
    for (const [time, reading] of entries) {
      readings.push({ agentId: id, at: time, tokens: reading.tokens, tokensPerSecond: reading.tokensPerSecond });
    }
  }
  // Oldest first, so a reduced copy keeps the newest readings.
  readings.sort((left, right) => left.at - right.at);
  writeTableSnapshot(storage, TPS_STORAGE_KEY, persisted => JSON.stringify({ version: 2, readings: persisted }), readings);
}

/**
 * The newest turn of a conversation that ended without a reading (failed, canceled,
 * completed with no usable numbers, or a Hermes ledger miss). The composer's last-turn line
 * reads the readings table; when this marker exists the newest reading older than the
 * marker is not that turn's reading and the line stays hidden. One marker per conversation,
 * keyed by the turn id and the end instant, kept under its own key so the saved readings
 * keep their format.
 */
export interface TurnTpsGap {
  turnId: string;
  endedAt: number;
  /**
   * Set when the marker comes from an offline page scan that only saw user messages after
   * the last reading: no reply row proves that turn has ended. A marker without this field
   * is definite (an end event, a ledger answer, or a page scan that saw a response row).
   */
  unanswered?: true;
}
const TPS_GAP_STORAGE_KEY = "paseo/clear-chat/turn-tps-missing/v1";
const turnTpsGapByAgent = new Map<string, TurnTpsGap>();
let turnTpsGapLoaded = false;
// In-memory turn ids that already received a reading, per conversation, so a second
// subscription's own missing start or failed ledger answer cannot mark that same turn as
// having no reading. Bounded per conversation and across conversations.
const TPS_READING_TURNS_PER_AGENT = 300;
// Conversations whose reading turns are remembered: one list per conversation, so this
// counts conversations (not readings) and keeps its own limit.
const TPS_READING_TURNS_AGENTS = 500;
const turnTpsReadingTurns = new Map<string, string[]>();

function rememberTurnTpsReading(agentId: string, turnId: string | null | undefined): void {
  if (!agentId || !turnId) return;
  let list = turnTpsReadingTurns.get(agentId);
  if (!list) turnTpsReadingTurns.set(agentId, list = []);
  const index = list.indexOf(turnId);
  if (index >= 0) list.splice(index, 1);
  list.push(turnId);
  if (list.length > TPS_READING_TURNS_PER_AGENT) list.splice(0, list.length - TPS_READING_TURNS_PER_AGENT);
  while (turnTpsReadingTurns.size > TPS_READING_TURNS_AGENTS) {
    const oldest = turnTpsReadingTurns.keys().next().value;
    if (oldest === undefined || oldest === agentId) break;
    turnTpsReadingTurns.delete(oldest);
  }
}

/** Whether this conversation's turn already has an attached reading in this page. */
export function hasTurnTpsReading(agentId: string, turnId: string): boolean {
  if (!agentId || !turnId) return false;
  return turnTpsReadingTurns.get(agentId)?.includes(turnId) ?? false;
}

// Conversations where this page saw a live user message event whose turn has neither
// started nor ended yet. An offline scan must not write a provisional missing marker while
// that message is only waiting for its turn to begin. Bounded; cleared by turn start, turn
// end, timeline replacement, rewind, restore and subscription errors.
const LIVE_USER_MESSAGE_LIMIT = 200;
const liveUserMessageAgents = new Set<string>();

export function noteLiveUserMessage(agentId: string): void {
  if (!agentId) return;
  liveUserMessageAgents.delete(agentId);
  liveUserMessageAgents.add(agentId);
  while (liveUserMessageAgents.size > LIVE_USER_MESSAGE_LIMIT) {
    const oldest = liveUserMessageAgents.values().next().value;
    if (oldest === undefined) break;
    liveUserMessageAgents.delete(oldest);
  }
}

export function clearLiveUserMessage(agentId: string): void {
  liveUserMessageAgents.delete(agentId);
}

export function hasLiveUserMessage(agentId: string): boolean {
  return liveUserMessageAgents.has(agentId);
}

function loadTurnTpsGap(): void {
  if (turnTpsGapLoaded) return;
  turnTpsGapLoaded = true;
  let raw: string | null = null;
  try { raw = tpsStorage()?.getItem(TPS_GAP_STORAGE_KEY) ?? null; } catch { return; }
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as { gaps?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.gaps)) return;
    for (const entry of parsed.gaps) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.agentId !== "string" || !record.agentId) continue;
      if (typeof record.turnId !== "string" || !record.turnId) continue;
      if (typeof record.endedAt !== "number" || !Number.isFinite(record.endedAt)) continue;
      const unanswered = record.unanswered === true;
      const previous = turnTpsGapByAgent.get(record.agentId);
      if (!previous || record.endedAt >= previous.endedAt) {
        turnTpsGapByAgent.set(record.agentId, {
          turnId: record.turnId,
          endedAt: record.endedAt,
          ...(unanswered ? { unanswered: true as const } : {}),
        });
      }
    }
    pruneTurnTpsGaps();
  } catch {
    // A corrupt marker is ignored; the line falls back to the saved readings.
  }
}

// One marker per conversation, so this limit counts conversations and keeps its own 500.
const TPS_GAP_AGENTS = 500;

function pruneTurnTpsGaps(): void {
  if (turnTpsGapByAgent.size <= TPS_GAP_AGENTS) return;
  const entries = [...turnTpsGapByAgent.entries()].sort((left, right) => left[1].endedAt - right[1].endedAt);
  for (const [agentId] of entries.slice(0, turnTpsGapByAgent.size - TPS_GAP_AGENTS)) turnTpsGapByAgent.delete(agentId);
}

function writeTurnTpsGaps(): void {
  const storage = tpsStorage();
  if (!storage) return;
  const gaps: { agentId: string; turnId: string; endedAt: number; unanswered?: true }[] = [];
  for (const [agentId, gap] of turnTpsGapByAgent) {
    gaps.push({
      agentId,
      turnId: gap.turnId,
      endedAt: gap.endedAt,
      ...(gap.unanswered === true ? { unanswered: true as const } : {}),
    });
  }
  try {
    storage.setItem(TPS_GAP_STORAGE_KEY, JSON.stringify({ version: 1, gaps }));
  } catch {
    // Storage full or unavailable: the in-memory marker still serves this page.
  }
}

function publishTurnTpsGapChange(agentId: string): void {
  latestTpsSnapshots.delete(agentId);
  for (const listener of listeners) {
    try { listener(); } catch { /* One subscriber must not block the rest. */ }
  }
}

/**
 * Whether a stored reading is old enough that this marker hides it from the composer line.
 * A marker for a newer turn than every reading currently has nothing to hide.
 */
function gapStillHidesReading(agentId: string, gap: TurnTpsGap): boolean {
  if (gap.unanswered === true) return false;
  loadTurnTps();
  const readings = turnTpsByAgent.get(agentId);
  if (!readings) return false;
  for (const at of readings.keys()) {
    if (at <= gap.endedAt) return true;
  }
  return false;
}

/**
 * Records that this conversation's newest turn ended without a reading. A definite marker
 * names a turn that really ended (end event, ledger answer, or a page scan with a response
 * row); a provisional one (`unanswered`) rests only on user messages with no response row.
 * A provisional marker never replaces a definite marker that still hides a reading, and the
 * same turn never goes from definite to provisional; a provisional marker upgrades to a
 * definite one for the same turn (even when nothing else changes).
 */
export function noteTurnTpsMissing(agentId: string, turnId: string, endedAt: number, unanswered?: boolean): void {
  if (!agentId || !turnId || !Number.isFinite(endedAt)) return;
  // A turn that already has a reading is never a turn without one, whoever asks (the other
  // subscription may lack its own start or ledger answer for the same turn).
  if (hasTurnTpsReading(agentId, turnId)) return;
  loadTurnTpsGap();
  const incomingProvisional = unanswered === true;
  const existing = turnTpsGapByAgent.get(agentId);
  if (existing) {
    const existingProvisional = existing.unanswered === true;
    if (existing.turnId === turnId) {
      if (!existingProvisional && incomingProvisional) return;
      if (existing.endedAt === endedAt && existingProvisional === incomingProvisional) return;
    } else {
      if (existing.endedAt > endedAt) return;
      if (!existingProvisional && incomingProvisional && gapStillHidesReading(agentId, existing)) return;
    }
  }
  turnTpsGapByAgent.set(agentId, {
    turnId,
    endedAt,
    ...(incomingProvisional ? { unanswered: true as const } : {}),
  });
  pruneTurnTpsGaps();
  writeTurnTpsGaps();
  publishTurnTpsGapChange(agentId);
}

/**
 * A turn is starting in this conversation: only a provisional marker (`unanswered`) can be
 * withdrawn, because the page only saw user messages when it was written. The condition is
 * the same as before: a marker naming this turn, or an untagged `end:` marker for any new
 * turn. A definite marker is kept until a reading clears it: a late duplicate start event
 * for a turn that already ended, or any other new turn starting, must not bring an older
 * reading back.
 */
export function withdrawTurnTpsMissingOnStart(agentId: string, turnId: string | null): void {
  loadTurnTpsGap();
  const existing = turnTpsGapByAgent.get(agentId);
  if (!existing) return;
  if (existing.unanswered !== true) return;
  const sameTurn = !!turnId && existing.turnId === turnId;
  const offlineEnded = existing.turnId.startsWith("end:");
  if (!sameTurn && !offlineEnded) return;
  turnTpsGapByAgent.delete(agentId);
  writeTurnTpsGaps();
  publishTurnTpsGapChange(agentId);
}

/**
 * A reading arrived: withdraw the marker when it is for that same turn (a late ledger
 * reading) or when a newer turn has a reading of its own. A reading for an earlier turn
 * than the marker leaves the marker in place.
 */
export function clearTurnTpsMissing(agentId: string, turnId: string, readingFrom?: number): void {
  loadTurnTpsGap();
  const existing = turnTpsGapByAgent.get(agentId);
  if (!existing) return;
  const sameTurn = !!turnId && existing.turnId === turnId;
  const newer = typeof readingFrom === "number" && Number.isFinite(readingFrom) && readingFrom > existing.endedAt;
  if (!sameTurn && !newer) return;
  turnTpsGapByAgent.delete(agentId);
  writeTurnTpsGaps();
  publishTurnTpsGapChange(agentId);
}

/** One reply's reading, whether or not that reply has a card context block. */
export function getTurnTps(agentId: string, at: number): TurnTps | null {
  loadTurnTps();
  return turnTpsByAgent.get(agentId)?.get(at) ?? null;
}

/**
 * Every stored reading for one conversation, oldest first. Read-only: the web reply-line
 * prototype pairs these with the mounted conversation rows; nothing here writes a reading.
 */
export function listTurnTps(agentId: string): LatestTurnTps[] {
  loadTurnTps();
  const stored = turnTpsByAgent.get(agentId);
  if (!stored) return [];
  return [...stored.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([at, tps]) => ({ at, tokens: tps.tokens, tokensPerSecond: tps.tokensPerSecond }));
}

/**
 * Assistant reply message id → reply instant (epoch ms), per conversation. The timeline
 * row's `data-message-id` is the assistant item's message id; the reading table is keyed by
 * the reply instant, so the feed records this bridge as it publishes timeline entries.
 */
const assistantMessageTimes = new Map<string, Map<string, number>>();
// Same caps as the reading table: the bridge is persisted beside it, so it must not take
// more room than the readings it serves.
const MESSAGE_TIMES_PER_AGENT = 300;
const MESSAGE_TIMES_TOTAL = 3_000;
const MESSAGE_TIMES_STORAGE_KEY = "paseo/clear-chat/reply-tps-map/v1";
let assistantMessageTimesLoaded = false;

function loadAssistantMessageTimes(): void {
  if (assistantMessageTimesLoaded) return;
  assistantMessageTimesLoaded = true;
  let raw: string | null = null;
  try { raw = tpsStorage()?.getItem(MESSAGE_TIMES_STORAGE_KEY) ?? null; } catch { return; }
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as { entries?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.entries)) return;
    for (const entry of parsed.entries) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.agentId !== "string" || !record.agentId) continue;
      if (typeof record.messageId !== "string" || !record.messageId) continue;
      if (typeof record.at !== "number" || !Number.isFinite(record.at)) continue;
      let stored = assistantMessageTimes.get(record.agentId);
      if (!stored) assistantMessageTimes.set(record.agentId, stored = new Map());
      stored.set(record.messageId, record.at);
    }
    pruneAssistantMessageTimes();
  } catch { /* A corrupt bridge is ignored; live timeline entries record it again. */ }
}

function writeAssistantMessageTimes(): void {
  const storage = tpsStorage();
  if (!storage) return;
  const entries: { agentId: string; messageId: string; at: number }[] = [];
  for (const [agentId, stored] of assistantMessageTimes) {
    for (const [messageId, at] of stored) entries.push({ agentId, messageId, at });
  }
  // Oldest first, so a reduced copy keeps the newest entries.
  entries.sort((left, right) => left.at - right.at);
  writeTableSnapshot(storage, MESSAGE_TIMES_STORAGE_KEY, persisted => JSON.stringify({ version: 1, entries: persisted }), entries);
}

function pruneAssistantMessageTimes(): void {
  for (const [agentId, stored] of assistantMessageTimes) {
    if (stored.size > MESSAGE_TIMES_PER_AGENT) {
      const byAt = [...stored.entries()].sort((left, right) => left[1] - right[1]);
      for (const [messageId] of byAt.slice(0, stored.size - MESSAGE_TIMES_PER_AGENT)) stored.delete(messageId);
    }
    if (stored.size === 0) assistantMessageTimes.delete(agentId);
  }
  let total = 0;
  for (const stored of assistantMessageTimes.values()) total += stored.size;
  if (total <= MESSAGE_TIMES_TOTAL) return;
  const entries: { agentId: string; messageId: string; at: number }[] = [];
  for (const [agentId, stored] of assistantMessageTimes) {
    for (const [messageId, at] of stored) entries.push({ agentId, messageId, at });
  }
  entries.sort((left, right) => left.at - right.at);
  for (const entry of entries.slice(0, total - MESSAGE_TIMES_TOTAL)) {
    const stored = assistantMessageTimes.get(entry.agentId);
    stored?.delete(entry.messageId);
    if (stored && stored.size === 0) assistantMessageTimes.delete(entry.agentId);
  }
}

/** Records the reply instant for assistant reply message ids of one conversation. */
export function noteAssistantMessageTimes(agentId: string, times: readonly { messageId: string; at: number }[]): void {
  if (!times.length) return;
  loadAssistantMessageTimes();
  let stored = assistantMessageTimes.get(agentId);
  if (!stored) assistantMessageTimes.set(agentId, stored = new Map());
  let changed = false;
  for (const { messageId, at } of times) {
    if (!messageId || !Number.isFinite(at)) continue;
    if (stored.get(messageId) === at) continue;
    stored.set(messageId, at);
    changed = true;
  }
  if (!changed) return;
  pruneAssistantMessageTimes();
  writeAssistantMessageTimes();
  for (const listener of listeners) {
    try { listener(); } catch { /* One subscriber must not block the rest. */ }
  }
}

/** The conversation that owns one assistant reply message id, or null when unknown. */
export function agentIdForAssistantMessage(messageId: string): string | null {
  if (!messageId) return null;
  loadAssistantMessageTimes();
  for (const [agentId, stored] of assistantMessageTimes) {
    if (stored.has(messageId)) return agentId;
  }
  return null;
}

/**
 * The reading for one assistant reply message, or null when this reply has no reading:
 * a running turn, a failed or canceled turn, a reply whose instant is unknown, or a reply
 * the feed never saw. Null hides the line instead of borrowing another turn's reading.
 */
export function getReplyTps(agentId: string, messageId: string): LatestTurnTps | null {
  if (!messageId) return null;
  loadAssistantMessageTimes();
  const at = assistantMessageTimes.get(agentId)?.get(messageId);
  if (at === undefined) return null;
  const reading = getTurnTps(agentId, at);
  return reading ? { at, tokens: reading.tokens, tokensPerSecond: reading.tokensPerSecond } : null;
}

function sameFiles(left: readonly TurnFileDetail[], right: readonly TurnFileDetail[]): boolean {
  return left.length === right.length && left.every((file, index) =>
    file.path === right[index]!.path && file.added === right[index]!.added && file.deleted === right[index]!.deleted);
}

function sameCommands(left: readonly TurnCommandDetail[], right: readonly TurnCommandDetail[]): boolean {
  return left.length === right.length && left.every((command, index) =>
    command.command === right[index]!.command && command.exitCode === right[index]!.exitCode);
}

function sameTps(a: TurnTps | null | undefined, b: TurnTps | null | undefined): boolean {
  return (a?.tokens ?? null) === (b?.tokens ?? null)
    && (a?.tokensPerSecond ?? null) === (b?.tokensPerSecond ?? null);
}

function sameContext(a: CardTurnContext, b: CardTurnContext): boolean {
  return a.asked === b.asked && a.toolCalls === b.toolCalls && a.files === b.files && a.plan === b.plan
    && a.moreFiles === b.moreFiles && a.readFiles === b.readFiles && a.moreCommands === b.moreCommands
    && sameFiles(a.fileDetails, b.fileDetails) && sameCommands(a.commands, b.commands);
}

function notifyCardContexts(): void {
  for (const listener of listeners) {
    try { listener(); } catch { /* One subscriber must not block the rest. */ }
  }
}

function sameLatestTurn(a: LatestTurnContext | null, b: LatestTurnContext | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.at === b.at && a.replyAt === b.replyAt && sameContext(a.context, b.context);
}

/**
 * Marks one conversation so its next page publish replaces the latest-ended turn with that
 * page's result, even when the page is empty or older than what was stored. Called on a
 * replacement, rewind or subscription restore; nothing is cleared here, so the line does
 * not flicker before the page is read.
 */
export function invalidateLatestTurn(agentId: string): void {
  if (!agentId) return;
  if (!latestTurnInvalidated.has(agentId) && latestTurnInvalidated.size >= CONTEXT_TOTAL_LIMIT) {
    const oldest = latestTurnInvalidated.values().next().value;
    if (oldest !== undefined) latestTurnInvalidated.delete(oldest);
  }
  latestTurnInvalidated.add(agentId);
}

function keepLatest(previous: LatestTurnContext | null, incoming: LatestTurnContext): LatestTurnContext {
  if (previous && sameLatestTurn(previous, incoming)) return previous;
  return { at: incoming.at, replyAt: incoming.replyAt, context: incoming.context };
}

/**
 * Reuses stored user-only turn objects when a page carries the same turn again, so the
 * entry keeps its object identity; a new turn gets a fresh object.
 */
function mergeUnansweredTurns(
  previous: readonly StoredUnansweredTurn[],
  incoming: readonly LatestUnansweredTurn[],
): StoredUnansweredTurn[] {
  return incoming.map(item => {
    const match = previous.find(entry => entry.turnId === item.turnId && sameLatestTurn(entry.turn, item));
    if (match) return match;
    return {
      turn: { at: item.at, replyAt: item.replyAt, context: item.context },
      turnId: item.turnId,
    };
  });
}

/**
 * Merges one scan's latest-ended candidates. A candidate with the same content keeps the
 * stored object, so the entry hook's snapshot stays identical while nothing changed;
 * stored user-only turn objects are reused the same way. When the conversation was
 * invalidated (replacement, rewind, restore), the first page replaces the stored turns
 * outright; an untagged final turn that may be the running one clears them and keeps the
 * mark for the next page that can tell. Otherwise a late older page is ignored whole: one
 * whose unanswered turns are not empty and end earlier than the newest stored instant (the
 * later of the stored answered turn and the newest stored unanswered turn), or whose
 * answered turn is earlier than the stored answered one. A page with no unanswered turn
 * drops the stored ones no later than its answered turn and keeps the rest. A page with no
 * answered turn keeps the stored answered turn, a non-empty page with no turn rows and an
 * untagged running turn leave the stored turns alone, and an empty page clears everything.
 */
function applyLatestScan(agentId: string, latest: LatestTurnScan): boolean {
  const previous = latestTurns.get(agentId);
  const marked = latestTurnInvalidated.has(agentId);
  if (marked && latest.answeredUncertain) {
    if (!previous) return false;
    latestTurns.delete(agentId);
    return true;
  }
  let nextAnswered: LatestTurnContext | null;
  let nextUnanswered: StoredUnansweredTurn[];
  if (marked) {
    latestTurnInvalidated.delete(agentId);
    nextAnswered = latest.answered ? keepLatest(previous?.answered ?? null, latest.answered) : null;
    nextUnanswered = mergeUnansweredTurns(previous?.unansweredTurns ?? [], latest.unansweredTurns);
  } else if (latest.answeredUncertain) {
    return false;
  } else if (!latest.sawTurn) {
    if (latest.sawRows) return false;
    if (!previous) return false;
    latestTurns.delete(agentId);
    return true;
  } else {
    // A late older page arrives without a replacement, rewind or restore mark: it must
    // neither clear nor move what is stored. Unanswered turns ending earlier than the
    // newest stored instant, or an answered turn earlier than the stored answered one,
    // are an older picture of the conversation and the whole page is ignored.
    const incomingUnanswered = latest.unansweredTurns;
    const storedUnanswered = previous?.unansweredTurns ?? [];
    const storedLatestAt = Math.max(
      previous?.answered ? previous.answered.at : Number.NEGATIVE_INFINITY,
      storedUnanswered.length > 0 ? storedUnanswered[storedUnanswered.length - 1]!.turn.at : Number.NEGATIVE_INFINITY,
    );
    if (incomingUnanswered.length > 0
      && incomingUnanswered[incomingUnanswered.length - 1]!.at < storedLatestAt) return false;
    if (latest.answered && previous?.answered && latest.answered.at < previous.answered.at) return false;
    // A page with only a running turn (no answered turn) keeps the stored answered turn.
    if (latest.answered) nextAnswered = keepLatest(previous?.answered ?? null, latest.answered);
    else nextAnswered = previous?.answered ?? null;
    if (incomingUnanswered.length > 0) {
      nextUnanswered = mergeUnansweredTurns(storedUnanswered, incomingUnanswered);
    } else {
      // No unanswered turn on this page: drop the stored ones no later than this page's
      // answered turn and keep the rest.
      const answeredAt = latest.answered ? latest.answered.at : null;
      nextUnanswered = answeredAt === null
        ? [...storedUnanswered]
        : storedUnanswered.filter(entry => entry.turn.at > answeredAt);
    }
  }
  const unchanged = previous !== undefined
    && nextAnswered === previous.answered
    && nextUnanswered.length === previous.unansweredTurns.length
    && nextUnanswered.every((entry, index) => entry === previous.unansweredTurns[index]);
  if (unchanged) return false;
  if (!nextAnswered && nextUnanswered.length === 0) {
    if (!previous) return false;
    latestTurns.delete(agentId);
    return true;
  }
  if (!latestTurns.has(agentId) && latestTurns.size >= CONTEXT_TOTAL_LIMIT) {
    const oldest = latestTurns.keys().next().value;
    if (oldest !== undefined) latestTurns.delete(oldest);
  }
  latestTurns.set(agentId, { answered: nextAnswered, unansweredTurns: nextUnanswered });
  return true;
}

/**
 * Merges one page's contexts. An unchanged context keeps its object identity:
 * `useSyncExternalStore` compares snapshots by identity. A page that starts mid-turn never
 * erases a context an earlier page already proved. The optional latest scan stores the
 * most recently ended turn's context under its last-row instant.
 */
export function publishCardContexts(
  agentId: string,
  incoming: ReadonlyMap<number, CardTurnContext>,
  latest?: LatestTurnScan,
): void {
  let changed = false;
  if (incoming.size > 0) {
    let stored = contexts.get(agentId);
    if (!stored) contexts.set(agentId, stored = new Map());
    for (const [at, incomingContext] of incoming) {
      const previous = stored.get(at);
      if (previous && sameContext(previous, incomingContext)) continue;
      stored.set(at, incomingContext);
      changed = true;
    }
    if (changed) {
      if (stored.size > CONTEXTS_PER_AGENT) {
        const times = [...stored.keys()].sort((a, b) => a - b);
        for (const at of times.slice(0, stored.size - CONTEXTS_PER_AGENT)) stored.delete(at);
      }
      pruneContexts();
    }
  }
  if (latest && applyLatestScan(agentId, latest)) changed = true;
  if (!changed) return;
  notifyCardContexts();
}

/**
 * The most recently ended turn of one conversation, keyed by its last-row instant. A
 * user-only turn counts only when the definite missing-reading marker names the same turn
 * id or ends no earlier than that turn's last row, and only when it is newer than the
 * stored answered turn. The newest such turn wins; otherwise the answered turn is kept.
 */
export function latestEndedTurn(agentId: string): LatestTurnContext | null {
  if (!agentId) return null;
  const stored = latestTurns.get(agentId);
  if (!stored) return null;
  loadTurnTpsGap();
  const gap = turnTpsGapByAgent.get(agentId);
  if (gap && gap.unanswered !== true) {
    const answeredAt = stored.answered ? stored.answered.at : null;
    for (let index = stored.unansweredTurns.length - 1; index >= 0; index -= 1) {
      const candidate = stored.unansweredTurns[index]!;
      const claimed = (candidate.turnId !== null && gap.turnId === candidate.turnId)
        || gap.endedAt >= candidate.turn.at;
      if (!claimed) continue;
      if (answeredAt !== null && candidate.turn.at <= answeredAt) continue;
      return candidate.turn;
    }
  }
  return stored.answered;
}

/**
 * The composer entry for the most recently ended turn: only while no reading is shown,
 * never behind a provisional marker, and only when the turn has the person's last message,
 * a changed file or a command to show.
 */
export function latestTurnEntry(agentId: string): LatestTurnContext | null {
  if (!agentId) return null;
  if (latestTurnTps(agentId) !== null) return null;
  loadTurnTpsGap();
  const gap = turnTpsGapByAgent.get(agentId);
  if (gap && gap.unanswered === true) return null;
  const ended = latestEndedTurn(agentId);
  if (!ended) return null;
  const context = ended.context;
  if (context.asked === null && context.fileDetails.length === 0 && context.commands.length === 0) return null;
  return ended;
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

/**
 * Records one turn's token/speed reading under its conversation and reply instant.
 * Works with or without a CardTurnContext for that reply: a machine-envelope round has no
 * context block, and its reading must still reach the card, panel, copy and composer pill.
 */
export function attachTurnTps(agentId: string, at: number, tps: TurnTps, turnId?: string | null): void {
  loadTurnTps();
  // Remember the turn before the unchanged-value early return: a reading restored from
  // storage still proves this turn has one.
  rememberTurnTpsReading(agentId, turnId);
  let stored = turnTpsByAgent.get(agentId);
  if (!stored) turnTpsByAgent.set(agentId, stored = new Map());
  const previous = stored.get(at);
  const unchanged = sameTps(previous, tps);
  if (!unchanged) {
    stored.set(at, { tokens: tps.tokens, tokensPerSecond: tps.tokensPerSecond });
    pruneTurnTps();
    writeTurnTps();
  }
  // A late reading for the marked turn withdraws that marker even when the number equals
  // the one already stored (same reply row).
  if (turnId) clearTurnTpsMissing(agentId, turnId, at);
  if (!unchanged) {
    for (const listener of listeners) {
      try { listener(); } catch { /* One subscriber must not block the rest. */ }
    }
  }
}

/** Removes one reply's reading when the same turn moved to a different reply row. */
export function removeTurnTps(agentId: string, at: number): void {
  loadTurnTps();
  const stored = turnTpsByAgent.get(agentId);
  if (!stored || !stored.has(at)) return;
  stored.delete(at);
  pruneTurnTps();
  writeTurnTps();
  for (const listener of listeners) {
    try { listener(); } catch { /* One subscriber must not block the rest. */ }
  }
}

/** A conversation is no longer on screen: its context text is not kept in memory. */
export function clearCardContexts(agentId: string): void {
  latestTpsSnapshots.delete(agentId);
  const clearedContexts = contexts.delete(agentId);
  const clearedLatest = latestTurns.delete(agentId);
  const clearedInvalidated = latestTurnInvalidated.delete(agentId);
  if (clearedContexts || clearedLatest || clearedInvalidated) notifyCardContexts();
}

export function getCardContext(agentId: string, at: number): CardTurnContext | null {
  return contexts.get(agentId)?.get(at) ?? null;
}

export interface LatestTurnTps extends TurnTps {
  /** Reply instant the reading belongs to. */
  at: number;
}

function newestTurnTps(agentId: string): LatestTurnTps | null {
  loadTurnTps();
  const readings = turnTpsByAgent.get(agentId);
  let best: LatestTurnTps | null = null;
  if (readings) {
    for (const [at, tps] of readings) {
      if (!best || at > best.at) best = { at, tokens: tps.tokens, tokensPerSecond: tps.tokensPerSecond };
    }
  }
  return best;
}

/**
 * Newest turn reading for one conversation: the composer pill's "last turn" line and any
 * other per-agent surface read this same table. Returns a stable object while the reading
 * is unchanged, so `useSyncExternalStore` does not rerender forever.
 */
export function latestTurnTps(agentId: string): LatestTurnTps | null {
  let best = newestTurnTps(agentId);
  loadTurnTpsGap();
  // A newer turn ended without a reading: the newest saved reading is an earlier turn's
  // and must not be shown as the last turn. The marker sits at that turn's end instant,
  // which is never earlier than its own reply row, so a reading from a newer turn (row
  // time after the marker) still shows.
  const gap = turnTpsGapByAgent.get(agentId);
  if (best && gap && best.at <= gap.endedAt) best = null;
  const cached = latestTpsSnapshots.get(agentId) ?? null;
  if (cached && best) {
    if (cached.at === best.at && cached.tokens === best.tokens && cached.tokensPerSecond === best.tokensPerSecond) return cached;
  } else if (!cached && !best) {
    return null;
  }
  latestTpsSnapshots.set(agentId, best);
  return best;
}

/**
 * The reading an offline page scan measures against. A provisional marker (`unanswered`)
 * is ignored here so a later scan can still find the reply row it points past and upgrade
 * it to a definite marker; the display (`latestTurnTps`) keeps hiding behind either kind.
 */
export function latestTurnTpsForScan(agentId: string): LatestTurnTps | null {
  loadTurnTpsGap();
  const best = newestTurnTps(agentId);
  const gap = turnTpsGapByAgent.get(agentId);
  if (best && gap && gap.unanswered !== true && best.at <= gap.endedAt) return null;
  return best;
}

export function useLatestTurnTps(agentId: string | null | undefined): LatestTurnTps | null {
  const read = useCallback(() => agentId ? latestTurnTps(agentId) : null, [agentId]);
  return useSyncExternalStore(subscribeCardContexts, read, read);
}

export function useLatestTurnEntry(agentId: string | null | undefined): LatestTurnContext | null {
  const read = useCallback(() => agentId ? latestTurnEntry(agentId) : null, [agentId]);
  return useSyncExternalStore(subscribeCardContexts, read, read);
}

export function subscribeCardContexts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCardContext(agentId: string, at: number | null | undefined): CardTurnContext | null {
  const read = useCallback(() => at == null ? null : getCardContext(agentId, at), [agentId, at]);
  return useSyncExternalStore(subscribeCardContexts, read, read);
}

/** One reply's turn reading, subscribed like the context: works without a context block. */
export function useTurnTps(agentId: string | null | undefined, at: number | null | undefined): TurnTps | null {
  const read = useCallback(() => at == null || !agentId ? null : getTurnTps(agentId, at), [agentId, at]);
  return useSyncExternalStore(subscribeCardContexts, read, read);
}
