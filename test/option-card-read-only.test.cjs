const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = `Which rollout?
A. Keep the current rollout
B. Read the [rollout guide](https://example.com/guide)
   Use the **stable** build.
C. Start a canary

Reply: B`;

const light = {
  surface0: "#ffffff", foreground: "#212121", foregroundMuted: "#777777",
  accent: "#20744a", accentForeground: "#ffffff", statusDanger: "#c44a4a",
};
const dark = {
  ...light, surface0: "#000000", foreground: "#eeeeee", foregroundMuted: "#747474",
};
const preferences = { accent: "host", textScale: 1.3 };

function harness(t, options = {}) {
  const h = createToolHarness(options.platform ?? "web", { themeTokens: true, agents: { a: { status: "idle" } }, ...options });
  t.after(async () => { h.unmount(); await h.dispose(); });
  return h;
}

function card(t, options) {
  const h = harness(t, options);
  const s = h.load("client/option-session.ts");
  const { OptionCard } = h.load("client/components/option-card.tsx");
  const { buildThemeTokens } = h.load("client/components/theme-tokens.ts");
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.setOptionSender(async () => {});
  const tokens = buildThemeTokens(light, preferences);
  const draw = (theme = tokens) => h.draw({ type: OptionCard, props: { agentId: "a", at: 10, tokens: theme, surface: "popover" } });
  const one = (tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
  return { h, s, draw, one, tokens, buildThemeTokens };
}

test("an answered card stays opaque with foreground text, scaled status, and no Send controls", async t => {
  const { h, s, draw, one, tokens } = card(t);
  s.choose("a", 0, "B");
  const editable = draw();
  assert.ok(one(editable, "option-send"));
  assert.equal(one(editable, "option-read-only-status"), undefined);
  await s.sendAnswer("a");

  const answered = draw();
  assert.equal(one(answered, "option-card").props.style.opacity ?? 1, 1);
  const status = one(answered, "option-read-only-status");
  assert.equal(h.text(status), "Answered · read-only");
  assert.equal(status.props.style.fontSize, tokens.fs(12));
  assert.equal(status.props.style.color, tokens.foregroundMuted);
  const main = h.nodes(one(answered, "option-row-B"), node => node.type === "Text"
    && h.text(node).replace(/\s+/g, " ") === "Read the rollout guide")[0];
  assert.equal(main.props.style.color, tokens.foreground);
  assert.equal(main.props.style.fontSize, tokens.fs(13));
  assert.equal(one(answered, "option-send"), undefined);
  assert.equal(one(answered, "option-send-answered"), undefined);
});

for (const [locale, platform, separator, hint] of [
  ["en", "web", ": ", "This option can’t be changed."],
  ["zh-CN", "ios", "：", "此选项无法更改。"],
  ["ja", "android", "：", "この選択肢は変更できません。"],
]) {
  test(`${locale}: read-only rows keep the editable plain-text names and expose their selection`, async t => {
    const { h, s, draw, one } = card(t, { locale, platform });
    const editable = draw();
    const editableB = one(editable, "option-row-B");
    assert.equal(editableB.type, "Pressable");
    assert.equal(editableB.props.accessibilityHint, undefined);
    assert.equal(editableB.props.accessibilityLabel, `B${separator}Read the rollout guide\nUse the stable build.`);
    editableB.props.onPress();
    await s.sendAnswer("a");
    const answered = draw();
    for (const letter of "ABC") {
      const id = `option-row-${letter}`;
      const row = one(answered, id);
      assert.equal(row.type, "View");
      assert.equal(row.props.onPress, undefined);
      assert.equal(row.props.accessible, true);
      assert.equal(row.props.accessibilityRole, "radio");
      assert.equal(row.props.accessibilityLabel, one(editable, id).props.accessibilityLabel);
      assert.equal(row.props.accessibilityHint, hint);
      assert.deepEqual(row.props.accessibilityState, { selected: letter === "B", checked: letter === "B", disabled: true });
      if (platform === "web") {
        assert.equal(row.props["aria-checked"], letter === "B");
        assert.equal(row.props["aria-disabled"], true);
      }
    }
    const [link] = h.nodes(one(answered, "option-row-B"), node => node.props.accessibilityRole === "link");
    assert.equal(typeof link.props.onPress, "function");
  });
}

test("multiple-choice answers expose checked and unchecked read-only rows", async t => {
  const { s, draw, one } = card(t);
  s.toggleMulti("a", 0);
  s.choose("a", 0, "A");
  s.choose("a", 0, "C");
  await s.sendAnswer("a");
  const tree = draw();
  for (const letter of "ABCD") {
    const row = one(tree, `option-row-${letter}`);
    const selected = letter === "A" || letter === "C";
    assert.equal(row.props.accessibilityRole, "checkbox");
    assert.deepEqual(row.props.accessibilityState, { selected, checked: selected, disabled: true });
    assert.equal(row.props.onPress, undefined);
  }
  assert.equal(one(tree, "option-row-D").props.accessibilityLabel, "D: Other");
});

test("the selected written answer's read-only name includes its letter and full text", async t => {
  const { s, draw, one } = card(t);
  s.openCustom("a", 0);
  s.setCustomDraft("a", 0, "Write it down\nthen review it");
  assert.equal(s.confirmCustom("a", 0), "confirmed");
  await s.sendAnswer("a");
  const row = one(draw(), "option-row-D");
  assert.equal(row.props.accessibilityLabel, "D: Write it down\nthen review it");
  assert.equal(row.props.accessibilityState.selected, true);
  assert.equal(row.props.onPress, undefined);
});

test("only muted text is corrected to the first passing shade on light and dark host surfaces", t => {
  const h = harness(t);
  const { buildThemeTokens, withAlpha } = h.load("client/components/theme-tokens.ts");
  // These adjacent shades straddle 4.5:1 on their respective surfaces.
  for (const [colors, expected] of [[light, "#767676"], [dark, "#757575"]]) {
    const tokens = buildThemeTokens(colors, preferences);
    assert.equal(tokens.foregroundMuted, expected);
    assert.equal(tokens.foreground, colors.foreground);
    assert.equal(tokens.userTextMuted, colors.foregroundMuted);
    assert.equal(tokens.foregroundSubtle, withAlpha(colors.foregroundMuted, 0.7));
    assert.equal(tokens.danger, colors.statusDanger);
    assert.equal(tokens.accent, colors.accent);
    assert.equal(tokens.border, withAlpha(colors.foreground, tokens.isDark ? 0.09 : 0.1));
  }
  assert.equal(buildThemeTokens({ ...light, foreground: "#14285a", foregroundMuted: "#a0a0a0" }, preferences).foregroundMuted, "#6f7688");
});

test("passing muted colors keep their format and translucent colors are checked as painted", t => {
  const h = harness(t);
  const { buildThemeTokens } = h.load("client/components/theme-tokens.ts");
  for (const [colors, foregroundMuted] of [[light, "rgb(118, 118, 118)"], [dark, "rgb(117, 117, 117)"], [light, "rgba(0, 0, 0, 0.8)"]]) {
    assert.equal(buildThemeTokens({ ...colors, foregroundMuted }, preferences).foregroundMuted, foregroundMuted);
  }
  assert.equal(buildThemeTokens({ ...light, foregroundMuted: "rgba(0, 0, 0, 0.35)" }, preferences).foregroundMuted, "#767676");
  assert.equal(buildThemeTokens({ ...light, foreground: "#888888", foregroundMuted: "#aaaaaa" }, preferences).foregroundMuted, "#888888");
});

test("both popover fade edges use the host surface when no DOM backdrop is available", t => {
  const { draw, one, buildThemeTokens } = card(t);
  for (const [surface0, clear] of [["#32516a", "rgba(50, 81, 106, 0)"], ["#fbefd8", "rgba(251, 239, 216, 0)"]]) {
    const tokens = buildThemeTokens({ ...light, surface0 }, preferences);
    const scroll = one(draw(tokens), "option-question-scroll");
    const scrollTo = y => scroll.props.onScroll({ nativeEvent: { contentOffset: { y }, contentSize: { height: 600 }, layoutMeasurement: { height: 200 } } });
    scrollTo(100);
    const overflow = draw(tokens);
    for (const edge of ["top", "bottom"]) {
      const cue = one(overflow, `option-scroll-fade-${edge}`);
      assert.equal(cue.props.style.backgroundImage, `linear-gradient(to ${edge}, ${clear}, ${surface0})`);
      assert.equal(cue.props.pointerEvents, "none");
    }
    scrollTo(400);
    assert.equal(one(draw(tokens), "option-scroll-fade-bottom"), undefined);
  }
});
