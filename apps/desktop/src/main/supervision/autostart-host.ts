/**
 * The desktop shell's autostart seam: one engine home's Windows login item.
 *
 * The decision-making lives in `@haruyuki/core/supervision`: deriving a task name
 * from a home, building and encoding the launcher, constructing the `schtasks`
 * commands, parsing the task XML and proving ownership all happen there, and
 * every machine call is injected. This module is the host half. It binds those
 * plans to the facts the shell owns -- which home is open, what the user asked
 * for, which platform this process runs on -- and publishes one shape a settings
 * page can render.
 *
 * Four rules shape it.
 *
 * - **Only Windows has an implementation.** Windows registers autostart as a task
 *   in the current user's own Task Scheduler, created without a stored password
 *   and without elevation, which is why the shell needs no service, no Run-key
 *   entry and no machine-wide task. On any other platform this module answers
 *   "unsupported" with the reason and runs nothing: there is no login item here
 *   that could be honestly reported as enabled or disabled.
 *
 * - **`enabled` is what was read back, not what was asked for.** The status is a
 *   fresh Task Scheduler query on every call, and a successful-looking command
 *   does not count: the core plan re-reads the task XML and only a task that
 *   references this home's launcher is `registered`. A read therefore cannot
 *   report `enabled: true` for a registration that was never created.
 *
 * - **A task the shell cannot prove it wrote is never changed.** Reading an
 *   unreadable task name yields `unknown`, and enabling refuses rather than
 *   replace it; a task under the derived name that points at another launcher is
 *   `stale`, and disabling refuses rather than delete it. Both answers are the
 *   core plan's own refusals, quoted here unchanged.
 *
 * - **Reasons are quoted, never rewritten.** Every human sentence this module
 *   returns in `reason` is either its own statement about the platform or home,
 *   or a string the core plan produced -- including the original `schtasks`
 *   diagnostic and the message of a runner that could not start. Nothing is
 *   softened into "disabled", because "off" and "we could not tell" are
 *   different answers.
 *
 * The persisted preference is injected rather than written: the settings toggle
 * is the caller's, and this module only reads it to explain the one state a bare
 * `enabled: false` cannot: the setting says on, but the machine has no task.
 */

import {
  createAutostartIdentity,
  readAutostartStatus,
  registerAutostart,
  removeAutostart,
  type AutostartDeps,
  type AutostartIdentity,
  type AutostartRegisterResult,
  type AutostartRemoveResult,
  type AutostartRunner,
  type AutostartState,
  type AutostartStatus,
} from "@haruyuki/core/supervision";

/** The one platform with an implementation; anything else is unsupported. */
const WINDOWS_PLATFORM = "win32";

/**
 * Explained only when the preference and the machine disagree.
 *
 * A task the user turned off leaves no trace, so "off" is the ordinary answer.
 * The setting says on and Task Scheduler has no task for this home: the shell
 * would otherwise show a switch that is on and an autostart that never happens.
 */
const DRIFT_REASON =
  "Autostart is on in this shell's settings, but no scheduled task is registered for this home, so it is not actually enabled. Turn the setting off and on again to recreate the task.";

/** One home's autostart facts, in the shape the settings surface renders. */
export interface AutostartView {
  /** True only when the task was read back as this home's own registration. */
  readonly enabled: boolean;
  /**
   * Real path of the home this answer is about; empty when there is no home or
   * the platform has no implementation.
   */
  readonly home: string;
  /** False only on a platform this module does not implement. */
  readonly supported: boolean;
  /**
   * The machine's own verdict, when one was read.
   *
   * `enabled` is the switch's answer and folds `absent`, `stale` and `unknown`
   * into `false`; a surface that has to say which one it is (a command receipt)
   * reads this. Absent for the two answers that are not a machine reading at all
   * -- an unsupported platform and an unusable home.
   */
  readonly state?: AutostartState;
  /** Present when the answer needs an explanation; `enabled` alone is not it. */
  readonly reason?: string;
}

/**
 * Everything the composition root supplies.
 *
 * `runner`, `writeLauncher` and `resolveRealPath` are the machine boundary: this
 * module never spawns a process, never writes a file and never resolves a path
 * itself. `homeOf` and `readEnabled` are read on every call instead of captured
 * once, so switching the hosted home shows the new home's state and a setting
 * change is visible without rebuilding the host.
 */
export interface AutostartHostDeps {
  /** Injected `schtasks` runner. Tests supply a fake; only wiring spawns. */
  readonly runner: AutostartRunner;
  /** Writes the encoded launcher; the wiring creates its parent directory. */
  readonly writeLauncher: (path: string, bytes: Uint8Array) => void;
  /** The engine home currently hosted; `""` when the shell has none open. */
  readonly homeOf: () => string;
  /** The user's persisted "start the schedule tick at login" preference. */
  readonly readEnabled: () => boolean;
  /** Injected so a test can pose as another platform without running there. */
  readonly platform: NodeJS.Platform;
  /** The shell's own userData directory: launchers live under it, not in home. */
  readonly userDataDir: string;
  /** Resolves junctions and short names; production passes `realpathSync`. */
  readonly resolveRealPath: (path: string) => string;
  /** The Electron executable the launcher runs in Node mode. */
  readonly electronExecutable: string;
  /** The engine entry script inside the packaged application. */
  readonly engineEntry: string;
}

/** The two operations a settings surface needs, bound to one set of facts. */
export interface AutostartHost {
  /**
   * Read the current home's state from Task Scheduler and from the preference.
   *
   * Never rejects for a machine state: a refused query, an unreadable task and a
   * missing home are all answers. It rejects only when the injected
   * `readEnabled` or `homeOf` themselves fail, which is a wiring defect.
   */
  readonly readAutostartState: () => Promise<AutostartView>;
  /**
   * Ask for the current home's autostart to be on or off.
   *
   * Idempotent in both directions: enabling an already-registered home writes
   * nothing, and disabling a home with no task deletes nothing. The answer is
   * the read-back state, so a failure is reported with the machine's actual
   * state and the plan's original explanation.
   */
  readonly setAutostart: (enabled: boolean) => Promise<AutostartView>;
}

/**
 * The current home as the core plan sees it: an identity to act on, or the
 * plan's own explanation of why this home cannot have one.
 */
type HomeIdentity =
  | { readonly kind: "ready"; readonly identity: AutostartIdentity }
  | { readonly kind: "failed"; readonly detail: string };

/**
 * Bind the core autostart plan to this shell's ports.
 *
 * @param deps the injected machine boundary and the shell's current facts
 * @returns the read-and-set pair a settings page drives
 */
export function createAutostartHost(deps: AutostartHostDeps): AutostartHost {
  const plan: AutostartDeps = { run: deps.runner, writeLauncher: deps.writeLauncher };

  /**
   * The core identity, or the plan's own refusal when the home is unusable.
   *
   * A home containing a newline, or one whose real path cannot be resolved, is a
   * wiring defect rather than a machine state; the throw is turned into a
   * `reason` so the caller still gets an answer instead of an unhandled failure.
   */
  function identityFor(home: string): HomeIdentity {
    try {
      return {
        kind: "ready",
        identity: createAutostartIdentity({
          home,
          userDataDir: deps.userDataDir,
          resolveRealPath: deps.resolveRealPath,
        }),
      };
    } catch (error) {
      return { kind: "failed", detail: messageOf(error) };
    }
  }

  /** The home the shell currently hosts, or `""` when it hosts none. */
  function currentHome(): string {
    return deps.homeOf().trim();
  }

  /** Read one home's state; `enabled` comes only from the plan's read-back. */
  async function readState(): Promise<AutostartView> {
    if (deps.platform !== WINDOWS_PLATFORM) return unsupported(deps.platform);

    const home = currentHome();
    if (home.length === 0) return noHome();

    const identity = identityFor(home);
    if (identity.kind === "failed") return unusableHome(home, identity.detail);

    const status = await readAutostartStatus(plan, identity.identity);
    return statusView(identity.identity, status, deps.readEnabled());
  }

  /** Change one home's registration, then report the state the machine holds. */
  async function setState(enabled: boolean): Promise<AutostartView> {
    if (deps.platform !== WINDOWS_PLATFORM) return unsupported(deps.platform);

    const home = currentHome();
    if (home.length === 0) return noHome();

    const identity = identityFor(home);
    if (identity.kind === "failed") return unusableHome(home, identity.detail);

    return enabled ? enable(identity.identity) : disable(identity.identity);
  }

  /**
   * Register, or do nothing when the read-back already proves registration.
   *
   * The early return is what makes repeating "on" free: no launcher write, no
   * `schtasks /Create`, no change to the task at all, so a settings surface that
   * re-sends the current value cannot rewrite the launcher beneath a running
   * tick.
   *
   * An `unknown` read is refused before anything is written: replacing a task the
   * shell cannot read could destroy a registration someone else is relying on,
   * and the plan's explanation says what to check.
   */
  async function enable(identity: AutostartIdentity): Promise<AutostartView> {
    const current = await readAutostartStatus(plan, identity);
    if (current.state === "registered") {
      return view(identity.home, true, definitionOf(current), current.state);
    }
    if (current.state === "unknown") {
      return view(identity.home, false, current.detail, current.state);
    }

    const result = await registerAutostart(plan, identity, {
      home: identity.home,
      electronExecutable: deps.electronExecutable,
      engineEntry: deps.engineEntry,
    });
    return registerView(identity, result);
  }

  /** Remove this home's task; the plan refuses when the task is not proven ours. */
  async function disable(identity: AutostartIdentity): Promise<AutostartView> {
    const result = await removeAutostart(plan, identity);
    return removeView(identity, result);
  }

  return {
    readAutostartState: () => readState(),
    setAutostart: (enabled) => setState(enabled),
  };
}

// ── Views ──────────────────────────────────────────────────────────

/** Build the supported answer, with the reason only when there is one. */
function view(
  home: string,
  enabled: boolean,
  reason?: string,
  state?: AutostartState,
): AutostartView {
  return {
    enabled,
    home,
    supported: true,
    ...(state === undefined ? {} : { state }),
    ...(reason === undefined || reason.length === 0 ? {} : { reason }),
  };
}

/** No implementation on this platform; nothing was read, written or removed. */
function unsupported(platform: NodeJS.Platform): AutostartView {
  return {
    enabled: false,
    home: "",
    supported: false,
    reason: `Autostart is only implemented on Windows; this shell is running on "${platform}", so it registered no login item and removed none.`,
  };
}

/** No home to talk about; the platform could do it, there is just nothing open. */
function noHome(): AutostartView {
  return {
    enabled: false,
    home: "",
    supported: true,
    reason:
      "No engine home is open, so there is no autostart entry to read or change. Open an engine home and try again.",
  };
}

/** A home the plan could not turn into a task identity. */
function unusableHome(home: string, detail: string): AutostartView {
  return view(home, false, detail);
}

/** Turn a read-back into the settings answer, keeping the plan's detail verbatim. */
function statusView(
  identity: AutostartIdentity,
  status: AutostartStatus,
  preferenceEnabled: boolean,
): AutostartView {
  if (status.state === "registered") {
    return view(identity.home, true, definitionOf(status), status.state);
  }

  if (status.state === "absent") {
    return preferenceEnabled
      ? view(identity.home, false, DRIFT_REASON, status.state)
      : view(identity.home, false, undefined, status.state);
  }

  // `stale` and `unknown` both carry the plan's explanation of what it saw; a
  // `stale` task is a definition the plan could read, so it names that too.
  return view(identity.home, false, joinReasons(status.detail, definitionOf(status)), status.state);
}

/** A registration attempt: enabled only when the read-back proves ownership. */
function registerView(identity: AutostartIdentity, result: AutostartRegisterResult): AutostartView {
  return view(
    identity.home,
    isRegistered(result.status),
    joinReasons(result.detail, definitionOf(result.status)),
    result.status?.state,
  );
}

/** A removal attempt: a failed delete leaves the task registered, and says so. */
function removeView(identity: AutostartIdentity, result: AutostartRemoveResult): AutostartView {
  return view(
    identity.home,
    isRegistered(result.status),
    joinReasons(result.detail, definitionOf(result.status)),
    result.status?.state,
  );
}

/**
 * The definition the plan read, in the plan's own sentence.
 *
 * A task the plan could not read has no definition to state, and an answer for a
 * state that is not a reading at all (no task, a failed query) states none: this
 * returns `""` rather than inventing a default the machine never reported, so a
 * caller can append it unconditionally.
 */
function definitionOf(status: AutostartStatus | null): string {
  return status?.registration?.summary ?? "";
}

/** Join the non-empty sentences of one answer, in the order they were stated. */
function joinReasons(...parts: readonly string[]): string {
  return parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(" ");
}

/** Whether a read-back proves this home's own registration. */
function isRegistered(status: AutostartStatus | null): boolean {
  return status !== null && status.state === "registered";
}

/** Human-readable text for a caught value, without rewriting it. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
