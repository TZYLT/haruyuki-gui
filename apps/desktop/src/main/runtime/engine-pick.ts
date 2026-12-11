/**
 * Choosing what the runtime runs: an engine bundle, an engine home, or neither.
 *
 * Three of the runtime's answers are a directory question, and all three end the
 * same way -- a start through the controller's own transaction -- so they live
 * together here instead of inside the controller. What moved is the decision, not
 * the transaction: the picker validates what it was given, asks before a version
 * this app has not verified can write state, and persists its choice; the
 * controller still owns the start and publishes its outcome.
 *
 * Every effect is injected. The native dialog, the bundle inspection, the
 * version warning, the state file and the start itself are ports, which is what
 * lets the decision table be tested without an Electron process.
 */

import path from "node:path";

import type { BrowserWindow } from "electron";

import type { RuntimeFailure, RuntimeSource } from "../../shared/runtime.js";
import type { RuntimePickResult, RuntimeResetResult } from "../../shared/runtime-channels.js";
import { homeSwitchDetail, homeSwitchFailureKind, type HomeSwitchResult } from "./home-settings.js";
import type { RuntimeStateRead, RuntimeStateV1 } from "./state.js";

/** The state file operations this module needs. */
export interface EnginePickState {
  /** Read the persisted runtime state. */
  read(): Promise<RuntimeStateRead>;
  /** Write the persisted runtime state. */
  write(state: RuntimeStateV1): Promise<void>;
}

/** A bundle choice, as the start transaction receives it. */
export interface EngineChoice {
  readonly bundlePath: string;
  readonly engineDir: string;
  readonly source: RuntimeSource;
  readonly version: string | undefined;
  /** The home the new engine should run in. */
  readonly home: string;
}

/** What the picker needs from the runtime it is picking for. */
export interface EnginePickDeps {
  /** The window a native dialog belongs to. */
  readonly window: BrowserWindow;
  /** The home a chosen bundle should start in. */
  readonly currentHome: () => string;
  /** The home the user explicitly chose, when one was. */
  readonly explicitHome: () => string | undefined;
  /** The engine directory in force, for the answer's payload. */
  readonly engineDir: () => string | undefined;
  /** The bundle in force, for the answer's payload. */
  readonly bundlePath: () => string | undefined;
  /** Start with one choice; the caller owns the runtime's state and publication. */
  readonly start: (choice: EngineChoice) => Promise<StartAttempt>;
  /** Change the home and start there; the transaction is `HomeSettings`'. */
  readonly recoverHome: (home: string) => Promise<HomeSwitchResult>;
  /** Open the directory dialog for an engine bundle. */
  readonly showEngineDialog: (window: BrowserWindow) => Promise<EngineDialogResult>;
  /** Inspect a directory the user chose as an engine bundle. */
  readonly inspectBundle: (directory: string) => Promise<BundleSelection>;
  /** Ask before a version this app was not verified against is used. */
  readonly confirmVersion: (version: string | undefined) => Promise<boolean>;
  /** Open the directory dialog for an engine home. */
  readonly showHomeDialog: (window: BrowserWindow) => Promise<string | null>;
  /** The persisted runtime state. */
  readonly state: EnginePickState;
}

/** What a start attempt reported. */
export type StartAttempt =
  { readonly ok: true } | { readonly ok: false; readonly failure: RuntimeFailure };

/** What the bundle dialog answered. */
export interface EngineDialogResult {
  readonly canceled: boolean;
  readonly filePaths: readonly string[];
}

/** What inspecting one directory found. */
export type BundleSelection =
  | {
      readonly kind: "selected";
      readonly location: {
        readonly source: RuntimeSource;
        readonly engineDir: string;
        readonly bundlePath: string;
        readonly version?: string;
      };
      readonly externalInvalid?: { readonly reason: string };
    }
  | { readonly kind: "missing"; readonly reason: string };

/** The sentence an invalid external pick is answered with. */
const NOT_AN_ENGINE = "The selected directory is not a usable external engine.";

/**
 * Ask for an engine bundle, validate it, confirm an untested version and start.
 *
 * The picker must never fall through to the bundled branch: passing the chosen
 * directory as both roots would accept an invalid external pick as "bundled",
 * persist it as external and then start it. Only a real external location is
 * allowed here.
 *
 * @param deps the dialogs, the state file and the start transaction
 * @returns the pick result, including the failure the page should show
 */
export async function pickEngineBundle(deps: EnginePickDeps): Promise<RuntimePickResult> {
  const picked = await deps.showEngineDialog(deps.window);

  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: false, failureKind: "missing-bundle", detail: "No directory selected." };
  }

  const chosen = picked.filePaths[0];

  if (chosen === undefined) {
    return { ok: false, failureKind: "missing-bundle", detail: "No directory selected." };
  }

  const selected = await deps.inspectBundle(chosen);

  if (selected.kind === "missing") {
    return { ok: false, failureKind: "missing-bundle", detail: selected.reason };
  }

  const { location } = selected;

  if (location.source !== "external") {
    return {
      ok: false,
      failureKind: "external-invalid",
      detail: selected.externalInvalid?.reason ?? NOT_AN_ENGINE,
    };
  }

  // A version this app was not verified against may write state it cannot read,
  // so the user is asked before the restart rather than after the damage.
  if (!(await deps.confirmVersion(location.version))) {
    return {
      ok: false,
      failureKind: "start-failed",
      detail: "Cancelled at the version warning.",
    };
  }

  const read = await deps.state.read();
  const state = {
    ...read.state,
    externalEngineDir: location.engineDir,
    ...(location.version === undefined ? {} : { externalEngineVersion: location.version }),
  };

  await deps.state.write(state).catch(() => undefined);

  const result = await deps.start({
    bundlePath: location.bundlePath,
    engineDir: location.engineDir,
    source: "external",
    version: location.version,
    home: deps.currentHome(),
  });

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
 * Ask for another home and restart there.
 *
 * `recover` is the transaction, not discovery adoption: an empty directory has no
 * markers yet and is exactly what a user picks when the current home cannot be
 * used, so it must not be refused for not being an offered candidate.
 *
 * @param deps the home dialog, the transaction and the current selection
 * @returns the pick result, including the failure the page should show
 */
export async function pickHomeDirectory(deps: EnginePickDeps): Promise<RuntimePickResult> {
  const chosen = await deps.showHomeDialog(deps.window);
  const explicit = deps.explicitHome();

  if (chosen === null) {
    return {
      ok: false,
      failureKind: "home-in-use",
      detail: "No directory selected.",
      canceled: true,
      ...(explicit === undefined ? {} : { homeDir: explicit }),
    };
  }

  const result = await deps.recoverHome(path.resolve(chosen));

  if (!result.ok) {
    return {
      ok: false,
      failureKind: homeSwitchFailureKind(result),
      detail: homeSwitchDetail(result),
      homeDir: result.home,
    };
  }

  const engineDir = deps.engineDir();
  const bundlePath = deps.bundlePath();

  return {
    ok: true,
    engineDir: engineDir ?? (bundlePath === undefined ? "" : path.dirname(bundlePath)),
    homeDir: result.home,
  };
}

/**
 * Clear the external pick and start the bundled engine again.
 *
 * @param deps the state file, the bundled layout and the start transaction
 * @returns the reset result
 */
export async function resetToBundled(deps: {
  readonly statePath: string;
  readonly bundled: { readonly bundlePath: string; readonly engineDir: string };
  readonly currentHome: () => string;
  readonly start: (choice: EngineChoice) => Promise<StartAttempt>;
  readonly state: EnginePickState;
}): Promise<RuntimeResetResult> {
  const read = await deps.state.read();
  const { externalEngineDir: _dir, externalEngineVersion: _version, ...rest } = read.state;

  await deps.state.write(rest).catch(() => undefined);

  const result = await deps.start({
    bundlePath: deps.bundled.bundlePath,
    engineDir: deps.bundled.engineDir,
    source: "bundled",
    version: undefined,
    home: deps.currentHome(),
  });

  return result.ok ? { ok: true } : { ok: false, detail: result.failure.detail };
}
