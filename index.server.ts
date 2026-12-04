import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { presentationSettings } from "./shared/settings";
import { migrateHostSettings } from "./server/settings-migration";
import { archiveRecent } from "./server/background-archive";
import { startArchiveScheduler } from "./server/archive-scheduler";
import { HistoryArchive } from "./server/history-archive";
import { registerHistoryHandlers } from "./server/history-rpc";
import { createDecisionLedger } from "./server/decision-recall";
import {
  createProjectDecisionOpenHook,
  createProjectDecisionTool,
  projectDecisionLookupEnabled,
} from "./server/project-decisions-tool";
import { invalidatePendingApprovals, invalidateUnansweredAnswerCache } from "./server/unanswered-questions";
import { currentPaseo, forgetPaseo, rememberPaseo } from "./server/paseo-handle";
import { createQuestionNotifications, questionNotificationSettings } from "./server/question-notifications";
import { questionNotificationStateFile } from "./server/question-notification-state";
import { registerPendingApprovalHooks } from "./server/pending-approvals";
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
  migrateHostSettings();
  const settings = server.registerSettings(presentationSettings);
  // One archive for the RPC handlers and the background run: they serialize on its queue and
  // share its lock file, so a merge the screen triggers and a timed merge cannot write at the
  // same time. The history reader is additive: on a host without the RPC surface this
  // registers nothing and the rest of the plugin starts unchanged.
  const archive = new HistoryArchive();
  // One ledger copy serves the "last time" hint and the agent tool; both answer from the same
  // revision-checked cache, so a decision write costs one re-read rather than one per reader.
  const decisions = createDecisionLedger({ archive });
  registerHistoryHandlers(server, { archive, ledger: decisions });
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
    readSettings: async () => {
      const state = await settings.read();
      return state.status === "ready" ? questionNotificationSettings(state.values.preferences) : null;
    },
    send: input => server.notifications.send(input),
    // Rule 4: the identity set survives a daemon restart in the plugin data directory, next
    // to the history archive; it is never written into the person's settings.
    stateFile: questionNotificationStateFile(),
  });
  // A turn is the other place the host hands the plugin its API. Remembering it lets the
  // background run archive without a screen having been opened; a host without lifecycle
  // hooks simply starts the background run after the first history call instead.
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
    removeHooks.push(server.addHook("agent.turn.before", async (_event, context) => {
      rememberPaseo(context.paseo);
      invalidateUnansweredAnswerCache(context.paseo);
    }));
  } catch {
    // No lifecycle hooks on this host; the RPC path still remembers its own context.
  }
  try {
    removeHooks.push(server.addHook("agent.turn.after", async (event, context) => {
      rememberPaseo(context.paseo);
      invalidateUnansweredAnswerCache(context.paseo);
      // A child or background agent works for its parent conversation: its turn cannot ask
      // the person a question of its own, so it must not add a scan.
      const agent = event?.agent;
      if (agent && (agent.parentAgentId || agent.background)) return;
      notifications.scheduleSoon(agent?.id);
    }));
  } catch {
    // No lifecycle hooks on this host; the RPC path still remembers its own context.
  }
  try {
    removeHooks.push(server.addHook("agent.archive.after", async (_event, context) => {
      invalidatePendingApprovals(context.paseo);
    }));
  } catch {
    // No archive hook on this host; the next scan still omits the archived conversation.
  }
  const stopApprovalHooks = registerPendingApprovalHooks(server, async () => {
    const state = await settings.read();
    return state.status === "ready" ? state.values.preferences : null;
  });
  // Scheduling only: nothing is read while the plugin is still starting, and a failure inside
  // a run is logged by the scheduler rather than thrown into the host.
  const scheduler = startArchiveScheduler({
    run: () => archiveRecent({ archive, paseo: currentPaseo() }).then(() => undefined),
  });
  notifications.start();
  // The host calls this when it stops the plugin: the pending timer must not survive it, the
  // hook must not keep a stopped plugin's handle, and the handle itself must not outlive the
  // plugin it belongs to.
  return () => {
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
  };
}
