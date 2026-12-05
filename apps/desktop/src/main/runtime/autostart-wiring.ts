/**
 * The desktop's composition of the per-home autostart host.
 *
 * `createAutostartHost` binds the core autostart plan to injected ports; it does
 * not construct the machine boundary itself. This module is that composition:
 * it builds the one host the autostart route asks, with a real `schtasks` runner,
 * a launcher writer, the engine fact paths the running installation resolved,
 * and the home the runtime currently hosts. The route receives the host through
 * `registerAutostartIpc`, so a test replaces all of this with a fake and no case
 * on a machine call.
 *
 * ## Why the host is built lazily
 *
 * The route is mounted while the shell's services are assembled, which happens
 * before the window loads and before the engine home is known. The host reads
 * those facts on every call instead of capturing them once, so the host object
 * can exist from the start while `homeOf`, the runtime layout and the preference
 * are read when a page actually asks. The build itself is deferred to the first
 * request for a second reason: `app.getPath` is an Electron API and this module
 * is imported by the route wiring, which tests load in a plain Node process. The
 * `createRequire` load below is the only Electron reference in the file, and a
 * test never reaches it because it injects `hostFactory`.
 *
 * ## Why `readEnabled` answers false
 *
 * The host's preference is the user's persisted "start the schedule tick at
 * login" setting, read only to explain the one state a bare `enabled: false`
 * cannot: the setting says on while the machine has no task. This build
 * persists no such preference -- the settings switch writes the machine, and the
 * reading is the machine's own -- so there is no stored value to report and the
 * drift sentence cannot occur here. Answering false rather than inventing a
 * preference keeps the host's answer honest: "off" is the ordinary state, and
 * this build has no other state to report.
 *
 * ## Why the runner is created here and nowhere else
 *
 * `@haruyuki/core/supervision` never spawns a process: it builds the `schtasks`
 * arguments and parses the answer. The process boundary is this composition's
 * job, which is why the runner (and the launcher write) live in this file and not
 * in the route. A test that imports the route never imports a spawn; a test that
 * imports this module injects a factory and never spawns either.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import type { AutostartRunner } from "@haruyuki/core/supervision";

import { registerAutostartIpc, type AutostartIpcMain } from "./autostart-ipc.js";
import { publishedDraftHome } from "./draft-home-runtime.js";
import { computeRuntimeLayout } from "./layout.js";
import { createAutostartHost, type AutostartHost } from "../supervision/autostart-host.js";

/** The Task Scheduler command-line tool the runner starts. */
const SCHTASKS_EXECUTABLE = "schtasks.exe";

/**
 * The real runner: one `schtasks` command with `windowsHide` set.
 *
 * A launch failure is thrown rather than reported as an exit code: the host's
 * register path quotes a runner that could not start, and a made-up `-1` would
 * read as a command that ran and failed. `code: result.status ?? -1` is only
 * reached when the process started and died without a status.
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
 * The core plan documents that the parent may not exist yet. A failed write
 * throws, which the host quotes as the reason no task was created.
 *
 * @param path the launcher path the identity derived
 * @param bytes the UTF-16LE-with-BOM script
 */
function writeLauncher(path: string, bytes: Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

/**
 * Anchor for `createRequire`.
 *
 * The main process is bundled as CommonJS, so `__dirname` is real there while
 * `import.meta` is empty; a test runs as ESM, where the reverse holds. The two
 * cases never overlap, and `typeof` is safe for the identifier that does not
 * exist on the other side.
 *
 * @returns a base path the require resolver accepts
 */
function requireAnchor(): string {
  return typeof __dirname === "string" ? join(__dirname, "autostart-wiring.cjs") : import.meta.url;
}

/**
 * Load Electron's main-process module, at the moment a page asks.
 *
 * `require` rather than a static import: a static one would pull Electron's
 * package into the module graph of every test that imports the route wiring,
 * where its entry point either tries to install the binary or answers a path
 * string instead of the API. Requiring through `createRequire` keeps the load
 * inside this one function, which only a real shell reaches.
 *
 * @returns Electron's main-process module
 */
function loadElectron(): typeof import("electron") {
  return createRequire(requireAnchor())("electron") as typeof import("electron");
}

/**
 * Build the host over this installation's facts.
 *
 * @returns the host the route asks
 */
function desktopAutostartHost(): AutostartHost {
  const { app } = loadElectron();
  const userData = app.getPath("userData");
  const layout = computeRuntimeLayout({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    here: typeof __dirname === "string" ? __dirname : process.cwd(),
    userData,
    logsDir: app.getPath("logs"),
  });

  return createAutostartHost({
    runner: runSchtasks,
    writeLauncher,
    // The home the runtime has activated is the home the toggle is about; an
    // empty string is the host's own "nothing is open" answer, which it reports
    // as an explanation rather than as an entry.
    homeOf: () => publishedDraftHome()?.home ?? "",
    // See the module comment: this build persists no separate preference.
    readEnabled: () => false,
    platform: process.platform,
    userDataDir: userData,
    resolveRealPath: (path) => realpathSync.native(path),
    electronExecutable: process.execPath,
    engineEntry: layout.bundlePath,
  });
}

/** What the composition root may override; production passes nothing. */
export interface AutostartWiringDeps {
  /** Test seam: build the host without Electron or a machine. */
  readonly hostFactory?: () => Promise<AutostartHost>;
  /** Diagnostic sink; codes only, never a home path or a task name. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Override the route's host-call budget; tests shorten it instead of hanging. */
  readonly timeoutMs?: number;
}

/**
 * Mount the autostart route beside the shell's other page routes.
 *
 * @param ipc the process's `ipcMain`, or a fake with the same pair
 * @param deps the optional test seam and diagnostic sink
 * @returns the mounted route's disposer; a second call removes nothing
 */
export function registerAutostartWiring(
  ipc: AutostartIpcMain,
  deps: AutostartWiringDeps = {},
): () => void {
  const build =
    deps.hostFactory ?? ((): Promise<AutostartHost> => Promise.resolve(desktopAutostartHost()));
  let pending: Promise<AutostartHost> | null = null;

  /** The one host for this process, built on the first request only. */
  function host(): Promise<AutostartHost> {
    if (pending === null) {
      pending = build().catch((error: unknown) => {
        // A failed build is not remembered: the next request retries instead of
        // answering the same wiring defect forever.
        pending = null;
        throw error;
      });
    }

    return pending;
  }

  // The route only needs the two verbs; resolving the built host here keeps the
  // laziness in one place and the route free of composition.
  const deferred: AutostartHost = {
    readAutostartState: () => host().then((built) => built.readAutostartState()),
    setAutostart: (enabled) => host().then((built) => built.setAutostart(enabled)),
  };

  return registerAutostartIpc(ipc, deferred, {
    ...(deps.log === undefined ? {} : { log: deps.log }),
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
  });
}
