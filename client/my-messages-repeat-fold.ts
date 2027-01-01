import { readAnswerHeader } from "../shared/answer-text";
import { isEmptyMessageText } from "../shared/user-message-kind";
import type { MyMessagesScreenRow } from "./my-messages-screen-feed";

/** One row shown on its own, exactly as the day's list already shows it. */
export interface MyMessagesSingleRowItem {
  kind: "single";
  key: string;
  row: MyMessagesScreenRow;
}

/** The same words sent more than once on one day, folded to one line. */
export interface MyMessagesRepeatedItem {
  kind: "repeat";
  key: string;
  /** The words after trimming leading and trailing whitespace; the grouping key. */
  text: string;
  /** The most recent occurrence: its time places the folded line and labels it. */
  latest: MyMessagesScreenRow;
  /** Every occurrence, in the order the day's list supplied them. */
  rows: readonly MyMessagesScreenRow[];
  count: number;
  /** How many different conversations sent these words. */
  conversations: number;
}

export type MyMessagesDisplayItem = MyMessagesSingleRowItem | MyMessagesRepeatedItem;

/** A row's identity across the day's list; also the folded line's stable key. */
export function myMessagesRowKey(row: MyMessagesScreenRow): string {
  return `${row.agentId}:${row.at}:${row.seq}`;
}

function keysWithOccurrences(base: readonly string[]): string[] {
  const seen = new Map<string, number>();
  const keys: string[] = new Array(base.length);
  for (let index = base.length - 1; index >= 0; index -= 1) {
    const identity = base[index]!;
    const count = seen.get(identity) ?? 0;
    seen.set(identity, count + 1);
    keys[index] = count === 0 ? identity : `${identity}#${count}`;
  }
  return keys;
}

/**
 * Stable keys for a day's displayed items. A single row uses its identity and a folded
 * group uses its own key; only when the same identity appears more than once does an
 * occurrence suffix appear, counted from the oldest end. Inserting a newer row above the
 * list therefore leaves every older key unchanged, so the list is not redrawn.
 */
export function myMessagesDisplayKeys(items: readonly MyMessagesDisplayItem[]): string[] {
  return keysWithOccurrences(items.map(item => (item.kind === "repeat" ? item.key : myMessagesRowKey(item.row))));
}

/** The same rule for the rows inside one expanded folded group. */
export function myMessagesRowKeys(rows: readonly MyMessagesScreenRow[]): string[] {
  return keysWithOccurrences(rows.map(myMessagesRowKey));
}

function keyOfText(text: string): string {
  return `repeat:${text}`;
}

// The shared written-answer block marker (CUSTOM_BLOCK_LINE in shared/answer-text.ts),
// narrowed to a marker that ends its line: the answer formatters always write the token,
// a full-width colon and then a line break at once. A colon in ordinary prose does not
// start a block.
const CUSTOM_BLOCK_LINE_SHAPE = /(^|\n\n)([A-ZＡ-Ｚ]?[0-9０-９]*[A-ZＡ-Ｚ])(\\*)：\n/;

/**
 * True when the whole message is answer text (`1A`, `1A 2B`, `1A,C`, `2C (note)`), read
 * through the shared whole-message answer grammar, or when it opens a written-answer
 * block: an answer token, a full-width colon, and a line break right after it. Such a
 * message is never folded: the answer-card fold owns it, and a day whose ledger is not
 * finished yet still must not merge two different questions that happen to answer with
 * the same letter. Reading the whole message, not just a token inside it, keeps ordinary
 * remarks like `buy 3C parts` or `do 1A first` foldable.
 */
export function isAnswerShapedText(text: string): boolean {
  return readAnswerHeader(text) !== null
    || readAnswerHeader(text.normalize("NFKC")) !== null
    || CUSTOM_BLOCK_LINE_SHAPE.test(text);
}

/**
 * Turn one day's rows into the lines the screen draws.
 *
 * Two rows fold together when their text matches after trimming leading and trailing
 * whitespace; case and character width are kept as typed. Rows that are empty or carry
 * only images, and rows the caller marks as excluded (answer-card sends), never fold.
 * Words sent once stay a plain row. A folded item sits where its most recent occurrence
 * sits in the list, so the newest time leads; its key depends on the words, not on the
 * anchor row, so a new occurrence does not remount an open group.
 */
export function foldRepeatedMessages(
  rows: readonly MyMessagesScreenRow[],
  options: { isExcluded?: (row: MyMessagesScreenRow) => boolean } = {},
): MyMessagesDisplayItem[] {
  const indexOfRow = new Map<MyMessagesScreenRow, number>();
  for (const [index, row] of rows.entries()) {
    if (!indexOfRow.has(row)) indexOfRow.set(row, index);
  }
  const groups = new Map<string, MyMessagesScreenRow[]>();
  for (const row of rows) {
    if (options.isExcluded?.(row) === true) continue;
    if (isEmptyMessageText(row.text)) continue;
    if (isAnswerShapedText(row.text.trim())) continue;
    const text = row.text.trim();
    const group = groups.get(text);
    if (group) group.push(row);
    else groups.set(text, [row]);
  }
  const placed = new Set<MyMessagesScreenRow>();
  const entries: Array<{ anchor: number; item: MyMessagesDisplayItem }> = [];
  for (const [text, group] of groups) {
    if (group.length < 2) continue;
    let latest = group[0]!;
    for (const row of group) {
      if (row.at > latest.at || (row.at === latest.at && row.seq > latest.seq)) latest = row;
    }
    const conversations = new Set(group.map(row => row.agentId)).size;
    entries.push({
      anchor: indexOfRow.get(latest) ?? 0,
      item: {
        kind: "repeat", key: keyOfText(text), text, latest,
        rows: group, count: group.length, conversations,
      },
    });
    for (const row of group) placed.add(row);
  }
  for (const [index, row] of rows.entries()) {
    if (placed.has(row)) continue;
    entries.push({
      anchor: index,
      item: { kind: "single", key: myMessagesRowKey(row), row },
    });
  }
  entries.sort((left, right) => left.anchor - right.anchor);
  return entries.map(entry => entry.item);
}
