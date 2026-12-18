/**
 * Block-level Markdown the card draws for a question stem: GFM tables, ATX headings and
 * bullet/ordered list items. Presentation only: recognition, answers, decisions and the
 * copied question text keep reading the parser's original display parts, and the inline
 * reader in `card-markdown.ts` is unchanged.
 */

export type CardTableAlign = "left" | "center" | "right" | null;

export interface CardTable {
  header: string[];
  alignments: CardTableAlign[];
  rows: string[][];
}

export type CardTextBlock =
  | { kind: "text"; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list-item"; ordered: boolean; depth: number; number: number | null; text: string };

const PIPE_DELIMITER = /^:?-+:?$/;
const HEADING_LINE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const UNORDERED_LINE = /^([ \t]*)([-*+])[ \t]+(.*)$/;
const ORDERED_LINE = /^([ \t]*)(\d{1,9})(?:([.)])[ \t]+|([、])[ \t]*)(.*)$/;

/**
 * Split one pipe row into trimmed cells. A pipe inside an inline code span or written as
 * `\|` is cell content, not a column boundary; one outer pipe on each side is optional.
 */
export function splitTableRow(line: string): string[] | null {
  const value = line.trim();
  if (!value.includes("|")) return null;
  const cells: string[] = [];
  let cell = "";
  let ticks = 0;
  let sawPipe = false;
  let endedOnPipe = false;
  let i = value.startsWith("|") ? 1 : 0;
  if (i === 1) { sawPipe = true; endedOnPipe = true; }
  for (; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === "\\" && ticks === 0 && value[i + 1] === "|") {
      cell += "|";
      i += 1;
      endedOnPipe = false;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (value[i + run] === "`") run += 1;
      if (ticks === 0) ticks = run;
      else if (ticks === run) ticks = 0;
      cell += "`".repeat(run);
      i += run - 1;
      endedOnPipe = false;
      continue;
    }
    if (ch === "|" && ticks === 0) {
      cells.push(cell);
      cell = "";
      sawPipe = true;
      endedOnPipe = true;
      continue;
    }
    cell += ch;
    endedOnPipe = false;
  }
  if (!sawPipe) return null;
  if (!endedOnPipe) cells.push(cell);
  return cells.map(part => part.trim());
}

function delimiterAlignments(cells: readonly string[]): CardTableAlign[] | null {
  if (!cells.length || !cells.every(cell => PIPE_DELIMITER.test(cell))) return null;
  return cells.map(cell => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : null;
  });
}

/**
 * Read a GFM table: a header row, a delimiter row whose cell count matches the header, and
 * zero or more body rows. Returns null for anything else, so a bare run of pipe rows keeps
 * the existing literal block.
 */
export function parseCardTable(text: string): CardTable | null {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length < 2) return null;
  const header = splitTableRow(lines[0]!);
  const delimiter = splitTableRow(lines[1]!);
  if (!header || !delimiter || !header.length || header.length !== delimiter.length) return null;
  const alignments = delimiterAlignments(delimiter);
  if (!alignments) return null;
  const rows: string[][] = [];
  for (const line of lines.slice(2)) {
    if (!line.trim()) continue;
    const cells = splitTableRow(line);
    if (!cells) return null;
    rows.push(Array.from({ length: header.length }, (_, column) => cells[column] ?? ""));
  }
  return { header, alignments, rows };
}

function headingContent(value: string): string {
  return value.replace(/[ \t]+#+[ \t]*$/, "").trim();
}

function listItem(line: string): { ordered: boolean; depth: number; number: number | null; text: string } | null {
  const indent = (value: string) => Math.min(4, Math.floor(value.replace(/\t/g, "  ").length / 2));
  const unordered = UNORDERED_LINE.exec(line);
  if (unordered) {
    const text = unordered[3]!.trim();
    if (!text) return null;
    return { ordered: false, depth: indent(unordered[1]!), number: null, text };
  }
  const ordered = ORDERED_LINE.exec(line);
  if (ordered) {
    const text = ordered[5]!.trim();
    if (!text) return null;
    const number = Number(ordered[2]);
    if (!Number.isSafeInteger(number) || number <= 0) return null;
    return { ordered: true, depth: indent(ordered[1]!), number, text };
  }
  return null;
}

/**
 * Split a stem text block into prose, headings (`#`–`######`) and list items. With no
 * heading or list line the whole text stays one prose block, so the card's existing inline
 * drawing and its callers keep the exact same parts.
 */
export function cardTextBlocks(text: string): CardTextBlock[] {
  const blocks: CardTextBlock[] = [];
  let prose: string[] = [];
  const flush = () => {
    if (!prose.length) return;
    while (prose.length && !prose[prose.length - 1]!.trim()) prose.pop();
    const value = prose.join("\n");
    prose = [];
    if (value.trim()) blocks.push({ kind: "text", text: value });
  };
  for (const line of text.split(/\r\n|\r|\n/)) {
    const heading = HEADING_LINE.exec(line);
    if (heading) {
      const content = headingContent(heading[2] ?? "");
      if (content) {
        flush();
        blocks.push({ kind: "heading", level: heading[1]!.length, text: content });
        continue;
      }
    }
    const item = listItem(line);
    if (item) {
      flush();
      blocks.push({ kind: "list-item", ...item });
      continue;
    }
    prose.push(line);
  }
  flush();
  return blocks;
}
