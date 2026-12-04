import type { DecisionRecord } from "../shared/decision-ledger";

export interface DecisionLedgerArchive {
  readDecisions(): Promise<{ decisions: DecisionRecord[]; cacheError: boolean }>;
  readonly decisionRevision: number;
}

interface LedgerSnapshot {
  rows: readonly DecisionRecord[];
  cacheError: boolean;
}

interface LedgerRead {
  revision: number;
  promise: Promise<LedgerSnapshot>;
}

const reads = new WeakMap<DecisionLedgerArchive, LedgerRead>();

/** Share one read across the card's ledger lookups and retry incomplete reads on the next open. */
export function readDecisionLedger(archive: DecisionLedgerArchive): Promise<LedgerSnapshot> {
  const revision = archive.decisionRevision;
  const cached = reads.get(archive);
  if (cached?.revision === revision) return cached.promise;

  const release = () => {
    if (reads.get(archive)?.promise === promise) reads.delete(archive);
  };
  const promise = Promise.resolve().then(() => archive.readDecisions()).then(
    read => {
      if (read.cacheError) release();
      return { rows: read.decisions, cacheError: read.cacheError };
    },
    error => {
      release();
      throw error;
    },
  );
  reads.set(archive, { revision, promise });
  return promise;
}
