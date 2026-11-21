/**
 * The shell's engine start sequence, kept outside `main.ts` only to keep the
 * composition root under the file-size gate. The decisions are P4's: one
 * `startEngineHost` call, attach the host to quit, and stop a host that finished
 * starting after the quit already ran.
 */

import type { CrashRecord } from "../crash/records.js";
import { startEngineHost, stopEngineHost, type EngineHost } from "./engine-host.js";
import type { SupervisionLog } from "./errors.js";
import type { QuitSupervisor } from "./quit.js";

/** Everything the start sequence needs from the composition root. */
export interface ShellEngineDeps {
  readonly userData: string;
  readonly appVersion: string;
  readonly appPath: string;
  /** G1's packaged bundle; D4 still owns the process lifetime. */
  readonly bundlePath?: string;
  /** G1's real watchdog path; absent keeps D4's dev resolution. */
  readonly watchdogPath?: string;
  readonly onLog: SupervisionLog;
  readonly onCrash: (record: CrashRecord) => void;
  readonly quitSupervisor: QuitSupervisor | null;
  /** Publish the host, or clear it when the start was abandoned. */
  readonly onHost: (host: EngineHost | null) => void;
  /** A home the user chose over the default under `userData`, when one was chosen. */
  readonly engineHomeDir?: string;
}

/**
 * How a start attempt ended.
 *
 * `abandoned` is separate from a failure because nobody should see it: the quit
 * had already run, and a window that is on its way out must not be shown a
 * recovery page for a process it deliberately stopped.
 */
export type ShellEngineStart =
  | { readonly ok: true; readonly host: EngineHost }
  | {
      readonly ok: false;
      readonly reason: "missing-bundle" | "start-failed" | "abandoned";
      readonly detail?: string;
      /** The home the attempted spec carried, when one was built. */
      readonly engineHome?: string;
    };

/**
 * Start the engine without blocking the window.
 *
 * A missing bundle is a normal skip, not a failure page: the window is already
 * open and usable. A start that loses the quit race is stopped before it is
 * published, which is the only way to avoid an orphan after `before-quit` ran
 * with `host: null`.
 *
 * @param deps the composition root's facts and callbacks
 */
export async function startShellEngine(deps: ShellEngineDeps): Promise<ShellEngineStart> {
  const result = await startEngineHost({
    userData: deps.userData,
    appVersion: deps.appVersion,
    appPath: deps.appPath,
    ...(deps.bundlePath === undefined ? {} : { bundlePath: deps.bundlePath }),
    ...(deps.watchdogPath === undefined
      ? {}
      : { resolveWatchdog: () => deps.watchdogPath ?? null }),
    ...(deps.engineHomeDir === undefined ? {} : { engineHomeDir: deps.engineHomeDir }),
    onLog: deps.onLog,
    onCrash: deps.onCrash,
  });

  if (!result.ok) {
    deps.onLog("supervision.engine.start", {
      state: result.reason === "missing-bundle" ? "skipped" : "failed",
      reason: result.reason,
      ...(result.detail === undefined ? {} : { detail: result.detail }),
    });

    return {
      ok: false,
      reason: result.reason === "missing-bundle" ? "missing-bundle" : "start-failed",
      ...(result.detail === undefined ? {} : { detail: result.detail }),
      ...(result.engineHome === undefined ? {} : { engineHome: result.engineHome }),
    };
  }

  const accepted = deps.quitSupervisor?.setHost(result.host) ?? true;

  if (!accepted) {
    const stopped = await stopEngineHost(result.host);

    deps.onLog("supervision.engine.start", {
      state: "stopped-after-quit",
      stopped: stopped.stopped,
      ...(stopped.reason === undefined ? {} : { reason: stopped.reason }),
    });

    return { ok: false, reason: "abandoned" };
  }

  deps.onHost(result.host);

  return { ok: true, host: result.host };
}
