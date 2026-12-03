/**
 * The local preferences store: small, per-machine user choices in their own file.
 *
 * What this owns
 *   One JSON file per shell (`layout/prefs-desktop.json` /
 *   `layout/prefs-vscode.json`) shaped `{ "version": 1, "values": { ... } }`.
 *   `values` is an open namespace of dotted keys -- `ui.fontScale`,
 *   `ui.notify.<event>`, `rail.leftHidden`, `pin.agents` -- and this module keeps
 *   no list of them on purpose: a later increment adds a key at the call site and
 *   the store must neither strip it nor reject it. Preferences are a separate
 *   file from the layout document because they change at a different cadence, are
 *   much smaller, and outlive a layout: the VS Code shell keeps preferences and no
 *   layout document at all.
 *
 * Memory first, disk after a window
 *   `draft-store.ts` writes through on every mutation because its caller awaits
 *   an ack that promises the bytes are already on disk. A preference has no ack:
 *   it is a switch or a choice the user expects to take effect at once, and a
 *   burst of them (dragging a density slider, muting several events) must not
 *   become a burst of temp-file-plus-rename pairs. So `set`/`delete` change
 *   memory synchronously and arm one timer; every further mutation pushes that
 *   timer forward, so a burst writes once when it settles. `flush()` is the
 *   durability boundary and `close()` is the exit path; only those wait for the
 *   disk, and they are what bounds a burst that never settles.
 *
 * A failed write keeps the new value
 *   When a debounced write fails, memory is deliberately NOT rolled back. The
 *   user just chose that value, and reverting it silently is worse than a file
 *   that is one burst behind. The failure is logged as a code plus the step, the
 *   store stays dirty, and the next mutation or `flush()` retries. This is the
 *   one place where this store must differ from `draft-store.ts`: there the
 *   caller gets an ack, so a rollback is how it learns the save failed. Here
 *   there is no caller to tell, so memory stays the truth and the disk catches up.
 *
 * Never lose a file we could not read
 *   A file that cannot be parsed, does not have the documented shape, or cannot
 *   be read at all must not block startup and must not throw at the caller. A
 *   parse or shape failure copies the bytes to
 *   `prefs-<shell>.corrupt-<timestamp>.json`, keeps the newest three copies, and
 *   continues from empty values -- writable when the copy succeeded, because the
 *   bytes are then safe somewhere else. A read error cannot be copied aside, so
 *   the store mirrors empty and refuses to write, the same reason
 *   `draft-store.ts` refuses to overwrite a file it never managed to read. A
 *   `version` above 1 was written by a newer build: the file is served as read
 *   and every mutation is refused, so its bytes stay exactly as they were.
 *
 * No shell name, no path, no value in a diagnostic
 *   The caller passes the file path (`prefsPath(userData, shell)`), exactly as
 *   the two other stores in this directory take theirs, so this module has no
 *   `desktop`/`vscode` constant to get wrong and two stores on two paths cannot
 *   alias. Log detail carries codes, phases, steps and counts: no absolute path
 *   and no preference value.
 *
 * No read ceiling, on purpose
 *   The two adjacent stores cap what they parse: a layout document is bounded by
 *   the validator, a draft file by its 10 MiB budget. A preferences file has no
 *   bound in its contract, and inventing one here would either refuse a key a
 *   later increment adds or need a second load path for a number nobody agreed
 *   to. What keeps the file small is the write path: a value has to survive a
 *   JSON round trip, and the caller only ever writes the handful of keys it owns.
 */

import { dirname } from "node:path";

import { atomicWrite, backupFile, pruneBackups } from "./layout-fs";
import type { LayoutFs } from "./layout-fs";
import { backupPathFor, corruptionPrefix, formatTimestamp } from "./layout-paths";

/**
 * The on-disk shape: a version and the open value namespace.
 *
 * `values` is `Record<string, unknown>` because the dotted keys are the caller's
 * vocabulary; naming them here would make this module the place an addition has
 * to be registered, which is exactly the coupling the open namespace avoids.
 *
 * `extras` names the same concept `DraftFile.extras` does -- file-level keys a
 * newer build wrote and this one does not understand. They are not nested under
 * an `extras` field on disk; they sit next to `version`. The loader therefore
 * keeps them in a parallel map and the write path flattens them back where they
 * came from. The field exists on this type so "what the store preserves" has a
 * name, not so anything serialises it.
 */
export type PrefsFile = {
  version: 1;
  values: Record<string, unknown>;
  extras?: Record<string, unknown>;
};

/** Default write window; the reason for a window at all is in the module docstring. */
export const PREFS_DEBOUNCE_MS = 500;

/**
 * Diagnostic log codes emitted by this store.
 *
 * Advisory only: none is a wire error and none is shown to the user. Exported so
 * a caller's log sink and a test can assert the reason instead of matching prose,
 * the same way `DRAFT_EVICTED_LOG` works.
 *
 *   PREFS_IO_ERROR          read/mkdir/write failed; detail `{ phase, step }`
 *   PREFS_CORRUPT           file unusable and copied aside; `{ phase, step, backup }`
 *   PREFS_READ_ONLY         mutation refused; `{ op, step: "version" | "io" }`
 *   PREFS_REFUSED           mutation refused; `{ op, reason: "before-load" | "closed" }`
 *   PREFS_INVALID_VALUE     value cannot be stored; `{ op }`
 *   PREFS_VERSION_ASSUMED   no version field, read as v1; `{ phase, assumed }`
 */
export const PREFS_IO_ERROR = "PREFS_IO_ERROR";
export const PREFS_CORRUPT = "PREFS_CORRUPT";
export const PREFS_READ_ONLY = "PREFS_READ_ONLY";
export const PREFS_REFUSED = "PREFS_REFUSED";
export const PREFS_INVALID_VALUE = "PREFS_INVALID_VALUE";
export const PREFS_VERSION_ASSUMED = "PREFS_VERSION_ASSUMED";

/** Corruption copies kept: the same newest-three rule as the two stores next door. */
const MAX_BACKUPS = 3;

/** Everything the store needs injected; no shell, no `userData` root. */
export type PrefsStoreOptions = {
  fs: LayoutFs;
  /** `prefsPath(userData, shell)`; the store never derives it. */
  prefsPath: string;
  /** Timestamp source for corruption-copy names; tests inject a fixed clock. */
  clock?: () => Date;
  /** Write window in milliseconds; tests shorten it or drive fake timers. */
  debounceMs?: number;
  /** Reason codes, phases and counts only: no path, no value. */
  log?: (code: string, detail?: Record<string, unknown>) => void;
};

/** The public surface both shells talk to. */
export type PrefsStore = {
  /**
   * Read the file once, from disk.
   *
   * Must resolve before the first mutation: a `set` before it is refused rather
   * than applied to a memory image that the read is about to replace. Every
   * failure (missing file, unreadable file, unusable file) ends in the
   * documented state and never throws.
   */
  load(): Promise<void>;
  /** The value for `key`, from memory only; synchronous by design. */
  get<T = unknown>(key: string): T | undefined;
  /** Store `key` in memory now and on disk after the write window. */
  set(key: string, value: unknown): void;
  /** Remove `key` from memory now and from the file after the write window. */
  delete(key: string): void;
  /** Land any pending write; resolves once the attempt is over, success or not. */
  flush(): Promise<void>;
  /** Whether the store is writable and its pending changes reached disk. */
  flushPersisted(): Promise<boolean>;
  /** Flush and release the timer. Mutations are refused afterwards. */
  close(): Promise<void>;
};

/** Why writes are refused after the load; `null` means the store is writable. */
type ReadOnlyReason = "version" | "io" | null;

/** A JSON object as `JSON.parse` produces them. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Define an own enumerable key, so a JSON `__proto__` stays a field.
 *
 * A plain assignment would reach the prototype instead of adding a key, and the
 * value would then disappear on the next write. Same helper, same reason as the
 * draft store.
 */
function defineKey(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** Every file-level key this version does not own, as own enumerable fields. */
function collectExtras(raw: Record<string, unknown>): Record<string, unknown> {
  const extras: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (key === "version" || key === "values") continue;
    defineKey(extras, key, raw[key]);
  }
  return extras;
}

/**
 * Whether a value can be stored at all.
 *
 * A preference has to survive a JSON round trip. `undefined`, a function and a
 * symbol serialise to nothing, which would drop the key from the file and make
 * the next load disagree with what the user chose; a cycle throws. Checking here,
 * rather than letting the debounced write discover it, keeps a value that can
 * never be written from becoming a write that retries forever.
 */
function isStorable(value: unknown): boolean {
  try {
    return JSON.stringify(value) !== undefined;
  } catch {
    return false;
  }
}

/**
 * A preferences store over one file.
 *
 * Nothing touches the filesystem until `load()` or the first write, and memory is
 * the authoritative copy once loaded: `get` never reads the disk, and a mutation
 * is visible to `get` before any byte moves.
 */
export function createPrefsStore(options: PrefsStoreOptions): PrefsStore {
  const { fs, prefsPath } = options;
  const clock = options.clock ?? ((): Date => new Date());
  const debounceMs = options.debounceMs ?? PREFS_DEBOUNCE_MS;
  const log = options.log ?? ((): void => undefined);

  const backupDir = dirname(prefsPath);
  const backupPrefix = corruptionPrefix(prefsPath);

  /** The values namespace, in the order `set` first introduced each key. */
  let values = new Map<string, unknown>();
  /** File-level keys this version does not know, copied through on write. */
  let extras: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  let loaded = false;
  /** The one in-flight read, so two concurrent `load()` calls read once. */
  let loading: Promise<void> | null = null;
  let readOnly: ReadOnlyReason = null;
  let closed = false;

  /** True when memory holds something the file does not. */
  let dirty = false;
  /** The one write window; a mutation inside it pushes the window forward. */
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Resolves after `mkdir`; a failed attempt is retried by the next write. */
  let directoryReady: Promise<void> | null = null;
  /** Tail of the serial queue; every read-modify-write runs behind it. */
  let tail: Promise<unknown> = Promise.resolve();

  function serialise<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function ensureDirectory(): Promise<void> {
    if (directoryReady === null) {
      directoryReady = fs.mkdir(backupDir).catch((error: unknown) => {
        directoryReady = null;
        throw error;
      });
    }
    return directoryReady;
  }

  /** Copy the current file aside and prune to the newest copies. Best effort. */
  async function preserve(): Promise<boolean> {
    const target = backupPathFor(prefsPath, formatTimestamp(clock()));
    const copied = await backupFile(fs, prefsPath, target);
    if (copied) await pruneBackups(fs, backupDir, backupPrefix, MAX_BACKUPS);
    return copied;
  }

  /** Honour "copy first, then continue from defaults" for an unusable file. */
  async function discardAsCorrupt(code: string, detail: Record<string, unknown>): Promise<void> {
    const backedUp = await preserve();
    values = new Map();
    extras = Object.create(null) as Record<string, unknown>;

    // Writable only if the unusable file was actually copied aside. Without a
    // copy the next mutation would replace the only remaining bytes, so the
    // store stays read-only instead of pretending the backup succeeded.
    readOnly = backedUp ? null : "io";
    log(code, { ...detail, backup: backedUp });
  }

  /**
   * The load ladder.
   *
   * There is no `stat` step: `LayoutFs.readFile` already answers `null` for a
   * missing file and rethrows everything else, which is the distinction this
   * store needs. The two adjacent stores also `stat` for a read ceiling; a
   * preferences file has none, for the reason in the module docstring.
   *
   * The order is parse, then object, then version, then `values`. Checking the
   * version before `values` is what lets a newer build's namespace be served as
   * written instead of judged by this build's shape rules, and a v1 file is only
   * judged once it is known to be this build's.
   */
  async function readFromDisk(): Promise<void> {
    let text: string | null;
    try {
      text = await fs.readFile(prefsPath);
    } catch {
      // Core cannot know what is on disk, so it must not offer to replace it.
      readOnly = "io";
      log(PREFS_IO_ERROR, { phase: "load", step: "read" });
      return;
    }
    // First run: defaults, and no file or directory created to say so.
    if (text === null) return;

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      await discardAsCorrupt(PREFS_CORRUPT, { phase: "load", step: "parse" });
      return;
    }
    if (!isRecord(raw)) {
      await discardAsCorrupt(PREFS_CORRUPT, { phase: "load", step: "shape" });
      return;
    }

    // A newer build owns this file. Serve what it wrote and refuse to touch it.
    if (typeof raw.version === "number" && raw.version > 1) {
      readOnly = "version";
      if (isRecord(raw.values)) values = new Map(Object.entries(raw.values));
      extras = collectExtras(raw);
      log(PREFS_READ_ONLY, { phase: "load", step: "version", version: raw.version });
      return;
    }

    // A file written before the version field existed is v1, exactly as the two
    // adjacent stores treat it: files in one directory must not disagree about
    // what a missing version means.
    const version = raw.version === undefined ? 1 : raw.version;
    if (raw.version === undefined) log(PREFS_VERSION_ASSUMED, { phase: "load", assumed: 1 });
    if (version !== 1) {
      await discardAsCorrupt(PREFS_CORRUPT, { phase: "load", step: "version" });
      return;
    }

    // An absent `values` is an empty namespace, not corruption: there is nothing
    // to lose, and treating it as corrupt would copy a file for no reason.
    // A present-but-wrong `values` is corruption, because the keys may be there.
    if (raw.values !== undefined && !isRecord(raw.values)) {
      await discardAsCorrupt(PREFS_CORRUPT, { phase: "load", step: "shape" });
      return;
    }
    if (isRecord(raw.values)) values = new Map(Object.entries(raw.values));
    extras = collectExtras(raw);
  }

  /** Read once. `loaded` flips even for a refused read: retrying is a loop. */
  function readOnce(): Promise<void> {
    return readFromDisk().finally(() => {
      loaded = true;
    });
  }

  async function load(): Promise<void> {
    if (loaded) return;
    if (loading === null) loading = readOnce();
    await loading;
  }

  /** Arm the write window; a mutation inside it pushes the window forward. */
  function armWindow(): void {
    // Trailing debounce, not a fixed window: a burst that keeps mutating writes
    // once, when it settles, which is the useful shape for a dragged slider or a
    // run of toggles. The cost is that a stream which never settles would never
    // write, so `flush()` is the bound -- and the exit path calls it.
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void persist();
    }, debounceMs);
  }

  function clearWindow(): void {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  }

  /** Exactly what the file contains: version, values, then unknown top-level keys. */
  function serialiseFile(): string {
    const stored: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, value] of values) defineKey(stored, key, value);

    // Typed as the declared on-disk shape: a writer that stops matching what the
    // loader accepts is a compile error here instead of a silent "every setting
    // vanished after an upgrade".
    const prefsFile: PrefsFile = { version: 1, values: stored };

    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    out["version"] = prefsFile.version;
    out["values"] = prefsFile.values;
    for (const key of Object.keys(extras)) defineKey(out, key, extras[key]);
    return `${JSON.stringify(out)}\n`;
  }

  /**
   * Write the memory image if it differs from the file.
   *
   * Resolves after the attempt, success or failure: a caller flushing on the exit
   * path must not be held up by a disk that is already refusing writes, so the
   * failure is reported through the log rather than through this promise.
   */
  function persist(): Promise<void> {
    if (!dirty) return Promise.resolve();
    // Cleared before the queue runs, so a mutation that lands while the write is
    // in flight marks the store dirty again rather than being mistaken for
    // written.
    dirty = false;
    return serialise(async () => {
      try {
        await ensureDirectory();
      } catch {
        dirty = true;
        log(PREFS_IO_ERROR, { phase: "write", step: "mkdir" });
        return;
      }
      try {
        // `serialiseFile` is evaluated inside this try: a value that became
        // circular after `set` fails here, not in the queue.
        await atomicWrite(fs, prefsPath, serialiseFile());
      } catch {
        // The disk is behind memory again. Keeping the value is the point: what
        // the user chose is still there for the next attempt.
        dirty = true;
        log(PREFS_IO_ERROR, { phase: "write", step: "write" });
      }
    });
  }

  /** The one gate every mutation passes: closed, unread, or read-only. */
  function mayMutate(op: "set" | "delete"): boolean {
    if (closed) {
      // A write accepted after `close` would arm a timer the owner already
      // believes it shut down. Refuse instead of resurrecting it.
      log(PREFS_REFUSED, { op, reason: "closed" });
      return false;
    }
    if (!loaded) {
      // Applying this to an empty mirror would either be lost when the read
      // lands or, worse, replace the file's contents with it.
      log(PREFS_REFUSED, { op, reason: "before-load" });
      return false;
    }
    if (readOnly !== null) {
      log(PREFS_READ_ONLY, { op, step: readOnly });
      return false;
    }
    return true;
  }

  function set(key: string, value: unknown): void {
    if (!mayMutate("set")) return;
    if (!isStorable(value)) {
      log(PREFS_INVALID_VALUE, { op: "set" });
      return;
    }
    values.set(key, value);
    dirty = true;
    armWindow();
  }

  function remove(key: string): void {
    if (!mayMutate("delete")) return;
    // Removing a key that is not there changes nothing, so it does not dirty the
    // store or arm a window.
    if (!values.delete(key)) return;
    dirty = true;
    armWindow();
  }

  async function flush(): Promise<void> {
    clearWindow();
    await persist();
    // A window that fired earlier may have a write queued behind the one just
    // started; waiting for the tail covers both.
    await tail;
  }

  async function close(): Promise<void> {
    if (closed) return;
    // Set before flushing: a mutation must not slip between the flush and the
    // timer release and leave a pending write behind a store nobody owns.
    closed = true;
    await flush();
  }

  return {
    load,
    get<T = unknown>(key: string): T | undefined {
      return values.get(key) as T | undefined;
    },
    set,
    delete: remove,
    flush,
    async flushPersisted() {
      await flush();
      return loaded && !closed && readOnly === null && !dirty;
    },
    close,
  };
}
