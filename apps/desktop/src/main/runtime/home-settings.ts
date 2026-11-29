/**
 * The desktop home transaction: a candidate is started before it is stored.
 *
 * Why this exists
 *   The engine home is where sessions, settings and credentials live, so
 *   changing it is not a settings write -- it is a restart. The previous picker
 *   wrote the new directory first and restarted second, which meant a candidate
 *   that could not start stayed persisted and the next launch inherited the
 *   failure. This module owns the order: start with the candidate, remember it
 *   only after the start succeeded, and write state last.
 *
 * Two ways a directory becomes the home
 *   - {@link HomeSettings.discover} offers the terminal runtime's standard home
 *     and a picked directory through the shared discovery model. Nothing is
 *     active until {@link HomeSettings.adopt} receives that exact candidate path
 *     as an explicit confirmation.
 *   - {@link HomeSettings.recover} is the separate conflict recovery: a directory
 *     that is empty or otherwise not an engine home may still be chosen when the
 *     current home is occupied. Adoption's recognition gate must not block the
 *     one path a user has for escaping that conflict.
 *
 * Failure rules
 *   The restart seam stops the old engine before it tries a candidate, so a
 *   failed trial leaves no runtime unless this transaction puts the previous
 *   home back. Both a refused start and a failed setting write therefore restore
 *   the previous runtime; the result says whether that restore worked instead of
 *   reporting a stopped engine as a kept selection. A quit that begins during a
 *   trial wins over committing the choice.
 *
 * This module has no Electron or IPC imports. The window-facing channels can be
 * added later around this service without re-deriving the transaction.
 */

import { homedir } from "node:os";
import path from "node:path";

import {
  decideHomeSelection,
  discoverHomes,
  inspectEngineHome,
  resolveTuiHomeDir,
  TUI_HOME_ENV,
  type HomeDiscovery,
  type HomeProbe,
  type HomeRefusal,
} from "@haruyuki/core";

import type { RuntimeFailure } from "../../shared/runtime.js";
import { readRuntimeState, writeRuntimeState } from "./state.js";

/** Why a candidate could not be started. */
export interface HomeStartFailure {
  readonly kind: RuntimeFailure["kind"];
  readonly detail: string;
  readonly homeDir?: string;
}

/** The runtime's answer to "start this directory"; failures are values. */
export type HomeStartOutcome =
  { readonly ok: true } | { readonly ok: false; readonly failure: HomeStartFailure };

/** Whether the previous runtime is usable again after a failed trial. */
export type HomeRestoreState = "restored" | "not-needed" | "failed";

/** The runtime's answer to "put the previous home back"; failures are values. */
export type HomeRestoreOutcome =
  | { readonly ok: true; readonly state: "restored" | "not-needed" }
  | { readonly ok: false; readonly detail: string };

/**
 * What happened to a home change.
 *
 * A refused or failed change keeps the previous home. A started candidate whose
 * setting cannot be written is rolled back to the previous runtime, so the
 * result says `save-failed` instead of pretending a live engine is a kept
 * choice. `restored` reports whether the previous runtime came back: a failed
 * trial that could not be undone must not be reported as a plain refusal.
 */
export type HomeSwitchResult =
  | {
      readonly ok: true;
      readonly home: string;
      readonly persisted: true;
    }
  | {
      readonly ok: false;
      readonly reason: "refused";
      readonly refusal: HomeRefusal;
      readonly home: string;
    }
  | {
      readonly ok: false;
      readonly reason: "start-failed";
      readonly failure: HomeStartFailure;
      readonly home: string;
      readonly restored: HomeRestoreState;
      readonly restoreDetail?: string;
    }
  | {
      readonly ok: false;
      readonly reason: "save-failed";
      readonly home: string;
      readonly detail: string;
      readonly restored: HomeRestoreState;
      readonly restoreDetail?: string;
    }
  | {
      readonly ok: false;
      readonly reason: "closed";
      readonly home: string;
    };

/** The failure half of a home change, for the picker's sentence. */
export type HomeSwitchFailure = Extract<HomeSwitchResult, { readonly ok: false }>;

/** Everything the transaction needs from the shell. */
export interface HomeSettingsDeps {
  /** `runtime-state.json`, the only place an explicit choice is persisted. */
  readonly statePath: string;
  /** The documented default when neither a choice nor the environment names one. */
  readonly defaultHome: string;
  /** The explicit choice currently in memory; `undefined` when none was made. */
  readonly explicit: () => string | undefined;
  /** Replace the in-memory choice; only called after a successful start or a rollback. */
  readonly remember: (home: string | undefined) => void;
  /** Start the verified bundle with this home. */
  readonly start: (home: string) => Promise<HomeStartOutcome>;
  /**
   * Put the previous home's runtime back after a failed trial or a failed save.
   *
   * The shell owns process lifetime, so only it can restart the old engine; the
   * transaction must not report a kept selection while the old runtime is gone.
   */
  readonly restore: (home: string) => Promise<HomeRestoreOutcome>;
  /** True once the shell is quitting; no selection may be committed after this. */
  readonly closed?: () => boolean;
  /** Overridable for tests; the real observer never enumerates a directory. */
  readonly probe?: HomeProbe;
  /** The user's environment, not the child's; overridable for tests. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** `os.homedir()`, overridable for tests. */
  readonly osHomeDir?: string;
  /** Case rule for same-path checks; defaults to the host platform. */
  readonly caseInsensitivePaths?: boolean;
  /** State-write and restore failures are reported here, never thrown at the picker. */
  readonly onLog?: (code: string, detail: Record<string, unknown>) => void;
}

/**
 * Discovery and the start-then-persist transaction for one runtime controller.
 *
 * One instance per shell: a second instance would have a second idea about the
 * current home and could persist a choice over the first one's.
 */
export class HomeSettings {
  private readonly deps: HomeSettingsDeps;
  private readonly probe: HomeProbe;
  private readonly environment: Readonly<Record<string, string | undefined>>;
  private readonly osHomeDir: string;
  private readonly caseInsensitivePaths: boolean;
  private discovery: HomeDiscovery | null = null;
  /** Serialises home changes: a second trial must not stop the first one's child. */
  private queue: Promise<void> = Promise.resolve();

  constructor(deps: HomeSettingsDeps) {
    this.deps = deps;
    this.probe = deps.probe ?? inspectEngineHome;
    this.environment = deps.environment ?? process.env;
    this.osHomeDir = deps.osHomeDir ?? homedir();
    this.caseInsensitivePaths = deps.caseInsensitivePaths ?? process.platform === "win32";
  }

  /**
   * The home the runtime is using now: explicit choice, then a valid environment
   * value, then the documented default.
   *
   * A persisted relative value is ignored here rather than resolved against the
   * shell's working directory, because the child would resolve it against its own
   * and the two answers would disagree about which directory is selected.
   *
   * @returns an absolute home path
   */
  current(): string {
    return resolveCurrentHome(this.deps.explicit(), this.environment, this.deps.defaultHome);
  }

  /**
   * Inspect the current home and the candidates without enabling anything.
   *
   * The standard candidate is the terminal runtime's home under the *user's*
   * environment; the shell's own injected `HARUYUKI_HOME` is deliberately not
   * consulted, because feeding that back would answer with the shell's home.
   *
   * @param pickedHome a directory the user just chose, offered but not yet active
   * @returns the current home plus candidate views, or a state the page can show
   */
  async discover(pickedHome?: string | null): Promise<HomeDiscovery> {
    const standard = resolveTuiHomeDir({ env: this.environment, osHomeDir: this.osHomeDir });

    this.discovery = await discoverHomes(
      {
        currentHome: this.current(),
        standardHome: path.isAbsolute(standard) ? standard : null,
        ...(pickedHome === undefined || pickedHome === null ? {} : { pickedHome }),
        caseInsensitivePaths: this.caseInsensitivePaths,
      },
      this.probe,
    );

    return this.discovery;
  }

  /**
   * Adopt one candidate the last discovery returned, after an explicit confirm.
   *
   * The path must be exactly a `candidate.path` from {@link discover}; a path
   * typed by hand is refused as not offered. A candidate that is missing,
   * unreadable, unrecognised or occupied keeps the current selection.
   *
   * @param home the candidate path the user confirmed
   * @returns the started and persisted selection, or the reason it stayed unchanged
   */
  async adopt(home: string): Promise<HomeSwitchResult> {
    if (this.discovery === null) return this.refuse("not-offered");

    const decision = decideHomeSelection(this.discovery, { kind: "confirm", path: home });

    if (decision.kind !== "adopted") {
      return this.refuse(decision.kind === "refused" ? decision.refusal : "not-offered");
    }

    return this.switchTo(decision.selection.path);
  }

  /**
   * Start a directory chosen to escape an occupied home.
   *
   * This is intentionally not gated by discovery: an empty directory has no
   * markers yet and is exactly what a user picks when the current home cannot be
   * used. The path still has to be absolute, and the current directory is not a
   * recovery, because restarting into it would reproduce the same refusal.
   *
   * @param home an absolute directory from the native picker
   * @returns the started and persisted selection, or the reason it stayed unchanged
   * @throws {TypeError} when `home` is not absolute
   */
  async recover(home: string): Promise<HomeSwitchResult> {
    if (!path.isAbsolute(home)) {
      throw new TypeError(`engine home must be an absolute path: ${home}`);
    }

    return this.switchTo(home);
  }

  /**
   * Queue one home change behind any already running one.
   *
   * Two concurrent confirmations must not both stop and start the one host: the
   * second waits, then applies its own decision against the state the first
   * left behind.
   */
  private switchTo(home: string): Promise<HomeSwitchResult> {
    const run = this.queue.then(
      () => this.performSwitch(home),
      () => this.performSwitch(home),
    );

    this.queue = run.then(
      () => undefined,
      () => undefined,
    );

    return run;
  }

  /**
   * Run one start-then-persist attempt.
   *
   * The trial child replaces the old one the moment the shell starts it, so a
   * failed trial has to be undone explicitly: dropping the selection in memory
   * alone would leave the next restart pointing at a stopped process. The same
   * applies to a setting that could not be written -- the trial child is real,
   * and a home the next launch will not read is not adopted.
   */
  private async performSwitch(home: string): Promise<HomeSwitchResult> {
    if (this.isCurrent(home)) return this.refuse("already-current");
    if (this.isClosed()) return { ok: false, reason: "closed", home: this.current() };

    const previousHome = this.current();
    const previous = this.deps.explicit();
    let outcome: HomeStartOutcome;

    try {
      outcome = await this.deps.start(home);
    } catch (error) {
      outcome = { ok: false, failure: { kind: "start-failed", detail: messageOf(error) } };
    }

    if (!outcome.ok) {
      if (this.deps.explicit() !== previous) this.deps.remember(previous);

      const restore = this.isClosed()
        ? ({ ok: true, state: "not-needed" } as const)
        : await this.restore(previousHome);

      return {
        ok: false,
        reason: "start-failed",
        failure: outcome.failure,
        home: previousHome,
        ...restorationOf(restore),
      };
    }

    // The trial child is running, but a quit that started while it booted must
    // not let this method write a choice into a shell that is already leaving.
    if (this.isClosed()) return { ok: false, reason: "closed", home: previousHome };

    const persisted = await this.persist(home);

    if (!persisted.ok) {
      // The state writer is atomic, so a failed write left the previous document
      // untouched; only the trial runtime has to be undone.
      const restore = this.isClosed()
        ? ({ ok: true, state: "not-needed" } as const)
        : await this.restore(previousHome);

      return {
        ok: false,
        reason: "save-failed",
        home: previousHome,
        detail: persisted.detail,
        ...restorationOf(restore),
      };
    }

    this.deps.remember(home);

    return { ok: true, home, persisted: true };
  }

  /** Put the previous runtime back, turning a thrown restore into a value. */
  private async restore(home: string): Promise<HomeRestoreOutcome> {
    let outcome: HomeRestoreOutcome;

    try {
      outcome = await this.deps.restore(home);
    } catch (error) {
      outcome = { ok: false, detail: messageOf(error) };
    }

    if (!outcome.ok) this.deps.onLog?.("runtime.home.restore", { home, detail: outcome.detail });

    return outcome;
  }

  /** True once the shell says it is quitting. */
  private isClosed(): boolean {
    return this.deps.closed?.() ?? false;
  }

  /** Merge the choice into the current state without discarding its other fields. */
  private async persist(home: string): Promise<{ ok: true } | { ok: false; detail: string }> {
    try {
      const read = await readRuntimeState(this.deps.statePath);

      await writeRuntimeState(this.deps.statePath, { ...read.state, engineHomeDir: home });

      return { ok: true };
    } catch (error) {
      const detail = messageOf(error);

      this.deps.onLog?.("runtime.home.persist", { home, detail });

      return { ok: false, detail };
    }
  }

  /** Whether a path names the directory already in use, under the host's case rule. */
  private isCurrent(home: string): boolean {
    const candidate = path.resolve(home);
    const current = path.resolve(this.current());

    return this.caseInsensitivePaths
      ? candidate.toLowerCase() === current.toLowerCase()
      : candidate === current;
  }

  /** Keep the current selection and report why the requested one was not used. */
  private refuse(refusal: HomeRefusal): HomeSwitchResult {
    return { ok: false, reason: "refused", refusal, home: this.current() };
  }
}

/**
 * The picker's failure kind for one failed change.
 *
 * A refused candidate is a home conflict; everything else is a start failure,
 * including a save whose runtime was rolled back.
 *
 * @param result the failed change
 * @returns the runtime failure kind the picker payload carries
 */
export function homeSwitchFailureKind(result: HomeSwitchFailure): RuntimeFailure["kind"] {
  if (result.reason === "refused") return "home-in-use";

  return result.reason === "start-failed" ? result.failure.kind : "start-failed";
}

/**
 * The picker's sentence for one failed change.
 *
 * A restore that did not work is named here: "kept the old home" is only true
 * when the old runtime is actually usable again.
 *
 * @param result the failed change
 * @returns one sentence suitable as the picker's detail
 */
export function homeSwitchDetail(result: HomeSwitchFailure): string {
  switch (result.reason) {
    case "refused":
      return result.refusal === "already-current"
        ? "The chosen directory is the one already in use."
        : `The chosen directory cannot be used: ${result.refusal}.`;
    case "start-failed":
      return withRestore(result.failure.detail, result);
    case "save-failed":
      return withRestore(
        `The chosen home started but could not be saved: ${result.detail}`,
        result,
      );
    case "closed":
      return "The application is closing; the home change was not saved.";
  }
}

/** Append what the restore attempt did, when it did not simply keep the old home. */
function withRestore(
  detail: string,
  result: { readonly restored: HomeRestoreState; readonly restoreDetail?: string },
): string {
  if (result.restored === "restored") return `${detail} The previous engine was restored.`;

  return result.restored === "failed"
    ? `${detail} The previous engine could not be restored: ${result.restoreDetail ?? "unknown failure"}.`
    : detail;
}

/** Flatten a restore outcome into the optional fields of a failure result. */
function restorationOf(outcome: HomeRestoreOutcome): {
  readonly restored: HomeRestoreState;
  readonly restoreDetail?: string;
} {
  return outcome.ok
    ? { restored: outcome.state }
    : { restored: "failed", restoreDetail: outcome.detail };
}

/** The engine's own precedence: explicit, then a valid environment value, then the default. */
function resolveCurrentHome(
  explicit: string | undefined,
  environment: Readonly<Record<string, string | undefined>>,
  defaultHome: string,
): string {
  if (explicit !== undefined && path.isAbsolute(explicit)) return explicit;

  const fromEnvironment = environment[TUI_HOME_ENV]?.trim() ?? "";

  return fromEnvironment !== "" && path.isAbsolute(fromEnvironment) ? fromEnvironment : defaultHome;
}

/** A readable message for a caught value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
