import { z } from "zod";
import { answerCardTime, answerMessageId } from "./answer-outcome";

export type AnswerFollowupKind = "note" | "change";

const questionIndex = z.string().regex(/^\d+$/);

/** The displayed change is independent of the original sent answer and its receipt. */
export const confirmedAnswerChangeSchema = z.object({
  text: z.string(),
  messageId: z.string(),
  confirmedAt: z.number().finite().optional(),
  deliverySeq: z.number().int().nonnegative().optional(),
  deliveryEpoch: z.string().min(1).optional(),
  /** Timeline position already read when this send left. Kept until its own row arrives. */
  claimSeq: z.number().int().nonnegative().optional(),
  claimEpoch: z.string().min(1).optional(),
  /** This device's monotonic order for the card. A higher order is a later local change. */
  changeOrder: z.number().int().nonnegative().optional(),
  choices: z.record(questionIndex, z.string()),
  multi: z.record(questionIndex, z.boolean()),
  customConfirmed: z.record(questionIndex, z.string()),
  notes: z.record(questionIndex, z.string()),
}).refine(({ messageId, text }) => {
  const followup = readAnswerFollowup(messageId, text);
  return followup?.kind === "change" && !!followup.body.trim();
});

export type ConfirmedAnswerChange = z.output<typeof confirmedAnswerChangeSchema>;

type OriginalAnswerIdentity = { text: string; sentAt: number; messageId?: string };

export function sameOriginalAnswer(a: OriginalAnswerIdentity | undefined, b: OriginalAnswerIdentity | undefined): boolean {
  return !!a && !!b && a.text === b.text && (a.messageId || b.messageId
    ? !!a.messageId && a.messageId === b.messageId : a.sentAt === b.sentAt);
}

/** A made-up "local" epoch is not a host timeline number and must not compete with one. */
export function hasHostDelivery(change: { deliveryEpoch?: string; deliverySeq?: number } | undefined): boolean {
  return !!change && change.deliveryEpoch !== undefined && change.deliveryEpoch !== "local"
    && typeof change.deliverySeq === "number" && Number.isFinite(change.deliverySeq);
}

/** This send already saw the numbered row: its baseline is that row or a later one. */
function claimedAfter(pending: ConfirmedAnswerChange, numbered: ConfirmedAnswerChange): boolean {
  return !hasHostDelivery(pending) && hasHostDelivery(numbered)
    && pending.claimEpoch === numbered.deliveryEpoch
    && typeof pending.claimSeq === "number"
    && typeof numbered.deliverySeq === "number"
    && pending.claimSeq >= numbered.deliverySeq;
}

/**
 * Local order first: the greater changeOrder is the later edit on this card.
 * Equal orders, or two old drafts that have none, fall through to the host sequence.
 * Both sides need the same epoch; the greater sequence wins and an equal sequence
 * stays saved. An unnumbered change wins over a numbered one only when its saved
 * baseline shows the send happened after that numbered row. Two unnumbered changes
 * use the same baseline: the higher floor is the later send. Otherwise the saved
 * change stays. Nothing is ordered by the clock.
 */
export function latestConfirmedAnswerChange(saved: ConfirmedAnswerChange | undefined, next: ConfirmedAnswerChange | undefined): ConfirmedAnswerChange | undefined {
  if (!saved || !next) return next ?? saved;
  const savedOrder = typeof saved.changeOrder === "number" ? saved.changeOrder : undefined;
  const nextOrder = typeof next.changeOrder === "number" ? next.changeOrder : undefined;
  if (savedOrder !== nextOrder && (savedOrder !== undefined || nextOrder !== undefined)) {
    return (nextOrder ?? -1) > (savedOrder ?? -1) ? next : saved;
  }
  const savedHas = hasHostDelivery(saved), nextHas = hasHostDelivery(next);
  if (savedHas !== nextHas) {
    const numbered = savedHas ? saved : next;
    const pending = savedHas ? next! : saved;
    return claimedAfter(pending, numbered) ? pending : numbered;
  }
  if (savedHas && nextHas) {
    if (saved.deliveryEpoch !== next.deliveryEpoch) return saved;
    if (next.deliverySeq! > saved.deliverySeq!) return next;
    return saved;
  }
  if (saved.claimEpoch && saved.claimEpoch === next.claimEpoch
    && typeof saved.claimSeq === "number" && typeof next.claimSeq === "number") {
    if (next.claimSeq > saved.claimSeq) return next;
  }
  return saved;
}

const prefixes = {
  en: { note: "Note: ", change: "Change to: " },
  "zh-CN": { note: "补充：", change: "改成：" },
  ja: { note: "補足：", change: "変更：" },
} as const;

export function formatAnswerFollowup(kind: AnswerFollowupKind, locale: string, body: string): string {
  const language = locale.toLowerCase().split(/[-_]/, 1)[0];
  return prefixes[language === "ja" ? "ja" : language === "zh" ? "zh-CN" : "en"][kind] + body;
}

export function answerFollowupId(kind: AnswerFollowupKind, at: number): string | undefined {
  return answerMessageId(at)?.replace("clear-chat-answer:", `clear-chat-${kind}:`);
}

/** Only a tagged change can bypass the ledger's ordinary reply lookback. */
export function readAnswerFollowup(id: string | null | undefined, text: string):
  { kind: AnswerFollowupKind; at: number; body: string } | null {
  if (!id) return null;
  const match = /^clear-chat-(note|change):/.exec(id);
  if (!match) return null;
  const kind = match[1] as AnswerFollowupKind;
  const at = answerCardTime("clear-chat-answer:" + id.slice(match[0].length));
  if (at === undefined) return null;
  for (const words of Object.values(prefixes)) {
    const prefix = words[kind];
    if (text.startsWith(prefix)) return { kind, at, body: text.slice(prefix.length) };
  }
  return null;
}
