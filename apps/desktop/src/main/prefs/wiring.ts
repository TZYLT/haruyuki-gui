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
  PREF_THEME_PRESET_KEY,
  asPrefThemeContrast,
  asPrefThemeMode,
  isPrefFontScale,
  isPrefThemePreset,
  type PrefTheme,
  type PrefThemePreset,
} from "../../shared/bridge.js";
import {
  PREF_RENDER_MATH_KEY,
  PREF_SYSTEM_REMINDERS_KEY,
  type PrefsRenderMath,
  type PrefsSystemReminders,
} from "../../shared/channels/settings.js";
import { DEFAULT_RAIL_VISIBILITY, type RailVisibility } from "../../shared/channels/settings.js";
import type { RailPreferenceScope } from "../../shared/channels/settings.js";
import { registerPrefsIpc, type IpcMainLike, type PrefsChannelLike } from "../bridge/register.js";

/** This shell's fixed key; the two shells never share a preferences file. */
const SHELL = "desktop" as const;
const LEFT_RAIL_KEY = "rail.leftHidden";
const RIGHT_RAIL_KEY = "rail.rightHidden";
/** The prefix one agent's rail values are stored under, beside the legacy pair. */
const AGENT_RAIL_PREFIX = "rail.agents.";
/**
 * The prefix one home-and-agent pair's rail values are stored under.
 *
 * Beside the legacy pair and the old per-agent prefix rather than replacing
 * them: an upgraded file has neither the new key nor a canonical home to write,
 * so the two old shapes stay the fallback its first keyed read lands on.
 */
const RAIL_SCOPE_PREFIX = "rail.scopes.";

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
  /** Notified when display theme or tone preset is saved at runtime. */
  readonly onThemeChange?: (theme: PrefTheme, themePreset: PrefThemePreset) => void;
}

/** What the composition root keeps: the read, the write and the lifecycle. */
export interface PrefsWiring extends PrefsChannelLike {
  readonly agentPreferences: Pick<import("@haruyuki/core").PrefsStore, "get" | "set" | "delete">;
  rails(scope?: RailPreferenceScope): RailVisibility;
  setRails(value: RailVisibility, scope?: RailPreferenceScope): Promise<boolean>;
  /**
   * Copy legacy rail values only when the corresponding preference is missing.
   *
   * The source is a document written before homes and agents had their own rail
   * arrangement, so this writes the global pair; a keyed read adopts it into the
   * pair that is active.
   */
  migrateRails(value: Partial<RailVisibility>, scope?: RailPreferenceScope): Promise<boolean>;
  /** The boot URL parameters this preference contributes, or none. */
  bootParams(): Record<string, string>;
  /** The stored reminder switch, or `null` when nothing usable is stored. */
  systemReminders(): PrefsSystemReminders | null;
  /**
   * Store one reminder switch and answer what the store read back.
   *
   * `null` means the write did not land; the previous value was restored, so the
   * next read (and the next launch) report it.
   */
  setSystemReminders(show: boolean): Promise<PrefsSystemReminders | null>;
  /** The stored render-math switch, or `null` when nothing usable is stored. */
  renderMath(): PrefsRenderMath | null;
  /**
   * Store one render-math switch and answer what the store read back.
   *
   * `null` means the write did not land; the previous value was restored, so the
   * next read (and the next launch) report it.
   */
  setRenderMath(render: boolean): Promise<PrefsRenderMath | null>;
  /** Register an additional runtime theme-change listener after construction. */
  onThemeChange?(listener: (theme: PrefTheme, themePreset: PrefThemePreset) => void): void;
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
  let reminderWrites = Promise.resolve();
  let mathWrites = Promise.resolve();
  let closed = false;
  const readRail = (key: string): boolean | undefined => {
    const value = store.get(key);
    return typeof value === "boolean" ? value : undefined;
  };

  /**
   * The stored reminder switch, or `null` when nothing usable is stored.
   *
   * The key holds a bare boolean rather than an object: it is one switch, and a
   * wrapper would invite a second field the channel does not carry.
   *
   * @returns the switch, or `null` for a missing or unusable value
   */
  const systemReminders = (): PrefsSystemReminders | null => {
    const stored = store.get(PREF_SYSTEM_REMINDERS_KEY);

    return typeof stored === "boolean" ? { show: stored } : null;
  };

  /**
   * Write one reminder switch and answer what the store reads back.
   *
   * The answer is a read-back, not an echo of the request: the value is set,
   * flushed, and then read from the store again, so a write the file refused
   * cannot be reported as stored. A failure restores the value the store held
   * before the attempt, which is the one the window and the next launch already
   * agree on.
   *
   * Writes are serialized for the same reason the rail pair's are: two fast
   * toggles must not interleave a flush, and the second one's "previous value"
   * has to be the first one's outcome.
   *
   * @param show the requested state
   * @returns the stored state, or `null` when the write did not land
   */
  function persistSystemReminders(show: boolean): Promise<PrefsSystemReminders | null> {
    if (closed) return Promise.resolve(null);

    const result = reminderWrites.then(async (): Promise<PrefsSystemReminders | null> => {
      const previous = store.get(PREF_SYSTEM_REMINDERS_KEY);

      store.set(PREF_SYSTEM_REMINDERS_KEY, show);

      const landed = await store.flushPersisted();

      if (!landed) {
        if (typeof previous === "boolean") {
          store.set(PREF_SYSTEM_REMINDERS_KEY, previous);
        } else {
          store.delete(PREF_SYSTEM_REMINDERS_KEY);
        }

        return null;
      }

      return systemReminders();
    });

    reminderWrites = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  }

  /**
   * The stored render-math switch, or `null` when nothing usable is stored.
   *
   * The key holds a bare boolean for the same reason the reminder key does: it is
   * one switch, and a wrapper would invite a second field the channel does not
   * carry.
   *
   * @returns the switch, or `null` for a missing or unusable value
   */
  const renderMath = (): PrefsRenderMath | null => {
    const stored = store.get(PREF_RENDER_MATH_KEY);

    return typeof stored === "boolean" ? { render: stored } : null;
  };

  /**
   * Write one render-math switch and answer what the store reads back.
   *
   * A read-back, not an echo, for the reason the reminder write is one: the value
   * is set, flushed, and then read again, so a write the file refused cannot be
   * reported as stored. A failure restores what the store held before the attempt.
   *
   * Writes are serialized so two fast toggles cannot interleave a flush, and so
   * the second attempt's "previous value" is the first one's outcome.
   *
   * @param render the requested state
   * @returns the stored state, or `null` when the write did not land
   */
  function persistRenderMath(render: boolean): Promise<PrefsRenderMath | null> {
    if (closed) return Promise.resolve(null);

    const result = mathWrites.then(async (): Promise<PrefsRenderMath | null> => {
      const previous = store.get(PREF_RENDER_MATH_KEY);

      store.set(PREF_RENDER_MATH_KEY, render);

      const landed = await store.flushPersisted();

      if (!landed) {
        if (typeof previous === "boolean") {
          store.set(PREF_RENDER_MATH_KEY, previous);
        } else {
          store.delete(PREF_RENDER_MATH_KEY);
        }

        return null;
      }

      return renderMath();
    });

    mathWrites = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  }

  /**
   * The key one agent's rail side is stored under, in the shape a build before
   * the home split wrote.
   *
   * Encoded rather than concatenated raw: an agent id is the engine's own string
   * and this file's keys are flat, so an id containing the separator would
   * otherwise be able to name another agent's entry.
   *
   * @param agentId the agent the value belongs to
   * @param field which side
   * @returns the stored key
   */
  const agentRailKey = (agentId: string, field: "leftHidden" | "rightHidden"): string =>
    `${AGENT_RAIL_PREFIX}${encodeURIComponent(agentId)}.${field}`;

  /**
   * The key one home-and-agent pair's rail side is stored under, or null when the
   * scope does not name both halves.
   *
   * The two halves are encoded and separated by `/`, which neither encoding
   * produces: a home or agent containing a dot could otherwise spell another
   * pair's key, and the two strings are opaque engine values this file must not
   * assume are free of separators. A scope without a home stays on the old keys
   * rather than inventing a home-shaped key: the home token only exists once the
   * main process has activated one.
   *
   * @param scope the pair the value belongs to, if it names both halves
   * @param field which side
   * @returns the stored key, or null when there is no pair to key by
   */
  const scopedRailKey = (
    scope: RailPreferenceScope | undefined,
    field: "leftHidden" | "rightHidden",
  ): string | null => {
    const home = scope?.home;
    const agentId = scope?.agentId;

    if (home === undefined || agentId === undefined) return null;

    return `${RAIL_SCOPE_PREFIX}${encodeURIComponent(home)}/${encodeURIComponent(agentId)}.${field}`;
  };

  /**
   * The stored value one side resolves to for a scope, or undefined when nothing
   * is stored for it.
   *
   * The order is the migration: the pair's own key first, then the per-agent key
   * a build before the home split wrote, then the global pair a build before the
   * agent split wrote. A file from either older build therefore keeps the
   * arrangement the reader had, and a pair diverges only once somebody changes it.
   *
   * @param scope the pair to read for
   * @param field which side
   * @returns the stored visibility for that side, if any
   */
  const storedRail = (
    scope: RailPreferenceScope | undefined,
    field: "leftHidden" | "rightHidden",
  ): boolean | undefined => {
    const keyed = scopedRailKey(scope, field);
    const keyedValue = keyed === null ? undefined : readRail(keyed);

    if (keyedValue !== undefined) return keyedValue;

    const agentId = scope?.agentId;
    const agentValue = agentId === undefined ? undefined : readRail(agentRailKey(agentId, field));

    if (agentValue !== undefined) return agentValue;

    return readRail(field === "leftHidden" ? LEFT_RAIL_KEY : RIGHT_RAIL_KEY);
  };

  /**
   * Adopt the value a scope inherits, once, into its own key.
   *
   * This is the "home activation owns the existing value" half of the migration:
   * the first keyed read of a pair writes what it resolved -- the old per-agent
   * value or the global one -- under the pair's key, so a later build has one
   * place to write and a different home can never inherit this pair's choice. It
   * is a memory write only (the store is memory-first and debounced), so the file
   * gains the key with the next write rather than one per read, and a pair with
   * nothing stored is left alone: the defaults belong to the token layer.
   *
   * @param scope the pair to read and adopt for
   * @param field which side
   * @returns the visibility for that side
   */
  const adoptRail = (
    scope: RailPreferenceScope | undefined,
    field: "leftHidden" | "rightHidden",
  ): boolean => {
    const stored = storedRail(scope, field);

    if (stored === undefined) return DEFAULT_RAIL_VISIBILITY[field];

    const keyed = scopedRailKey(scope, field);

    if (keyed !== null && readRail(keyed) === undefined) store.set(keyed, stored);

    return stored;
  };

  /**
   * The visibility one scope sees.
   *
   * A scope without a home is the legacy read: its agent's old key, then the
   * global pair. Nothing is keyed for it, because there is no canonical home to
   * key by.
   *
   * @param scope the home and agent to read for, or undefined for the legacy value
   * @returns both sides' visibility
   */
  const rails = (scope?: RailPreferenceScope): RailVisibility => ({
    leftHidden: adoptRail(scope, "leftHidden"),
    rightHidden: adoptRail(scope, "rightHidden"),
  });

  /**
   * The keys one write lands on: the pair's own keys when the scope names both
   * halves, the old per-agent keys when it names only the agent, and the global
   * pair otherwise.
   *
   * @param scope the pair the write belongs to
   * @returns the key each side is stored under
   */
  const railWriteKeys = (
    scope: RailPreferenceScope | undefined,
  ): { readonly left: string; readonly right: string } => {
    const left = scopedRailKey(scope, "leftHidden");
    const right = scopedRailKey(scope, "rightHidden");

    if (left !== null && right !== null) return { left, right };

    const agentId = scope?.agentId;

    if (agentId !== undefined) {
      return {
        left: agentRailKey(agentId, "leftHidden"),
        right: agentRailKey(agentId, "rightHidden"),
      };
    }

    return { left: LEFT_RAIL_KEY, right: RIGHT_RAIL_KEY };
  };

  /**
   * Write rail visibility for one scope.
   *
   * The legacy migration writes the global keys, because its source is a
   * document written before homes and agents had their own rail arrangement; a
   * keyed read adopts that value afterwards.
   */
  function persistRails(
    value: Partial<RailVisibility>,
    migrate = false,
    scope?: RailPreferenceScope,
  ): Promise<boolean> {
    if (closed) return Promise.resolve(false);
    const target = migrate ? { left: LEFT_RAIL_KEY, right: RIGHT_RAIL_KEY } : railWriteKeys(scope);
    const leftKey = target.left;
    const rightKey = target.right;
    const result = railWrites.then(async () => {
      if (value.leftHidden !== undefined && (!migrate || readRail(leftKey) === undefined)) {
        store.set(leftKey, value.leftHidden);
      }
      if (value.rightHidden !== undefined && (!migrate || readRail(rightKey) === undefined)) {
        store.set(rightKey, value.rightHidden);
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
    setRails: (value, scope) => persistRails(value, false, scope),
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
    themePreset() {
      const value = store.get(PREF_THEME_PRESET_KEY);

      return isPrefThemePreset(value) ? value : null;
    },
    setThemePreset(value) {
      store.set(PREF_THEME_PRESET_KEY, value);
    },
    systemReminders,
    setSystemReminders: persistSystemReminders,
    renderMath,
    setRenderMath: persistRenderMath,
  };

  const themeListeners: ((theme: PrefTheme, themePreset: PrefThemePreset) => void)[] =
    options.onThemeChange === undefined ? [] : [options.onThemeChange];

  const disposeIpc = registerPrefsIpc({
    ipc: options.ipc,
    prefs,
    onThemeChange: (theme, themePreset) => {
      for (const listener of themeListeners) listener(theme, themePreset);
    },
  });

  return {
    agentPreferences: store,
    rails,
    setRails: (value, scope) => persistRails(value, false, scope),
    migrateRails: (value, scope) => persistRails(value, true, scope),
    fontScale: prefs.fontScale,
    setFontScale: prefs.setFontScale,
    theme: prefs.theme,
    setTheme: prefs.setTheme,
    themePreset: () => prefs.themePreset?.() ?? null,
    setThemePreset: (value) => prefs.setThemePreset?.(value),
    systemReminders,
    setSystemReminders: persistSystemReminders,
    renderMath,
    setRenderMath: persistRenderMath,
    onThemeChange(listener) {
      themeListeners.push(listener);
    },
    bootParams() {
      const stored = prefs.fontScale();
      const theme = prefs.theme();
      const themePreset = prefs.themePreset?.() ?? null;
      const math = renderMath();

      // Absent rather than defaulted: the renderer's fallbacks are the token
      // layer's and the page layer's, so this module keeps no second copy of
      // them. The theme keys are the two the boot URL already carries for the
      // platform's own combination, so a stored choice overrides it in the same
      // query string.
      return {
        ...(stored === null ? {} : { fontScale: stored }),
        ...(theme === null ? {} : { theme: theme.mode, contrast: theme.contrast }),
        ...(themePreset === null ? {} : { themePreset }),
        // Only when something is stored: an absent parameter means the renderer
        // must use its own default until the state channel answers, which is a
        // different fact from a stored `off`.
        ...(math === null ? {} : { math: math.render ? "1" : "0" }),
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
      await reminderWrites;
      await mathWrites;
      await store.close();
    },
  };
}
