/**
 * The desktop shell's provider for the display-preference seam.
 *
 * The page layer owns the context and the controls; this module is the shell half:
 * where the values come from, what happens when a page asks for a change, and how a
 * change survives a restart.
 *
 * Three decisions worth stating:
 *
 * - The boot URL is the first paint. The main process already read the preferences
 *   file and put the resolved values in the query string, so the document carries
 *   the right theme before React mounts. The host still applies its initial pair on
 *   mount, because the provider is the thing that promises "what this context says
 *   is what the document shows", and a host that mounted it without the pre-paint
 *   step should not silently get a mismatch.
 * - The read channel is a correction, not the source. A window loaded without the
 *   parameters (a reload, a direct load of the document) starts from the token
 *   layer's defaults; the stored preference arrives here and is applied. A reply
 *   that stores nothing changes nothing.
 * - A change is applied to the document *before* the write is sent. The user's next
 *   frame must not wait for a file write, and a failed write must not take the
 *   visible theme back with it -- the failure is logged, and the next launch boots
 *   with whatever the file actually holds.
 *
 * It is a module of its own rather than a function inside `main.tsx` so a test can
 * mount it without executing the entry point: `main.tsx` renders the whole shell,
 * reads the boot URL and mounts diagnostics, none of which a preference test needs.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

import {
  applyFontScale,
  applyTheme,
  DisplayPrefsProvider,
  type DisplayPrefs,
  type FontScale,
  type ThemeAttrs,
} from "@haruyuki/ui";

import {
  BRIDGE_CHANNEL_NAMES,
  asPrefFontScale,
  asPrefTheme,
  type PrefsSaveRequest,
} from "../shared/bridge.js";

/**
 * The slice of `window.haruyuki` this module uses.
 *
 * Structural rather than the renderer's `ShellBridge`: a test passes a fake, and the
 * renderer's declaration is for the global, not for one consumer of it.
 */
export interface DisplayPrefsBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}

/** Props of {@link DisplayPrefsHost}. */
export interface DisplayPrefsHostProps {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: DisplayPrefsBridge | null;
  /** The pair the boot URL resolved: the platform's or the stored one. */
  readonly initial: DisplayPrefs;
  /** The subtree that may read and change the preferences. */
  readonly children: ReactNode;
}

/** The reply shape this module can act on; anything else is ignored. */
interface StoredReply {
  readonly ok?: unknown;
  readonly fontScale?: unknown;
  readonly theme?: unknown;
}

/**
 * Apply a pair to the document.
 *
 * Both axes are written even when only one changed: `applyTheme` and
 * `applyFontScale` each write their own attributes, and skipping the one that did
 * not change would need a second place that remembers what the document holds.
 *
 * @param prefs the pair to paint
 */
function applyPrefs(prefs: DisplayPrefs): void {
  applyTheme(prefs.theme);
  applyFontScale(prefs.fontScale);
}

/**
 * The pair a preferences read implies, or `null` when it implies nothing new.
 *
 * A reply that names one axis only keeps the other where it is: the reply reports
 * what is stored, and a field nobody stored is not a request to reset it.
 *
 * @param current the pair in hand
 * @param reply the channel's answer, untrusted
 * @returns the pair to apply, or `null` when the answer changes nothing
 */
function readStored(current: DisplayPrefs, reply: unknown): DisplayPrefs | null {
  if (typeof reply !== "object" || reply === null) return null;

  const stored = reply as StoredReply;

  if (stored.ok !== true) return null;

  const theme: ThemeAttrs = asPrefTheme(stored.theme) ?? current.theme;
  const fontScale: FontScale = asPrefFontScale(stored.fontScale) ?? current.fontScale;

  if (
    theme.mode === current.theme.mode &&
    theme.contrast === current.theme.contrast &&
    fontScale === current.fontScale
  ) {
    return null;
  }

  return { theme, fontScale };
}

/**
 * Provide, apply and persist the display preferences.
 *
 * @param props the bridge, the boot pair and the subtree
 * @returns the provider element
 */
export function DisplayPrefsHost({
  bridge,
  initial,
  children,
}: DisplayPrefsHostProps): ReactElement {
  const [prefs, setPrefs] = useState<DisplayPrefs>(initial);

  // A ref as well as the state, because the click handler and the channel reply
  // both have to read the *latest* pair: a saved state read through a closure would
  // be one render behind a burst of clicks and would write the older pair last.
  const latest = useRef<DisplayPrefs>(initial);

  /** Paint a pair and make it the one the next change starts from. */
  const show = useCallback((next: DisplayPrefs) => {
    latest.current = next;
    setPrefs(next);
    applyPrefs(next);
  }, []);

  /** Send one pair to the main process; a failure is logged, never thrown. */
  const persist = useCallback(
    (next: DisplayPrefs) => {
      if (bridge === null) return;

      const request: PrefsSaveRequest = {
        fontScale: next.fontScale,
        theme: { mode: next.theme.mode, contrast: next.theme.contrast },
      };

      void bridge
        .invoke(BRIDGE_CHANNEL_NAMES.prefsSave, request)
        .then((value) => {
          const reply = value as { ok?: unknown; code?: unknown } | undefined;

          // The refusal is worth a log line: a theme that applies and does not
          // survive a restart is exactly the report this line explains.
          if (reply?.ok !== true) {
            console.error("the display preference was not stored", reply?.code ?? "no reply");
          }
        })
        .catch((error: unknown) => console.error("the display preference was not stored", error));
    },
    [bridge],
  );

  /** What a page's setter ends in: applied now, remembered afterwards. */
  const onChange = useCallback(
    (next: DisplayPrefs) => {
      show(next);
      persist(next);
    },
    [persist, show],
  );

  useEffect(() => {
    // The provider's promise: what this context says is what the document shows.
    applyPrefs(latest.current);

    if (bridge === null) return;

    let live = true;

    void bridge
      .invoke(BRIDGE_CHANNEL_NAMES.prefsState)
      .then((reply) => {
        if (!live) return;

        const next = readStored(latest.current, reply);

        // Adopted, not re-saved: the value came from the file, and writing it back
        // on every launch would turn a read into a write burst at startup.
        if (next !== null) show(next);
      })
      .catch((error: unknown) => console.error("the display preference was not read", error));

    return () => {
      live = false;
    };
  }, [bridge, show]);

  return (
    <DisplayPrefsProvider theme={prefs.theme} fontScale={prefs.fontScale} onChange={onChange}>
      {children}
    </DisplayPrefsProvider>
  );
}
