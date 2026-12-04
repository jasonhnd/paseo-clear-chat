import { useEffect, useState } from "react";
import type { DecisionsForAgentInput, DecisionsForAgentResult } from "../shared/decisions-for-agent";

type Reader = (input: DecisionsForAgentInput) => Promise<DecisionsForAgentResult>;
type Decisions = readonly DecisionsForAgentResult["decisions"][number][];
let reader: Reader | null = null;

export function setDecisionsForAgentReader(next: Reader | null): void {
  reader = next;
}

/** Read on card open and after new activity. A late reply must not cross card or agent boundaries. */
export function useDecisionsForAgent(agentId: string | null, at: number, activityAt: string | null): Decisions | null {
  const [state, setState] = useState<{ agentId: string; at: number; decisions: Decisions } | null>(null);
  useEffect(() => {
    const read = reader;
    if (!agentId || !read) return;
    let live = true;
    const settle = (decisions: Decisions | null) => {
      if (live && reader === read) setState(decisions === null ? null : { agentId, at, decisions });
    };
    void Promise.resolve().then(() => read({ agentId })).then(
      result => settle(result?.decisions ?? null),
      () => settle(null),
    );
    return () => { live = false; };
  }, [agentId, at, activityAt]);
  // The intro requires a successful empty read, not an unavailable history.
  if (!agentId || !reader) return null;
  return state?.agentId === agentId && state.at === at ? state.decisions : null;
}
