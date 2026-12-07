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
 * settings payload, a partial older host) reads as "no answer": the card draws without its
 * lines instead of failing on a missing array. A missing `related` is simply no related line.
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
 * Read on card open and after new activity. A late reply must not cross card, conversation or
 * project boundaries. The project and the question texts travel with the request only when
 * both are known: the daemon then also answers the `This project` line. A card without a
 * project asks for this conversation's decisions alone, exactly as before.
 */
export function useDecisionsForAgent(
  agentId: string | null,
  at: number,
  activityAt: string | null,
  project: string | null,
  questions: ConversationDecisionQuestions | null,
): DecisionsForAgentResult | null {
  const projectKey = project ?? null;
  const questionsKey = decisionQuestionsKey(questions);
  const [state, setState] = useState<{
    agentId: string;
    at: number;
    project: string | null;
    questionsKey: string;
    result: DecisionsForAgentResult;
  } | null>(null);
  useEffect(() => {
    const read = reader;
    if (!agentId || !read) return;
    let live = true;
    const settle = (result: DecisionsForAgentResult | null) => {
      const usable = usableResult(result);
      if (live && reader === read) {
        setState(usable === null ? null : { agentId, at, project: projectKey, questionsKey, result: usable });
      }
    };
    // The related line needs the card's own questions; a plain conversation read does not.
    const input: DecisionsForAgentInput = {
      agentId,
      ...(projectKey ? { project: projectKey } : {}),
      ...(projectKey && questionsKey
        ? { questions: questions!.map(question => ({
          text: question.text,
          options: question.options.map(option => ({ letter: option.letter, text: option.text })),
        })) }
        : {}),
    };
    void Promise.resolve().then(() => read(input)).then(
      result => settle(result ?? null),
      () => settle(null),
    );
    return () => { live = false; };
  }, [agentId, at, activityAt, projectKey, questionsKey]);
  // The intro requires a successful empty read, not an unavailable history.
  if (!agentId || !reader) return null;
  return state?.agentId === agentId && state.at === at && state.project === projectKey
    && state.questionsKey === questionsKey ? state.result : null;
}
