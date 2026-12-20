/**
 * The archive warning's shared rules: one sentence per workspace, in the interface language.
 * A scan that did not finish never claims an exact count: it reports "at least" the rows it
 * found and names the conversations or directory listing it could not check. The host shows
 * the message as written and only reports it; archiving still proceeds when the person forces it.
 */

export const ARCHIVE_WARNING_CODE = "clear-chat.unanswered";

export function countUnansweredInWorkspace(
  rows: readonly { workspaceId?: string | null }[],
  workspaceId: string,
): number {
  return rows.filter(row => row.workspaceId === workspaceId).length;
}

export function countUncheckedInWorkspace(
  unchecked: readonly { workspaceId?: string | null }[],
  workspaceId: string,
): number {
  return unchecked.filter(row => row.workspaceId === workspaceId).length;
}

export interface ArchiveWarningScanProgress {
  /** Conversations in this workspace the scan could not check. */
  unchecked?: number;
  /** The directory listing stopped early, so the candidate list may be short. */
  directoryPartial?: boolean;
}

function archiveWarningDetail(
  language: "en" | "zh-CN" | "ja",
  unchecked: number,
  directoryPartial: boolean,
): string {
  if (language === "zh-CN") {
    const parts: string[] = [];
    if (unchecked > 0) parts.push(`还有 ${unchecked} 个对话没查完`);
    if (directoryPartial) parts.push("对话目录没列全");
    return parts.length > 0 ? `（${parts.join("，")}）` : "";
  }
  if (language === "ja") {
    const parts: string[] = [];
    if (unchecked > 0) parts.push(`まだ ${unchecked} 件の会話を確認できていません`);
    if (directoryPartial) parts.push("会話一覧が不完全です");
    return parts.length > 0 ? `（${parts.join("、")}）` : "";
  }
  const parts: string[] = [];
  if (unchecked > 0) {
    parts.push(`${unchecked} conversation${unchecked === 1 ? "" : "s"} ${unchecked === 1 ? "was" : "were"} not checked`);
  }
  if (directoryPartial) parts.push("the conversation list was incomplete");
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

export function archiveWarningMessage(
  language: "en" | "zh-CN" | "ja",
  count: number,
  progress?: ArchiveWarningScanProgress,
): string {
  const unchecked = progress?.unchecked ?? 0;
  const directoryPartial = progress?.directoryPartial === true;
  const incomplete = unchecked > 0 || directoryPartial;
  const detail = incomplete ? archiveWarningDetail(language, unchecked, directoryPartial) : "";
  if (language === "zh-CN") {
    if (!incomplete) return `这个工作区还有 ${count} 道题没答。`;
    if (count === 0) return `这个工作区可能还有题没答${detail}。`;
    return `这个工作区至少 ${count} 道题没答${detail}。`;
  }
  if (language === "ja") {
    if (!incomplete) return `このワークスペースにはまだ ${count} 件の未回答の質問があります。`;
    if (count === 0) return `このワークスペースにはまだ未回答の質問があるかもしれません${detail}。`;
    return `このワークスペースには少なくとも ${count} 件の未回答の質問があります${detail}。`;
  }
  if (!incomplete) {
    return count === 1
      ? "1 question in this workspace is still unanswered."
      : `${count} questions in this workspace are still unanswered.`;
  }
  if (count === 0) return `This workspace may still have unanswered questions${detail}.`;
  return count === 1
    ? `At least 1 question in this workspace is still unanswered${detail}.`
    : `At least ${count} questions in this workspace are still unanswered${detail}.`;
}
