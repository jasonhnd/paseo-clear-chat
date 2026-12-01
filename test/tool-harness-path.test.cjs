const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

test("two draw paths keep one component's state apart, store redraws included", t => {
  const h = createToolHarness("web", { storeRedraw: true });
  t.after(() => { h.unmount(); h.dispose(); });
  const { PathProbe, pathProbeStore } = h.load("test/helpers/path-probe-component.cjs");
  const press = tree => h.nodes(tree, node => typeof node.props?.onPress === "function")[0].props.onPress();
  const drawA = () => h.draw({ type: PathProbe, props: {} }, "a");

  press(drawA());
  assert.equal(h.text(drawA()), "1", "the same path keeps its state");
  assert.equal(h.text(h.draw({ type: PathProbe, props: {} }, "b")), "0", "a second path starts fresh");
  assert.equal(h.text(h.draw({ type: PathProbe, props: {} })), "0", "the default path is its own frame");

  press(drawA());
  pathProbeStore.set(1);
  assert.equal(h.text(h.currentTree()), "2", "a store redraw stays on the path the test drew");
});
