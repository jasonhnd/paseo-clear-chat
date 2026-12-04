import type { PluginServerContext } from "@getpaseo/plugin/server";
import { presentationSettings } from "./shared/settings";
import { migrateHostSettings } from "./server/settings-migration";
import { archiveRecent } from "./server/background-archive";
import { startArchiveScheduler } from "./server/archive-scheduler";
import { HistoryArchive } from "./server/history-archive";
import { registerHistoryHandlers } from "./server/history-rpc";
import { invalidateUnansweredAnswerCache } from "./server/unanswered-questions";
import { currentPaseo, forgetPaseo, rememberPaseo } from "./server/paseo-handle";
import { createQuestionNotifications, questionNotificationSettings } from "./server/question-notifications";
import { questionNotificationStateFile } from "./server/question-notification-state";
import { createAnswerOutcomes } from "./server/answer-outcomes";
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
  registerHistoryHandlers(server, { archive });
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
  try {
    removeHooks.push(server.addHook("agent.turn.before", async (event, context) => {
      outcomes.startTurn(event);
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
      await outcomes.observe(event, context.paseo);
    }));
  } catch {
    // No lifecycle hooks on this host; the RPC path still remembers its own context.
  }
  try {
    removeHooks.push(server.addHook("agent.archive.after", async (_event, context) => {
      invalidateUnansweredAnswerCache(context.paseo);
    }));
  } catch {
    // No archive hook on this host; the next scan still omits the archived conversation.
  }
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
    outcomes.stop();
    scheduler.stop();
    notifications.stop();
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
