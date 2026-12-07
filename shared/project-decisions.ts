import { z } from "zod";
import { decisionLetterLabel } from "./decision-ledger";
import { localDateKey } from "./local-day";
import { normalizeRecallText } from "./decision-recall";
import { belongsToProject } from "./project-root";

/**
 * The read-only "what did this project already decide?" tool for agents.
 *
 * A person answers the same question again in the same project; Clear Chat's decision ledger
 * already holds the earlier answer. This module turns the ledger into a short answer an agent
 * can read, and nothing else:
 *
 * 1. No prompt text. `agent.open.before` returns the full request with only `tools` changed.
 *    Nothing is appended to a system prompt.
 * 2. No project files. The tool reads the plugin's own decision ledger under the Paseo home and
 *    never writes anywhere. Its description never asks an agent to create a project file.
 * 3. Project identity is the agent's repository root (see `shared/project-root.ts`), or its
 *    `cwd` when the host gives no root, the same rule the "last time" hint uses. Every worktree
 *    of one git repository is one project, so a decision made on another branch is shown too;
 *    a plain folder keeps using its own directory.
 * 4. Only showable decisions count: a row must carry this project, a question and an option
 *    text, and must not be `unmatched`. A row whose letter matched no option has nothing
 *    truthful to show.
 * 5. The window is the last `days` days (1-365, default 90), measured on the caller's clock.
 *    Rows are newest first; `limit` (1-50, default 20) caps the count on top of the window.
 * 6. A `Change answer` replaces an earlier decision, not adds a second one: inside the window
 *    the record named by the later record's `supersedes` is left out, and its line ends with
 *    `changed from B on Tue`. Only an explicit pointer moves a row, and only when the earlier
 *    record's conversation and question agree with the change; a repeated question number, an
 *    old record without a pointer or a change whose earlier answer is missing stays as a row
 *    of its own. The change row keeps its own `outcome` and `turnId`.
 * 7. `query` filters by normalized text: NFKC, one leading answer-number prefix removed, lower
 *    case, punctuation and whitespace stripped (`normalizeRecallText`), then substring. It
 *    matches the question, any option the question offers, or the chosen option text.
 * 8. The answer is one line per decision: date, question, and the chosen letters with their
 *    option text (`A, C: Basic; Team`). The person's note and the original message are never
 *    read. Every field is flattened to one line and cut at 160 characters, and the whole text
 *    is held under 2048 UTF-8 bytes; when the budget drops lines, a last line says how many
 *    are shown out of how many matched, counted after the last drop.
 * 9. Empty answers are literal. With no record for the project at all the text says the ledger
 *    has no records for it, never that nothing was decided. Records that exist but cannot be
 *    shown as a decision say so. The ledger's older records are named only when the project
 *    really has records older than the window; a project whose only records are dated in the
 *    future gets a plain out-of-window answer. An unreadable ledger is an error result, never
 *    an empty answer.
 *
 * Known limits: the ledger is written by a background scan, so an answer sent a moment ago can
 * be missing; old records written before the ledger carried a project or question text never
 * appear; and two genuinely different projects that share one directory are one project.
 */

export const PROJECT_DECISIONS_TOOL_NAME = "clear_chat_project_decisions";
export const PROJECT_DECISIONS_TOOL_TITLE = "Project decisions";
export const PROJECT_DECISIONS_TOOL_DESCRIPTION =
  "Look up decisions the user already made in this project on Clear Chat answer cards. Call this "
  + "before asking the user a question that may already have been answered here. Read-only: it "
  + "reads Clear Chat's own decision ledger and never writes to the project. Each line is a date, "
  + "the question, and the chosen option letters with their text.";
export const PROJECT_DECISION_DEFAULT_DAYS = 90;
export const PROJECT_DECISION_DEFAULT_LIMIT = 20;
export const PROJECT_DECISION_MAX_DAYS = 365;
export const PROJECT_DECISION_MAX_LIMIT = 50;
/** The whole tool answer, in UTF-8 bytes: short enough for a model to read in one glance. */
export const PROJECT_DECISIONS_MAX_TEXT_BYTES = 2048;
export const NO_PROJECT_RECORDS_TEXT = "The Clear Chat ledger has no records for this project.";
export const NO_SHOWABLE_RECORDS_TEXT =
  "The Clear Chat ledger has records for this project, but none that can be shown as a decision.";

const DAY_MS = 24 * 60 * 60 * 1000;
const HEADER = "Clear Chat decisions for this project (read-only, newest first):";
/** One field's cap before the whole-text budget is applied. */
const FIELD_CHARACTERS = 160;

export const projectDecisionsInputSchema = z.object({
  /** Words to look for in the question or its options; omitted means every decision. */
  query: z.string().trim().min(1).max(200).optional(),
  /** How far back to look, in days. */
  days: z.number().int().min(1).max(PROJECT_DECISION_MAX_DAYS).optional(),
  /** How many decisions to return at most. */
  limit: z.number().int().min(1).max(PROJECT_DECISION_MAX_LIMIT).optional(),
});

/** The part of a stored decision this tool reads; note and message text are absent on purpose. */
export interface ProjectDecisionRow {
  at: number;
  project?: string | null;
  /** The repository root, when the record was written with one. */
  projectRoot?: string | null;
  /** The conversation, used with the question to match an answer a change replaced. */
  agentId?: string;
  /** The question number, used with the conversation and instant for that match. */
  question?: number;
  /** The ledger's identity for this record; a change points at an earlier record with it. */
  key?: string;
  /** The key of the record this `Change answer` message replaced. */
  supersedes?: string;
  /** The answer the change replaced, named in the tool's line. */
  changedFrom?: { letter: string; letters?: string[]; at: number };
  letter: string;
  letters?: string[];
  optionText: string | null;
  unmatched?: boolean;
  cardQuestion?: {
    text: string;
    options: ReadonlyArray<{ letter: string; text: string }>;
  } | null;
}

export interface ProjectDecisionItem {
  at: number;
  question: string;
  letter: string;
  letters?: string[];
  optionText: string;
  /** Present when this answer was changed: the answer it replaced. */
  changedFrom?: { letter: string; letters?: string[]; at: number };
}

export interface ProjectDecisionSelection {
  /** The newest matches after the window, the query and the limit. */
  items: ProjectDecisionItem[];
  /** Rows naming this project that a later change did not replace, showable or not. */
  totalForProject: number;
  /** Rows naming this project that carry a question and an option text. */
  usableForProject: number;
  /** Usable rows inside the window, before the query. */
  inWindow: number;
  /** Usable rows older than the window's oldest day. */
  olderForProject: number;
  /** Usable rows inside the window that match the query. */
  matched: number;
}

export interface ProjectDecisionQuery {
  project: string;
  /** Milliseconds since the epoch, from the caller's clock. */
  now: number;
  days?: number;
  limit?: number;
  query?: string;
}

function clampDays(days: number | undefined): number {
  if (typeof days !== "number" || !Number.isFinite(days)) return PROJECT_DECISION_DEFAULT_DAYS;
  return Math.min(PROJECT_DECISION_MAX_DAYS, Math.max(1, Math.floor(days)));
}

function clampLimit(limit: number | undefined): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return PROJECT_DECISION_DEFAULT_LIMIT;
  return Math.min(PROJECT_DECISION_MAX_LIMIT, Math.max(1, Math.floor(limit)));
}

function matchesQuery(row: ProjectDecisionRow, question: string, optionText: string, query: string): boolean {
  if (normalizeRecallText(question).includes(query)) return true;
  if (normalizeRecallText(optionText).includes(query)) return true;
  for (const option of row.cardQuestion?.options ?? []) {
    if (normalizeRecallText(option.text).includes(query)) return true;
  }
  return false;
}

/**
 * The rows a later change in the same project replaced. Only an explicit pointer moves a
 * row: `supersedes` (the earlier record's key) or, when the reader did not carry keys,
 * `changedFrom`'s instant with the same conversation, question and answer. A repeated
 * question number alone never hides anything.
 */
function supersededRows(rows: readonly ProjectDecisionRow[], project: string): Set<ProjectDecisionRow> {
  const byKey = new Map<string, ProjectDecisionRow>();
  const byTriple = new Map<string, ProjectDecisionRow>();
  for (const row of rows) {
    if (!belongsToProject(row, project)) continue;
    if (row.key) byKey.set(row.key, row);
    if (row.agentId !== undefined && row.question !== undefined) {
      const triple = `${row.agentId}\u0000${row.question}\u0000${row.at}`;
      if (!byTriple.has(triple)) byTriple.set(triple, row);
    }
  }
  const hidden = new Set<ProjectDecisionRow>();
  for (const row of rows) {
    if (!belongsToProject(row, project)) continue;
    let target = row.supersedes ? byKey.get(row.supersedes) : undefined;
    if (!target && row.changedFrom && row.agentId !== undefined && row.question !== undefined) {
      const candidate = byTriple.get(`${row.agentId}\u0000${row.question}\u0000${row.changedFrom.at}`);
      if (candidate && decisionLetterLabel(candidate) === decisionLetterLabel(row.changedFrom)) target = candidate;
    }
    if (!target || target === row) continue;
    // A key is globally unique in a healthy ledger, but a hand-edited or damaged record can
    // name another conversation's key. Only the same conversation may be hidden.
    if (target.agentId === undefined || row.agentId === undefined || target.agentId !== row.agentId) continue;
    if (row.question === undefined || target.question !== row.question) continue;
    // An answer can only be replaced by a later one.
    if (target.at >= row.at) continue;
    hidden.add(target);
  }
  return hidden;
}

/** The newest showable decisions for one project, and the counts that explain an empty answer. */
export function selectProjectDecisions(
  rows: Iterable<ProjectDecisionRow>,
  options: ProjectDecisionQuery,
): ProjectDecisionSelection {
  const days = clampDays(options.days);
  const limit = clampLimit(options.limit);
  const oldest = options.now - days * DAY_MS;
  const query = normalizeRecallText(options.query);
  const all = [...rows];
  // A future-dated record cannot hide an answer: it is never shown as a decision itself.
  const hidden = supersededRows(all.filter(row => !Number.isFinite(row.at) || row.at <= options.now), options.project);
  let totalForProject = 0;
  let usableForProject = 0;
  let inWindow = 0;
  let olderForProject = 0;
  const matched: ProjectDecisionItem[] = [];
  for (const row of all) {
    // The ledger already indexes by project; checking again keeps a caller from leaking one
    // project's answer into another when it passes an over-broad reader. A root record and an
    // older cwd record answer to the same project only when the cwd is exactly that root.
    if (!belongsToProject(row, options.project)) continue;
    // A change replaced this answer, so the ledger's last answer for the question is the
    // change and this row must not be read as a decision of its own.
    if (hidden.has(row)) continue;
    totalForProject += 1;
    if (row.unmatched === true) continue;
    const question = row.cardQuestion?.text?.trim() ?? "";
    const optionText = row.optionText?.trim() ?? "";
    if (!question || !optionText) continue;
    usableForProject += 1;
    if (!Number.isFinite(row.at) || row.at > options.now) continue;
    if (row.at < oldest) {
      olderForProject += 1;
      continue;
    }
    inWindow += 1;
    if (query && !matchesQuery(row, question, optionText, query)) continue;
    matched.push({
      at: row.at,
      question,
      letter: row.letter,
      ...(row.letters && row.letters.length > 0 ? { letters: [...row.letters] } : {}),
      optionText,
      ...(row.changedFrom ? { changedFrom: row.changedFrom } : {}),
    });
  }
  matched.sort((left, right) => right.at - left.at);
  return {
    items: matched.slice(0, limit),
    totalForProject,
    usableForProject,
    inWindow,
    olderForProject,
    matched: matched.length,
  };
}

const encoder = new TextEncoder();

function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

/** One line, no control breaks, cut at `max` characters (code points, so no half a character). */
function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/gu, " ").trim();
  const points = Array.from(flat);
  if (points.length <= max) return flat;
  return `${points.slice(0, max - 1).join("")}…`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** The weekday the change was made, on the daemon's clock: the tool's one language. */
function weekdayOf(at: number): string {
  const index = new Date(at).getDay();
  return WEEKDAYS[index] ?? "";
}

function lineFor(item: ProjectDecisionItem): string {
  const changed = item.changedFrom
    ? ` | changed from ${decisionLetterLabel(item.changedFrom)} on ${weekdayOf(item.at)}`
    : "";
  return `${localDateKey(item.at)} | ${clip(item.question, FIELD_CHARACTERS)} | ${decisionLetterLabel(item)}: ${clip(item.optionText, FIELD_CHARACTERS)}${changed}`;
}

/** Last resort for a single line larger than the whole budget; the field caps make this rare. */
function cutToBytes(text: string, max: number): string {
  if (utf8Length(text) <= max) return text;
  const points = Array.from(text);
  let end = points.length;
  while (end > 0 && utf8Length(`${points.slice(0, end).join("")}…`) > max) {
    end = Math.floor(end * 0.9);
  }
  return `${points.slice(0, end).join("")}…`;
}

export interface ProjectDecisionFormatOptions {
  days?: number;
  query?: string;
}

/** The notice that names how many matching decisions the answer really shows. */
function trailerFor(shown: number, matched: number): string {
  return `Showing the newest ${shown} of ${matched} matching decisions.`;
}

/** The tool's text: a header, one line per decision, and an honest count when lines are dropped. */
export function formatProjectDecisions(
  selection: ProjectDecisionSelection,
  options: ProjectDecisionFormatOptions = {},
): string {
  const days = clampDays(options.days);
  if (selection.totalForProject === 0) return NO_PROJECT_RECORDS_TEXT;
  if (selection.usableForProject === 0) return NO_SHOWABLE_RECORDS_TEXT;
  if (selection.inWindow === 0) {
    // Only a project that really has records older than the window may say so; a future-dated
    // row, or one with no usable day, is simply out of the window.
    if (selection.olderForProject > 0) {
      return `No decisions for this project in the last ${days} days. The ledger has older records.`;
    }
    return `No decisions for this project in the last ${days} days.`;
  }
  if (selection.matched === 0) {
    const query = clip(options.query ?? "", 80);
    return `No decisions for this project match "${query}" in the last ${days} days.`;
  }
  const footer = (count: number) => count < selection.matched ? `\n${trailerFor(count, selection.matched)}` : "";
  const kept = [HEADER];
  for (const item of selection.items) {
    const line = lineFor(item);
    if (utf8Length([...kept, line].join("\n")) > PROJECT_DECISIONS_MAX_TEXT_BYTES) break;
    kept.push(line);
  }
  while (kept.length > 1) {
    const text = kept.join("\n") + footer(kept.length - 1);
    if (utf8Length(text) <= PROJECT_DECISIONS_MAX_TEXT_BYTES) return text;
    kept.pop();
  }
  // A lone line can be oversized by itself or need clipping only to make room for the notice.
  const first = selection.items[0];
  if (first) {
    const prefix = `${HEADER}\n`;
    const notice = footer(1);
    const room = PROJECT_DECISIONS_MAX_TEXT_BYTES - utf8Length(prefix) - utf8Length(notice);
    return `${prefix}${cutToBytes(lineFor(first), room)}${notice}`;
  }
  return HEADER + footer(0);
}
