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
    ["LC_ALL=C mysql -P3306 -pDemo42 | psql -p5432", "LC_ALL=C mysql -P3306 -p*** | psql -p5432"],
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

// r24 甲：同一行里后面命令紧贴写的 -p 端口（ssh、psql 等）不再被连带遮；
// 数据库命令自己的密码、以及后面再次出现的数据库命令照遮。
test("a later non-database -p port on the same line stays, database passwords still mask", () => {
  const cases = [
    // 后面非数据库命令的 -p 端口原样（空间另起命令、管道、分号、&&、|| 各种分隔）。
    ["mysql -pDemo42 ssh -p22 host", "mysql -p*** ssh -p22 host"],
    [String.raw`m\ysql -pDemo42 ssh -p22 host`, String.raw`m\ysql -p*** ssh -p22 host`],
    ["mariadb -pDemo42 | psql -p5432", "mariadb -p*** | psql -p5432"],
    ["mysql -pDemo42; ssh -p22 host", "mysql -p***; ssh -p22 host"],
    ["mysql -pDemo42 && ssh -p22 host", "mysql -p*** && ssh -p22 host"],
    ["mysql -pDemo42 || curl -p8080 x", "mysql -p*** || curl -p*** x"],
    ["mysql -pDemo42\necho -pShow", "mysql -p***\necho -p***"],
    // 引号里层（sh -c）同样收窄。
    [String.raw`sh -c 'mysql -pDemo42; ssh -p22 host'`, String.raw`sh -c 'mysql -p***; ssh -p22 host'`],
    [String.raw`sh -c "mysql -pDemo42 | psql -p5432"`, String.raw`sh -c "mysql -p*** | psql -p5432"`],
    // 空格写法的 -p 端口本来就原样，保持不变。
    ["mysql -pDemo42 ssh -p 22 host", "mysql -p*** ssh -p 22 host"],
    // 大写 -P 端口原样。
    ["mysql -P3306 -pDemo42 ssh -P22 host", "mysql -P3306 -p*** ssh -P22 host"],
    // 漏遮反证：数据库命令自己的密码仍遮（含分隔后又跟数据库命令，两处都遮）。
    ["mysql -pFirst42 | mysql -pSecond42", "mysql -p*** | mysql -p***"],
    ["mysql -pFirst42 ssh -p22 host; mariadb -pSecond42", "mysql -p*** ssh -p22 host; mariadb -p***"],
    [String.raw`mysql -pFirst42 & m\ysql -pSecond42`, String.raw`mysql -p*** & m\ysql -p***`],
    ["echo x; mysql -pDemo42 -pOther42", "echo x; mysql -p*** -p***"],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

// r24 甲返工一：同一条数据库命令里，库名（位置参数）后面的紧贴 -p 仍是这条命令自己的密码，
// 两处都遮；不认识的普通词不再当新命令关窗。只有分隔符、或已知把 -p 当端口的命令
// （ssh、psql、nc 等清单）出现时才关窗。
test("a database name or unknown word still masks a later -p value in the same command", () => {
  const cases = [
    // REVIEW 必改 1 的 4 条：库名、-h 夹在中间，第二处紧贴 -p 密码两处都遮。
    ["mysql -pFirst42 mydb -pSecond42", "mysql -p*** mydb -p***"],
    ["mariadb -pFirst42 mydb -pSecond42", "mariadb -p*** mydb -p***"],
    [String.raw`m\ysql -pFirst42 mydb -pSecond42`, String.raw`m\ysql -p*** mydb -p***`],
    ["mysql -pFirst42 mydb -h db.example -pSecond42", "mysql -p*** mydb -h db.example -p***"],
    // 漏遮反证：不认识的命令词不关窗，其后紧贴 -p 仍按数据库命令自己的密码遮。
    ["mysql -pFirst42 frobnicate -pSecond42", "mysql -p*** frobnicate -p***"],
    // 引号密码后面空格接 ssh：密码星号、ssh 端口 22 保留（REVIEW 必改 2）。
    ["mysql -p'Quoted42' ssh -p22 host", "mysql -p'***' ssh -p22 host"],
    ['mysql -p"Quoted42" ssh -p22 host', 'mysql -p"***" ssh -p22 host'],
    ["mysql -p'Quoted 42' ssh -p22 host", "mysql -p'***' ssh -p22 host"],
    // 已知 -p 端口命令的路径形式也关窗（REVIEW 建议项）。
    ["mysql -pDemo42 /usr/bin/ssh -p22 host", "mysql -p*** /usr/bin/ssh -p22 host"],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

// r24 甲返工二：-p 不是端口的命令不再关窗。同一条 mysql 后面，这些词之后的紧贴 -p
// 仍是这条数据库命令自己的密码（或基线会遮的粘连值），两处都遮。mongosh -p 就是密码。
// ssh／psql／nc／ncat／redis-cli 的 -p 仍是端口，原样留下。
test("a non-port -p command after mysql still masks the later attached -p", () => {
  const cases = [
    ["mysql -pFirst42 scp -pSecond42", "mysql -p*** scp -p***"],
    ["mysql -pFirst42 sftp -pSecond42", "mysql -p*** sftp -p***"],
    ["mysql -pFirst42 curl -pSecond42", "mysql -p*** curl -p***"],
    ["mysql -pFirst42 socat -pSecond42", "mysql -p*** socat -p***"],
    ["mysql -pFirst42 mongosh -pSecond42", "mysql -p*** mongosh -p***"],
    ["mysql -pFirst42 telnet -pSecond42", "mysql -p*** telnet -p***"],
    ["mysql -pFirst42 ftp -pSecond42", "mysql -p*** ftp -p***"],
    ["mysql -pFirst42 wget -pSecond42", "mysql -p*** wget -p***"],
    ["mysql -pFirst42 /usr/bin/curl -pSecond42", "mysql -p*** /usr/bin/curl -p***"],
    ["mysql -pFirst42 /usr/local/bin/wget -pSecond42", "mysql -p*** /usr/local/bin/wget -p***"],
    ["mysql -pFirst42 /opt/bin/mongosh -pSecond42", "mysql -p*** /opt/bin/mongosh -p***"],
    ["mysql -pFirst42 curl -s -o out -pSecond42", "mysql -p*** curl -s -o out -p***"],
    ["mysql -pFirst42 wget -O out -pSecond42", "mysql -p*** wget -O out -p***"],
    ["mysql -pFirst42 mongosh --username app -pSecond42", "mysql -p*** mongosh --username app -p***"],
    ["mysql -pFirst42 scp -r -pSecond42", "mysql -p*** scp -r -p***"],
    ["mysql -pFirst42 CURL -pSecond42", "mysql -p*** CURL -p***"],
    ["mysql -pFirst42 ssh -p22 host", "mysql -p*** ssh -p22 host"],
    ["mysql -pFirst42 psql -p5432", "mysql -p*** psql -p5432"],
    ["mysql -pFirst42 nc -p22 host", "mysql -p*** nc -p22 host"],
    ["mysql -pFirst42 ncat -p22 host", "mysql -p*** ncat -p22 host"],
    ["mysql -pFirst42 redis-cli -p6379", "mysql -p*** redis-cli -p6379"],
    ["mysql -pFirst42 /usr/bin/ssh -p22 host", "mysql -p*** /usr/bin/ssh -p22 host"],
  ];
  const misses = [];
  for (const [command, expected] of cases) {
    const actual = sanitize(command);
    if (actual !== expected) misses.push(command + " => " + actual);
  }
  assert.equal(misses.join("\n"), "", misses.join("\n"));
});

// r24 甲返工三：见过数据库命令后，分隔符只切段，不关窗。非端口命令段的紧贴 -p 仍遮。
// 下面每行的星号个数是基线 7a80e178 实跑得到的，新输出不得少。
test("a non-port command after a separator still masks an attached -p", () => {
  const cases = [
    ["mysql -pFirst42 | curl -pSecond42", "mysql -p*** | curl -p***", 2],
    ["mysql -pFirst42 | mongosh -pSecond42", "mysql -p*** | mongosh -p***", 2],
    ["mysql -pFirst42; curl -pSecond42", "mysql -p***; curl -p***", 2],
    ["mysql -pFirst42 && wget -pSecond42", "mysql -p*** && wget -p***", 2],
    ["mysql -pFirst42 || curl -p8080 x", "mysql -p*** || curl -p*** x", 2],
    ["mysql -pFirst42 mydb -pSecond42", "mysql -p*** mydb -p***", 2],
    ["mariadb -pFirst42 mydb -pSecond42", "mariadb -p*** mydb -p***", 2],
    [String.raw`m\ysql -pFirst42 mydb -pSecond42`, String.raw`m\ysql -p*** mydb -p***`, 2],
    ["mysql -p'Quoted42' mydb -pSecond42", "mysql -p'***' mydb -p***", 2],
    ['mysql -p"Quoted42" wget -pSecond42', 'mysql -p"***" wget -p***', 2],
    ["mysql -pFirst42 | mysql -pSecond42", "mysql -p*** | mysql -p***", 2],
    ["mysql -pFirst42; mariadb -pSecond42", "mysql -p***; mariadb -p***", 2],
    ["mysql -pFirst42 && mariadb -pSecond42", "mysql -p*** && mariadb -p***", 2],
    ["mysql -pFirst42 frobnicate -pSecond42", "mysql -p*** frobnicate -p***", 2],
    ["mysql -pFirst42 /usr/bin/curl -pSecond42", "mysql -p*** /usr/bin/curl -p***", 2],
    ["mysql -pFirst42 curl -s -o out -pSecond42", "mysql -p*** curl -s -o out -p***", 2],
    ["sh -c 'mysql -pFirst42 | curl -pSecond42'", "sh -c 'mysql -p*** | curl -p***'", 2],
    ["mysql -pFirst42\nwget -pSecond42", "mysql -p***\nwget -p***", 2],
    ["echo before; mariadb -pDemo42; echo -pShow", "echo before; mariadb -p***; echo -p***", 2],
    ["mysql -pFirst42 | curl -pSecond42 | wget -pThird42", "mysql -p*** | curl -p*** | wget -p***", 3],
    [String.raw`m\ysql -pFirst42; mongosh -pSecond42`, String.raw`m\ysql -p***; mongosh -p***`, 2],
    ["mysql -p'Quoted 42' && curl -pSecond42", "mysql -p'***' && curl -p***", 2],
    ["mysql -pDemo42\necho -pShow", "mysql -p***\necho -p***", 2],
    ["mysql -h ssh -pSecret42", "mysql -h ssh -p***", 1],
  ];
  for (const [command, expected, baselineStars] of cases) {
    const actual = sanitize(command);
    const stars = actual.split("***").length - 1;
    assert.equal(actual, expected, command);
    assert.ok(stars >= baselineStars, command + " stars " + stars + " < baseline " + baselineStars);
  }
});

// 端口清单命令段的 -p 可以比基线少。基线个数写在第三列，仅作对照，不要求不少于它。
test("a port-command segment keeps its attached -p and a later non-port command masks again", () => {
  const cases = [
    ["mysql -pFirst42 ssh -p22 host", "mysql -p*** ssh -p22 host", 2],
    ["mariadb -pDemo42 | psql -p5432", "mariadb -p*** | psql -p5432", 2],
    ["mysql -pFirst42 | nc -p22 host", "mysql -p*** | nc -p22 host", 2],
    ["mysql -pFirst42 && ncat -p22 host", "mysql -p*** && ncat -p22 host", 2],
    ["mysql -pFirst42; redis-cli -p6379", "mysql -p***; redis-cli -p6379", 2],
    ["mysql -pFirst42 /usr/bin/ssh -p22 host", "mysql -p*** /usr/bin/ssh -p22 host", 2],
    ["mysql -pFirst42 ssh -p22 | curl -pSecond42", "mysql -p*** ssh -p22 | curl -p***", 3],
    ["mysql -pFirst42 | psql -p5432 | wget -pSecond42", "mysql -p*** | psql -p5432 | wget -p***", 3],
    ["LC_ALL=C mysql -P3306 -pDemo42 | psql -p5432", "LC_ALL=C mysql -P3306 -p*** | psql -p5432", 2],
  ];
  for (const [command, expected, baselineStars] of cases) {
    const actual = sanitize(command);
    const stars = actual.split("***").length - 1;
    assert.equal(actual, expected, command);
    assert.ok(stars <= baselineStars, command);
  }
});

// r24 甲返工四：端口段豁免到下一个数据库命令名为止。复审三每一条密码都要遮。
// 第三列是基线 7a80e178 实跑的星号个数；这些行新输出与基线相同，不得少。
test("a database name ends a port exemption and does not mask fewer than the baseline", () => {
  const cases = [
    ["ssh -p22 host mysql -pSecret", "ssh -p22 host mysql -p***", 1],
    ["ssh host mysql -pSecret", "ssh host mysql -p***", 1],
    ["ssh -p22 host mysql -p'Quoted 42'", "ssh -p22 host mysql -p'***'", 1],
    [String.raw`ssh -p22 host m\ysql -pSecret`, String.raw`ssh -p22 host m\ysql -p***`, 1],
    ["ssh -p22 host /usr/bin/mariadb -pSecret", "ssh -p22 host /usr/bin/mariadb -p***", 1],
    ["psql -p5432 -c 'select 1' mysql -pSecret", "psql -p5432 -c 'select 1' mysql -p***", 1],
    ["redis-cli -p6379 ping mysql -pSecret", "redis-cli -p6379 ping mysql -p***", 1],
    ["nc -p22 host mysql -pSecret", "nc -p22 host mysql -p***", 1],
    ["ncat -p22 host mysql -pSecret", "ncat -p22 host mysql -p***", 1],
    ["mysql -pFirst42 | ssh host mysql -pSecond42", "mysql -p*** | ssh host mysql -p***", 2],
    ["ssh -p22 host env mysql -pSecond42", "ssh -p22 host env mysql -p***", 1],
    ["ssh host 'mysql -u root -pSecret'", "ssh host 'mysql -u root -p***'", 1],
    ["ssh host 'mysql mydb -pSecret'", "ssh host 'mysql mydb -p***'", 1],
    ["ssh host 'mysql -pSecret'", "ssh host 'mysql -p***'", 1],
    ['ssh host "mysql -pSecret"', 'ssh host "mysql -p***"', 1],
    ['ssh host "mysql -u root -pSecret"', 'ssh host "mysql -u root -p***"', 1],
    [String.raw`ssh -p22 host maria\db -pSecret`, String.raw`ssh -p22 host maria\db -p***`, 1],
    ["ssh host mysql -pSecret | curl -pSecond42", "ssh host mysql -p*** | curl -p***", 2],
    ["psql -p5432 | mysql -pFirst42", "psql -p5432 | mysql -p***", 1],
    ["redis-cli -p6379 | mariadb -pFirst42", "redis-cli -p6379 | mariadb -p***", 1],
    ["nc -p22 | mysql -pFirst42", "nc -p22 | mysql -p***", 1],
    ["mysql -pFirst42 | curl -pSecond42", "mysql -p*** | curl -p***", 2],
    ["mariadb -pFirst42 | mongosh -pSecond42", "mariadb -p*** | mongosh -p***", 2],
    ["mysql -pFirst42; wget -pSecond42", "mysql -p***; wget -p***", 2],
    ["mysql -pFirst42 && curl -pSecond42", "mysql -p*** && curl -p***", 2],
    ["mysql -pFirst42 mydb -pSecond42", "mysql -p*** mydb -p***", 2],
    [String.raw`m\ysql -pFirst42 | curl -pSecond42`, String.raw`m\ysql -p*** | curl -p***`, 2],
    ["mysql -p'Quoted42' | wget -pSecond42", "mysql -p'***' | wget -p***", 2],
    ["mysql -pFirst42 frobnicate -pSecond42", "mysql -p*** frobnicate -p***", 2],
    ["sh -c 'mysql -pFirst42; curl -pSecond42'", "sh -c 'mysql -p***; curl -p***'", 2],
    ["echo before; mysql -pFirst42; mariadb -pSecond42", "echo before; mysql -p***; mariadb -p***", 2],
    ["mysql -pFirst42\nmongosh -pSecond42", "mysql -p***\nmongosh -p***", 2],
    ["mysql -h ssh -pSecret42 | curl -pSecond42", "mysql -h ssh -p*** | curl -p***", 2],
    ["mysql -pFirst42 || wget -pSecond42", "mysql -p*** || wget -p***", 2],
    ["mysql -pFirst42 & curl -pSecond42", "mysql -p*** & curl -p***", 2],
    ["ssh host 'echo -pShow'", "ssh host 'echo -pShow'", 0],
    ["echo before; mariadb -pDemo42; echo -pShow", "echo before; mariadb -p***; echo -p***", 2],
    ["mysql -pFirst42 | curl -pSecond42 | wget -pThird42", "mysql -p*** | curl -p*** | wget -p***", 3],
    ["mysql -p'Quoted 42' && curl -pSecond42", "mysql -p'***' && curl -p***", 2],
    ["mysql -pDemo42\necho -pShow", "mysql -p***\necho -p***", 2],
    ["mysql -pFirst42; curl -pSecond42", "mysql -p***; curl -p***", 2],
    ["mariadb -pFirst42 mydb -pSecond42", "mariadb -p*** mydb -p***", 2],
  ];
  for (const [command, expected, baselineStars] of cases) {
    const actual = sanitize(command);
    const stars = actual.split("***").length - 1;
    assert.equal(actual, expected, command);
    assert.ok(stars >= baselineStars, command + " stars " + stars + " < baseline " + baselineStars);
  }
});

// 数据库词在端口词之后：密码遮，端口词自己的 -p 仍留。基线会把端口也遮，所以星号可以少 1。
test("a database command after a port word masks its password and keeps the port", () => {
  const cases = [
    ["mysql -pFirst42 ssh -p22 host mysql -pSecond42", "mysql -p*** ssh -p22 host mysql -p***", 3],
    ["LC_ALL=C mysql -P3306 -pFirst42 ssh -p22 host mysql -pSecond42", "LC_ALL=C mysql -P3306 -p*** ssh -p22 host mysql -p***", 3],
    ["mysql -pFirst42 && FOO=bar ssh -p22 host mysql -pSecond42", "mysql -p*** && FOO=bar ssh -p22 host mysql -p***", 3],
    ["mysql -pFirst42 | ssh -p22 host mysql -pSecond42", "mysql -p*** | ssh -p22 host mysql -p***", 3],
    ["mysql -pFirst42 /usr/bin/ssh -p22 host mysql -pSecond42", "mysql -p*** /usr/bin/ssh -p22 host mysql -p***", 3],
    ["ssh -p22 host mysql -pSecret ssh -p22", "ssh -p22 host mysql -p*** ssh -p***", 2],
    ["mysql -pFirst42 ssh -p22 host", "mysql -p*** ssh -p22 host", 2],
  ];
  for (const [command, expected, baselineStars] of cases) {
    const actual = sanitize(command);
    const stars = actual.split("***").length - 1;
    assert.equal(actual, expected, command);
    assert.ok(stars >= baselineStars - 1, command);
    assert.equal(actual.includes("Second42") || actual.includes("Secret") || actual.includes("First42"), false, command);
  }
});

// r24 甲返工五：豁免只到端口命令自己的选项区。第一个不以 - 开头、又不是
// -h/-i/-l 的值的词之后，按基线遮。
// 第二条 ssh host -p22：host 已经结束选项区，-p22 在远程命令里，基线也遮，所以 22 收成星号。
// 第一条的 -p22 在 host 之前，是 ssh 自己的选项，原样。psql 的 -p5432 在 mydb 之前，
// 且 db 是 -h 的值，不结束选项区，所以 5432 原样。
test("only a port command's own options keep an attached -p", () => {
  const cases = [
    ["mysql -pFirst42 ssh -p22 host wget -pXray99", "mysql -p*** ssh -p22 host wget -p***", 3, 1],
    ["mysql -pFirst42 ssh host -p22 echo -pYray99", "mysql -p*** ssh host -p*** echo -p***", 3, 0],
    ["mysql -pFirst42 psql -h db -p5432 mydb -pZray99", "mysql -p*** psql -h db -p5432 mydb -p***", 3, 1],
    ["mysql -pFirst42 ssh -i key -p22 host wget -pXray99", "mysql -p*** ssh -i key -p22 host wget -p***", 3, 1],
    ["mysql -pFirst42 ssh -l user -p22 host wget -pXray99", "mysql -p*** ssh -l user -p22 host wget -p***", 3, 1],
  ];
  for (const [command, expected, baselineStars, keptOptionPorts] of cases) {
    const actual = sanitize(command);
    const stars = actual.split("***").length - 1;
    assert.equal(actual, expected, command);
    assert.ok(stars >= baselineStars - keptOptionPorts, command + " stars " + stars);
    assert.equal(actual.includes("Xray99") || actual.includes("Yray99") || actual.includes("Zray99") || actual.includes("First42"), false, command);
  }
});

// r25 二。下面这些行的输出必须和基线 3859dbed 一样，星号不得少。
// 第三列是基线实跑的星号个数。
test("ssh option changes do not mask fewer than the baseline outside the allowed rows", () => {
  const cases = [
    ["ssh -o HostbasedAcceptedAlgorithms=ssh-ed25519 -p22 host", "ssh -o HostbasedAcceptedAlgorithms=ssh-ed25519 -p22 host", 0],
    ["ssh -o PubkeyAuthentication=yes -p22 host", "ssh -o PubkeyAuthentication=yes -p22 host", 0],
    ["ssh -o ConnectTimeout=10 -p22 host", "ssh -o ConnectTimeout=10 -p22 host", 0],
    ["ssh -o UserKnownHostsFile=/dev/null -p22 host", "ssh -o UserKnownHostsFile=/dev/null -p22 host", 0],
    ["ssh -o Password=secret -p22 host", "ssh -o Password=*** -p22 host", 1],
    ["ssh -o password=secret -p22 host", "ssh -o password=*** -p22 host", 1],
    ["ssh -o NotARealKey=value -p22 host", "ssh -o NotARealKey=*** -p22 host", 1],
    ["ssh -o FooPassword=secret -p22 host", "ssh -o FooPassword=*** -p22 host", 1],
    ["ssh -o host_key_alias=value -p22 host", "ssh -o host_key_alias=*** -p22 host", 1],
    ["ssh -o NotStrictHostKeyChecking=no -p22 host", "ssh -o NotStrictHostKeyChecking=*** -p22 host", 1],
    ["ssh -oStrictHostKeyChecking=no -p22 host", "ssh -oStrictHostKeyChecking=no -p22 host", 0],
    ["ssh -o 'Password=secret' -p22 host", "ssh -o 'Password=***' -p22 host", 1],
    ["ssh -o SendEnv=TOKEN=abc -p22 host", "ssh -o SendEnv=TOKEN=*** -p22 host", 1],
    ["ssh -o SetEnv=API_KEY=abc -p22 host", "ssh -o SetEnv=API_KEY=*** -p22 host", 1],
    ["ssh-keygen -t ed25519 -C me@example.com", "ssh-keygen -t ed25519 -C me@example.com", 0],
    ["PubkeyAuthentication=yes", "PubkeyAuthentication=yes", 0],
    ["primary_key=abc", "primary_key=***", 1],
    ["OPENAI_API_KEY=sk-abc", "OPENAI_API_KEY=***", 1],
    ["token=abc run", "token=*** run", 1],
    ["mysql -pDemo42 ssh -p22 host", "mysql -p*** ssh -p22 host", 1],
    ["mysql -pDemo42 ssh -o ConnectTimeout=10 host -p22", "mysql -p*** ssh -o ConnectTimeout=10 host -p***", 2],
    ["mysql -pDemo42 ssh -Z foo -p22 host", "mysql -p*** ssh -Z foo -p*** host", 2],
    ["mysql -pDemo42 psql -o out -p5432", "mysql -p*** psql -o out -p***", 2],
    ["mysql -pDemo42 psql -F sep -p5432", "mysql -p*** psql -F sep -p***", 2],
    ["mysql -pDemo42 psql -c select -p5432", "mysql -p*** psql -c select -p***", 2],
    ["mysql -pDemo42 nc -W 1 -p22 host", "mysql -p*** nc -W 1 -p*** host", 2],
    ["mysql -pDemo42 ssh -i key -p22 host wget -pXray99", "mysql -p*** ssh -i key -p22 host wget -p***", 2],
    ["mysql -pDemo42 ssh -l user -p22 host wget -pXray99", "mysql -p*** ssh -l user -p22 host wget -p***", 2],
    ["ssh -p22 host mysql -pSecret", "ssh -p22 host mysql -p***", 1],
    ["ssh host 'mysql -u root -pSecret'", "ssh host 'mysql -u root -p***'", 1],
    ["mysql -pFirst42 | curl -pSecond42", "mysql -p*** | curl -p***", 2],
    ["mysql -pFirst42 ssh -p22 host wget -pXray99", "mysql -p*** ssh -p22 host wget -p***", 2],
    ["mysql -p'Quoted42' ssh -p22 host", "mysql -p'***' ssh -p22 host", 1],
    ["echo mysql -pShow", "echo mysql -p***", 1],
    ["curl -u user:pass123 https://x", "curl -u user:*** https://x", 1],
    ["PGPASSWORD=abc psql -p5432", "PGPASSWORD=*** psql -p5432", 1],
    ["tool --token abc", "tool --token ***", 1],
    ["mysql -pDemo42 echo ssh -pSecond42", "mysql -p*** echo ssh -pSecond42", 1],
    ["mysql -pDemo42 ssh -I /usr/lib/lib.so -p22 host", "mysql -p*** ssh -I /usr/lib/lib.so -p22 host", 1],
    ["mysql -pDemo42 ssh -Q Ciphers", "mysql -p*** ssh -Q Ciphers", 1],
    ["ssh -o User=me -p22 host", "ssh -o User=me -p22 host", 0],
    ["StrictHostKeyChecking=no", "StrictHostKeyChecking=***", 1],
    ["HostKeyAlgorithms=ssh-ed25519", "HostKeyAlgorithms=***", 1],
    ["PasswordAuthentication=yes", "PasswordAuthentication=***", 1],
    ["export StrictHostKeyChecking=no", "export StrictHostKeyChecking=***", 1],
    ["A=1 StrictHostKeyChecking=no B=2", "A=1 StrictHostKeyChecking=*** B=2", 1],
    ["curl -d '{\"PasswordAuthentication\":\"yes\"}' https://x", "curl -d '{\"PasswordAuthentication\":\"***\"}' https://x", 1],
    ["curl -d 'StrictHostKeyChecking=no&token=abc' https://x", "curl -d 'StrictHostKeyChecking=***&token=***' https://x", 2],
    ["curl 'https://x/?PasswordAuthentication=yes'", "curl 'https://x/?PasswordAuthentication=***'", 1],
    ["env StrictHostKeyChecking=no ssh host", "env StrictHostKeyChecking=*** ssh host", 1],
    ["VisualHostKey=yes", "VisualHostKey=***", 1],
    ["AFSTokenPassing=no", "AFSTokenPassing=***", 1],
    ["mysql -pDemo42 ssh -C host -pSecond42", "mysql -p*** ssh -C host -p***", 2],
    ["mysql -pDemo42 ssh -C host -p22", "mysql -p*** ssh -C host -p***", 2],
    ["mysql -pDemo42 ssh -f host -pSecond42", "mysql -p*** ssh -f host -p***", 2],
    ["mysql -pDemo42 ssh -f host -p22", "mysql -p*** ssh -f host -p***", 2],
    ["mysql -pDemo42 ssh -M host -pSecond42", "mysql -p*** ssh -M host -p***", 2],
    ["mysql -pDemo42 ssh -M host -p22", "mysql -p*** ssh -M host -p***", 2],
    ["mysql -pDemo42 ssh -q host -pSecond42", "mysql -p*** ssh -q host -p***", 2],
    ["mysql -pDemo42 ssh -q host -p22", "mysql -p*** ssh -q host -p***", 2],
    ["mysql -pDemo42 ssh -C wget -pXray99", "mysql -p*** ssh -C wget -p***", 2],
    ["mysql -pDemo42 echo ssh -o A=B -pSecond42", "mysql -p*** echo ssh -o A=B -p***", 2],
    ["mysql -pDemo42 printf %s ssh -o A=B -pSecond42", "mysql -p*** printf %s ssh -o A=B -p***", 2],
    ["mysql -pDemo42 ssh -o K=V -- -p22 host", "mysql -p*** ssh -o K=V -- -p*** host", 2],
  ];
  for (const [command, expected, baselineStars] of cases) {
    const actual = sanitize(command);
    const stars = actual.split("***").length - 1;
    assert.equal(actual, expected, command);
    assert.ok(stars >= baselineStars, command + " stars " + stars + " < baseline " + baselineStars);
  }
});

// 允许比基线少遮的只有两类，单独列在这里：
// ssh 命令位 -o 的已知选项名的值，以及 ssh 选项区里的 -p 端口。
// 第三列是基线 3859dbed 实跑的星号个数，第四列是允许少掉的个数。
test("ssh known option values and ssh option-area ports stay visible", () => {
  const cases = [
    ["ssh -o StrictHostKeyChecking=no -p22 host", "ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["ssh -o StrictHostKeyChecking=accept-new -p22 host", "ssh -o StrictHostKeyChecking=accept-new -p22 host", 1, 1],
    ["ssh -o HostKeyAlgorithms=ssh-ed25519 -p22 host", "ssh -o HostKeyAlgorithms=ssh-ed25519 -p22 host", 1, 1],
    ["ssh -o HostKeyAlias=alias1 -p22 host", "ssh -o HostKeyAlias=alias1 -p22 host", 1, 1],
    ["ssh -o PasswordAuthentication=yes -p22 host", "ssh -o PasswordAuthentication=yes -p22 host", 1, 1],
    ["ssh -o NumberOfPasswordPrompts=1 -p22 host", "ssh -o NumberOfPasswordPrompts=1 -p22 host", 1, 1],
    ["ssh -o VisualHostKey=yes -p22 host", "ssh -o VisualHostKey=yes -p22 host", 1, 1],
    ["ssh -o VerifyHostKeyDNS=no -p22 host", "ssh -o VerifyHostKeyDNS=no -p22 host", 1, 1],
    ["ssh -o SecurityKeyProvider=internal -p22 host", "ssh -o SecurityKeyProvider=internal -p22 host", 1, 1],
    ["ssh -o PubkeyAcceptedKeyTypes=ssh-ed25519 -p22 host", "ssh -o PubkeyAcceptedKeyTypes=ssh-ed25519 -p22 host", 1, 1],
    ["ssh -o AFSTokenPassing=no -p22 host", "ssh -o AFSTokenPassing=no -p22 host", 1, 1],
    ["ssh -o 'StrictHostKeyChecking=no' -p22 host", "ssh -o 'StrictHostKeyChecking=no' -p22 host", 1, 1],
    ["ssh -o \"StrictHostKeyChecking=no\" -p22 host", "ssh -o \"StrictHostKeyChecking=no\" -p22 host", 1, 1],
    ["ssh -o 'PasswordAuthentication=yes' -p22 host", "ssh -o 'PasswordAuthentication=yes' -p22 host", 1, 1],
    ["mysql -pDemo42 ssh -o StrictHostKeyChecking=no -p22 host", "mysql -p*** ssh -o StrictHostKeyChecking=no -p22 host", 3, 2],
    ["mysql -pDemo42 ssh -o ConnectTimeout=10 -p22 host", "mysql -p*** ssh -o ConnectTimeout=10 -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -J jump -p22 host", "mysql -p*** ssh -J jump -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -L 8080:db:80 -p22 host", "mysql -p*** ssh -L 8080:db:80 -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -R 18080:localhost:80 -p22 host", "mysql -p*** ssh -R 18080:localhost:80 -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -F conf -p22 host", "mysql -p*** ssh -F conf -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -D 1080 -p22 host", "mysql -p*** ssh -D 1080 -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -E log -p22 host", "mysql -p*** ssh -E log -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -m hmac-sha2-256 -p22 host", "mysql -p*** ssh -m hmac-sha2-256 -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -c aes256-ctr -p22 host", "mysql -p*** ssh -c aes256-ctr -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -S ctl -p22 host", "mysql -p*** ssh -S ctl -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -w 0:0 -p22 host", "mysql -p*** ssh -w 0:0 -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -b 127.0.0.1 -p22 host", "mysql -p*** ssh -b 127.0.0.1 -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -B eth0 -p22 host", "mysql -p*** ssh -B eth0 -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -e none -p22 host", "mysql -p*** ssh -e none -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -O check -p22 host", "mysql -p*** ssh -O check -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -P tag -p22 host", "mysql -p*** ssh -P tag -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -Q Ciphers -p22 host", "mysql -p*** ssh -Q Ciphers -p22 host", 2, 1],
    ["mysql -pDemo42 /usr/bin/ssh -o StrictHostKeyChecking=no -p22 host", "mysql -p*** /usr/bin/ssh -o StrictHostKeyChecking=no -p22 host", 3, 2],
    ["mysql -pDemo42 SSH -o HostKeyAlias=alias1 -p22 host", "mysql -p*** SSH -o HostKeyAlias=alias1 -p22 host", 3, 2],
    ["mysql -pDemo42 ssh -o Password=secret -p22 host", "mysql -p*** ssh -o Password=*** -p22 host", 3, 1],
    ["mysql -pDemo42 ssh -o NotARealKey=value -p22 host", "mysql -p*** ssh -o NotARealKey=*** -p22 host", 3, 1],
    ["mysql -pDemo42 ssh -o host_key_alias=value -p22 host", "mysql -p*** ssh -o host_key_alias=*** -p22 host", 3, 1],
    ["mysql -pDemo42 ssh -o StrictHostKeyChecking=no host -p22", "mysql -p*** ssh -o StrictHostKeyChecking=no host -p***", 3, 1],
    ["mysql -pDemo42 ssh -o StrictHostKeyChecking=no wget -pXray99", "mysql -p*** ssh -o StrictHostKeyChecking=no wget -p***", 3, 1],
    ["ssh -o StrictHostKeyChecking=no -p22 host mysql -pSecret", "ssh -o StrictHostKeyChecking=no -p22 host mysql -p***", 2, 1],
    ["LC_ALL=C mysql -P3306 -pDemo42 ssh -o ConnectTimeout=10 -p22 host", "LC_ALL=C mysql -P3306 -p*** ssh -o ConnectTimeout=10 -p22 host", 2, 1],
    ["mysql -pDemo42 ssh -o StrictHostKeyChecking=no -o HostKeyAlias=alias1 -p22 host", "mysql -p*** ssh -o StrictHostKeyChecking=no -o HostKeyAlias=alias1 -p22 host", 4, 3],
    ["ssh -o PasswordAuthentication=yes -o HostKeyAlgorithms=ssh-ed25519 -J jump -p22 host", "ssh -o PasswordAuthentication=yes -o HostKeyAlgorithms=ssh-ed25519 -J jump -p22 host", 2, 2],
    ["mysql -pDemo42 ssh -c aes256-ctr -pSecond42 host", "mysql -p*** ssh -c aes256-ctr -pSecond42 host", 2, 1],
    ["mysql -pDemo42 ssh -F conf -pSecond42 host", "mysql -p*** ssh -F conf -pSecond42 host", 2, 1],
    ["mysql -pDemo42 ssh -m hmac-sha2-256 -pSecond42 host", "mysql -p*** ssh -m hmac-sha2-256 -pSecond42 host", 2, 1],
    ["mysql -pDemo42 ssh -Q Ciphers -pSecond42 host", "mysql -p*** ssh -Q Ciphers -pSecond42 host", 2, 1],
    ["mysql -pDemo42 sudo ssh -o StrictHostKeyChecking=no -p22 host", "mysql -p*** sudo ssh -o StrictHostKeyChecking=no -p22 host", 3, 2],
    ["mysql -pDemo42 time ssh -o StrictHostKeyChecking=no -p22 host", "mysql -p*** time ssh -o StrictHostKeyChecking=no -p22 host", 3, 2],
    ["mysql -pDemo42 env ssh -o StrictHostKeyChecking=no -p22 host", "mysql -p*** env ssh -o StrictHostKeyChecking=no -p22 host", 3, 2],
    ["sh -c 'ssh -o StrictHostKeyChecking=no -p22 host'", "sh -c 'ssh -o StrictHostKeyChecking=no -p22 host'", 1, 1],
    ["mysql -pDemo42 ssh -o StrictHostKeyChecking=no -- -p22 host", "mysql -p*** ssh -o StrictHostKeyChecking=no -- -p*** host", 3, 1],
  ];
  for (const [command, expected, baselineStars, allowedDrop] of cases) {
    const actual = sanitize(command);
    const stars = actual.split("***").length - 1;
    assert.equal(actual, expected, command);
    assert.equal(stars, baselineStars - allowedDrop, command + " stars " + stars);
    assert.equal(actual.includes("Demo42") || actual.includes("Secret") || actual.includes("Xray99"), false, command);
  }
});

// Wide on purpose: CI jitter must not fail this. The 200ms budget is measured outside CI.
test("a 200000-character line with many attached -p values finishes within a wide limit", () => {
  const chunk = "mysql -pDemo42 ssh -p22 host ";
  let line = "";
  while (line.length < 200000) line += chunk;
  const started = Date.now();
  const out = sanitize(line);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, "elapsed " + elapsed);
  assert.equal(out.includes("Demo42"), false);
  assert.ok(out.includes("ssh -p22 host"));
});

// r25 一：单引号里用反斜杠转义单引号写成的 JSON（`curl -d '{\'tokens\':\'<值>\'}'`）。
// 基线把值原样留下，并从最后一个单引号起把整段收成 ***（值露出、地址与后文丢掉）。
// 现在这种写法的密钥值读作 ***，接口地址与后面的文字原样，和双引号写法一样。
test("a single-quoted JSON body that escapes its quotes masks the secret and keeps the tail", () => {
  const cases = [
    [String.raw`curl -d '{\'tokens\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'tokens\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'token\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'token\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'password\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'password\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'passwd\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'passwd\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'api.key\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'api.key\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'api_key\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'api_key\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'apikey\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'apikey\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'apiKey\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'apiKey\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'secret\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'secret\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'access_token\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'access_token\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'TOKENS\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'TOKENS\':\'***\'}' https://api TAILNOTE`],
    // A value with a space is masked whole, quotes kept.
    [String.raw`curl -d '{\'password\':\'Demo 42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'password\':\'***\'}' https://api TAILNOTE`],
    // No tail at all, and a header carrying the same body.
    [String.raw`curl -d '{\'tokens\':\'Demo42\'}' https://api`,
      String.raw`curl -d '{\'tokens\':\'***\'}' https://api`],
    [String.raw`curl -H 'X: {\'password\':\'Demo42\'}' https://api tail`,
      String.raw`curl -H 'X: {\'password\':\'***\'}' https://api tail`],
    [String.raw`curl --data '{\'tokens\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl --data '{\'tokens\':\'***\'}' https://api TAILNOTE`],
    [String.raw`echo '{\'password\':\'Demo42\'}' tail`,
      String.raw`echo '{\'password\':\'***\'}' tail`],
    // A second member keeps its own value; only the secret member is masked.
    [String.raw`curl -d '{\'user\':\'a\', \'tokens\':\'Demo42\'}' https://api TAILNOTE`,
      String.raw`curl -d '{\'user\':\'a\', \'tokens\':\'***\'}' https://api TAILNOTE`],
    [String.raw`curl -d '{\'tokens\':\'a,b\',\'user\':\'c\'}' https://api tail`,
      String.raw`curl -d '{\'tokens\':\'***\',\'user\':\'c\'}' https://api tail`],
  ];
  // A 120-character value is masked as a whole, not cut at a length limit.
  const longValue = "A".repeat(120);
  cases.push([
    "curl -d '{\\'tokens\\':\\'" + longValue + "\\'}' https://api TAILNOTE",
    "curl -d '{\\'tokens\\':\\'***\\'}' https://api TAILNOTE",
  ]);
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

// 反例：这些名字不是密钥名，值原样。基线在这种写法下也不遮值（只把行尾收成 ***），
// 所以这里不能因为本轮改动而多遮。
test("escaped JSON names that are not secret keys keep their value and the tail", () => {
  const keys = ["foobar", "count", "id", "user", "name", "tokenizer", "monkey"];
  for (const key of keys) {
    const command = String.raw`curl -d '{\'` + key + String.raw`\':\'Demo42\'}' https://api TAILNOTE`;
    const expected = String.raw`curl -d '{\'` + key + String.raw`\':\'Demo42\'}' https://api TAILNOTE`;
    assert.equal(sanitize(command), expected, key);
    assert.equal(sanitize(command).includes("Demo42"), true, key);
  }
});

// 一个没关上的单引号不再从最后一个引号起把整行吞掉：`\'` 是这个写法自己的转义。
// 基线读数是 `echo 'a\'b***`、`mysql -p*** 'x\' y***`（各 1 个星号，尾部被吞）；
// 现在的尾部原样，唯一的星号是数据库密码。真正没关上的引号仍按不确定处理（末例行）。
test("an escaped single quote keeps the rest of a single-quoted run", () => {
  const cases = [
    [String.raw`echo 'a\'b' tail`, String.raw`echo 'a\'b' tail`],
    [String.raw`mysql -pDemo42 'x\' y'`, String.raw`mysql -p*** 'x\' y'`],
    [String.raw`echo 'a\'b token=Demo42`, "echo ***"],
    ["mysql -pDemo42 'x\\' -pSecond42", "mysql -p*** ***"],
  ];
  for (const [command, expected] of cases) assert.equal(sanitize(command), expected, command);
});

// 对照基线 3859dbed：下列普通命令逐字不变，星号个数不得少于基线实跑值。
// 第三列是基线代码实跑的 *** 个数（先跑到再写死）。少一个都不收。
test("ordinary command lines keep their masks and never drop below the baseline", () => {
  const cases = [
    ["OPENAI_API_KEY=Demo42 cat file", "OPENAI_API_KEY=*** cat file", 1],
    ["token=Demo42 run", "token=*** run", 1],
    ["export GITHUB_TOKEN=Demo42", "export GITHUB_TOKEN=***", 1],
    ["A=1 B=2 SECRET_KEY=Demo42 C=3", "A=1 B=2 SECRET_KEY=*** C=3", 1],
    ["accessToken=Demo42 run", "accessToken=*** run", 1],
    ["clientSecret=Demo42 run", "clientSecret=*** run", 1],
    ['TOKEN="Demo 42" npm test', 'TOKEN="***" npm test', 1],
    ["TOKEN='abc def' run", "TOKEN='***' run", 1],
    ["PATH=/usr/bin;TOKEN=Demo42 npm test", "PATH=/usr/bin;TOKEN=*** npm test", 1],
    ["A=1&&GITHUB_TOKEN=Demo42 run", "A=1&&GITHUB_TOKEN=*** run", 1],
    ["curl -d 'user=b&password=Demo42' https://x", "curl -d 'user=b&password=***' https://x", 1],
    ['curl "https://x/cb?token=Demo42"', 'curl "https://x/cb?token=***"', 1],
    ["curl 'https://x/?a=1&token=Demo42'", "curl 'https://x/?a=1&token=***'", 1],
    ["curl https://x/?a=1&token=Demo42", "curl https://x/?a=1&token=***", 1],
    ["curl -H \"Authorization: Bearer " + "Demo42" + "\" https://x", "curl -H \"Authorization: Bearer ***\" https://x", 1],
    ["curl -H 'X-Api-Key: " + "Demo42" + "' https://x", "curl -H 'X-Api-Key: ***' https://x", 1],
    ["curl --password " + "Demo42" + " https://x", "curl --password *** https://x", 1],
    ["curl --password=Demo42 https://x", "curl --password=*** https://x", 1],
    ["curl -u svc:Demo42 https://x", "curl -u svc:*** https://x", 1],
    ["curl --proxy-user svc:Demo42 https://x", "curl --proxy-user svc:*** https://x", 1],
    ["curl https://user:" + "Demo42" + "@example.invalid/x", "curl https://user:***@example.invalid/x", 1],
    ["mysql -pDemo42 mydb", "mysql -p*** mydb", 1],
    ["mysql -p'Demo 42' --port=3306", "mysql -p'***' --port=3306", 1],
    ["LC_ALL=C mysql -P3306 -pDemo42 | psql -p5432", "LC_ALL=C mysql -P3306 -p*** | psql -p5432", 1],
    ["echo before; mariadb -pDemo42; echo -pShow", "echo before; mariadb -p***; echo -p***", 2],
    ["mysql -pFirst42 mydb -pSecond42", "mysql -p*** mydb -p***", 2],
    ["ssh -p22 host mysql -pSecret", "ssh -p22 host mysql -p***", 1],
    ["ssh host 'mysql -u root -pSecret'", "ssh host 'mysql -u root -p***'", 1],
    // ssh 允许的例外：ssh -o 已知选项名的值原样显示、星号 0，不按基线个数要求（与上面 ssh 例外块同口径）。
    ["ssh -o StrictHostKeyChecking=no -p22 host", "ssh -o StrictHostKeyChecking=no -p22 host", 0],
    ["ssh -o HostKeyAlias=alias1 -p22 host", "ssh -o HostKeyAlias=alias1 -p22 host", 0],
    ["ssh -o PubkeyAuthentication=yes -p22 host", "ssh -o PubkeyAuthentication=yes -p22 host", 0],
    [String.raw`ssh -p22 host m\ysql -pSecret`, String.raw`ssh -p22 host m\ysql -p***`, 1],
    ["cat /Users/someone/app/file.ts", "cat ~/app/file.ts", 0],
    ["cat /home/someone/app/file.ts", "cat ~/app/file.ts", 0],
    ["sh -c 'TOKEN=Demo42 curl https://x'", "sh -c 'TOKEN=*** curl https://x'", 1],
    ['bash -c "export TOKEN=Demo42"', 'bash -c "export TOKEN=***"', 1],
    [String.raw`curl -d '{"tokens":"Demo42"}' https://x`, String.raw`curl -d '{"tokens":"***"}' https://x`, 1],
    [String.raw`curl -d "{'tokens':'Demo42'}" https://x`, String.raw`curl -d "{'tokens':'***'}" https://x`, 1],
    [String.raw`curl -d '{\"tokens\":\"Demo42\"}' https://x`, String.raw`curl -d '{\"tokens\":\"***\"}' https://x`, 1],
    [String.raw`curl -d '{"tokens":"Demo 42"}' https://x`, String.raw`curl -d '{"tokens":"***"}' https://x`, 1],
    ["ssh-keygen -t ed25519 -C me@example.com", "ssh-keygen -t ed25519 -C me@example.com", 0],
    ["git commit -m 'fix token parsing'", "git commit -m 'fix token parsing'", 0],
    ["grep TOKEN file", "grep TOKEN file", 0],
    ['echo "fix auth timeout"', 'echo "fix auth timeout"', 0],
    ["docker run -e PGPASSWORD=Demo42 db", "docker run -e PGPASSWORD=*** db", 1],
    ['psql "postgres://user:' + "Demo42" + '@db/x"', 'psql "postgres://user:***@db/x"', 1],
  ];
  for (const [command, expected, baselineStars] of cases) {
    const actual = sanitize(command);
    const stars = actual.split("***").length - 1;
    assert.equal(actual, expected, command);
    assert.ok(stars >= baselineStars, command + " stars " + stars + " < baseline " + baselineStars);
  }
});

// Wide on purpose, like the -p guard above: the ratio is measured outside CI.
test("a 200000-character line of escaped single-quoted JSON finishes within a wide limit", () => {
  const chunk = String.raw`curl -d '{\'tokens\':\'Demo42\'}' https://api `;
  let line = "";
  while (line.length < 200000) line += chunk;
  const started = Date.now();
  const out = sanitize(line);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, "elapsed " + elapsed);
  assert.equal(out.includes("Demo42"), false);
  assert.ok(out.includes("https://api"));
});

function starCount(text) {
  return text.split("***").length - 1;
}

// Wrapper options are not the command word. Passwords stay masked.
// Baseline star counts were measured on the parent of this change.
test("wrapper options do not reveal passwords or non-command ssh values", () => {
  const cases = [
    ["sudo -u root mysql -pXray99", "sudo -u root mysql -p***", 1],
    ["sudo -uroot mysql -pXray99", "sudo -uroot mysql -p***", 1],
    ["env -i PGPASSWORD=Xray99 psql", "env -i PGPASSWORD=*** psql", 1],
    ["env -i PGPASSWORD=Xray99 psql -p5432", "env -i PGPASSWORD=*** psql -p5432", 1],
    ["sudo -u root echo ssh -o StrictHostKeyChecking=no -p22 host", "sudo -u root echo ssh -o StrictHostKeyChecking=*** -p22 host", 1],
    ["echo ssh -o StrictHostKeyChecking=no -p22 host", "echo ssh -o StrictHostKeyChecking=*** -p22 host", 1],
    ["printf %s ssh -o StrictHostKeyChecking=no -p22 host", "printf %s ssh -o StrictHostKeyChecking=*** -p22 host", 1],
    ["sudo -u root ssh -- -o StrictHostKeyChecking=no -p22 host", "sudo -u root ssh -- -o StrictHostKeyChecking=*** -p22 host", 1],
    ["sudo -Z ssh -o StrictHostKeyChecking=no -p22 host", "sudo -Z ssh -o StrictHostKeyChecking=*** -p22 host", 1],
    ["env -c ssh -o StrictHostKeyChecking=no -p22 host", "env -c ssh -o StrictHostKeyChecking=*** -p22 host", 1],
    ["sudo -u root ssh -o Password=Xray99 -p22 host", "sudo -u root ssh -o Password=*** -p22 host", 1],
    ["sudo -u root ssh -o NotARealKey=Xray99 -p22 host", "sudo -u root ssh -o NotARealKey=*** -p22 host", 1],
    ["sudo -u root ssh -o host_key_alias=Xray99 -p22 host", "sudo -u root ssh -o host_key_alias=*** -p22 host", 1],
    ["mysql -pDemo42 sudo -u root wget -pXray99", "mysql -p*** sudo -u root wget -p***", 2],
    ["sudo -u user:Xray99 mysql -pDemo42", "sudo -u user:*** mysql -p***", 2],
    ["env StrictHostKeyChecking=no ssh host", "env StrictHostKeyChecking=*** ssh host", 1],
    ["export StrictHostKeyChecking=no", "export StrictHostKeyChecking=***", 1],
    ["mysql -pDemo42 sudo -u root ssh -C host -pXray99", "mysql -p*** sudo -u root ssh -C host -p***", 2],
    ["sudo -u root ssh -q host -pXray99", "sudo -u root ssh -q host -pXray99", 0],
    ["mysql -pDemo42 sudo -u root ssh -q host -pXray99", "mysql -p*** sudo -u root ssh -q host -p***", 2],
    ["nice -n 5 mysql -pXray99", "nice -n 5 mysql -p***", 1],
    ["time -p mysql -pXray99", "time -p mysql -p***", 1],
    ["command -p mysql -pXray99", "command -p mysql -p***", 1],
    ["exec -a name mysql -pXray99", "exec -a name mysql -p***", 1],
    ["sudo -u root env -i mysql -pXray99", "sudo -u root env -i mysql -p***", 1],
    ["env -i TOKEN=Xray99 psql", "env -i TOKEN=*** psql", 1],
    ["sudo --preserve-env mysql -pXray99", "sudo --preserve-env mysql -p***", 1],
    ["nohup mysql -pXray99", "nohup mysql -p***", 1],
    ["sudo -u root ssh -f host -pXray99", "sudo -u root ssh -f host -pXray99", 0],
    ["mysql -pDemo42 sudo -u root ssh -f host -pXray99", "mysql -p*** sudo -u root ssh -f host -p***", 2],
  ];
  const misses = [];
  for (const [command, expected, baselineStars] of cases) {
    const actual = sanitize(command);
    const stars = starCount(actual);
    if (actual !== expected) misses.push(command + " => " + actual);
    if (stars < baselineStars) misses.push(command + " stars " + stars + " < " + baselineStars);
  }
  assert.equal(misses.join("\n"), "");
});

// Fewer masks than the parent are allowed only for a command-position ssh
// after a wrapper's own options: known -o names, and -p inside that option area.
test("ssh after a wrapper option keeps known option values and the option-area port", () => {
  const cases = [
    ["sudo -u root ssh -o StrictHostKeyChecking=no -p22 host", "sudo -u root ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["sudo -uroot ssh -o StrictHostKeyChecking=no -p22 host", "sudo -uroot ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["env -i ssh -o StrictHostKeyChecking=no -p22 host", "env -i ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["sudo -u root env -i ssh -o StrictHostKeyChecking=no -p22 host", "sudo -u root env -i ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["time -p ssh -o StrictHostKeyChecking=no -p22 host", "time -p ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["nice -n 5 ssh -o StrictHostKeyChecking=no -p22 host", "nice -n 5 ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["command -p ssh -o StrictHostKeyChecking=no -p22 host", "command -p ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["exec -a name ssh -o StrictHostKeyChecking=no -p22 host", "exec -a name ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["sudo --user=root ssh -o StrictHostKeyChecking=no -p22 host", "sudo --user=root ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["sudo -- ssh -o StrictHostKeyChecking=no -p22 host", "sudo -- ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["env -u DEMOVAR ssh -o StrictHostKeyChecking=no -p22 host", "env -u DEMOVAR ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["sudo -n -u root ssh -o PasswordAuthentication=yes -p22 host", "sudo -n -u root ssh -o PasswordAuthentication=yes -p22 host", 1, 1],
    ["mysql -pDemo42 sudo -u root ssh -o StrictHostKeyChecking=no -p22 host", "mysql -p*** sudo -u root ssh -o StrictHostKeyChecking=no -p22 host", 3, 2],
    ["mysql -pDemo42 sudo -u root ssh -o StrictHostKeyChecking=no -- -p22 host", "mysql -p*** sudo -u root ssh -o StrictHostKeyChecking=no -- -p*** host", 3, 1],
    ["sudo -g wheel ssh -o ConnectTimeout=10 -p22 host", "sudo -g wheel ssh -o ConnectTimeout=10 -p22 host", 1, 1],
    ["/usr/bin/sudo -u root /usr/bin/ssh -o StrictHostKeyChecking=no -p22 host", "/usr/bin/sudo -u root /usr/bin/ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["env -i FOO=1 ssh -o StrictHostKeyChecking=no -p22 host", "env -i FOO=1 ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["sudo -C 3 -u root ssh -o StrictHostKeyChecking=no -p22 host", "sudo -C 3 -u root ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["time -- ssh -o StrictHostKeyChecking=no -p22 host", "time -- ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["nice --adjustment=5 ssh -o StrictHostKeyChecking=no -p22 host", "nice --adjustment=5 ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["exec -cl ssh -o StrictHostKeyChecking=no -p22 host", "exec -cl ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["sudo -u root time -p ssh -o StrictHostKeyChecking=no -p22 host", "sudo -u root time -p ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["env - ssh -o StrictHostKeyChecking=no -p22 host", "env - ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["sudo -H -u root ssh -o VisualHostKey=yes -p22 host", "sudo -H -u root ssh -o VisualHostKey=yes -p22 host", 1, 1],
    ["sh -c 'sudo -u root ssh -o StrictHostKeyChecking=no -p22 host'", "sh -c 'sudo -u root ssh -o StrictHostKeyChecking=no -p22 host'", 1, 1],
    ["sudo -u root ssh -o NumberOfPasswordPrompts=1 -p22 host", "sudo -u root ssh -o NumberOfPasswordPrompts=1 -p22 host", 1, 1],
    ["env -i ssh -c aes128-ctr -p22 host", "env -i ssh -c aes128-ctr -p22 host", 0, 0],
    ["sudo -u root env -C /tmp ssh -o StrictHostKeyChecking=no -p22 host", "sudo -u root env -C /tmp ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["mysql -pDemo42 env -i ssh -o StrictHostKeyChecking=no -p22 host", "mysql -p*** env -i ssh -o StrictHostKeyChecking=no -p22 host", 3, 2],
    ["sudo --preserve-env ssh -o StrictHostKeyChecking=no -p22 host", "sudo --preserve-env ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["nohup ssh -o StrictHostKeyChecking=no -p22 host", "nohup ssh -o StrictHostKeyChecking=no -p22 host", 1, 1],
    ["sudo -u root ssh -o Password=Xray99 host", "sudo -u root ssh -o Password=*** host", 1, 0],
  ];
  const misses = [];
  for (const [command, expected, baselineStars, allowedDrop] of cases) {
    const actual = sanitize(command);
    const stars = starCount(actual);
    if (actual !== expected) misses.push(command + " => " + actual);
    if (stars !== baselineStars - allowedDrop) misses.push(command + " stars " + stars + " baseline " + baselineStars + " drop " + allowedDrop);
  }
  assert.equal(misses.join("\n"), "");
});

test("fixed-seed wrapper fuzz does not reveal passwords", () => {
  let state = 20261216;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  const pick = (list) => list[next() % list.length];
  const users = ["root", "wheel", "backup"];
  const keys = ["StrictHostKeyChecking", "PasswordAuthentication", "Password", "NotARealKey"];
  const secrets = ["Xray99", "Demo42"];
  let checked = 0;
  for (let i = 0; i < 2000; i += 1) {
    const kind = next() % 6;
    let command = "";
    if (kind === 0) command = "sudo -u " + pick(users) + " mysql -p" + pick(secrets);
    else if (kind === 1) command = "env -i PGPASSWORD=" + pick(secrets) + " psql";
    else if (kind === 2) command = "sudo -u " + pick(users) + " echo ssh -o " + pick(keys) + "=no -p22 host";
    else if (kind === 3) command = "sudo -u " + pick(users) + " ssh -- -o StrictHostKeyChecking=no -p22 host";
    else if (kind === 4) command = "mysql -p" + pick(secrets) + " sudo -u " + pick(users) + " wget -p" + pick(secrets);
    else command = "sudo -Z ssh -o StrictHostKeyChecking=no -p22 host";
    const actual = sanitize(command);
    checked += 1;
    if (command.includes("mysql -p") && !actual.includes("mysql -p***")) {
      assert.fail(command + " => " + actual);
    }
    if (command.includes("PGPASSWORD=") && !actual.includes("PGPASSWORD=***")) {
      assert.fail(command + " => " + actual);
    }
    if (command.includes("wget -p") && !actual.includes("wget -p***")) {
      assert.fail(command + " => " + actual);
    }
    if ((command.includes("echo ssh") || command.includes("ssh --") || command.includes("sudo -Z")) && actual.includes("StrictHostKeyChecking=no")) {
      assert.fail(command + " => " + actual);
    }
  }
  assert.equal(checked, 2000);
});
