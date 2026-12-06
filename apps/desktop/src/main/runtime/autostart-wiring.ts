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
import { dirname, isAbsolute, join } from "node:path";

import type { AutostartRunner } from "@haruyuki/core/supervision";

import { registerAutostartIpc, type AutostartIpcMain } from "./autostart-ipc.js";
import { publishedDraftHomePath } from "./draft-home-runtime.js";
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
 * The machine facts the host is built from, without Electron.
 *
 * Production fills them from the running application; a test fills them with a
 * fake runner and this process's own `realpath`, so no case reaches Electron, a
 * window or a registration.
 */
export interface DesktopAutostartFacts {
  /** Injected `schtasks` runner. Only the production composition spawns. */
  readonly runner: AutostartRunner;
  /** Writes the encoded launcher; production creates its parent directory. */
  readonly writeLauncher: (path: string, bytes: Uint8Array) => void;
  /** The one platform with an implementation. */
  readonly platform: NodeJS.Platform;
  /** This shell's own data directory: launchers live under it, not in a home. */
  readonly userDataDir: string;
  /** Resolves junctions and short names. */
  readonly resolveRealPath: (path: string) => string;
  /** The Electron executable the launcher runs in Node mode. */
  readonly electronExecutable: string;
  /** The engine entry script inside the packaged application. */
  readonly engineEntry: string;
}

/**
 * The path this boundary may hand the autostart plan, or `null` when it has none.
 *
 * The plan derives a task name from a directory's real path, so the string it
 * receives has to be a path. The published draft scope names its home by an
 * opaque token, and a token is not a directory: the path is read from the record
 * the scope was published with, and only for the activation that is published
 * right now. A previous home, a previous activation of this home, or a runtime
 * that was reset all answer `null` -- never the nearest path.
 *
 * @returns the absolute home path of the current activation, or `null`
 */
export function publishedHomePathForAutostart(): string | null {
  const recorded = publishedDraftHomePath();

  // Last guard at the composition boundary: whatever the record holds, only an
  // absolute path may reach the plan's resolver.
  return recorded !== null && isAbsolute(recorded) ? recorded : null;
}

/**
 * Build the host over the shell's facts and the home it has actually published.
 *
 * The home the toggle is about is the one the runtime activated, and the only
 * value this boundary may hand the plan is that home's recorded absolute path.
 * When this process has no record for the scope currently published, the
 * boundary reports no home -- the host's own "nothing is open" answer, with its
 * explanation -- and registers nothing.
 *
 * @param facts the injected machine boundary and the installation's paths
 * @returns the host the route asks
 */
export function createDesktopAutostartHost(facts: DesktopAutostartFacts): AutostartHost {
  return createAutostartHost({
    ...facts,
    // An empty string is the host's own "nothing is open" answer, which it
    // reports as an explanation rather than as an entry.
    homeOf: () => publishedHomePathForAutostart() ?? "",
    // See the module comment: this build persists no separate preference.
    readEnabled: () => false,
  });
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

  return createDesktopAutostartHost({
    runner: runSchtasks,
    writeLauncher,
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
