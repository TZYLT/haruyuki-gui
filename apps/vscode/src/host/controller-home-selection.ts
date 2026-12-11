/**
 * The engine-home cursor and the one confirmed move between two homes.
 *
 * Every start reads a home, and the settings page can ask the shell to adopt a
 * different one. Adoption is a trial: stop the child that serves the old home,
 * start one in the candidate, persist the choice, and only then call it adopted;
 * any refusal rolls the previous home and child back. This module owns that
 * sequence and the facts it turns on -- the chosen home, the trial home, the
 * cached read of the persisted choice and the in-flight start -- so the
 * composition root only has to say what the sequence may do to the rest of the
 * assembly.
 *
 * It starts nothing and answers nothing the assembly has not handed it: the
 * start path, the discovery, the child and the four notifications are all
 * ports. Moving this sequence here is a move, not a new policy.
 */

import { isAbsolute } from "node:path";

import { decideHomeSelection, type HomeDiscovery } from "@haruyuki/core/engine";

import type { HomeSelectionOutcome } from "./controller-contract.js";
import type { HomeSettingsPort } from "./home-settings.js";
import type { ShellLog } from "./log.js";
import type { HomeTakeoverFlow } from "./takeover-home.js";

/**
 * The two facts about the child's start that the move sequence shares with the
 * assembly.
 *
 * Both live in the composition root, because the start path owns them; the move
 * sequence reads and writes them through these four calls rather than keeping a
 * second copy that could disagree.
 */
export interface HomeSelectionRuntime {
  started(): boolean;
  setStarted(value: boolean): void;
  starting(): Promise<void> | null;
  setStarting(value: Promise<void> | null): void;
}

/** What the move sequence needs from the assembly. */
export interface HomeSelectionDeps {
  /** The diagnostic sink every refusal is reported to. */
  readonly log: ShellLog;
  /** The store a confirmed choice is written to; absent means not configured. */
  readonly store: HomeSettingsPort | undefined;
  /** The default home the current storage root implies. */
  readonly defaultHome: string;
  /** The read-only discovery behind the settings page and the trial. */
  readonly inspectHomes: (picked?: string) => Promise<HomeDiscovery>;
  /** One start attempt in the given home; `false` is a refusal, not a throw. */
  readonly startOnce: (home: string) => Promise<boolean>;
  /** Stop the child that serves the old home. */
  readonly stopCore: () => Promise<void>;
  /** Whether teardown has run; asked after every `await` in the sequence. */
  readonly isClosed: () => boolean;
  /** Record that a start was attempted, so a later entry joins it. */
  readonly markStartAttempted: () => void;
  /** The last reported failure detail, for a refused trial. */
  readonly statusDetail: () => string | undefined;
  /** Drop the conversation tabs opened against the previous home. */
  readonly closeConversationPage: () => void;
  /** Drop the chat handles bound to the previous child. */
  readonly resetChats: () => void;
  /** Fail every command still waiting on the previous child. */
  readonly abandonPendingCommands: () => void;
  /** Drop the settings subject captured in the previous home. */
  readonly resetSettingsSubject: () => void;
  readonly notifyWorkspace: () => void;
  readonly notifySettings: () => void;
  /** The start facts the composition root owns. */
  readonly runtime: HomeSelectionRuntime;
  /**
   * The confirmed takeover of a home another process holds.
   *
   * Absent when the shell has no conflict question to ask: a build without the
   * dialog cannot offer a takeover, and saying so is better than reaching for a
   * process on the user's behalf.
   */
  readonly takeover?: Pick<HomeTakeoverFlow, "request">;
}

/** Why a confirmed takeover of a held home did not end in a started child. */
export type HomeTakeoverRefusal =
  | "closed"
  | "busy"
  | "not-configured"
  | "not-current"
  | "cancelled"
  | "choose-directory"
  | "no-holder"
  | "refused"
  | "kill-failed"
  | "start-failed";

/** What confirming a takeover of a held home did. */
export type HomeTakeoverResult =
  | {
      readonly kind: "started";
      /** The home the new child serves: the one the takeover freed. */
      readonly home: string;
      /** The engine process the takeover stopped, when it named one. */
      readonly enginePid: number | null;
      /** Whether the claim read before the takeover was stale. */
      readonly staleRecovery: boolean;
    }
  | {
      readonly kind: "kept";
      readonly reason: HomeTakeoverRefusal;
      /** The home still active after the attempt. */
      readonly home: string;
      /** The refusal sentence from the takeover flow or the start path. */
      readonly detail?: string;
      /** The takeover flow's stable refusal code, when it produced one. */
      readonly code?: string;
    };

/** The home verbs the composition root exposes. */
export interface HomeSelection {
  /** The home the next start should read, after any confirmed adoption. */
  path(): string;
  /** The home the child actually serves: the trial before adoption. */
  served(): string;
  /** The home the drafts and their first-tier bank were opened in. */
  initial(): string;
  /** Whether a trial or rollback currently owns the child. */
  transitioning(): boolean;
  /** Whether the assembly should treat the home as having no live core. */
  unavailable(): boolean;
  /** Read the persisted choice once; every later call joins the same read. */
  ensureLoaded(): Promise<void>;
  /** The read-only discovery the settings page asks for. */
  inspect(pickedHome?: string): Promise<HomeDiscovery>;
  /** Adopt one confirmed home, or keep the current one. */
  select(home: string): Promise<HomeSelectionOutcome>;
  /**
   * Confirm and perform a takeover of the home another process holds, then start
   * there.
   *
   * Only the home this cursor would serve is a candidate: a takeover frees the
   * directory the next start was going to read, and applying it to any other path
   * would stop a process for a home this window is not about to use.
   */
  takeOver(home: string): Promise<HomeTakeoverResult>;
  /** The start facts shared with the start path. */
  readonly runtime: HomeSelectionRuntime;
}

/**
 * Build the home cursor over the assembly's ports.
 *
 * @param deps what the sequence may read and what it may do to the assembly
 * @returns the cursor, its two read-only queries and the confirmed move
 */
export function createHomeSelection(deps: HomeSelectionDeps): HomeSelection {
  const { log } = deps;

  let activeHome = deps.defaultHome;
  let initialHome = deps.defaultHome;

  /** The home a trial is probing, before adoption and while status reports it. */
  let trialHome: string | null = null;
  /** Whether a home selection owns the core through trial and rollback. */
  let transitioning = false;
  /** Serializes confirmed selections even after the settings panel is replaced. */
  let selecting = false;
  /** A rollback that could not restart the previous child leaves no scope to bind. */
  let withoutLiveCore = false;
  /** Serializes confirmed takeovers; a second request is answered as busy. */
  let takeoverInFlight = false;

  /** One persisted-choice read per activation; cached even on failure. */
  let load: Promise<void> | null = null;

  /** The home the running child actually serves: the trial before adoption. */
  const served = (): string => trialHome ?? activeHome;

  /** Read and validate the persisted choice. Nothing is written here. */
  async function readChoice(): Promise<void> {
    const store = deps.store;

    if (store === undefined) return;

    let stored: string | undefined;

    try {
      stored = await store.read();
    } catch (error) {
      // The default is still a usable home, so the start proceeds. The log line
      // is what tells a user why their saved choice was not honoured.
      log.failure("HOST_HOME_READ_FAILED", error);

      return;
    }

    if (stored === undefined) return;

    // A relative path would be resolved against two different working
    // directories by the host and the child. Ignoring it here keeps the default
    // reproducible; the setting itself is left untouched for the user to fix.
    if (!isAbsolute(stored)) {
      log.event("HOST_HOME_SETTING_IGNORED", {});

      return;
    }

    activeHome = stored;
  }

  /** @returns a promise that settles once the persisted choice was read */
  function ensureLoaded(): Promise<void> {
    load ??= readChoice().then(() => {
      initialHome = activeHome;
    });

    return load;
  }

  /** Write the default as empty, since its storage root can move. */
  async function persist(home: string): Promise<void> {
    const store = deps.store;

    if (store === undefined) {
      throw new Error("no persisted home store is wired");
    }

    await store.write(home === deps.defaultHome ? "" : home);
  }

  /** @returns the discovery view, with the same validation the start path uses */
  async function inspect(pickedHome?: string): Promise<HomeDiscovery> {
    await ensureLoaded();

    const picked = typeof pickedHome === "string" ? pickedHome.trim() : "";

    if (picked !== "" && !isAbsolute(picked)) {
      throw new TypeError(`a picked home must be absolute: ${picked}`);
    }

    // Read-only by construction: the discovery probes directories and returns
    // a view. No child is started and no setting is written here.
    return deps.inspectHomes(picked === "" ? undefined : picked);
  }

  /** The confirmed move: trial, adoption or rollback. */
  async function select(home: string): Promise<HomeSelectionOutcome> {
    if (deps.isClosed()) {
      return { kind: "kept", reason: "closed", home: activeHome };
    }

    if (selecting) {
      return { kind: "kept", reason: "busy", home: activeHome };
    }

    selecting = true;

    try {
      // Answer with the home the shell would start in, not the cell default.
      await ensureLoaded();

      const candidate = typeof home === "string" ? home.trim() : "";

      // A dismissed picker answers nothing; the entry simply does not call this
      // method. An empty string is kept as the same no-op so a caller that does
      // call it cannot accidentally adopt the process's working directory.
      if (candidate === "") {
        return { kind: "kept", reason: "cancelled", home: activeHome };
      }

      if (!isAbsolute(candidate)) {
        return { kind: "kept", reason: "not-offered", home: activeHome };
      }

      if (deps.store === undefined) {
        return { kind: "kept", reason: "not-configured", home: activeHome };
      }

      // A start already running is the current selection's start. Let it settle
      // before deciding whether the old child has to be stopped.
      const pending = deps.runtime.starting();

      if (pending !== null) {
        try {
          await pending;
        } catch {
          // The start path reports its own refusal; this call only waits for it.
        }
      }

      if (deps.isClosed()) {
        return { kind: "kept", reason: "closed", home: activeHome };
      }

      const discovery = await deps.inspectHomes(candidate);
      const decision = decideHomeSelection(discovery, { kind: "confirm", path: candidate });

      if (deps.isClosed()) {
        return { kind: "kept", reason: "closed", home: activeHome };
      }

      if (decision.kind !== "adopted") {
        return {
          kind: "kept",
          reason: decision.kind === "refused" ? decision.refusal : "cancelled",
          home: activeHome,
        };
      }

      const target = decision.selection.path;
      const previous = activeHome;
      const hadChild = deps.runtime.started();

      transitioning = true;
      deps.notifyWorkspace();
      deps.notifySettings();

      try {
        deps.markStartAttempted();

        if (hadChild) {
          try {
            await deps.stopCore();
          } catch (error) {
            // The old child may still be alive. Its home is different from the
            // candidate's, so the trial start is still safe, but the failure is
            // kept rather than hidden.
            log.failure("HOST_HOME_STOP_FAILED", error);
          }

          deps.runtime.setStarted(false);

          // A new child resolves its own conversation. Drop the old pair's chat
          // and any receipt that was waiting on the old command channel.
          deps.resetChats();
          deps.abandonPendingCommands();
        }

        if (deps.isClosed()) {
          activeHome = previous;

          return { kind: "kept", reason: "closed", home: activeHome };
        }

        // Old-home tabs must be gone before candidate frames; settings stays.
        deps.closeConversationPage();

        let candidateStarted = false;

        trialHome = target;

        const trial = deps.startOnce(target).then((started) => {
          candidateStarted = started;
          deps.runtime.setStarted(started);

          if (started) withoutLiveCore = false;
        });

        deps.runtime.setStarting(trial);

        try {
          await trial;
        } catch (error) {
          // `startOnce` answers refusals as `false`; a throw here would be a bug
          // above it, and the trial still has to restore the previous selection.
          log.failure("HOST_HOME_START_FAILED", error);
          deps.runtime.setStarted(false);
        } finally {
          deps.runtime.setStarting(null);
          trialHome = null;
        }

        if (!candidateStarted) {
          const detail = deps.statusDetail();

          activeHome = previous;

          // Put the engine back where it was: the user tried another home, and a
          // failed trial must not leave them without the sessions they had.
          if (hadChild && !deps.isClosed()) {
            try {
              deps.runtime.setStarted(await deps.startOnce(previous));
            } catch (error) {
              log.failure("HOST_HOME_RESTORE_FAILED", error);
              deps.runtime.setStarted(false);
              withoutLiveCore = true;
            }

            if (!deps.runtime.started()) log.event("HOST_HOME_RESTORE_FAILED", {});
            else withoutLiveCore = false;
          }

          return {
            kind: "kept",
            reason: "start-failed",
            home: activeHome,
            ...(detail === undefined ? {} : { detail }),
          };
        }

        activeHome = target;

        // The old panels were opened against the previous home's agent ids; the
        // settings subject was captured in that home and is dropped with them.
        deps.resetSettingsSubject();
        deps.resetChats();

        // A close that landed while the trial child was booting must not let this
        // method write a setting into a shell that is already going away.
        if (deps.isClosed()) {
          try {
            await deps.stopCore();
          } catch (error) {
            log.failure("HOST_HOME_STOP_FAILED", error);
          }

          deps.runtime.setStarted(false);
          activeHome = previous;

          return { kind: "kept", reason: "closed", home: activeHome };
        }

        try {
          // Persistence is part of the decision, not a formality: a home the next
          // activation will not read is not adopted, even though this child is
          // already running in it.
          await persist(target);
        } catch (error) {
          log.failure("HOST_HOME_SAVE_FAILED", error);

          try {
            await deps.stopCore();
          } catch (stopError) {
            log.failure("HOST_HOME_STOP_FAILED", stopError);
          }

          deps.runtime.setStarted(false);
          activeHome = previous;

          // Best effort: the failed write may have left the previous value
          // untouched, or may have written nothing at all. Writing it back is the
          // only restoration this process can attempt.
          try {
            await persist(previous);
          } catch (restoreError) {
            log.failure("HOST_HOME_SAVE_RESTORE_FAILED", restoreError);
          }

          if (hadChild && !deps.isClosed()) {
            try {
              deps.runtime.setStarted(await deps.startOnce(previous));
            } catch (restoreError) {
              log.failure("HOST_HOME_RESTORE_FAILED", restoreError);
              deps.runtime.setStarted(false);
              withoutLiveCore = true;
            }

            if (deps.runtime.started()) withoutLiveCore = false;
          }

          return { kind: "kept", reason: "save-failed", home: activeHome };
        }

        return { kind: "adopted", home: activeHome };
      } finally {
        transitioning = false;

        if (!deps.isClosed()) {
          deps.notifySettings();
          deps.notifyWorkspace();
        }
      }
    } finally {
      selecting = false;
    }
  }

  /**
   * The confirmed takeover: free the held home, then start in it.
   *
   * The question, the second confirmation and the evidence-gated stop are the
   * takeover flow's; this sequence owns only what happens around them -- waiting
   * for an in-flight start, refusing a home this cursor is not about to serve,
   * and bringing the start facts back in line with the child that now runs.
   */
  async function takeOver(home: string): Promise<HomeTakeoverResult> {
    if (deps.isClosed()) {
      return { kind: "kept", reason: "closed", home: activeHome };
    }

    const flow = deps.takeover;

    if (flow === undefined) {
      return { kind: "kept", reason: "not-configured", home: activeHome };
    }

    if (takeoverInFlight) {
      return { kind: "kept", reason: "busy", home: activeHome };
    }

    await ensureLoaded();

    const candidate = typeof home === "string" ? home.trim() : "";

    // A takeover only ever frees the home the next start will read. Asking about
    // any other path would stop a process for a directory this window is not
    // about to use, so the caller is told to adopt that home first.
    if (candidate === "" || !isAbsolute(candidate) || candidate !== served()) {
      return { kind: "kept", reason: "not-current", home: activeHome };
    }

    takeoverInFlight = true;

    try {
      // A start already running is about to read this home; let it settle so the
      // takeover does not stop a child this process is in the middle of using.
      const pending = deps.runtime.starting();

      if (pending !== null) {
        try {
          await pending;
        } catch {
          // The start path reports its own refusal; this call only waits for it.
        }
      }

      if (deps.isClosed()) {
        return { kind: "kept", reason: "closed", home: activeHome };
      }

      const outcome = await flow.request(candidate);

      switch (outcome.outcome) {
        case "cancelled":
          return { kind: "kept", reason: "cancelled", home: activeHome };
        case "choose-directory":
          return { kind: "kept", reason: "choose-directory", home: activeHome };
        case "no-holder":
          return { kind: "kept", reason: "no-holder", home: activeHome };
        case "unavailable":
          return {
            kind: "kept",
            reason: "refused",
            home: activeHome,
            detail: outcome.detail,
            code: outcome.code,
          };
        case "refused":
          return {
            kind: "kept",
            reason: "refused",
            home: activeHome,
            detail: outcome.detail,
            code: outcome.code,
          };
        case "kill-failed":
          return {
            kind: "kept",
            reason: "kill-failed",
            home: activeHome,
            detail: outcome.detail,
            code: "kill-failed",
          };
        case "taken-over":
        case "already-gone":
          break;
      }

      if (deps.isClosed()) {
        return { kind: "kept", reason: "closed", home: activeHome };
      }

      deps.markStartAttempted();
      transitioning = true;
      deps.notifyWorkspace();
      deps.notifySettings();

      let started = false;

      try {
        const trial = deps.startOnce(candidate).then((value) => {
          started = value;
          deps.runtime.setStarted(value);
        });

        deps.runtime.setStarting(trial);

        try {
          await trial;
        } catch (error) {
          // `startOnce` answers refusals as `false`; a throw here is a bug above
          // it, and the start facts still have to say no child is running.
          log.failure("HOST_HOME_START_FAILED", error);
          deps.runtime.setStarted(false);
        } finally {
          deps.runtime.setStarting(null);
        }
      } finally {
        transitioning = false;

        if (!deps.isClosed()) {
          deps.notifySettings();
          deps.notifyWorkspace();
        }
      }

      if (!started) {
        const detail = deps.statusDetail();

        return {
          kind: "kept",
          reason: "start-failed",
          home: activeHome,
          ...(detail === undefined ? {} : { detail }),
        };
      }

      withoutLiveCore = false;

      return {
        kind: "started",
        home: candidate,
        enginePid: outcome.enginePid,
        staleRecovery: outcome.staleRecovery,
      };
    } finally {
      takeoverInFlight = false;
    }
  }

  return {
    path: () => activeHome,
    served,
    initial: () => initialHome,
    transitioning: () => transitioning,
    unavailable: () => transitioning || withoutLiveCore,
    ensureLoaded,
    inspect,
    select,
    takeOver,
    runtime: deps.runtime,
  };
}
