/**
 * The `ipcMain` side of D3's channels.
 *
 * Kept out of `main.ts` for the same reason `main.ts` is kept out of every other
 * module: the composition root wires, it does not parse. This module also takes
 * its `ipc` as an argument rather than importing `ipcMain`, so the accept and
 * deny paths are unit-testable without an Electron process.
 *
 * Five handlers, six channels:
 *   submit   receives the renderer's control frames and hands the string to the
 *            host, which feeds it to the current session's sender; a frame an
 *            injected consumer takes first never reaches the host
 *   ack      terminal byte acknowledgement; transport-level, never a frame
 *   layout   C4's write-back; absent implementation is an explicit refusal, not
 *            a silent success
 *   state    C4's read-back; the same refusal when the wiring is not ready, so
 *            the renderer can tell "not mounted yet" from an empty document
 *   ping     D1's existing probe; D3 supplies the handler D1 never wrote
 *
 * The display-preference pair is registered by {@link registerPrefsIpc} instead of
 * by {@link registerBridgeIpc}: its provider is the preferences store, which the
 * composition root has to read before the window loads, while the handlers above
 * are registered once with the bridge host. The handler bodies stay in this file
 * so the two reads and two writes of the shell's persisted state are reviewed
 * together.
 */

import type { LayoutState } from "@haruyuki/protocol";

import {
  BRIDGE_CHANNEL_NAMES,
  asPrefTheme,
  asPrefThemePreset,
  isPrefFontScale,
  type PrefFontScale,
  type PrefTheme,
  type PrefThemePreset,
  type PrefsSaveReply,
  type PrefsStateReply,
} from "../../shared/bridge.js";
import {
  readPrefRenderMath,
  readPrefSystemReminders,
  readRailScope,
  readRailVisibility,
  type PrefsRenderMath,
  type PrefsSystemReminders,
  type RailPreferenceScope,
  type RailVisibility,
} from "../../shared/channels/settings.js";
import { APP_PING, FRAME_SUBMIT, LAYOUT_SAVE, TERMINAL_ACK } from "./channels.js";
import type { BridgeSessionHost } from "./types.js";

/**
 * The layout read-back channel.
 *
 * Read from the shared table instead of being spelled a second time: the
 * preload's allowlist and this handler must agree exactly, and two literals are
 * two chances to drift. (`channels.ts` stays the home of D3's frame pipes; this
 * channel belongs to C4's read path.)
 */
export const LAYOUT_STATE = BRIDGE_CHANNEL_NAMES.layoutState;

/** The explicit refusal when C4's `LayoutChannel` has not been injected. */
export const LAYOUT_UNAVAILABLE = "LAYOUT_UNAVAILABLE" as const;

/**
 * The preferences channels, read from the shared table for the same reason
 * {@link LAYOUT_STATE} is: a second literal is a second chance to drift.
 */
export const PREFS_STATE = BRIDGE_CHANNEL_NAMES.prefsState;
export const PREFS_SAVE = BRIDGE_CHANNEL_NAMES.prefsSave;

/** The refusal when the preferences store has not been assembled. */
export const PREFS_UNAVAILABLE = "PREFS_UNAVAILABLE" as const;

/**
 * The sentence a refused preference write carries back to the renderer.
 *
 * The shell owns the wording because only the shell knows which arm refused; the
 * renderer draws whatever sentence it is given, so a channel that never answered
 * and a file that could not be written do not have to look the same. It names no
 * particular switch, because the same refusal covers every display preference the
 * channel carries.
 */
export const PREFS_WRITE_REFUSED_MESSAGE = "Your display preference could not be saved." as const;

/** The refusal for a malformed IPC payload. */
export const BAD_PAYLOAD = "BAD_PAYLOAD" as const;

/** The slice of `ipcMain` this module uses. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

/**
 * The store surface the preference handlers need.
 *
 * Structural rather than the desktop module's own type, so this file stays free
 * of the store's assembly and a test can pass two functions.
 */
export interface PrefsChannelLike {
  /** The stored density, or `null` when nothing usable is stored. */
  fontScale(): PrefFontScale | null;
  /** Store one density; the store decides when the file lands. */
  setFontScale(value: PrefFontScale): void;
  /**
   * The stored theme combination, or `null` when nothing usable is stored.
   *
   * Both axes or neither: a mode read from the file next to a contrast invented
   * here would be a combination the user never chose.
   */
  theme(): PrefTheme | null;
  /** Store a mode and a contrast; the store decides when the file lands. */
  setTheme(value: PrefTheme): void;
  /** The stored tone preset, or `null` when nothing usable is stored. */
  themePreset?(): PrefThemePreset | null;
  /** Store one tone preset; the store decides when the file lands. */
  setThemePreset?(value: PrefThemePreset): void;
  /**
   * The stored rail visibility for the pair a request names.
   *
   * The scope carries the canonical home token beside the agent id: two homes
   * can host an agent with the same id, so the pair -- not the agent alone -- is
   * what a rail arrangement belongs to. A request that names no home is the
   * legacy read an upgraded file falls back on.
   *
   * @param scope the home and agent the request named
   * @returns both sides' visibility
   */
  rails?(scope?: RailPreferenceScope): RailVisibility;
  /** Store one rail arrangement for the pair a request names. */
  setRails?(value: RailVisibility, scope?: RailPreferenceScope): Promise<boolean>;
  /**
   * The stored reminder switch, or `null` when nothing usable is stored.
   *
   * Optional like the rail pair, and for the same reason: the handler's deps are
   * the store's surface, and a store assembled without this preference must
   * refuse the write explicitly instead of accepting one that goes nowhere.
   */
  systemReminders?(): PrefsSystemReminders | null;
  /**
   * Store one reminder switch and answer what the store reads back.
   *
   * `null` means the write did not land: the previous value is what the next
   * read returns, and the renderer must keep showing it.
   */
  setSystemReminders?(show: boolean): Promise<PrefsSystemReminders | null>;
  /**
   * The stored render-math switch, or `null` when nothing usable is stored.
   *
   * Optional for the same reason the reminder pair is: a store assembled without
   * this preference must refuse the write explicitly instead of accepting one
   * that goes nowhere.
   */
  renderMath?(): PrefsRenderMath | null;
  /**
   * Store one render-math switch and answer what the store reads back.
   *
   * `null` means the write did not land: the previous value is what the next
   * read returns, and the renderer must keep showing it.
   */
  setRenderMath?(render: boolean): Promise<PrefsRenderMath | null>;
}

/** What the preferences registrar takes. */
export interface PrefsIpcDeps {
  readonly ipc: IpcMainLike;
  /** `null` while the store is absent: an explicit refusal, not a silent no-op. */
  readonly prefs: PrefsChannelLike | null;
  /** Notified when display theme or tone preset is saved at runtime. */
  readonly onThemeChange?: (theme: PrefTheme, themePreset: PrefThemePreset) => void;
}

/** What the composition root injects. */
export interface BridgeIpcDeps {
  readonly ipc: IpcMainLike;
  readonly host: BridgeSessionHost;
  /** C4's `LayoutChannel.handleSave`; absent until C4 lands. */
  readonly layoutSave?: (request: unknown) => Promise<unknown> | unknown;
  /** C4's `LayoutChannel.handleState`; absent until the layout wiring is ready. */
  readonly layoutState?: () => LayoutState;
  /**
   * The consumer for a control frame the submit path does not own.
   *
   * The submit path is a renderer-bound sender: handing it a request frame
   * numbers the frame and sends it back to the renderer it came from. A
   * producer that answers such a request has to take it here instead.
   *
   * It receives the payload string exactly as it arrived and reports whether it
   * consumed the frame; `true` stops the frame from reaching the host, `false`
   * leaves the submit path as it is. Absent means every frame takes that path.
   */
  readonly onControlFrame?: (payload: string) => boolean;
}

/** The reply every handler returns; `ok:false` is a refusal, never a throw. */
export interface IpcReply {
  readonly ok: boolean;
  readonly code?: string;
}

/**
 * Register the four handlers once.
 *
 * @returns an idempotent disposer; calling it twice removes nothing the second
 *   time, which is what a reload/teardown path needs
 */
export function registerBridgeIpc(deps: BridgeIpcDeps): () => void {
  const { host, ipc, layoutSave, layoutState, onControlFrame } = deps;

  ipc.handle(FRAME_SUBMIT, (_event, payload) => {
    if (typeof payload !== "string") return { ok: false, code: BAD_PAYLOAD };

    // Asked first, and only when injected: a frame a producer answers here must
    // not reach the submit path, which would number it and send it back to the
    // renderer that asked. A hook that cannot answer leaves the frame alone -
    // the existing path is the one every frame took before this hook existed.
    if (onControlFrame !== undefined && consumed(onControlFrame, payload)) return { ok: true };

    host.submit(payload);

    return { ok: true };
  });

  ipc.handle(TERMINAL_ACK, (_event, payload) => {
    const ack = readAck(payload);

    if (ack === null) return { ok: false, code: BAD_PAYLOAD };

    host.ack(ack.terminalId, ack.bytes);

    return { ok: true };
  });

  ipc.handle(LAYOUT_SAVE, async (_event, request) => {
    if (layoutSave === undefined) return { ok: false, code: LAYOUT_UNAVAILABLE };

    try {
      return await layoutSave(request);
    } catch (error) {
      // The failure is the renderer's answer; log the detail here so an IPC
      // serialization or handler throw is never silently swallowed.
      console.error("[bridge] layoutSave failed", error);
      return { ok: false, code: "LAYOUT_SAVE_FAILED" };
    }
  });

  ipc.handle(LAYOUT_STATE, () => {
    if (layoutState === undefined) return { ok: false, code: LAYOUT_UNAVAILABLE };

    try {
      return layoutState();
    } catch {
      // A thrown provider would reject the renderer's invoke() and surface as
      // an unhandled rejection; a refusal code keeps the call answerable.
      return { ok: false, code: "LAYOUT_STATE_FAILED" };
    }
  });

  ipc.handle(APP_PING, () => ({ ok: true }));

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;

    for (const channel of [FRAME_SUBMIT, TERMINAL_ACK, LAYOUT_SAVE, LAYOUT_STATE, APP_PING]) {
      ipc.removeHandler(channel);
    }
  };
}

/**
 * Register the display-preference pair.
 *
 * Separate from {@link registerBridgeIpc} because the provider is assembled by the
 * composition root after the store has been read, but the same envelope: an absent
 * provider is an explicit refusal, and a malformed write is `BAD_PAYLOAD` rather
 * than a stored value. The read reports what is stored and never invents a
 * default, so the value the renderer paints with stays the one it was given.
 *
 * @param deps the two handlers' IPC object and the store surface, or `null`
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerPrefsIpc(deps: PrefsIpcDeps): () => void {
  const { ipc, prefs, onThemeChange } = deps;

  ipc.handle(PREFS_STATE, (_event, request): PrefsStateReply => {
    if (prefs === null) return { ok: false, code: PREFS_UNAVAILABLE };

    const fontScale = prefs.fontScale();
    const theme = prefs.theme();
    const themePreset = prefs.themePreset?.() ?? null;
    const wantsRails =
      typeof request === "object" &&
      request !== null &&
      "rails" in request &&
      request.rails === true;
    const rails = wantsRails ? prefs.rails?.(readRailScope(request)) : undefined;
    const systemReminders = prefs.systemReminders?.() ?? null;
    const renderMath = prefs.renderMath?.() ?? null;

    // An absent field rather than `"m"` or `"light"`: the defaults are the token
    // layer's, and a second copy here would be a default that drifts from the
    // stylesheet. Spreading keeps the reply's shape exactly "what is stored".
    return {
      ok: true,
      ...(fontScale === null ? {} : { fontScale }),
      ...(theme === null ? {} : { theme }),
      ...(themePreset === null ? {} : { themePreset }),
      ...(rails === undefined ? {} : { rails }),
      ...(systemReminders === null ? {} : { systemReminders }),
      ...(renderMath === null ? {} : { renderMath }),
    };
  });

  ipc.handle(PREFS_SAVE, (_event, request): PrefsSaveReply | Promise<PrefsSaveReply> => {
    if (prefs === null) return { ok: false, code: PREFS_UNAVAILABLE };

    if (typeof request === "object" && request !== null && "systemReminders" in request) {
      const reminder = readPrefSystemReminders(request.systemReminders);

      // One body per concern, as with rails: a payload that names the display
      // pair, the rails or the parser switch beside the reminder switch is
      // refused rather than half-applied, because a write that means two things
      // cannot be read back as one.
      if (
        reminder === null ||
        "fontScale" in request ||
        "theme" in request ||
        "themePreset" in request ||
        "rails" in request ||
        "renderMath" in request
      ) {
        return { ok: false, code: BAD_PAYLOAD };
      }

      const write = prefs.setSystemReminders;

      if (write === undefined) return { ok: false, code: PREFS_UNAVAILABLE };

      return write(reminder.show).then((stored): PrefsSaveReply =>
        stored === null
          ? { ok: false, code: "PREFS_WRITE_FAILED", message: PREFS_WRITE_REFUSED_MESSAGE }
          : { ok: true, systemReminders: stored },
      );
    }

    if (typeof request === "object" && request !== null && "renderMath" in request) {
      const math = readPrefRenderMath(request.renderMath);

      // The same rule as the branch above: a body that names the display pair or
      // the rails beside the switch is refused, never applied in part.
      if (
        math === null ||
        "fontScale" in request ||
        "theme" in request ||
        "themePreset" in request ||
        "rails" in request
      ) {
        return { ok: false, code: BAD_PAYLOAD };
      }

      const write = prefs.setRenderMath;

      if (write === undefined) return { ok: false, code: PREFS_UNAVAILABLE };

      return write(math.render).then((stored): PrefsSaveReply =>
        stored === null
          ? { ok: false, code: "PREFS_WRITE_FAILED", message: PREFS_WRITE_REFUSED_MESSAGE }
          : { ok: true, renderMath: stored },
      );
    }

    if (typeof request === "object" && request !== null && "rails" in request) {
      const rails = readRailVisibility(request.rails);
      if (
        rails === null ||
        "fontScale" in request ||
        "theme" in request ||
        "themePreset" in request
      ) {
        return { ok: false, code: BAD_PAYLOAD };
      }
      if (prefs.setRails === undefined) return { ok: false, code: PREFS_UNAVAILABLE };
      return prefs
        .setRails(rails, readRailScope(request))
        .then((saved) => (saved ? { ok: true } : { ok: false, code: "PREFS_WRITE_FAILED" }));
    }

    const fontScale = readFontScale(request);
    const theme = readTheme(request);
    const hasThemePreset =
      typeof request === "object" && request !== null && "themePreset" in request;
    const themePreset = hasThemePreset ? readThemePreset(request) : undefined;

    // Both halves are required; when `themePreset` is supplied it must also be valid.
    if (fontScale === null || theme === null || themePreset === null) {
      return { ok: false, code: BAD_PAYLOAD };
    }

    prefs.setFontScale(fontScale);
    prefs.setTheme(theme);
    if (themePreset !== undefined) prefs.setThemePreset?.(themePreset);
    onThemeChange?.(theme, themePreset ?? prefs.themePreset?.() ?? "neutral");

    return { ok: true };
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;

    for (const channel of [PREFS_STATE, PREFS_SAVE]) {
      ipc.removeHandler(channel);
    }
  };
}

/**
 * Read the one field a write may carry, without trusting its shape.
 *
 * Only one of the three densities is accepted: the channel exists for that value,
 * and accepting an arbitrary JSON value would turn a fixed preference key into a
 * place a renderer can put anything.
 */
function readFontScale(request: unknown): PrefFontScale | null {
  if (typeof request !== "object" || request === null) return null;

  const value = (request as Record<string, unknown>)["fontScale"];

  return isPrefFontScale(value) ? value : null;
}

/**
 * Read the theme half of a write, without trusting its shape.
 *
 * `asPrefTheme` is the same reader the store uses on the way out, so a value that
 * arrives and a value already in the file are held to one rule: a mode and a
 * contrast, both present, both from the two accepted lists.
 */
function readTheme(request: unknown): PrefTheme | null {
  if (typeof request !== "object" || request === null) return null;

  return asPrefTheme((request as Record<string, unknown>)["theme"]);
}

/** Read the optional tone preset half of a write without trusting its shape. */
function readThemePreset(request: unknown): PrefThemePreset | null {
  if (typeof request !== "object" || request === null) return null;

  return asPrefThemePreset((request as Record<string, unknown>)["themePreset"]);
}

/**
 * Ask the injected consumer whether it took this frame.
 *
 * A hook that throws has not consumed anything: the frame still has an owner
 * that predates the hook, and turning a wiring bug into a rejected `invoke()`
 * in the renderer would trade a working path for a broken one.
 */
function consumed(hook: (payload: string) => boolean, payload: string): boolean {
  try {
    return hook(payload) === true;
  } catch {
    return false;
  }
}

/** Read and validate the ack payload without trusting its shape. */
function readAck(payload: unknown): { terminalId: string; bytes: number } | null {
  if (typeof payload !== "object" || payload === null) return null;

  const record = payload as Record<string, unknown>;
  const terminalId = record["terminal_id"];
  const bytes = record["bytes"];

  if (typeof terminalId !== "string" || terminalId === "") return null;
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;

  return { terminalId, bytes };
}
