/**
 * Masks one command line before it reaches the card or the copy summary.
 *
 * 1. Tokenize by unescaped whitespace and `;` `&` `|`; quoted runs, escaped characters and
 *    `$( ... )` substitutions stay in one word. Keep the original spelling so text changes only where
 *    a value is masked.
 * 2. `NAME=value`: split NAME on `_`, `-` and camelCase word starts; the value is masked
 *    only when a whole segment (case-insensitive) is KEY, APIKEY, TOKEN, SECRET, PASSWORD,
 *    PASSWD, PASS, PASSPHRASE, AUTH, AUTHORIZATION, BEARER, CREDENTIAL or CREDENTIALS, when
 *    the last segment is PWD (a bare `PWD`, the working directory, stays), when a segment
 *    ends in PASSWORD (`PGPASSWORD`), or when PASS is the last segment.
 *    The same rule applies to every `name=value` inside a quoted form body or URL query
 *    string. PASSAGE and AUTHOR stay. An exact OpenSSH ssh_config keyword is
 *    left unmasked only as the value of a command-position `ssh -o` (including
 *    `ssh -oKey=value`). The same name in an export, another command, JSON or a
 *    URL still masks.
 * 3. Flags: only the exact names token, password, passwd, pass, passphrase, api-key,
 *    apikey, secret, auth-token, access-token, client-secret, private-key and key (case-
 *    insensitive) mask a space- or `=`-attached value. A private-key/key value that looks
 *    like a path is left to the home-path rule. A space-form value starting with `--` is
 *    another flag. `-u`, `-u<value>` and `--user` mask everything after the first colon
 *    through the end of the value (the word end or closing quote), so a password may
 *    contain `@` and `:`. `--proxy-user` uses the same colon rule in space and `=`
 *    forms. After a `mysql` or `mariadb` word, an attached `-p` value is masked for the
 *    rest of the text. The only exception is a command segment whose command word takes
 *    `-p` as a port (`ssh`, `psql`, `nc`, `ncat`, `redis-cli`, including a path; see
 *    PORT_P_COMMANDS): that segment's attached `-p` stays. `;` `&` `|` and newlines only
 *    start a segment so the next command word can be recognized; they do not stop
 *    masking. A bare word after a space (a database name or an option value) does not
 *    start a segment. A port-list command word after a space does (`mysql -p… ssh -p22`
 *    keeps 22), unless that word is the value of a bare flag such as `-h`. While
 *    the segment command is ssh, the argument-taking options from ssh(1) (see
 *    SSH_ARGUMENT_OPTION) also keep that area open through the whole next shell
 *    word. The same letters on psql, nc, ncat or redis-cli do not. After a port
 *    segment, a separator and a non-port command mask again. Backslash-escaped letters in that
 *    command word (such as `m\ysql`) are removed for the match only, so the word keeps
 *    its spelling while the password is masked. A bare or empty `-p`, grouped short
 *    options and `-P` stay as typed.
 *    The proxy and database rules keep quote delimiters around the password fragments.
 * 4. `Name: value`, JSON `"name": "value"` and nested JSON: every key in one word is
 *    scanned in order, not only the first. A key masks its value when its segments hit
 *    rule 2 or it is Authorization. A quoted form body `a=1&password=x` uses rule 2.
 *    Bearer and Basic always keep the word and mask the value after it. A JSON body
 *    written inside a single-quoted word may escape its quotes as `\'name\'`; the
 *    escaped name uses the same segments as the final character scan, and its value
 *    closes at `\'` followed by `,`, `}`, `]` or the end of the line.
 * 5. A home path (`/Users/<name>/`, `/home/<name>/`, `X:\Users\<name>\`,
 *    `X:/Users/<name>/`; users case-insensitive) becomes `~/` only at a word start, after
 *    whitespace, `=` or a quote, so a URL's `/home/` is left alone.
 * 6. A URL query parameter whose name hits rule 2 masks its value. In a URL's
 *    `user:pass@host` (including an empty user), the authority ends at the first `/`, `?`
 *    or `#`, the last `@`
 *    ends the userinfo, and everything after the userinfo's first colon through that
 *    `@` is masked, so the password may contain `@` and `:`.
 * 7. `sh -c "..."` and `bash -c "..."` re-run the same rules on the quoted script.
 *    A double-quoted script starting with `sh -c \"...\"` also scans that inner script
 *    when an escaped quote closes it and the payload's quotes parse cleanly; an escape
 *    that is not a quote is payload bytes. When any layer is uncertain — a quote never
 *    closes, nested quotes do not resolve, a backslash sits on a quote, or nesting is
 *    deeper than the scanner — that command keeps its first word and the rest of the
 *    arguments become `***`. A backslash before a single quote inside a single-quoted
 *    run is that form's own escape and keeps the run open, so `'{\'tokens\':\'x\'}'`
 *    is one closed word rather than an unclosed quote. No finer credential match runs
 *    inside a fragment that stays uncertain.
 *    Segments split on a separator that is still outside the uncertain region keep the
 *    rules above. If a separator itself might sit inside the unclosed quote, everything
 *    from that quote through the end of the line becomes `***`. A `$( ... )` inside a
 *    quoted word is re-scanned with the same rules.
 * 8. A final character scan masks what the structural scan left behind. Split the
 *    name on `_`, `-`, `.` and camelCase boundaries. A name matches when one whole
 *    segment is token, tokens, secret, password, passwd, pass, passphrase, apikey,
 *    api_key, auth, authorization, bearer, credential or credentials, or when two
 *    adjacent segments are api and key (`OPENAI_API_KEY`, `myApiKey`, `api.key`).
 *    A lone key segment does not match, so ssh-keygen, --keyboard and primary_key
 *    stay. `pass` matches only as the whole name or the last segment, so --pass-through
 *    stays while `user.pass` masks. `pwd` matches only as the last segment, so a bare
 *    `PWD` stays while `MYSQL_PWD` and `PGPASSWORD` (`*PASSWORD`) mask. author,
 *    tokenizer and tokenish stay. Mask only `name=value`, `name:value`, and a `--`
 *    flag followed by a value. A bare word (`grep TOKEN file`, `fix auth timeout`)
 *    stays. A value that starts with a quote runs to its closer, or to the end of
 *    the line when it never closes; inside an open quote the value runs to that
 *    closer, so a space, semicolon, comma or backslash does not cut it. Bearer and Basic
 *    mask the following value. A quoted key (`"api.key"`, `"app.token"`) uses the same
 *    segments as a bare name. After a mysql or mariadb word (including a backslash-escaped
 *    spelling of either), an attached `-p` value stays masked through later segments.
 *    A separator only starts a segment; masking stops only while that segment's command
 *    word is a port command (see PORT_P_COMMANDS). On ssh, argument-taking options
 *    from ssh(1) keep that area open. A later non-port command masks again.
 *    A value that is already exactly `***` stays. A following word that starts with `-` is
 *    another flag, not a value.
 * 9. A value that is a whole `$( ... )` substitution becomes `***`, never half a pair of
 *    parentheses.
 *
 * The scanner walks left to right and each pattern is a single repetition or alternation,
 * never a nested quantifier.
 */

const SECRET_NAME_SEGMENTS = new Set([
  "KEY", "APIKEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "PASS", "PASSPHRASE",
  "AUTH", "AUTHORIZATION", "BEARER", "CREDENTIAL", "CREDENTIALS",
]);
const maskedNameEnding = (name: string): boolean => {
  const parts = name.split(/[._-]+/u).filter(Boolean);
  const last = (parts[parts.length - 1] ?? "").toUpperCase();
  if (last === "PASS") return true;
  if (last === "PWD") return parts.length > 1;
  return last.length > "PASSWORD".length && last.endsWith("PASSWORD");
};
const SECRET_HEADER_SEGMENTS = new Set([...SECRET_NAME_SEGMENTS, "AUTHORIZATION"]);
const SECRET_FLAGS = new Set([
  "token", "password", "passwd", "pass", "passphrase", "api-key", "apikey", "secret",
  "auth-token", "access-token", "client-secret", "private-key", "key",
]);
const PATH_FLAGS = new Set(["private-key", "key"]);
// Commands whose attached -p is a port. A database command's -p window closes only at
// a command separator or at one of these words (bare or by path, e.g. /usr/bin/ssh,
// case-insensitive last segment). ssh -p is the port. psql -p / --port is the port
// (the password is -W or PGPASSWORD). nc -p is the source port. ncat -p / --source-port
// is the source port. redis-cli -p is the port (the password is -a). An unknown word
// (a database name, an option value) never closes the window, so a later -p in the
// same database command still masks. Not listed, because -p is not a port: scp and
// sftp -p keep times and modes (the port is -P); curl -p / --proxytunnel is a flag
// with no value (the proxy is -x); wget -p is --page-requisites; ftp -p is passive
// mode (the port is -P); telnet has no -p (the port is positional); socat has no -p
// (the source port is sourceport=); mongosh -p is --password (the port is --port).
// mysql and mariadb stay absent: their -p is a password.
const PORT_P_COMMANDS = new Set([
  "ssh", "psql", "nc", "ncat", "redis-cli",
]);
const isPortPCommandWord = (word: string): boolean => {
  const base = word.slice(word.lastIndexOf("/") + 1).toLowerCase();
  return PORT_P_COMMANDS.has(base);
};
// A flag with no attached value, so the next word is its argument (for example `-h`),
// not a new command. `-pSecret` does not match: the value is already on the flag.
const isBareOption = (word: string): boolean =>
  /^-[A-Za-z]$/u.test(word) || /^--[A-Za-z][A-Za-z0-9-]*$/u.test(word);
// Only flags named here consume the next word. Anything else ends the port
// option area early, so a later attached -p is masked.
const isValueTakingOption = (word: string): boolean => {
  const lower = word.toLowerCase();
  return lower === "-h" || lower === "-i" || lower === "-l"
    || lower === "--host" || lower === "--identity" || lower === "--user" || lower === "--login";
};
// ssh(1) options that take the next shell word. OpenSSH 9.9p2 synopsis
// (man7.org ssh(1), tarball openssh-9.9p2, dated 2024-07-18). Case-sensitive:
// -C -f -M -q do not take a value; -c -F -m -Q do. Only while the port
// segment's command is ssh in command position. -oKeyword=value is not an
// exact flag, so it does not swallow the following word.
const SSH_ARGUMENT_OPTION = new Set([
  "-B", "-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l",
  "-m", "-O", "-o", "-P", "-p", "-Q", "-R", "-S", "-W", "-w",
]);
const isSshCommandWord = (word: string): boolean =>
  word.slice(word.lastIndexOf("/") + 1).toLowerCase() === "ssh";
const isSshArgumentOption = (word: string): boolean => SSH_ARGUMENT_OPTION.has(word);
// Wrappers that do not take command position, so `sudo ssh` / `env ssh` / `time ssh` still count.
// Their own options are skipped (case-sensitive). Unknown options end the wrapper.
// 0 = flag, 1 = the next word is the value, 2 = `--` ends options, null = not an option.
const COMMAND_PREFIX = new Set(["sudo", "env", "time", "command", "nohup", "nice", "exec"]);
const isCommandPrefix = (word: string): boolean =>
  COMMAND_PREFIX.has(word.slice(word.lastIndexOf("/") + 1).toLowerCase());
const prefixBasename = (word: string): string => word.slice(word.lastIndexOf("/") + 1).toLowerCase();
interface PrefixOptSpec {
  flags: string;
  values: string;
  longFlags: ReadonlySet<string>;
  longValues: ReadonlySet<string>;
  bareDash: boolean;
  doubleDash: boolean;
  zero: boolean;
}
const PREFIX_OPT: Record<string, PrefixOptSpec> = {
  // sudo 1.9.18, sudo(8): -C -D -g -h -p -R -T -U -u take a value; -- ends options.
  sudo: {
    flags: "ABbEHiKklNnPSsVv",
    values: "CDghpRTUu",
    longFlags: new Set(["askpass", "bell", "background", "preserve-env", "edit", "set-home", "help", "login", "remove-timestamp", "reset-timestamp", "list", "no-update", "non-interactive", "preserve-groups", "stdin", "shell", "version", "validate"]),
    longValues: new Set(["close-from", "chdir", "group", "host", "prompt", "chroot", "command-timeout", "other-user", "user"]),
    bareDash: false,
    doubleDash: true,
    zero: false,
  },
  // GNU env (coreutils 9.12), env(1): -a -u -C -S take a value; a bare - is -i.
  env: {
    flags: "iv",
    values: "auCS",
    longFlags: new Set(["ignore-environment", "null", "debug", "list-signal-handling", "help", "version", "block-signal", "default-signal", "ignore-signal"]),
    longValues: new Set(["argv0", "unset", "chdir", "split-string", "env0-from"]),
    bareDash: true,
    doubleDash: false,
    zero: true,
  },
  // GNU time 1.7 as described by time(1): -f and -o take a value; -- ends options.
  time: {
    flags: "pavqV",
    values: "fo",
    longFlags: new Set(["portability", "append", "verbose", "quiet", "help", "version"]),
    longValues: new Set(["format", "output"]),
    bareDash: false,
    doubleDash: true,
    zero: false,
  },
  // GNU nice, nice(1): -n / --adjustment takes a value.
  nice: {
    flags: "",
    values: "n",
    longFlags: new Set(["help", "version"]),
    longValues: new Set(["adjustment"]),
    bareDash: false,
    doubleDash: false,
    zero: false,
  },
  // GNU nohup, nohup(1): help and version only.
  nohup: {
    flags: "",
    values: "",
    longFlags: new Set(["help", "version"]),
    longValues: new Set([]),
    bareDash: false,
    doubleDash: false,
    zero: false,
  },
  // bash command: -p -v -V take no value.
  command: {
    flags: "pvV",
    values: "",
    longFlags: new Set([]),
    longValues: new Set([]),
    bareDash: false,
    doubleDash: false,
    zero: false,
  },
  // bash exec: -a takes a name; -c and -l do not.
  exec: {
    flags: "cl",
    values: "a",
    longFlags: new Set([]),
    longValues: new Set([]),
    bareDash: false,
    doubleDash: false,
    zero: false,
  },
};
function classifyPrefixOption(kind: string, word: string): 0 | 1 | 2 | null {
  const spec = PREFIX_OPT[kind];
  if (!spec || !word.startsWith("-")) return null;
  if (word === "--") return spec.doubleDash ? 2 : null;
  if (word === "-") return spec.bareDash ? 0 : null;
  if (word === "-0") return spec.zero ? 0 : null;
  if (word.startsWith("--")) {
    const body = word.slice(2);
    const eq = body.indexOf("=");
    const name = eq === -1 ? body : body.slice(0, eq);
    if (spec.longValues.has(name)) return eq === -1 ? 1 : 0;
    if (spec.longFlags.has(name)) return 0;
    return null;
  }
  const body = word.slice(1);
  if (body.length === 0) return null;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (spec.values.includes(ch)) return i + 1 < body.length ? 0 : 1;
    if (!spec.flags.includes(ch)) return null;
  }
  return 0;
}
// Client keywords from OpenSSH 9.9p1 readconf.c keywords[] (portable tag
// V_9_9_P1, 125 names, deprecated and unsupported included). Exact spelling
// after lowercasing: host_key_alias and NotStrictHostKeyChecking do not match.
const SSH_CONFIG_KEYWORDS = new Set((
  "addkeystoagent addressfamily afstokenpassing batchmode bindaddress bindinterface " +
  "canonicaldomains canonicalizefallbacklocal canonicalizehostname canonicalizemaxdots " +
  "canonicalizepermittedcnames casignaturealgorithms certificatefile " +
  "challengeresponseauthentication channeltimeout checkhostip cipher ciphers " +
  "clearallforwardings compression compressionlevel connectionattempts connecttimeout " +
  "controlmaster controlpath controlpersist dsaauthentication dynamicforward " +
  "enableescapecommandline enablesshkeysign escapechar exitonforwardfailure fallbacktorsh " +
  "fingerprinthash forkafterauthentication forwardagent forwardx11 forwardx11timeout " +
  "forwardx11trusted gatewayports globalknownhostsfile globalknownhostsfile2 " +
  "gssapiauthentication gssapidelegatecredentials hashknownhosts host " +
  "hostbasedacceptedalgorithms hostbasedauthentication hostbasedkeytypes hostkeyalgorithms " +
  "hostkeyalias hostname identitiesonly identityagent identityfile identityfile2 " +
  "ignoreunknown include ipqos kbdinteractiveauthentication kbdinteractivedevices keepalive " +
  "kerberosauthentication kerberostgtpassing kexalgorithms knownhostscommand localcommand " +
  "localforward loglevel logverbose macs match nohostauthenticationforlocalhost " +
  "numberofpasswordprompts obscurekeystroketiming passwordauthentication permitlocalcommand " +
  "permitremoteopen pkcs11provider port preferredauthentications protocol proxycommand " +
  "proxyjump proxyusefdpass pubkeyacceptedalgorithms pubkeyacceptedkeytypes " +
  "pubkeyauthentication rekeylimit remotecommand remoteforward requesttty requiredrsasize " +
  "revokedhostkeys rhostsauthentication rhostsrsaauthentication rsaauthentication " +
  "securitykeyprovider sendenv serveralivecountmax serveraliveinterval sessiontype setenv " +
  "skeyauthentication smartcarddevice stdinnull streamlocalbindmask streamlocalbindunlink " +
  "stricthostkeychecking syslogfacility tag tcpkeepalive tisauthentication tunnel " +
  "tunneldevice updatehostkeys useprivilegedport user userknownhostsfile userknownhostsfile2 " +
  "useroaming usersh verifyhostkeydns visualhostkey xauthlocation"
).split(" "));
const isSshConfigKeyword = (name: string): boolean => SSH_CONFIG_KEYWORDS.has(name.toLowerCase());
const isDatabaseCommandWord = (word: string): boolean => {
  const executable = word.slice(word.lastIndexOf("/") + 1);
  return executable === "mysql" || executable === "mariadb"
    || unescapedLetters(executable) === "mysql" || unescapedLetters(executable) === "mariadb";
};
const COMMAND_SEPARATOR = /^[\s;&|]+$/u;
const COMMAND_BREAK = /[;&|\r\n]/u;
const HOME_PATH = /(^|[\s="'])((?:[A-Za-z]:[\\/]users[\\/]|\/(?:users|home)\/)[^\\/\s;&|]+[\\/]?)/gi;
const MAX_MASK_DEPTH = 32;

/**
 * True when the escaped quote at `backslash` starts a key in a JSON object (or the
 * first key of a bare body). A quoted phrase like `fix \"token\": parsing` is not.
 */
function inEscapedJson(text: string, backslash: number): boolean {
  let before = backslash - 1;
  while (before >= 0 && /[\s\\]/u.test(text[before]!)) before -= 1;
  const char = before >= 0 ? text[before]! : "";
  return char === "" || char === "{" || char === ",";
}

/**
 * True when the quote at `quoteAt` closes a JSON value: `}`/`]`/end/command separator,
 * or a comma that starts another member (`\"name\":`). A comma inside the string does
 * not close it, so `\"pass\":\"a\",b\"` masks through the last quote.
 */
function closesEscapedValue(text: string, quoteAt: number, quote = "\""): boolean {
  let after = quoteAt + 1;
  while (after < text.length && (text[after] === " " || text[after] === "\t")) after += 1;
  const next = text[after] ?? "";
  if (next === "" || "}]".includes(next) || "\n\r".includes(next)) return true;
  if (next !== ",") return false;
  let member = after + 1;
  while (member < text.length && /\s/u.test(text[member]!)) member += 1;
  if (text[member] === "}" || text[member] === "]") return true;
  while (member < text.length && text[member] === "\\") member += 1;
  if (text[member] !== quote) return false;
  member += 1;
  let nameEnd = member;
  while (nameEnd < text.length && /[A-Za-z0-9_.-]/u.test(text[nameEnd]!)) nameEnd += 1;
  while (nameEnd < text.length && text[nameEnd] === "\\") nameEnd += 1;
  if (text[nameEnd] !== quote) return false;
  nameEnd += 1;
  while (nameEnd < text.length && /\s/u.test(text[nameEnd]!)) nameEnd += 1;
  return text[nameEnd] === ":";
}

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
function tokenizeCommand(text: string): { tokens: string[]; uncertainFrom: number | null } {
  const tokens: string[] = [];
  let word = "";
  let separator = "";
  let quote: string | null = null;
  let quoteAt = -1;
  let substitutionDepth = 0;
  let substitutionAt = -1;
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
      if (quote !== "'" && char === "\\" && index + 1 < text.length) { word += text[index + 1]; index += 1; continue; }
      // A JSON body written inside a single-quoted word escapes its own quotes as \'
      // (a habit from JSON, not shell). Keep the quote open so the body stays one word.
      if (quote === "'" && char === "\\" && text[index + 1] === "'") { word += "'"; index += 1; continue; }
      if (char === quote) { quote = null; quoteAt = -1; }
      continue;
    }
    if (char === "\\" && index + 1 < text.length) {
      flushSeparator();
      word += text.slice(index, index + 2);
      index += 1;
      continue;
    }
    if (char === "\"" || char === "'") {
      flushSeparator();
      quote = char;
      quoteAt = index;
      word += char;
      continue;
    }
    if (char === "$" && text[index + 1] === "(") {
      flushSeparator();
      word += "$(";
      substitutionAt = index;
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
  const uncertainFrom = quote !== null ? quoteAt : substitutionDepth > 0 ? substitutionAt : null;
  return { tokens, uncertainFrom };
}

function nextValueIndex(tokens: readonly string[], index: number): number | null {
  for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
    const token = tokens[cursor]!;
    if (!COMMAND_SEPARATOR.test(token)) return cursor;
    if (COMMAND_BREAK.test(token)) return null;
  }
  return null;
}

function previousWordIndex(tokens: readonly string[], index: number): number | null {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const token = tokens[cursor]!;
    if (!COMMAND_SEPARATOR.test(token)) return cursor;
    if (COMMAND_BREAK.test(token)) return null;
  }
  return null;
}

function isSecretName(name: string): boolean {
  return nameSegments(name).some(segment => SECRET_NAME_SEGMENTS.has(segment))
    || maskedNameEnding(name);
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
    if (quote === "\"" && text[index] === "\\") { index += 1; continue; }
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
  // Escaped JSON in a quoted word: the value starts with an escaped quote; mask through the
  // quote that closes it (`\"` followed by `, } ]` or the end). An inner `\\\"` is payload.
  if (text[start] === "\\" && (text[start + 1] === "\"" || text[start + 1] === "'")) {
    const quote = text[start + 1]!;
    const closer = `\\${quote}`;
    const limit = text.length;
    let close = -1;
    for (let end = start + 2; end < limit; end += 1) {
      if (text[end] === "\n" || text[end] === "\r") break;
      if (!text.startsWith(closer, end)) continue;
      if (closesEscapedValue(text, end + 1, quote)) { close = end; break; }
      end += 1;
    }
    if (close >= 0) return { text: `\\${quote}***\\${quote}`, end: close + 2 };
    return { text: `\\${quote}***`, end: lineEnd(text, start + 2) };
  }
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

function maskEqualsPairs(text: string, keepKeyword = false): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const equals = text.indexOf("=", index);
    if (equals < 0) { out += text.slice(index); break; }
    let start = equals;
    while (start > 0 && isNameChar(text[start - 1]!)) start -= 1;
    const name = text.slice(start, equals);
    const before = start > 0 ? text[start - 1]! : "";
    const boundary = start === 0 || "?&;,{([".includes(before) || (/\s/u.test(before) && hasApiKeyPair(name));
    const keep = keepKeyword && isSshConfigKeyword(name);
    if (boundary && name.length > 0 && isNameStart(name[0]!) && isSecretName(name) && !keep) {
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
  /** True when the name was written as `\'name\'` / `\"name\"` inside a JSON body. */
  escaped: boolean;
}

/** Parses a bare or quoted name at `index`; colon is -1 when the name has no colon. */
function nameAt(text: string, index: number): NameAt | null {
  let cursor = index;
  if (text[cursor] === "\\" && (text[cursor + 1] === "\"" || text[cursor + 1] === "'") && inEscapedJson(text, cursor)) {
    const q = text[cursor + 1]!;
    const nameStart = cursor + 2;
    let nameEnd = nameStart;
    // A JSON name may hold a dot (`api.key`); the plain and quoted name paths keep
    // their own character set.
    while (nameEnd < text.length && (isNameChar(text[nameEnd]!) || text[nameEnd] === ".")) nameEnd += 1;
    if (nameEnd > nameStart && text.charCodeAt(nameEnd) === 92 && text[nameEnd + 1] === q) {
      let after = nameEnd + 2;
      while (after < text.length && text[after] === " ") after += 1;
      const nm = text.slice(nameStart, nameEnd);
      if (text[after] !== ":") return { name: nm, end: nameEnd + 2, colon: -1, valueStart: nameEnd + 2, escaped: true };
      const colon2 = after;
      let vs = colon2 + 1;
      while (vs < text.length && /\s/u.test(text[vs]!)) vs += 1;
      return { name: nm, end: nameEnd + 2, colon: colon2, valueStart: vs, escaped: true };
    }
  }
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
  if (text[cursor] !== ":") return { name, end, colon: -1, valueStart: end, escaped: false };
  const colon = cursor;
  cursor += 1;
  while (cursor < text.length && /\s/u.test(text[cursor]!)) cursor += 1;
  return { name, end, colon, valueStart: cursor, escaped: false };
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
    // An escaped JSON name uses the same segments as the final character scan, so
    // `\'tokens\'` masks exactly like `"tokens"` does.
    const secretName = parsed.escaped
      ? isSecretHeaderName(parsed.name) || secretScanName(parsed.name)
      : isSecretHeaderName(parsed.name);
    if (!secretName) {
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
    if (colon >= 0 && colon < at) {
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

function maskInnerPairs(text: string, depth: number, keepKeyword = false): string {
  let out = maskEqualsPairs(text, keepKeyword);
  out = maskColonPairs(out);
  out = maskUrlUserInfo(out);
  out = maskSubstitutions(out, depth);
  out = maskEmbeddedDatabase(out);
  return out;
}

/** Removes backslash escapes from one word, for matching a database command name only. */
function unescapedLetters(word: string): string {
  let out = "";
  for (let index = 0; index < word.length; index += 1) {
    const char = word[index]!;
    if (char === "\\" && index + 1 < word.length) {
      const next = word[index + 1]!;
      if (/[A-Za-z]/u.test(next)) { out += next; index += 1; continue; }
      // A backslash before a separator or quote is not a letter escape here.
      out += char;
      continue;
    }
    out += char;
  }
  return out.toLowerCase();
}

/** The word at `start`, when it is a database command with backslashes between letters. */
function databaseWordAt(text: string, start: number): { end: number; length: number } | null {
  const names = ["mariadb", "mysql"];
  for (const name of names) {
    let cursor = start;
    let matched = 0;
    while (matched < name.length && cursor < text.length) {
      if (text[cursor] === "\\") { cursor += 1; continue; }
      if (text[cursor]!.toLowerCase() === name[matched]!) { cursor += 1; matched += 1; continue; }
      break;
    }
    if (matched !== name.length) continue;
    // Strip all backslashes in this spelling before comparing, so a spelling with a
    // backslash before any letter still has to be exactly the command name.
    const spelling = text.slice(start, cursor);
    if (spelling.replace(/\\/gu, "").toLowerCase() !== name) continue;
    // It must start with a letter: a leading backslash is a separator escape, not a name.
    if (!/[A-Za-z]/u.test(text[start]!)) continue;
    return { end: cursor, length: cursor - start };
  }
  return null;
}

/** `mysql -psecret` inside one word, where mysql is not the command word. */
function maskEmbeddedDatabase(text: string): string {
  const pattern = /((?:mysql|mariadb)[ \t\u00a0\u3000]+-p)/giu;
  let out = "";
  let index = 0;
  while (index < text.length) {
    pattern.lastIndex = index;
    const match = pattern.exec(text);
    const escaped = databaseWordAt(text, index);
    const plainAt = match ? match.index : -1;
    if (escaped && (plainAt < 0 || escaped.end <= plainAt) && index <= text.length - escaped.end) {
      // databaseWordAt is checked at every position; only use it at a word start.
      const before = escaped.end - escaped.length > 0 ? text[escaped.end - escaped.length - 1]! : "";
      if (before === "" || !/[A-Za-z0-9_]/u.test(before)) {
        let cursor = escaped.end;
        while (cursor < text.length && /[ \t\u00a0\u3000]/u.test(text[cursor]!)) cursor += 1;
        if (text.startsWith("-p", cursor) && cursor > escaped.end && text[cursor + 2] !== "-"
          && !/\s/u.test(text[cursor + 2] ?? " ")) {
          const valueStart = cursor + 2;
          if (valueStart < text.length && !text.startsWith("***", valueStart)) {
            const masked = maskValueAt(text, valueStart, false);
            if (masked.end !== valueStart) {
              out += `${text.slice(index, valueStart)}${masked.text}`;
              index = masked.end;
              continue;
            }
          }
        }
      }
    }
    if (!match) { out += text.slice(index); break; }
    const leadEnd = match.index + match[0].length;
    if (leadEnd >= text.length || text.startsWith("***", leadEnd)) {
      out += text.slice(index, leadEnd);
      index = leadEnd;
      continue;
    }
    out += text.slice(index, leadEnd);
    const masked = maskValueAt(text, leadEnd, false);
    if (masked.end === leadEnd) {
      index = leadEnd;
      continue;
    }
    out += masked.text;
    index = masked.end;
  }
  return out;
}

function maskWordPairs(word: string, depth: number, keepKeyword = false): string {
  if (isWholeQuoted(word)) {
    return `${word[0]}${maskInnerPairs(word.slice(1, -1), depth, keepKeyword)}${word[0]}`;
  }
  return maskInnerPairs(word, depth, keepKeyword);
}

/**
 * A command whose quotes do not parse. Keep the first word when it is a plain command
 * word; every argument becomes `***`. A word that itself holds a quote, a backslash, or
 * an assignment is hidden too, because the secret may be inside that word.
 */
function hideUncertainCommand(text: string): string {
  const match = /^(\s*)(\S+)/u.exec(text);
  if (!match) return "***";
  const lead = match[1]!;
  const word = match[2]!;
  const rest = text.slice(match[0].length);
  const unsafeWord = /[=\\'"]/u.test(word);
  if (rest.length === 0 || unsafeWord) return `${lead}***`;
  return `${lead}${word} ***`;
}

/** True when the value at `start` is already the mask, including a quoted mask. */
function alreadyMasked(text: string, start: number): number | null {
  if (text.startsWith("***", start)) return start + 3;
  const quote = text[start];
  if ((quote === "\"" || quote === "'") && text.startsWith(`${quote}***${quote}`, start)) return start + 5;
  return null;
}

/**
 * `name=value` whose name is a secret word, or `--flag=value` for an exact secret flag.
 * `--password-file` and `--key` paths
 * stay, because the flag name has to be exact and a path flag is left to the home rule.
 * A value that is already `***` is kept. Linear scan, no nested quantifier.
 */
/** True when `nameStart` is the value word of an exact `ssh -o` (spaced or glued). */
function isSshOValueName(text: string, nameStart: number): boolean {
  let cursor = nameStart - 1;
  while (cursor >= 0 && (text[cursor] === "'" || text[cursor] === "\"" || /\s/u.test(text[cursor]!))) cursor -= 1;
  if (cursor < 1 || text[cursor] !== "o" || text[cursor - 1] !== "-") return false;
  const before = cursor >= 2 ? text[cursor - 2]! : "";
  return before === "" || !/[A-Za-z0-9_-]/u.test(before);
}

function maskAssignmentValues(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const equals = text.indexOf("=", index);
    if (equals < 0) { out += text.slice(index); break; }
    let start = equals;
    while (start > 0 && isNameChar(text[start - 1]!)) start -= 1;
    const name = text.slice(start, equals);
    const before = start > 0 ? text[start - 1]! : "";
    let flag = "";
    if (before === "-") {
      let flagStart = start;
      while (flagStart > 0 && /[A-Za-z0-9-]/u.test(text[flagStart - 1]!)) flagStart -= 1;
      if (text.startsWith("--", flagStart)) flag = text.slice(flagStart + 2, equals).toLowerCase();
    }
    const secretFlag = flag.length > 0 && SECRET_FLAGS.has(flag) && !PATH_FLAGS.has(flag);
    const secretAssign = flag.length === 0 && before !== "+"
      && name.length > 0 && isNameStart(name[0]!) && isSecretName(name)
      && !(isSshConfigKeyword(name) && isSshOValueName(text, start));
    if (!secretFlag && !secretAssign) {
      out += text.slice(index, equals + 1);
      index = equals + 1;
      continue;
    }
    out += text.slice(index, equals + 1);
    const valueStart = equals + 1;
    const maskedEnd = alreadyMasked(text, valueStart);
    if (maskedEnd !== null) { out += text.slice(valueStart, maskedEnd); index = maskedEnd; continue; }
    const quote = text[valueStart];
    if ((quote === "\"" || quote === "'") && text[valueStart + 1] === quote) {
      out += quote + quote;
      index = valueStart + 2;
      continue;
    }
    const masked = maskValueAt(text, valueStart, false);
    out += masked.text;
    index = masked.end;
  }
  return out;
}

/** A plain value that is not already `***` and does not start with `--`. Stops before a quote. */
function maskPlainSecret(text: string, start: number): { text: string; end: number } | null {
  if (start >= text.length || text.startsWith("--", start) || text.startsWith("***", start)) return null;
  const quote = text[start];
  if ((quote === "\"" || quote === "'") && text.startsWith(`${quote}***${quote}`, start)) return null;
  if (quote === "\"" || quote === "'") {
    const end = quoteEnd(text, start);
    if (end !== null && text.slice(start + 1, end - 1) === "") return { text: text.slice(start, end), end };
    if (end !== null && text.slice(start + 1, end - 1) === "***") return { text: text.slice(start, end), end };
    if (end !== null) return { text: `${quote}***${quote}`, end };
  }
  let end = start;
  while (end < text.length && !/[\s'"`;&|<>]/u.test(text[end]!)) end += 1;
  if (end === start) return null;
  return { text: "***", end };
}

/**
 * Secrets a structural scan can leave inside a shell-script quote: `TOKEN=...`,
 * `mysql -p...`, and `--password «redacted-secret» Not used on ordinary command text, so a commit
 * message that mentions `--token` is unchanged. Skips a database word glued on with an
 * escaped separator (`text\;mysql`). A database name spelled with backslashes between
 * its letters takes the same path, with its spelling kept.
 */
function maskShellPayload(text: string): string {
  let out = maskAssignmentValues(text);
  let index = 0;
  let next = "";
  const lower = out.toLowerCase();
  while (index < out.length) {
    const mysql = lower.indexOf("mysql", index);
    const maria = lower.indexOf("mariadb", index);
    const escaped = databaseWordAt(out, index);
    let at = -1;
    let nameLength = 0;
    if (mysql >= 0 && (maria < 0 || mysql <= maria)) { at = mysql; nameLength = 5; }
    else if (maria >= 0) { at = maria; nameLength = 7; }
    if (escaped && (at < 0 || index + escaped.length <= at)) {
      at = index;
      nameLength = escaped.length;
    }
    if (at < 0) { next += out.slice(index); break; }
    const before = at > 0 ? out[at - 1]! : "";
    const after = out[at + nameLength] ?? "";
    const escapedSeparator = before === "\\" || (at > 1 && /[;&|]/.test(before) && out[at - 2] === "\\");
    const whole = (at === 0 || !/[A-Za-z0-9_]/.test(before)) && !/[A-Za-z0-9_]/.test(after);
    if (!whole || escapedSeparator) { next += out.slice(index, at + nameLength); index = at + nameLength; continue; }
    let cursor = at + nameLength;
    while (cursor < out.length && /[ \t\u00a0\u3000]/u.test(out[cursor]!)) cursor += 1;
    if (!out.startsWith("-p", cursor) || out[cursor + 2] === "-" || /\s/u.test(out[cursor + 2] ?? " ")) {
      next += out.slice(index, at + nameLength);
      index = at + nameLength;
      continue;
    }
    const valueStart = cursor + 2;
    const masked = maskPlainSecret(out, valueStart);
    if (masked === null || masked.end === valueStart) {
      next += out.slice(index, at + nameLength);
      index = at + nameLength;
      continue;
    }
    next += `${out.slice(index, valueStart)}${masked.text}`;
    index = masked.end;
  }
  out = next;
  next = "";
  index = 0;
  while (index < out.length) {
    if (!(out.startsWith("--", index) && (index === 0 || !/[A-Za-z0-9_-]/u.test(out[index - 1]!)))) {
      next += out[index];
      index += 1;
      continue;
    }
    let end = index + 2;
    while (end < out.length && /[A-Za-z0-9-]/u.test(out[end]!)) end += 1;
    const flag = out.slice(index + 2, end).toLowerCase();
    if (!SECRET_FLAGS.has(flag) || PATH_FLAGS.has(flag) || out[end] === "=") {
      next += out.slice(index, end);
      index = end;
      continue;
    }
    let valueStart = end;
    while (valueStart < out.length && /[ \t]/u.test(out[valueStart]!)) valueStart += 1;
    if (valueStart === end) { next += out.slice(index, end); index = end; continue; }
    const masked = maskPlainSecret(out, valueStart);
    if (masked === null) { next += out.slice(index, end); index = end; continue; }
    next += `${out.slice(index, valueStart)}${masked.text}`;
    index = masked.end;
  }
  return next;
}

function maskOrphanDatabaseArgument(tokens: string[], scriptIndex: number, original: string): void {
  const tail = /['"\\]*$/u.exec(original)?.[0] ?? "";
  const core = original.slice(0, original.length - tail.length);
  const starts = 0;
  const database = databaseWordAt(core, starts);
  const isPlain = /(?:mysql|mariadb)$/iu.test(core);
  if (!database && !isPlain) return;
  const after = nextValueIndex(tokens, scriptIndex);
  if (after === null) return;
  const word = tokens[after]!;
  const at = word.indexOf("-p");
  if (at < 0 || (at > 0 && /[A-Za-z0-9_]/u.test(word[at - 1]!))) return;
  let valueStart = at + 2;
  while (valueStart < word.length && /['"\\]/u.test(word[valueStart]!)) valueStart += 1;
  let valueEnd = valueStart;
  while (valueEnd < word.length && !/[\s'"\\;&|]/u.test(word[valueEnd]!)) valueEnd += 1;
  const value = word.slice(valueStart, valueEnd);
  if (value.length === 0 || value === "***") return;
  tokens[after] = `${word.slice(0, valueStart)}***${word.slice(valueEnd)}`;
}
function sanitizeNestedShellScript(script: string, depth: number): string | null {
  if (!/^"sh[ \t]+-c[ \t]+\\"/u.test(script)) return null;
  // The outer quote never closes, or text is glued past it, so separators after the
  // opening quote are not trustworthy. Hide from that point.
  if (quoteEnd(script, 0) !== script.length) return hideUncertainCommand(script);
  const body = script.slice(1, -1);
  // The close must end the word. A backslash before a quote, or an odd quote count,
  // means the payload's quoting does not resolve; hide that command's arguments.
  const nested = /^(sh[ \t]+-c[ \t]+\\")((?:[^"\\]|\\[\s\S])*?)(\\")(?=$|[ \t;&|\r\n])/u.exec(body);
  if (!nested) return hideUncertainCommand(script);
  const [, prefix, inner, close] = nested;
  const quoteAmbiguity = /\\['"]/u.test(inner!);
  const unbalanced = inner!.split("'").length % 2 === 0 || inner!.split("\"").length % 2 === 0;
  const maskedInner = quoteAmbiguity || unbalanced
    ? hideUncertainCommand(inner!)
    : sanitizeCommandTextAt(inner!, depth + 2);
  const maskedSuffix = sanitizeCommandTextAt(body.slice(nested[0].length), depth + 1, false);
  return `"${prefix}${maskedInner}${close}${maskedSuffix}"`;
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


/** Shell quote delimiters and line continuations have spelling without argument content. */
function* shellWordParts(word: string): Generator<{ start: number; end: number; content: string | null }> {
  let quote: string | null = null;
  for (let start = 0; start < word.length;) {
    const char = word[start]!;
    const next = word[start + 1];
    let end = start + 1;
    let content: string | null = char;
    if (char === "\\" && quote !== "'" && next !== undefined
      && (quote === null || /[\\"$`\n]/u.test(next))) {
      end += 1;
      content = next === "\n" ? null : next;
    } else if (char === '"' || char === "'") {
      if (quote === null || char === quote) {
        quote = quote === null ? char : null;
        content = null;
      }
    } else if (char === "$" && quote !== "'" && next === "(") {
      // The substitution belongs to the password, including any quotes in its script.
      end = substitutionEnd(word, start) ?? word.length;
      content = word.slice(start, end);
    }
    yield { start, end, content };
    start = end;
  }
}

/** Preserve the delimiter bytes and replace each nonempty fragment of the password. */
function maskPasswordSuffix(word: string, offset: number): string {
  let masked = word.slice(0, offset);
  let insideMaskedFragment = false;
  for (const { start, end, content } of shellWordParts(word)) {
    if (end <= offset) continue;
    if (content === null) {
      masked += word.slice(start, end);
      insideMaskedFragment = false;
    } else if (!insideMaskedFragment) {
      masked += "***";
      insideMaskedFragment = true;
    }
  }
  return masked;
}

function maskProxyPassword(word: string): string {
  for (const { content, end } of shellWordParts(word)) {
    if (content === ":") return maskPasswordSuffix(word, end);
  }
  return word;
}

/** Match the first two actual argument characters, then keep their exact source spelling. */
function databaseOption(word: string): { endOfOptions: boolean; passwordAt?: number } {
  // A word without a leading dash or shell syntax cannot be a short option.
  if (!/^[-'"\\]/u.test(word)) return { endOfOptions: false };
  let prefix = "";
  let offset = 0;
  for (const { content, end } of shellWordParts(word)) {
    if (content === null) continue;
    if (prefix === "-p") return { endOfOptions: false, passwordAt: offset };
    if (prefix.length === 2) return { endOfOptions: false };
    prefix += content;
    offset = end;
    if (prefix !== "-" && prefix !== "--" && prefix !== "-p") return { endOfOptions: false };
  }
  return { endOfOptions: prefix === "--" };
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
  if (lower === "-u" || lower === "--user" || lower === "--proxy-user") {
    if (nextWord === undefined || nextWord.startsWith("--")) return { word };
    return { word, next: lower === "--proxy-user" ? maskProxyPassword(nextWord) : maskUserPassToken(nextWord) };
  }
  if (lower.startsWith("--user=")) return { word: `--user=${maskUserPass(word.slice(7))}` };
  const equals = word.indexOf("=");
  if (lower.startsWith("--proxy-user=")) {
    return { word: `${word.slice(0, equals + 1)}${maskProxyPassword(word.slice(equals + 1))}` };
  }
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

function sanitizeCommandTextAt(text: string, depth: number, atCommandStart = true): string {
  // Past the nesting limit the quotes can no longer be trusted. Keep the command word.
  if (depth > MAX_MASK_DEPTH) return hideUncertainCommand(text);
  const scanned = tokenizeCommand(text);
  // A quote or `$(...)` that never closes makes every later separator untrustworthy.
  if (scanned.uncertainFrom !== null) {
    const prefix = text.slice(0, scanned.uncertainFrom);
    const head = prefix.length === 0 ? "" : sanitizeCommandTextAt(prefix, depth);
    return `${head}***`;
  }
  const tokens = scanned.tokens;
  const wordIndexes = tokens
    .map((token, index) => COMMAND_SEPARATOR.test(token) ? -1 : index)
    .filter(index => index >= 0);

  const nestedScriptIndexes = new Set<number>();
  let seenDatabase = false;
  let segmentPort = false;
  let sshSegment = false;
  let portClosed = false;
  let takeValue = false;
  let oHold = false;
  let commandHeld = false;
  let databaseOptions = false;
  let prefixName = "";
  let prefixTake = false;
  let prefixOptsDone = false;
  for (let index = 0; index < tokens.length; index += 1) {
    if (nestedScriptIndexes.has(index)) continue;
    let word = tokens[index]!;
    let keepKeyword = false;
    if (COMMAND_SEPARATOR.test(word)) {
      if (COMMAND_BREAK.test(word)) {
        atCommandStart = true;
        segmentPort = false;
        sshSegment = false;
        portClosed = false;
        takeValue = false;
        oHold = false;
        commandHeld = false;
        databaseOptions = false;
        prefixName = "";
        prefixTake = false;
        prefixOptsDone = false;
      }
      continue;
    }
    const assignmentWord = /^[A-Za-z_][A-Za-z0-9_]*=/u.test(word);
    let prefixHandled = false;
    let consumedPrefixValue = false;
    if (prefixTake && !takeValue) {
      prefixTake = false;
      consumedPrefixValue = true;
      prefixHandled = true;
      if (isDatabaseCommandWord(word) || isPortPCommandWord(word)) {
        prefixName = "";
        prefixOptsDone = false;
        if (isDatabaseCommandWord(word)) {
          if (segmentPort) portClosed = true;
          seenDatabase = true;
          segmentPort = false;
          sshSegment = false;
          takeValue = false;
          oHold = false;
          databaseOptions = true;
          if (atCommandStart && !assignmentWord) atCommandStart = false;
        }
        commandHeld = true;
      }
    } else if (prefixName && !prefixOptsDone && !takeValue && isCommandPrefix(word)) {
      prefixName = prefixBasename(word);
      prefixTake = false;
      prefixOptsDone = false;
      prefixHandled = true;
    } else if (prefixName && !prefixOptsDone && !takeValue && assignmentWord) {
      prefixHandled = true;
    } else if (prefixName && !prefixOptsDone && !takeValue) {
      const action = classifyPrefixOption(prefixName, word);
      if (action === 0) prefixHandled = true;
      else if (action === 1) { prefixTake = true; prefixHandled = true; }
      else if (action === 2) { prefixOptsDone = true; prefixHandled = true; }
      else {
        prefixName = "";
        prefixOptsDone = false;
        // A no-value wrapper flag is only two characters, so the later
        // port-word check would treat it as a bare option and skip ssh.
        if (!atCommandStart && !commandHeld && isPortPCommandWord(word)) {
          segmentPort = true;
          sshSegment = isSshCommandWord(word);
          portClosed = false;
          takeValue = false;
          oHold = false;
          databaseOptions = false;
          prefixHandled = true;
        }
      }
    }
    if (prefixHandled) {
      // Wrapper option or its value: the command word is still ahead.
    } else if (isDatabaseCommandWord(word)) {
      if (segmentPort) portClosed = true;
      seenDatabase = true;
      segmentPort = false;
      sshSegment = false;
      takeValue = false;
      oHold = false;
      databaseOptions = true;
      if (atCommandStart && !/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)) atCommandStart = false;
    } else if (!commandHeld && !takeValue && isCommandPrefix(word)) {
      prefixName = prefixBasename(word);
      prefixTake = false;
      prefixOptsDone = false;
    } else if (atCommandStart && !/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)) {
      atCommandStart = false;
      segmentPort = isPortPCommandWord(word);
      sshSegment = segmentPort && isSshCommandWord(word);
      portClosed = false;
      takeValue = false;
      oHold = false;
      if (!segmentPort) commandHeld = true;
      databaseOptions = seenDatabase && !segmentPort;
    } else if (segmentPort && sshSegment && isSshArgumentOption(word)) {
      takeValue = true;
      oHold = word === "-o";
    } else if (segmentPort && word === "--") {
      segmentPort = false;
      sshSegment = false;
      portClosed = true;
      takeValue = false;
      oHold = false;
      databaseOptions = seenDatabase;
    } else if (segmentPort && isValueTakingOption(word)) {
      takeValue = true;
      oHold = false;
    } else if (segmentPort && (word.startsWith("-") || takeValue)) {
      keepKeyword = takeValue && oHold && !word.startsWith("-");
      takeValue = false;
      oHold = false;
    } else if (segmentPort) {
      segmentPort = false;
      sshSegment = false;
      portClosed = true;
      takeValue = false;
      oHold = false;
      databaseOptions = seenDatabase;
      if (!word.startsWith("-")) commandHeld = true;
    } else if (!portClosed && isPortPCommandWord(word)) {
      const previous = previousWordIndex(tokens, index);
      const prev = previous === null ? "" : tokens[previous]!;
      if (!isBareOption(prev)) {
        segmentPort = true;
        sshSegment = isSshCommandWord(word) && !commandHeld;
        takeValue = false;
        oHold = false;
        databaseOptions = false;
      }
    } else if (databaseOptions) {
      const { endOfOptions, passwordAt } = databaseOption(word);
      if (endOfOptions) databaseOptions = false;
      if (passwordAt !== undefined) {
        tokens[index] = maskPasswordSuffix(word, passwordAt);
        continue;
      }
    }
    if (!consumedPrefixValue && !word.startsWith("-") && !isDatabaseCommandWord(word) && !isPortPCommandWord(word)
      && !isCommandPrefix(word) && !/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word) && !keepKeyword) {
      commandHeld = true;
    }
    if (word === "-c") {
      const previous = previousWordIndex(tokens, index);
      const next = nextValueIndex(tokens, index);
      if (previous !== null && isShellWord(tokens[previous]!) && next !== null) {
        const script = tokens[next]!;
        const originalScript = script;
        const nested = sanitizeNestedShellScript(script, depth);
        if (nested !== null) {
          nestedScriptIndexes.add(next);
          tokens[next] = maskShellPayload(nested);
          maskOrphanDatabaseArgument(tokens, next, originalScript);
        } else if (isWholeQuoted(script) && quoteEnd(script, 0) === script.length) {
          nestedScriptIndexes.add(next);
          const inner = maskShellPayload(sanitizeCommandTextAt(script.slice(1, -1), depth + 1));
          tokens[next] = `${script[0]}${inner}${script[0]}`;
          maskOrphanDatabaseArgument(tokens, next, originalScript);
        } else if (/['"\\]/u.test(script)) {
          nestedScriptIndexes.add(next);
          tokens[next] = hideUncertainCommand(script);
          maskOrphanDatabaseArgument(tokens, next, originalScript);
        }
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
    word = maskWordPairs(word, depth, keepKeyword);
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

  for (const index of wordIndexes) {
    if (!nestedScriptIndexes.has(index)) tokens[index] = maskHomePath(tokens[index]!);
  }
  return tokens.join("");
}

/**
 * Final pass, before the card and the copy summary. It does not tokenize and it
 * only adds masks. Names match by segment, not by substring. Values keep going
 * through a backslash; a quote starts a value that ends at the closer, or at the
 * end of the line when the quote never closes.
 */
const CHAR_SCAN_SEGMENTS = new Set([
  "TOKEN", "TOKENS", "SECRET", "PASSWORD", "PASSWD", "PASS", "PASSPHRASE",
  "APIKEY", "API_KEY", "AUTH", "AUTHORIZATION", "BEARER", "CREDENTIAL", "CREDENTIALS",
]);

function charScanSegments(name: string): string[] {
  const parts: string[] = [];
  let current = "";
  const flush = () => { if (current) { parts.push(current.toUpperCase()); current = ""; } };
  for (let index = 0; index < name.length; index += 1) {
    const char = name[index]!;
    if (char === "_" || char === "-" || char === ".") { flush(); continue; }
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

function hasApiKeyPair(name: string): boolean {
  const parts = charScanSegments(name);
  return parts.some((part, index) => part === "API" && parts[index + 1] === "KEY" && index + 2 === parts.length);
}

function secretScanName(name: string): boolean {
  if (name.length === 0) return false;
  const parts = charScanSegments(name);
  if (parts.length === 1 && parts[0] === "PWD") return false;
  if (hasApiKeyPair(name)) return true;
  const last = parts[parts.length - 1] ?? "";
  if (last === "PASS" || last === "PWD" || last.endsWith("PASSWORD")) return true;
  return parts.some(part => CHAR_SCAN_SEGMENTS.has(part) && !(part === "PASS" && parts.length !== 1));
}

function isScanNameChar(char: string): boolean {
  return /[A-Za-z0-9_.-]/u.test(char);
}

function isScanBoundary(char: string): boolean {
  return !isScanNameChar(char);
}

/**
 * Every database-word end on the line, in order (plain or backslash-escaped spelling,
 * word boundaries as before). Plain `mysql` / `mariadb` hits and escaped spellings each
 * keep a cursor that only moves forward, so a line with many database words stays linear.
 * The character scan starts masking attached `-p` at each end.
 */
function databaseWordEnds(text: string): number[] {
  const ends: number[] = [];
  const lower = text.toLowerCase();
  const n = lower.length;
  let from = 0;
  let mysqlAt = lower.indexOf("mysql", 0);
  let mariaAt = lower.indexOf("mariadb", 0);
  let mysqlDone = mysqlAt < 0;
  let mariaDone = mariaAt < 0;
  let escAt = -1;
  let escEnd = -1;
  let escScan = 0;
  let escDone = text.indexOf("\\") < 0;
  const boundary = (char: string): boolean => !/[A-Za-z0-9_]/u.test(char);
  const pullEscaped = (start: number): void => {
    if (escDone) {
      escAt = -1;
      return;
    }
    if (escAt >= start) return;
    let probe = start > escScan ? start : escScan;
    while (probe < text.length) {
      const char = text[probe]!;
      if (char !== "m" && char !== "M") {
        probe += 1;
        continue;
      }
      const hit = databaseWordAt(text, probe);
      escScan = probe + 1;
      if (hit) {
        escAt = probe;
        escEnd = probe + hit.length;
        return;
      }
      probe += 1;
    }
    escDone = true;
    escAt = -1;
    escScan = text.length;
  };
  while (from < n) {
    if (!mysqlDone && mysqlAt < from) {
      mysqlAt = lower.indexOf("mysql", from);
      if (mysqlAt < 0) mysqlDone = true;
    }
    if (!mariaDone && mariaAt < from) {
      mariaAt = lower.indexOf("mariadb", from);
      if (mariaAt < 0) mariaDone = true;
    }
    let at = -1;
    let length = 0;
    if (mysqlAt >= 0 && (mariaAt < 0 || mysqlAt <= mariaAt)) {
      at = mysqlAt;
      length = 5;
    } else if (mariaAt >= 0) {
      at = mariaAt;
      length = 7;
    }
    if (!escDone) pullEscaped(from);
    if (escAt >= 0 && (at < 0 || escEnd <= at)) {
      const before = escAt > 0 ? text[escAt - 1]! : "";
      const after = text[escEnd] ?? "";
      if (boundary(before) && boundary(after)) ends.push(escEnd);
      from = escEnd;
      continue;
    }
    if (at < 0) break;
    const before = at > 0 ? text[at - 1]! : "";
    const after = text[at + length] ?? "";
    if (boundary(before) && boundary(after)) ends.push(at + length);
    from = Math.max(from + 1, at + length);
  }
  return ends;
}

function lineEnd(text: string, index: number): number {
  let end = index;
  while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end += 1;
  return end;
}

/** Index of the closer for the quote at `open`, or null when it never closes. */
function closerAt(text: string, open: number): number | null {
  const quote = text[open];
  if (quote !== "\"" && quote !== "'") return null;
  for (let index = open + 1; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote === "\"" && char === "\\") { index += 1; continue; }
    if (char === quote) return index;
  }
  return null;
}

interface ValueSpan {
  contentStart: number;
  contentEnd: number;
  resume: number;
}

/**
 * Range to replace with `***`. Null when there is no value or the value is
 * already exactly `***`. `activeQuote` is a quote opened before `start`.
 */
function valueSpan(text: string, start: number, activeQuote: string | null, escapedCloser = false): ValueSpan | null {
  if (start >= text.length) return null;
  if (text.startsWith("--", start)) return null;
  const quote = text[start];
  if (quote === "\"" || quote === "'") {
    const close = closerAt(text, start);
    if (close === null) {
      const end = lineEnd(text, start + 1);
      if (text.slice(start + 1, end) === "***" || end === start + 1) return null;
      return { contentStart: start + 1, contentEnd: end, resume: end };
    }
    if (text.slice(start + 1, close) === "***" || close === start + 1) return null;
    return { contentStart: start + 1, contentEnd: close, resume: close };
  }
  if (activeQuote) {
    let end = start;
    const limit = text.length;
    let foundCloser = false;
    while (end < limit) {
      const char = text[end]!;
      if (activeQuote === "\"" && escapedCloser && char === "\\" && text[end + 1] === activeQuote) {
        if (closesEscapedValue(text, end + 1)) {
          while (end > start && text[end - 1] === "\\") end -= 1;
          foundCloser = true;
          break;
        }
        end += 2;
        continue;
      }
      if (activeQuote === "'" && escapedCloser && char === "\\") { end += end + 1 < text.length ? 2 : 1; continue; }
      if (activeQuote === "\"" && !escapedCloser && char === "\\") { end += end + 1 < text.length ? 2 : 1; continue; }
      if (char === "\n" || char === "\r" || char === activeQuote) break;
      if (char === ")" && !escapedCloser) break;
      end += 1;
    }
    if (!foundCloser && end >= limit) end = lineEnd(text, end);
    if (end === start || (text.slice(start, end) === "***" && text[end] !== ",")) return null;
    return { contentStart: start, contentEnd: end, resume: end };
  }
  let end = start;
  if (text.startsWith("***", start)) {
    const next = text[start + 3] ?? "";
    const next2 = text[start + 4] ?? "";
    const backslashValue = next === "\\" && next2 !== "" && next2 !== "\"" && next2 !== "'"
      && !/[\s;&|\n\r]/u.test(next2);
    if (next !== "," && !backslashValue) return null;
  }
  while (end < text.length) {
    const char = text[end]!;
    if (char === "\\") { end += end + 1 < text.length ? 2 : 1; continue; }
    if (/[\s;&|'"\n\r]/u.test(char)) break;
    end += 1;
  }
  if (end === start || text.slice(start, end) === "***") return null;
  return { contentStart: start, contentEnd: end, resume: end };
}

function openedAsScript(text: string, open: number): boolean {
  let index = open - 1;
  while (index >= 0 && /\s/u.test(text[index]!)) index -= 1;
  if (index < 1 || text[index] !== "c" || text[index - 1] !== "-") return false;
  index -= 2;
  while (index >= 0 && /\s/u.test(text[index]!)) index -= 1;
  const end = index + 1;
  while (index >= 0 && /[A-Za-z0-9_./]/u.test(text[index]!)) index -= 1;
  const word = text.slice(index + 1, end).toLowerCase();
  return word === "sh" || word === "bash" || word.endsWith("/sh") || word.endsWith("/bash");
}

function schemeWordEnd(text: string, index: number): number | null {
  const before = index > 0 ? text[index - 1]! : "";
  if (before !== "" && !isScanBoundary(before) && before !== ":") return null;
  const rest = text.slice(index, index + 6).toLowerCase();
  const word = rest.startsWith("bearer") ? "bearer" : rest.startsWith("basic") ? "basic" : "";
  if (word.length === 0) return null;
  const after = text[index + word.length] ?? "";
  if (after !== "" && isScanNameChar(after)) return null;
  return index + word.length;
}

function maskByCharacterScan(text: string): string {
  const parts: string[] = [];
  let index = 0;
  let copied = 0;
  let quote: string | null = null;
  let quoteAt = -1;
  let innerQuote: string | null = null;
  const mysqlEnds = databaseWordEnds(text);
  let mysqlCursor = 0;
  let seenDatabase = false;
  let portSegment = false;
  let sshSegment = false;
  let portClosed = false;
  let takeValue = false;
  let sshArg = false;
  let oHold = false;
  let oArg = false;
  let commandHeld = false;
  let awaitingCommand = true;
  let prefixName = "";
  let prefixTake = false;
  let prefixOptsDone = false;
  // A port command keeps an attached -p only through its own options: until the first
  // word that does not start with "-" and is not the value of -h/-i/-l. On ssh, the
  // ssh(1) argument options keep the area open through the whole next shell word,
  // including the pieces after "=" or ":". After that word, and after any mysql or
  // mariadb word, attached -p is masked again.
  const gluedTail = (at: number): boolean => at > 0 && !/[\s;&|]/u.test(text[at - 1]!);
  const isWordChar = (char: string): boolean => {
    const code = char.charCodeAt(0);
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
      || code === 95 || code === 45 || code === 46 || code === 47 || code === 92;
  };
  const scanWord = (at: number): string => {
    let end = at;
    while (end < text.length && isWordChar(text[end]!)) end += 1;
    return text.slice(at, end);
  };
  const previousScanWord = (at: number): string => {
    let cursor = at;
    while (cursor > 0 && /[ \t\u00a0\u3000]/.test(text[cursor - 1]!)) cursor -= 1;
    let start = cursor;
    while (start > 0 && isWordChar(text[start - 1]!)) start -= 1;
    return text.slice(start, cursor);
  };
  const push = (end: number) => {
    if (end > copied) parts.push(text.slice(copied, end));
    copied = end;
  };
  const maskSpan = (span: ValueSpan) => {
    push(span.contentStart);
    parts.push("***");
    if (span.contentEnd < span.resume) parts.push(text.slice(span.contentEnd, span.resume));
    copied = span.resume;
    index = span.resume;
  };
  const valueQuote = (): { quote: string | null; escaped: boolean } => {
    if (innerQuote && quote === "\"") return { quote: innerQuote, escaped: true };
    if (quote !== null && quoteAt >= 0 && !openedAsScript(text, quoteAt)) return { quote, escaped: false };
    return { quote: null, escaped: false };
  };
  const spanAt = (start: number) => {
    const chosen = valueQuote();
    return valueSpan(text, start, chosen.quote, chosen.escaped);
  };
  while (index < text.length) {
    const head = text[index]!;
    if (head === ";" || head === "&" || head === "|" || head === "\n" || head === "\r") {
      awaitingCommand = true;
      portSegment = false;
      sshSegment = false;
      sshArg = false;
      oHold = false;
      oArg = false;
      commandHeld = false;
      portClosed = false;
      takeValue = false;
      prefixName = "";
      prefixTake = false;
      prefixOptsDone = false;
    }
    if (mysqlCursor < mysqlEnds.length && index >= mysqlEnds[mysqlCursor]!) {
      seenDatabase = true;
      portSegment = false;
      sshSegment = false;
      sshArg = false;
      oHold = false;
      oArg = false;
      mysqlCursor += 1;
    }
    if (isWordChar(head) && (index === 0 || !isWordChar(text[index - 1]!))) {
      const word = scanWord(index);
      const assignmentWord = /^[A-Za-z_][A-Za-z0-9_]*$/u.test(word) && text[index + word.length] === "=";
      const assignValue = index > 0 && text[index - 1] === "=";
      let prefixHandled = false;
      if (prefixTake && !takeValue) {
        prefixTake = false;
        prefixHandled = true;
        if (isDatabaseCommandWord(word) || isPortPCommandWord(word)) {
          prefixName = "";
          prefixOptsDone = false;
          if (isDatabaseCommandWord(word)) {
            if (portSegment) portClosed = true;
            seenDatabase = true;
            portSegment = false;
            sshSegment = false;
            sshArg = false;
            oHold = false;
            oArg = false;
            takeValue = false;
          }
          commandHeld = true;
          awaitingCommand = false;
        }
      } else if (prefixName && !prefixOptsDone && !takeValue && isCommandPrefix(word)) {
        prefixName = prefixBasename(word);
        prefixTake = false;
        prefixOptsDone = false;
        prefixHandled = true;
      } else if (prefixName && !prefixOptsDone && !takeValue && (assignmentWord || assignValue)) {
        prefixHandled = true;
      } else if (prefixName && !prefixOptsDone && !takeValue) {
        const action = classifyPrefixOption(prefixName, word);
        if (action === 0) prefixHandled = true;
        else if (action === 1) { prefixTake = true; prefixHandled = true; }
        else if (action === 2) { prefixOptsDone = true; prefixHandled = true; }
        else {
          prefixName = "";
          prefixOptsDone = false;
          if (!awaitingCommand && !commandHeld && isPortPCommandWord(word)) {
            portSegment = true;
            sshSegment = isSshCommandWord(word);
            sshArg = false;
            oHold = false;
            oArg = false;
            portClosed = false;
            takeValue = false;
            prefixHandled = true;
          }
        }
      }
      if (prefixHandled) {
        // Wrapper option or its value: the command word is still ahead.
      } else if (isDatabaseCommandWord(word)) {
        if (portSegment) portClosed = true;
        seenDatabase = true;
        portSegment = false;
        sshSegment = false;
        sshArg = false;
        oHold = false;
        oArg = false;
        takeValue = false;
        awaitingCommand = false;
      } else if (portSegment && word === "--") {
        portSegment = false;
        sshSegment = false;
        sshArg = false;
        oHold = false;
        oArg = false;
        portClosed = true;
        takeValue = false;
      } else if (portSegment && sshSegment && isSshArgumentOption(word)) {
        takeValue = true;
        sshArg = true;
        oHold = word === "-o";
        oArg = false;
      } else if (portSegment && isValueTakingOption(word)) {
        takeValue = true;
        sshArg = false;
        oHold = false;
        oArg = false;
      } else if (portSegment && takeValue) {
        oArg = oHold;
        takeValue = false;
        oHold = false;
      } else if (portSegment && sshArg && gluedTail(index)) {
        sshArg = true;
      } else if (portSegment && word.startsWith("-")) {
        takeValue = false;
        sshArg = false;
        oHold = false;
        oArg = false;
      } else if (portSegment) {
        portSegment = false;
        sshSegment = false;
        sshArg = false;
        oHold = false;
        oArg = false;
        portClosed = true;
        takeValue = false;
        if (!word.startsWith("-")) commandHeld = true;
      } else if (!commandHeld && !takeValue && isCommandPrefix(word)) {
        prefixName = prefixBasename(word);
        prefixTake = false;
        prefixOptsDone = false;
      } else if (awaitingCommand) {
        const envAssign = /^[A-Za-z_][A-Za-z0-9_]*$/u.test(word) && text[index + word.length] === "=";
        const assignValue = index > 0 && text[index - 1] === "=";
        if (!envAssign && !assignValue && !word.startsWith("-")) {
          portSegment = isPortPCommandWord(word);
          sshSegment = portSegment && isSshCommandWord(word);
          sshArg = false;
          oHold = false;
          oArg = false;
          portClosed = false;
          takeValue = false;
          if (!portSegment) commandHeld = true;
          awaitingCommand = false;
        }
      } else if (!portClosed && !word.startsWith("-") && isPortPCommandWord(word)
        && /[ \t\u00a0\u3000]/.test(text[index - 1] ?? "") && !isBareOption(previousScanWord(index))) {
        portSegment = true;
        sshSegment = isSshCommandWord(word) && !commandHeld;
        sshArg = false;
        oHold = false;
        oArg = false;
        takeValue = false;
      } else if (!word.startsWith("-") && !isCommandPrefix(word)) {
        commandHeld = true;
        oArg = false;
      }
    }
    const maskP = seenDatabase && !portSegment;
    const before = index > 0 ? text[index - 1]! : "";
    if (maskP && head === "-" && text.startsWith("-p", index) && before !== "-" && !/[A-Za-z0-9_]/u.test(before)) {
      const next = text[index + 2];
      if (next !== undefined && !/[\s-]/u.test(next)) {
        const span = spanAt(index + 2);
        if (span) { maskSpan(span); continue; }
      }
    }
    if (head === "-" && text.startsWith("--", index) && (before === "" || isScanBoundary(before))) {
      let end = index + 2;
      while (end < text.length && /[A-Za-z0-9_.-]/u.test(text[end]!)) end += 1;
      const flag = text.slice(index + 2, end);
      if (flag.length > 0 && secretScanName(flag)) {
        let valueStart = end;
        if (text[valueStart] === "=") valueStart += 1;
        else if (valueStart < text.length && /\s/u.test(text[valueStart]!)) {
          while (valueStart < text.length && /\s/u.test(text[valueStart]!)) valueStart += 1;
        } else valueStart = -1;
        if (valueStart >= 0) {
          const span = spanAt(valueStart);
          if (span) { maskSpan(span); continue; }
        }
      }
      if (end > index) { index = end; continue; }
    }
    const scheme = head === "b" || head === "B" ? schemeWordEnd(text, index) : null;
    if (scheme !== null) {
      let valueStart = scheme;
      while (valueStart < text.length && /\s/u.test(text[valueStart]!)) valueStart += 1;
      if (valueStart > scheme) {
        const span = spanAt(valueStart);
        if (span) { maskSpan(span); continue; }
      }
    }
    const escapedNameSep = text[index - 1] === "\"" && text[index - 2] === "\\";
    const escapedJsonName = escapedNameSep && inEscapedJson(text, index - 2);
    if (/[A-Za-z_]/u.test(text[index]!)
      && (before === "" || isScanBoundary(before))
      && !(escapedNameSep && !escapedJsonName)) {
      let end = index + 1;
      while (end < text.length && isScanNameChar(text[end]!)) end += 1;
      const name = text.slice(index, end);
      let sepAt = end;
      if ((text[end] === "\\" && text[end + 1] === "\"") || ((before === "\"" || before === "'") && text[end] === before)) {
        sepAt = text[end] === "\\" ? end + 2 : end + 1;
      }
      while (sepAt < text.length && (text[sepAt] === "\\" || text[sepAt] === "\"" || /\s/u.test(text[sepAt]!))) sepAt += 1;
      const separator = text[sepAt];
      if ((separator === "=" || separator === ":") && secretScanName(name)
        && !(oArg && separator === "=" && isSshConfigKeyword(name))) {
        let valueStart = sepAt + 1;
        if (escapedJsonName) { while (valueStart < text.length && (text.charCodeAt(valueStart) === 92 || text.charCodeAt(valueStart) === 34 || /\s/u.test(text[valueStart]!))) valueStart += 1; }
        else while (valueStart < text.length && /\s/u.test(text[valueStart]!)) valueStart += 1;
        if (schemeWordEnd(text, valueStart) !== null && separator === ":") {
          index = end;
          continue;
        }
        const activeQ = innerQuote && quote === "\"" ? innerQuote : escapedJsonName ? "\"" : null;
        let span = activeQ ? valueSpan(text, valueStart, activeQ, true) : spanAt(valueStart);
        if (span) {
          let resume = span.resume;
          if (resume < text.length && text.charCodeAt(resume) === 92 && text.charCodeAt(resume + 1) === 34) resume += 2;
          maskSpan({ ...span, resume });
          continue;
        }
      }
      index = end;
      continue;
    }
    const char = text[index]!;
    if (quote === null) {
      if (char === "\\" && index + 1 < text.length) { index += 2; continue; }
      if (char === "\"" || char === "'") { quote = char; quoteAt = index; index += 1; continue; }
      index += 1;
      continue;
    }
    if (quote === "\"" && char === "\\" && (text[index + 1] === "\"" || text[index + 1] === "'")) {
      const nested = text[index + 1]!;
      if (innerQuote === nested) { innerQuote = null; index += 2; continue; }
      if (innerQuote === null && openedAsScript(text, quoteAt)) { innerQuote = nested; index += 2; continue; }
      if (innerQuote === null && quote === "\"") { innerQuote = nested; index += 2; continue; }
    }
    if (quote === "'" && char === "\\") { index += 1; continue; }
    if (char === "\n" || char === "\r") { quote = null; quoteAt = -1; innerQuote = null; index += 1; continue; }
    if (quote === "\"" && char === "\\") {
      const escaped = text[index + 1];
      if (escaped !== undefined && "\"'\\$`\n".includes(escaped)) { index += 2; continue; }
      index += 1;
      continue;
    }
    if (char === quote) { quote = null; quoteAt = -1; innerQuote = null; }
    index += 1;
  }
  push(text.length);
  return parts.join("");
}

export function sanitizeCommandText(text: string): string {
  return maskByCharacterScan(sanitizeCommandTextAt(text, 0));
}
