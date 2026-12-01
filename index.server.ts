import type { PluginServerContext } from "@getpaseo/plugin/server";
import { presentationSettings } from "./shared/settings";
import { migrateHostSettings } from "./server/settings-migration";
import { archiveRecent } from "./server/background-archive";
import { startArchiveScheduler } from "./server/archive-scheduler";
import { HistoryArchive } from "./server/history-archive";
import { registerHistoryHandlers } from "./server/history-rpc";
import { currentPaseo, forgetPaseo, rememberPaseo } from "./server/paseo-handle";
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
  server.registerSettings(presentationSettings);
  // One archive for the RPC handlers and the background run: they serialize on its queue and
  // share its lock file, so a merge the screen triggers and a timed merge cannot write at the
  // same time. The history reader is additive: on a host without the RPC surface this
  // registers nothing and the rest of the plugin starts unchanged.
  const archive = new HistoryArchive();
  registerHistoryHandlers(server, { archive });
  // A turn is the other place the host hands the plugin its API. Remembering it lets the
  // background run archive without a screen having been opened; a host without lifecycle
  // hooks simply starts the background run after the first history call instead.
  let removeHook: (() => void) | null = null;
  try {
    removeHook = server.addHook("agent.turn.after", async (_event, context) => {
      rememberPaseo(context.paseo);
    });
  } catch {
    // No lifecycle hooks on this host; the RPC path still remembers its own context.
  }
  // Scheduling only: nothing is read while the plugin is still starting, and a failure inside
  // a run is logged by the scheduler rather than thrown into the host.
  const scheduler = startArchiveScheduler({
    run: () => archiveRecent({ archive, paseo: currentPaseo() }).then(() => undefined),
  });
  // The host calls this when it stops the plugin: the pending timer must not survive it, the
  // hook must not keep a stopped plugin's handle, and the handle itself must not outlive the
  // plugin it belongs to.
  return () => {
    scheduler.stop();
    if (typeof removeHook === "function") {
      try {
        removeHook();
      } catch {
        // A host that already dropped the hook has nothing left to remove.
      }
    }
    forgetPaseo();
  };
}
