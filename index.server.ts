import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { presentationSettings } from "./shared/settings";
import { migrateHostSettings } from "./server/settings-migration";
import { archiveRecent } from "./server/background-archive";
import { startArchiveScheduler } from "./server/archive-scheduler";
import { HistoryArchive } from "./server/history-archive";
import { registerHistoryHandlers } from "./server/history-rpc";
import { registerTurnTpsTimeline } from "./server/turn-tps-timeline";
import { registerDecisionExclusions } from "./server/decision-exclusions";
import { createDecisionLedger } from "./server/decision-recall";
import {
  createProjectDecisionOpenHook,
  createProjectDecisionTool,
  projectDecisionLookupEnabled,
} from "./server/project-decisions-tool";
import {
  invalidateUnansweredAnswerCache,
  invalidateUnansweredDirectory,
} from "./server/unanswered-questions";
import type { UnansweredAgentPlacement } from "./server/history-conversations";
import { forgetArchivedAgentPlacement, noteAgentPlacement } from "./server/agent-placements";
import { currentPaseo, forgetPaseo, rememberPaseo, rememberStartupPaseo } from "./server/paseo-handle";
import { createQuestionNotifications, questionNotificationSettings } from "./server/question-notifications";
import { questionNotificationLanguage } from "./shared/question-notifications";
import { workspaceArchiveWarnings } from "./server/archive-warning";
import { questionNotificationStateFile } from "./server/question-notification-state";
import {
  cachedProjectlessAgents,
  forgetProjectlessReportCache,
  projectlessReportFile,
} from "./server/projectless-report-cache";
import { registerPendingApprovalHooks } from "./server/pending-approvals";
import { createAnswerOutcomes } from "./server/answer-outcomes";
import { createDecisionTurns } from "./server/decision-turns";
import { createTurnLedger, registerTurnLedgerRpc } from "./server/turn-ledger";
import { answerOutcomes, answerSentRpc } from "./shared/answer-outcome";
import { requireHostMethods, STARTUP_MESSAGES } from "./shared/startup-diagnostics";

export default function contribute(server: PluginServerContext) {
  requireHostMethods(server, ["registerSettings", "handle"]);
  try {
    return registerServer(server);
  } catch {
    throw new Error(STARTUP_MESSAGES.startupFailed);
  }
}

function registerServer(server: PluginServerContext) {
  // Paseo 0.23.0 hands the plugin its own long-lived API as `server.paseo`, and scopes every
  // RPC call's `context.paseo` to that call. Remember the plugin's own handle now, before any
  // call can come in; on a host without one, the first call or hook still remembers its
  // handle as before (see paseo-handle.ts).
  rememberStartupPaseo(server);
  migrateHostSettings();
  const settings = server.registerSettings(presentationSettings);
  const outcomes = createAnswerOutcomes();
  try {
    server.handle(answerOutcomes, (_input, context) => outcomes.subscribe(context));
    // The client names the card send before the message leaves; only turns of an agent with
    // such a pending send are read when they end.
    server.handle(answerSentRpc, input => ({
      accepted: outcomes.noteSent(input.agentId, input.messageId),
    }));
  } catch {
    // A host without subscriptions keeps the existing activity-only receipt.
    outcomes.stop();
  }
  // One archive for the RPC handlers and the background run: they serialize on its queue and
  // share its lock file, so a merge the screen triggers and a timed merge cannot write at the
  // same time. The history reader is additive: on a host without the RPC surface this
  // registers nothing and the rest of the plugin starts unchanged.
  const archive = new HistoryArchive();
  const decisionTurns = createDecisionTurns();
  const turnLedger = createTurnLedger();
  // One ledger copy serves the "last time" hint and the agent tool; both answer from the same
  // revision-checked cache, so a decision write costs one re-read rather than one per reader.
  const decisions = createDecisionLedger({ archive });
  // Foreground children can ask their own questions; the placement map is how the directory
  // tells a child from a helper without reading a page for every agent on every scan.
  const agentPlacements = new Map<string, UnansweredAgentPlacement>();
  registerHistoryHandlers(server, { archive, ledger: decisions, unansweredAgents: agentPlacements, decisionTurns });
  // Per-turn readings from the Hermes session ledger. Additive: a host that refuses the
  // RPC keeps the client's other providers and shows no Hermes speed line.
  registerTurnLedgerRpc(server, turnLedger);
  // Retired timeline writer: kept as a validated no-op so a client from the previous release still loaded gets
  // `{ appended: false }` instead of an unknown-method error. Current releases write no timeline row.
  registerTurnTpsTimeline(server);
  // "Not a decision": the one write over the same archive. Additive, like the reads; a host
  // that refuses the method keeps every other surface and the card simply offers no action.
  registerDecisionExclusions(server, archive);
  // The read-only project-decisions tool. The hook attaches it to interactive opens only and
  // returns no prompt text: nothing is added to a system prompt, and the ledger is read only
  // when the agent itself calls the tool.
  const projectDecisions = createProjectDecisionTool({ ledger: decisions });
  // "Question notifications": the daemon watches for a reply that asks lettered questions and
  // sends one Paseo notification. It reads the same scan as the unanswered block, runs only
  // while the plugin is loaded, and never throws into the host. Settings are read per scan so
  // the switch and the interface language follow whatever the last client stored.
  const notifications = createQuestionNotifications({
    paseo: currentPaseo,
    agentPlacements,
    readSettings: async () => {
      const state = await settings.read();
      return state.status === "ready" ? questionNotificationSettings(state.values.preferences) : null;
    },
    send: input => server.notifications.send(input),
    // Rule 4: the identity set survives a daemon restart in the plugin data directory, next
    // to the history archive; it is never written into the person's settings.
    stateFile: questionNotificationStateFile(),
    // The latest project-less agent report a client's history call left in the same
    // directory; absent or expired means the scan sees only the server directory.
    projectlessFile: projectlessReportFile(),
  });
  // A turn is the other place the host hands the plugin its API. On a host with no
  // `server.paseo` the first one seen is remembered, which lets the background run archive
  // without a screen having been opened; a host without lifecycle hooks simply starts the
  // background run after the first history call instead. (With `server.paseo` the startup
  // handle above is already the one the background run uses.)
  //
  // The same hooks drop the reused `history.unanswered` answer: a message the person sends
  // or a turn that ends changes what is waiting, so the next poll must scan rather than
  // serve the copy from before that turn. An archive removes a conversation from scope too.
  const removeHooks: (() => void)[] = [];
  // The project-decisions tool is attached per open, never through a system prompt. The switch
  // is read then, so turning it off reaches the next conversation without a plugin reload; a
  // host without lifecycle hooks simply never offers the tool.
  const projectDecisionHook = createProjectDecisionOpenHook({
    readEnabled: () => projectDecisionLookupEnabled(settings),
    tool: projectDecisions,
  });
  try {
    removeHooks.push(server.addHook("agent.open.before", payload => {
      // Keep the destructuring out of the host call frame: a payload with no `request` must
      // open without the tool, not throw before the hook can guard itself.
      const request = (payload as { request?: PluginSessionOpenRequest } | null | undefined)?.request;
      return projectDecisionHook(request);
    }));
  } catch {
    // No lifecycle hooks on this host; the tool is absent and everything else starts unchanged.
  }
  try {
    removeHooks.push(server.addHook("agent.turn.before", async (event, context) => {
      outcomes.startTurn(event);
      decisionTurns.start(event);
      try {
        turnLedger.start(event, context.paseo);
      } catch {
        // The ledger reading is best effort and must not affect the turn.
      }
      rememberPaseo(context.paseo);
      invalidateUnansweredAnswerCache(context.paseo);
    }));
  } catch {
    // No lifecycle hooks on this host; the RPC path still remembers its own context.
  }
  try {
    removeHooks.push(server.addHook("agent.turn.after", async (event, context) => {
      decisionTurns.end(event);
      try {
        turnLedger.end(event, context.paseo);
      } catch {
        // The ledger reading is best effort and must not affect the turn.
      }
      rememberPaseo(context.paseo);
      const agent = event?.agent;
      noteAgentPlacement(agentPlacements, agent);
      if (agent?.parentAgentId || agent?.background) invalidateUnansweredDirectory(context.paseo);
      else invalidateUnansweredAnswerCache(context.paseo);
      if (agent?.background) return;
      notifications.scheduleSoon(agent?.id);
      await outcomes.observe(event, context.paseo);
    }));
  } catch {
    // No lifecycle hooks on this host; the RPC path still remembers its own context.
  }
  try {
    removeHooks.push(server.addHook("agent.create.after", async (event, context) => {
      noteAgentPlacement(agentPlacements, event?.agent);
      rememberPaseo(context.paseo);
      invalidateUnansweredDirectory(context.paseo);
    }));
  } catch {
    // Turn hooks and directory labels still identify children when creation hooks are absent.
  }
  try {
    removeHooks.push(server.addHook("workspace.archive.before", async (payload, context) => {
      try {
        const workspace = (payload as { workspace?: { id?: unknown } } | null | undefined)?.workspace;
        const workspaceId = typeof workspace?.id === "string" ? workspace.id : "";
        if (!workspaceId) return { warnings: [] };
        rememberPaseo(context.paseo);
        const state = await settings.read();
        const preferences = state.status === "ready" ? state.values.preferences : null;
        return {
          warnings: await workspaceArchiveWarnings({
            paseo: context.paseo,
            workspaceId,
            language: questionNotificationLanguage(preferences?.notificationLanguage),
            agentPlacements,
            projectlessAgents: await cachedProjectlessAgents(),
          }),
        };
      } catch {
        // A failing check must not block archiving (the host turns a throw into a check_failed
        // warning, which blocks until the user forces it).
        return { warnings: [] };
      }
    }));
  } catch {
    // No archive checks on this host; archiving behaves as before.
  }
  const stopApprovalHooks = registerPendingApprovalHooks(server, async () => {
    const state = await settings.read();
    return state.status === "ready" ? state.values.preferences : null;
  }, (agentId, paseo) => {
    forgetArchivedAgentPlacement(agentPlacements, agentId);
    invalidateUnansweredDirectory(paseo);
  });
  // Scheduling only: nothing is read while the plugin is still starting, and a failure inside
  // a run is logged by the scheduler rather than thrown into the host.
  const scheduler = startArchiveScheduler({
    run: () => archiveRecent({
      archive,
      paseo: currentPaseo(),
      decisionTurns,
      projectless: () => cachedProjectlessAgents(),
    }).then(() => undefined),
  });
  notifications.start();
  // The host calls this when it stops the plugin: the pending timer must not survive it, the
  // hook must not keep a stopped plugin's handle, and the handle itself must not outlive the
  // plugin it belongs to.
  return () => {
    outcomes.stop();
    turnLedger.stop();
    decisionTurns.clear();
    scheduler.stop();
    notifications.stop();
    stopApprovalHooks();
    for (const removeHook of removeHooks) {
      try {
        removeHook();
      } catch {
        // A host that already dropped the hook has nothing left to remove.
      }
    }
    forgetPaseo();
    forgetProjectlessReportCache();
    agentPlacements.clear();
  };
}
