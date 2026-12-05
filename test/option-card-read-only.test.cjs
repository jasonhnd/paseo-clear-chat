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
const contrastThemes = [
  ["light", light],
  ["dark", dark],
  ["host light fixture", { ...light, foreground: "#1a1a1e", foregroundMuted: "#71717a" }],
  ["low-contrast dark", { ...dark, surface0: "#161820", foreground: "#fafafa", foregroundMuted: "#6f7486" }],
];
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

function colorChannels(color) {
  if (color.startsWith("#")) return color.slice(1).match(/../g).map(channel => Number.parseInt(channel, 16));
  return color.slice(color.indexOf("(") + 1, -1).split(",").map(Number);
}

function paint([r, g, b, alpha = 1], background) {
  return [r, g, b].map((channel, index) => channel * alpha + background[index] * (1 - alpha));
}

function luminance(channels) {
  const [r, g, b] = channels.map(value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function flattenStyle(style) {
  return Array.isArray(style) ? Object.assign({}, ...style.map(flattenStyle)) : style ?? {};
}

function renderedMutedText(tree, color, layers = [], path = []) {
  if (Array.isArray(tree)) return tree.flatMap(child => renderedMutedText(child, color, layers, path));
  if (!tree?.props) return [];
  const { style, testID, children } = tree.props;
  const { backgroundColor, color: ink, visibility } = flattenStyle(style);
  if (visibility === "hidden") return [];
  const backgrounds = !backgroundColor || backgroundColor === "transparent" ? layers : [...layers, backgroundColor];
  const ids = testID ? [...path, testID] : path;
  const result = renderedMutedText(children, color, backgrounds, ids);
  if (tree.type === "Text" && ink === color) result.push({ ids, backgrounds, node: tree });
  return result;
}

function checkRenderedContrast(entries, tokens, name) {
  assert.ok(entries.length, `${name} did not render muted text`);
  for (const { ids, backgrounds } of entries) {
    for (const [precision, snap] of [["fractional", value => value], ["8-bit", Math.round]]) {
      const surface = backgrounds.reduce((under, color) => paint(colorChannels(color), under).map(snap), colorChannels(tokens.surface0));
      const text = luminance(paint(colorChannels(tokens.foregroundMuted), surface).map(snap));
      const background = luminance(surface);
      const ratio = (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
      assert.ok(ratio >= 4.5, `${name} ${ids.join(" > ")} contrast at ${precision} precision was ${ratio} over ${backgrounds.join(" > ")}`);
    }
  }
}

for (const platform of ["web", "ios", "android"]) {
  for (const status of [undefined, "waiting", "ended", "unsafe"]) {
    test(`${platform} read-only ${status ?? "answered"}: muted text contrasts with the painted card and rows`, async t => {
      const { h, s, buildThemeTokens } = card(t, { platform, mountClient: false });
      const { OptionCard } = h.load("client/components/option-card.tsx");
      if (status) {
        s.setAnswerDraftStore({
          read: () => {
            if (status === "unsafe") throw new Error("Draft unavailable");
            if (status === "waiting") return { schema: 1, choices: { 0: "B" }, customDrafts: {}, customOpen: {}, activeQuestion: 0 };
          },
          write() {},
          clear() {},
        });
        s.publishUserMessage("a", 11, "Please wait until tomorrow.");
      } else {
        s.toggleMulti("a", 0);
        s.choose("a", 0, "B");
        await s.sendAnswer("a");
      }
      const session = s.getOptionSessionAt("a", 10);
      assert.equal(session.readOnly, true);
      assert.equal(session.followupStatus, status);
      for (const [name, colors] of contrastThemes) {
        const tokens = buildThemeTokens(colors, preferences);
        for (const surface of ["timeline", "popover"]) {
          const tree = h.draw({ type: OptionCard, props: { agentId: "a", at: 10, tokens, surface } });
          const entries = renderedMutedText(tree, tokens.foregroundMuted);
          // Check that both the card shell and actual row text were measured.
          assert.ok(entries.some(({ ids }) => ids.includes("option-answered")));
          assert.ok(entries.some(({ ids }) => ids.includes("option-row-A")));
          assert.ok(entries.some(({ ids, node }) => ids.includes("option-row-B") && h.text(node).includes("stable")));
          if (!status) assert.ok(entries.some(({ ids }) => ids.includes("option-multi-flag")));
          checkRenderedContrast(entries, tokens, `${name} ${surface}`);
        }
      }
    });
  }
}

for (const platform of ["web", "ios"]) {
  test(`${platform} editable: selected continuations, picker chevrons and footer text contrast with their fills`, t => {
    const h = harness(t, { platform, mountClient: false });
    const s = h.load("client/option-session.ts");
    const { OptionCard } = h.load("client/components/option-card.tsx");
    const { buildThemeTokens } = h.load("client/components/theme-tokens.ts");
    const questions = [
      "1) Which rollout?\nA. Keep the current rollout\nB. Try a canary\n   Use the **stable** build.",
      ...[2, 3, 4].map(n => `${n}) Which plan for step ${n}?\nA. Start\nB. Wait`),
    ];
    s.publishAssistantReply("a", { at: 10, text: questions.join("\n\n") + "\n\nReply with one letter per question." });
    s.choose("a", 0, "B");
    s.setActiveQuestion("a", 0, 10);
    assert.equal(s.getOptionSessionAt("a", 10).readOnly, false);
    for (const [name, colors] of contrastThemes) {
      const tokens = buildThemeTokens(colors, preferences);
      const tree = h.draw({ type: OptionCard, props: { agentId: "a", at: 10, tokens } });
      const entries = renderedMutedText(tree, tokens.foregroundMuted);
      const continuation = entries.find(({ ids, node }) => ids.includes("option-row-B") && h.text(node).includes("stable"));
      assert.equal(continuation?.backgrounds.at(-1), tokens.accentBg);
      assert.ok(entries.some(({ ids }) => ids.includes("option-question-picker")));
      assert.ok(entries.some(({ ids, backgrounds }) => ids.includes("option-send") && backgrounds.at(-1) === tokens.surface2));
      checkRenderedContrast(entries, tokens, name);
    }
  });
}

test("correcting muted text does not alter neighboring tokens", t => {
  const h = harness(t);
  const { buildThemeTokens, withAlpha } = h.load("client/components/theme-tokens.ts");
  for (const [name, colors] of [
    ...contrastThemes,
    ["tinted foreground", { ...light, foreground: "#14285a", foregroundMuted: "#a0a0a0" }],
  ]) {
    const tokens = buildThemeTokens(colors, preferences);
    assert.notEqual(tokens.foregroundMuted, colors.foregroundMuted, name);
    assert.notEqual(tokens.foregroundMuted, colors.foreground, name);
    assert.equal(tokens.foreground, colors.foreground);
    assert.equal(tokens.userTextMuted, colors.foregroundMuted);
    assert.equal(tokens.foregroundSubtle, withAlpha(colors.foregroundMuted, 0.7));
    assert.equal(tokens.danger, colors.statusDanger);
    assert.equal(tokens.accent, colors.accent);
    assert.equal(tokens.border, withAlpha(colors.foreground, tokens.isDark ? 0.09 : 0.1));
  }
});

test("passing muted colors keep their format and translucent colors are checked as painted", t => {
  const { h, s, draw, buildThemeTokens } = card(t);
  s.setAnswerDraftStore({ read: () => undefined, write() {}, clear() {} });
  s.publishUserMessage("a", 11, "Please wait until tomorrow.");
  assert.equal(s.getOptionSessionAt("a", 10).followupStatus, "ended");
  for (const [colors, foregroundMuted, passes] of [
    [light, "rgb(98, 98, 98)", true],
    [dark, "rgb(136, 136, 136)", true],
    [light, "rgba(0, 0, 0, 0.8)", true],
    [light, "rgba(0, 0, 0, 0.35)", false],
    [light, "rgb(105, 105, 105)", false],
    [{ ...light, foreground: "#767676" }, "#8a8a8a", false],
  ]) {
    const tokens = buildThemeTokens({ ...colors, foregroundMuted }, preferences);
    const tree = draw(tokens);
    const entries = renderedMutedText(tree, tokens.foregroundMuted);
    checkRenderedContrast(entries, tokens, foregroundMuted);
    if (passes) assert.equal(tokens.foregroundMuted, foregroundMuted);
    else assert.notEqual(tokens.foregroundMuted, foregroundMuted);
    assert.ok(entries.some(({ node }) => h.text(node).includes("stable")));
  }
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
