const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const at = new Date(2026, 2, 15, 9).getTime();
const exactText = "  first line\r\n\r\nlast line  \r\n";
const quotedText = ">   first line\n>\n> last line  \n\n";
const en = require("../client/locales/en.json").myMessages;
const pasteHintToast = en.quotePasteHint;
const draftFallbackToast = en.quoteDraftFallback;
const destination = { agentId: "target", serverId: "screen-host" };
const settle = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t, options = {}) {
  const {
    platform = "web", locale = "en", text = exactText, composers,
    navigation, copyFails = false, archived = false,
  } = options;
  const events = [];
  const directory = [
    { id: "other", title: "Other conversation", updatedAt: new Date(at + 1000).toISOString() },
    { id: "target", title: "Target conversation", updatedAt: new Date(at).toISOString(),
      ...(archived ? { archivedAt: new Date(at + 2000).toISOString() } : {}) },
  ];
  const paseo = { agents: {
    async list({ filter }) {
      return {
        entries: directory.filter(agent => !agent.archivedAt || filter.includeArchived)
          .map(agent => ({ agent: { ...agent, lastUserMessageAt: agent.updatedAt } })),
        pageInfo: { hasMore: false },
      };
    },
    ref(id) {
      const agent = directory.find(agent => agent.id === id);
      assert.ok(agent, `Unexpected history request for ${id}`);
      return { timeline: {
        async refetch() {
          return { hasOlder: false, entries: [{
            timestamp: agent.updatedAt, seqStart: 1,
            item: { type: "user_message", text: id === "target" ? text : "another message" },
          }] };
        },
      } };
    },
  } };
  const h = createToolHarness(platform, {
    width: 390, locale, paseo, composers: () => [],
    preferences: { showAnswerCard: false },
    copyText(value) {
      events.push(["clipboard", value]);
      if (copyFails) throw new Error("Clipboard unavailable");
    },
  });
  h.load("client/my-messages-clock.ts").setMyMessagesClock(() => at);
  t.after(() => { h.unmount(); h.dispose(); });
  const props = {
    theme: { colors: {} },
    layout: { platform, compact: true },
    host: { id: "screen-host", label: "Host" },
    params: {},
    navigation: Object.hasOwn(options, "navigation") ? navigation : {
      openAgent(input) { events.push(["open", input]); },
    },
  };
  let Component;
  const host = composers ? { composers(selector) { events.push(["composers", selector]); return composers(selector); } } : {};
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    ...host,
    addScreen(screen) { Component = screen.Component; return () => {}; },
    addSidebarHeaderItem: () => () => {},
  });
  t.after(stop);
  const draw = () => h.draw({ type: Component, props });
  draw();
  await settle();
  const tree = draw();
  const elements = id => h.nodes(tree, n => n.props.testID === id);
  const rows = elements("my-messages-screen-row");
  assert.equal(rows.length, 2);
  assert.equal(elements("my-message-copy").length, rows.length);
  assert.equal(elements("my-message-quote").length, rows.length);
  const index = rows.length - 1;
  return { h, tree, events, row: rows[index], copy: elements("my-message-copy")[index], quote: elements("my-message-quote")[index] };
}

function pathTo(tree, target) {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const path = pathTo(child, target);
      if (path) return path;
    }
  } else if (tree && typeof tree === "object") {
    if (tree === target) return [tree];
    const children = pathTo(tree.props?.children, target);
    if (children) return [tree, ...children];
  }
  return null;
}

function pressButton(tree, button, row) {
  const path = pathTo(tree, button);
  assert.ok(path);
  // A web click bubbles through ancestors, and a native Pressable must not be nested
  // in the row responder. Neither can reach the row when the controls are siblings.
  assert.ok(!path.includes(row), "the action must be outside the row Pressable");
  assert.ok(path.slice(0, -1).every(node => !node.props.onPress), "no ancestor may handle the button press");
  button.props.onPress();
}

test("screen row opens the selected agent on the screen host without copying", async t => {
  const { h, events, row } = await fixture(t);
  assert.match(row.props.accessibilityLabel, /Target conversation/);
  assert.equal(row.props.accessibilityHint, "Opens the conversation");
  row.props.onPress();
  await settle();
  assert.deepEqual(events, [["open", destination]]);
  assert.deepEqual(h.copies, []);
  assert.deepEqual(h.toasts, []);
});

test("screen row copies and toasts when navigation or openAgent is missing", async t => {
  for (const navigation of [undefined, {}]) {
    const { h, row } = await fixture(t, { navigation });
    assert.equal(row.props.accessibilityHint, undefined);
    row.props.onPress();
    await settle();
    assert.deepEqual(h.copies, [exactText]);
    assert.deepEqual(h.toasts, ["Copied"]);
  }
});

for (const platform of ["web", "ios", "android"]) {
  test(`screen Copy and Quote buttons do not trigger the row press on ${platform} at 390 px`, async t => {
    const inserts = [];
    const focuses = [];
    const f = await fixture(t, { platform, composers: () => [{
      async focus() { focuses.push("focus"); },
      insertText: value => inserts.push(value),
    }] });
    pressButton(f.tree, f.copy, f.row);
    await settle();
    assert.deepEqual(f.events, [["clipboard", exactText]]);
    assert.deepEqual(f.h.toasts, ["Copied"]);
    pressButton(f.tree, f.quote, f.row);
    await settle();
    assert.deepEqual(f.events, [
      ["clipboard", exactText],
      ["clipboard", quotedText],
      ["open", destination],
      ["composers", { agentId: "target" }],
    ]);
    assert.deepEqual(f.h.toasts, ["Copied", pasteHintToast]);
    assert.deepEqual(focuses, ["focus"]);
    assert.deepEqual(inserts, [], "quoting copies the text instead of writing the draft");
  });
}

test("screen Quote copies the quote, opens and focuses the conversation, and leaves the draft alone", async t => {
  const written = [];
  const calls = [];
  const { h, events, quote } = await fixture(t, {
    text: "note",
    composers: ({ agentId }) => [{
      prompt: "DRAFT-KEEP\n\n",
      async focus() { calls.push(["focus", agentId]); },
      setPrompt(value) { written.push(["set", value]); },
      insertText(value) { written.push(["insert", value]); },
    }],
  });
  quote.props.onPress();
  await settle();
  assert.deepEqual(h.copies, ["> note\n\n"]);
  assert.deepEqual(h.toasts, [pasteHintToast]);
  assert.deepEqual(written, [], "the success path must not change the draft");
  assert.deepEqual(calls, [["focus", "target"]]);
  assert.deepEqual(events, [
    ["clipboard", "> note\n\n"],
    ["open", destination],
    ["composers", { agentId: "target" }],
  ]);
});

test("screen Quote waits for focus before finishing without inserting while focus is pending", async t => {
  let resolveFocus;
  const focus = new Promise(resolve => { resolveFocus = resolve; });
  const calls = [];
  const { h, events, quote } = await fixture(t, { composers: ({ agentId }) => [{
    prompt: "DRAFT-KEEP",
    focus() { calls.push(["focus", agentId]); return focus; },
    setPrompt(value) { calls.push(["set", agentId, value]); },
    insertText(value) { calls.push(["insert", agentId, value]); },
  }] });
  quote.props.onPress();
  await settle();
  assert.deepEqual(events, [["clipboard", quotedText], ["open", destination], ["composers", { agentId: "target" }]]);
  assert.deepEqual(calls, [["focus", "target"]]);
  assert.deepEqual(h.toasts, [pasteHintToast]);
  resolveFocus();
  await settle();
  assert.deepEqual(calls, [["focus", "target"]], "no draft write arrives when focus resolves");
  assert.deepEqual(h.copies, [quotedText]);
});

test("Quote prefixes every line and adds one blank line after the quote", async t => {
  for (const [text, expected] of [
    ["line1\nline2", "> line1\n> line2\n\n"],
    ["line1\n\nline2", "> line1\n>\n> line2\n\n"],
    ["line1\n", "> line1\n\n"],
    ["\n\nline1\n  \nline2\n\n", "> line1\n>\n> line2\n\n"],
    [exactText, quotedText],
  ]) {
    const { h, quote } = await fixture(t, { text });
    quote.props.onPress();
    await settle();
    assert.deepEqual(h.copies, [expected]);
    assert.deepEqual(h.toasts, [pasteHintToast]);
  }
});

test("screen Quote copies and opens an archived conversation when no composer resolves", async t => {
  const { h, events, quote } = await fixture(t, { archived: true, composers: () => [] });
  quote.props.onPress();
  await settle();
  assert.deepEqual(events, [
    ["clipboard", quotedText],
    ["open", destination],
    ["composers", { agentId: "target" }],
  ]);
  assert.deepEqual(h.toasts, [pasteHintToast]);
});

test("screen Quote keeps the copied quote when focus rejects", async t => {
  const calls = [];
  const written = [];
  const { h, events, quote } = await fixture(t, { composers: () => [{
    prompt: "DRAFT-KEEP",
    async focus() { calls.push("focus"); throw new Error("Focus unavailable"); },
    setPrompt(value) { written.push(value); },
    insertText(value) { written.push(value); },
  }] });
  quote.props.onPress();
  await settle();
  assert.deepEqual(calls, ["focus"]);
  assert.deepEqual(written, []);
  assert.deepEqual(events, [
    ["clipboard", quotedText],
    ["open", destination],
    ["composers", { agentId: "target" }],
  ]);
  assert.deepEqual(h.toasts, [pasteHintToast]);
});

test("screen Quote copies on an older host and still copies if navigation throws", async t => {
  let navigationAttempts = 0;
  for (const navigation of [undefined, { openAgent() { navigationAttempts++; throw new Error("Cannot open"); } }]) {
    const { h, quote } = await fixture(t, { navigation });
    quote.props.onPress();
    await settle();
    assert.deepEqual(h.copies, [quotedText]);
    assert.deepEqual(h.toasts, [pasteHintToast]);
  }
  assert.equal(navigationAttempts, 1);
});

test("Quote focuses the composer when the host has no navigation", async t => {
  const focuses = [];
  const { h, events, quote } = await fixture(t, {
    navigation: undefined,
    composers: ({ agentId }) => [{
      prompt: "DRAFT-KEEP",
      async focus() { focuses.push(agentId); },
      setPrompt(value) { focuses.push(["set", value]); },
    }],
  });
  quote.props.onPress();
  await settle();
  assert.deepEqual(focuses, ["target"]);
  assert.deepEqual(events, [["clipboard", quotedText], ["composers", { agentId: "target" }]]);
  assert.deepEqual(h.copies, [quotedText]);
  assert.deepEqual(h.toasts, [pasteHintToast]);
});

test("Quote appends to the end of the draft with a blank line when the clipboard fails", async t => {
  const note = "> note\n\n";
  const cases = [
    ["", note],
    ["DRAFT-KEEP", `DRAFT-KEEP\n\n${note}`],
    ["DRAFT-KEEP\n", `DRAFT-KEEP\n\n${note}`],
    ["DRAFT-KEEP\n\n", `DRAFT-KEEP\n\n${note}`],
    ["DRAFT-KEEP\r\n", `DRAFT-KEEP\r\n\n${note}`],
    ["DRAFT-KEEP\r\n\r\n", `DRAFT-KEEP\r\n\r\n${note}`],
    ["   ", `   \n\n${note}`],
    ["\n", `\n\n${note}`],
  ];
  for (const [prompt, expected] of cases) {
    const written = [];
    const { h, quote } = await fixture(t, {
      text: "note",
      copyFails: true,
      composers: () => [{
        prompt,
        async focus() {},
        setPrompt(value) { written.push(value); },
        insertText(value) { written.push(value); },
      }],
    });
    quote.props.onPress();
    await settle();
    assert.equal(written.at(-1), expected, `draft ${JSON.stringify(prompt)}`);
    assert.equal(written.length, 1, "the draft is replaced once, not inserted again");
    assert.deepEqual(h.toasts, [draftFallbackToast]);
  }
});

test("Quote appends to the end of the draft when the clipboard fails with an existing draft", async t => {
  const note = "> note\n\n";
  const written = [];
  const { h, quote } = await fixture(t, {
    text: "note",
    copyFails: true,
    composers: () => [{
      prompt: "DRAFT-KEEP\n\n",
      async focus() {},
      setPrompt(value) { written.push(value); },
      insertText() { written.push("inserted"); },
    }],
  });
  quote.props.onPress();
  await settle();
  assert.deepEqual(written, [`DRAFT-KEEP\n\n${note}`]);
  assert.deepEqual(h.toasts, [draftFallbackToast]);
});

test("Quote reads the composer returned after focus during the clipboard fallback", async t => {
  const note = "> note\n\n";
  const written = [];
  let focused = false;
  const { quote } = await fixture(t, {
    text: "note",
    copyFails: true,
    composers: () => focused
      ? [{
        prompt: "DRAFT-KEEP",
        async focus() {},
        setPrompt(value) { written.push(["live", value]); },
        insertText(value) { written.push(["live-insert", value]); },
      }]
      : [{
        prompt: "",
        async focus() { focused = true; },
        setPrompt(value) { written.push(["before", value]); },
        insertText(value) { written.push(["before-insert", value]); },
      }],
  });
  quote.props.onPress();
  await settle();
  assert.deepEqual(written, [["live", `DRAFT-KEEP\n\n${note}`]]);
});

test("Copy uses the existing no-text and clipboard-failed feedback", async t => {
  const image = await fixture(t, { text: "  " });
  image.copy.props.onPress();
  await settle();
  assert.deepEqual(image.h.copies, []);
  assert.deepEqual(image.h.toasts, ["This message has no text to copy"]);

  const failed = await fixture(t, { copyFails: true });
  failed.copy.props.onPress();
  await settle();
  assert.deepEqual(failed.h.copies, [exactText]);
  assert.deepEqual(failed.h.toasts, ["Could not copy this message"]);
});

test("Quote reports a clipboard failure that cannot fall back to the draft", async t => {
  const { h, events, quote } = await fixture(t, { copyFails: true });
  quote.props.onPress();
  await settle();
  assert.deepEqual(events, [["clipboard", quotedText], ["open", destination]]);
  assert.deepEqual(h.toasts, ["Could not copy this message"]);
});

test("all three locales define action labels, accessibility text and the quote toasts", async t => {
  for (const [locale, [copyLabel, quoteLabel]] of Object.entries({
    en: ["Copy", "Quote"], "zh-CN": ["复制", "引用"], ja: ["コピー", "引用"],
  })) {
    const { myMessages } = require(`../client/locales/${locale}.json`);
    for (const key of ["copy", "quote", "screenOpenHint", "quotePasteHint", "quoteDraftFallback"]) {
      assert.ok(myMessages[key]?.trim(), `${locale} is missing myMessages.${key}`);
    }
    const { h, row, copy, quote } = await fixture(t, { locale });
    assert.equal(h.text(copy), copyLabel);
    assert.equal(copy.props.accessibilityLabel, copyLabel);
    assert.equal(h.text(quote), quoteLabel);
    assert.equal(quote.props.accessibilityLabel, quoteLabel);
    assert.equal(row.props.accessibilityHint, myMessages.screenOpenHint);
    quote.props.onPress();
    await settle();
    assert.deepEqual(h.toasts, [myMessages.quotePasteHint]);

    const fallback = await fixture(t, {
      locale,
      copyFails: true,
      composers: () => [{ prompt: "draft", async focus() {}, setPrompt() {} }],
    });
    fallback.quote.props.onPress();
    await settle();
    assert.deepEqual(fallback.h.toasts, [myMessages.quoteDraftFallback]);
  }
});

test("Quote on a message without text says so and inserts or copies nothing", async t => {
  const calls = [];
  const { h, events, quote } = await fixture(t, { text: "   ", composers: () => [{
    async focus() { calls.push("focus"); },
    insertText(value) { calls.push(["insert", value]); },
  }] });
  quote.props.onPress();
  await settle();
  assert.deepEqual(calls, [], "no focus or insert for an empty message");
  assert.deepEqual(events.filter(event => event[0] !== "composers"), [], "no navigation or clipboard");
  assert.deepEqual(h.copies, []);
  assert.deepEqual(h.toasts, ["This message has no text to quote"]);
});

test("Quote inserts into the composer the host reports after focus during the clipboard fallback", async t => {
  const calls = [];
  let generation = 0;
  const { h, quote } = await fixture(t, {
    copyFails: true,
    composers: ({ agentId }) => {
      const handle = ++generation;
      return [{
        async focus() { calls.push(["focus", agentId, handle]); },
        insertText(value) { calls.push(["insert", agentId, handle, value]); },
      }];
    },
  });
  quote.props.onPress();
  await settle();
  assert.deepEqual(calls, [["focus", "target", 1], ["insert", "target", 2, quotedText]]);
  assert.deepEqual(h.toasts, [draftFallbackToast]);
});

test("Quote stays fast for a message with many CRLF line breaks", async t => {
  // Line breaks between two text lines are the shape that makes a nested-quantifier
  // trim backtrack; a run at the very end does not.
  const text = "p1" + "\r\n".repeat(26) + "p2" + "\r\n".repeat(26);
  const { h, quote } = await fixture(t, { text });
  const started = Date.now();
  quote.props.onPress();
  await settle();
  const elapsed = Date.now() - started;
  assert.deepEqual(h.copies, ["> p1\n" + ">\n".repeat(25) + "> p2\n\n"]);
  assert.ok(elapsed < 1000, `quoting must not backtrack on repeated line breaks (${elapsed} ms)`);
});

test("Quote does not write a stale composer when the target disappears during the clipboard fallback", async t => {
  const calls = [];
  let asked = 0;
  const { h, events, quote } = await fixture(t, {
    copyFails: true,
    composers: ({ agentId }) => (++asked === 1 ? [{
      prompt: "draft",
      async focus() { calls.push(["focus", agentId]); },
      setPrompt(value) { calls.push(["set", agentId, value]); },
      insertText(value) { calls.push(["insert", agentId, value]); },
    }] : []),
  });
  quote.props.onPress();
  await settle();
  assert.deepEqual(calls, [["focus", "target"]]);
  assert.deepEqual(events, [
    ["clipboard", quotedText],
    ["composers", { agentId: "target" }],
    ["composers", { agentId: "target" }],
    ["open", destination],
  ]);
  assert.deepEqual(h.toasts, ["Could not copy this message"]);
});