/**
 * The runtime controller: the state one window's engine has, and what subscribes
 * to it.
 *
 * This file owns the controller's own behaviour -- what is ready, what failed,
 * which pair the window shows -- and delegates the four families that are their
 * own decisions: booting a window (`runtime-boot.ts`), choosing a directory
 * (`engine-pick.ts`), sending (`runtime-send.ts`) and the conflict a held home
 * raises (`home-conflict-wiring.ts`). It was split when it reached the
 * repository's size ceiling; the seams are responsibilities, not line breaks.
 *
 * D4 still owns start/stop. This module only hands it a bundle and a real
 * watchdog, then publishes status. A restart uses the D4 `restartWithSpec` seam;
 * it never constructs a second `EngineHost`.
 */

import { dialog, shell } from "electron";
import path from "node:path";

import type { MessageAttachments } from "@haruyuki/core";

import { classifyStartFailure, type EngineStartFailureFacts } from "../home-conflict.js";
import { startEngineHost, stopEngineHost, type EngineHost } from "../supervision/engine-host.js";
import { ENGINE_HOME_DIR } from "../supervision/spawn-spec.js";
import {
  type RuntimeChannelHost,
  type RuntimePickRequest,
  type RuntimePickResult,
  type RuntimeResetResult,
} from "../../shared/runtime-channels.js";
import type {
  RuntimeConversation,
  RuntimeFailure,
  RuntimeLogResult,
  RuntimeSource,
  RuntimeStatus,
} from "../../shared/runtime.js";
import { desktopClearSupport } from "./clear-support.js";
import { currentShellConversation, rememberShellConversation } from "./conversation.js";
import type { SendResult } from "./conversation-send.js";
import type { ConversationPair } from "./conversation-start.js";
import * as draftHome from "./draft-home-runtime.js";
import {
  pickEngineBundle,
  pickHomeDirectory,
  resetToBundled,
  type EnginePickDeps,
} from "./engine-pick.js";
import { HomeSettings, type HomeRestoreOutcome, type HomeStartOutcome } from "./home-settings.js";
import { createHomeConflictWiring, type HomeConflictHost } from "./home-conflict-wiring.js";
import type { RuntimeLayout } from "./layout.js";
import { openLogsDirectory } from "./log.js";
import { resolveConversationWhileDialling } from "./pair-resolution.js";
import type { RuntimeShellDeps } from "./runtime-deps.js";
import { ConversationSender } from "./runtime-send.js";
import { selectBundle } from "./selection.js";
import { showHomeDirectoryDialog } from "./settings-home-ipc.js";
import { buildSpecFor } from "./start-support.js";
import { readRuntimeState, writeRuntimeState } from "./state.js";
import { pushFailure, pushStatus } from "./status-push.js";
import { readyStatusOf, startingStatusOf, type StatusEdge } from "./status-support.js";
import type { RuntimePlan } from "./startup.js";
import { confirmUntestedVersion } from "./version-warning.js";

/**
 * The controller behind the runtime channels.
 *
 * Exported so the recovery contract can be driven with fake deps instead of a
 * launched shell; the composition root still reaches it only through
 * `startRuntimeShell`.
 *
 * Which status is pushed and which is only stored is decided in
 * `status-support.ts`, beside the two shapes themselves: the shapes are built
 * there so the edges that publish them cannot drift.
 */
export class RuntimeController implements RuntimeChannelHost {
  private statusValue: RuntimeStatus;
  private host: EngineHost | null = null;
  private source: "bundled" | "external" | "path";
  private engineVersion?: string;
  /**
   * The last bundle this controller started, so a home-only pick can restart
   * with the same engine instead of asking the user to pick two directories.
   */
  private bundlePath: string | undefined;
  private engineDir: string | undefined;
  /** The home a previous pick chose; `undefined` means the documented default. */
  private homeDir: string | undefined;
  /** Whether a trial restart stopped the engine this controller held. */
  private trialStopped = false;
  /** The home transaction; the channel layer reuses this instance rather than a second one. */
  readonly homes: HomeSettings;
  /** The pair resolution this readiness started, so `status` can answer after it. */
  private settling: Promise<void> | null = null;
  /** Which ready transition the in-flight resolution belongs to. */
  private settleGeneration = 0;
  /**
   * Whether a send has named the pair, which outranks the ready-time resolution.
   *
   * The two answers can land in either order: a send binds a runtime while the
   * ready transition is still asking the engine for its agent list, and on a fresh
   * home that question is answered "no agent" -- an answer that was true when it
   * was asked and is false by the time it lands, because the send created one. The
   * send's pair is the engine's own statement about the runtime it bound, so it
   * wins.
   */
  private pairFromSend = false;
  /**
   * The send path, and the per-engine binds it remembers.
   *
   * Per engine is the point: a bind carried across a restart would skip the switch
   * the new process needs, so the sender is reset whenever the engine changes.
   */
  private readonly sender: ConversationSender;
  private readonly layout: RuntimeLayout;
  private readonly deps: RuntimeShellDeps;
  /**
   * The conflict half: the claim read before a start, the native question a
   * refusal raises, and the page's two answers. Public because the initial start
   * reads the claim before it starts the engine, which happens outside the class.
   */
  readonly conflict: HomeConflictHost;

  constructor(layout: RuntimeLayout, deps: RuntimeShellDeps) {
    this.source = "bundled";
    this.layout = layout;
    this.deps = deps;
    this.statusValue = { phase: "starting", appVersion: deps.appVersion };
    draftHome.installDraftHomeRuntime(deps, () => this.statusValue);
    this.sender = new ConversationSender({
      ...(deps.commands === undefined ? {} : { invoke: deps.commands }),
      ...(deps.isAgentPending === undefined ? {} : { isAgentPending: deps.isAgentPending }),
      onBound: (pair) => this.publishConversation(pair),
    });
    this.conflict =
      deps.homeConflict ??
      createHomeConflictWiring({
        window: deps.window,
        log: deps.onLog,
        restart: (home) => this.startAt(home),
        currentHome: () => this.homes.current(),
        choose: () => this.pickHome().then(() => undefined),
      });
    this.homes = new HomeSettings({
      statePath: layout.statePath,
      defaultHome: path.join(deps.userData, ENGINE_HOME_DIR),
      explicit: () => this.homeDir,
      remember: (home) => {
        this.homeDir = home;
        if (home !== undefined) draftHome.noteDraftHomeCommit(home);
      },
      start: (home) => this.startAt(home),
      restore: (home) => this.restoreAt(home),
      closed: () => deps.quitSupervisor?.isQuitting() ?? false,
      onLog: deps.onLog,
    });
  }

  /**
   * Adopt a completed plan without changing the starting status.
   *
   * The channels are registered before the plan exists, so the renderer can
   * ask `status` while the full tree check is still running and get
   * `{phase:"starting"}` instead of a missing-handler error. The source and
   * version only become visible when the engine actually becomes ready.
   */
  applyPlan(plan: RuntimePlan): void {
    if (!plan.ok) return;
    this.source = plan.source;
    this.bundlePath = plan.bundlePath;
    this.engineDir = path.dirname(plan.bundlePath);
    this.homeDir = plan.state.engineHomeDir;
    if (plan.engineVersion !== undefined) this.engineVersion = plan.engineVersion;
  }

  /**
   * @returns the current status, once the conversation pair this readiness started has
   *   settled
   */
  async status(): Promise<RuntimeStatus> {
    // A "ready" answer is not complete while the pair is still being resolved: a caller
    // that took it would have nothing to ask history about and no second reason to ask
    // again, so it waits here instead of polling for a second ready.
    if (this.settling !== null) await this.settling;
    return {
      ...this.statusValue,
      ...draftHome.draftHomeStatusField(),
      // Re-decided here as well as at the ready edge: the engine a window asks
      // about now is the one that is live now, and a socket that dropped or came
      // back since the last edge must not be answered from the old snapshot.
      ...desktopClearSupport(this.host),
    };
  }

  /** @returns whether the log directory opened */
  log(): Promise<RuntimeLogResult> {
    return openLogsDirectory(this.layout.logsDir, (directory) => shell.openPath(directory));
  }

  /**
   * Send one reader turn into the conversation this runtime shows.
   *
   * The binding and the dispatch are in `runtime-send.ts`; this is the channel's
   * entry point and the callback that publishes a pair a send bound.
   *
   * @param text the message body
   * @param target the pair the composer is addressing, when it names one
   * @param files attachments to send beside the text
   * @returns the send result, refusals included
   */
  send(text: string, target?: ConversationPair, files?: MessageAttachments): Promise<SendResult> {
    return this.sender.send(text, target, files);
  }

  /**
   * Tell the composition root, the status channel, and the window which pair is live.
   *
   * The remembered pair moves too: a window created after the first send paints the
   * boot URL from that cell, and the agent this send bootstrapped is the one the
   * engine now shows.
   *
   * This is also the one status change that has to be pushed: the window's watch
   * stopped at its first ready answer, and on a fresh home that answer said there
   * was no conversation until this send created one.
   *
   * @param pair the pair the send bound
   */
  private publishConversation(pair: ConversationPair): void {
    this.pairFromSend = true;
    rememberShellConversation(pair);

    const current = this.statusValue;

    if (current.phase === "ready") {
      this.statusValue = { ...current, conversation: pair };
      pushStatus(this.deps.window, { ...this.statusValue, ...draftHome.draftHomeStatusField() });
    }

    try {
      this.deps.onConversation?.(pair);
    } catch {
      // A consumer that throws would otherwise turn a successful bind into a
      // failed send, and the message itself is what the reader asked for.
    }
  }

  /**
   * Ask for the engine bundle or the engine home, and start with the answer.
   *
   * A request with `target: "home"` asks the other question the dialog can answer
   * -- which directory the engine keeps its state in -- and does not touch the
   * bundle selection. The decision itself lives in `engine-pick.ts`, because it is
   * a table of directory questions; what stays here is the start it leads to.
   *
   * @param request which question the dialog asks; the engine bundle by default
   * @returns the pick result, including the failure the page should show
   */
  async pick(request?: RuntimePickRequest): Promise<RuntimePickResult> {
    return request?.target === "home"
      ? pickHomeDirectory(this.pickDeps())
      : pickEngineBundle(this.pickDeps());
  }

  /** Open the home dialog, for the conflict page's replacement-directory answer. */
  private async pickHome(): Promise<RuntimePickResult> {
    return pickHomeDirectory(this.pickDeps());
  }

  /** The picker's view of this runtime: its dialogs, its state and its start. */
  private pickDeps(): EnginePickDeps {
    return {
      window: this.deps.window,
      currentHome: () => this.homes.current(),
      explicitHome: () => this.homeDir,
      engineDir: () => this.engineDir,
      bundlePath: () => this.bundlePath,
      start: (choice) =>
        this.startWith(
          choice.bundlePath,
          choice.engineDir,
          choice.source,
          choice.version,
          choice.home,
        ),
      recoverHome: (home) => this.homes.recover(home),
      showEngineDialog: (window) =>
        dialog.showOpenDialog(window, {
          title: "Choose an engine directory",
          properties: ["openDirectory"],
        }),
      inspectBundle: (directory) => selectBundle({ bundledDir: directory, externalDir: directory }),
      confirmVersion: (version) =>
        confirmUntestedVersion(this.deps.window, this.layout.lockPath, version),
      showHomeDialog: (window) => showHomeDirectoryDialog(window),
      state: {
        read: () => readRuntimeState(this.layout.statePath),
        write: (state) => writeRuntimeState(this.layout.statePath, state),
      },
    };
  }

  /** Start the verified bundle with one home; `HomeSettings` owns the transaction. */
  private async startAt(home: string): Promise<HomeStartOutcome> {
    const bundlePath = this.bundlePath;

    if (bundlePath === undefined) {
      return {
        ok: false,
        failure: {
          kind: "start-failed",
          detail: "No engine bundle has been chosen yet; pick an engine folder first.",
        },
      };
    }

    const result = await this.startWith(
      bundlePath,
      this.engineDir ?? path.dirname(bundlePath),
      this.source,
      this.engineVersion,
      home,
      { deferFailure: true },
    );

    return result.ok ? { ok: true } : { ok: false, failure: result.failure };
  }

  /** Put the previous runtime back after a trial start or a failed save. */
  private async restoreAt(home: string): Promise<HomeRestoreOutcome> {
    if (this.host === null || !this.trialStopped) return { ok: true, state: "not-needed" };
    if (this.deps.quitSupervisor?.isQuitting() === true)
      return { ok: false, detail: "the application is quitting" };

    const bundlePath = this.bundlePath;
    if (bundlePath === undefined)
      return { ok: false, detail: "no engine bundle has been chosen yet" };

    const result = await this.startWith(
      bundlePath,
      this.engineDir ?? path.dirname(bundlePath),
      this.source,
      this.engineVersion,
      home,
      { publishPreflightFailure: true },
    );

    return result.ok
      ? { ok: true, state: "restored" }
      : { ok: false, detail: result.failure.detail };
  }

  /**
   * Clear the external pick and return to the bundled engine.
   *
   * @returns reset result
   */
  async reset(): Promise<RuntimeResetResult> {
    return resetToBundled({
      statePath: this.layout.statePath,
      bundled: this.layout,
      currentHome: () => this.homes.current(),
      start: (choice) =>
        this.startWith(
          choice.bundlePath,
          choice.engineDir,
          choice.source,
          choice.version,
          choice.home,
        ),
      state: {
        read: () => readRuntimeState(this.layout.statePath),
        write: (state) => writeRuntimeState(this.layout.statePath, state),
      },
    });
  }

  /**
   * Classify a failed start and publish it.
   *
   * Exposed for the initial start, which happens outside this class: the answer
   * still has to be the same classification a restart gets.
   *
   * @param facts the failed start's report
   * @param engineDir the bundle's directory
   */
  async reportStartFailure(facts: EngineStartFailureFacts, engineDir: string): Promise<void> {
    this.fail(await this.failureOfStart(facts, engineDir));
  }

  /** Publish a failure and notify the renderer. */
  fail(failure: RuntimeFailure): void {
    // A failed runtime has no conversation, and a pair resolved for an engine that is
    // gone must not ride into the next window's boot URL. Bumping the generation drops
    // an answer still in flight instead of letting it republish a ready status.
    this.settleGeneration += 1;
    this.settling = null;
    // The bind belonged to the engine that is gone; the next send has to start a
    // runtime in the new one.
    this.sender.reset();
    this.pairFromSend = false;
    rememberShellConversation(null);

    this.statusValue = {
      phase: "failed",
      failure,
      appVersion: this.deps.appVersion,
    };
    pushFailure(this.deps.window, failure);
    // A held home is also put to the user natively: the page can explain the
    // claim, but only a dialog can name the process a takeover would stop. Every
    // other failure kind is the page's alone, and the wiring ignores it.
    this.conflict.announce(failure);
  }

  /** Publish a host as ready and start resolving which conversation it shows. */
  ready(host: EngineHost, externalNotice?: string): void {
    this.host = host;
    // A new engine means a new runtime: the remembered bind belongs to the
    // previous process, and reusing it would skip the switch this one needs.
    this.sender.reset();
    this.pairFromSend = false;

    // The claim this start found was read before it began, so this is the only
    // place that can tell a reclaimed stale claim from an ordinary start.
    this.conflict.noteStart(this.homes.current());

    // The new engine's answer is not the previous one's, so the remembered pair is
    // cleared before the status is published: a window created while the question is in
    // flight gets no pair rather than the last engine's.
    rememberShellConversation(null);

    draftHome.noteDraftHomeReady(this.homes.current());
    const generation = (this.settleGeneration += 1);

    this.publishReady(externalNotice);
    this.settling = this.settleConversation(generation);
  }

  /** Attach the initial D4 host without a restart. */
  attach(host: EngineHost | null, externalNotice?: string): void {
    this.host = host;

    if (host !== null) this.ready(host, externalNotice);
  }

  /**
   * Publish the restart status, and push it.
   *
   * A restart is neither ready nor failed, so nothing else would tell the window:
   * its watch stopped on the ready answer it already had, and it would keep
   * drawing the previous engine's conversation until something unrelated woke it.
   * The status carries no pair, so the window keeps the pair it shows -- and the
   * new engine's pair arrives with its own push, once `recordConversation` knows
   * it.
   */
  private publishStarting(): void {
    this.statusValue = startingStatusOf(this.statusEdge());
    pushStatus(this.deps.window, { ...this.statusValue, ...draftHome.draftHomeStatusField() });
  }

  /** What both published edges know: the version, the source and `/clear`. */
  private statusEdge(): StatusEdge {
    return {
      appVersion: this.deps.appVersion,
      source: this.source,
      engineVersion: this.engineVersion,
      ...desktopClearSupport(this.host),
    };
  }

  /** Publish the ready status, with whichever pair is known at this moment. */
  private publishReady(externalNotice?: string): void {
    this.statusValue = readyStatusOf(this.statusEdge(), currentShellConversation(), externalNotice);
  }

  /**
   * Ask the engine which agent and conversation to show.
   *
   * The question travels through the command path, whose connection to the engine
   * opens asynchronously: the command service is built for this host and dials it,
   * and a call can arrive before that dial finishes. The resolver reads "no
   * connection" as `null`, which is also how it reads an engine that lists no
   * agent, so the retry that separates the two lives in `resolvePair`. It matters
   * because a ready transition resolves the pair once: a refusal during the dial
   * would otherwise be reported as an engine with no conversation for the rest of
   * the session.
   *
   * @param generation the ready transition this answer belongs to
   * @returns a promise that settles the pair; it never rejects
   */
  private settleConversation(generation: number): Promise<void> {
    const invoke = this.deps.commands;

    if (invoke === undefined) {
      this.recordConversation(generation, null);

      return Promise.resolve();
    }

    return resolveConversationWhileDialling(invoke, generation, () => this.settleGeneration).then(
      (pair) => this.recordConversation(generation, pair),
      // Failure is a value in the resolver, so a rejection here is a bug; recording "no
      // conversation" is still the answer a page can show, and the alternative is a
      // status promise that never settles.
      () => this.recordConversation(generation, null),
    );
  }

  /** Publish and remember a settled pair, unless a later readiness owns the status. */
  private recordConversation(generation: number, pair: RuntimeConversation | null): void {
    if (generation !== this.settleGeneration) return;

    this.settling = null;

    const current = this.statusValue;

    // A failure that landed while the engine was being asked wins: the pair of a runtime
    // that is no longer ready names a conversation nothing can read.
    if (current.phase !== "ready") return;

    // A pair a send already bound is the engine's answer about the runtime that is
    // live; this one was asked before that runtime existed.
    if (this.pairFromSend) return;

    rememberShellConversation(pair);
    this.statusValue = { ...current, conversation: pair };

    // The pair is settled here and nowhere else for a ready engine, so this is the
    // push that ends the window's wait: a restart or a first send that resolved on
    // this path needs no reload to read the new conversation.
    pushStatus(this.deps.window, { ...this.statusValue, ...draftHome.draftHomeStatusField() });
  }

  /** Start or restart through D4 and publish the outcome. */
  private async startWith(
    bundlePath: string,
    engineDir: string,
    source: RuntimeSource,
    version: string | undefined,
    home: string | undefined,
    options: { readonly deferFailure?: boolean; readonly publishPreflightFailure?: boolean } = {},
  ): Promise<{ ok: true } | { ok: false; failure: RuntimeFailure }> {
    this.source = source;
    this.bundlePath = bundlePath;
    this.engineDir = engineDir;
    if (version === undefined) {
      delete this.engineVersion;
    } else {
      this.engineVersion = version;
    }

    // The claim this start will find has to be read before it starts: a refusal
    // names whoever held the home, and only the read taken beforehand can tell a
    // reclaimed stale claim from an ordinary start.
    await this.conflict.inspectBeforeStart(home ?? this.homes.current());

    if (this.host !== null) {
      const spec = await this.buildSpec(bundlePath, home);
      if (!spec.ok) {
        this.trialStopped = false;
        if (options.publishPreflightFailure === true) this.fail(spec.failure);
        return { ok: false, failure: spec.failure };
      }

      this.publishStarting();
      this.trialStopped = true;
      const result = await this.host.restartWithSpec(spec.spec);

      if (!result.ok) {
        const failure = await this.failureOfStart(result, engineDir);

        // A home trial restores the runtime; a terminal push here would unmount the
        // settings page that owns the refusal. A failed restore still publishes.
        if (options.deferFailure !== true) this.fail(failure);

        return { ok: false, failure };
      }

      const accepted = this.deps.quitSupervisor?.setHost(result.host) ?? true;

      if (!accepted)
        return { ok: false, failure: await this.stopAfterQuit(result.host, engineDir) };

      // The composition root owns the command path, and the pair is resolved
      // through it, so the new host has to be published to it first: asked before
      // that, the command channel has no connection to the engine yet and the
      // restart would depend on the pair resolution's retries to say anything.
      this.deps.onHost(result.host);
      this.ready(result.host);
      return { ok: true };
    }

    // Before the first await: tell a stopped watch the runtime it read is gone.
    this.publishStarting();
    const result = await startEngineHost({
      userData: this.deps.userData,
      appVersion: this.deps.appVersion,
      appPath: this.deps.appPath,
      bundlePath,
      resolveWatchdog: () => this.layout.watchdogPath,
      ...(home === undefined ? {} : { engineHomeDir: home }),
      onLog: this.deps.onLog,
      onCrash: this.deps.onCrash,
    });

    if (!result.ok) {
      const failure = await this.failureOfStart(result, engineDir);
      this.fail(failure);
      return { ok: false, failure };
    }

    const accepted = this.deps.quitSupervisor?.setHost(result.host) ?? true;

    if (!accepted) return { ok: false, failure: await this.stopAfterQuit(result.host, engineDir) };

    this.deps.onHost(result.host);
    this.ready(result.host);
    return { ok: true };
  }

  /** Stop a child that started after the quit already ran, and publish why. */
  private async stopAfterQuit(host: EngineHost, engineDir: string): Promise<RuntimeFailure> {
    await stopEngineHost(host).catch(() => undefined);
    const failure: RuntimeFailure = {
      kind: "start-failed",
      detail: "The engine was stopped because the app is quitting.",
      engineDir,
      logPath: this.layout.logsDir,
    };

    this.fail(failure);

    return failure;
  }

  /**
   * Turn a failed D4 start into the failure the renderer shows.
   *
   * The classification needs one fact D4 already has -- the home the attempted
   * spec carried -- so it is read from the result rather than recomputed here.
   * The conflict half then attaches the holder it read before the start and, when
   * this window was serving that same home, names the event a takeover instead of
   * a refusal.
   *
   * @param result the failed start
   * @param engineDir the bundle's directory
   * @returns the failure to publish
   */
  private async failureOfStart(
    result: EngineStartFailureFacts,
    engineDir: string,
  ): Promise<RuntimeFailure> {
    return this.conflict.enrich(
      await classifyStartFailure(result, { engineDir, logsDir: this.layout.logsDir }),
    );
  }

  /** Build a spec against the real layout; `start-support.ts` owns the shape. */
  private buildSpec(bundlePath: string, home: string | undefined): ReturnType<typeof buildSpecFor> {
    return buildSpecFor(
      {
        appPath: this.deps.appPath,
        watchdogPath: this.layout.watchdogPath,
        logsDir: this.layout.logsDir,
      },
      bundlePath,
      home,
    );
  }
}

/** The composition root's contract, re-exported where its consumers already look. */
export type { RuntimeShellDeps } from "./runtime-deps.js";
