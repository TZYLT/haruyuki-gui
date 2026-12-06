/**
 * The VS Code shell's autostart port: one engine home's Windows login item.
 *
 * The decision-making lives in `@haruyuki/core/supervision`. Deriving the task
 * name from the home, building and encoding the launcher, constructing the
 * `schtasks` commands, parsing the task XML and proving ownership all happen
 * there, and every machine call is injected. This module is the host half: it
 * binds those plans to the facts this shell owns -- which home is open, which
 * platform this process runs on, which engine entry the launcher should start --
 * and publishes the two verbs a settings page drives.
 *
 * Why these rules are restated here rather than shared with the desktop shell
 *   Both shells import the core plan; neither imports the other. The host half
 *   is deliberately small and per-shell for the same reason the settings link
 *   is: the desktop shell answers with Electron's own userData directory and
 *   packaged entry, while this one answers with its storage root and the engine
 *   directory the user pinned. Sharing the host would mean one shell naming the
 *   other's paths.
 *
 * Rules this module keeps:
 *
 * - **Only Windows has an implementation.** Registration is the current user's
 *   own Task Scheduler task, created without a stored password and without
 *   elevation. On any other platform the answer is "unsupported" with the
 *   reason, and nothing is read, written or removed.
 *
 * - **`enabled` is what was read back, not what was asked for.** Every answer
 *   comes from a fresh `/Query /XML` re-read that proves the task references
 *   this identity's launcher. A command that returned zero is not evidence.
 *
 * - **A task the shell cannot prove it wrote is never changed.** A same-name task
 *   pointing at another launcher is `stale`, an unreadable one is `unknown`, and
 *   removing either refuses without running a delete. Enabling replaces a stale
 *   same-name task, because the name is derived from the home alone: another
 *   launcher under that name is an older registration of the same home (the
 *   shell's data directory moved, or another shell registered it last).
 *
 * - **A state-changing write is confirmed first, and a refused confirmation
 *   writes nothing.** The confirmation happens before the launcher is written,
 *   so a dismissed dialog leaves the machine exactly as it was and the answer
 *   quoted back is the state the machine still holds.
 *
 * - **Reasons are quoted, never rewritten.** Every sentence returned in `reason`
 *   is either this module's own statement about the platform or home, or a
 *   string the core plan produced -- including the original `schtasks`
 *   diagnostic. "Off" and "we could not tell" stay different answers.
 *
 * The engine's fixed-name task is observed, never created or removed: the engine
 * registers it for the machine it runs on, and deleting it would race the
 * engine's own registration. When it is present the reading says so, because a
 * user who enabled this home's task needs to know a second task already runs the
 * same command.
 */

import {
  createAutostartIdentity,
  readAutostartStatus,
  registerAutostart,
  removeAutostart,
  type AutostartDeps,
  type AutostartIdentity,
  type AutostartRunner,
  type AutostartStatus,
} from "@haruyuki/core/supervision";
import type { AutostartActions, AutostartReading } from "@haruyuki/ui";

/** The one platform with an implementation; anything else is unsupported. */
const WINDOWS_PLATFORM = "win32";

/**
 * The engine entry the launcher should start, or why the shell cannot name one.
 *
 * The entry is resolved when a registration actually happens rather than when
 * the port is built: the engine setting can change between two attempts, and a
 * launcher must point at the build this shell would run now.
 */
export type AutostartEngineEntry =
  | { readonly ok: true; readonly bundlePath: string }
  | { readonly ok: false; readonly detail: string };

/** What this module needs from the composition root. */
export interface AutostartHostDeps {
  /** Injected `schtasks` runner. Tests supply a fake; only wiring spawns. */
  readonly runner: AutostartRunner;
  /** Writes the encoded launcher; the wiring creates its parent directory. */
  readonly writeLauncher: (path: string, bytes: Uint8Array) => void;
  /**
   * The engine home currently served, read on every call.
   *
   * Asynchronous because the shell's own read waits for the persisted home
   * choice to load; a captured value would answer with the default home while
   * the user's chosen home was still loading.
   */
  readonly homeOf: () => Promise<string>;
  /** Injected so a test can pose as another platform without running there. */
  readonly platform: NodeJS.Platform;
  /** The shell's own data directory: launchers live under it, not in home. */
  readonly userDataDir: string;
  /** Resolves junctions and short names; production passes `realpathSync`. */
  readonly resolveRealPath: (path: string) => string;
  /** The Electron-compatible executable the launcher runs in Node mode. */
  readonly electronExecutable: string;
  /** Resolves the engine entry a new launcher should start. */
  readonly engineEntryOf: () => Promise<AutostartEngineEntry>;
  /** One explicit confirmation before a state-changing write. */
  readonly confirm: (question: string) => Promise<boolean>;
}

/** The sentence appended when the engine's own fixed-name task is present. */
const FIXED_NAME_NOTE =
  'The engine registered its own fixed-name task "Haruyuki Schedule Tick" for this machine. This shell only reads it, never removes it: it is the engine\'s registration, not a per-home one.';

/** The sentence a dismissed confirmation leaves behind. */
const CANCELLED_NOTE = "Nothing was changed because the confirmation was dismissed.";

/**
 * Bind the core autostart plan to this shell's ports.
 *
 * @param deps the injected machine boundary and the shell's current facts
 * @returns the read-and-set pair the settings section drives
 */
export function createAutostartHost(deps: AutostartHostDeps): AutostartActions {
  const plan: AutostartDeps = { run: deps.runner, writeLauncher: deps.writeLauncher };

  /** The core identity for one home, or the plan's own refusal sentence. */
  function identityFor(home: string): AutostartIdentity | string {
    try {
      return createAutostartIdentity({
        home,
        userDataDir: deps.userDataDir,
        resolveRealPath: deps.resolveRealPath,
      });
    } catch (error) {
      return messageOf(error);
    }
  }

  /** The current identity, plus any note the machine state needs. */
  async function currentIdentity(): Promise<
    | { readonly kind: "unsupported"; readonly reading: AutostartReading }
    | { readonly kind: "no-home"; readonly reading: AutostartReading }
    | { readonly kind: "ready"; readonly identity: AutostartIdentity }
    | { readonly kind: "unusable"; readonly home: string; readonly detail: string }
  > {
    if (deps.platform !== WINDOWS_PLATFORM) {
      return { kind: "unsupported", reading: unsupported(deps.platform) };
    }

    const home = (await deps.homeOf()).trim();

    if (home.length === 0) return { kind: "no-home", reading: noHome() };

    const identity = identityFor(home);

    return typeof identity === "string"
      ? { kind: "unusable", home, detail: identity }
      : { kind: "ready", identity };
  }

  /** Read one home's state; `enabled` comes only from the plan's read-back. */
  async function readState(): Promise<AutostartReading> {
    const current = await currentIdentity();

    if (current.kind === "unsupported" || current.kind === "no-home") return current.reading;
    if (current.kind === "unusable") return view(current.home, false, current.detail);

    const status = await readAutostartStatus(plan, current.identity);

    return statusView(current.identity, status);
  }

  /** Change one home's registration, then report the state the machine holds. */
  async function setState(enabled: boolean): Promise<AutostartReading> {
    const current = await currentIdentity();

    if (current.kind === "unsupported" || current.kind === "no-home") return current.reading;
    if (current.kind === "unusable") return view(current.home, false, current.detail);

    return enabled ? enable(current.identity) : disable(current.identity);
  }

  /**
   * Register one home, after proving the write is both wanted and possible.
   *
   * The order is the rule: read first (an unreadable task is refused before
   * anything is written), resolve the entry second (a missing engine would leave
   * a launcher that starts nothing), confirm third (a dismissed dialog leaves the
   * machine untouched), and only then write the launcher and create the task.
   */
  async function enable(identity: AutostartIdentity): Promise<AutostartReading> {
    const current = await readAutostartStatus(plan, identity);

    if (current.state === "registered") {
      return view(
        identity.home,
        true,
        joinReasons(definitionOf(current), noteFor(current)),
        current.state,
      );
    }

    if (current.state === "unknown") {
      return view(
        identity.home,
        false,
        joinReasons(current.detail, noteFor(current)),
        current.state,
      );
    }

    const entry = await deps.engineEntryOf();

    if (!entry.ok) return view(identity.home, false, entry.detail, current.state);

    if (!(await confirmFor(identity, true))) return cancelled(identity.home, current);

    const result = await registerAutostart(plan, identity, {
      home: identity.home,
      electronExecutable: deps.electronExecutable,
      engineEntry: entry.bundlePath,
    });

    return view(
      identity.home,
      isRegistered(result.status),
      joinReasons(result.detail, definitionOf(result.status), noteFor(result.status)),
      result.status?.state,
    );
  }

  /** Remove this home's task; the plan refuses when the task is not proven ours. */
  async function disable(identity: AutostartIdentity): Promise<AutostartReading> {
    const current = await readAutostartStatus(plan, identity);

    if (current.state === "absent") {
      return view(identity.home, false, noteFor(current), current.state);
    }

    // `stale` and `unknown` are refusals, and discovery is enough to answer:
    // running the plan's delete path would only re-read what is already known.
    if (current.state !== "registered") {
      return view(
        identity.home,
        false,
        joinReasons(current.detail, noteFor(current)),
        current.state,
      );
    }

    if (!(await confirmFor(identity, false))) return cancelled(identity.home, current);

    const result = await removeAutostart(plan, identity);

    return view(
      identity.home,
      isRegistered(result.status ?? null),
      joinReasons(
        result.detail,
        definitionOf(result.status ?? null),
        noteFor(result.status ?? null),
      ),
      (result.status ?? null)?.state,
    );
  }

  /** The one confirmation a state-changing write needs, in the host's words. */
  async function confirmFor(identity: AutostartIdentity, enabled: boolean): Promise<boolean> {
    const action = enabled ? "Register" : "Remove";
    const question = `${action} the Windows scheduled task "${identity.taskName}" for the engine home "${identity.home}"? It runs the engine's schedule tick every minute while you are signed in, as your Windows account.`;

    try {
      return await deps.confirm(question);
    } catch {
      // A confirmation that could not be asked is not a yes. The write is
      // skipped and the answer says nothing changed, exactly like a dismissal.
      return false;
    }
  }

  return {
    readAutostartState: () => readState(),
    setAutostart: (enabled) => setState(enabled),
  };
}

// ── Views ──────────────────────────────────────────────────────────

/** Build a supported answer, with the reason only when there is one. */
function view(
  home: string,
  enabled: boolean,
  reason?: string,
  state?: AutostartReading["state"],
): AutostartReading {
  const detail = (reason ?? "").trim();

  return {
    enabled,
    home,
    supported: true,
    ...(state === undefined ? {} : { state }),
    ...(detail.length === 0 ? {} : { reason: detail }),
  };
}

/** No implementation on this platform; nothing was read, written or removed. */
function unsupported(platform: NodeJS.Platform): AutostartReading {
  return {
    enabled: false,
    home: "",
    supported: false,
    reason: `Autostart is only implemented on Windows; this shell is running on "${platform}", so it registered no login item and removed none.`,
  };
}

/** No home to talk about; the platform could do it, there is just nothing open. */
function noHome(): AutostartReading {
  return {
    enabled: false,
    home: "",
    supported: true,
    reason:
      "No engine home is open, so there is no autostart entry to read or change. Open an engine home and try again.",
  };
}

/** The machine holds the state the reader left it in, because they dismissed. */
function cancelled(home: string, status: AutostartStatus): AutostartReading {
  return view(
    home,
    status.state === "registered",
    joinReasons(CANCELLED_NOTE, definitionOf(status), noteFor(status)),
    status.state,
  );
}

/** Turn a read-back into the settings answer, keeping the plan's detail verbatim. */
function statusView(identity: AutostartIdentity, status: AutostartStatus): AutostartReading {
  if (status.state === "registered") {
    return view(
      identity.home,
      true,
      joinReasons(definitionOf(status), noteFor(status)),
      status.state,
    );
  }

  // `absent` is the ordinary off answer; `stale` and `unknown` carry the plan's
  // explanation of what it saw and why it will not touch it. A `stale` task is a
  // definition the plan could read, so it names that too; a failed query read no
  // definition at all and states none.
  return view(
    identity.home,
    false,
    joinReasons(status.detail, definitionOf(status), noteFor(status)),
    status.state,
  );
}

/**
 * The definition the plan read, in the plan's own sentence.
 *
 * A task the plan could not read has no definition to state, so this returns `""`
 * rather than inventing a default the machine never reported.
 */
function definitionOf(status: AutostartStatus | null): string {
  return status?.registration?.summary ?? "";
}

/** The fixed-name observation, when there is one to explain. */
function noteFor(status: AutostartStatus | null): string {
  return status !== null && status.fixedNameTask === "present" ? FIXED_NAME_NOTE : "";
}

/** Join the non-empty sentences of one answer. */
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
