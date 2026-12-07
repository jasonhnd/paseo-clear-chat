import { useEffect, useState } from "react";
import type { DecisionsForAgentInput, DecisionsForAgentResult } from "../shared/decisions-for-agent";

type Reader = (input: DecisionsForAgentInput) => Promise<DecisionsForAgentResult>;
/** The card's questions, reduced to what the daemon compares. */
export type ConversationDecisionQuestions = ReadonlyArray<{
  text: string;
  options: ReadonlyArray<{ letter: string; text: string }>;
}>;
let reader: Reader | null = null;

export function setDecisionsForAgentReader(next: Reader | null): void {
  reader = next;
}

/**
 * What the card can trust from one answer. A host that answers another shape (an unrelated
 * settings payload, a partial older host) reads as "no answer": the card draws without that
 * line instead of failing on a missing array. A missing `related` is simply no related line.
 */
function usableResult(result: DecisionsForAgentResult | null | undefined): DecisionsForAgentResult | null {
  if (!result || !Array.isArray(result.decisions)) return null;
  return {
    decisions: result.decisions,
    ...(Array.isArray(result.related) && result.related.length > 0 ? { related: result.related } : {}),
    ...(typeof result.relatedTotal === "number" && Number.isFinite(result.relatedTotal) && result.relatedTotal > 0
      ? { relatedTotal: result.relatedTotal }
      : {}),
  };
}

/** One stable string per question set, so a redraw does not read again and a new card does. */
export function decisionQuestionsKey(questions: ConversationDecisionQuestions | null): string {
  if (!questions || questions.length === 0) return "";
  return questions
    .map(question => `${question.text}\u0001${question.options.map(option => `${option.letter}\u0002${option.text}`).join("\u0001")}`)
    .join("\u0003");
}

/**
 * The questions the daemon's input schema accepts: a non-blank stem and at least two options
 * with a single capital letter and non-blank text. A card can publish a question with an empty
 * stem (options but no question line); sending that shape would make a host that validates its
 * RPC input reject the whole read, which must never cost the `Decided here` line. Invalid
 * questions are dropped here, and a card with none asks only for its own decisions.
 */
export function recallableQuestions(questions: ConversationDecisionQuestions | null): ConversationDecisionQuestions | null {
  if (!questions || questions.length === 0 || questions.length > 50) return null;
  const cleaned: Array<{ text: string; options: Array<{ letter: string; text: string }> }> = [];
  for (const question of questions) {
    const text = question.text.trim();
    if (!text) continue;
    const options = question.options.filter(option => /^[A-Z]$/.test(option.letter) && option.text.trim().length > 0);
    if (options.length < 2 || options.length > 26) continue;
    cleaned.push({ text, options: options.map(option => ({ letter: option.letter, text: option.text })) });
  }
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Read on card open and after new activity. The two grey lines have separate reads: this
 * conversation's decisions never depend on the project's question shape, and a failed related
 * read cannot take the `Decided here` line down with it. A late reply must not cross card,
 * conversation or project boundaries; both states carry the identity they were read for.
 */
export function useDecisionsForAgent(
  agentId: string | null,
  at: number,
  activityAt: string | null,
  project: string | null,
  questions: ConversationDecisionQuestions | null,
): DecisionsForAgentResult | null {
  const projectKey = project ?? null;
  const recallQuestions = recallableQuestions(questions);
  const questionsKey = decisionQuestionsKey(recallQuestions);
  const [decisionsState, setDecisionsState] = useState<{
    agentId: string;
    at: number;
    decisions: DecisionsForAgentResult["decisions"];
  } | null>(null);
  const [relatedState, setRelatedState] = useState<{
    agentId: string;
    at: number;
    project: string;
    questionsKey: string;
    related: NonNullable<DecisionsForAgentResult["related"]>;
    total: number;
  } | null>(null);
  useEffect(() => {
    const read = reader;
    if (!agentId || !read) return;
    let live = true;
    const current = () => live && reader === read;
    // The conversation read carries only the agent: no question shape can reject it.
    void Promise.resolve().then(() => read({ agentId })).then(
      result => {
        const usable = usableResult(result);
        if (current()) setDecisionsState(usable === null ? null : { agentId, at, decisions: usable.decisions });
      },
      () => { if (current()) setDecisionsState(null); },
    );
    if (projectKey && recallQuestions) {
      const input: DecisionsForAgentInput = {
        agentId,
        project: projectKey,
        questions: recallQuestions.map(question => ({
          text: question.text,
          options: question.options.map(option => ({ letter: option.letter, text: option.text })),
        })),
      };
      void Promise.resolve().then(() => read(input)).then(
        result => {
          const usable = usableResult(result);
          const related = usable?.related;
          if (!current()) return;
          setRelatedState(usable && related && related.length > 0
            ? { agentId, at, project: projectKey, questionsKey, related, total: usable.relatedTotal ?? related.length }
            : null);
        },
        () => { if (current()) setRelatedState(null); },
      );
    } else {
      setRelatedState(null);
    }
    return () => { live = false; };
  }, [agentId, at, activityAt, projectKey, questionsKey]);
  if (!agentId || !reader) return null;
  const own = decisionsState && decisionsState.agentId === agentId && decisionsState.at === at ? decisionsState : null;
  const related = relatedState && relatedState.agentId === agentId && relatedState.at === at
    && relatedState.project === projectKey && relatedState.questionsKey === questionsKey ? relatedState : null;
  // An unavailable history draws no line; one successful read still shows its own line.
  if (!own && !related) return null;
  return {
    decisions: own?.decisions ?? [],
    ...(related ? { related: related.related, relatedTotal: related.total } : {}),
  };
}
