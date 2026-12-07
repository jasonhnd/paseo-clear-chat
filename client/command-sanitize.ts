/**
 * Masks one command line before it reaches the card or the copy summary.
 *
 * 1. Tokenize by whitespace and `;` `&` `|`; a quoted run and a `$( ... )` substitution
 *    stay in one word, and every separator is kept so the visible text changes only where
 *    a value is masked.
 * 2. `NAME=value`: split NAME on `_`, `-` and camelCase word starts; the value is masked
 *    only when a whole segment (case-insensitive) is KEY, APIKEY, TOKEN, SECRET, PASSWORD,
 *    PASSWD, PASS, PASSPHRASE, AUTH, AUTHORIZATION, BEARER, CREDENTIAL or CREDENTIALS.
 *    The same rule applies to every `name=value` inside a quoted form body or URL query
 *    string. PASSAGE and AUTHOR stay.
 * 3. Flags: only the exact names token, password, passwd, pass, passphrase, api-key,
 *    apikey, secret, auth-token, access-token, client-secret, private-key and key (case-
 *    insensitive) mask a space- or `=`-attached value. A private-key/key value that looks
 *    like a path is left to the home-path rule. A space-form value starting with `--` is
 *    another flag. `-u`, `-u<value>` and `--user` mask everything after the first colon
 *    through the end of the value (the word end or closing quote), so a password may
 *    contain `@` and `:`.
 * 4. `Name: value`, JSON `"name": "value"` and nested JSON: every key in one word is
 *    scanned in order, not only the first. A key masks its value when its segments hit
 *    rule 2 or it is Authorization. A quoted form body `a=1&password=x` uses rule 2.
 *    Bearer and Basic always keep the word and mask the value after it.
 * 5. A home path (`/Users/<name>/`, `/home/<name>/`, `X:\Users\<name>\`,
 *    `X:/Users/<name>/`; users case-insensitive) becomes `~/` only at a word start, after
 *    whitespace, `=` or a quote, so a URL's `/home/` is left alone.
 * 6. A URL query parameter whose name hits rule 2 masks its value. In a URL's
 *    `user:pass@host`, the authority ends at the first `/`, `?` or `#`, the last `@`
 *    ends the userinfo, and everything after the userinfo's first colon through that
 *    `@` is masked, so the password may contain `@` and `:`.
 * 7. `sh -c "..."` and `bash -c "..."` re-run the same rules on the quoted script.
 *    A `$( ... )` inside a quoted word is also re-scanned with the same rules.
 * 8. A value that is a whole `$( ... )` substitution becomes `***`, never half a pair of
 *    parentheses.
 *
 * `-p<password>` is intentionally not handled because it is too broad; the card can still
 * show it.
 *
 * The scanner walks left to right and each pattern is a single repetition or alternation,
 * never a nested quantifier.
 */

const SECRET_NAME_SEGMENTS = new Set([
  "KEY", "APIKEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "PASS", "PASSPHRASE",
  "AUTH", "AUTHORIZATION", "BEARER", "CREDENTIAL", "CREDENTIALS",
]);
const SECRET_HEADER_SEGMENTS = new Set([...SECRET_NAME_SEGMENTS, "AUTHORIZATION"]);
const SECRET_FLAGS = new Set([
  "token", "password", "passwd", "pass", "passphrase", "api-key", "apikey", "secret",
  "auth-token", "access-token", "client-secret", "private-key", "key",
]);
const PATH_FLAGS = new Set(["private-key", "key"]);
const COMMAND_SEPARATOR = /^[\s;&|]+$/u;
const HOME_PATH = /(^|[\s="'])((?:[A-Za-z]:[\\/]users[\\/]|\/(?:users|home)\/)[^\\/\s;&|]+[\\/]?)/gi;
const MAX_MASK_DEPTH = 32;

function isUpper(char: string): boolean {
  return /[A-Z]/u.test(char);
}

function isLower(char: string): boolean {
  return /[a-z]/u.test(char);
}

/** Splits on `_`, `-` and camelCase boundaries; every part is uppercased. */
function nameSegments(name: string): string[] {
  const parts: string[] = [];
  let current = "";
  const flush = () => { if (current) { parts.push(current.toUpperCase()); current = ""; } };
  for (let index = 0; index < name.length; index += 1) {
    const char = name[index]!;
    if (char === "_" || char === "-") { flush(); continue; }
    if (isUpper(char) && current) {
      const previous = name[index - 1]!;
      const next = name[index + 1];
      if (isLower(previous) || (isUpper(previous) && next !== undefined && isLower(next))) flush();
    }
    current += char;
  }
  flush();
  return parts;
}

/** Splits by whitespace and `;` `&` `|`; quoted runs and `$(...)` stay inside one word. */
function tokenizeCommand(text: string): string[] {
  const tokens: string[] = [];
  let word = "";
  let separator = "";
  let quote: string | null = null;
  let substitutionDepth = 0;
  const flushWord = () => { if (word) { tokens.push(word); word = ""; } };
  const flushSeparator = () => { if (separator) { tokens.push(separator); separator = ""; } };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (substitutionDepth > 0) {
      word += char;
      if (char === "\\" && index + 1 < text.length) { word += text[index + 1]; index += 1; continue; }
      if (char === "$" && text[index + 1] === "(") { word += "("; index += 1; substitutionDepth += 1; continue; }
      if (char === ")") substitutionDepth -= 1;
      continue;
    }
    if (quote !== null) {
      word += char;
      if (char === "\\" && index + 1 < text.length) { word += text[index + 1]; index += 1; continue; }
      if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'") {
      flushSeparator();
      quote = char;
      word += char;
      continue;
    }
    if (char === "$" && text[index + 1] === "(") {
      flushSeparator();
      word += "$(";
      index += 1;
      substitutionDepth = 1;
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

function previousWordIndex(tokens: readonly string[], index: number): number | null {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (!COMMAND_SEPARATOR.test(tokens[cursor]!)) return cursor;
  }
  return null;
}

function isSecretName(name: string): boolean {
  return nameSegments(name).some(segment => SECRET_NAME_SEGMENTS.has(segment));
}

function isSecretHeaderName(name: string): boolean {
  return nameSegments(name).some(segment => SECRET_HEADER_SEGMENTS.has(segment));
}

function isNameStart(char: string): boolean {
  return /[A-Za-z_]/u.test(char);
}

function isNameChar(char: string): boolean {
  return /[A-Za-z0-9_-]/u.test(char);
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

function isWholeQuoted(text: string): boolean {
  return text.length >= 2 && (text[0] === "\"" || text[0] === "'") && text.endsWith(text[0]!);
}

function isBearerWord(word: string): boolean {
  const value = stripQuotes(word).toLowerCase();
  return value === "bearer" || value === "basic";
}

function isPathToken(token: string): boolean {
  const value = stripQuotes(token);
  return value.startsWith("/") || value.startsWith("~/") || value.startsWith("./") || value.startsWith("../")
    || /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith("\\\\") || value.includes("/") || value.includes("\\");
}

/** Index just after the closing quote, or null when the quote never closes. */
function quoteEnd(text: string, start: number): number | null {
  const quote = text[start];
  if (quote !== "\"" && quote !== "'") return null;
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] === "\\") { index += 1; continue; }
    if (text[index] === quote) return index + 1;
  }
  return null;
}

/** Index just after the matching `)` of a `$(...)` that starts at `start`, or null. */
function substitutionEnd(text: string, start: number): number | null {
  if (!text.startsWith("$(", start)) return null;
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === "\\") { index += 1; continue; }
    if (text[index] === "$" && text[index + 1] === "(") { depth += 1; index += 1; continue; }
    if (text[index] === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return null;
}

function startsWithWord(text: string, offset: number, word: string): boolean {
  return text.slice(offset, offset + word.length).toLowerCase() === word;
}

interface MaskedValue {
  text: string;
  end: number;
}

/**
 * Masks one value at `start`. Header mode stops at the JSON/header separators so a value
 * may hold spaces; form/query mode also stops at whitespace, `&` `#` and `;`.
 */
function maskValueAt(text: string, start: number, headerMode: boolean): MaskedValue {
  if (start >= text.length) return { text: "***", end: start };
  const first = text[start]!;
  if (first === "\"" || first === "'") {
    const end = quoteEnd(text, start);
    if (end !== null) return { text: `${first}***${first}`, end };
    return { text: `${first}***`, end: text.length };
  }
  if (text.startsWith("$(", start)) {
    const end = substitutionEnd(text, start);
    return { text: "***", end: end ?? text.length };
  }
  if (headerMode) {
    for (const word of ["bearer", "basic"]) {
      if (!startsWithWord(text, start, word)) continue;
      const after = start + word.length;
      if (after < text.length && !/\s/u.test(text[after]!)) continue;
      let valueStart = after;
      while (valueStart < text.length && /\s/u.test(text[valueStart]!)) valueStart += 1;
      if (valueStart >= text.length || ",}]".includes(text[valueStart]!)) {
        return { text: text.slice(start, valueStart), end: valueStart };
      }
      const masked = maskValueAt(text, valueStart, true);
      return { text: `${text.slice(start, valueStart)}${masked.text}`, end: masked.end };
    }
    let end = start;
    while (end < text.length && !",}]".includes(text[end]!)) end += 1;
    return { text: "***", end };
  }
  let end = start;
  while (end < text.length && !"&#;,}]\t \n\r".includes(text[end]!)) end += 1;
  return { text: "***", end };
}

function maskToken(token: string): string {
  const masked = maskValueAt(token, 0, false);
  return `${masked.text}${token.slice(masked.end)}`;
}

function maskEqualsPairs(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const equals = text.indexOf("=", index);
    if (equals < 0) { out += text.slice(index); break; }
    let start = equals;
    while (start > 0 && isNameChar(text[start - 1]!)) start -= 1;
    const name = text.slice(start, equals);
    const before = start > 0 ? text[start - 1]! : "";
    const boundary = start === 0 || "?&;,{([".includes(before);
    if (boundary && name.length > 0 && isNameStart(name[0]!) && isSecretName(name)) {
      out += text.slice(index, equals + 1);
      const masked = maskValueAt(text, equals + 1, false);
      out += masked.text;
      index = masked.end;
      continue;
    }
    out += text.slice(index, equals + 1);
    index = equals + 1;
  }
  return out;
}

interface NameAt {
  name: string;
  end: number;
  colon: number;
  valueStart: number;
}

/** Parses a bare or quoted name at `index`; colon is -1 when the name has no colon. */
function nameAt(text: string, index: number): NameAt | null {
  let cursor = index;
  let name: string;
  if (text[cursor] === "\"" || text[cursor] === "'") {
    const end = quoteEnd(text, cursor);
    if (end === null) return null;
    name = text.slice(cursor + 1, end - 1);
    cursor = end;
  } else if (isNameStart(text[cursor]!)) {
    const start = cursor;
    while (cursor < text.length && isNameChar(text[cursor]!)) cursor += 1;
    name = text.slice(start, cursor);
  } else {
    return null;
  }
  const end = cursor;
  while (cursor < text.length && text[cursor] === " ") cursor += 1;
  if (text[cursor] !== ":") return { name, end, colon: -1, valueStart: end };
  const colon = cursor;
  cursor += 1;
  while (cursor < text.length && /\s/u.test(text[cursor]!)) cursor += 1;
  return { name, end, colon, valueStart: cursor };
}

function maskColonPairs(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const parsed = nameAt(text, index);
    if (!parsed) { out += text[index]; index += 1; continue; }
    if (parsed.colon < 0) { out += text.slice(index, parsed.end); index = parsed.end; continue; }
    const valueStart = parsed.valueStart;
    if (valueStart >= text.length) { out += text.slice(index); break; }
    if (!isSecretHeaderName(parsed.name)) {
      if (text[valueStart] === "{" || text[valueStart] === "[") {
        out += text.slice(index, valueStart);
        index = valueStart;
        continue;
      }
      const quotedEnd = quoteEnd(text, valueStart);
      if (quotedEnd !== null) { out += text.slice(index, quotedEnd); index = quotedEnd; continue; }
      let end = valueStart;
      while (end < text.length && !",}]".includes(text[end]!)) end += 1;
      out += text.slice(index, end);
      index = end;
      continue;
    }
    out += text.slice(index, valueStart);
    const masked = maskValueAt(text, valueStart, true);
    out += masked.text;
    index = masked.end;
  }
  return out;
}

function maskUrlUserInfo(text: string): string {
  let out = "";
  let cursor = 0;
  while (cursor < text.length) {
    const scheme = text.indexOf("://", cursor);
    if (scheme < 0) { out += text.slice(cursor); break; }
    const start = scheme + 3;
    let end = start;
    while (end < text.length && !"/ ?#".includes(text[end]!)) end += 1;
    const authority = text.slice(start, end);
    const at = authority.lastIndexOf("@");
    const colon = at > 0 ? authority.indexOf(":") : -1;
    if (colon > 0 && colon < at) {
      out += `${text.slice(cursor, start)}${authority.slice(0, colon + 1)}***${authority.slice(at)}`;
    } else {
      out += text.slice(cursor, end);
    }
    cursor = end;
  }
  return out;
}

function maskSubstitutions(text: string, depth: number): string {
  let out = "";
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf("$(", cursor);
    if (start < 0) { out += text.slice(cursor); break; }
    const end = substitutionEnd(text, start);
    if (end === null) { out += text.slice(cursor); break; }
    if (depth >= MAX_MASK_DEPTH) {
      out += `${text.slice(cursor, start)}***`;
    } else {
      out += `${text.slice(cursor, start)}$(${sanitizeCommandTextAt(text.slice(start + 2, end - 1), depth + 1)})`;
    }
    cursor = end;
  }
  return out;
}

function maskInnerPairs(text: string, depth: number): string {
  let out = maskEqualsPairs(text);
  out = maskColonPairs(out);
  out = maskUrlUserInfo(out);
  out = maskSubstitutions(out, depth);
  return out;
}

function maskWordPairs(word: string, depth: number): string {
  if (isWholeQuoted(word)) {
    return `${word[0]}${maskInnerPairs(word.slice(1, -1), depth)}${word[0]}`;
  }
  return maskInnerPairs(word, depth);
}

/** `Name:` with the value on the next word, e.g. `Authorization: Bearer ***`. */
function headerNameAtEnd(word: string): string | null {
  let text = word;
  if (isWholeQuoted(text)) text = text.slice(1, -1);
  if (!text.endsWith(":")) return null;
  const name = text.slice(0, -1).trim().replace(/^[{["']+/u, "").replace(/["']+$/u, "");
  return isSecretHeaderName(name) ? name : null;
}

function maskUserPass(text: string): string {
  const colon = text.indexOf(":");
  if (colon < 0) return text;
  return `${text.slice(0, colon + 1)}***`;
}

function maskUserPassToken(token: string): string {
  if (isWholeQuoted(token)) return `${token[0]}${maskUserPass(token.slice(1, -1))}${token[0]}`;
  return maskUserPass(token);
}

interface FlagResult {
  word: string;
  next?: string;
}

function maskFlagWord(word: string, nextWord: string | undefined): FlagResult {
  const lower = word.toLowerCase();
  if (word.startsWith("-u") && !word.startsWith("--") && word.length > 2) {
    const value = word.slice(2);
    if (value.includes(":")) return { word: `-u${maskUserPass(value)}` };
  }
  if (lower === "-u" || lower === "--user") {
    return nextWord !== undefined && !nextWord.startsWith("--") ? { word, next: maskUserPassToken(nextWord) } : { word };
  }
  if (lower.startsWith("--user=")) return { word: `--user=${maskUserPass(word.slice(7))}` };
  const equals = word.indexOf("=");
  if (word.startsWith("--") && equals > 2) {
    const name = word.slice(2, equals).toLowerCase();
    if (SECRET_FLAGS.has(name)) {
      const value = word.slice(equals + 1);
      if (PATH_FLAGS.has(name) && isPathToken(value)) return { word };
      return { word: `${word.slice(0, equals + 1)}${maskToken(value)}` };
    }
  }
  if (word.startsWith("--") && SECRET_FLAGS.has(word.slice(2).toLowerCase())
    && nextWord !== undefined && !nextWord.startsWith("--")) {
    const name = word.slice(2).toLowerCase();
    if (PATH_FLAGS.has(name) && isPathToken(nextWord)) return { word };
    return { word, next: maskToken(nextWord) };
  }
  return { word };
}

function isShellWord(word: string): boolean {
  const base = word.split("/").pop() ?? word;
  return base === "sh" || base === "bash";
}

function maskHomePath(word: string): string {
  return word.replace(HOME_PATH, (match, lead: string, path: string) => {
    const trailing = path.endsWith("/") || path.endsWith("\\") ? "/" : "";
    return `${lead}~${trailing}`;
  });
}

function sanitizeCommandTextAt(text: string, depth: number): string {
  const tokens = tokenizeCommand(text);
  const wordIndexes = tokens
    .map((token, index) => COMMAND_SEPARATOR.test(token) ? -1 : index)
    .filter(index => index >= 0);

  for (const index of wordIndexes) {
    let word = tokens[index]!;
    if (word === "-c") {
      const previous = previousWordIndex(tokens, index);
      const next = nextValueIndex(tokens, index);
      if (previous !== null && isShellWord(tokens[previous]!) && next !== null && isWholeQuoted(tokens[next]!)) {
        const script = tokens[next]!;
        tokens[next] = `${script[0]}${sanitizeCommandTextAt(script.slice(1, -1), depth + 1)}${script[0]}`;
      }
    }
    const headerName = headerNameAtEnd(word);
    if (headerName !== null) {
      const next = nextValueIndex(tokens, index);
      if (next !== null) {
        if (isBearerWord(tokens[next]!)) {
          const after = nextValueIndex(tokens, next);
          if (after !== null) tokens[after] = maskToken(tokens[after]!);
        } else {
          tokens[next] = maskToken(tokens[next]!);
        }
      }
    }
    word = maskWordPairs(word, depth);
    const next = nextValueIndex(tokens, index);
    const flag = maskFlagWord(word, next === null ? undefined : tokens[next]!);
    word = flag.word;
    if (flag.next !== undefined && next !== null) tokens[next] = flag.next;
    tokens[index] = word;
  }

  // Bearer/Basic always masks the following word, with or without a header name.
  for (const index of wordIndexes) {
    if (!isBearerWord(tokens[index]!)) continue;
    const next = nextValueIndex(tokens, index);
    if (next !== null) tokens[next] = maskToken(tokens[next]!);
  }

  for (const index of wordIndexes) tokens[index] = maskHomePath(tokens[index]!);
  return tokens.join("");
}

export function sanitizeCommandText(text: string): string {
  return sanitizeCommandTextAt(text, 0);
}
