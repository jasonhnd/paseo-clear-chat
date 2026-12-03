import type { DecisionRecord } from "../shared/decision-ledger";
import {
  decisionRecallRpc,
  findPreviousDecision,
  RECALL_WINDOW_MS,
  type DecisionRecallInput,
  type DecisionRecallMatch,
  type DecisionRecallResult,
} from "../shared/decision-recall";
import type { PluginServerContext } from "@getpaseo/plugin/server";

/**
 * The daemon side of the "last time" hint.
 *
 * The decision ledger is a set of month files (`decisions-YYYY-MM.json`); reading and parsing
 * all of them per card open would cost more than the hint is worth. This module keeps one
 * in-memory copy of the stored decisions and a per-project index, both keyed by the archive's
 * `decisionRevision`: a merge that wrote anything bumps the revision, the next card open
 * re-reads once, and every other card open in between answers from memory. A read failure
 * answers `{ matches: [] }`; the card then shows nothing, which is the documented fallback,
 * and the RPC itself still succeeds.
 */

export interface DecisionRecallArchive {
  readDecisions(): Promise<{ decisions: DecisionRecord[]; cacheError: boolean }>;
  readonly decisionRevision: number;
}

export interface DecisionRecallOptions {
  archive: DecisionRecallArchive;
  /** Injected clock, so tests can pin "90 days" without waiting. */
  now?: () => number;
  /** How far back an answer counts; 90 days unless a test asks for another span. */
  windowMs?: number;
  log?: (message: string, error?: unknown) => void;
}

interface LedgerCopy {
  revision: number;
  rows: DecisionRecord[];
  cacheError: boolean;
}

/** The project's matchable rows, newest first. Records without a project never enter. */
export function buildProjectIndex(
  rows: readonly DecisionRecord[],
): Map<string, DecisionRecord[]> {
  const byProject = new Map<string, DecisionRecord[]>();
  const matchable = rows
    .filter(row => !row.unmatched && !!row.project && !!row.cardQuestion && !!row.optionText)
    .sort((left, right) => right.at - left.at);
  for (const row of matchable) {
    const project = row.project!;
    const list = byProject.get(project);
    if (list) list.push(row);
    else byProject.set(project, [row]);
  }
  return byProject;
}

/**
 * Every question's previous decision in one pass over one project's rows. Kept pure and
 * exported so the matching rules can be tested without a daemon or a disk.
 */
export function recallMatches(
  byProject: ReadonlyMap<string, readonly DecisionRecord[]>,
  input: DecisionRecallInput,
  window: { now: number; windowMs?: number; project: string },
): DecisionRecallMatch[] {
  const rows = byProject.get(window.project) ?? [];
  const matches: DecisionRecallMatch[] = [];
  for (const [questionIndex, question] of input.questions.entries()) {
    const row = findPreviousDecision(rows, {
      project: window.project,
      agentId: input.agentId,
      at: input.at,
      question,
    }, { now: window.now, windowMs: window.windowMs });
    if (!row || !row.cardQuestion || !row.optionText) continue;
    matches.push({
      questionIndex,
      at: row.at,
      agentId: row.agentId,
      title: row.title,
      letter: row.letter,
      ...(row.letters ? { letters: row.letters } : {}),
      optionText: row.optionText,
      questionText: row.cardQuestion.text,
      options: row.cardQuestion.options.map(option => ({ letter: option.letter, text: option.text })),
      note: row.note,
    });
  }
  return matches;
}

export function createDecisionRecall(options: DecisionRecallOptions) {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string, error?: unknown) => {
    try {
      console.warn(`[clear-chat] ${message}`, error ?? "");
    } catch {
      // Logging must never take the plugin down.
    }
  });
  let copy: LedgerCopy | null = null;
  let loading: { revision: number; promise: Promise<LedgerCopy> } | null = null;
  let index: { revision: number; byProject: Map<string, DecisionRecord[]> } | null = null;

  async function ledger(): Promise<LedgerCopy> {
    const revision = options.archive.decisionRevision;
    if (copy && copy.revision === revision) return copy;
    if (loading && loading.revision === revision) return loading.promise;
    const promise = options.archive.readDecisions().then(
      (read): LedgerCopy => ({ revision, rows: read.decisions ?? [], cacheError: read.cacheError === true }),
      (error): LedgerCopy => {
        log("could not read the decision ledger for the last-time hint", error);
        return { revision, rows: [], cacheError: true };
      },
    );
    loading = { revision, promise };
    const settled = await promise;
    if (loading?.promise === promise) loading = null;
    // A failed read is not remembered: the next card open tries again instead of keeping the
    // hint off for the rest of the session. A successful copy is kept until a decision write.
    if (!settled.cacheError) copy = settled;
    return settled;
  }

  return async function handle(input: DecisionRecallInput): Promise<DecisionRecallResult> {
    try {
      const store = await ledger();
      if (store.cacheError) return { matches: [] };
      const revision = store.revision;
      if (!index || index.revision !== revision) {
        index = { revision, byProject: buildProjectIndex(store.rows) };
      }
      return {
        matches: recallMatches(index.byProject, input, {
          now: now(),
          windowMs: options.windowMs ?? RECALL_WINDOW_MS,
          project: input.project,
        }),
      };
    } catch (error) {
      log("the last-time hint failed", error);
      return { matches: [] };
    }
  };
}

/**
 * Register `decisions.recall`. Additive: a host that refuses it loses only the hint line, and
 * the calendar, search, unanswered block and settings keep working.
 */
export function registerDecisionRecall(
  server: Pick<PluginServerContext, "handle"> | null | undefined,
  options: DecisionRecallOptions,
): boolean {
  if (!server || typeof server.handle !== "function") return false;
  try {
    const handle = createDecisionRecall(options);
    server.handle(decisionRecallRpc, input => handle(input));
    return true;
  } catch {
    return false;
  }
}

