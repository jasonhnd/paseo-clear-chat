const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Command text is the one place where a secret can reach the card. The mask runs before
// the 120-character cut and before either the panel or the copy summary sees the line.
// Each rule is a simple replacement, so a long command cannot make it backtrack.

function sanitize(text) {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  const result = details.sanitizeCommandText(text);
  h.unmount(); h.dispose();
  return result;
}

test("home paths, assignments, flags and bearer values are masked", () => {
  const cases = [
    ["cat /Users/someone/projects/app/file.ts", "cat ~/projects/app/file.ts"],
    ["cat /home/someone/app/file.ts", "cat ~/app/file.ts"],
    ["cat C:\\Users\\someone\\app\\src\\file.ts", "cat ~/app\\src\\file.ts"],
    ["cat C:/Users/someone/app/file.ts", "cat ~/app/file.ts"],
    ["OPENAI_API_KEY=sk-abc cat file", "OPENAI_API_KEY=*** cat file"],
    ["GITHUB_TOKEN=abc123 npm test", "GITHUB_TOKEN=*** npm test"],
    ['DB_PASSWORD="a b" psql app', "DB_PASSWORD=*** psql app"],
    ["MY_SECRET='x y' run", "MY_SECRET=*** run"],
    ["AUTH_HEADER=xyz curl", "AUTH_HEADER=*** curl"],
    ["tool --token abc123 --verbose", "tool --token *** --verbose"],
    ["tool --password=hunter2", "tool --password=***"],
    ["tool --api-key xyz --verbose", "tool --api-key *** --verbose"],
    ["tool --access-token=abc", "tool --access-token=***"],
    ["curl -H 'Authorization: Bearer abc.def' https://x", "curl -H 'Authorization: Bearer ***' https://x"],
    ["curl -H 'authorization: bearer XYZ' https://x", "curl -H 'Authorization: Bearer ***' https://x"],
    ["OPENAI_API_KEY=sk cat /Users/someone/app --token abc", "OPENAI_API_KEY=*** cat ~/app --token ***"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(sanitize(input), expected, input);
  }
});

test("ordinary commands with no secret are unchanged", () => {
  const cases = [
    "npm test",
    "git diff --stat",
    "ls -la /tmp",
    "PATH=/usr/bin node app.js",
    "TARGET=release make build",
    "node --test test/a.test.cjs",
    "tool --tokenizer foo",
    "tool --verbose=true",
    "grep TOKEN file.txt",
    "echo Authorization: basic abc",
    "cat /Volumes/disk/file",
    "curl https://example.com/api?x=1",
    "git commit -m 'rename helper'",
    "echo PASSWORD",
  ];
  for (const input of cases) {
    assert.equal(sanitize(input), input, input);
  }
});

test("sanitizing twice does not change the result again", () => {
  const once = sanitize("OPENAI_API_KEY=sk-abc cat /Users/someone/app --token abc");
  assert.equal(sanitize(once), once);
});

test("a long command is masked without hanging", () => {
  const value = "x".repeat(200_000);
  const masked = sanitize(`API_KEY=${value} --token ${value}`);
  assert.equal(masked, "API_KEY=*** --token ***");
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
