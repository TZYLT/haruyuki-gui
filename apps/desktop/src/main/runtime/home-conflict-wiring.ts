/**
 * The conflict surface's main-process half.
 *
 * A home is claimed by the shell that started the engine in it. Starting a
 * second engine against the same home is refused, and the refusal is not an
 * answer the user can retry: the claim belongs to the other process until it is
 * gone. This module owns what the desktop shell does about that, and nothing
 * else:
 *
 *   The facts. The claim is read before every start, and the structured holder
 *   the runtime publishes with a refusal is that read -- not a re-derivation
 *   from the engine's sentence. A claim replaced by a start is reported as a
 *   recovery, through `noteStart`, because only the surface that read the claim
 *   before the start can tell a normal start from a reclaimed one.
 *
 *   The question, at boot. A refusal that reaches the boot path is also put to
 *   the user natively: two message boxes, the second naming the process about to
 *   be stopped, and only the second affirmative answer reaches the kill. The
 *   answer "choose another directory" opens the same picker the page offers.
 *
 *   The two answers the page may send back. The renderer may not signal a
 *   process, so a takeover confirmed in the page's own confirmation block is
 *   asked for here; a reconnect starts this window's engine again in the home it
 *   was serving. Both are values on the wire: the renderer renders a refusal
 *   rather than throwing on it.
 *
 * Two boundaries are deliberate. Every Electron and core primitive is injected,
 * so the decisions are testable without a dialog, a disk or a process table. And
 * an announcement never blocks the boot: a dialog that fails to show leaves the
 * page in front of the user, which is the surface that can still explain.
 */

import path from "node:path";

import { dialog, type BrowserWindow } from "electron";
import { inspectHomeLock, type HomeLockHolder, type HomeLockInspection } from "@haruyuki/core";
import {
  takeOverStaleHome,
  type TakeoverRefusalCode,
  type TakeoverResult,
  type TakeoverSubject,
} from "@haruyuki/core/supervision";
import { createTranslator, type Locale, type MessageKey } from "@haruyuki/ui/i18n/core";

import {
  RUNTIME_HOME_ACTION_CHANNEL,
  readRuntimeHomeAction,
  type RuntimeHomeActionRequest,
  type RuntimeHomeActionResult,
} from "../../shared/runtime-channels.js";
import type { RuntimeFailure, RuntimeHomeHolder } from "../../shared/runtime.js";
import {
  claimNamesAnotherHost,
  installServedHomeClaim,
  type ServedHomeClaim,
} from "../crash/takeover-claim.js";
import type { Logger } from "../log.js";
import { launchLocaleOf } from "../i18n.js";
import type { SupervisionLog } from "../supervision/errors.js";
import { describeError } from "../supervision/errors.js";
import {
  createTakeoverDialog,
  resolveTakeoverDialogLabels,
  takeoverBlockOf,
  takeoverSubjectOf,
  type HomeTakeoverDialog,
  type StartRecovery,
  type TakeoverDialogOutcome,
  type TakeoverDialogTranslate,
  type TakeoverMessageBox,
} from "../supervision/takeover-dialog.js";
import type { HomeStartOutcome } from "./home-settings.js";

/** The slice of `ipcMain` this registrar needs; fakeable in tests. */
export interface HomeConflictIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
}

/** Everything the conflict half needs from the runtime shell. */
export interface HomeConflictDeps {
  /** The window a native dialog belongs to. */
  readonly window: BrowserWindow;
  /** The shell's own IPC registry, so the page's answers reach this module. */
  readonly ipc?: HomeConflictIpcMain;
  /** Structured, never user-facing. */
  readonly log: SupervisionLog;
  /** The process that owns this window; a claim naming it is this window's own. */
  readonly ownHostPid?: number;
  /** Start again in a home, publishing the outcome the way any restart does. */
  readonly restart: (home: string) => Promise<HomeStartOutcome>;
  /** The home this runtime would use when the renderer names none. */
  readonly currentHome: () => string;
  /** Open the directory picker for a replacement home. */
  readonly choose: () => Promise<void>;
  /** Reads the claim; defaults to the core inspection. */
  readonly inspect?: (home: string) => Promise<HomeLockInspection>;
  /** Stops the recorded engine; defaults to the evidence-gated core takeover. */
  readonly takeOver?: (subject: TakeoverSubject) => Promise<TakeoverResult>;
  /** Shows the native message box; defaults to Electron's dialog for the window. */
  readonly showMessageBox?: TakeoverMessageBox;
  /**
   * The locale the user reads, so the native question speaks it too.
   *
   * Absent means the fallback catalogue: the dialogs still say something true and
   * complete in English, which is the same contract every other failure path has.
   */
  readonly locale?: Locale;
}

/** What the runtime shell asks of the conflict half. */
export interface HomeConflictHost {
  /** Read the claim before a start, so a refusal can name its holder. */
  inspectBeforeStart(home: string | undefined): Promise<void>;
  /** Report a start that succeeded, and the claim it replaced when it did. */
  noteStart(home: string): void;
  /** Attach the holder to a refusal, and name a takeover when this window lost one. */
  enrich(failure: RuntimeFailure): RuntimeFailure;
  /** Put a refusal to the user natively, when it is one the dialog can help with. */
  announce(failure: RuntimeFailure): void;
  /** Answer the conflict page's one request: a takeover, or a reconnect. */
  homeAction(request: RuntimeHomeActionRequest): Promise<RuntimeHomeActionResult>;
}

/**
 * Register the page's one conflict channel.
 *
 * Registration is separate from construction because the controller is also
 * built directly by tests that have no IPC registry: a constructor that reached
 * for one would make every controller test carry a fake it does not use.
 *
 * @param ipc the shell's IPC registry
 * @param host the conflict half that answers
 */
export function registerHomeConflictIpc(ipc: HomeConflictIpcMain, host: HomeConflictHost): void {
  ipc.handle(RUNTIME_HOME_ACTION_CHANNEL, (_event, raw) => {
    const request = readRuntimeHomeAction(raw);

    if (request === null) {
      return Promise.resolve({
        ok: false,
        code: "no-home",
        detail: "The conflict answer names no action this build knows.",
      } satisfies RuntimeHomeActionResult);
    }

    return host.homeAction(request);
  });
}

/** What one start did with the claim it found, as the log records it. */
export interface HomeStartReport {
  readonly home: string;
  readonly recovery: StartRecovery;
  readonly stale: boolean;
}

/** The facts a conflict page shows, built from a claim's holder. */
export function runtimeHolderOf(holder: HomeLockHolder): RuntimeHomeHolder {
  return {
    pid: holder.pid,
    shell: holder.shell,
    hostPid: holder.hostPid,
    enginePid: holder.enginePid ?? null,
    ...(holder.engineExePath === undefined ? {} : { engineExePath: holder.engineExePath }),
    ...(holder.engineStartedAt === undefined ? {} : { engineStartedAt: holder.engineStartedAt }),
    startedAt: holder.startedAt,
    heartbeatAt: holder.heartbeatAt,
    alive: holder.alive,
    stale: holder.stale,
    legacy: holder.legacy,
  };
}

/**
 * The holder a pre-start claim read, or `undefined` when there was nothing to read.
 *
 * @param inspection the claim as it was read
 * @returns the wire holder, absent when no claim or no readable record was there
 */
export function runtimeHolderOfInspection(
  inspection: HomeLockInspection,
): RuntimeHomeHolder | undefined {
  if (!inspection.present || inspection.holder === null) return undefined;

  return runtimeHolderOf(inspection.holder);
}

/** Whether two spellings name one directory, under the host's case rule. */
function sameHome(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);

  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** A logger shim over the shell's supervision sink. */
function loggerOf(log: SupervisionLog): Logger {
  const write = (event: string, detail?: Record<string, unknown>): void => log(event, detail);

  return { debug: write, info: write, warn: write, error: write, flush: async () => undefined };
}

/** Electron's message box, narrowed to the answer the takeover dialog reads. */
function messageBoxFor(window: BrowserWindow): TakeoverMessageBox {
  return async (options) => {
    const answer = await dialog.showMessageBox(window, {
      type: options.type,
      title: options.title,
      message: options.message,
      detail: options.detail,
      buttons: [...options.buttons],
      defaultId: options.defaultId,
      cancelId: options.cancelId,
      noLink: options.noLink,
    });

    return { response: answer.response };
  };
}

/**
 * Build the conflict half over the runtime shell's ports.
 *
 * @param deps the window, the IPC registry, the restart and the injected reads
 * @returns the handle the controller keeps for the session
 */
export function createHomeConflictWiring(deps: HomeConflictDeps): HomeConflictHost {
  const inspect = deps.inspect ?? inspectHomeLock;
  const takeOver = deps.takeOver ?? takeOverStaleHome;
  const ownHostPid = deps.ownHostPid ?? process.pid;
  /** The shell's translator, bound to the locale this launch resolved. */
  const t = createTranslator(deps.locale ?? launchLocaleOf());

  /**
   * The translator the dialog reads both vocabularies through.
   *
   * A label the catalogue has (`common.takeover.*`) is answered in the window's
   * locale; one it does not leaves `undefined`, and the dialog falls back to its
   * own English rather than drawing a key. A refusal sentence keeps the same
   * contract, with the module's default applied where it is drawn. A locale file
   * that throws must not take the native question down, so a throw is the same
   * "not stated" answer a missing key is.
   */
  const translate: TakeoverDialogTranslate = (key, values) => {
    try {
      return values === undefined ? t(key as MessageKey) : t(key as MessageKey, values);
    } catch {
      return undefined;
    }
  };

  const labels = resolveTakeoverDialogLabels(translate);

  /** The claim read before the start in flight, and the home it belongs to. */
  let inspection: HomeLockInspection | null = null;
  let inspectionHome: string | undefined;

  /** The home this window last started successfully in; `null` before one did. */
  let servingHome: string | null = null;

  /**
   * Whether the crash path was handed a claim source.
   *
   * Installed on the first ready rather than at construction: before a start
   * there is no home to read, and the crash path answers "no claim" for itself
   * until then. The source reads `servingHome` on every call, so a restart or a
   * takeover that moves it is visible without a second install.
   */
  let claimSourceInstalled = false;

  /** Hand the crash path the claim on whatever home this window is serving now. */
  function publishClaimSource(): void {
    if (claimSourceInstalled) return;

    claimSourceInstalled = true;
    installServedHomeClaim(async (): Promise<ServedHomeClaim | null> => {
      const home = servingHome;

      if (home === null) return null;

      try {
        return { home, inspection: await inspect(home) };
      } catch {
        // An unreadable claim is not evidence of a takeover; the crash path
        // draws the crash page when it gets none.
        return null;
      }
    });
  }

  /** Whether the native question is already on screen. */
  let asking = false;

  let dialogHandle: HomeTakeoverDialog | null = null;

  /** The takeover dialog, built on first use so boot never pays for it. */
  function dialogOf(): HomeTakeoverDialog {
    if (dialogHandle !== null) return dialogHandle;

    dialogHandle = createTakeoverDialog({
      showMessageBox: deps.showMessageBox ?? messageBoxFor(deps.window),
      ...(deps.inspect === undefined ? {} : { inspect: deps.inspect }),
      ...(deps.takeOver === undefined ? {} : { takeOver: deps.takeOver }),
      translate,
      logger: loggerOf(deps.log),
      onTakenOver: (event) => restartAfterTakeOver(event.home),
      notify: (notice) => deps.log("supervision.home.notice", { kind: notice.kind }),
    });

    return dialogHandle;
  }

  /** Start again after the other engine was stopped, and report whether it worked. */
  async function restartAfterTakeOver(home: string): Promise<void> {
    try {
      const outcome = await deps.restart(home);

      if (outcome.ok) servingHome = home;

      deps.log("supervision.home.takeover.restart", {
        home,
        ok: outcome.ok,
        ...(outcome.ok ? {} : { detail: outcome.failure.detail }),
      });
    } catch (error) {
      deps.log("supervision.home.takeover.restart", {
        home,
        ok: false,
        detail: describeError(error),
      });
    }
  }

  /** The holder of the claim read before the last start, when it names this home. */
  function holderFor(home: string | undefined): RuntimeHomeHolder | undefined {
    if (inspection === null) return undefined;

    if (home !== undefined && inspectionHome !== undefined && !sameHome(home, inspectionHome)) {
      return undefined;
    }

    return runtimeHolderOfInspection(inspection);
  }

  /** The home a request names, falling back to the one this runtime would use. */
  function homeFor(raw: string | undefined): string | null {
    if (raw !== undefined && path.isAbsolute(raw)) return path.resolve(raw);

    const current = deps.currentHome();

    return current.trim() === "" ? null : current;
  }

  /** Start again in `home`, publishing the outcome the way any restart does. */
  async function reconnectIn(home: string): Promise<RuntimeHomeActionResult> {
    try {
      const outcome = await deps.restart(home);

      if (outcome.ok) {
        servingHome = home;

        return { ok: true, outcome: "restarted" };
      }

      return { ok: false, code: "start-failed", detail: outcome.failure.detail };
    } catch (error) {
      return { ok: false, code: "start-failed", detail: describeError(error) };
    }
  }

  /**
   * The sentence for a refusal, one per reason the core can give.
   *
   * The core's own `detail` is English prose written for the log; the page and the
   * dialog read the catalogue's sentence, so a Chinese window does not switch
   * language at the one moment it is explaining why nothing was stopped.
   *
   * @param code the refusal the core reported, or `null` for none
   * @returns the catalogue sentence for that reason
   */
  function refusalOf(code: TakeoverRefusalCode | null): string {
    switch (code) {
      case "no-engine-pid":
        return t("error.runtimeHomeTakeOverNoEngine");
      case "engine-pid-is-host":
        return t("error.runtimeHomeTakeOverEngineIsHost");
      case "identity-not-proven":
        return t("error.runtimeHomeTakeOverIdentity");
      case "kill-failed":
        return t("error.runtimeHomeTakeOverKillFailed");
      case null:
        return t("error.runtimeHomeTakeOverRefused");
    }
  }

  /** Stop the recorded engine after the page confirmed it, then start again. */
  async function takeOverIn(home: string): Promise<RuntimeHomeActionResult> {
    let read: HomeLockInspection;

    try {
      read = await inspect(home);
    } catch (error) {
      deps.log("supervision.home.inspect", { home, state: "failed", detail: describeError(error) });

      return { ok: false, code: "no-holder", detail: labels.blocked("no-engine-pid") };
    }

    const holder = read.holder;

    if (!read.present || holder === null) {
      return {
        ok: false,
        code: "no-holder",
        detail: "No other process holds this directory any more.",
      };
    }

    const block = takeoverBlockOf(holder);

    if (block !== null) return { ok: false, code: block, detail: labels.blocked(block) };

    const subject = takeoverSubjectOf(holder);

    if (subject === null) {
      return { ok: false, code: "no-engine-pid", detail: labels.blocked("no-engine-pid") };
    }

    let result: TakeoverResult;

    try {
      result = await takeOver(subject);
    } catch (error) {
      deps.log("supervision.home.takeover", {
        home,
        state: "failed",
        detail: describeError(error),
      });

      return { ok: false, code: "kill-failed", detail: refusalOf("kill-failed") };
    }

    if (result.outcome === "refused") {
      deps.log("supervision.home.takeover", {
        home,
        state: "refused",
        code: result.code,
        detail: result.detail,
      });

      return {
        ok: false,
        code: result.code ?? "identity-not-proven",
        detail: refusalOf(result.code),
      };
    }

    if (result.outcome === "kill-failed") {
      deps.log("supervision.home.takeover", { home, state: "kill-failed", detail: result.detail });

      return { ok: false, code: "kill-failed", detail: refusalOf("kill-failed") };
    }

    deps.log("supervision.home.takeover", {
      home,
      outcome: result.outcome,
      enginePid: result.enginePid,
    });

    const restarted = await reconnectIn(home);

    if (!restarted.ok) {
      // The engine's own reason stays in the log: it names the process that did
      // not come up, and the page reads the catalogue's sentence for the event.
      deps.log("supervision.home.takeover.restart", { home, ok: false, detail: restarted.detail });

      return {
        ok: false,
        code: restarted.code,
        detail: t("error.runtimeHomeTakeOverStartFailed"),
      };
    }

    return { ok: true, outcome: result.outcome === "killed" ? "killed" : "already-gone" };
  }

  return {
    homeAction(request: RuntimeHomeActionRequest): Promise<RuntimeHomeActionResult> {
      const home = homeFor(request.home);

      if (home === null) {
        return Promise.resolve({
          ok: false,
          code: "no-home",
          detail: "No engine directory is set; choose one first.",
        });
      }

      return request.action === "reconnect" ? reconnectIn(home) : takeOverIn(home);
    },
    async inspectBeforeStart(home: string | undefined): Promise<void> {
      inspection = null;
      inspectionHome = home;

      if (home === undefined || home.trim() === "") return;

      try {
        inspection = await inspect(home);
      } catch (error) {
        deps.log("supervision.home.inspect", {
          home,
          state: "failed",
          detail: describeError(error),
        });
      }
    },

    noteStart(home: string): void {
      servingHome = home;
      publishClaimSource();

      const read = inspection;

      if (read === null) return;

      const recovery = dialogOf().noteStart(read);

      deps.log("supervision.home.start", {
        home,
        recovery,
        present: read.present,
        stale: read.stale,
      } satisfies HomeStartReport & Record<string, unknown>);
    },

    enrich(failure: RuntimeFailure): RuntimeFailure {
      const holder = holderFor(failure.homeDir);
      const bounded: RuntimeFailure = holder === undefined ? failure : { ...failure, holder };

      if (bounded.kind !== "home-in-use" || holder === undefined) return bounded;

      // A refusal is a takeover only when this window was serving that very home
      // and the claim now names somebody else. The claim being our own means the
      // engine restarted, and a different home means the user is moving: neither
      // is the other end of a takeover. The pid comparison is the crash path's
      // rule too, stated once in `claimNamesAnotherHost`.
      const serving = servingHome;

      if (serving === null) return bounded;
      if (bounded.homeDir !== undefined && !sameHome(serving, bounded.homeDir)) return bounded;
      if (!claimNamesAnotherHost(holder, ownHostPid)) return bounded;

      servingHome = null;

      return { ...bounded, kind: "home-taken-over" };
    },

    announce(failure: RuntimeFailure): void {
      const home = failure.homeDir;

      if (failure.kind !== "home-in-use" || home === undefined) return;
      if (asking) return;

      asking = true;

      void dialogOf()
        .show(home)
        .then(
          (outcome: TakeoverDialogOutcome) => {
            deps.log("supervision.home.conflict", { home, outcome: outcome.outcome });

            if (outcome.outcome === "choose-directory") {
              void deps.choose().catch((error: unknown) => {
                deps.log("supervision.home.choose", {
                  state: "failed",
                  detail: describeError(error),
                });
              });
            }
          },
          (error: unknown) => {
            deps.log("supervision.home.conflict", {
              home,
              outcome: "threw",
              detail: describeError(error),
            });
          },
        )
        .finally(() => {
          asking = false;
        });
    },
  };
}
