const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Command text is tokenized by whitespace and ; & |, then each word is masked on its
// own. These tables are the contract: every example from the second review is here,
// plus the exact-list flags and names that must stay untouched.

function sanitize(text) {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  const result = details.sanitizeCommandText(text);
  h.unmount(); h.dispose();
  return result;
}

test("secret values, headers and home paths are masked", () => {
  const cases = [
    // Home paths, including lower-case Windows "users".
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
    ['TOKEN="abc123" npm test', "TOKEN=*** npm test"],
    ["TOKEN='abc def' run", "TOKEN=*** run"],
    ["PATH=/usr/bin;TOKEN=abc npm test", "PATH=/usr/bin;TOKEN=*** npm test"],
    ["A=1&&GITHUB_TOKEN=abc run", "A=1&&GITHUB_TOKEN=*** run"],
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
    // Headers and JSON, with quotes around the whole argument and around the value.
    ["curl -H \"X-Api-Key: abc123\" https://x", "curl -H \"X-Api-Key: ***\" https://x"],
    ["curl -d '{\"token\": \"abc123\"}'", "curl -d '{\"token\": \"***\"}'"],
    ["\"api_key\": \"abc123\"", "\"api_key\": \"***\""],
    ["Authorization: Bearer abc.def", "Authorization: Bearer ***"],
    ["curl -H 'Authorization: Basic xyz' https://x", "curl -H 'Authorization: Basic ***' https://x"],
    ["X-Authorization: abc", "X-Authorization: ***"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(sanitize(input), expected, input);
  }
});

test("names and flags outside the exact lists are not masked", () => {
  const cases = [
    // Whole-segment rule: PASSAGE/AUTHOR/TOKENISH are not secret names.
    ["PASSAGE=hello", "PASSAGE=hello"],
    ["AUTHOR=jason", "AUTHOR=jason"],
    ["TOKENISH=abc", "TOKENISH=abc"],
    // Exact flag list: these flags are not on it.
    ["tool --author=jason", "tool --author=jason"],
    ["tool --author jason", "tool --author jason"],
    ["tool --pass-through value", "tool --pass-through value"],
    ["tool --private-key abc", "tool --private-key abc"],
    ["tool --signing-key abc", "tool --signing-key abc"],
    ["tool --key abc", "tool --key abc"],
    ["tool --password-file=/home/u/pw", "tool --password-file=~/pw"],
    ["tool --api-key-id=abc", "tool --api-key-id=abc"],
    ["tool --tokenizer foo", "tool --tokenizer foo"],
    ["tool --verbose=true", "tool --verbose=true"],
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
    // The previous review's non-secret credential shapes stay as typed.
    ["curl -u user:pass123", "curl -u user:pass123"],
    ["mysql -pSecret123", "mysql -pSecret123"],
    ["GH_PAT=github_pat_abc", "GH_PAT=github_pat_abc"],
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
