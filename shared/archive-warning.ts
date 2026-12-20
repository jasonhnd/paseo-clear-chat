/**
 * The archive warning's shared rules: one sentence per workspace, in the interface language.
 * The host shows the message as written and only reports it; archiving still proceeds when
 * the person forces it.
 */

export const ARCHIVE_WARNING_CODE = "clear-chat.unanswered";

export function countUnansweredInWorkspace(
  rows: readonly { workspaceId?: string | null }[],
  workspaceId: string,
): number {
  return rows.filter(row => row.workspaceId === workspaceId).length;
}

export function archiveWarningMessage(language: "en" | "zh-CN" | "ja", count: number): string {
  if (language === "zh-CN") return `这个工作区还有 ${count} 道题没答。`;
  if (language === "ja") return `このワークスペースにはまだ ${count} 件の未回答の質問があります。`;
  return count === 1
    ? "1 question in this workspace is still unanswered."
    : `${count} questions in this workspace are still unanswered.`;
}
