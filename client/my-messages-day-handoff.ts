import { decisionLetterLabel } from "../shared/decision-ledger";
import { formatClock, localDateKey } from "../shared/local-day";
import type { UnansweredQuestionRow } from "../shared/unanswered-questions";
import { approvalWaitingLabel } from "./approval-actions";
import type { DecisionWeekDay } from "./my-messages-decision-week";
import type { UnansweredSnapshot } from "./my-messages-unanswered-feed";
import type { Translate } from "./translation";

function oneLine(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
}

/** Plain text from one loaded week day and the waiting list's current snapshot. */
export function formatTodayHandoff(
  day: DecisionWeekDay,
  questions: readonly UnansweredQuestionRow[],
  waiting: UnansweredSnapshot,
  t: Translate,
): string {
  const title = (name: string | null) => oneLine(name ?? "") || t("myMessages.screenUntitled");
  const decisions = day.decisions
    .filter(decision => localDateKey(decision.at) === day.day)
    .sort((left, right) => left.at - right.at)
    .map(decision => [
      formatClock(decision.at),
      title(decision.title),
      decisionLetterLabel(decision),
      oneLine(decision.optionText ?? ""),
    ].filter(Boolean).join(" — "));

  const stillWaiting = [
    ...questions.map(row => `${title(row.title)} — ${oneLine(row.firstQuestionTitle) || t("myMessages.unanswered.untitledQuestion")}`),
    ...(waiting.permissions ?? []).map(row => `${title(row.title)} — ${oneLine(approvalWaitingLabel(row, t))}`),
  ];
  const count = waiting.unchecked.length;
  if (count > 0) {
    stillWaiting.push(
      count === 1 ? t("myMessages.unanswered.incompleteOne") : t("myMessages.unanswered.incomplete", { count }),
      t("myMessages.unanswered.uncheckedPrefix") + waiting.unchecked.map(row => title(row.title)).join(t("myMessages.unanswered.uncheckedSeparator")),
    );
  } else if (waiting.directoryPartial) {
    stillWaiting.push(t("myMessages.unanswered.partial"));
  }
  if (waiting.stale) stillWaiting.push(t("myMessages.unanswered.stale"));
  if (waiting.status === "denied") stillWaiting.push(t("accessDenied.short"));
  if (waiting.status === "error") stillWaiting.push(t("myMessages.unanswered.failed"));
  if (waiting.status === "unsupported") stillWaiting.push(t("myMessages.handoff.waitingUnavailable"));

  return [
    t("myMessages.handoff.decided"),
    ...(decisions.length ? decisions : [t("myMessages.handoff.noDecisions")]),
    "",
    t("myMessages.handoff.waiting"),
    ...(stillWaiting.length ? stillWaiting : [t("myMessages.handoff.noWaiting")]),
  ].join("\n");
}
