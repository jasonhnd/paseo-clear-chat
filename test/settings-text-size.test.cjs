const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const colors = {
  surface0: "#171717", foreground: "#eeeeee", foregroundMuted: "#bbbbbb",
  accent: "#5896ee", accentForeground: "#0a0a0a", statusDanger: "#dd5555",
};
const turn = () => new Promise(setImmediate);
const styleOf = node => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean));

function settings(t, options) {
  const h = createToolHarness("web", {
    width: 390, settingsPage: true, themeTokens: true, storeRedraw: true, ...options,
  });
  t.after(async () => { h.unmount(); await h.dispose(); });
  const screen = h.settingsScreens.get("chat-presentation");
  const draw = () => h.draw({ type: screen.Component, props: { theme: { colors } } });
  const one = (tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
  return { h, draw, one };
}

test("text size is applied before the host writes, and a new client restores the selected size", async t => {
  let values = { preferences: { notificationLanguage: "en", showAnswerCard: false }, legacyMigrated: true };
  let revision = 0;
  const presentationHost = { async rpc(contract, input) {
    if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values: structuredClone(values) };
    assert.equal(input.revision, String(revision));
    values = structuredClone(input.values);
    return { status: "saved", revision: String(++revision), values: structuredClone(values) };
  } };
  const { h, draw, one } = settings(t, { presentationHost });
  await turn();
  const initial = draw();
  const select = (tree, size) => one(tree, `settings-text-size-${size}`);
  assert.equal(select(initial, 1).props.accessibilityState.selected, true);
  assert.equal(styleOf(one(initial, "settings-text-size")).flexWrap, "wrap");
  assert.deepEqual([0.9, 1, 1.15, 1.3].map(size => h.text(select(initial, size))), ["Small", "Default", "Large", "Extra large"]);
  select(initial, 1).props.onPress();
  await turn();
  assert.equal(revision, 0, "pressing the active choice does not write again");

  const preferences = h.load("client/preferences.ts");
  const { buildThemeTokens } = h.load("client/components/theme-tokens.ts");
  for (const [size, fontSize, lineHeight] of [[0.9, 14.5, 18], [1.15, 18.5, 23], [1, 16, 20], [1.3, 21, 26]]) {
    const beforeWrite = revision;
    select(h.currentTree(), size).props.onPress();
    const now = h.currentTree();
    assert.equal(revision, beforeWrite, "the host has not saved the selection yet");
    assert.equal(preferences.getEnhancerPreferences().textScale, size);
    const tokens = buildThemeTokens(colors, preferences.getEnhancerPreferences());
    assert.equal(tokens.fs(16), fontSize);
    assert.deepEqual([0.9, 1, 1.15, 1.3].filter(candidate => select(now, candidate).props.accessibilityState.selected), [size]);
    assert.equal(select(now, size).props["aria-pressed"], true);
    assert.equal(styleOf(select(now, size)).minHeight, 44);
    const box = styleOf(one(now, "saved-replies-input"));
    const chrome = (box.paddingVertical + box.borderWidth) * 2;
    assert.deepEqual([box.fontSize, box.lineHeight, box.minHeight, box.maxHeight],
      [fontSize, lineHeight, lineHeight * 4 + chrome, lineHeight * 8 + chrome]);
    for (const node of h.nodes(initial, node => node.type === "Text" && Number.isFinite(styleOf(node).fontSize))) {
      const matching = h.nodes(now, item => item.type === "Text" && h.text(item) === h.text(node))[0];
      const base = styleOf(node), scaled = styleOf(matching);
      assert.equal(scaled.fontSize, tokens.fs(base.fontSize), h.text(node));
      if (base.lineHeight !== undefined) assert.equal(scaled.lineHeight, tokens.fs(base.lineHeight), h.text(node));
    }
    const quietStart = one(now, "question-quiet-start");
    assert.equal(styleOf(quietStart).fontSize, tokens.fs(13));
    await turn();
    assert.equal(revision, beforeWrite + 1);
    assert.equal(values.preferences.textScale, size);
    assert.equal(values.preferences.showAnswerCard, false, "unrelated settings survive");
  }

  const fresh = settings(t, { presentationHost });
  await turn();
  const restored = fresh.draw();
  assert.equal(fresh.one(restored, "settings-text-size-1.3").props.accessibilityState.selected, true);
  assert.equal(styleOf(fresh.one(restored, "saved-replies-input")).lineHeight, 26);
});

const copy = {
  en: ["Show an answer button above the message box", "It appears after a reply asks lettered questions; press it to open the answer card. Answered questions are recorded in What I said on the left."],
  "zh-CN": ["在消息输入框上方显示答题按钮", "回复提出带字母选项的问题后，按钮就会出现。点击打开答题卡，已答的问题会记录在左侧的「我说的话」里。"],
  ja: ["入力欄の上に回答ボタンを表示", "返信にアルファベットの選択肢がある質問が含まれると、ボタンが表示されます。押すと回答カードが開きます。回答済みの質問は左側の「自分の発言」に記録されます。"],
};

for (const [locale, [label, description]] of Object.entries(copy)) {
  test(`${locale}: the first switch explains the button above the message box and keeps its setting`, async t => {
    let values = { preferences: { notificationLanguage: locale }, legacyMigrated: true };
    const { h, draw } = settings(t, { locale, presentationHost: { async rpc(contract, input) {
      if (contract.name.endsWith(".read")) return { status: "ready", revision: "0", values };
      values = input.values;
      return { status: "saved", revision: "1", values };
    } } });
    await turn();
    const tree = draw();
    const first = h.nodes(tree, node => node.props.accessibilityRole === "switch")[0];
    assert.equal(first.props.accessibilityLabel, label);
    assert.equal(first.props.accessibilityState.checked, true);
    assert.ok(h.nodes(tree, node => node.type === "Text" && h.text(node) === description).length);
    first.props.onPress();
    assert.equal(h.nodes(h.currentTree(), node => node.props.accessibilityRole === "switch")[0].props.accessibilityState.checked, false);
    await turn();
    assert.equal(values.preferences.showAnswerCard, false);
  });
}
