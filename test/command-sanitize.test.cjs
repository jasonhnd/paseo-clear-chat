const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The command mask is a tokenizer plus a left-to-right scanner. These tables pin the
// second and third review examples: every JSON key (including nested ones), quoted form
// bodies and URL queries, URL and -u credentials, the extended flag list, sh -c scripts,
// and a whole $(...) value. The public fixture name is a placeholder, never a real one.

function sanitize(text) {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  const result = details.sanitizeCommandText(text);
  h.unmount(); h.dispose();
  return result;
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
      "curl -H 'X-Api-Key: ***, Authorization: Bearer ***' x"],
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
    // Exact flag list: these flags are not on it.
    ["tool --author=someone", "tool --author=someone"],
    ["tool --author someone", "tool --author someone"],
    ["tool --pass-through value", "tool --pass-through value"],
    ["tool --signing-key abc", "tool --signing-key abc"],
    ["tool --password-file=/home/u/pw", "tool --password-file=~/pw"],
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
    ["echo PASSWORD", "echo PASSWORD"],
    ["curl https://example.com/api?x=1", "curl https://example.com/api?x=1"],
    // A URL's /home/ is not a home directory, and UNC/Volumes are not in the rule.
    ["curl https://example.com/home/user/page", "curl https://example.com/home/user/page"],
    ["\\\\server\\Users\\name\\x.ts", "\\\\server\\Users\\name\\x.ts"],
    ["/Volumes/someone/x.ts", "/Volumes/someone/x.ts"],
    // A quoted sentence that merely contains a flag is not a flag argument.
    ["git commit -m \"handle --token abc value\"", "git commit -m \"handle --token abc value\""],
    // These shapes stay as typed.
    ["curl -u user https://x", "curl -u user https://x"],
    ["mysql -pSecret123", "mysql -pSecret123"],
    ["GH_PAT=github_pat_abc", "GH_PAT=github_pat_abc"],
    ["app.token=abc run", "app.token=abc run"],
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

test("the 120-character cut runs after masking", () => {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  const command = `OPENAI_API_KEY=${"x".repeat(300)} tail`;
  const shown = details.truncateCommandLine(command);
  assert.equal(shown, "OPENAI_API_KEY=*** tail");
  assert.ok(!shown.includes("xxxx"), "the cut leaked the value");
  h.unmount(); h.dispose();
});
