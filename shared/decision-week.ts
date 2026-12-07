import { decisionAnswerLabel, decisionLetterLabel } from "./decision-ledger";
import type { DecisionCopyWords } from "./decision-ledger";
import type { HistoryDecision } from "./history-rpc";
import { formatClock } from "./local-day";

/**
 * The weekly decision ledger, and its Markdown and CSV copies.
 *
 * Rules:
 * 1. A week is the reader's local Monday through Sunday. Weeks are computed on day keys
 *    (`YYYY-MM-DD`), which are already local calendar dates, with UTC calendar arithmetic,
 *    so no instant, daylight-saving change or host time zone can move the boundary. The
 *    screen decides what "today" is; nothing here reads the clock.
 * 2. The current week stops at today: only days up to today are read. A future day cannot
 *    hold a decision, and a week after the current one is never offered.
 * 3. Days render oldest first. A day with no decisions is left out. Within a day,
 *    conversations are groups ordered by their earliest decision, and each conversation's
 *    decisions are ordered by time, so the ledger reads chronologically however the day's
 *    answer ordered its rows.
 * 4. Markdown is for a person: one `#` week line, one `##` day line, one `-` list item per
 *    decision. Every fixed word comes from the interface language; the caller supplies the
 *    week title and day headings already translated. Line breaks inside an option or note
 *    become spaces so they cannot split a list item.
 * 5. CSV has the fixed header `date,time,conversation,question,letter,option,note`. A field
 *    is quoted when it holds a comma, a double quote or a line break, and its quotes are
 *    doubled. Full-width characters are ordinary text: `，` is not a column separator and is
 *    never quoted for being one. Rows follow the same order as the Markdown list.
 * 6. An answer the ledger could not pair with a question keeps its letter and its own words
 *    (the note) and leaves the question and option empty; the exports never guess them.
 * 7. A `Change answer` message is one decision, not two. Inside one week, the record named by
 *    a later record's `supersedes` (or, when the reader did not carry keys, the same
 *    conversation, question and instant its `changedFrom` names) is left out of the list, the
 *    count and both exports, and the surviving row keeps `changedFrom` for the `changed from B
 *    · Mon` line. Only an explicit pointer hides a row; a repeated question number from an
 *    older record, or a change whose earlier answer is not in this week, stays as it was. The
 *    day view keeps the earlier row and marks it with `supersededBy`, so history is not erased.
 */

export const DECISION_WEEK_CSV_HEADER = "date,time,conversation,question,letter,option,note";

export interface WeekDecisionGroup {
  agentId: string;
  title: string | null;
  decisions: HistoryDecision[];
}

export interface WeekDayGroup {
  day: string;
  heading: string;
  conversations: WeekDecisionGroup[];
  /** The day's decisions in display order: conversation by conversation. */
  decisions: HistoryDecision[];
}

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayMs(day: string): number {
  const match = DAY_KEY.exec(day);
  if (!match) throw new Error(`Not a local day: ${day}`);
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function dayKeyOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function addDayKey(day: string, delta: number): string {
  return dayKeyOf(dayMs(day) + delta * 86_400_000);
}

/** The Monday of the week that contains `day`. */
export function weekStartOf(day: string): string {
  const weekday = (new Date(dayMs(day)).getUTCDay() + 6) % 7;
  return addDayKey(day, -weekday);
}

/** The seven day keys of the week that contains `day`, Monday first. */
export function weekDaysOf(day: string): string[] {
  const start = weekStartOf(day);
  return Array.from({ length: 7 }, (_, index) => addDayKey(start, index));
}

/** A whole number of weeks from a Monday. */
export function shiftWeekKey(weekStart: string, delta: number): string {
  return addDayKey(weekStart, delta * 7);
}

/** False for the current week and for anything later: the ledger never looks ahead. */
export function canGoToNextWeek(weekStart: string, today: string): boolean {
  return weekStart < weekStartOf(today);
}

function byTime(left: HistoryDecision, right: HistoryDecision): number {
  return left.at - right.at;
}

function tripleOf(decision: { agentId: string; question: number; at: number }): string {
  return `${decision.agentId}\u0000${decision.question}\u0000${decision.at}`;
}

/**
 * Drop the rows a later change in the same loaded week replaced.
 *
 * Only an explicit pointer moves a row: `supersedes` (the earlier record's key) or, for a
 * reader that did not carry keys, `changedFrom`'s instant with the same conversation, question
 * and letters. An old record without either keeps its place even when the question number
 * repeats, and a change whose earlier answer is not in this week hides nothing.
 */
export function withoutSupersededDecisions(
  days: readonly { day: string; decisions: readonly HistoryDecision[] }[],
): Array<{ day: string; decisions: HistoryDecision[] }> {
  const all = days.flatMap(entry => entry.decisions);
  const byKey = new Map<string, HistoryDecision>();
  const byTriple = new Map<string, HistoryDecision>();
  for (const decision of all) {
    if (decision.key) byKey.set(decision.key, decision);
    const triple = tripleOf(decision);
    if (!byTriple.has(triple)) byTriple.set(triple, decision);
  }
  const hidden = new Set<HistoryDecision>();
  for (const decision of all) {
    let target = decision.supersedes ? byKey.get(decision.supersedes) : undefined;
    if (!target && decision.changedFrom) {
      const candidate = byTriple.get(tripleOf({ agentId: decision.agentId, question: decision.question, at: decision.changedFrom.at }));
      // The fallback has no key to compare, so the answer it names must agree too.
      if (candidate && decisionLetterLabel(candidate) === decisionLetterLabel(decision.changedFrom)) target = candidate;
    }
    if (!target || target === decision) continue;
    // A pointer never hides another conversation's or another question's row, and an answer
    // can only be replaced by a later one.
    if (target.agentId !== decision.agentId || target.question !== decision.question) continue;
    if (target.at >= decision.at) continue;
    hidden.add(target);
  }
  return days.map(entry => ({
    day: entry.day,
    decisions: entry.decisions.filter(decision => !hidden.has(decision)),
  }));
}

/**
 * One day's decisions grouped by conversation, and the days in calendar order.
 * `heading` turns a day key into the label the current language shows.
 */
export function groupDecisionWeek(
  days: readonly { day: string; decisions: readonly HistoryDecision[] }[],
  heading: (day: string) => string,
): WeekDayGroup[] {
  const visible = withoutSupersededDecisions(days);
  const ordered = [...visible].sort((left, right) => (left.day < right.day ? -1 : left.day > right.day ? 1 : 0));
  const groups: WeekDayGroup[] = [];
  for (const entry of ordered) {
    if (entry.decisions.length === 0) continue;
    const byConversation = new Map<string, HistoryDecision[]>();
    for (const decision of entry.decisions) {
      const existing = byConversation.get(decision.agentId);
      if (existing) existing.push(decision);
      else byConversation.set(decision.agentId, [decision]);
    }
    const conversations: WeekDecisionGroup[] = [...byConversation.entries()]
      .map(([agentId, decisions]) => {
        const orderedDecisions = [...decisions].sort(byTime);
        const titled = orderedDecisions.find(decision => decision.title?.trim());
        return {
          agentId,
          title: titled?.title?.trim() ?? null,
          decisions: orderedDecisions,
        };
      })
      .sort((left, right) => {
        const leftAt = left.decisions[0]?.at ?? 0;
        const rightAt = right.decisions[0]?.at ?? 0;
        if (leftAt !== rightAt) return leftAt - rightAt;
        return left.agentId < right.agentId ? -1 : left.agentId > right.agentId ? 1 : 0;
      });
    groups.push({
      day: entry.day,
      heading: heading(entry.day),
      conversations,
      decisions: conversations.flatMap(conversation => conversation.decisions),
    });
  }
  return groups;
}

export interface WeekExportDocument {
  /** The week line without any Markdown marker, already translated. */
  title: string;
  /** What a conversation without a title is called, already translated. */
  untitled: string;
  days: readonly WeekDayGroup[];
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function answerText(decision: HistoryDecision): string {
  return decisionAnswerLabel(decision);
}

function markdownItem(decision: HistoryDecision, conversation: WeekDecisionGroup, document: WeekExportDocument, words: DecisionCopyWords): string {
  const parts = [oneLine(conversation.title?.trim() || decision.title?.trim() || document.untitled)];
  const question = decision.questionTitle?.trim();
  if (question) parts.push(oneLine(question));
  if (decision.unmatched) {
    const answer = answerText(decision);
    parts.push(decision.ambiguousQuestions && words.ambiguous
      ? words.ambiguous(answer, decision.ambiguousQuestions)
      : words.unmatched(answer));
  } else {
    parts.push(words.chose(decisionLetterLabel(decision), oneLine(decision.optionText ?? "")));
  }
  if (decision.note?.trim()) parts.push(words.note(oneLine(decision.note)));
  return `- ${parts.join(" — ")}`;
}

/** The week as a Markdown document: week heading, day headings, one item per decision. */
export function formatWeekMarkdown(document: WeekExportDocument, words: DecisionCopyWords): string {
  const lines = [`# ${oneLine(document.title)}`];
  for (const day of document.days) {
    lines.push("", `## ${oneLine(day.heading)}`, "");
    for (const conversation of day.conversations) {
      for (const decision of conversation.decisions) {
        lines.push(markdownItem(decision, conversation, document, words));
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** The week as CSV: fixed English header, rows in the same order as the Markdown list. */
export function formatWeekCsv(document: Pick<WeekExportDocument, "days" | "untitled">): string {
  const lines = [DECISION_WEEK_CSV_HEADER];
  for (const day of document.days) {
    for (const conversation of day.conversations) {
      const title = conversation.title?.trim() || document.untitled;
      for (const decision of conversation.decisions) {
        lines.push([
          csvField(day.day),
          csvField(formatClock(decision.at)),
          csvField(title),
          csvField(decision.questionTitle ?? ""),
          csvField(decisionLetterLabel(decision)),
          csvField(decision.optionText ?? ""),
          csvField(decision.note ?? ""),
        ].join(","));
      }
    }
  }
  return `${lines.join("\n")}\n`;
}
