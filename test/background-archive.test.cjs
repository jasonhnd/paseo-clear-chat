const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const background = tsModules.load(join(repositoryRoot, "server/background-archive.ts"));
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));

const REPLY = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "",
  "Reply with 1A.",
].join("\n");
const ANSWER_AT = Date.UTC(2026, 11, 1, 3, 30); // 12:30 in Tokyo
const CARD_AT = Date.UTC(2026, 11, 1, 3, 0);
const NOW = Date.UTC(2026, 11, 1, 11, 0);

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-background-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function createRoot(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-background-hermes-"));
  assert.equal(resolve(root).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Hermes root must live outside the repository");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hermes = join(root, "hermes");
  const path = join(hermes, "state.db");
  fs.mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY);
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      timestamp REAL NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      compacted INTEGER NOT NULL DEFAULT 0,
      display_metadata TEXT
    );
  `);
  db.prepare("INSERT INTO sessions (id) VALUES (?)").run("s1");
  db.prepare(`
    INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_metadata)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run("s1", "user", "1A", ANSWER_AT / 1000, 1, 0, null);
  db.close();
  return hermes;
}

function agentEntry(lastAt = ANSWER_AT) {
  return {
    agent: {
      id: "agent-a",
      title: "Plan talk",
      updatedAt: new Date(lastAt).toISOString(),
      lastUserMessageAt: new Date(lastAt).toISOString(),
      labels: {},
      runtimeInfo: { sessionId: "s1" },
    },
  };
}

function fakePaseo(lastAt = ANSWER_AT) {
  return {
    agents: {
      async list() {
        return { entries: [agentEntry(lastAt)], pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref() {
        return {
          timeline: {
            async refetch() {
              return {
                entries: [
                  { timestamp: new Date(CARD_AT).toISOString(), seqStart: 1, item: { type: "assistant_message", text: REPLY, messageId: "m-1" } },
                  { timestamp: new Date(ANSWER_AT).toISOString(), seqStart: 2, item: { type: "user_message", text: "1A", messageId: "m-2" } },
                ],
                hasOlder: false,
                startCursor: null,
                error: null,
                gap: false,
                staleCursor: false,
              };
            },
          },
        };
      },
    },
  };
}

function stored(home, name) {
  return join(home, "plugin-data", "clear-chat", "history", name);
}

test("a background pass stores the day's messages and decisions without a screen", async t => {
  const home = createHome(t);
  const hermes = createRoot(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const result = await background.archiveRecent({
    archive, paseo: fakePaseo(), root: hermes, now: () => NOW, timeZone: "Asia/Tokyo", log: () => {},
  });
  assert.deepEqual({ ...result, backfill: undefined }, { messages: 1, decisions: 1, skipped: null, backfill: undefined });
  assert.equal(result.backfill.scanned, 1, "the sweep covered the conversation active in the window");
  assert.equal(result.backfill.complete, true);
  const messages = JSON.parse(fs.readFileSync(stored(home, "messages-2026-12.json"), "utf8"));
  assert.deepEqual(messages.messages.map(message => message.text), ["1A"]);
  const decisions = JSON.parse(fs.readFileSync(stored(home, "decisions-2026-12.json"), "utf8"));
  assert.deepEqual(decisions.decisions.map(entry => [entry.question, entry.letter, entry.optionText]), [[1, "A", "Basic"]]);
});

test("a second background pass adds nothing", async t => {
  const home = createHome(t);
  const hermes = createRoot(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const options = { archive, paseo: fakePaseo(), root: hermes, now: () => NOW, timeZone: "Asia/Tokyo", log: () => {} };
  await background.archiveRecent(options);
  const again = await background.archiveRecent(options);
  assert.equal(again.decisions, 1);
  const decisions = JSON.parse(fs.readFileSync(stored(home, "decisions-2026-12.json"), "utf8"));
  assert.equal(decisions.decisions.length, 1, "the same exchange is still one decision");
});

test("a pass with no host handle reads nothing", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const result = await background.archiveRecent({ archive, paseo: null, now: () => NOW, log: () => {} });
  assert.deepEqual(result, { messages: 0, decisions: 0, skipped: "no-handle", backfill: null });
  assert.equal(fs.existsSync(join(home, "plugin-data")), false);
});

test("a pass with nothing active since yesterday reads nothing", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const result = await background.archiveRecent({
    archive,
    paseo: fakePaseo(ANSWER_AT - 5 * 86_400_000),
    now: () => NOW,
    timeZone: "Asia/Tokyo",
    log: () => {},
  });
  assert.equal(result.messages, 0);
  assert.equal(result.skipped, "nothing-active", "the two-day pass read nothing");
  assert.equal(fs.existsSync(stored(home, "messages-2026-12.json")), false, "no message was archived");
  // The sweep still walks the past even when the last two days are quiet, and records its place.
  assert.equal(result.backfill.scanned, 1);
  assert.equal(fs.existsSync(stored(home, "decisions-backfill.json")), true);
});
