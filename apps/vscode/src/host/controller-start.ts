/**
 * The start leg: which engine to run, where to run it, and the actions offered
 * when either answer is refused.
 *
 * The composition root owns construction; this module owns the decisions a
 * start turns on. A refusal is reported through the same two sinks the rest of
 * the assembly uses -- the status bar and the panel message -- so a page that
 * says "not connected" also says why.
 *
 * Nothing here creates a process. `startCore` forks the child the composition
 * root was given, and the two gates it passes are the caller's lifecycle
 * answer: a start may not outlive the activation it began in, before or after
 * the fork.
 *
 * Panel actions that drive a start are here too, because they do nothing but
 * answer the questions above -- retry, accept the untested version, consent to
 * the home directory, or pick one. Actions the entry owns are handed back.
 */

import { isAbsolute } from "node:path";

import {
  discoverHomes,
  inspectEngineHome,
  resolveTuiHomeDir,
  type HomeDiscovery,
} from "@haruyuki/core/engine";

import { TESTED_ENGINE_VERSION } from "../shared/version.js";
import type { EngineSource } from "../core/ipc.js";
import type {
  ControllerOptions,
  FoundEngine,
  HomeSelectionOutcome,
  HomeTakeoverResult,
} from "./controller-contract.js";
import type { ConversationFeed } from "./conversation-feed.js";
import type { CoreHost, CoreHostInit } from "./core-host.js";
import { failureKindFor, missingEntriesOf, searchedPathsOf } from "./engine-failure.js";
import { resolveEngine, type EngineResolution } from "./engine-source.js";
import type { VSCodeHostCapabilities, VSCodeHostPaths } from "./host-port.js";
import type { ShellLog } from "./log.js";
import type { ReportedFailure, StatusMessage } from "./panel-messages.js";
import type { StatusDetails } from "./status.js";
import { resolveWorkspaceCwd, type WorkspaceResolution } from "./workspace.js";

/** What the start leg needs from the assembly, all of it owned there. */
export interface ControllerStartDeps {
  /** The injected shell answers, as the entry handed them in. */
  readonly options: ControllerOptions;
  /** The child this assembly starts and stops. */
  readonly core: CoreHost;
  /** The conversation feed, asked once per ready child. */
  readonly conversation: Pick<ConversationFeed, "resolve">;
  /** The four roots the child reads. `userData` is the default home. */
  readonly paths: VSCodeHostPaths;
  /** The active engine home; asked at each start, never captured. */
  readonly home: () => string;
  /** The environment the user's terminal runtime would see. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `os.homedir()`, the last input of the standard-home rule. */
  readonly osHomeDir: string;
  /** The host's own capability table, carried into the child. */
  readonly capabilities: VSCodeHostCapabilities;
  /** The diagnostic sink. */
  readonly log: ShellLog;
  /** Whether teardown has run, asked on each side of a fork. */
  readonly isClosed: () => boolean;
  /**
   * The one monotonic settings generation, issued immediately before each
   * actual child start.
   *
   * Called here rather than on `ready`: a home trial, a rollback and a retry
   * all fork a child, and each one must receive a number no earlier child used.
   */
  readonly nextGeneration: () => number;
  /** Tell every open page's document. */
  readonly postStatus: (message: StatusMessage) => void;
  /** The last status any panel was told, re-posted when a picker is dismissed. */
  readonly lastStatus: () => StatusMessage | null;
  /**
   * Classify the claim of the home a start is about to use, before it is used.
   *
   * A start that replaces a stale claim is a recovery rather than an ordinary
   * start, and only a read taken before the start can say which it was. Absent
   * when this build has no takeover flow; a rejection is logged here and never
   * refuses the start.
   */
  readonly noteStart?: (home: string) => Promise<void>;
  /**
   * The confirmed takeover of a home another window holds.
   *
   * The takeover flow asks its own question and the evidence-gated stop is the
   * core's, so this port is the cursor's verb rather than a copy of either: it
   * waits for an in-flight start, refuses a home this window would not serve, and
   * starts the child after the claim is freed. Absent when this build has no
   * home cursor, and then the answer reports itself unanswered.
   */
  readonly takeOverHome?: (home: string) => Promise<HomeTakeoverResult>;
  /**
   * Adopt a home the user picked, trial first.
   *
   * The cursor owns the sequence -- inspect, trial start, persist or roll back --
   * so the fault page's "use another directory" is this one call and not a second
   * copy of that order.
   */
  readonly selectHome?: (home: string) => Promise<HomeSelectionOutcome>;
}

/** The entry points the assembly uses. */
export interface ControllerStart {
  /**
   * Resolve, then start: joins a start that is already running.
   *
   * @param home start in this home instead of the active one, for a trial start
   *   before the choice is persisted
   * @returns whether a child reached `ready`
   */
  startOnce(home?: string): Promise<boolean>;
  /** Handle one action the panel sent, when this module is the one that moves it. */
  handleAction(action: string): void;
  /** Inspect the active home and its candidates. Starts nothing, writes nothing. */
  inspectHomes(pickedHome?: string): Promise<HomeDiscovery>;
}

/**
 * Build the start leg.
 *
 * @param deps the assembly's collaborators
 * @returns the start and the action path over it
 */
export function createControllerStart(deps: ControllerStartDeps): ControllerStart {
  const { options, log } = deps;

  /** The engine whose version check the user overrode, kept for the answer. */
  let untested: FoundEngine | null = null;

  /** Set once the user agreed to work in the home directory without a folder. */
  let confirmedHomeDir = false;

  /**
   * Tell the status bar and the panel the same fact.
   *
   * Written together because a state only one of them learned is a user who sees
   * "starting" forever after a refusal.
   *
   * The phase word is the status bar's own `StatusState`, handed back by the
   * status bar after it renders it, so the two surfaces cannot spell one state
   * two ways. The `failure` here reaches the log and the tooltip details; the
   * panel's own message family carries the phase alone, which is why the sentence
   * a user reads is the one the status item shows rather than a field on the wire.
   *
   * @param state the status-bar word, which is also the phase word on the wire
   * @param failure the failure to record, when the state is a refusal
   * @param details the engine facts the tooltip reports, when there are any
   */
  function report(
    state: "starting" | "failed" | "connected",
    failure?: ReportedFailure,
    details?: StatusDetails,
  ): void {
    options.status.set(state, details);

    if (failure !== undefined) {
      log.event("HOST_START_REFUSED", { kind: failure.kind });

      // Still written whole: a pasted log has to contain the sentence even when
      // the panel is not open, and this line is what a bug report quotes.
      log.write(failure.detail);
    }

    // The failure travels with the phase, which is the whole point of the added
    // members: the panel renders the facts, and a panel that shows nothing is
    // now a rendering bug rather than a missing field.
    deps.postStatus({
      kind: "status",
      phase: options.status.state,
      ...(failure === undefined ? {} : { failure }),
    });
  }

  /**
   * Resolve the engine, reporting the case where there is none.
   *
   * @returns the accepted engine, or `null` once the refusal was reported
   */
  async function pickEngine(): Promise<FoundEngine | null> {
    // Read here as well as inside the resolver: the resolver owns the walk, but
    // this is the rung the page has to name, and asking a second time is cheaper
    // than making the resolver return its inputs alongside its verdict.
    const configured = await readEngineSetting();

    let resolved: EngineResolution;

    try {
      resolved = await resolveEngine({
        settings: options.settings,
        ...(options.pathEnv === undefined ? {} : { pathEnv: options.pathEnv }),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);

      report("failed", {
        kind: "missing-engine",
        detail,
        // A throw carries no resolution, so nothing was inspected.
        ...searchedPathsOf(configured, undefined),
      });

      return null;
    }

    if (!resolved.ok) {
      report("failed", {
        kind: failureKindFor(resolved.reason),
        detail: resolved.detail ?? `the engine could not be found (${resolved.reason})`,
        // Only the directories worth a user's attention. The raw `PATH` is
        // deliberately absent; see the helper for why.
        ...searchedPathsOf(configured, resolved.inspected),
        // What a folder has to hold and does not. The resolver reports it in a
        // sentence; the page needs the entries, because that is a repair list.
        ...missingEntriesOf(resolved.detail),
      });

      return null;
    }

    if (!resolved.tested) {
      // Not a refusal to run, a refusal to run without being told: this build was
      // measured against one engine version, and connecting to another is the
      // user's call. The sentence names both versions so the page can say which.
      untested = resolved;
      log.event("HOST_ENGINE_UNTESTED", { version: resolved.version });
      report("failed", {
        kind: "untested-engine",
        detail: `the engine reports version ${resolved.version}, and this build was tested against ${resolved.expectedVersion}`,
        // Both versions as data: a page that showed only the sentence would be
        // showing English under a translated heading, and the pair is the one
        // fact the decision turns on.
        expectedVersion: resolved.expectedVersion,
        actualVersion: resolved.version,
        candidateDir: resolved.source.dir,
      });

      return null;
    }

    untested = null;

    return resolved;
  }

  /**
   * Resolve the working directory, reporting the case where there is none.
   *
   * @returns the directory, or `null` once the requirement was reported
   */
  function pickWorkspace(): string | null {
    const workspace: WorkspaceResolution = resolveWorkspaceCwd({
      folders: typeof options.folders === "function" ? options.folders() : options.folders,
      ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
      confirmedHomeDir,
    });

    if (workspace.ok) return workspace.cwd;

    // A missing folder is not consent to run in the user's home directory, so the
    // refusal is reported and the degradation waits for an explicit answer. The
    // offered directory travels as data because the page shows it *before* the
    // user agrees, and the answer is about that exact path.
    report("failed", {
      kind: "no-workspace",
      detail: workspace.detail,
      homeDir: workspace.homeDir,
    });

    return null;
  }

  /**
   * Start the child, with the panel already in place to receive it.
   *
   * The forwarder was installed by the panel's link, before this is ever called;
   * see the composition root's file comment for why that order is the point of
   * the assembly.
   *
   * @param engine the accepted engine
   * @param cwd the working directory the child and its engine run in
   * @param origin where the engine was found, for the status tooltip
   * @param home the engine home this child should use
   * @returns whether the child reached `ready`
   */
  async function startCore(
    engine: EngineSource,
    cwd: string,
    origin: string,
    home: string,
  ): Promise<boolean> {
    // The one gate a fork passes through, guarded rather than each caller: the
    // engine search reads a setting, so every path here has an await before it,
    // and a window that closes during one of them used to leave a start in
    // flight that forked a child into a torn-down activation. Teardown is the
    // end of an activation, so nothing may start a process after it.
    if (deps.isClosed()) {
      log.event("HOST_START_AFTER_CLOSE", {});

      return false;
    }

    // The claim is read before the start because the start replaces it: a stale
    // one is a recovery the reader should hear about once, and a live one is a
    // refusal the start is about to report. A read that fails is the reader's
    // dashboard, not the start's: the fork still runs.
    if (deps.noteStart !== undefined) {
      try {
        await deps.noteStart(home);
      } catch (error) {
        log.failure("HOST_START_RECOVERY_FAILED", error);
      }
    }

    const init: CoreHostInit = {
      // Only the engine home moves: logs, cache and the token directory stay
      // under this extension's own storage root. The child turns `userData` into
      // the engine's `HARUYUKI_HOME`, so this is the single value that decides
      // which sessions and settings the engine sees.
      paths: { ...deps.paths, userData: home },
      cwd,
      locale: options.locale,
      engine,
      expectedVersion: TESTED_ENGINE_VERSION,
      engineOrigin: origin,
      settingsGeneration: deps.nextGeneration(),
      // The host's own table, carried rather than restated: the child used to
      // hold a hardcoded copy, so the two could disagree without either failing.
      capabilities: deps.capabilities,
    };

    report("starting", undefined, {
      ...(engine.version === undefined ? {} : { engineVersion: engine.version }),
      // The rung, not the coarse kind: "external" tells the user nothing about
      // where the engine came from, and the tooltip exists to say where to look.
      source: origin,
      cwd,
    });

    try {
      await deps.core.start(init);
    } catch (error) {
      // The child reports its own failures as status snapshots, so this catch is
      // for the ones that never reached it: a fork that could not happen, or a
      // `ready` that never came.
      const detail = error instanceof Error ? error.message : String(error);

      log.failure("CORE_START_FAILED", error);
      if (deps.lastStatus()?.failure?.detail !== detail) {
        report("failed", { kind: "start-failed", detail });
      }

      return false;
    }

    // The gate at the top of this function is checked before the fork, and the
    // fork can take the whole boot budget. A close that landed in that window
    // already ran its teardown, so the child this line just started is one no
    // teardown knows about: `onStarted` would write it into a shell whose
    // deactivation is over, and nothing would ever stop it or the engine behind
    // it. The same gate therefore has to be passed twice, once on each side of
    // the await that can outlive the activation.
    if (deps.isClosed()) {
      log.event("HOST_START_AFTER_CLOSE", {});
      await deps.core.stop().catch(() => {
        // The teardown is already over, so a failed stop has no reporter left.
        // The child is asked to go either way; the log above records why.
      });

      return false;
    }

    log.event("CORE_STARTED", { cwd });

    // The token lives in the child's own temporary root, and the teardown removes
    // it from the same directory, so both sides read it from one place.
    options.onStarted?.(deps.core, deps.paths.temp);

    // The child can answer commands now; the conversation is resolved once.
    await deps.conversation.resolve();

    return true;
  }

  /**
   * The start that is currently resolving, if one is.
   *
   * A second answer that arrives while the first is still reading the setting
   * joins that start rather than beginning a rival. The child is a process and
   * the engine behind it is another, so two forks for one click is two engines
   * and two sockets, and only one of them is reachable to stop.
   */
  let starting: Promise<boolean> | null = null;

  /**
   * Resolve, then start: the whole of a first start and of every plain retry.
   *
   * @param home trial home; omitted means the active home
   * @returns whether a child reached `ready`
   */
  async function startOnce(home?: string): Promise<boolean> {
    // Joined, not dropped: a caller that asked for a start is answered by the
    // one already running, which is the same outcome it asked for.
    if (starting !== null) return starting;

    starting = resolveAndStart(home);

    try {
      return await starting;
    } finally {
      starting = null;
    }
  }

  /** The start itself: resolve the engine, then fork it once. */
  async function resolveAndStart(home?: string): Promise<boolean> {
    const engine = await pickEngine();

    if (engine === null) return false;

    const cwd = pickWorkspace();

    if (cwd === null) return false;

    return startCore(engine.source, cwd, engine.origin, home ?? deps.home());
  }

  /**
   * Start a specific engine, bypassing the version verdict the user overrode.
   *
   * @param engine the engine the user chose to connect to
   * @param home trial home; omitted means the active home
   * @returns whether a child reached `ready`
   */
  async function startAccepted(engine: FoundEngine, home?: string): Promise<boolean> {
    const cwd = pickWorkspace();

    if (cwd === null) return false;

    log.event("HOST_ENGINE_CONNECT_ANYWAY", { version: engine.version });

    return startCore(engine.source, cwd, engine.origin, home ?? deps.home());
  }

  /**
   * Inspect the active home and its candidates.
   *
   * Two facts are deliberately not derived here: whether a candidate is an
   * engine home (the shared marker rule) and whether it is usable (the shared
   * filesystem probe). The standard home is resolved with the engine's own rule
   * from the *user's* environment, because this shell writes its own
   * `HARUYUKI_HOME` into the child and feeding that back would answer with the
   * shell's home instead of the terminal runtime's.
   *
   * @param pickedHome the absolute directory a native picker returned
   * @returns the read-only discovery
   */
  async function inspectHomes(pickedHome?: string): Promise<HomeDiscovery> {
    const resolvedStandard = resolveTuiHomeDir({ env: deps.env, osHomeDir: deps.osHomeDir });

    // A relative `HARUYUKI_HOME` in the user's environment is not something the
    // engine can use reproducibly either. Offer no standard candidate rather
    // than let the model throw on a path that would mean two directories.
    const standardHome = isAbsolute(resolvedStandard) ? resolvedStandard : null;

    if (standardHome === null) log.event("HOST_STANDARD_HOME_IGNORED", {});

    return discoverHomes(
      { currentHome: deps.home(), standardHome, pickedHome: pickedHome ?? null },
      inspectEngineHome,
    );
  }

  /**
   * Handle one action the panel sent, when this module is the one that moves it.
   *
   * @param action the action name
   */
  function handleAction(action: string): void {
    switch (action) {
      case "connectAnyway": {
        // The user was shown which versions were compared and chose this build.
        // Without a remembered refusal there is nothing to override, so the plain
        // path runs and reports its own verdict.
        const remembered = untested;

        untested = null;
        void (remembered === null ? startOnce() : startAccepted(remembered));

        return;
      }

      case "retry":
        // Deliberately a fresh resolution rather than a replay of the last one:
        // the user may have changed the setting between the two answers, and
        // starting the directory a log line mentioned instead is unexplainable.
        untested = null;
        void startOnce();

        return;

      case "useHomeDir":
        // The confirmation has already happened: the page shows the directory and
        // requires a second, explicit answer before it sends this. Nothing here
        // may treat an unconfirmed run as consent.
        untested = null;
        confirmedHomeDir = true;
        void startOnce();

        return;

      case "chooseEngineDir":
        // Kept until a directory is actually picked: a dismissed dialog answers
        // nothing, so the refusal the page is still showing is still the one the
        // next "connect anyway" means.
        void chooseEngineDir();

        return;

      case "openSettings":
      case "openFolder":
        // Navigation only. The page is unchanged, so a remembered refusal stays
        // exactly as valid after one of these as it was before.
        answerWith(action);

        return;

      case "openLogs":
        // The log is the assembly's own sink, so there is no editor seam for it.
        log.show();

        return;

      case "takeOverHome":
        // The page has already asked twice; this is the answer that stops the
        // other window's engine, so it goes through the cursor's own flow rather
        // than to anything that would have to grow a second copy of it.
        void takeOverHeldHome();

        return;

      case "chooseHomeDir":
        void chooseHomeDir();

        return;

      default:
        // Not ours: the entry owns whatever is left.
        options.onAction?.(action);
    }
  }

  /**
   * The home the last failure named as another window's.
   *
   * A takeover only ever frees the directory the page is about: the failure the
   * panel was told is the one whose held home the user read before pressing the
   * button. Nothing is derived from the log or from the cursor, so the answer
   * cannot act on a directory the user was not shown.
   *
   * @returns the held home, or `undefined` when the last status named none
   */
  function heldHomeOf(): string | undefined {
    return deps.lastStatus()?.failure?.homeInUse?.homeDir;
  }

  /**
   * Take over the directory the fault page named.
   *
   * The result is a value, not a throw: every refusal is already a sentence the
   * flow or the cursor composed, and the page is left showing the failure it
   * showed before. It is logged so a button that changed nothing says so
   * somewhere, and a start that followed posts its own status.
   */
  async function takeOverHeldHome(): Promise<void> {
    const home = heldHomeOf();
    const takeOver = deps.takeOverHome;

    if (home === undefined || takeOver === undefined) {
      log.event("PANEL_ACTION_UNHANDLED", { action: "takeOverHome" });

      return;
    }

    let result: HomeTakeoverResult;

    try {
      result = await takeOver(home);
    } catch (error) {
      log.failure("HOST_HOME_TAKEOVER_PANEL_FAILED", error);

      return;
    }

    if (result.kind === "started") {
      log.event("HOST_HOME_TAKEOVER_PANEL_STARTED", {
        enginePid: result.enginePid,
        staleRecovery: result.staleRecovery,
      });

      return;
    }

    log.event("HOST_HOME_TAKEOVER_PANEL_KEPT", {
      reason: result.reason,
      ...(result.code === undefined ? {} : { code: result.code }),
    });

    // The user chose another directory inside the takeover question. The
    // cursor's answer is final, so the page keeps the failure it has and the
    // next answer is the "use another directory" button.
  }

  /**
   * Ask for a home directory and hand it to the cursor.
   *
   * The picker is the editor's and the sequence is the cursor's. A dismissed
   * dialog answers nothing -- the page is still the one the user was looking at
   * -- so the last status is re-posted whole rather than left to look answered.
   */
  async function chooseHomeDir(): Promise<void> {
    const pick = options.editor?.pickHomeDirectory;

    if (pick === undefined) {
      answerWith("chooseHomeDir");

      return;
    }

    const picked = await pick().catch(() => undefined);

    if (picked === undefined || picked.trim() === "") {
      log.event("HOST_HOME_PICK_CANCELLED", {});

      const last = deps.lastStatus();

      if (last !== null) deps.postStatus(last);

      return;
    }

    const selectHome = deps.selectHome;

    if (selectHome === undefined) {
      log.event("PANEL_ACTION_UNHANDLED", { action: "chooseHomeDir" });

      return;
    }

    try {
      const outcome = await selectHome(picked.trim());

      log.event("HOST_HOME_PICKED", {
        home: outcome.home,
        adopted: outcome.kind === "adopted",
        ...(outcome.kind === "kept" ? { reason: outcome.reason } : {}),
      });
    } catch (error) {
      log.failure("HOST_HOME_PICK_FAILED", error);
    }
  }

  /**
   * Ask the user for an engine directory, then start from it.
   *
   * The picker is the editor's, so the seam answers it; the write is the
   * resolver's, so the setting keeps what actually worked. A dismissed dialog is
   * not a failure -- the page is left exactly as it was, because the user did
   * not answer the question it asked.
   */
  async function chooseEngineDir(): Promise<void> {
    const pick = options.editor?.pickEngineDirectory;

    if (pick === undefined) {
      answerWith("chooseEngineDir");

      return;
    }

    const picked = await pick().catch(() => undefined);

    if (picked === undefined || picked.trim() === "") {
      log.event("HOST_ENGINE_PICK_CANCELLED", {});

      // Dismissing a picker answers nothing: the page is still the one the user
      // was looking at, so the status it is showing is still true. Re-post the
      // last one whole rather than its phase alone -- a phase without its
      // failure is a message the panel refuses, which empties the page the
      // dismissal was explicitly not supposed to change.
      const last = deps.lastStatus();

      if (last !== null) deps.postStatus(last);

      return;
    }

    const dir = picked.trim();

    // Written before the start rather than after it: the resolver reads this
    // setting first, so a write that came second would be a start from the old
    // directory followed by a setting change nothing acted on.
    await options.settings.write(dir).catch((error: unknown) => {
      log.failure("HOST_ENGINE_PICK_WRITE_FAILED", error);
    });

    log.event("HOST_ENGINE_PICKED", { dir });

    // The remembered refusal belongs to the old directory, so it is dropped: the
    // answer the user just gave supersedes the question this file was holding.
    untested = null;

    await startOnce();
  }

  /**
   * Report an action this build cannot answer.
   *
   * Logged rather than swallowed, so a button that does nothing says so
   * somewhere. Not an OS notification: this is a diagnostic, not a status.
   *
   * @param action the action name
   */
  function answerWith(action: string): void {
    if (options.editor === undefined) {
      log.event("PANEL_ACTION_UNHANDLED", { action });

      return;
    }

    switch (action) {
      case "openSettings":
        if (options.editor.openSettings === undefined) {
          log.event("PANEL_ACTION_UNHANDLED", { action });

          return;
        }

        options.editor.openSettings();

        return;

      case "openFolder":
        if (options.editor.openFolder === undefined) {
          log.event("PANEL_ACTION_UNHANDLED", { action });

          return;
        }

        options.editor.openFolder();

        return;

      default:
        log.event("PANEL_ACTION_UNHANDLED", { action });
    }
  }

  /**
   * Read the engine setting outside a resolution.
   *
   * @returns the configured directory, or `undefined` when none is set
   */
  async function readEngineSetting(): Promise<string | undefined> {
    try {
      return await options.settings.read();
    } catch {
      // A setting that cannot be read is the resolver's failure to report, not
      // this one's: the search still runs and still records where it looked.
      return undefined;
    }
  }

  return { startOnce, handleAction, inspectHomes };
}
