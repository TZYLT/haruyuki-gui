/**
 * The panel shell's preferences: the file a display choice lives in.
 *
 * Why this shell has a store of its own
 *   The desktop shell keeps a layout document, and preferences beside it. This
 *   shell deliberately keeps no layout document at all -- the panel is one
 *   webview, rebuilt on every reveal -- so a choice made inside it has nothing
 *   to ride in. It gets the core preference store over its own file name,
 *   `prefs-vscode.json`, under the extension's `globalStorage` directory, which
 *   is the same split the two stores already make: a preference changes often,
 *   is small, and outlives a layout. No layout document is introduced here.
 *
 * One store per activation, loaded once
 *   `createPanelPrefsStore` composes the path with the core's own
 *   `prefsPath`, builds the store and starts the one read. The read happens at
 *   construction rather than on the first `get` because a read is synchronous
 *   by design -- the value is rendered, not awaited -- and a caller that had to
 *   remember to load first would eventually forget. `ready` is the promise a
 *   caller may await; every later read is memory only, and a mutation before
 *   the read lands is refused by the store rather than applied to an image the
 *   read is about to replace.
 *
 * A damaged file is a state, not a failure
 *   A missing, unreadable or damaged file is answered by the store in its own
 *   state: the load resolves, reads answer `undefined`, and a file that could
 *   not be copied aside is served read-only so its bytes are never replaced.
 *   This module adds no throw around that, which is what keeps a corrupt
 *   preference file from being a reason the extension does not start.
 *
 * Closing is the durability boundary
 *   `set` and `delete` change memory immediately and land in the file after the
 *   store's settle window. `close` flushes whatever is still pending and
 *   refuses later mutations, so a choice made moments before the window would
 *   have fired is not lost when the extension deactivates. The host's teardown
 *   is the only caller; this module arms no timer of its own.
 */

import { createNodeLayoutFs, createPrefsStore, prefsPath, type LayoutFs } from "@haruyuki/core";

/** The shell name in the file name; the desktop shell's file is `prefs-desktop.json`. */
export const PANEL_PREFS_SHELL = "vscode" as const;

/** What the store needs from the shell, plus the seams a test injects. */
export type PanelPrefsOptions = {
  /** `context.globalStorageUri.fsPath`; the file sits under its `layout` directory. */
  readonly globalStorage: string;
  /** Diagnostic sink for the store's codes and steps; never a path or a value. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** The filesystem. Defaults to the core's `node:fs/promises` adapter. */
  readonly fs?: LayoutFs;
  /** Timestamp source for corruption copies; defaults to the wall clock. */
  readonly clock?: () => Date;
  /** Write window in milliseconds; defaults to the core store's own window. */
  readonly debounceMs?: number;
};

/**
 * The handle the host keeps for one activation.
 *
 * Deliberately small: the four operations a consumer needs, plus the path it can
 * name in a diagnostic and the load promise it can await. Nothing here exposes
 * how the file is written, so the store's timing stays an implementation detail.
 */
export interface PanelPrefsStore {
  /** The absolute file this store owns. */
  readonly path: string;
  /**
   * The one load, begun at construction.
   *
   * Always resolves: a failure is the store's documented state, not a
   * rejection. Await it before trusting a read of a persisted value.
   */
  readonly ready: Promise<void>;
  /** The value for `key` from memory only; `undefined` when absent or not yet loaded. */
  get<T = unknown>(key: string): T | undefined;
  /** Store `key` in memory now and in the file after the write window. */
  set(key: string, value: unknown): void;
  /** Remove `key` in memory now and from the file after the write window. */
  delete(key: string): void;
  /** Flush what is pending and refuse later mutations. Idempotent. */
  close(): Promise<void>;
}

/**
 * Build the store over `prefsPath(globalStorage, "vscode")` and start its load.
 *
 * @param options the storage root plus the test seams
 * @returns the handle the composition root keeps for the activation
 */
export function createPanelPrefsStore(options: PanelPrefsOptions): PanelPrefsStore {
  const path = prefsPath(options.globalStorage, PANEL_PREFS_SHELL);

  const store = createPrefsStore({
    fs: options.fs ?? createNodeLayoutFs(options.log === undefined ? {} : { log: options.log }),
    prefsPath: path,
    ...(options.log === undefined ? {} : { log: options.log }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }),
  });

  // One load, and the same promise for every caller: a second read must not be
  // a second file operation. The catch keeps the documented "always resolves"
  // of `ready` true even if a store defect ever rejected, because no host code
  // awaits this and an unhandled rejection would surface as a crash.
  const ready = store.load().catch(() => {
    options.log?.("PANEL_PREFS_LOAD_FAILED");
  });

  return {
    path,
    ready,
    get<T = unknown>(key: string): T | undefined {
      return store.get<T>(key);
    },
    set(key: string, value: unknown): void {
      store.set(key, value);
    },
    delete(key: string): void {
      store.delete(key);
    },
    close(): Promise<void> {
      return store.close();
    },
  };
}
