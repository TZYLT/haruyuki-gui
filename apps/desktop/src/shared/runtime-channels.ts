/**
 * The runtime channels and their payloads.
 *
 * They are declared once and consumed by three sides: the bridge allowlist
 * (preload), the main process's `ipcMain.handle` registrations, and the
 * renderer's error page. A second spelling would be a channel that looks
 * allowed but never receives anything.
 *
 * These are channels, not bridge members. `window.haruyuki` is frozen at
 * `invoke`, `on` and `channelAllowlist`; adding a channel is the permitted way
 * to grow the surface.
 */

import type { RuntimeFailure, RuntimeLogResult, RuntimeStatus } from "./runtime.js";

/** Ask for the current runtime status. */
export const RUNTIME_STATUS_CHANNEL = "bridge:control.runtime.status" as const;
/** Open the directory picker and attempt to use the chosen engine. */
export const RUNTIME_PICK_CHANNEL = "bridge:control.runtime.pick" as const;
/** Clear the external pick and return to the bundled engine. */
export const RUNTIME_RESET_CHANNEL = "bridge:control.runtime.reset" as const;
/** Main -> renderer: startup failed, show the runtime error page. */
export const RUNTIME_FAILED_CHANNEL = "bridge:control.runtime.failed" as const;
/**
 * Main -> renderer: the runtime's status changed after it was last asked.
 *
 * A push rather than a second request channel, because the window's watch stops
 * as soon as it reads a settled answer: a pair the runtime only learns later --
 * the conversation a first send bootstraps on a fresh home -- would otherwise
 * wait for a reload. The payload is the same `RuntimeStatus` the status channel
 * returns, so a reader has one shape to know.
 */
export const RUNTIME_CHANGED_CHANNEL = "bridge:control.runtime.changed" as const;
/** Open the log directory; failure is a value, not a silent success. */
export const RUNTIME_LOG_CHANNEL = "bridge:control.runtime.log" as const;
/**
 * The conflict page's two answers to a home it does not own.
 *
 * A takeover stops another window's engine, and a reconnect starts this window's
 * engine again in the home it was serving. Both need the main process -- the
 * renderer may neither signal a process nor spawn one -- and both are asked only
 * after the page's own inline confirmation, so this one channel carries the
 * question the confirmation already answered.
 */
export const RUNTIME_HOME_ACTION_CHANNEL = "bridge:control.runtime.home-action" as const;

/** Every runtime channel, frozen so a renderer cannot push into the allowlist. */
export const RUNTIME_CHANNELS = Object.freeze([
  RUNTIME_STATUS_CHANNEL,
  RUNTIME_PICK_CHANNEL,
  RUNTIME_RESET_CHANNEL,
  RUNTIME_FAILED_CHANNEL,
  RUNTIME_CHANGED_CHANNEL,
  RUNTIME_LOG_CHANNEL,
  RUNTIME_HOME_ACTION_CHANNEL,
]) as readonly string[];

/**
 * What the picker was opened for.
 *
 * The same channel and the same dialog serve two questions, because a second
 * channel would be a second answer to "let the user choose a directory". The
 * default is the engine bundle the page has always picked; `home` asks for the
 * directory the engine keeps its own state in.
 */
export interface RuntimePickRequest {
  readonly target?: "engine" | "home";
}

/** What the picker reports back. */
export type RuntimePickResult =
  | {
      readonly ok: true;
      /** The engine bundle's directory; unchanged by a home-only pick. */
      readonly engineDir: string;
      readonly engineVersion?: string;
      /** The home the next start will use, when the pick changed it. */
      readonly homeDir?: string;
    }
  | {
      readonly ok: false;
      readonly failureKind: RuntimeFailure["kind"];
      readonly detail?: string;
      /** The home the failure is about, when it is about one. */
      readonly homeDir?: string;
      /** The dialog was dismissed: nothing failed, and the page must not change. */
      readonly canceled?: true;
    };

/** What resetting to the bundled engine reports back. */
export type RuntimeResetResult =
  { readonly ok: true } | { readonly ok: false; readonly detail: string };

/** Which conflict-page answer is being asked for. */
export type RuntimeHomeAction = "take-over" | "reconnect";

/** The payload of the home-action channel. */
export interface RuntimeHomeActionRequest {
  readonly action: RuntimeHomeAction;
  /**
   * The directory the page is looking at, when the failure named one.
   *
   * Sent rather than trusted: the main process falls back to the home it would
   * use itself when this is absent or not an absolute path, because a renderer
   * that named a relative directory could make the shell start somewhere it
   * never meant to.
   */
  readonly home?: string;
}

/** Why a conflict-page answer did not produce a running engine. */
export type RuntimeHomeActionRefusal =
  | "no-home"
  | "no-holder"
  | "no-engine-pid"
  | "engine-pid-is-host"
  | "identity-not-proven"
  | "kill-failed"
  | "start-failed";

/** What the conflict page's answer did. */
export type RuntimeHomeActionResult =
  | {
      readonly ok: true;
      /** `killed`/`already-gone` for a takeover, `restarted` for a reconnect. */
      readonly outcome: "killed" | "already-gone" | "restarted";
    }
  | {
      readonly ok: false;
      readonly code: RuntimeHomeActionRefusal;
      readonly detail: string;
    };

/**
 * Narrow the home-action payload.
 *
 * An unknown action is refused rather than defaulted: the two actions differ in
 * whether a process is stopped, and a reader that guessed would either kill
 * something nobody confirmed or reconnect when a takeover was meant.
 *
 * @param raw the second IPC argument
 * @returns the request, or `null` when it names no action this build knows
 */
export function readRuntimeHomeAction(raw: unknown): RuntimeHomeActionRequest | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as { action?: unknown; home?: unknown };

  if (record.action !== "take-over" && record.action !== "reconnect") return null;

  return {
    action: record.action,
    ...(typeof record.home === "string" && record.home.trim() !== "" ? { home: record.home } : {}),
  };
}

/** The payload accepted by the status channel; `full` asks for a tree check. */
export interface RuntimeStatusRequest {
  readonly full?: boolean;
}

/** The four methods the shell's runtime controller must offer. */
export interface RuntimeChannelHost {
  status(): Promise<RuntimeStatus>;
  pick(request?: RuntimePickRequest): Promise<RuntimePickResult>;
  reset(): Promise<RuntimeResetResult>;
  log(): Promise<RuntimeLogResult>;
}

/**
 * The slice of `ipcMain` this registrar needs; fakeable in tests.
 *
 * The listener takes the request argument Electron puts after the event. Only
 * the picker reads it; the other three channels are request-free.
 */
export interface RuntimeIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
}

/**
 * Register the four request/response channels.
 *
 * `failed` and `changed` are deliberately not registered: they are pushes from
 * main to renderer, sent by the runtime controller through `webContents.send`,
 * not requests.
 *
 * @param ipcMain the main process's IPC registry
 * @param host the controller that owns the answers
 */
export function registerRuntimeChannels(ipcMain: RuntimeIpcMain, host: RuntimeChannelHost): void {
  ipcMain.handle(RUNTIME_STATUS_CHANNEL, () => host.status());
  ipcMain.handle(RUNTIME_PICK_CHANNEL, (_event, request) => host.pick(pickRequestOf(request)));
  ipcMain.handle(RUNTIME_RESET_CHANNEL, () => host.reset());
  ipcMain.handle(RUNTIME_LOG_CHANNEL, () => host.log());
}

/**
 * Read a picker request off the wire.
 *
 * The payload crosses a process boundary, so an unknown or malformed one means
 * the engine picker rather than a throw: the request only chooses which
 * question the dialog asks, and the documented default is the one the page has
 * always sent.
 *
 * @param raw the second IPC argument
 * @returns the request, defaulted when it is not one
 */
function pickRequestOf(raw: unknown): RuntimePickRequest {
  if (typeof raw !== "object" || raw === null) return {};

  const target = (raw as { target?: unknown }).target;

  return target === "home" ? { target: "home" } : {};
}
