/**
 * The settings page's engine-home channels: discover, choose, confirm.
 *
 * Why three channels and not one settings endpoint
 *   The three requests have three different effects. Discovery reads the current
 *   home and the offered candidates through the shared model and activates
 *   nothing. The native chooser returns a directory and activates nothing.
 *   Only confirmation runs the start-then-persist transaction, which restarts
 *   the engine and writes the choice. Keeping them apart means the two
 *   read-only paths cannot accidentally adopt a directory because a page passed
 *   the wrong verb.
 *
 * Why the decode lives here and not in the renderer
 *   The payload crossed `ipcRenderer.invoke`, so this process cannot tell a
 *   renderer bug from a hostile one. Only the documented fields are read, a
 *   relative path is refused instead of being resolved against this process's
 *   working directory, and a malformed request never reaches the transaction.
 *
 * Why the picked folder is remembered here
 *   The native chooser is the only source of a picked candidate. The renderer
 *   receives the chosen path so it can acknowledge the choice, but discovery
 *   reads the copy this module recorded, not the renderer's string: a payload
 *   naming an arbitrary directory would let a compromised renderer offer a
 *   folder the user never chose. Confirmation then names a candidate the
 *   discovery returned, and the transaction refuses anything else.
 *
 * Why the dialog is a dependency
 *   The native chooser cannot run under the unit test environment, and the
 *   decision under test is what the channel does with its answer, not what
 *   Electron paints. The shell passes the one production implementation; a test
 *   passes a function that answers with a directory or a cancellation.
 */

import path from "node:path";

import { dialog, type BrowserWindow } from "electron";

import {
  HOME_SETTINGS_CHANNELS,
  type HomeConfirmReply,
  type HomeConfirmRequest,
  type HomeDiscoverReply,
  type HomePickReply,
} from "../../shared/bridge.js";
import {
  homeSwitchDetail,
  homeSwitchFailureKind,
  type HomeSettings,
  type HomeSwitchResult,
} from "./home-settings.js";

/** The slice of `ipcMain` this registrar needs, so a test can pass a fake. */
export interface HomeSettingsIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/** What the runtime injects into the registrar. */
export interface HomeSettingsIpcDeps {
  readonly ipc: HomeSettingsIpcMain;
  /** The one home transaction the runtime holds. */
  readonly homes: Pick<HomeSettings, "discover" | "adopt">;
  /** Opens the platform chooser; `null` means the user dismissed it. */
  readonly chooseDirectory: () => Promise<string | null>;
  /**
   * Whether a request came from the one window this runtime serves.
   *
   * Home settings can restart the engine and open a native directory chooser,
   * so an untrusted frame must be refused before either happens. The caller
   * supplies the exact sender comparison; this module does not import Electron
   * and cannot decide what a window is.
   */
  readonly isTrustedSender: (sender: unknown) => boolean;
  /** Written where the transaction already reports its own failures. */
  readonly onLog?: (code: string, detail: Record<string, unknown>) => void;
}

/** The refusal for a payload that is not one of the documented requests. */
export const HOME_BAD_REQUEST = "the home settings request is malformed" as const;

/** The refusal for a request from a window this runtime does not serve. */
export const HOME_UNTRUSTED_SENDER =
  "the home settings request did not come from this window" as const;

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a value is an absolute path.
 *
 * An empty or relative string is not a directory this channel will name: the
 * transaction persists the string it is given, and a relative one would resolve
 * against the shell here and against the child at spawn. The two answers would
 * disagree about which directory was selected.
 *
 * @param value any value
 * @returns whether it can be a home path
 */
function isAbsolutePath(value: unknown): value is string {
  return typeof value === "string" && value !== "" && path.isAbsolute(value);
}

/**
 * Read a confirmation off the wire.
 *
 * The path is required and must be absolute. Whether it is one of the offered
 * candidates is a question for the transaction, not for this decoder: the
 * refusal has to come from the discovery the page rendered.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the narrow request, or `null` when it is not one
 */
export function readHomeConfirmRequest(raw: unknown): HomeConfirmRequest | null {
  if (!isRecord(raw)) return null;

  const target = raw["path"];

  return isAbsolutePath(target) ? { path: target } : null;
}

/** The discovery decoder's refusal, with a stable reason for the page. */
function badDiscoverRequest(): HomeDiscoverReply {
  return { ok: false, reason: "bad-request", detail: HOME_BAD_REQUEST };
}

/** The confirmation decoder's refusal, with no home read into force. */
function badConfirmRequest(): HomeConfirmReply {
  return { ok: false, reason: "bad-request", home: null, detail: HOME_BAD_REQUEST };
}

/** A readable message for a caught value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Turn the transaction's result into the page's reply.
 *
 * The shared failure sentence is reused so the picker on the failure page and
 * this section cannot describe the same outcome in two different ways. What is
 * added here is the machine-readable half a UI needs: the reason, the runtime
 * failure kind, the refusal code, and whether the previous engine came back.
 *
 * @param result what the transaction decided
 * @returns the reply the renderer reads
 */
export function homeConfirmReply(result: HomeSwitchResult): HomeConfirmReply {
  if (result.ok) return { ok: true, home: result.home };

  const detail = homeSwitchDetail(result);
  const base = {
    ok: false as const,
    reason: result.reason,
    home: result.home,
    detail,
    failureKind: homeSwitchFailureKind(result),
  };

  if (result.reason === "refused") return { ...base, refusal: result.refusal };
  if (result.reason === "closed") return base;

  return {
    ...base,
    restored: result.restored,
    ...(result.restoreDetail === undefined ? {} : { restoreDetail: result.restoreDetail }),
  };
}

/** Run a discovery without enabling a candidate. */
async function discover(
  homes: HomeSettingsIpcDeps["homes"],
  pickedHome: string | null,
): Promise<HomeDiscoverReply> {
  try {
    return { ok: true, discovery: await homes.discover(pickedHome) };
  } catch (error) {
    return { ok: false, reason: "read-failed", detail: messageOf(error) };
  }
}

/** Run the native chooser without touching the active home. */
async function pick(deps: HomeSettingsIpcDeps): Promise<HomePickReply> {
  let chosen: string | null;

  try {
    chosen = await deps.chooseDirectory();
  } catch (error) {
    return { ok: false, canceled: false, detail: messageOf(error) };
  }

  if (chosen === null) return { ok: false, canceled: true };

  if (!path.isAbsolute(chosen)) {
    deps.onLog?.("runtime.home.pick", { detail: "the chooser returned a relative path" });

    return {
      ok: false,
      canceled: false,
      detail: "The chosen directory is not an absolute path.",
    };
  }

  return { ok: true, path: chosen };
}

/** Run the transaction for one confirmed candidate. */
async function confirm(
  deps: HomeSettingsIpcDeps,
  request: HomeConfirmRequest,
): Promise<HomeConfirmReply> {
  try {
    return homeConfirmReply(await deps.homes.adopt(request.path));
  } catch (error) {
    // `adopt` answers with a value for every refusal it knows; a throw here is
    // this process's own failure. It is still a reply, because a rejected
    // `invoke` would reach the page as an indistinguishable transport error.
    return {
      ok: false,
      reason: "request-failed",
      home: null,
      detail: messageOf(error),
    };
  }
}

/** @param event the first handler argument @returns the sender it names, if any */
function senderOf(event: unknown): unknown {
  if (typeof event !== "object" || event === null) return undefined;

  return (event as { readonly sender?: unknown }).sender;
}

/** A refusal for a request from a window this runtime does not serve. */
function untrustedDiscover(): HomeDiscoverReply {
  return { ok: false, reason: "bad-request", detail: HOME_UNTRUSTED_SENDER };
}

/** A refusal for a request from a window this runtime does not serve. */
function untrustedPick(): HomePickReply {
  return { ok: false, canceled: false, detail: HOME_UNTRUSTED_SENDER };
}

/** A refusal for a request from a window this runtime does not serve. */
function untrustedConfirm(): HomeConfirmReply {
  return { ok: false, reason: "bad-request", home: null, detail: HOME_UNTRUSTED_SENDER };
}

/**
 * Register the three home-settings channels.
 *
 * Registration happens while the runtime is assembled, before the engine is
 * ready: discovery only reads directories, so it can answer then, and a
 * confirmation made before a verified bundle exists comes back as the
 * transaction's own start failure rather than a missing handler.
 *
 * @param deps the runtime's IPC registry, transaction and native chooser
 */
export function registerHomeSettingsIpc(deps: HomeSettingsIpcDeps): void {
  /** The folder the native chooser last returned; `null` before the first pick. */
  let pickedHome: string | null = null;

  deps.ipc.handle(HOME_SETTINGS_CHANNELS.discover, async (event, raw) => {
    if (!deps.isTrustedSender(senderOf(event))) return untrustedDiscover();

    // Discovery has nothing to say about a renderer-supplied directory: the only
    // picked candidate is the one the native chooser recorded below.
    if (raw !== undefined) return badDiscoverRequest();

    return discover(deps.homes, pickedHome);
  });

  deps.ipc.handle(HOME_SETTINGS_CHANNELS.pick, async (event, raw) => {
    if (!deps.isTrustedSender(senderOf(event))) return untrustedPick();

    // The chooser takes no request; a payload means the caller is not the page
    // this channel was built for, and opening a native dialog for it would be a
    // user-visible prompt triggered by a malformed call.
    if (raw !== undefined) {
      return { ok: false, canceled: false, detail: HOME_BAD_REQUEST } satisfies HomePickReply;
    }

    const reply = await pick(deps);

    if (reply.ok) pickedHome = reply.path;

    return reply;
  });

  deps.ipc.handle(HOME_SETTINGS_CHANNELS.confirm, async (event, raw) => {
    if (!deps.isTrustedSender(senderOf(event))) return untrustedConfirm();

    const request = readHomeConfirmRequest(raw);

    return request === null ? badConfirmRequest() : confirm(deps, request);
  });
}

/**
 * Ask the platform for a directory the engine could keep its state in.
 *
 * The options match the failure page's home picker: the same title, the same
 * "use this" button and the same ability to create a directory. A settings
 * screen that offered a different chooser from the recovery screen would be two
 * answers to "choose an engine home".
 *
 * @param window the shell window the dialog belongs to, not a hidden window
 * @returns the chosen absolute path, or `null` when the user dismissed the dialog
 */
export async function showHomeDirectoryDialog(window: BrowserWindow): Promise<string | null> {
  const picked = await dialog.showOpenDialog(window, {
    title: "Choose a directory for the engine's data",
    buttonLabel: "Use this directory",
    properties: ["openDirectory", "createDirectory"],
  });

  return picked.canceled || picked.filePaths.length === 0 ? null : picked.filePaths[0]!;
}
