const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// One harness for the whole file. Creating one per call recompiles the client
// and, across 2000 draws, fills a 2GB heap.
const commandHarness = createToolHarness("ios", {});
const sanitizeCommandText = commandHarness.load("client/turn-details.ts").sanitizeCommandText;

function sanitize(text) {
  return sanitizeCommandText(text);
}

test("secret values, headers, JSON keys, URLs and scripts are masked", () => {
  const cases = [
    // Home paths, including lower-case Windows "users" and a path inside a quoted word.
    ["cat /Users/someone/projects/app/file.ts", "cat ~/projects/app/file.ts"],
    ["cat /home/someone/app/file.ts", "cat ~/app/file.ts"],
    ["cat C:\\Users\\someone\\app\\src\\file.ts", "cat ~/app\\src\\file.ts"],
    ["cat C:/Users/someone/app/file.ts", "cat ~/app/file.ts"],
    ["cat c:\\users\\someone\\app\\file.ts", "cat ~/app\\file.ts"],
    ["cat c:\\Users\\someone\\app\\file.ts", "cat ~/app\\file.ts"],
    ['echo "file /Users/someone/x"', 'echo "file ~/x"'],
    // Assignments: chained, quoted, lower case, export and several in one line.
    ["OPENAI_API_KEY=sk-abc cat file", "OPENAI_API_KEY=*** cat file"],
    ["token=abc run", "token=*** run"],
    ["export GITHUB_TOKEN=abc", "export GITHUB_TOKEN=***"],
    ["A=1 B=2 SECRET_KEY=abc C=3", "A=1 B=2 SECRET_KEY=*** C=3"],
    ["accessToken=abc run", "accessToken=*** run"],
    ["clientSecret=abc run", "clientSecret=*** run"],
    ['TOKEN="abc123" npm test', 'TOKEN="***" npm test'],
    ["TOKEN='abc def' run", "TOKEN='***' run"],
    ["PATH=/usr/bin;TOKEN=abc npm test", "PATH=/usr/bin;TOKEN=*** npm test"],
    ["A=1&&GITHUB_TOKEN=abc run", "A=1&&GITHUB_TOKEN=*** run"],
    // A quoted form body is scanned like an unquoted one.
    ["curl -d 'user=b&password=a' https://x", "curl -d 'user=b&password=***' https://x"],
    // URL query parameters and URL userinfo.
    ["curl \"https://x/cb?token=abc123\"", "curl \"https://x/cb?token=***\""],
    ["curl 'https://x/?a=1&token=abc'", "curl 'https://x/?a=1&token=***'"],
    ["curl https://x/?a=1&token=abc", "curl https://x/?a=1&token=***"],
    ["curl 'https://api.example.com/v1?api_key=abc'", "curl 'https://api.example.com/v1?api_key=***'"],
    ["curl https://user:pass@host/x", "curl https://user:***@host/x"],
    ["curl https://deploy:pa:ss@api/x", "curl https://deploy:***@api/x"],
    ["curl https://user:p@ss@host/x", "curl https://user:***@host/x"],
    ["curl -u user:pass123 https://x", "curl -u user:*** https://x"],
    ["curl -u user:p@ss https://x", "curl -u user:*** https://x"],
    ["curl -u 'deploy:Tr0ub4dor@3' https://api", "curl -u 'deploy:***' https://api"],
    ["curl -uuser:pass123 https://x", "curl -uuser:*** https://x"],
    ["curl --user user:pass123 https://x", "curl --user user:*** https://x"],
    ["curl --user deploy:Tr0ub4dor@3 https://api", "curl --user deploy:*** https://api"],
    ["curl --user=user:pass123 https://x", "curl --user=user:*** https://x"],
    ["curl --user=deploy:Tr0ub4dor@3 https://api", "curl --user=deploy:*** https://api"],
    // Exact secret flags, both forms and case-insensitive names.
    ["tool --token abc123 --verbose", "tool --token *** --verbose"],
    ["tool --TOKEN=abc123 --verbose", "tool --TOKEN=*** --verbose"],
    ["tool --password=hunter2", "tool --password=***"],
    ["tool --passwd abc", "tool --passwd ***"],
    ["tool --apikey abc", "tool --apikey ***"],
    ["tool --secret abc", "tool --secret ***"],
    ["tool --access-token abc", "tool --access-token ***"],
    ["tool --passphrase=abc --decrypt", "tool --passphrase=*** --decrypt"],
    ["tool --passphrase 'abc def' --decrypt f", "tool --passphrase '***' --decrypt f"],
    ["gpg --passphrase abc --decrypt f", "gpg --passphrase *** --decrypt f"],
    ["tool --client-secret=abc", "tool --client-secret=***"],
    ["tool --auth-token abc --verbose", "tool --auth-token *** --verbose"],
    // The extended flags mask a literal value but leave a path to the home-path rule.
    ["tool --private-key abc", "tool --private-key ***"],
    ["tool --key abc", "tool --key ***"],
    ["tool --private-key /home/u/key", "tool --private-key ~/key"],
    ["tool --key=/Users/someone/key", "tool --key=~/key"],
    // Headers, JSON (every key, nested) and two headers in one quoted argument.
    ["curl -H \"X-Api-Key: abc123\" https://x", "curl -H \"X-Api-Key: ***\" https://x"],
    ["curl -d '{\"token\": \"abc123\"}'", "curl -d '{\"token\": \"***\"}'"],
    ["\"api_key\": \"abc123\"", "\"api_key\": \"***\""],
    ["Authorization: Bearer abc.def", "Authorization: Bearer ***"],
    ["curl -H 'Authorization: Basic xyz' https://x", "curl -H 'Authorization: Basic ***' https://x"],
    ["X-Authorization: abc", "X-Authorization: ***"],
    ["X-Api-Key: {abc}", "X-Api-Key: ***}"],
    ["curl -d '{\"user\": \"b\", \"password\": \"pw-1\"}' https://api",
      "curl -d '{\"user\": \"b\", \"password\": \"***\"}' https://api"],
    ["curl -d '{\"username\":\"u\",\"client_secret\":\"cs-2\"}' https://api",
      "curl -d '{\"username\":\"u\",\"client_secret\":\"***\"}' https://api"],
    ["curl -d '{\"data\":{\"token\":\"tk-3\"}}' https://api",
      "curl -d '{\"data\":{\"token\":\"***\"}}' https://api"],
    ["curl -d '{\"password\": \"pw-4\", \"user\": \"b\"}' https://api",
      "curl -d '{\"password\": \"***\", \"user\": \"b\"}' https://api"],
    ["curl -d '[{\"token\":\"abc\"}]'", "curl -d '[{\"token\":\"***\"}]'"],
    ["curl -d '{\"a\":1,\"x-auth-token\":\"t\"}'", "curl -d '{\"a\":1,\"x-auth-token\":\"***\"}'"],
    ["curl -d '{\"accessToken\":\"a\",\"clientSecret\":\"c\",\"authToken\":\"t\"}'",
      "curl -d '{\"accessToken\":\"***\",\"clientSecret\":\"***\",\"authToken\":\"***\"}'"],
    ["curl -d '{\"apiKey\":\"k\"}'", "curl -d '{\"apiKey\":\"***\"}'"],
    ["AUTHORIZATION=Bearer-abc run", "AUTHORIZATION=*** run"],
    ["BEARER=abc run", "BEARER=*** run"],
    ["curl -H 'Content-Type: application/json' -H 'X-Token: t' x",
      "curl -H 'Content-Type: application/json' -H 'X-Token: ***' x"],
    ["curl -H 'X-Api-Key: k, Authorization: Bearer t' x",
      "curl -H 'X-Api-Key: ***' x"],
    // A quoted sh -c script is masked by the same rules.
    ["sh -c \"export TOKEN=abc; run\"", "sh -c \"export TOKEN=***; run\""],
    ["sh -c 'TOKEN=abc run'", "sh -c 'TOKEN=*** run'"],
    ["bash -c \"curl -H 'X-Api-Key: k' x\"", "bash -c \"curl -H 'X-Api-Key: ***' x\""],
    ["echo \"$(tool --token abc)\"", "echo \"$(tool --token ***)\""],
    ["echo \"$(cat /Users/someone/x)\"", "echo \"$(cat ~/x)\""],
    // A whole $(...) value becomes one ***, with no half of its parentheses left.
    ["tool --token $(cat ~/.token)", "tool --token ***"],
    ["TOKEN=$(cat file)", "TOKEN=***"],
    ["tool --token=$(cat ~/.token)", "tool --token=***"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(sanitize(input), expected, input);
  }
});

test("names, flags and values outside the rules are not masked", () => {
  const cases = [
    // Whole-segment rule: PASSAGE/AUTHOR/TOKENISH are not secret names.
    ["PASSAGE=hello", "PASSAGE=hello"],
    ["AUTHOR=someone", "AUTHOR=someone"],
    ["TOKENISH=abc", "TOKENISH=abc"],
    // A segment has to be the whole word. These flags are not secret names.
    ["tool --author=someone", "tool --author=someone"],
    ["tool --author someone", "tool --author someone"],
    ["git log --author=alice", "git log --author=alice"],
    ["git log --author alice", "git log --author alice"],
    ["tool --pass-through value", "tool --pass-through value"],
    ["tool --signing-key abc", "tool --signing-key abc"],
    ["tool --password-file=/home/u/pw", "tool --password-file=***"],
    ["tool --api-key-id=abc", "tool --api-key-id=abc"],
    ["tool --tokenizer foo", "tool --tokenizer foo"],
    ["tool --verbose=true", "tool --verbose=true"],
    ["tool --token --verbose", "tool --token --verbose"],
    // Ordinary commands are unchanged.
    ["npm test", "npm test"],
    ["git diff --stat", "git diff --stat"],
    ["PATH=/usr/bin node app.js", "PATH=/usr/bin node app.js"],
    ["TARGET=release make build", "TARGET=release make build"],
    ["node --test test/a.test.cjs", "node --test test/a.test.cjs"],
    ["grep TOKEN file.txt", "grep TOKEN file.txt"],
    ["fix auth timeout", "fix auth timeout"],
    ["echo PASSWORD", "echo PASSWORD"],
    ["curl https://example.com/api?x=1", "curl https://example.com/api?x=1"],
    // A URL's /home/ is not a home directory, and UNC/Volumes are not in the rule.
    ["curl https://example.com/home/user/page", "curl https://example.com/home/user/page"],
    ["\\\\server\\Users\\name\\x.ts", "\\\\server\\Users\\name\\x.ts"],
    ["/Volumes/someone/x.ts", "/Volumes/someone/x.ts"],
    // A quoted sentence that merely contains a flag is not a flag argument.
    ["git commit -m \"handle --token abc value\"", "git commit -m \"handle --token ***\""],
    // These shapes stay as typed.
    ["curl -u user https://x", "curl -u user https://x"],
    ["GH_PAT=github_pat_abc", "GH_PAT=github_pat_abc"],
    ["app.token=abc run", "app.token=*** run"],
    ["TOKEN+=abc run", "TOKEN+=abc run"],
    ["{\"user\":\"b\",\"name\":\"n\"}", "{\"user\":\"b\",\"name\":\"n\"}"],
    ["Authorization: Bearer", "Authorization: Bearer"],
    ["X-Api-Key:", "X-Api-Key:"],
    ["tool --private-key", "tool --private-key"],
    ["curl -H 'Content-Type: application/json'", "curl -H 'Content-Type: application/json'"],
    ["sh -c \"echo hello\"", "sh -c \"echo hello\""],
    ["echo \"a  b\"   'c d'", "echo \"a  b\"   'c d'"],
    ["  leading and trailing   ", "  leading and trailing   "],
    ["a\t\tb ;; c||d", "a\t\tb ;; c||d"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(sanitize(input), expected, input);
  }
});

test("sanitizing twice does not change the result again", () => {
  const once = sanitize("OPENAI_API_KEY=sk-abc cat /Users/someone/app --token abc");
  assert.equal(sanitize(once), once);
});

test("a long command is masked without hanging", () => {
  const value = "x".repeat(200_000);
  const started = performance.now();
  const masked = sanitize(`API_KEY=${value} --token ${value}`);
  const elapsed = performance.now() - started;
  assert.equal(masked, "API_KEY=*** --token ***");
  assert.ok(elapsed < 1000, `masking 200k characters took ${elapsed.toFixed(1)}ms`);
});

test("a long escaped value past the scan limit keeps its closer and hides the rest of the line without one", () => {
  const BS = String.fromCharCode(92);
  const Q = String.fromCharCode(34);
  const SQ = String.fromCharCode(39);
  const long = "A".repeat(5000);
  const second = "SECOND" + "VAL";
  const escaped = (pw, suffix, quote = Q) => "curl -d " + Q + BS + "{"
    + BS + quote + "password" + BS + quote + ":" + BS + quote + pw + BS + quote + "}"
    + BS + Q + Q + " https://api" + (suffix || "");
  // 有收尾：值变 ***，收尾记号保留，后面说明文字照旧。
  assert.equal(
    sanitize(escaped(long, " TAILTEXT")),
    "curl -d " + Q + BS + "{" + BS + Q + "password" + BS + Q + ":"
      + BS + Q + "***" + BS + Q + "}" + BS + Q + Q + " https://api TAILTEXT",
  );
  // 无收尾：整行剩下的不见。
  assert.equal(
    sanitize("curl -d " + Q + BS + "{" + BS + Q + "password" + BS + Q + ":"
      + BS + Q + long + " TAILTEXT"),
    "curl -d ***",
  );
  // 超长值之后藏的第二个密码仍遮（四种写法）。
  const maskedFirst = "curl -d " + Q + BS + "{" + BS + Q + "password" + BS + Q + ":"
    + BS + Q + "***" + BS + Q + "}" + BS + Q + Q + " https://api";
  assert.equal(sanitize(escaped(long, " --password=" + second + " TAILTEXT")), maskedFirst + " --password=*** TAILTEXT");
  assert.equal(sanitize(escaped(long, " mysql -p" + second + " TAILTEXT")), maskedFirst + " mysql -p*** TAILTEXT");
  assert.equal(sanitize(escaped(long, " TOKEN=" + second + " TAILTEXT")), maskedFirst + " TOKEN=*** TAILTEXT");
  assert.equal(sanitize(escaped(long, "; curl --token=" + second + " TAILTEXT")).includes(second), false);
  // 同一 JSON 后的第二个成员：值被遮，成员名可见。
  const sameJson = "curl -d " + Q + BS + "{" + BS + Q + "password" + BS + Q + ":" + BS + Q + long + BS + Q + ","
    + BS + Q + "token" + BS + Q + ":" + BS + Q + second + BS + Q + "}" + BS + Q + Q + " https://api";
  assert.equal(
    sanitize(sameJson),
    "curl -d " + Q + BS + "{" + BS + Q + "password" + BS + Q + ":" + BS + Q + "***" + BS + Q + ","
      + BS + Q + "token" + BS + Q + ":" + BS + Q + "***" + BS + Q + "}" + BS + Q + Q + " https://api",
  );
  // 值内部假收尾（转义引号后接分号）不算收尾，整值仍遮。
  const fakeTail = "A".repeat(2500) + BS + Q + ";BBBB" + "A".repeat(2500);
  const fakeOut = sanitize(escaped(fakeTail, " TAILTEXT"));
  assert.equal(fakeOut.includes("BBBB"), false, fakeOut);
  // 单引号转义写法同样保留收尾。
  assert.equal(
    sanitize(escaped(long, " TAILTEXT", SQ)),
    "curl -d " + Q + BS + "{" + BS + SQ + "password" + BS + SQ + ":"
      + BS + SQ + "***" + BS + SQ + "}" + BS + Q + Q + " https://api TAILTEXT",
  );
  // 短值仍保留收尾（对照）。
  assert.equal(
    sanitize(escaped("Demo42", " TAILTEXT")),
    "curl -d " + Q + BS + "{" + BS + Q + "password" + BS + Q + ":"
      + BS + Q + "***" + BS + Q + "}" + BS + Q + Q + " https://api TAILTEXT",
  );
});

test("an escaped value past the old limit does not leak its tail at a closing parenthesis", () => {
  const BS = String.fromCharCode(92);
  const Q = String.fromCharCode(34);
  const leak = "LEAK" + "VAL";
  const second = "SECOND" + "VAL";
  const escapedParen = (key, aCount) => "curl -d " + Q + BS + "{"
    + BS + Q + key + BS + Q + ":" + BS + Q + "A".repeat(aCount) + ")" + leak + "B".repeat(50)
    + BS + Q + "}" + BS + Q + Q + " https://api --password=" + second + " TAILTEXT";
  const masked = key => "curl -d " + Q + BS + "{" + BS + Q + key + BS + Q + ":"
    + BS + Q + "***" + BS + Q + "}" + BS + Q + Q + " https://api --password=*** TAILTEXT";
  // 两个键：tokens、api.key。) 在 4096 之后。
  for (const key of ["tokens", "api.key"]) {
    const shown = sanitize(escapedParen(key, 4200));
    assert.equal(shown, masked(key), key);
    assert.equal(shown.includes(leak), false, key);
    assert.equal(shown.includes(second), false, key);
    assert.equal(shown.includes(BS + Q + "}" + BS + Q), true, key);
  }
  // 建议 1：短值同形（) 在 4096 以内）也盖住。
  for (const key of ["tokens", "api.key"]) {
    const shown = sanitize(escapedParen(key, 100));
    assert.equal(shown, masked(key), key);
    assert.equal(shown.includes(leak), false, key);
  }
});

test("the 120-character cut runs after masking", () => {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  const command = `OPENAI_API_KEY=${"x".repeat(300)} tail`;
  const shown = details.truncateCommandLine(command);
  assert.equal(shown, "OPENAI_API_KEY=*** tail");
  assert.ok(!shown.includes("xxxx"), "the cut leaked the value");
  h.unmount(); h.dispose();
});


test("proxy authentication masks only the password in both long-flag forms", () => {
  const cases = [
    ['curl --proxy-user svc:Demo42 https://example.invalid', 'curl --proxy-user svc:*** https://example.invalid'],
    ['curl --proxy-user "svc:Demo 42:@" https://example.invalid', 'curl --proxy-user "svc:***" https://example.invalid'],
    ["curl --proxy-user='svc:Demo 42:@' https://example.invalid", "curl --proxy-user='svc:***' https://example.invalid"],
    ['curl --proxy-user svc https://example.invalid', 'curl --proxy-user svc https://example.invalid'],
    ['curl --proxy-user="svc" https://example.invalid', 'curl --proxy-user="svc" https://example.invalid'],
    ['curl --proxy-user --verbose', 'curl --proxy-user --verbose'],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("only the MySQL and MariaDB command words enable masking a value attached to -p", () => {
  const cases = [
    ["mysql -pSecret123", "mysql -p***"],
    ["/usr/bin/mariadb -p'Demo 42' --port=3306", "/usr/bin/mariadb -p'***' --port=3306"],
    ["LC_ALL=C mysql -P3306 -pDemo42 | psql -p5432", "LC_ALL=C mysql -P3306 -p*** | psql -p***"],
    ["echo before; mariadb -pDemo42; echo -pShow", "echo before; mariadb -p***; echo -p***"],
    ["mysql -p --port=3306", "mysql -p --port=3306"],
    ["mysql -vpDemo42", "mysql -vpDemo42"],
    ["mysql -- -pShow", "mysql -- -p***"],
    ["psql -p5432", "psql -p5432"],
    ["echo mysql -pShow", "echo mysql -p***"],
    ["mysqladmin -pShow", "mysqladmin -pShow"],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("URL credentials redact a password with no username and leave ordinary paths alone", () => {
  const cases = [
    ['curl https://:Demo42@example.invalid/health', 'curl https://:***@example.invalid/health'],
    ['curl "https://:D@emo:42@example.invalid:443/health?ok=1"', 'curl "https://:***@example.invalid:443/health?ok=1"'],
    ['curl https://user@example.invalid:443/health', 'curl https://user@example.invalid:443/health'],
    ['curl https://example.invalid:443/path/:demo@team', 'curl https://example.invalid:443/path/:demo@team'],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("the two-layer sh -c probe preserves escape bytes and following words", () => {
  const cases = [
    [String.raw`sh -c "sh -c \"TOKEN=abc\""`, String.raw`sh -c "sh -c \"TOKEN=***\""`],
    [String.raw`sh -c "sh -c \"TOKEN=Demo42\"; echo inner"; echo outer`, String.raw`sh -c "sh -c \"TOKEN=***\"; echo inner"; echo outer`],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
  for (const [command, expected] of [
    [String.raw`sh -c "sh -c \"TOKEN=Demo42"; echo outer`, String.raw`sh -c ***; echo outer`],
    [String.raw`sh -c "sh -c \"TOKEN=Demo42\""`, String.raw`sh -c "sh -c \"TOKEN=***\""`],
  ]) assert.equal(sanitize(command), expected, command);
  assert.equal(sanitize(String.raw`sh -c "echo sh -c \"ordinary text\""`), String.raw`sh -c "echo sh -c *** text\""`);
  assert.equal(sanitize(String.raw`sh -c "sh -c \"echo ordinary text\""`), String.raw`sh -c "sh -c \"echo ordinary text\""`);
});

// The sample password is fake. The colon and the at sign are escaped so a secret scanner
// cannot rewrite this line; the command text is the same either way.
const sampleUrl = password => `https://\x3a${password}\x40example.invalid/a`;
const maskedUrl = sampleUrl("***");

test("an escape inside a two-layer sh -c payload keeps masking the commands after it", () => {
  const cases = [
    // The escaped close follows payload bytes, not only plain characters.
    [
      String.raw`sh -c "sh -c \"echo \$1\"; curl ` + sampleUrl("Demo42") + `"`,
      String.raw`sh -c "sh -c \"echo \$1\"; curl ` + maskedUrl + `"`,
    ],
    [
      String.raw`sh -c "sh -c \"echo \$1\"; mysql -pDemo42"`,
      String.raw`sh -c "sh -c \"echo \$1\"; mysql -p***"`,
    ],
    [
      String.raw`sh -c "sh -c \"echo \$HOME\" ; curl -u svc:Demo42 https://example.invalid"`,
      String.raw`sh -c "sh -c \"echo \$HOME\" ; curl -u svc:*** https://example.invalid"`,
    ],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("an odd inner single quote keeps its own fragment and masks the commands after it", () => {
  const cases = [
    // The fragment's quoting does not parse, so the fragment is masked too.
    [
      String.raw`sh -c "sh -c \"TOKEN='Demo42\"; curl ` + sampleUrl("Demo42") + `"`,
      String.raw`sh -c "sh -c \"***\"; curl ` + maskedUrl + `"`,
    ],
    [
      String.raw`sh -c "sh -c \"TOKEN='Demo42\"; echo tail`,
      String.raw`sh -c ***`,
    ],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});


test("escaped separators and spaces stay inside the current command's arguments", () => {
  const cases = [
    [String.raw`echo text\;mysql -pShow`, String.raw`echo text\;mysql -p***`],
    [String.raw`echo text\&mariadb -pShow`, String.raw`echo text\&mariadb -p***`],
    [String.raw`echo text\|mysql -pShow`, String.raw`echo text\|mysql -p***`],
    [String.raw`echo text\; mysql -pShow; mysql -pDemo42`, String.raw`echo text\; mysql -p***; mysql -p***`],
    [String.raw`echo text\\; mysql -pDemo42`, String.raw`echo text\\; mysql -p***`],
    [String.raw`mysql -pDemo\ 42 --port=3306`, "mysql -p*** --port=3306"],
    ["echo text\\\nmysql -pShow", "echo text\\\nmysql -p***"],
    ['mysql "--" -pShow', 'mysql "--" -p***'],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("MySQL preserves empty passwords and the quotes around attached password fragments", () => {
  const cases = [
    ['mysql -p""', 'mysql -p""'],
    [`mariadb -p''"" --port=3306`, `mariadb -p''"" --port=3306`],
    [`mysql -pDemo" 42"`, `mysql -p***"***"`],
    [`mysql "-pDemo42"`, `mysql "-p***"`],
    [`mysql "-p"`, `mysql "-p"`],
    [String.raw`mysql -p"Demo\"42"`, `mysql -p"***"`],
    ['mysql -p$(echo "demo")', 'mysql -p***'],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("proxy passwords preserve partial quotes in both long-flag forms", () => {
  const cases = [
    ['curl --proxy-user svc:"Demo 42"', 'curl --proxy-user svc:"***"'],
    ["curl --proxy-user='svc':\"Demo 42\"", "curl --proxy-user='svc':\"***\""],
    ["curl --proxy-user svc:'Demo'42", "curl --proxy-user svc:'***'***"],
    ['curl --proxy-user svc:""', 'curl --proxy-user svc:""'],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("the two-layer sh probe masks a fragment whose quotes do not parse", () => {
  const cases = [
    // The fragment's quoting does not parse, so the credential inside it is masked.
    [String.raw`sh -c "sh -c \"TOKEN='Demo42\""`, String.raw`sh -c "sh -c \"***\""`],
    [String.raw`sh -c "sh -c \"echo TOKEN='Demo42\""`, String.raw`sh -c "sh -c \"echo ***\""`],
    // The outer quote never closes, so the whole script is one uncertain fragment.
    [String.raw`sh -c "sh -c \"echo TOKEN=Demo42"`, String.raw`sh -c ***`],
    [String.raw`sh -c "sh -c \"TOKEN='Demo42'\" mysql -pShow; mysql -pDemo42"`, String.raw`sh -c "sh -c \"TOKEN='***'\" mysql -p***; mysql -p***"`],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("a quote after a backslash does not hide an assignment", () => {
  const command = String.raw`sh -c "sh -c \"echo '\"TOKEN=Demo42'\"& curl --password Demo42"`;
  const shown = sanitize(command);
  assert.equal(shown.includes("Demo42"), false, shown);
});

test("a quoted argument that contains a database password is masked", () => {
  const command = String.raw`sh -c "sh -c \"echo 'mysql -pDemo42'\"& curl --password Demo42"`;
  const shown = sanitize(command);
  assert.equal(shown.includes("Demo42"), false, shown);
});

const uncertainCases = require("./fixtures/uncertain-commands.json");

test("review counterexamples and the real-page group hide every fake credential", () => {
  for (const item of uncertainCases) {
    const shown = sanitize(item.command);
    assert.equal(shown.length > 0, true, item.label);
    assert.equal(item.command.length, item.length, item.label);
    for (const secret of item.hidden) {
      assert.equal(shown.includes(secret), false, `${item.label} still shows ${secret}`);
    }
  }
});

test("random uncertain quoting never leaves the fake password visible", () => {
  const secret = "Demo42";
  const BS = String.fromCharCode(92);
  const colon = String.fromCharCode(58);
  const at = String.fromCharCode(64);
  let state = 0x21f3a6c1;
  const next = () => {
    state = Math.imul(state, 1664525) + 1013904223 >>> 0;
    return state;
  };
  const pick = (list) => list[next() % list.length];
  const quotes = ["", "'", BS + "'", BS + '"', BS];
  const separators = [";", "&&", "||", "|", "&", String.fromCharCode(10), String.fromCharCode(0xa0) + ";", String.fromCharCode(0x3000) + ";"];
  const payloads = [
    () => "mysql -p" + secret,
    () => "TOKEN=" + secret,
    () => "API_KEY=" + secret,
    () => "OPENAI_API_KEY=" + secret,
    () => "prefix MY_API_KEY=" + secret,
    () => "myApiKey=" + secret,
    () => "token:aa," + secret,
    () => '{"app.token":"' + secret + '"}',
    () => '{"api.key":"' + secret + '","name":"visible"}',
    () => "curl --password " + secret,
    () => "curl https" + colon + "//" + colon + secret + at + "example.invalid/a",
  ];
  // Fixed seed 0x21f3a6c1. 2000 draws.
  for (let draw = 0; draw < 2000; draw += 1) {
    const payload = pick(quotes) + pick(payloads)() + pick(quotes);
    const Q = String.fromCharCode(34);
    const command = "sh -c " + Q + "sh -c " + BS + Q + "echo " + pick(quotes) + payload + BS + Q + pick(separators) + " " + pick(payloads)() + Q;
    assert.equal(sanitize(command).includes(secret), false, `draw ${draw}`);
  }
});

test("draw 196 and two plain commands stay within the character scan", () => {
  const secret = "Demo42";
  const BS = String.fromCharCode(92);
  const colon = String.fromCharCode(58);
  const at = String.fromCharCode(64);
  let state = 0x21f3a6c1;
  const next = () => {
    state = Math.imul(state, 1664525) + 1013904223 >>> 0;
    return state;
  };
  const pick = (list) => list[next() % list.length];
  const quotes = ["", "'", BS + "'", BS + '"', BS];
  const separators = [";", "&&", "||", "|", "&", "\n", "\u00a0;", "\u3000;"];
  const payloads = [
    () => "mysql -p" + secret,
    () => "TOKEN=" + secret,
    () => "API_KEY=" + secret,
    () => "OPENAI_API_KEY=" + secret,
    () => "prefix MY_API_KEY=" + secret,
    () => "myApiKey=" + secret,
    () => "token:aa," + secret,
    () => '{"app.token":"' + secret + '"}',
    () => '{"api.key":"' + secret + '","name":"visible"}',
    () => "curl --password " + secret,
    () => "curl https" + colon + "//" + colon + secret + at + "example.invalid/a",
  ];
  let command = "";
  for (let draw = 0; draw <= 196; draw += 1) {
    const payload = pick(quotes) + pick(payloads)() + pick(quotes);
    const Q = String.fromCharCode(34);
    command = "sh -c " + Q + "sh -c " + BS + Q + "echo " + pick(quotes) + payload + BS + Q + pick(separators) + " " + pick(payloads)() + Q;
  }
  assert.equal(sanitize(command).includes(secret), false, command);
  assert.equal(sanitize("tool --TOKEN=*** --verbose"), "tool --TOKEN=*** --verbose");
  assert.equal(
    sanitize("git commit -m \"handle --token abc value\""),
    "git commit -m \"handle --token ***\"",
  );
});

test("quoted values and attached database passwords keep the whole value", () => {
  const BS = String.fromCharCode(92);
  const cases = [
    [`mysql -- -pabc${BS}Demo42`, "mysql -- -p***"],
    [`echo mysql -pabc${BS}Demo42`, "echo mysql -p***"],
    [`echo "curl --password abc${BS}Demo42"`, "echo \"curl --password ***\""],
    [`echo "curl --token abc${BS}Demo42"`, "echo \"curl --token ***\""],
    ["echo \"curl --password Demo42 Leftover9\"", "echo \"curl --password ***\""],
    ["echo \"curl --token Demo42 Leftover9\"", "echo \"curl --token ***\""],
    ["echo \"TOKEN=abc;Demo42\"", "echo \"TOKEN=***\""],
    ["echo \"SECRET_KEY=abc;Demo42 more\"", "echo \"SECRET_KEY=***\""],
    ["curl -H \"Bearer Demo42\"", "curl -H \"Bearer ***\""],
    ["curl -H \"Basic Demo42\"", "curl -H \"Basic ***\""],
    ["echo \"curl --api-key Demo42\"", "echo \"curl --api-key ***\""],
    ["echo \"curl --pass Demo42\"", "echo \"curl --pass ***\""],
    ["echo \"curl --passphrase Demo42 Leftover9\"", "echo \"curl --passphrase ***\""],
    ["echo \"TOKEN=Demo42", "echo ***"],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
  const nested = "sh -c \"echo \\\"curl --password Demo42 Leftover9\\\"\"";
  const shown = sanitize(nested);
  assert.equal(shown.includes("Demo42"), false, shown);
  assert.equal(shown.includes("Leftover9"), false, shown);
});

test("ordinary commands are not masked across 2000 seeded draws", () => {
  let state = 0x21f3a6c1;
  const next = () => {
    state = Math.imul(state, 1664525) + 1013904223 >>> 0;
    return state;
  };
  const pick = (list) => list[next() % list.length];
  const commands = ["git", "ls", "cat", "echo", "npm", "node", "make", "head", "wc", "ssh-keygen"];
  const words = ["status", "diff", "show", "log", "main", "readme", "hello", "world", "file", "src", "build", "left", "right", "line", "primary_key"];
  const flags = ["--stat", "--verbose", "--oneline", "-n", "-l", "--keyboard", "--pass-through"];
  const assigns = ["PATH=/usr/bin", "TARGET=release", "MODE=fast", "JOBS=4"];
  for (const command of [
    "ssh-keygen -t ed25519",
    "tool --keyboard us",
    "select primary_key from t",
    "tool --pass-through value",
  ]) assert.equal(sanitize(command), command, command);
  for (let draw = 0; draw < 2000; draw += 1) {
    const command = `${pick(commands)} ${pick(flags)} ${pick(words)} ${pick(words)}; ${pick(assigns)} ${pick(commands)} ${pick(words)}`;
    assert.equal(sanitize(command), command, `ordinary draw ${draw}`);
  }
});

test("an api key name is masked when other words precede it inside quotes", () => {
  const cases = [
    ["echo \"export OPENAI_API_KEY=Demo42\"", "echo \"export OPENAI_API_KEY=***\""],
    ["echo \"prefix OPENAI_API_KEY=Demo42\"", "echo \"prefix OPENAI_API_KEY=***\""],
    ["git commit -m \"set OPENAI_API_KEY=Demo42\"", "git commit -m \"set OPENAI_API_KEY=***\""],
    ["echo \"export MY_API_KEY=Demo42\"", "echo \"export MY_API_KEY=***\""],
    ["echo \"prefix myApiKey=Demo42\"", "echo \"prefix myApiKey=***\""],
    ["echo \"export ANTHROPIC_API_KEY=Demo42\"", "echo \"export ANTHROPIC_API_KEY=***\""],
    ["tool --api.key=Demo42", "tool --api.key=***"],
    ["curl --api.key Demo42", "curl --api.key ***"],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("a quoted colon value and a dotted JSON key keep the whole secret", () => {
  const cases = [
    ["echo \"token: aa,Demo42\"", "echo \"token: ***\""],
    ["echo \"password: aa,Demo42\"", "echo \"password: ***\""],
    ["echo \"api_key: aa,Demo42\"", "echo \"api_key: ***\""],
    ["echo \"Authorization: aa,Demo42\"", "echo \"Authorization: ***\""],
    ["curl -H \"X-Token: aa,Demo42\"", "curl -H \"X-Token: ***\""],
    ["echo \"x-api-key: aa,Demo42\"", "echo \"x-api-key: ***\""],
    ["{\"api.key\":\"Demo42\"}", "{\"api.key\":\"***\"}"],
    ["{\"app.token\":\"Demo42\"}", "{\"app.token\":\"***\"}"],
    ["{\"user.password\":\"Demo42\"}", "{\"user.password\":\"***\"}"],
    ["{\"client.secret\":\"Demo42\"}", "{\"client.secret\":\"***\"}"],
    ["{\"db.password\":\"Demo42\"}", "{\"db.password\":\"***\"}"],
    ["{\"my.api.key\":\"Demo42\"}", "{\"my.api.key\":\"***\"}"],
    ["{\"access.token\":\"Demo42\"}", "{\"access.token\":\"***\"}"],
    ["curl -d '{\"app.token\":\"Demo42\",\"name\":\"visible\"}'", "curl -d '{\"app.token\":\"***\",\"name\":\"visible\"}'"],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("draw 800 keeps a colon value that sits after a backslash inside single quotes", () => {
  const secret = "Demo42";
  const BS = String.fromCharCode(92);
  const colon = String.fromCharCode(58);
  const at = String.fromCharCode(64);
  let state = 0x21f3a6c1;
  const next = () => {
    state = Math.imul(state, 1664525) + 1013904223 >>> 0;
    return state;
  };
  const pick = (list) => list[next() % list.length];
  const quotes = ["", "'", BS + "'", BS + '"', BS];
  const separators = [";", "&&", "||", "|", "&", String.fromCharCode(10), String.fromCharCode(0xa0) + ";", String.fromCharCode(0x3000) + ";"];
  const payloads = [
    () => "mysql -p" + secret,
    () => "TOKEN=" + secret,
    () => "API_KEY=" + secret,
    () => "OPENAI_API_KEY=" + secret,
    () => "prefix MY_API_KEY=" + secret,
    () => "myApiKey=" + secret,
    () => "token:aa," + secret,
    () => '{"app.token":"' + secret + '"}',
    () => '{"api.key":"' + secret + '","name":"visible"}',
    () => "curl --password " + secret,
    () => "curl https" + colon + "//" + colon + secret + at + "example.invalid/a",
  ];
  let command = "";
  for (let draw = 0; draw <= 800; draw += 1) {
    const payload = pick(quotes) + pick(payloads)() + pick(quotes);
    const Q = String.fromCharCode(34);
    command = "sh -c " + Q + "sh -c " + BS + Q + "echo " + pick(quotes) + payload + BS + Q + pick(separators) + " " + pick(payloads)() + Q;
  }
  assert.equal(command.includes("token:aa," + secret), true);
  assert.equal(sanitize(command).includes(secret), false);
});

test("a backslash-escaped mysql or mariadb command word keeps its spelling and masks -p", () => {
  const cases = [
    [String.raw`m\ysql -pDemo42`, String.raw`m\ysql -p***`],
    [String.raw`my\sql -pDemo42`, String.raw`my\sql -p***`],
    [String.raw`maria\db -pDemo42`, String.raw`maria\db -p***`],
    [String.raw`m\ysql -P3306 -pDemo42`, String.raw`m\ysql -P3306 -p***`],
    [String.raw`echo m\ysql -pDemo42`, String.raw`echo m\ysql -p***`],
    [String.raw`sh -c 'm\ysql -pDemo42'`, String.raw`sh -c 'm\ysql -p***'`],
    [String.raw`echo "m\ysql -pDemo42"`, String.raw`echo "m\ysql -p***"`],
    ["mysql -pDemo42", "mysql -p***"],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("escaped command lookalikes and backslash paths are not database commands", () => {
  const cases = [
    ["psql -p5432", "psql -p5432"],
    [String.raw`grep 'a\.b' file.txt`, String.raw`grep 'a\.b' file.txt`],
    [String.raw`my\tool -p5432`, String.raw`my\tool -p5432`],
    [String.raw`m\ysqladmin -pShow`, String.raw`m\ysqladmin -pShow`],
    [String.raw`m\ysql -P3306`, String.raw`m\ysql -P3306`],
    [String.raw`cat D:\tools\file.txt`, String.raw`cat D:\tools\file.txt`],
    [String.raw`m\ysql --port 3306`, String.raw`m\ysql --port 3306`],
    ["mysql -P3306 -h localhost", "mysql -P3306 -h localhost"],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

test("password environment names and dotted pass endings are masked", () => {
  const cases = [
    ["MYSQL_PWD=Demo42 run", "MYSQL_PWD=*** run"],
    ["PGPASSWORD=Demo42 psql", "PGPASSWORD=*** psql"],
    ["export MYSQL_PWD=Demo42", "export MYSQL_PWD=***"],
    ["user.pass=Demo42 run", "user.pass=*** run"],
    ["app.db.pass=Demo42 run", "app.db.pass=*** run"],
    ["PWD=/home/runner/work", "PWD=~/work"],
    ["password_file=/tmp/pw.txt", "password_file=***"],
    ["app.password_file=/tmp/pw.txt", "app.password_file=***"],
    ["mysql -P3306 -h localhost", "mysql -P3306 -h localhost"],
    ["tool --password-file=/tmp/pw.txt", "tool --password-file=***"],
    [String.raw`curl -d "{\"pass\":\"a\";b\"}" https://api`, String.raw`curl -d "{\"pass\":\"***\"}" https://api`],
    [String.raw`curl -d "{\"pass\":\"a\"|b\"}" https://api`, String.raw`curl -d "{\"pass\":\"***\"}" https://api`],
    [String.raw`curl -d "{\"pass\":\"a\"&b\"}" https://api`, String.raw`curl -d "{\"pass\":\"***\"}" https://api`],
    [String.raw`curl -d \"{\\\"pass\\\":\\\"a\\\",b\\\"}\" https://api`, String.raw`curl -d \"{\\\"pass\\\":\\\"***\\\"}\" https://api`],
    [String.raw`curl -d \"{\\\"token\\\":\\\"Demo42\\\"}\" https://api`, String.raw`curl -d \"{\\\"token\\\":\\\"***\\\"}\" https://api`],
    [String.raw`curl -d \"{\\\"token\\\":\\\"a\\\\\\\"b\\\"}\" https://api`, String.raw`curl -d \"{\\\"token\\\":\\\"***\\\"}\" https://api`],
    [String.raw`curl -d \"{\\\"token\\\":\\\"ab\\\\\\\"cd\\\",\\\"x\\\":1}\" https://api`, String.raw`curl -d \"{\\\"token\\\":\\\"***\\\",\\\"x\\\":1}\" https://api`],
    [String.raw`git commit -m "fix \"token\": parsing"`, String.raw`git commit -m "fix \"token\": parsing"`],
    [String.raw`curl -d "{\"user\":\"b\",\"password\":\"Demo42\"}" https://api`, String.raw`curl -d "{\"user\":\"b\",\"password\":\"***\"}" https://api`],
    [String.raw`curl -d "{\"name\":\"visible\"}" https://api`, String.raw`curl -d "{\"name\":\"visible\"}" https://api`],
    ["cat \"my password file.txt\"", "cat \"my password file.txt\""],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});
