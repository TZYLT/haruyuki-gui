/**
 * The VS Code composition of the per-home autostart host.
 *
 * `createAutostartHost` binds the core autostart plan to injected ports; it does
 * not build the machine boundary. This module is that composition: it supplies a
 * real `schtasks` runner, a launcher writer, this process's own executable, the
 * engine entry the shell would start, and the editor's confirmation. The host
 * receives all of them, so a test replaces this module entirely and no case on a
 * machine call.
 *
 * Why the launcher runs the editor's own binary
 *   The launcher is the engine's `schedule tick`, executed once a minute by Task
 *   Scheduler. This shell already starts both its core child and its engine by
 *   re-running `process.execPath` with `ELECTRON_RUN_AS_NODE=1` (`./core-host.ts`,
 *   `./host-port.ts`, `../core/entry.ts`), so the binary is the same one the
 *   editor is running, not a path this module invents; on a plain Node host the
 *   variable is simply unread. The entry is resolved through the same engine
 *   resolver the panel uses, so it is the `haruyuki.enginePath` directory or the
 *   PATH rung -- the build the shell would actually run -- and a resolution that
 *   fails refuses the registration with the resolver's own sentence instead of
 *   writing a launcher that starts nothing.
 *
 * Why the storage root is the launcher directory
 *   Launchers are shell state, not engine state: writing them inside the engine
 *   home would put this shell's files where the engine's own launcher lives and
 *   would let two shells overwrite each other. `context.globalStorageUri.fsPath`
 *   is this extension's own directory and the parent of the engine home, so the
 *   core plan's `autostart/<home-token>.vbs` layout stays outside every home.
 *
 * Why this installs a process-wide seam
 *   The settings link is created by a factory per page, while the machine
 *   boundary is one object for the process. The composition root installs it
 *   once at activation -- the same seam pattern the panel opener uses -- and the
 *   link reads the cell when an action arrives. Installing it spawns nothing:
 *   the first `schtasks` call happens when the page asks.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { AutostartRunner } from "@haruyuki/core/supervision";
import type { AutostartActions } from "@haruyuki/ui";

import { createAutostartHost, type AutostartEngineEntry } from "./autostart-host.js";
import { setAutostartActions } from "./autostart-actions.js";
import {
  createVSCodeEngineSettings,
  resolveEngine,
  type ConfigurationLike,
  type EngineSettingsPort,
} from "./engine-source.js";

/** The Task Scheduler command-line tool the runner starts. */
const SCHTASKS_EXECUTABLE = "schtasks.exe";

/** The one label a confirmation must return to count as a yes. */
const CONFIRM_LABEL = "Continue";

/**
 * The real runner: one `schtasks` command with `windowsHide` set.
 *
 * A launch failure is thrown rather than reported as an exit code: the core plan
 * quotes a runner that could not start, while a made-up `-1` would read as a
 * command that ran and failed.
 *
 * @param args the arguments the core plan built
 * @returns the command's exit status and streams
 */
const runSchtasks: AutostartRunner = (args) => {
  const result = spawnSync(SCHTASKS_EXECUTABLE, [...args], {
    encoding: "utf8",
    windowsHide: true,
  });

  if (result.error !== undefined) throw result.error;

  return {
    code: result.status ?? -1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
};

/**
 * Write the encoded launcher, creating its directory first.
 *
 * @param path the launcher path the identity derived
 * @param bytes the UTF-16LE-with-BOM script
 */
function writeLauncher(path: string, bytes: Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

/** The extension context, narrowed to the one directory this route reads. */
export interface VSCodeAutostartContext {
  /** `context.globalStorageUri.fsPath`: this shell's own data directory. */
  readonly globalStorageUri: { readonly fsPath: string };
}

/** The controller, narrowed to the one home read this route needs. */
export interface VSCodeAutostartController {
  /** The engine home currently served, read when an action arrives. */
  loadedHomePath(): Promise<string>;
}

/** The editor API this route calls, narrowed to the two calls it makes. */
export interface VSCodeAutostartEditor {
  readonly window: {
    showWarningMessage(
      message: string,
      options: { readonly modal: true },
      ...items: readonly string[]
    ): PromiseLike<string | undefined>;
  };
  readonly workspace: {
    getConfiguration(section: string): ConfigurationLike;
  };
}

/** What the composition root hands the wiring, in one record. */
export interface VSCodeAutostartHost {
  readonly context: VSCodeAutostartContext;
  readonly controller: VSCodeAutostartController;
  /** The editor namespace; only the two members above are read. */
  readonly editor: VSCodeAutostartEditor;
  /** Injected so a test can pose as another platform. */
  readonly platform?: NodeJS.Platform;
  /** Injected so a test can name another binary. */
  readonly electronExecutable?: string;
  /** Injected so a test can resolve without touching the filesystem. */
  readonly resolveRealPath?: (path: string) => string;
}

/**
 * Resolve the entry a new launcher would start.
 *
 * The resolver is the panel's own, so the registered task points at exactly the
 * build the panel would connect to. Its failure arm carries the sentence that
 * says why there is no engine to start, which is what the reading quotes.
 *
 * @param settings the persisted engine directory port
 * @returns the absolute bundle path, or the resolver's refusal sentence
 */
async function engineEntryOf(settings: EngineSettingsPort): Promise<AutostartEngineEntry> {
  const resolution = await resolveEngine({ settings });

  if (resolution.ok) return { ok: true, bundlePath: resolution.source.bundlePath };

  const detail = resolution.detail ?? "";

  return {
    ok: false,
    detail: `The engine this shell would run could not be resolved (${resolution.reason})${
      detail.length === 0 ? "" : `: ${detail}`
    } Nothing was registered.`,
  };
}

/**
 * Build this shell's autostart port over the machine boundary.
 *
 * @param host the shell's own facts and the editor namespace
 * @returns the two verbs the settings section drives
 */
export function createVSCodeAutostart(host: VSCodeAutostartHost): AutostartActions {
  const engineSettings = createVSCodeEngineSettings((section) =>
    host.editor.workspace.getConfiguration(section),
  );

  return createAutostartHost({
    runner: runSchtasks,
    writeLauncher,
    homeOf: () => host.controller.loadedHomePath(),
    platform: host.platform ?? process.platform,
    userDataDir: host.context.globalStorageUri.fsPath,
    resolveRealPath: host.resolveRealPath ?? ((path) => realpathSync.native(path)),
    electronExecutable: host.electronExecutable ?? process.execPath,
    engineEntryOf: () => engineEntryOf(engineSettings),
    // The one confirmation a state-changing write needs. Only the explicit label
    // is a yes; a dismissed dialog or a closed editor is not.
    confirm: async (question) =>
      (await host.editor.window.showWarningMessage(question, { modal: true }, CONFIRM_LABEL)) ===
      CONFIRM_LABEL,
  });
}

/**
 * Build the port and install it for the settings link.
 *
 * @param host the shell's own facts and the editor namespace
 * @returns the installed port
 */
export function installVSCodeAutostart(host: VSCodeAutostartHost): AutostartActions {
  const actions = createVSCodeAutostart(host);

  setAutostartActions(actions);

  return actions;
}
