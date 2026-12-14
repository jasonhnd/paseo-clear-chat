const { readFileSync, existsSync, statSync } = require("node:fs");
const { createRequire } = require("node:module");
const { resolve, dirname, relative } = require("node:path");
const { runInThisContext } = require("node:vm");
const ts = require("typescript");
const { createExpansionHost } = require("./expansion-host.cjs");

// TypeScript transpilation is pure per file and dominates harness creation
// (measured ~644 ms per createToolHarness). Cache the compiled text at module
// scope; module instances are still re-evaluated per harness, so test state
// stays isolated exactly as before.
const transpiledSources = new Map();
function transpileFile(filename) {
  // Key on name + mtime + size: a file rewritten inside the same process must
  // not silently reuse an older transpilation of its previous contents.
  const info = statSync(filename);
  const key = `${filename}:${info.mtimeMs}:${info.size}`;
  let source = transpiledSources.get(key);
  if (source === undefined) {
    source = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    transpiledSources.set(key, source);
  }
  return source;
}

// Exercise the registered transformer, schema, live renderer and card bodies.
// Only the host runtime, animation, syntax painting and unrelated UI are shims.
function createToolHarness(platform = "ios", options = {}) {
  const root = resolve(__dirname, "../..");
  const cache = new Map(), frames = new Map(), transformers = options.timelineHost?.transformers ?? new Map(), renderers = options.timelineHost?.renderers ?? new Map();
  const settingsScreens = new Map(), sidebarHeaderItems = new Map(), composerPills = [];
  const dimensions = { width: options.width ?? 1440, height: options.height ?? 900, scale: 1, fontScale: 1, ...options.dimensions };
  const reveals = [], links = [], copies = [], toasts = [], imageReads = [];
  let frame;
  // The tree a test last drew. A store notification re-renders that tree, the way React
  // re-renders a component whose external store changed.
  let lastElement = null;
  let lastTree = null;
  // The path the test drew with. A store notification re-renders the last tree on that path,
  // so a redraw cannot move the component to another frame and read someone else's state.
  let lastPath = "root";
  let drawing = false;
  let redrawPending = 0;
  let externalDraws = 0;
  const pendingEffects = [];
  const flushEffects = () => { while (pendingEffects.length) pendingEffects.shift()(); };
  const jsx = (type, props, key) => ({ type, props: { ...(props ?? {}), ...(key !== undefined ? { key } : {}) } });
  const passthrough = props => props.children ?? null;
  const noop = () => {};
  const cleanup = () => noop;
  // Body replays exercise inline cards; detail/gesture suites opt into details explicitly.
  const preferences = { answerStyle: 'none', savedReplies: ['Go with the recommended', 'Leave it for now', 'Continue'], autoFillAnswer: true, sendHold: false, showJumpChips: false, keepItemLineBreaks: false, dismissedOptionReplies: [], delegatedTools: "", delegatedCodeBlocks: "", hiddenTools: "", foldMessagePrefixes: "", enhancedUserBubble: true, assistantMarkdown: true, markdownVariant: "document", textScale: 1, foldFinishedSteps: true, foldLongOutputAfter: 15, collapsedStepAction: "inline", ...options.preferences };
  const getPreferences = () => options.presentationHost ? load("client/preferences.ts").getEnhancerPreferences() : preferences;
  const answerDrafts = options.answerDrafts ?? new Map();
  const expansionHost = options.expansionHost ?? createExpansionHost();
  const rpcFunctions = new Map();
  const preferenceListeners = new Set();
  // Action-scope host (0.20.0): a screen activates a named scope while it is mounted, and a
  // keybinding action runs only through a handler in an active scope. Off unless a suite opts in,
  // so older-host suites keep the DOM-only keyboard path.
  const actionScopes = new Set();
  const actionHandlers = new Map();
  const actionsHost = options.actionsHost ? {
    useActionScope(name, scopeOptions) {
      if (scopeOptions?.active === false) return null;
      react.useEffect(() => {
        actionScopes.add(name);
        return () => { actionScopes.delete(name); };
      }, [name]);
      return { name };
    },
    useActionHandler(action, handler, handlerOptions) {
      react.useEffect(() => {
        const entry = { handler, scope: handlerOptions?.scope?.name ?? null };
        actionHandlers.set(action, entry);
        return () => { if (actionHandlers.get(action) === entry) actionHandlers.delete(action); };
      }, [action, handler]);
    },
  } : {};
  const timestamps = new WeakMap();
  let nextTimestamp = Date.parse("2026-01-01T12:00:00Z");
  const paseo = options.paseo ?? { agents: { ref: () => ({ refresh: async () => null }) } };
  const tokens = new Proxy({ fs: n => Math.round(n * getPreferences().textScale * 2) / 2, get textScale() { return getPreferences().textScale; }, boxShadow: {}, bubbleSurface: "#26262a", bubbleBorder: "rgba(250, 250, 250, 0.2)", bubbleText: "#fafafa", bubbleShadow: {}, syntax: {}, isDark: true }, { get: (obj, key) => obj[key] ?? "#888888" });
  function next(initial) {
    const index = frame.cursor++;
    if (!(index in frame.values)) frame.values[index] = typeof initial === "function" ? initial() : initial;
    return index;
  }
  const react = {
    Component: class Component {
      constructor(props) { this.props = props; }
    },
    createContext(value) {
      const context = { current: value };
      context.Provider = { context };
      return context;
    },
    useContext: context => context.current,
    useState(initial) {
      const owner = frame, index = next(initial);
      return [owner.values[index], value => {
        owner.values[index] = typeof value === "function" ? value(owner.values[index]) : value;
      }];
    },
    useRef: value => frame.values[next(() => ({ current: value }))],
    useMemo(fn, deps) {
      const index = frame.cursor++;
      const previous = frame.values[index];
      if (!previous || !deps || deps.length !== previous.deps?.length
        || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        frame.values[index] = { deps, value: fn() };
      }
      return frame.values[index].value;
    },
    useCallback: (fn, deps) => react.useMemo(() => fn, deps),
    useSyncExternalStore: (subscribe, getSnapshot) => {
      // Keep the real listener: a store notification must re-render the drawn tree, or a
      // test cannot tell a subscribed component from one that never subscribed. Only suites
      // that opt in get this; other suites redraw explicitly and rely on that cadence. The
      // opt-in is per suite, not per store: every external store in that suite redraws.
      // `snapshotRedraw` narrows that to React's own rule: a store notification re-renders
      // only when this hook's snapshot actually changed, so a suite can tell a component
      // that subscribed to a new value from one that merely re-renders on any notification.
      if (frame) {
        if (options.snapshotRedraw) {
          const seen = frame.values[next(() => ({ value: getSnapshot() }))];
          react.useEffect(() => subscribe(() => {
            const value = getSnapshot();
            if (Object.is(value, seen.value)) return;
            seen.value = value;
            redrawFromStore();
          }), [subscribe]);
        } else {
          react.useEffect(() => subscribe(options.storeRedraw ? () => redrawFromStore() : noop), [subscribe]);
        }
      }
      const rendered = getSnapshot();
      // React re-reads the snapshot after every commit and compares by identity: a new object
      // each call re-renders forever (React error #185). Fail here instead of hiding it.
      const checked = getSnapshot();
      if (!Object.is(rendered, checked)) {
        throw new Error("useSyncExternalStore getSnapshot must return a cached value (React error #185 when it does not)");
      }
      return rendered;
    },
    useEffect(fn, deps) {
      const owner = frame;
      const index = frame.cursor++;
      const previous = frame.values[index];
      if (!previous || deps?.some((value, i) => value !== previous[i])) {
        owner.values[index] = deps;
        const apply = () => { owner.effects.get(index)?.(); owner.effects.set(index, fn()); };
        if (options.deferEffects) pendingEffects.push(apply); else apply();
      }
    },
  };
  const translations = require("./translations.cjs").createTranslations(react, options);
  class Value {
    constructor(value) { this.value = value; }
    interpolate() { return this.value; }
    setValue(value) { this.value = value; }
  }
  const native = {
    View: "View", Text: "Text", Pressable: "Pressable", Image: "Image", ScrollView: "ScrollView",
    FlatList: props => jsx("Native.FlatList", { ...props, children: [props.ListHeaderComponent,
      props.data.slice(0, props.initialNumToRender ?? 10).map((item, index) => props.CellRendererComponent
        ? jsx(props.CellRendererComponent, { item, index, children: props.renderItem({ item, index }) })
        : props.renderItem({ item, index })),
      props.ListFooterComponent] }),
    SafeAreaView: "SafeAreaView",
    Modal: props => props.visible ? jsx("Native.Modal", props) : null,
    useWindowDimensions: () => {
      if (options.width !== undefined) dimensions.width = options.width;
      if (options.height !== undefined) dimensions.height = options.height;
      return dimensions;
    },
    PanResponder: { create: handlers => ({ panHandlers: {
      onMoveShouldSetResponder: handlers.onMoveShouldSetPanResponder,
      onResponderGrant: handlers.onPanResponderGrant,
      onResponderMove: handlers.onPanResponderMove,
      onResponderRelease: handlers.onPanResponderRelease,
      onResponderTerminate: handlers.onPanResponderTerminate,
    } }) },
    Platform: { OS: platform, isPad: options.isPad ?? false }, StyleSheet: { create: value => value },
    Animated: { Value, View: "Animated.View", timing: () => ({ start: noop, stop: noop }) },
    Linking: { openURL: (...args) => { links.push(args[0]); return options.openURL?.(...args) ?? Promise.resolve(); } },
  };
  // Same identity rule as client/preferences.ts: a reply snooze follows the conversation,
  // the reply-text hash and the directory's user message; a legacy entry matches its instant.
  const matchesReplySnooze = (entry, target) => {
    if (!entry || entry.agentId !== target.agentId) return false;
    if ("askedAt" in entry) return target.askedAt !== undefined && entry.askedAt === target.askedAt;
    return target.replyFingerprint.length > 0
      && entry.replyFingerprint === target.replyFingerprint
      && (entry.lastUserMessageAt ?? null) === (target.lastUserMessageAt ?? null);
  };
  const stubs = {
    "client/preferences": { patchStoredAnswerOutcome: (previous, messageId, outcome) => {
      const sent = previous && previous.sentAnswer;
      if (!previous || !sent || sent.messageId !== messageId || sent.outcome) return undefined;
      return { ...previous, sentAnswer: { ...sent, outcome } };
    }, getEnhancerPreferencesError: () => options.preferencesError ?? null, getStoredQueueTriage: () => { throw new Error("settings not read"); }, rememberQueueTriage: async () => {}, forgetQueueTriage: async () => {}, clearQueueTriage: async () => {}, getOptionAnswerDraft: (agentId, at) => answerDrafts.get(JSON.stringify([agentId, at])), saveOptionAnswerDraft: async (agentId, at, block) => { answerDrafts.set(JSON.stringify([agentId, at]), { block }); }, answerDraftQuestionCount: () => {
      // The default harness carries no draft-badge behaviour: its draft map stores
      // `{ block }` records under other keys, not stored answer drafts. A suite that needs
      // real counts (and their failure modes) passes `presentationHost` to load the real
      // client/preferences. Returning null keeps queue suites drawing plain rows.
      return null;
    }, initializeEnhancerPreferences: async () => {}, notificationLanguageFor: locale => { const value = (locale ?? "").toLowerCase(); return value.startsWith("zh") ? "zh-CN" : value.startsWith("ja") ? "ja" : "en"; }, rememberNotificationLanguage: async () => {}, discardPendingNotificationLanguage: noop, areEnhancerPreferencesReady: () => options.preferencesReady ?? true, onEnhancerPreferencesReady: callback => { callback(); return noop; }, getEnhancerPreferences: () => preferences, saveDismissedOptionReply: async () => {}, snoozeQuestionNudges: async (workspaceId, day, reply) => { const current = preferences.questionNudgeSnoozes ?? []; preferences.questionNudgeSnoozes = [...current.filter(entry => entry.workspaceId !== workspaceId), { workspaceId, day }].slice(-100); if (reply) preferences.questionNudgeReplySnoozes = (preferences.questionNudgeReplySnoozes ?? []).filter(entry => !matchesReplySnooze(entry, reply)); preferenceListeners.forEach(listener => listener()); }, snoozeQuestionNudgeReply: async (target, day) => { if (target.workspaceId) preferences.questionNudgeSnoozes = (preferences.questionNudgeSnoozes ?? []).filter(entry => entry.workspaceId !== target.workspaceId); preferences.questionNudgeReplySnoozes = [...(preferences.questionNudgeReplySnoozes ?? []).filter(entry => !matchesReplySnooze(entry, target)), { agentId: target.agentId, replyFingerprint: target.replyFingerprint, lastUserMessageAt: target.lastUserMessageAt ?? null, day }].slice(-100); preferenceListeners.forEach(listener => listener()); },
      setQuestionNudgeReplyDelay: async (target, until, now) => {
        const delays = (preferences.questionNudgeReplyDelays ?? []).filter(entry =>
          !matchesReplySnooze(entry, target) && (until === null || entry.until > now));
        if (until !== null) delays.push({ agentId: target.agentId, replyFingerprint: target.replyFingerprint,
          lastUserMessageAt: target.lastUserMessageAt ?? null, until });
        preferences.questionNudgeReplyDelays = delays;
        preferenceListeners.forEach(listener => listener());
      },
      subscribeEnhancerPreferences: listener => { preferenceListeners.add(listener); return () => preferenceListeners.delete(listener); }, useEnhancerPreferences: () => preferences, useEnhancerPreferencesError: () => null, updateEnhancerPreferences: async patch => Object.assign(preferences, patch), resetEnhancerPreferences: async () => {}, OUTPUT_LINE_OPTIONS: [10, 15, 30, "never"].map(value => ({ value: String(value), label: value === "never" ? "Never" : `${value} lines` })), TEXT_SIZE_OPTIONS: [], ACCENT_PRESETS: {} },
    "client/settings-page": { ClearChatSettingsPage: noop },
    "server/settings-migration": { migrateHostSettings: noop },
    "client/image-file": { useImageFile: noop, isImagePath: path => /\.(png|jpe?g|gif|webp)$/i.test(path ?? "") },
    "shared/file-rpc": { revealPathRpc: { name: "file.reveal" } },
    "client/hub-activity": { publishHubSnapshot: noop },
    "client/timeline-tail": { useIsTimelineTail: () => options.timelineTail ?? false },
    "client/system-envelope": { parseSystemEnvelope: () => null },
    "client/components/frosted": { frosted: {}, installFrostedGlass: cleanup },
    "client/components/shimmer": { installShimmer: cleanup },
    "client/components/glow": { glowing: () => ({}), usePointerGlow: noop, installPointerGlow: cleanup },
    "client/components/host-notice": { installHostNoticeStyle: cleanup },
    "client/components/chat-find": { installChatFind: cleanup },
    "client/components/theme-tokens": { buildThemeTokens: () => tokens, radius: {}, withAlpha: color => color, mix: from => from },
    "client/components/selection-actions": { useSelectionActions: noop, selectionCodeText: {}, selectionSurface: {} },
    "client/components/selection": { selectableSurface: {}, unselectable: {} },
    "client/components/prompt-anchor": { promptRowAnchor: () => ({}) },
    "client/components/glyph": { Glyph: props => jsx("Glyph", props) },
    "client/components/motion": { Rotate: passthrough, Glow: passthrough, Pop: passthrough },
    "client/components/breathe": { Breathe: passthrough },
    "client/components/pulse-dot": { PulseDot: noop },
    "client/components/tool-spinner": { ToolSpinner: props => jsx("Spinner", { accessibilityLabel: "Running", ...props }) },
    "client/components/file-type-logo": { FileTypeLogo: noop, detectFileType: () => "generic" },
    "client/components/image-preview": { ImagePreview: noop },
    "client/components/hub-live": { TimelineTailHub: noop },
    "client/components/reasoning-trace": { ReasoningTrace: noop },
    "client/components/user-message": { UserMessage: noop },
    "client/components/notice-callout": { NoticeCallout: noop },
    "client/components/markdown/markdown-view": { MarkdownView: props => jsx("Text", { children: props.text }) },
    "client/components/turn-footer": { AssistantFooter: noop },
    "client/components/system-card": { SystemCard: noop },
    "client/components/hub-callout": { HubCallout: props => jsx("Text", { children: props.data.text ?? props.data.kind }) },
    "client/components/paseo-tool-callouts": { PaseoToolCallout: props => jsx("Text", { children: props.data.tool }) },
    "client/components/syntax-highlight": {
      renderTerminalOutput: text => text,
      SyntaxHighlightBlock: props => jsx("View", { testID: "syntax-block", code: props.code, copyText: props.copyText, children: [
        props.filename ? jsx("Pressable", { accessibilityLabel: `Reveal ${props.filename}`, onPress: props.onRevealFile, children: jsx("Text", { children: props.filename }) }) : null,
        jsx("Text", { children: props.code }),
      ] }),
    },
  };
  if (options.hubCallout) delete stubs["client/components/hub-callout"];
  if (options.systemEnvelope) delete stubs["client/system-envelope"];
  if (options.realSelection) delete stubs["client/components/selection"];
  if (options.settingsPage) delete stubs["client/settings-page"];
  if (options.themeTokens) delete stubs["client/components/theme-tokens"];
  if (options.presentationHost) delete stubs["client/preferences"];
  if (options.markdown) delete stubs["client/components/markdown/markdown-view"];
  if (options.syntax) {
    delete stubs["client/components/syntax-highlight"];
    stubs["client/highlight"] = { useHighlightedLines: () => null };
  }
  if (options.promptAnchor) delete stubs["client/components/prompt-anchor"];
  if (options.userMessage) delete stubs["client/components/user-message"];
  if ((options.syntax || options.userMessage) && !options.copyFeedback) {
    stubs["client/components/copy-feedback"] = {
      useCopyText: () => ({ copied: false, handleCopy: noop, fallbackText: null, setFallbackText: noop }),
      CopyFallbackDialog: noop, copyTouchTarget: {},
    };
  }
  if (options.reasoningTrace) delete stubs["client/components/reasoning-trace"];
  if (options.replyFooter || options.userMessage) delete stubs["client/components/turn-footer"];
  if (options.images) {
    delete stubs["client/image-file"];
    delete stubs["client/components/image-preview"];
  }
  function load(path) {
    let filename = resolve(root, path);
    if (options.directoryInstall && filename.endsWith("/client/package-version.json")) return { version: options.directoryInstall };
    if (options.directoryInstall && filename.endsWith("/client/package-version.svg")) throw new Error("missing generated metadata");
    if (filename.endsWith("/client/package-version.json") && Object.hasOwn(options, "packageVersionText")) {
      if (options.packageVersionText instanceof Error) throw options.packageVersionText;
      return JSON.parse(options.packageVersionText);
    }
    if (filename.endsWith("/client/package-version.svg")) {
      if (Object.hasOwn(options, "packageVersionText")) {
        if (options.packageVersionText instanceof Error) throw options.packageVersionText;
        return options.packageVersionText;
      }
      return readFileSync(filename, "utf8");
    }
    if (!existsSync(filename)) filename += existsSync(filename + ".ts") ? ".ts" : ".tsx";
    if (filename.endsWith(".json")) return options.localeResources?.[filename.split("/").pop().replace(/\.json$/, "")] ?? JSON.parse(readFileSync(filename, "utf8"));
    const key = relative(root, filename).replace(/\.tsx?$/, "");
    if (key in stubs) return stubs[key];
    if (cache.has(filename)) return cache.get(filename).exports;
    const mod = { exports: {} }; cache.set(filename, mod);
    const source = transpileFile(filename);
    const localRequire = id => {
      if (id === "react") return react;
      if (id === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (id === "react-native") return native;
      if (id === "@getpaseo/plugin/client") return {
        ...actionsHost,
        ...(options.useComposers ? { useComposers: options.useComposers } : {}),
        defineTranslations: translations.defineTranslations,
        useTranslation: translations.useTranslation,
        useSettings: definition => options.settingsHost?.(definition) ?? {
          status: "ready", values: definition.schema.parse({}), revision: "0",
          saving: false, saveError: null, save: async () => true, reload: async () => {}, reset: async () => true,
        },
        useRpc: contract => {
          if (contract.name === "history.days" || contract.name === "history.day" || contract.name === "history.search" || contract.name === "history.unanswered") {
            // No option models a host whose client has no history RPC at all.
            const impl = contract.name === "history.days"
              ? options.historyRpc?.days
              : contract.name === "history.day" ? options.historyRpc?.day
                : contract.name === "history.search" ? options.historyRpc?.search
                  : options.historyRpc?.unanswered;
            if (typeof impl !== "function") return undefined;
            if (!rpcFunctions.has(contract.name)) rpcFunctions.set(contract.name, impl);
            return rpcFunctions.get(contract.name);
          }
          if (contract.name === "decisions.exclusions.set") {
            const impl = options.historyRpc?.exclusions;
            if (typeof impl !== "function") return undefined;
            if (!rpcFunctions.has(contract.name)) rpcFunctions.set(contract.name, impl);
            return rpcFunctions.get(contract.name);
          }
          if (contract.name === "file.image") {
            if (!rpcFunctions.has(contract.name)) rpcFunctions.set(contract.name, async value => {
              imageReads.push(value);
              return options.imageRpc ? options.imageRpc(value) : {
                dataUri: "data:image/png;base64,c2FtcGxl", mime: "image/png", width: 32, height: 24, bytes: 6, error: null,
              };
            });
            return rpcFunctions.get(contract.name);
          }
          if (contract.name === "prompt.images" || contract.name === "prompt.image") {
            if (!rpcFunctions.has(contract.name)) rpcFunctions.set(contract.name, async value => {
              if (contract.name === "prompt.images") {
                return options.promptImagesRpc ? options.promptImagesRpc(value) : { images: [], total: 0, reason: null };
              }
              return options.promptImageRpc ? options.promptImageRpc(value) : {
                dataUri: null, mime: null, width: null, height: null, bytes: null, error: null,
              };
            });
            return rpcFunctions.get(contract.name);
          }
          if (contract.name?.startsWith("settings.tool-expansion.")) {
            if (!rpcFunctions.has(contract.name)) rpcFunctions.set(contract.name,
              contract.name.endsWith(".read") ? expansionHost.read : expansionHost.write);
            return rpcFunctions.get(contract.name);
          }
          return async value => { reveals.push(value); return options.revealRpc ? options.revealRpc(value) : { revealed: value.path, error: null }; };
        },
        useAgent: (id, selector) => {
          const agent = options.agents?.[id] ?? (["demo-agent", "sample-agent"].includes(id)
            ? options.agent ?? { cwd: "/workspace/demo", workspaceId: "demo-workspace" } : null);
          return agent ? selector(agent) : null;
        },
        useWorkspace: (ref, selector) => {
          const workspace = options.workspaces ? options.workspaces.get(ref.key)
            : ref && options.workspace !== null ? options.workspace ?? { id: ref } : null;
          return workspace ? selector(workspace) : null;
        },
        usePaseo: () => paseo,
      };
      if (id === "@getpaseo/plugin/client/ui") return {
        ...(options.ui ?? {}),
        StreamedText: ({ text, phase, ...props }) => {
          options.onStreamedText?.({ text, phase, ...props });
          return jsx("Text", { ...props, children: text });
        },
        copyText: async text => { copies.push(text); await options.copyText?.(text); },
        useToast: () => ({ show: message => toasts.push(message), error: message => toasts.push(message) }),
        Modal: Object.assign(props => props.open ? jsx("SDK.Modal", props) : null, { Content: "Modal.Content" }),
        Markdown: ({ children }) => jsx("Text", { testID: "sdk-markdown", children }),
        FlatList: ({ data, renderItem, keyExtractor, ...props }) => jsx("SDK.FlatList", {
          ...props,
          children: (data ?? []).map((item, index) => renderItem?.({ item, index, separators: {} })),
        }),
        TextInput: "SDK.TextInput",
      };
      if (id.startsWith(".")) return load(resolve(dirname(filename), id));
      return options.modules?.[id] ?? createRequire(filename)(id);
    };
    runInThisContext(`(function(require,module,exports,globalThis){${source}\n})`, { filename })(localRequire, mod, mod.exports, options.globals ?? globalThis);
    return mod.exports;
  }
  const dispose = options.mountClient === false ? noop : load("index.client.tsx").default({
    i18n: translations.runtime,
    composers: options.composers,
    paseo,
    rpc: options.presentationHost?.rpc ?? noop,
    ...(options.pluginSubscribe ? { subscribe: options.pluginSubscribe } : {}),
    addSettingsScreen(value) { settingsScreens.set(value.id, value); return noop; },
    addSidebarHeaderItem(value) { sidebarHeaderItems.set(value.id, value); return noop; },
    ...(options.addWorkspaceRowBadgeItem ? { addWorkspaceRowBadgeItem: options.addWorkspaceRowBadgeItem } : {}),
    ...(options.addAgentPanel ? { addAgentPanel: options.addAgentPanel } : {}),
    ...(options.workspaceLayout ? { workspaceLayout: options.workspaceLayout } : {}),
    // The app validates every composer pill on load: an id, a workspace, an agent and a button.
    ...(options.noComposerPill ? {} : {
      addComposerPill(value) {
        const record = {
          contribution: value,
          patches: [],
          removed: false,
          update(patch) { this.patches.push(patch); },
          remove() { this.removed = true; },
        };
        composerPills.push(record);
        return record;
      },
    }),
    addTimelineTransformer(value) {
      if (options.timelineHost) return options.timelineHost.addTimelineTransformer(value);
      transformers.set(value.query.itemType, value); return noop;
    },
    addTimelineRenderer(value) {
      if (options.timelineHost) return options.timelineHost.addTimelineRenderer(value);
      renderers.set(value.kind, value); return noop;
    },
  });
  function renderTree(element, path = "root") {
    if (Array.isArray(element)) return element.map((child, i) => renderTree(child, `${path}.${i}`));
    if (!element || typeof element !== "object") return element;
    if (element.type?.context) {
      const context = element.type.context, previous = context.current;
      context.current = element.props.value;
      try { return renderTree(element.props.children, `${path}.provider`); }
      finally { context.current = previous; }
    }
    if (typeof element.type === "function") {
      if (element.type.prototype instanceof react.Component) {
        const instance = new element.type(element.props);
        try { return renderTree(instance.render(), `${path}.child`); }
        catch (error) {
          if (!element.type.getDerivedStateFromError) throw error;
          instance.state = { ...instance.state, ...element.type.getDerivedStateFromError(error) };
          return renderTree(instance.render(), `${path}.fallback`);
        }
      }
      const key = `${path}:${element.type.name}`;
      const owner = frames.get(key) ?? { values: [], cursor: 0, effects: new Map() };
      frames.set(key, owner); owner.cursor = 0;
      const parent = frame; frame = owner;
      const result = element.type(element.props); frame = parent;
      return renderTree(result, `${key}.child`);
    }
    return { ...element, props: { ...element.props, children: renderTree(element.props.children, `${path}.children`) } };
  }
  /** Draw whatever a test drew last; store notifications call this instead of the test. */
  function redrawFromStore() {
    if (!lastElement) return;
    if (drawing) { redrawPending += 1; return; }
    drawLast();
  }
  function drawLast() {
    let guard = 0;
    do {
      if (redrawPending > 0) redrawPending -= 1;
      drawing = true;
      try { lastTree = renderTree(lastElement, lastPath); } finally { drawing = false; }
      guard += 1;
    } while (redrawPending > 0 && guard < 5);
    redrawPending = 0;
    return lastTree;
  }
  function draw(element, path = "root") {
    externalDraws += 1;
    lastElement = element;
    lastPath = path;
    return drawLast();
  }
  function nodes(tree, predicate) {
    if (Array.isArray(tree)) return tree.flatMap(child => nodes(child, predicate));
    if (!tree || typeof tree !== "object") return [];
    return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
  }
  function text(tree) {
    if (Array.isArray(tree)) return tree.map(text).filter(Boolean).join("\n");
    if (tree === undefined || tree === null || typeof tree === "boolean") return "";
    if (typeof tree !== "object") return String(tree);
    return text(tree.props?.children);
  }
  function unmountRoot(prefix = "") {
    for (const [key, owner] of frames) {
      if (!key.startsWith(prefix)) continue;
      for (const effect of owner.effects.values()) effect?.();
      frames.delete(key);
    }
  }
  const unmount = () => { unmountRoot(); lastElement = null; lastTree = null; lastPath = "root"; };
  return {
    settingsScreens, sidebarHeaderItems, composerPills, translations, setLocale: translations.setLocale, load, nodes, text, reveals, links, copies, toasts, imageReads, transformers, renderers, dimensions, get preferences() { return getPreferences(); }, tokens, draw, currentTree: () => lastTree, drawCount: () => externalDraws, expansionHost, unmount, dispose, flushEffects,
    actionScopeActive: name => actionScopes.has(name),
    actionScopeNames: () => [...actionScopes],
    actionActions: () => [...actionHandlers.keys()],
    runAction(action) {
      const entry = actionHandlers.get(action);
      if (!entry) return "missing";
      if (entry.scope !== null && !actionScopes.has(entry.scope)) return "inactive";
      const result = entry.handler({ action });
      return result && result.handled === false ? "declined" : "handled";
    },
    notifyPreferences() { for (const listener of preferenceListeners) listener(); },
    mount(item, expand = true, identity = {}) {
      unmount(); reveals.length = links.length = copies.length = imageReads.length = 0;
      if (!timestamps.has(item)) timestamps.set(item, new Date(nextTimestamp++));
      const transformed = transformers.get(item.type).transform({ item, phase: "complete" });
      const pluginItem = transformed.items[0];
      const renderer = renderers.get(pluginItem.kind);
      const data = renderer.schema.parse(pluginItem.data);
      const render = (nextData = data) => {
        const props = { agentId: "demo-agent", host: { id: "demo-host" }, item: { ...pluginItem, data: nextData }, theme: { colors: options.themeColors ?? {} }, timestamp: timestamps.get(item), ...identity };
        return renderTree(jsx(renderer.Component, props));
      };
      let tree = render();
      if (expand) {
        const button = nodes(tree, node => node.props.testID === "tool-summary-row" && node.props.accessibilityState?.expanded === false)[0];
        button?.props.onPress();
        tree = render();
      }
      return { tree, render, data, replaceRow() { unmountRoot("root"); return render(); } };
    },
  };
}

module.exports = { createToolHarness };
