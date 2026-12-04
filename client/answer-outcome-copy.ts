import type { AnswerTurnOutcome } from "../shared/answer-outcome";
import { formatReceiptTime } from "./answer-receipt";

/** The button can be narrow. Its title and the receipt panel carry the full summary. */
export function answerOutcomeCopy(outcome: AnswerTurnOutcome, compact = false) {
  if (outcome.kind === "canceled") return ["answerCard.receiptCanceled"] as const;
  if (outcome.kind === "failed") {
    return outcome.error && !compact
      ? ["answerCard.receiptFailedWithError", { error: outcome.error }] as const
      : ["answerCard.receiptFailed"] as const;
  }
  const time = formatReceiptTime(outcome.at);
  if (compact) return ["answerCard.receiptDone", { time }] as const;
  if (outcome.files === undefined) {
    const counts = { time, commands: outcome.commands };
    if (!outcome.failed) return ["answerCard.receiptDoneCommandsOnly", counts] as const;
    return outcome.failed === outcome.failedCommands
      ? ["answerCard.receiptDoneCommandsOnlyFailed", { ...counts, failed: outcome.failed }] as const
      : ["answerCard.receiptDoneCommandsOnlyToolsFailed", { ...counts, failed: outcome.failed }] as const;
  }
  const counts = { time, files: outcome.files, commands: outcome.commands };
  if (!outcome.failed) return ["answerCard.receiptDoneCounts", counts] as const;
  return outcome.failed === outcome.failedCommands
    ? ["answerCard.receiptDoneCommandsFailed", { ...counts, failed: outcome.failed }] as const
    : ["answerCard.receiptDoneToolsFailed", { ...counts, failed: outcome.failed }] as const;
}
