/**
 * The services that need the bridge host and the window's `userData`.
 *
 * `main.ts` is already a composition root for the window, protocol, settings and
 * menus; this module is the composition root for the session half, and it keeps
 * the two lifetime rules visible at its top:
 *
 *   - layout is loaded before a renderer can ask for it, and a failed load is a
 *     degraded session (the window still opens with LAYOUT_UNAVAILABLE);
 *   - the command IPC exists before an engine does, so a click during startup
 *     gets a refusal rather than a missing-handler rejection.
 *
 * The parts live beside this file because the assembly has four distinct jobs
 * and one file cannot hold them at a readable size:
 *
 *   - `./services/session-assembly.ts` builds the store, the content path and the
 *     pane claims -- the state that outlives every engine;
 *   - `./services/lifecycle.ts` builds the one command lifecycle over it, and
 *     wraps the context bookkeeping on;
 *   - `./services/ipc-registration.ts` registers every route that answers a page;
 *   - `./services/service-set.ts` owns the handles and the late-bound cells the
 *     callbacks outside this scope read.
 *
 * The two hooks the session needs are installed from those modules -- the
 * bridge's consume hook through the assembly, the change consumer into the
 * command lifecycle -- so `main.ts` keeps owning the window and nothing else.
 */

import { BrowserWindow, type IpcMain } from "electron";

import type { LayoutWiring } from "./layout/wiring.js";
import { createLayoutWiring } from "./layout/wiring.js";
import { DEFAULT_LAYOUT, PAGE_IDS } from "./layout/catalog.js";
import { setSettingsGenerationSink } from "./runtime/settings-actions-ipc.js";
import type { AgentPreferenceStore } from "./runtime/agent-command-assembly.js";
import { SETTINGS_CHANNELS } from "../shared/bridge.js";
import type { BridgeWiring } from "./bridge/wire.js";
import { createChannelDisposers } from "./services/disposers.js";
import { createShellCommandLifecycle } from "./services/lifecycle.js";
import { registerShellIpc } from "./services/ipc-registration.js";
import { assembleShellSession } from "./services/session-assembly.js";
import { recordServices, setDiagnosticSink } from "./services/service-set.js";
import type { ShellServices } from "./services/service-set.js";

export type { ShellServices };
export { currentServices, noteConversation, serviceDeps } from "./services/service-set.js";
export { withContextWrites } from "./services/context-writes.js";
export type { LogSink } from "./services/context-writes.js";

/** Build the layout subsystem and the command channel around one bridge host. */
export async function createShellServices(options: {
  readonly migrateRailPreferences?: (value: {
    readonly leftHidden?: boolean;
    readonly rightHidden?: boolean;
  }) => Promise<boolean>;
  readonly agentPreferences?: AgentPreferenceStore;
  readonly userData: string;
  readonly ipc: IpcMain;
  readonly host: BridgeWiring;
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}): Promise<ShellServices> {
  setDiagnosticSink(options.log);

  // The settings page lives above the frame, so its generation push is
  // window-wide rather than tied to one pane. Sending to every open window is
  // harmless -- only the main window mounts the page -- and it means a window
  // created after a boundary still asks for the current value on mount.
  setSettingsGenerationSink((generation) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue;

      window.webContents.send(SETTINGS_CHANNELS.changed, generation);
    }
  });

  let layout: LayoutWiring | null = null;

  try {
    layout = await createLayoutWiring({
      userData: options.userData,
      host: options.host,
      knownPageIds: PAGE_IDS,
      defaultDoc: DEFAULT_LAYOUT,
      ...(options.migrateRailPreferences === undefined
        ? {}
        : { migrateRailPreferences: options.migrateRailPreferences }),
      log: options.log,
    });
  } catch (error: unknown) {
    // A layout that cannot be assembled is a degraded session, not a failed
    // boot: the window still opens, and the renderer sees LAYOUT_UNAVAILABLE.
    options.log("layout.wiring.failed", {
      detail: error instanceof Error ? error.message : String(error),
    });
  }

  const assembly = assembleShellSession({ host: options.host, log: options.log });
  const disposers = createChannelDisposers();

  const path = createShellCommandLifecycle({
    ipc: options.ipc,
    host: options.host,
    log: options.log,
    assembly,
    disposers,
  });

  const surface = registerShellIpc({
    ipc: options.ipc,
    userData: options.userData,
    log: options.log,
    ...(options.agentPreferences === undefined
      ? {}
      : { agentPreferences: options.agentPreferences }),
    assembly,
    path,
    disposers,
  });

  const services: ShellServices = {
    layout,
    command: path.command,
    session: assembly.session,
    content: assembly.content,
    conversation: assembly.conversation,
    bindings: assembly.bindings,
    settings: surface.settings,
    isAgentPending: surface.isAgentPending,
  };

  recordServices(services);

  return services;
}
