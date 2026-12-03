/**
 * The desktop shell's preferences: one store, and the two IPC handlers over it.
 *
 * Why the store is assembled here rather than in the composition root:
 *
 *   - the file has to be read before the window loads, because the stored density
 *     and theme travel in the boot URL and the renderer paints its first frame
 *     from those values -- a read after load would paint the defaults and then
 *     correct them;
 *   - the handlers are registered from here rather than with the bridge's own,
 *     because this module is the only thing that knows when the store exists and
 *     when it has been flushed. `registerPrefsIpc` keeps the handler bodies with
 *     the layout ones; this module owns their registration lifetime.
 *
 * Nothing here can fail the boot. A preferences file that cannot be read, parsed
 * or written is the store's documented degraded state: it mirrors what it could
 * load, logs the reason and keeps the choices it was given. A damaged file
 * therefore costs the shell its stored density, not its window.
 *
 * The store is memory-first and debounced, so `setFontScale` returns before the
 * bytes move. That is the store's contract, not an omission: a burst of choices
 * writes once when it settles, and `close` on the quit path is what bounds a
 * burst that never settles.
 */

import { createNodeLayoutFs, createPrefsStore, prefsPath } from "@haruyuki/core";

import {
  PREF_FONT_SCALE_KEY,
  PREF_THEME_CONTRAST_KEY,
  PREF_THEME_MODE_KEY,
  asPrefThemeContrast,
  asPrefThemeMode,
  isPrefFontScale,
} from "../../shared/bridge.js";
import { DEFAULT_RAIL_VISIBILITY, type RailVisibility } from "../../shared/channels/settings.js";
import { registerPrefsIpc, type IpcMainLike, type PrefsChannelLike } from "../bridge/register.js";

/** This shell's fixed key; the two shells never share a preferences file. */
const SHELL = "desktop" as const;
const LEFT_RAIL_KEY = "rail.leftHidden";
const RIGHT_RAIL_KEY = "rail.rightHidden";

/** What the composition root supplies. */
export interface PrefsWiringOptions {
  /** Electron's `userData`; the layout directory is created beneath it on write. */
  readonly userData: string;
  /** `ipcMain`, or a fake with the same `handle`/`removeHandler` pair. */
  readonly ipc: IpcMainLike;
  /** Diagnostic sink: codes and phases, never a preference value. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Override the store's write window; tests shorten it instead of sleeping. */
  readonly debounceMs?: number;
}

/** What the composition root keeps: the read, the write and the lifecycle. */
export interface PrefsWiring extends PrefsChannelLike {
  rails(): RailVisibility;
  setRails(value: RailVisibility): Promise<boolean>;
  /** Copy legacy rail values only when the corresponding preference is missing. */
  migrateRails(value: Partial<RailVisibility>): Promise<boolean>;
  /** The boot URL parameters this preference contributes, or none. */
  bootParams(): Record<string, string>;
  /** Remove the handlers, then land a pending write and refuse later ones. */
  close(): Promise<void>;
}

/**
 * Build the preferences subsystem over one `userData` directory.
 *
 * There is no fatal case to report: every failure the store can meet ends in its
 * documented state and is logged, so the returned promise rejects only for a
 * programming error, the way an unexpected throw anywhere else would.
 */
export async function createPrefsWiring(options: PrefsWiringOptions): Promise<PrefsWiring> {
  const log = options.log ?? ((): void => undefined);

  const store = createPrefsStore({
    fs: createNodeLayoutFs({ log }),
    prefsPath: prefsPath(options.userData, SHELL),
    log,
    ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }),
  });

  // The store answers a missing file with an empty namespace and does not create
  // one, so a first launch that never writes a preference leaves no file behind.
  await store.load();

  let railWrites = Promise.resolve();
  let closed = false;
  const readRail = (key: string): boolean | undefined => {
    const value = store.get(key);
    return typeof value === "boolean" ? value : undefined;
  };
  const rails = (): RailVisibility => ({
    leftHidden: readRail(LEFT_RAIL_KEY) ?? DEFAULT_RAIL_VISIBILITY.leftHidden,
    rightHidden: readRail(RIGHT_RAIL_KEY) ?? DEFAULT_RAIL_VISIBILITY.rightHidden,
  });
  function persistRails(value: Partial<RailVisibility>, migrate = false): Promise<boolean> {
    if (closed) return Promise.resolve(false);
    const result = railWrites.then(async () => {
      if (value.leftHidden !== undefined && (!migrate || readRail(LEFT_RAIL_KEY) === undefined)) {
        store.set(LEFT_RAIL_KEY, value.leftHidden);
      }
      if (value.rightHidden !== undefined && (!migrate || readRail(RIGHT_RAIL_KEY) === undefined)) {
        store.set(RIGHT_RAIL_KEY, value.rightHidden);
      }
      return store.flushPersisted();
    });
    railWrites = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  const prefs: PrefsChannelLike = {
    rails,
    setRails: persistRails,
    fontScale() {
      const value = store.get(PREF_FONT_SCALE_KEY);

      // Anything else is a value a newer build or a human wrote; it is reported
      // as "nothing stored" rather than as an error, and is preserved in the file.
      return isPrefFontScale(value) ? value : null;
    },
    setFontScale(value) {
      // A mutation after `close` is refused by the store itself and logged, so
      // this needs no closed flag of its own.
      store.set(PREF_FONT_SCALE_KEY, value);
    },
    theme() {
      const mode = asPrefThemeMode(store.get(PREF_THEME_MODE_KEY));
      const contrast = asPrefThemeContrast(store.get(PREF_THEME_CONTRAST_KEY));

      // Both axes or neither: a file holding one of the two is reported as
      // "nothing stored", so the renderer keeps the platform's combination
      // instead of painting a mode nobody paired with a contrast.
      return mode === null || contrast === null ? null : { mode, contrast };
    },
    setTheme(value) {
      // Two keys, written together. The store debounces, so the pair lands in one
      // file write and a reader never sees a mode without its contrast.
      store.set(PREF_THEME_MODE_KEY, value.mode);
      store.set(PREF_THEME_CONTRAST_KEY, value.contrast);
    },
  };

  const disposeIpc = registerPrefsIpc({ ipc: options.ipc, prefs });

  return {
    rails,
    setRails: persistRails,
    migrateRails: (value) => persistRails(value, true),
    fontScale: prefs.fontScale,
    setFontScale: prefs.setFontScale,
    theme: prefs.theme,
    setTheme: prefs.setTheme,
    bootParams() {
      const stored = prefs.fontScale();
      const theme = prefs.theme();

      // Absent rather than defaulted: the renderer's fallbacks are the token
      // layer's, so this module keeps no second copy of them. The theme keys are
      // the two the boot URL already carries for the platform's own combination,
      // so a stored choice overrides it in the same query string.
      return {
        ...(stored === null ? {} : { fontScale: stored }),
        ...(theme === null ? {} : { theme: theme.mode, contrast: theme.contrast }),
      };
    },
    async close() {
      if (closed) return;

      closed = true;

      // Handlers first: a write accepted after the flush would arm a timer the
      // owner already believes it shut down. `store.close` then lands whatever the
      // window is holding before the process goes away.
      disposeIpc();

      await railWrites;
      await store.close();
    },
  };
}
