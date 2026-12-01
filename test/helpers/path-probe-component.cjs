const React = require("react");

/**
 * A component whose state lives under the draw path, plus a tiny external store.
 *
 * The harness path test uses both: one path keeps its own counter, and a store notification
 * must redraw the tree on the path the test drew rather than start from another frame.
 */
const listeners = new Set();
let revision = 0;

const pathProbeStore = {
  set(next) {
    revision = next;
    for (const listener of [...listeners]) listener();
  },
};

function PathProbe() {
  const [count, setCount] = React.useState(0);
  React.useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => revision,
  );
  return {
    type: "Text",
    props: {
      testID: "path-probe",
      children: String(count),
      onPress: () => setCount(count + 1),
    },
  };
}

module.exports = { PathProbe, pathProbeStore };
