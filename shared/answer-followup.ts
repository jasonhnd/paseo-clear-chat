import { answerCardTime, answerMessageId } from "./answer-outcome";

export type AnswerFollowupKind = "note" | "change";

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
