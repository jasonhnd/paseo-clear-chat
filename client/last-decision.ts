import React from "react";
import type { DecisionRecallInput, DecisionRecallMatch } from "../shared/decision-recall";

/**
 * The card side of the "last time" hint.
 *
 * The daemon answers one request per card open (`decisions.recall`), carrying every question
 * on the card. This module owns that single call: it builds a stable key from the card's
 * project, conversation, reply instant and question texts, keeps the promise per key, and
 * reuses the answer when the same card is drawn again. A host without the RPC, a reader
 * failure and a switched-off setting all read as "no answer": the card draws without the line
 * and nothing is reported to the person.
 */

/** The card's request, before the daemon call. */
export interface LastDecisionRequest {
  /** The project root (`shared/project-root.ts`), or the agent's cwd when it has none. */
  project: string;
  agentId: string;
  /** The reply instant of the card. */
  at: number;
  questions: Array<{ text: string; options: Array<{ letter: string; text: string }> }>;
}

export type LastDecisionReader = (input: DecisionRecallInput) => Promise<{ matches: DecisionRecallMatch[] }>;

let reader: LastDecisionReader | null = null;
const CACHE_LIMIT = 24;
const cache = new Map<string, Promise<ReadonlyMap<number, DecisionRecallMatch>>>();
const EMPTY: ReadonlyMap<number, DecisionRecallMatch> = new Map();

/** Wire the daemon RPC once; null on teardown, so a stopped client cannot call the host. */
export function setLastDecisionReader(next: LastDecisionReader | null): void {
  reader = next;
}

/** Tests start from an empty cache; the app never needs this. */
export function resetLastDecisionCache(): void {
  cache.clear();
}

/** One stable key per card, so a redraw does not ask twice and a new reply asks anew. */
export function lastDecisionRequestKey(request: LastDecisionRequest): string {
  const questions = request.questions.map(question =>
    `${question.text}\u0001${question.options.map(option => `${option.letter}\u0002${option.text}`).join("\u0001")}`,
  ).join("\u0003");
  return `${request.project}\u0000${request.agentId}\u0000${request.at}\u0000${questions}`;
}

function indexMatches(matches: readonly DecisionRecallMatch[]): ReadonlyMap<number, DecisionRecallMatch> {
  const byIndex = new Map<number, DecisionRecallMatch>();
  for (const match of matches) byIndex.set(match.questionIndex, match);
  return byIndex;
}

function remember(key: string, promise: Promise<ReadonlyMap<number, DecisionRecallMatch>>) {
  cache.set(key, promise);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (typeof oldest === "string") cache.delete(oldest);
  }
}

/**
 * The previous decisions for one card, keyed by question index. A request that is null (no
 * project, no session, the setting off) never reaches the host.
 */
export function loadLastDecisions(
  request: LastDecisionRequest | null,
): Promise<ReadonlyMap<number, DecisionRecallMatch>> {
  if (!request || !request.project) return Promise.resolve(EMPTY);
  const key = lastDecisionRequestKey(request);
  const cached = cache.get(key);
  if (cached) return cached;
  const call = reader;
  if (!call) return Promise.resolve(EMPTY);
  const pending = Promise.resolve()
    .then(() => call({
      project: request.project,
      agentId: request.agentId,
      at: request.at,
      questions: request.questions,
    }))
    .then(
      (result): ReadonlyMap<number, DecisionRecallMatch> => indexMatches(result?.matches ?? []),
      // A missing RPC or a failed read is not an error the person should see: no line is drawn.
      (): ReadonlyMap<number, DecisionRecallMatch> => EMPTY,
    );
  remember(key, pending);
  return pending;
}

export function useLastDecisions(
  request: LastDecisionRequest | null,
): ReadonlyMap<number, DecisionRecallMatch> {
  const key = request ? lastDecisionRequestKey(request) : null;
  const latest = React.useRef(request);
  latest.current = request;
  const [state, setState] = React.useState<{ key: string; matches: ReadonlyMap<number, DecisionRecallMatch> } | null>(null);
  React.useEffect(() => {
    if (!key) return;
    let live = true;
    void loadLastDecisions(latest.current).then(matches => {
      if (live) setState({ key, matches });
    });
    return () => { live = false; };
  }, [key]);
  return state && state.key === key ? state.matches : EMPTY;
}

export { choiceDiffersFromLast } from "../shared/decision-recall";
