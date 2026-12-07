import type { CardTurnContext, TurnFileDetail } from "./answer-context";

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
 * 3. `truncateCommandLine` keeps the first line only, cuts it to 120 code points and
 *    masks it first (see `sanitizeCommandText`).
 *
 * Commands are tokenized by whitespace and `;` `&` `|`, and each word is masked
 * independently, so a chain such as `PATH=/usr/bin;TOKEN=abc` masks `TOKEN` rather than
 * swallowing it as `PATH`'s value. The mask rules are:
 *
 * 1. `NAME=value` masks the value when any `_`/`-` segment of NAME (case-insensitive)
 *    equals KEY, APIKEY, TOKEN, SECRET, PASSWORD, PASSWD, PASS, PASSPHRASE, AUTH,
 *    CREDENTIAL or CREDENTIALS. Whole segments only, so PASSAGE and AUTHOR stay.
 * 2. `--token value` and `--token=value` mask the value only for the exact flag names
 *    token, password, passwd, pass, passphrase, api-key, apikey, secret, auth-token,
 *    access-token and client-secret (case-insensitive); --pass-through and --author
 *    stay. A space-form value starting with `--` is another flag, not a value.
 * 3. `Name: value` masks the value when Name's segments hit rule 1 or Name is
 *    Authorization; JSON `"name": "value"` uses the same rule. A Bearer or Basic word
 *    always has the word after it masked.
 * 4. A home-absolute path (`/Users/<name>/`, `/home/<name>/`, `X:\Users\<name>\`,
 *    `X:/Users/<name>/`; Users is case-insensitive) becomes `~/` only at the start of a
 *    word or right after `=` or a quote, so a URL's `/home/` is left alone.
 *
 * Each pattern is a simple repetition or alternation, never a nested quantifier.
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

/**
 * Masks one command line before it can reach the panel or the copy summary. The rules
 * live in the module header comment; this block is only the implementation.
 */
const SECRET_NAME_SEGMENTS = new Set([
  "KEY", "APIKEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "PASS", "PASSPHRASE",
  "AUTH", "CREDENTIAL", "CREDENTIALS",
]);
const SECRET_HEADER_SEGMENTS = new Set([...SECRET_NAME_SEGMENTS, "AUTHORIZATION"]);
const SECRET_FLAGS = new Set([
  "token", "password", "passwd", "pass", "passphrase", "api-key", "apikey", "secret",
  "auth-token", "access-token", "client-secret",
]);
const COMMAND_SEPARATOR = /^[\s;&|]+$/u;
const HOME_PATH = /(^|[\s="'])((?:[A-Za-z]:[\\/]users[\\/]|\/(?:users|home)\/)[^\\/\s;&|]+[\\/]?)/gi;
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_-]*)=([\s\S]*)$/u;
const FLAG_EQUALS = /^--([A-Za-z0-9_-]+)=([\s\S]*)$/u;
const FLAG_WORD = /^--([A-Za-z0-9_-]+)$/u;
const BEARER_WORD = /^(?:bearer|basic)$/iu;
const TRAILING_CLOSERS = /["'}\]]+$/u;

/** Splits by whitespace and `;` `&` `|`, keeping quoted runs together and the separators. */
function tokenizeCommand(text: string): string[] {
  const tokens: string[] = [];
  let word = "";
  let separator = "";
  let quote: string | null = null;
  const flushWord = () => { if (word) { tokens.push(word); word = ""; } };
  const flushSeparator = () => { if (separator) { tokens.push(separator); separator = ""; } };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote !== null) {
      word += char;
      if (char === "\\" && index + 1 < text.length) {
        word += text[index + 1];
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'") {
      flushSeparator();
      quote = char;
      word += char;
      continue;
    }
    if (COMMAND_SEPARATOR.test(char)) {
      flushWord();
      separator += char;
      continue;
    }
    flushSeparator();
    word += char;
  }
  flushWord();
  flushSeparator();
  return tokens;
}

function nextValueIndex(tokens: readonly string[], index: number): number | null {
  for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
    const token = tokens[cursor]!;
    if (/^\s+$/u.test(token)) continue;
    if (COMMAND_SEPARATOR.test(token)) return null;
    return cursor;
  }
  return null;
}

function nameSegments(name: string): string[] {
  return name.toUpperCase().split(/[-_]+/u).filter(segment => segment.length > 0);
}

function isSecretName(name: string): boolean {
  return nameSegments(name).some(segment => SECRET_NAME_SEGMENTS.has(segment));
}

function isSecretHeaderName(name: string): boolean {
  return nameSegments(name).some(segment => SECRET_HEADER_SEGMENTS.has(segment));
}

function stripQuotes(text: string): string {
  let value = text;
  while (value.length >= 2) {
    const pair = (value[0] === "\"" && value.endsWith("\"")) || (value[0] === "'" && value.endsWith("'"));
    if (!pair) break;
    value = value.slice(1, -1);
  }
  return value;
}

function isBearerWord(word: string): boolean {
  return BEARER_WORD.test(stripQuotes(word));
}

/** Masks one value token, keeping a matching or enclosing quote and a trailing closer. */
function maskValueToken(token: string): string {
  if (!token) return token;
  const quote = token[0] === "\"" || token[0] === "'" ? token[0] : "";
  if (quote) {
    for (let index = 1; index < token.length; index += 1) {
      const char = token[index]!;
      if (char === "\\") { index += 1; continue; }
      if (char === quote) return `${quote}***${quote}${token.slice(index + 1)}`;
    }
    return `${quote}***`;
  }
  const trailing = TRAILING_CLOSERS.exec(token)?.[0] ?? "";
  return trailing ? `***${trailing}` : "***";
}

/** Masks the part after `Name:`; keeps leading space and any closing quote/brace. */
function maskHeaderValue(value: string): string {
  const leading = /^\s*/u.exec(value)?.[0] ?? "";
  const rest = value.slice(leading.length);
  if (!rest) return value;
  if (rest.startsWith("\"") || rest.startsWith("'")) {
    const quote = rest[0]!;
    for (let index = 1; index < rest.length; index += 1) {
      const char = rest[index]!;
      if (char === "\\") { index += 1; continue; }
      if (char === quote) return `${leading}${quote}***${quote}${rest.slice(index + 1)}`;
    }
    return `${leading}${quote}***`;
  }
  const trailing = TRAILING_CLOSERS.exec(rest)?.[0] ?? "";
  return trailing ? `${leading}***${trailing}` : `${leading}***`;
}

function maskAssignment(word: string): string {
  const match = ASSIGNMENT.exec(word);
  if (!match || !isSecretName(match[1]!)) return word;
  return `${match[1]}=***`;
}

interface MaskResult {
  word: string;
  maskNext: boolean;
}

const UNCHANGED: MaskResult = { word: "", maskNext: false };

function maskFlagWord(word: string, nextWord: string | undefined): MaskResult {
  const equals = FLAG_EQUALS.exec(word);
  if (equals && SECRET_FLAGS.has(equals[1]!.toLowerCase())) {
    return { word: `--${equals[1]}=${maskValueToken(equals[2]!)}`, maskNext: false };
  }
  const flag = FLAG_WORD.exec(word);
  if (flag && SECRET_FLAGS.has(flag[1]!.toLowerCase()) && nextWord !== undefined && !nextWord.startsWith("--")) {
    return { word, maskNext: true };
  }
  return { word, maskNext: false };
}

function maskHeaderWord(word: string): MaskResult {
  const colon = word.indexOf(":");
  if (colon < 0) return { ...UNCHANGED, word };
  // A URL's "https://" or a drive's "C:\" leaves a non-secret name here and is skipped.
  const name = word.slice(0, colon).replace(/^[{["']+/u, "").replace(/["']+$/u, "");
  if (!isSecretHeaderName(name)) return { ...UNCHANGED, word };
  const prefix = word.slice(0, colon + 1);
  const value = word.slice(colon + 1);
  if (value.trim() === "") return { word, maskNext: true };
  const bearer = /^(\s*)((?:bearer|basic)(?:\s+|$))/iu.exec(value);
  if (bearer) {
    const consumed = bearer[0];
    const rest = value.slice(consumed.length);
    if (!rest) return { word: `${prefix}${consumed.trimEnd()}`, maskNext: true };
    return { word: `${prefix}${consumed}${maskHeaderValue(rest)}`, maskNext: false };
  }
  return { word: `${prefix}${maskHeaderValue(value)}`, maskNext: false };
}

function maskHomePath(word: string): string {
  return word.replace(HOME_PATH, (match, lead: string, path: string) => {
    const trailing = path.endsWith("/") || path.endsWith("\\") ? "/" : "";
    return `${lead}~${trailing}`;
  });
}

/**
 * Masks one command line. The panel and the copy summary both read this function's result,
 * so there is no second path around it.
 */
export function sanitizeCommandText(text: string): string {
  const tokens = tokenizeCommand(text);
  const wordIndexes = tokens
    .map((token, index) => COMMAND_SEPARATOR.test(token) ? -1 : index)
    .filter(index => index >= 0);

  for (const index of wordIndexes) {
    let word = maskAssignment(tokens[index]!);
    const next = nextValueIndex(tokens, index);
    const flag = maskFlagWord(word, next === null ? undefined : tokens[next]!);
    word = flag.word;
    if (flag.maskNext && next !== null) tokens[next] = maskValueToken(tokens[next]!);

    const header = maskHeaderWord(word);
    word = header.word;
    if (header.maskNext) {
      const valueIndex = nextValueIndex(tokens, index);
      if (valueIndex !== null && isBearerWord(tokens[valueIndex]!)) {
        const after = nextValueIndex(tokens, valueIndex);
        if (after !== null) tokens[after] = maskValueToken(tokens[after]!);
      } else if (valueIndex !== null) {
        tokens[valueIndex] = maskValueToken(tokens[valueIndex]!);
      }
    }
    tokens[index] = word;
  }

  // A Bearer or Basic word always owns the next value, with or without a header name.
  for (const index of wordIndexes) {
    if (!isBearerWord(tokens[index]!)) continue;
    const next = nextValueIndex(tokens, index);
    if (next !== null) tokens[next] = maskValueToken(tokens[next]!);
  }

  for (const index of wordIndexes) tokens[index] = maskHomePath(tokens[index]!);
  return tokens.join("");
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
}

/** The exact lines the panel shows, with no diff body and no command output. */
export function turnDetailsSummary(context: CardTurnContext, copy: TurnSummaryCopy): string {
  const lines: string[] = [copy.title];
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
