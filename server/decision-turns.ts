import type { PluginHookEvents } from "@getpaseo/plugin/server";
import type { AnswerTurnOutcome, DecisionOutcome } from "../shared/answer-outcome";

type TurnStarted = PluginHookEvents["agent.turn.before"];
type TurnEnded = PluginHookEvents["agent.turn.after"];
type TerminalFact = Pick<AnswerTurnOutcome, "turnId" | "kind" | "at">;
const MAX_TURNS = 1024;
const turnKey = (agentId: string, turnId: string) => `${agentId}\u0000${turnId}`;

/** Keep only lifecycle facts here. The existing ledger scan pairs them with the turn opener. */
export function createDecisionTurns() {
  const active = new Map<string, string>();
  const ended = new Map<string, { fact: TerminalFact; order: number }>();
  let order = 0;
  return {
    start(event: TurnStarted) {
      const { agent, turnId } = event ?? {};
      if (!agent?.id || agent.background || agent.parentAgentId || !turnId) return;
      if (ended.has(turnKey(agent.id, turnId))) return;
      active.delete(agent.id);
      active.set(agent.id, turnId);
      if (active.size > MAX_TURNS) active.delete(active.keys().next().value!);
    },
    end(event: TurnEnded) {
      const { agent, turnId, outcome } = event ?? {};
      if (!agent?.id || agent.background || agent.parentAgentId || !turnId || !outcome) return;
      if (active.get(agent.id) === turnId) active.delete(agent.id);
      const key = turnKey(agent.id, turnId);
      if (ended.has(key)) return;
      ended.set(key, { fact: { turnId, kind: outcome.kind, at: Date.now() }, order: ++order });
      if (ended.size > MAX_TURNS) ended.delete(ended.keys().next().value!);
    },
    isActive(agentId: string, turnId: string) { return active.get(agentId) === turnId; },
    terminalSnapshot() {
      // A terminal event during a timeline fetch cannot certify that the fetched tools were final.
      const cutoff = order;
      return (agentId: string, turnId: string): TerminalFact | undefined => {
        const entry = ended.get(turnKey(agentId, turnId));
        return entry && entry.order <= cutoff ? entry.fact : undefined;
      };
    },
    clear() { active.clear(); ended.clear(); },
  };
}

export type DecisionTurns = ReturnType<typeof createDecisionTurns>;

export function decisionOutcomeFor(
  row: { agentId: string; turnId?: string; outcome?: AnswerTurnOutcome }, turns?: DecisionTurns,
): DecisionOutcome | undefined {
  if (row.outcome) return row.outcome;
  if (row.turnId && turns?.isActive(row.agentId, row.turnId)) return { kind: "inProgress" };
  return undefined;
}
