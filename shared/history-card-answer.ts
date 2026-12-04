import { decisionAnswerLabel, type DecisionRecord } from "./decision-ledger";
import { answerCardTime } from "./answer-outcome";
import type { HistoryDecision } from "./history-rpc";

type Utterance = { agentId: string; at: number; text: string };

export function historyUtteranceKey({ agentId, at, text }: Utterance): string {
  return JSON.stringify([agentId, at, text]);
}

export function hasCardSendId(id: string | null | undefined): boolean {
  return typeof id === "string" && answerCardTime(id) !== undefined;
}

export function hasCardSendEvidence(record: Pick<DecisionRecord, "cardSent" | "messageId">): boolean {
  return record.cardSent === true || hasCardSendId(record.messageId);
}

type CardDecision = Pick<HistoryDecision, "question" | "letter" | "letters" | "note" | "source" | "unmatched">;

/** Compare the entire wire text to the ledger's plain labels, without re-parsing the answer. */
function plainCardAnswerCount(text: string, decisions: readonly CardDecision[]): number | undefined {
  if (!decisions.length || decisions.some(row => row.source !== "card" || row.note !== null
    || row.unmatched || row.question <= 0)) return undefined;
  const labels = new Set(decisions.map(decisionAnswerLabel));
  const tokens = text.trim().split(" ");
  if (new Set(decisions.map(row => row.question)).size !== decisions.length
    || tokens.length !== decisions.length
    || !tokens.every(token => labels.delete(token))) return undefined;
  return decisions.length;
}

/** A duplicate message at the same instant with the same body cannot be assigned by text. */
export function indexPlainCardAnswers(
  rows: readonly Utterance[], decisions: readonly (CardDecision & Utterance & { cardSent?: true; messageId?: string | null })[],
): ReadonlyMap<string, number> {
  const results = new Map<string, number>();
  if (!rows.length || !decisions.length) return results;
  const candidates = new Set(rows.map(historyUtteranceKey));
  const groups = new Map<string, typeof decisions[number][]>();
  for (const decision of decisions) {
    const key = historyUtteranceKey(decision);
    if (!candidates.has(key)) continue;
    const group = groups.get(key);
    if (group) group.push(decision);
    else groups.set(key, [decision]);
  }
  const seen = new Set<string>();
  for (const row of rows) {
    const key = historyUtteranceKey(row);
    const group = groups.get(key);
    if (!group) continue;
    if (seen.has(key)) {
      results.delete(key);
      continue;
    }
    seen.add(key);
    if (!group.every(decision => decision.cardSent === true || hasCardSendId(decision.messageId))) continue;
    const count = plainCardAnswerCount(row.text, group);
    if (count !== undefined) results.set(key, count);
  }
  return results;
}
