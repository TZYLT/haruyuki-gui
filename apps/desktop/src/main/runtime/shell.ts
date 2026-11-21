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

import type { CrashRecord } from "../crash/records.js";
import { classifyStartFailure, type EngineStartFailureFacts } from "../home-conflict.js";
import { desktopPaths, buildSpawnSpec, ensurePaths } from "../host-port.js";
import { startEngineHost, type EngineHost } from "../supervision/engine-host.js";
import { startShellEngine, type ShellEngineDeps } from "../supervision/engine-lifecycle.js";
import type { SupervisionLog } from "../supervision/errors.js";
import type { QuitSupervisor } from "../supervision/quit.js";
import {
  RUNTIME_FAILED_CHANNEL,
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
import { openLogsDirectory } from "./log.js";
import { computeRuntimeLayout, type RuntimeLayout } from "./layout.js";
import { selectBundle } from "./selection.js";
import { readRuntimeState, writeRuntimeState } from "./state.js";
import { prepareRuntime, type RuntimePlan } from "./startup.js";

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
}

/** The controller behind the runtime channels. */
class RuntimeController implements RuntimeChannelHost {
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

    const lock = await this.currentLockVersion();
    const mismatch =
      lock !== undefined && location.version !== undefined && location.version !== lock;

    if (mismatch) {
      const confirm = await dialog.showMessageBox(this.deps.window, {
        type: "warning",
        buttons: ["Cancel", "Use anyway"],
        defaultId: 0,
        cancelId: 0,
        title: "Untested engine version",
        message: `This engine is ${location.version}; the bundled engine is ${lock}.`,
        detail: "It may write state this app cannot read. Use it only if you trust the directory.",
      });

      if (confirm.response !== 1) {
        return {
          ok: false,
          failureKind: "start-failed",
          detail: "Cancelled at the version warning.",
        };
      }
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
    rememberShellConversation(null);

    this.statusValue = {
      phase: "failed",
      failure,
      appVersion: this.deps.appVersion,
    };
    sendFailed(this.deps.window, failure);
  }

  /** Publish a host as ready and start resolving which conversation it shows. */
  ready(host: EngineHost, externalNotice?: string): void {
    this.host = host;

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
   * Ask the engine which agent and conversation to show, exactly once.
   *
   * @param generation the ready transition this answer belongs to
   * @returns a promise that settles the pair; it never rejects
   */
  private settleConversation(generation: number): Promise<void> {
    const invoke = this.deps.commands;

    const answer =
      invoke === undefined
        ? Promise.resolve<RuntimeConversation | null>(null)
        : resolveShellConversation(invoke);

    return answer.then(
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

    rememberShellConversation(pair);
    this.statusValue = { ...current, conversation: pair };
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

    if (this.host !== null) {
      const spec = await this.buildSpec(bundlePath);

      if (!spec.ok) return { ok: false, failure: spec.failure };

      const result = await this.host.restartWithSpec(spec.spec);

      if (!result.ok) {
        const failure = await this.failureOfStart(result, engineDir);
        this.fail(failure);
        return { ok: false, failure };
      }

      this.ready(result.host);
      this.deps.onHost(result.host);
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

    this.ready(result.host);
    this.deps.onHost(result.host);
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

  /** Read the bundled lock version for the "untested combination" warning. */
  private async currentLockVersion(): Promise<string | undefined> {
    try {
      const text = await readFileText(this.layout.lockPath);
      const parsed: unknown = JSON.parse(text);

      if (typeof parsed === "object" && parsed !== null) {
        const version = (parsed as Record<string, unknown>)["engineVersion"];

        return typeof version === "string" ? version : undefined;
      }
    } catch {
      return undefined;
    }

    return undefined;
  }
}

/** Read a small file without importing the async fs module twice. */
async function readFileText(file: string): Promise<string> {
  const { readFile } = await import("node:fs/promises");

  return readFile(file, "utf8");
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
    onHost: (host) =>
      controller.attach(
        host,
        plan.externalInvalid === undefined
          ? undefined
          : `External engine unavailable; using the bundled engine (${plan.externalInvalid.reason}).`,
      ),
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

  // The first start is the one moment the composition root has to learn about
  // the host: the command path builds its channel pool from it, and waiting for
  // a status poll would leave a ready engine with no command surface. Restarts
  // already publish through `RuntimeController`'s own `onHost`.
  deps.onHost(started.host);
}

/** Send the failure after the page can receive it. */
function sendFailed(window: BrowserWindow, failure: RuntimeFailure): void {
  if (window.isDestroyed()) return;

  const send = (): void => {
    if (!window.isDestroyed()) {
      window.webContents.send(RUNTIME_FAILED_CHANNEL, failure);
    }
  };

  if (window.webContents.isLoading()) {
    window.webContents.once("did-finish-load", send);
  } else {
    send();
  }
}

/** Re-export for `main.ts` typing without importing D4 twice. */
export type { ShellEngineDeps };
