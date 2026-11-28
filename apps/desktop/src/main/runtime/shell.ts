/**
 * The composition root's runtime wiring: verify, start, and the three recovery
 * channels. Kept out of `main.ts` because that file is at its 999-line limit and
 * because none of this belongs in the window/bootstrap order.
 *
 * D4 still owns start/stop. This module only hands it a bundle and a real
 * watchdog, then publishes status. The picker restart uses the D4
 * `restartWithSpec` seam; it never constructs a second `EngineHost`.
 */

import { app, dialog, shell, type BrowserWindow, type IpcMain } from "electron";
import { existsSync } from "node:fs";
import path from "node:path";

import type { CommandErrorCode } from "@haruyuki/core";

import type { CrashRecord } from "../crash/records.js";
import { classifyStartFailure, type EngineStartFailureFacts } from "../home-conflict.js";
import { desktopPaths, buildSpawnSpec, ensurePaths } from "../host-port.js";
import { startEngineHost, type EngineHost } from "../supervision/engine-host.js";
import { startShellEngine, type ShellEngineDeps } from "../supervision/engine-lifecycle.js";
import type { SupervisionLog } from "../supervision/errors.js";
import type { QuitSupervisor } from "../supervision/quit.js";
import {
  registerRuntimeChannels,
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
import {
  currentShellConversation,
  rememberShellConversation,
  resolveShellConversation,
  type ConversationCommandInvoker,
} from "./conversation.js";
import { registerConversationHistoryIpc } from "./conversation-history.js";
import { registerCompactionIpc } from "./compaction-ipc.js";
import { registerTopicIpc } from "./topics.js";
import { registerApprovalAnswerIpc } from "./approval-answer.js";
import {
  registerConversationListIpc,
  registerConversationSendIpc,
  registerDiagIpc,
  registerDraftIpc,
} from "./page-channels.js";
import { sendMessage, type SendResult } from "./conversation-send.js";
import {
  createConversationStarter,
  type ConversationPair,
  type ConversationStarter,
} from "./conversation-start.js";
import { openLogsDirectory } from "./log.js";
import { computeRuntimeLayout, type RuntimeLayout } from "./layout.js";
import { selectBundle } from "./selection.js";
import { readRuntimeState, writeRuntimeState } from "./state.js";
import { pushFailure, pushStatus } from "./status-push.js";
import { prepareRuntime, type RuntimePlan } from "./startup.js";
import { confirmUntestedVersion } from "./version-warning.js";

/**
 * How long the pair resolution keeps asking while the command channel dials.
 *
 * The command service connects to a newly published host asynchronously and refuses
 * calls made before the connection opens. Six attempts 120 ms apart cover a local
 * dial with room to spare, and an engine with no agent still settles as soon as its
 * first answered reply arrives, so the ready status is never held back for the full
 * budget on that path.
 */
const CHANNEL_ATTEMPTS = 6;
const CHANNEL_RETRY_MS = 120;

/**
 * The codes a call gets while the command path has no open connection.
 *
 * `COMMAND_CHANNEL_UNAVAILABLE` is the command layer's answer for a pool that does
 * not exist (or was closed); `NOT_CONNECTED` is the channel's for a socket that has
 * not finished dialling, or that dropped. Neither is the engine answering the
 * question, so the pair resolution treats both as "ask again".
 *
 * @param code the reply's failure code
 * @returns whether the call failed for want of a connection
 */
function isDiallingCode(code: CommandErrorCode): boolean {
  return code === "COMMAND_CHANNEL_UNAVAILABLE" || code === "NOT_CONNECTED";
}

/** Everything `main.ts` has to provide; no Electron reads inside the caller. */
export interface RuntimeShellDeps {
  readonly window: BrowserWindow;
  readonly ipcMain: IpcMain;
  readonly userData: string;
  readonly appVersion: string;
  readonly appPath: string;
  /** `__dirname` of the built main bundle; used for the dev layout only. */
  readonly here: string;
  readonly logsDir: string;
  readonly onLog: SupervisionLog;
  readonly onCrash: (record: CrashRecord) => void;
  readonly quitSupervisor: QuitSupervisor | null;
  readonly onHost: (host: EngineHost | null) => void;
  /**
   * The command path, for the pair the shell shows.
   *
   * The runtime has to ask the engine which agent and conversation to read, and the
   * command service is the one client that may: it owns the one channel pool per
   * engine, so a second client here would be a second socket for the same agent.
   * Absent means the composition root supplied none, and the runtime records "no
   * conversation" rather than waiting for a client it will never get.
   */
  readonly commands?: ConversationCommandInvoker;
  /**
   * Told when an approval answer has been delivered, so the waiting row is
   * resolved.
   *
   * Absent while the composition root supplied no session: the answer is still
   * sent, and only the local bookkeeping is skipped.
   */
  readonly resolveApproval?: (requestId: string, approved: boolean) => boolean;
  /**
   * Told the moment a send has bound a runtime.
   *
   * The live content path needs the conversation id before the first frame of the
   * answer arrives, and it reads it from a cell the composition root owns. Waiting
   * for the first frame would be waiting for the thing this callback exists to
   * make possible, so the pair is published on the bind rather than on the send.
   *
   * Absent means no live path was assembled, and the pair stays inside the
   * runtime.
   */
  readonly onConversation?: (pair: ConversationPair) => void;
  /**
   * The draft verbs, from the layout channel that already owns the store.
   *
   * Absent means the composition root assembled no layout, and a page that asks
   * for its draft gets the refusal shape rather than a missing handler.
   */
  readonly drafts?: {
    handleDraftGet(conversationId: string): Promise<{ text: string | null }>;
    handleDraftSet(conversationId: string, text: string): Promise<unknown>;
  };
}

/**
 * The controller behind the runtime channels.
 *
 * Exported so the recovery contract can be driven with fake deps instead of a
 * launched shell; the composition root still reaches it only through
 * `startRuntimeShell`.
 *
 * Why the ready status is still stored rather than pushed
 *   A failed start already pushes its failure, and the failure page's own answer is
 *   a restart, so the renderer keeps asking `status` while the runtime is not ready.
 *   Pushing readiness as well would be a second stream for a fact the status
 *   channel already carries, and the poll cannot be dropped anyway -- a window
 *   created after the engine came up has no other way to hear the current answer.
 *   `publishReady` therefore stays silent, and that is also why the pair it would
 *   carry is not worth sending: the pair is cleared before it is published, so a
 *   push from there would wipe the one a window got from its boot URL.
 *
 * What is pushed, and why
 *   Exactly the changes a window can no longer poll for, because its watch stops at
 *   the first settled answer: a pair a ready transition resolved, a pair a send
 *   bound after that answer went out, and a restart starting. All three send
 *   `statusValue` itself on `RUNTIME_CHANGED_CHANNEL`, so a pushed answer and an
 *   asked one cannot disagree.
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
   * The runtime bind for this engine, or `null` before one became ready.
   *
   * Per engine, because a pair it remembers names a runtime the engine holds: a
   * starter carried across a restart would skip the switch the new process needs.
   */
  private starter: ConversationStarter | null = null;
  private readonly selectedStarters = new Map<string, ConversationStarter>();
  private readonly layout: RuntimeLayout;
  private readonly deps: RuntimeShellDeps;

  constructor(layout: RuntimeLayout, deps: RuntimeShellDeps) {
    this.source = "bundled";
    this.layout = layout;
    this.deps = deps;
    this.statusValue = { phase: "starting", appVersion: deps.appVersion };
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

    return this.statusValue;
  }

  /** @returns whether the log directory opened */
  log(): Promise<RuntimeLogResult> {
    return openLogsDirectory(this.layout.logsDir, (directory) => shell.openPath(directory));
  }

  /**
   * Send one reader turn into the conversation this runtime shows.
   *
   * The bind is lazy and happens here, not on the ready transition: a runtime start
   * that creates an agent writes to the engine's home, and opening the window must
   * not create one. The two calls still land in order, because this awaits the
   * first before issuing the second.
   *
   * Every outcome is a value: a caller wiring a button needs the engine's own
   * sentence to show when a message did not go out, and a rejection would make that
   * sentence the first thing a `catch` throws away.
   *
   * @param text the reader's text, verbatim
   * @returns the acknowledgement, or the refusal
   */
  async send(text: string, target?: ConversationPair): Promise<SendResult> {
    const invoke = this.deps.commands;

    if (invoke === undefined) {
      return {
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        engineText: null,
        detail: "the runtime was assembled without a command path",
      };
    }

    const primary = currentShellConversation();
    const known = target ?? primary;
    let starter: ConversationStarter;

    if (
      target === undefined ||
      (target.agentId === primary?.agentId && target.conversationId === primary.conversationId)
    ) {
      this.starter ??= createConversationStarter({ invoke });
      starter = this.starter;
    } else {
      const key = JSON.stringify([target.agentId, target.conversationId]);
      starter =
        this.selectedStarters.get(key) ??
        createConversationStarter({ invoke, conversationId: target.conversationId });
      this.selectedStarters.set(key, starter);
    }

    let started = await starter.ensure(known);

    // The command channel dials a freshly published host asynchronously, so the
    // first send of a session can arrive before it opens. One more attempt is what
    // separates "the engine is starting" from "there is no engine"; a second
    // refusal is reported, since a retry loop here would turn a broken engine into
    // a busy button.
    if (!started.ok && started.code === "NOT_CONNECTED") {
      started = await starter.ensure(known);
    }

    if (!started.ok) return started;

    if (target === undefined) this.publishConversation(started.pair);

    return sendMessage(invoke, {
      agentId: started.pair.agentId,
      conversationId: started.pair.conversationId,
      text,
    });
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
      pushStatus(this.deps.window, this.statusValue);
    }

    try {
      this.deps.onConversation?.(pair);
    } catch {
      // A consumer that throws would otherwise turn a successful bind into a
      // failed send, and the message itself is what the reader asked for.
    }
  }

  /**
   * Ask for a directory, validate it, confirm an untested version, persist the
   * pick and restart through D4's explicit seam.
   *
   * A request with `target: "home"` asks the other question this dialog can
   * answer -- which directory the engine keeps its state in -- and does not
   * touch the bundle selection.
   *
   * @param request which question the dialog asks; the engine bundle by default
   * @returns the pick result, including the failure the page should show
   */
  async pick(request?: RuntimePickRequest): Promise<RuntimePickResult> {
    if (request?.target === "home") {
      return this.pickHome();
    }

    const picked = await dialog.showOpenDialog(this.deps.window, {
      title: "Choose an engine directory",
      properties: ["openDirectory"],
    });

    if (picked.canceled || picked.filePaths.length === 0) {
      return { ok: false, failureKind: "missing-bundle", detail: "No directory selected." };
    }

    const chosen = picked.filePaths[0]!;
    const selected = await selectBundle({ bundledDir: chosen, externalDir: chosen });

    if (selected.kind === "missing") {
      return { ok: false, failureKind: "missing-bundle", detail: selected.reason };
    }

    const location = selected.location;

    // The picker must never fall through to the bundled branch. Passing the
    // chosen directory as both roots would accept an invalid external pick as
    // "bundled" (the bundled inspection does not require package.json/name),
    // persist it as external and then start it. Only a real external location
    // is allowed here.
    if (location.source !== "external") {
      return {
        ok: false,
        failureKind: "external-invalid",
        detail:
          selected.externalInvalid?.reason ??
          "The selected directory is not a usable external engine.",
      };
    }

    // A version this app was not verified against may write state it cannot read,
    // so the user is asked before the restart rather than after the damage.
    if (!(await confirmUntestedVersion(this.deps.window, this.layout.lockPath, location.version))) {
      return {
        ok: false,
        failureKind: "start-failed",
        detail: "Cancelled at the version warning.",
      };
    }

    const read = await readRuntimeState(this.layout.statePath);
    const state = {
      ...read.state,
      externalEngineDir: location.engineDir,
      ...(location.version === undefined ? {} : { externalEngineVersion: location.version }),
    };

    await writeRuntimeState(this.layout.statePath, state).catch(() => undefined);

    const result = await this.startWith(
      location.bundlePath,
      location.engineDir,
      "external",
      location.version,
    );

    if (!result.ok) {
      return { ok: false, failureKind: result.failure.kind, detail: result.failure.detail };
    }

    return {
      ok: true,
      engineDir: location.engineDir,
      ...(location.version === undefined ? {} : { engineVersion: location.version }),
    };
  }

  /**
   * Ask for another directory to hold the engine's state and restart there.
   *
   * This is the answer to a home another process owns: the bundle is still the
   * one that was verified, only the directory the engine writes into changes.
   * The choice is persisted before the restart so a later launch keeps it, and
   * the restart goes through `startWith`, which is the one seam that publishes
   * a start's outcome.
   *
   * @returns what the page should show; a dismissed dialog changes nothing
   */
  private async pickHome(): Promise<RuntimePickResult> {
    const picked = await dialog.showOpenDialog(this.deps.window, {
      title: "Choose a directory for the engine's data",
      buttonLabel: "Use this directory",
      properties: ["openDirectory", "createDirectory"],
    });

    if (picked.canceled || picked.filePaths.length === 0) {
      return {
        ok: false,
        failureKind: "home-in-use",
        detail: "No directory selected.",
        canceled: true,
        ...(this.homeDir === undefined ? {} : { homeDir: this.homeDir }),
      };
    }

    const chosen = path.resolve(picked.filePaths[0]!);

    // Choosing the directory that is already in use is not an answer to the
    // conflict; reporting it as one would restart into the same refusal.
    if (chosen === this.homeDir) {
      return {
        ok: false,
        failureKind: "home-in-use",
        detail: "The chosen directory is the one already in use.",
        homeDir: chosen,
      };
    }

    const read = await readRuntimeState(this.layout.statePath);
    const state = { ...read.state, engineHomeDir: chosen };

    await writeRuntimeState(this.layout.statePath, state).catch(() => undefined);

    this.homeDir = chosen;

    const bundlePath = this.bundlePath;

    if (bundlePath === undefined) {
      return {
        ok: false,
        failureKind: "start-failed",
        detail: "No engine bundle has been chosen yet; pick an engine folder first.",
        homeDir: chosen,
      };
    }

    const result = await this.startWith(
      bundlePath,
      this.engineDir ?? path.dirname(bundlePath),
      this.source,
      this.engineVersion,
    );

    if (!result.ok) {
      return {
        ok: false,
        failureKind: result.failure.kind,
        ...(result.failure.detail === undefined ? {} : { detail: result.failure.detail }),
        ...(result.failure.homeDir === undefined ? {} : { homeDir: result.failure.homeDir }),
      };
    }

    return {
      ok: true,
      engineDir: this.engineDir ?? path.dirname(bundlePath),
      homeDir: chosen,
    };
  }

  /**
   * Clear the external pick and return to the bundled engine.
   *
   * @returns reset result
   */
  async reset(): Promise<RuntimeResetResult> {
    const read = await readRuntimeState(this.layout.statePath);
    const { externalEngineDir: _dir, externalEngineVersion: _version, ...rest } = read.state;

    await writeRuntimeState(this.layout.statePath, rest).catch(() => undefined);

    const result = await this.startWith(
      this.layout.bundlePath,
      this.layout.engineDir,
      "bundled",
      undefined,
    );

    return result.ok ? { ok: true } : { ok: false, detail: result.failure.detail };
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
    this.starter = null;
    this.selectedStarters.clear();
    this.pairFromSend = false;
    rememberShellConversation(null);

    this.statusValue = {
      phase: "failed",
      failure,
      appVersion: this.deps.appVersion,
    };
    pushFailure(this.deps.window, failure);
  }

  /** Publish a host as ready and start resolving which conversation it shows. */
  ready(host: EngineHost, externalNotice?: string): void {
    this.host = host;
    // A new engine means a new runtime: the starter's remembered bind belongs to
    // the previous process, and reusing it would skip the switch this one needs.
    this.starter = null;
    this.selectedStarters.clear();
    this.pairFromSend = false;

    // The new engine's answer is not the previous one's, so the remembered pair is
    // cleared before the status is published: a window created while the question is in
    // flight gets no pair rather than the last engine's.
    rememberShellConversation(null);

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
    this.statusValue = {
      phase: "starting",
      appVersion: this.deps.appVersion,
      source: this.source,
      ...(this.engineVersion === undefined ? {} : { engineVersion: this.engineVersion }),
    };
    pushStatus(this.deps.window, this.statusValue);
  }

  /** Publish the ready status, with whichever pair is known at this moment. */
  private publishReady(externalNotice?: string): void {
    this.statusValue = {
      phase: "ready",
      appVersion: this.deps.appVersion,
      source: this.source,
      ...(this.engineVersion === undefined ? {} : { engineVersion: this.engineVersion }),
      ...(externalNotice === undefined ? {} : { externalNotice }),
      conversation: currentShellConversation(),
    };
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

    return this.resolvePair(generation, invoke).then(
      (pair) => this.recordConversation(generation, pair),
      // Failure is a value in the resolver, so a rejection here is a bug; recording "no
      // conversation" is still the answer a page can show, and the alternative is a
      // status promise that never settles.
      () => this.recordConversation(generation, null),
    );
  }

  /**
   * Resolve the pair, asking again while the command channel is still dialling.
   *
   * The command service is built for the new host and connects to it
   * asynchronously, so a call made in the same turn is refused with a "no
   * connection" code -- and this ready transition resolves the pair only once, so
   * that refusal would otherwise be reported as "the engine lists no conversation"
   * for the rest of the session. Only those codes are retried: an answered reply,
   * including an empty agent list, is the engine's final answer and settles at
   * once.
   *
   * @param generation the ready transition this answer belongs to
   * @param invoke the command path
   * @returns the pair, or `null` once the attempts are spent or a later readiness
   *   owns the status
   */
  private async resolvePair(
    generation: number,
    invoke: ConversationCommandInvoker,
  ): Promise<RuntimeConversation | null> {
    /** The command path, retrying while the command channel reports no connection. */
    const retrying: ConversationCommandInvoker = async (call) => {
      for (let attempt = 1; ; attempt += 1) {
        const reply = await invoke(call);

        if (
          reply.ok ||
          !isDiallingCode(reply.code) ||
          attempt >= CHANNEL_ATTEMPTS ||
          generation !== this.settleGeneration
        ) {
          return reply;
        }

        await new Promise<void>((resolve) => setTimeout(resolve, CHANNEL_RETRY_MS));
      }
    };

    return resolveShellConversation(retrying);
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
    pushStatus(this.deps.window, this.statusValue);
  }

  /** Start or restart through D4 and publish the outcome. */
  private async startWith(
    bundlePath: string,
    engineDir: string,
    source: RuntimeSource,
    version: string | undefined,
  ): Promise<{ ok: true } | { ok: false; failure: RuntimeFailure }> {
    this.source = source;
    this.bundlePath = bundlePath;
    this.engineDir = engineDir;
    if (version === undefined) {
      delete this.engineVersion;
    } else {
      this.engineVersion = version;
    }

    // Before the first await: a window whose watch has stopped, or is stopped by
    // the ready answer it already has, learns from this push that the runtime it
    // was reading is gone. `publishReady` stays silent on purpose -- the pair it
    // would carry is the cleared one, and pushing that would wipe the pair a
    // window got from its boot URL.
    this.publishStarting();

    if (this.host !== null) {
      const spec = await this.buildSpec(bundlePath);

      if (!spec.ok) return { ok: false, failure: spec.failure };

      const result = await this.host.restartWithSpec(spec.spec);

      if (!result.ok) {
        const failure = await this.failureOfStart(result, engineDir);
        this.fail(failure);
        return { ok: false, failure };
      }

      // The composition root owns the command path, and the pair is resolved
      // through it, so the new host has to be published to it first: asked before
      // that, the command channel has no connection to the engine yet and the
      // restart would depend on the pair resolution's retries to say anything.
      this.deps.onHost(result.host);
      this.ready(result.host);
      return { ok: true };
    }

    const result = await startEngineHost({
      userData: this.deps.userData,
      appVersion: this.deps.appVersion,
      appPath: this.deps.appPath,
      bundlePath,
      resolveWatchdog: () => this.layout.watchdogPath,
      ...(this.homeDir === undefined ? {} : { engineHomeDir: this.homeDir }),
      onLog: this.deps.onLog,
      onCrash: this.deps.onCrash,
    });

    if (!result.ok) {
      const failure = await this.failureOfStart(result, engineDir);
      this.fail(failure);
      return { ok: false, failure };
    }

    const accepted = this.deps.quitSupervisor?.setHost(result.host) ?? true;

    if (!accepted) {
      const failure: RuntimeFailure = {
        kind: "start-failed",
        detail: "The engine was stopped because the app is quitting.",
        engineDir: engineDir,
        logPath: this.layout.logsDir,
      };
      this.fail(failure);
      return { ok: false, failure };
    }

    this.deps.onHost(result.host);
    this.ready(result.host);
    return { ok: true };
  }

  /**
   * Turn a failed D4 start into the failure the renderer shows.
   *
   * The classification needs one fact D4 already has -- the home the attempted
   * spec carried -- so it is read from the result rather than recomputed here.
   *
   * @param result the failed start
   * @param engineDir the bundle's directory
   * @returns the failure to publish
   */
  private async failureOfStart(
    result: EngineStartFailureFacts,
    engineDir: string,
  ): Promise<RuntimeFailure> {
    return classifyStartFailure(result, { engineDir, logsDir: this.layout.logsDir });
  }

  /** Build a spec against the real layout; `buildSpawnSpec` owns the shape. */
  private async buildSpec(
    bundlePath: string,
  ): Promise<
    | { ok: true; spec: import("@haruyuki/core").EngineSpawnSpec }
    | { ok: false; failure: RuntimeFailure }
  > {
    const paths = desktopPaths((name) => app.getPath(name as Parameters<typeof app.getPath>[0]));

    await ensurePaths(paths);

    const built = await buildSpawnSpec(
      { bundlePath, watchdogPath: this.layout.watchdogPath },
      paths,
      existsSync,
      this.deps.appPath,
      this.homeDir,
    );

    if (!built.ok) {
      return {
        ok: false,
        failure: {
          kind: "start-failed",
          detail: built.reason,
          engineDir: path.dirname(bundlePath),
          logPath: this.layout.logsDir,
        },
      };
    }

    return { ok: true, spec: built.spec };
  }
}

/**
 * Wire the runtime for this window: verify, register channels, start D4.
 *
 * @param deps the shell's facts and callbacks
 */
export async function startRuntimeShell(deps: RuntimeShellDeps): Promise<void> {
  const layout = computeRuntimeLayout({
    isPackaged: app.isPackaged,
    appPath: deps.appPath,
    resourcesPath: process.resourcesPath,
    here: deps.here,
    userData: deps.userData,
    logsDir: deps.logsDir,
  });
  const controller = new RuntimeController(layout, deps);
  registerRuntimeChannels(deps.ipcMain, controller);
  // The history page's provider is the command client in `deps`, which exists
  // before the engine does, so the channel is answerable while the runtime is
  // still starting: a request then comes back as a refusal the page can show,
  // not as a missing handler.
  registerConversationHistoryIpc({ ipc: deps.ipcMain, invoke: deps.commands });
  // The topic index, for the same provider and the same reason: the parse lives in
  // the main process because the renderer may not value-import the Node packages,
  // and the handler is registered here so a request arriving before the engine is
  // ready is refused rather than missing.
  registerTopicIpc({ ipc: deps.ipcMain, invoke: deps.commands });

  // Compaction shares the command client with the two above, and for the same
  // reason: the client outlives any one page, so the channel is registered where
  // the runtime is assembled rather than where a page opens.
  registerCompactionIpc({ ipc: deps.ipcMain, invoke: deps.commands });

  // The two channels a page uses itself. Answerable before the engine is ready,
  // because the page mounts before the child is up: a draft it reads then is the
  // one from last time, and a send it makes comes back as a refusal it can show.
  registerConversationSendIpc({
    ipc: deps.ipcMain,
    send: (text, target) => controller.send(text, target),
  });
  registerConversationListIpc(deps.ipcMain, deps.commands);

  // The renderer's only way to reach this log. A page that cannot say anything
  // leaves a defect invisible in the file a support bundle collects.
  registerDiagIpc({ ipc: deps.ipcMain, log: (code, detail) => deps.onLog(code, detail) });
  // The answer to a waiting approval, on the same routing rule as a send: the
  // page holds the decision, and the main process has the command path. The
  // answer names its own agent and conversation because the request may belong
  // to a subagent, and the reader's current conversation is not that agent.
  registerApprovalAnswerIpc({
    ipc: deps.ipcMain,
    invoke: deps.commands,
    // Told only after a send that succeeded, so the waiting row leaves the live
    // set the moment it is answered instead of waiting for the engine to stop
    // listing it. Without this the bar stays up and can be pressed twice.
    onDelivered: deps.resolveApproval ?? (() => undefined),
  });
  if (deps.drafts !== undefined) {
    registerDraftIpc({ ipc: deps.ipcMain, channel: deps.drafts });
  }

  const plan = await prepareRuntime({ layout, appVersion: deps.appVersion });

  if (!plan.ok) {
    controller.fail(plan.failure);
    return;
  }

  controller.applyPlan(plan);

  const started = await startShellEngine({
    userData: deps.userData,
    appVersion: deps.appVersion,
    appPath: deps.appPath,
    bundlePath: plan.bundlePath,
    watchdogPath: plan.watchdogPath,
    onLog: deps.onLog,
    onCrash: deps.onCrash,
    quitSupervisor: deps.quitSupervisor,
    ...(plan.state.engineHomeDir === undefined ? {} : { engineHomeDir: plan.state.engineHomeDir }),
    onHost: (host) => {
      // Publication order is load-bearing. The composition root owns the command
      // path -- it disposes the previous command service and builds the pool for
      // this engine -- and the pair the shell shows is resolved through that path,
      // so it has to learn about the host first. Resolving before that asks a
      // command service that does not exist yet; the pair resolution retries while
      // the channel reports no connection, so it would usually recover, but a first
      // launch should not depend on that retry.
      deps.onHost(host);
      controller.attach(
        host,
        plan.externalInvalid === undefined
          ? undefined
          : `External engine unavailable; using the bundled engine (${plan.externalInvalid.reason}).`,
      );
    },
  });

  if (!started.ok) {
    // A window on its way out is not shown a failure page for a process it
    // deliberately stopped. Every other outcome is published the same way a
    // restart's failure is, so a refused home looks identical however it was
    // reached.
    if (started.reason !== "abandoned") {
      await controller.reportStartFailure(started, path.dirname(plan.bundlePath));
    }

    deps.onHost(null);
    return;
  }
}

/** Re-export for `main.ts` typing without importing D4 twice. */
export type { ShellEngineDeps };
