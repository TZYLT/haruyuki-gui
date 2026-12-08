/**
 * What the window was told before its first render.
 *
 * Why the theme, density and locale arrive in the URL rather than being read here
 *   The renderer has no `process` (sandboxed, `contextIsolation: true`) and no
 *   access to the settings file or the preferences file, so a renderer that decided
 *   its own theme would be a second source of truth for a value the main process
 *   also needs for the window's background.
 *
 * Why this is a module of its own
 *   These are the facts every store below is handed, and `main.tsx` is the
 *   assembly order. Keeping them together means the entry point stays a list of
 *   steps, and the next boot fact gets one place to land rather than a longer
 *   preamble.
 */

import {
  applyFontScale,
  applyTheme,
  applyThemePreset,
  DEFAULT_FONT_SCALE,
  DEFAULT_THEME_PRESET,
  type FontScale,
  type ThemeAttrs,
  type ThemePreset,
} from "@haruyuki/ui";

import { asPrefFontScale, asPrefThemePreset } from "../shared/bridge.js";
import { parseCrashParams } from "./crash-page.js";
import { readConversationIdentity, type ConversationIdentity } from "./conversation-feed-host.js";
import type { BridgeBoot } from "./bridge.js";

/**
 * What the preload exposes.
 *
 * Declared rather than imported: the preload is plain JavaScript with no module graph
 * the renderer can see, and `apps/desktop` deliberately does not depend on Electron's
 * types from the renderer side. Only the members the renderer uses are named.
 */
interface ShellBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
  readonly channelAllowlist: readonly string[];
}

declare global {
  interface Window {
    /** The preload's exposed surface. Absent if the preload failed to load. */
    haruyuki?: ShellBridge;
  }
}

/**
 * Read the boot parameters from the loaded URL.
 *
 * A query string rather than an injected `<script>`: the CSP forbids inline script, and
 * a preload-injected global would make the renderer depend on the bridge for something
 * as basic as which theme to paint -- so a preload regression would blank the page
 * instead of only disabling IPC.
 *
 * Every value is validated here. The URL is not secret, and a malformed one must
 * produce the default page rather than an exception before the first render.
 *
 * `panel` and `crash` are the routes. They are query parameters rather than something
 * main sets, because a direct load of `?panel=diagnostics` or `?crash=engine` is how
 * each surface is exercised without a real crash -- and because main's URL builder is
 * shared machinery this work does not need to grow a second parameter into.
 *
 * `crash` is narrowed to the kind alone; the details are parsed by the page, so the
 * validation lives in one place (`parseCrashParams`). An unknown `crash` value is not
 * a route: the shell shows its normal page rather than a page it cannot describe.
 */
function bootPayload(): {
  theme: ThemeAttrs;
  themePreset: ThemePreset;
  fontScale: FontScale;
  titlebarOverlay: boolean;
  locale: string;
  panel: "diagnostics" | null;
  crash: "engine" | "renderer" | null;
  bridge: BridgeBoot;
  identity: ConversationIdentity | null;
  renderMath: boolean | null;
} {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("theme") === "dark" ? "dark" : "light";
  const contrast = params.get("contrast") === "high" ? "high" : "normal";
  const requested = params.get("locale");
  const crash = parseCrashParams(window.location.search);
  const appVersion = params.get("appVersion");
  const bridgeVersion = params.get("bridgeVersion");
  const frameProtocolVersion = Number(params.get("frameProtocolVersion") ?? "1");
  const math = params.get("math");

  return {
    theme: { mode, contrast },
    themePreset: asPrefThemePreset(params.get("themePreset")) ?? DEFAULT_THEME_PRESET,
    // Absent means no stored density, and the token layer's default is the right
    // answer then: the fallback is not spelled a second time here.
    fontScale: asPrefFontScale(params.get("fontScale")) ?? DEFAULT_FONT_SCALE,
    titlebarOverlay: params.get("titlebarOverlay") === "1",
    locale: requested !== null && requested !== "" ? requested : "en",
    panel: params.get("panel") === "diagnostics" ? "diagnostics" : null,
    crash: crash === null ? null : crash.kind,
    bridge: {
      appVersion: appVersion !== null && appVersion !== "" ? appVersion : "0.0.0",
      bridgeVersion: bridgeVersion !== null && bridgeVersion !== "" ? bridgeVersion : "1",
      frameProtocolVersion: Number.isFinite(frameProtocolVersion) ? frameProtocolVersion : 1,
    },
    // The engine's agent and conversation ids. The runtime resolves them once, when
    // the engine becomes ready, and the status channel carries them to a window that
    // was already open; this copy is what the first paint can use when the window was
    // created after the pair was resolved. A window that carries no pair learns one
    // from the status, and a window that gets none reports the feed as unavailable
    // rather than asking about a conversation nobody named.
    identity: readConversationIdentity(window.location.search),
    // `null` rather than a default: an absent parameter means the main process
    // has no stored choice yet, and the page layer's default is the right answer
    // then. Spelling `false` here would report a setting nobody made.
    renderMath: math === "1" ? true : math === "0" ? false : null,
  };
}

const root = document.getElementById("root");

if (root === null) {
  throw new Error("the renderer document needs a #root element");
}

/** The element React mounts into. */
export const container = root;

/** The parameters the main process loaded this window with. */
export const boot = bootPayload();

// The bridge is optional: if the preload failed, the page still renders and the
// failure is visible in the console instead of becoming a blank window. A
// missing preload is a shell-level failure, not something the UI layer should
// paper over.
export const shellBridge = window.haruyuki;

// Before the first paint, so the page never flashes the wrong theme or tone.
applyTheme(boot.theme);
applyThemePreset(boot.themePreset);

// The density follows the theme: both arrive in the URL, and both are applied
// before the first paint so the frame never renders at one setting and then moves.
applyFontScale(boot.fontScale);

if (boot.titlebarOverlay) {
  document.documentElement.setAttribute("data-titlebar-overlay", "true");
}
