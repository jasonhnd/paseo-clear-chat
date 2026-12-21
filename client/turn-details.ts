import type { CardTurnContext, TurnFileDetail } from "./answer-context";
import type { TurnTps } from "./turn-tps";
import { sanitizeCommandText } from "./command-sanitize";

export { sanitizeCommandText };

/**
 * Facts for the "This turn" panel. Everything here is derived while the timeline page is
 * scanned, so the stored context never keeps a diff body or a command output.
 *
 * 1. `countDiffLines` counts only the `+` / `-` lines inside hunks. A `---` / `+++` file
 *    header outside a hunk is skipped; inside a hunk a line that starts with those three
 *    characters is ordinary content, because the marker is the first character only.
 *    A diff the host cut is reported as unknown (`null`) instead of a lower bound that
 *    would read as the true count.
 * 2. `displayTurnPath` keeps a relative path. A home-absolute path loses its home prefix
 *    (`/Users/<name>/`, `/home/<name>/`, `~/`), so a local user name never reaches the card
 *    or its copy; any other absolute path keeps its last two segments. A long path is cut
 *    from the front so the file name stays visible.
 * 3. `truncateCommandLine` keeps the first line only, cuts it to 120 code points and masks
 *    it first. The command-mask rules live in `client/command-sanitize.ts`; the panel and
 *    the copy summary both read that one result.
 */

export const TURN_PATH_MAX_CHARS = 80;
export const TURN_COMMAND_MAX_CHARS = 120;

export interface DiffCounts {
  added: number;
  deleted: number;
}

export function countDiffLines(unifiedDiff: string | null | undefined): DiffCounts | null {
  if (typeof unifiedDiff !== "string") return null;
  // The host may cut a diff; counting the remainder would present a lower bound as exact.
  if (/diff truncated/i.test(unifiedDiff)) return null;
  let added = 0;
  let deleted = 0;
  let inHunk = false;
  let sawHunk = false;
  for (const line of unifiedDiff.split(/\r?\n/)) {
    // A new file section cannot be hunk content: an added line carrying this text starts
    // with `+`, and a context line starts with a space.
    if (line.startsWith("diff --git ")) { inHunk = false; continue; }
    if (line.startsWith("@@")) { inHunk = true; sawHunk = true; continue; }
    if (!inHunk) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) deleted += 1;
  }
  // Without a hunk there is no patch body to count; headers alone prove nothing.
  if (!sawHunk) return null;
  return { added, deleted };
}

export function displayTurnPath(filePath: string, maxChars: number = TURN_PATH_MAX_CHARS): string {
  let path = filePath.trim().replace(/\\/g, "/");
  if (!path) return "";
  if (path.startsWith("~/")) {
    path = path.slice(2);
  } else {
    // A home-absolute path names the local user in its prefix; drop that prefix entirely
    // so no user name can reach the card. Other absolute paths keep their last two segments.
    const home = path.match(/^(?:\/Users|\/home|[A-Za-z]:\/Users)\/[^/]+\/(.*)$/);
    if (home) path = home[1] ?? "";
    else if (path.startsWith("/") || /^[A-Za-z]:\//.test(path)) {
      const segments = path.split("/").filter(segment => segment.length > 0 && !/^[A-Za-z]:$/.test(segment));
      path = segments.slice(-2).join("/");
    }
  }
  const points = Array.from(path);
  if (points.length <= maxChars) return path;
  return `…${points.slice(points.length - maxChars + 1).join("")}`;
}

/** The first non-blank line of a command, masked and cut to `maxChars` code points. */
export function truncateCommandLine(command: string, maxChars: number = TURN_COMMAND_MAX_CHARS): string | null {
  const first = command.split(/\r?\n/).map(line => line.trim()).find(line => line.length > 0) ?? null;
  if (first === null) return null;
  const masked = sanitizeCommandText(first);
  const points = Array.from(masked);
  if (points.length <= maxChars) return masked;
  return `${points.slice(0, maxChars - 1).join("").trimEnd()}…`;
}

/** `+n −m` when the diff proved both counts; `null` makes the row show the path only. */
export function turnFileCounts(file: Pick<TurnFileDetail, "added" | "deleted">): string | null {
  if (file.added === null || file.deleted === null) return null;
  return `+${file.added} −${file.deleted}`;
}

export interface TurnSummaryCopy {
  title: string;
  filesHeading: string;
  readFiles: string;
  moreFiles: string;
  commandsHeading: string;
  moreCommands: string;
  exit: (code: number | null) => string;
  plan: (text: string) => string;
  tps?: (reading: TurnTps) => string;
}

/**
 * The exact lines the panel shows, with no diff body and no command output.
 * The reading comes from its own table, so a tps-only turn (no context block) still
 * copies a summary; a null context skips the file and command sections.
 */
export function turnDetailsSummary(context: CardTurnContext | null, copy: TurnSummaryCopy, tps?: TurnTps | null): string {
  const lines: string[] = [copy.title];
  if (tps && copy.tps) lines.push(copy.tps(tps));
  if (!context) return lines.join("\n");
  if (context.fileDetails.length > 0) {
    lines.push(copy.filesHeading);
    for (const file of context.fileDetails) {
      const counts = turnFileCounts(file);
      lines.push(counts ? `${file.path} ${counts}` : file.path);
    }
  }
  if (context.moreFiles > 0) lines.push(copy.moreFiles);
  if (context.readFiles > 0) lines.push(copy.readFiles);
  if (context.commands.length > 0) {
    lines.push(copy.commandsHeading);
    for (const command of context.commands) lines.push(`${command.command} · ${copy.exit(command.exitCode)}`);
  }
  if (context.moreCommands > 0) lines.push(copy.moreCommands);
  if (context.plan) lines.push(copy.plan(context.plan));
  return lines.join("\n");
}
