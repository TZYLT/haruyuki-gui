/**
 * The created-agent markers that must survive a child, a home trial and an
 * editor reload.
 *
 * Why this is not the general preference store
 *   `createPanelPrefsStore` debounces writes and only `close` flushes them. An
 *   agent's first-tier marker cannot wait: if the editor exits after the id is
 *   exposed but before the marker reaches disk, the next bind sees an ordinary
 *   agent and may leave it on the engine's default tier. This store therefore
 *   acknowledges every add and clear with a completed write and a readback.
 *
 * Why markers are scoped to one home
 *   Agent ids are the engine's, and two engine homes can use the same id space.
 *   A marker written while one home was active must never state `standard` for
 *   an agent of another home. The file name is derived from the canonical home
 *   path, and the document records the same path as a check.
 *
 * What "unreadable" means
 *   A malformed or foreign document is not an empty set. It is reported as
 *   unreadable, and the caller refuses to initialize rather than guessing that
 *   no agent is waiting. Failing closed keeps the safe tier from being skipped
 *   silently.
 *
 * What this store deliberately does not do
 *   It does not infer a created id from an agent-list difference. Agent lists
 *   are shared by concurrent creates and can move between homes, so a guessed
 *   id could re-state `standard` over an existing agent's chosen tier. The id
 *   is recorded only from the create reply the child actually returned.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import type { PermissionMode } from "@haruyuki/core";

/** One agent's marker state as the store can report it. */
export type FirstTierState = "pending" | "configured" | "unreadable";

/** The durable half of the first-tier hand-off. */
export interface FirstTierStore {
  /** Read one agent's marker after every earlier write has settled. */
  read(agentId: string): Promise<FirstTierState>;
  /** Record an id before the create reply is exposed. */
  add(agentId: string): Promise<boolean>;
  /** Remove an id only after its bind verified the tier. */
  clear(agentId: string): Promise<boolean>;
}

/** One bind's claim on an agent's pending marker. */
export interface FirstTierClaim {
  /** The tier to state on this bind, or `undefined` to preserve the saved one. */
  readonly mode: PermissionMode | undefined;
  /**
   * Why this bind must be refused before any engine call.
   *
   * Present for an unreadable or foreign marker file: the host cannot prove the
   * agent is not waiting for its safe initialization, so it must not bind it
   * blind.
   */
  readonly refusal?: string;
  /**
   * Release the claim after the engine answered.
   *
   * `verified` is true only when the bind succeeded and its tier was proven.
   * The answer is false when that bind succeeded but the durable clear failed:
   * the caller must fail the bind before exposing the runtime.
   */
  finish(verified: boolean): Promise<boolean>;
}

/** The serialized hand-off the sender calls at the actual bind. */
export interface FirstTier {
  readonly ready: Promise<void>;
  /** Read a marker, waiting for the store's first load. */
  state(agentId: string): Promise<FirstTierState>;
  /** Record a created id from the child's confirmed reply. */
  add(agentId: string): Promise<boolean>;
  /** Claim initialization for one agent; concurrent panels queue behind it. */
  begin(agentId: string): Promise<FirstTierClaim>;
}

/** The per-home stores this activation has opened. */
export interface FirstTierBank {
  /** The hand-off for one home; the same home returns the same instance. */
  forHome(home: string): FirstTier;
  /** A hand-off that follows the current home on every call. */
  follow(home: () => string): FirstTier;
}

/** One JSON document; every field is required. */
type MarkerDocument = {
  readonly version?: unknown;
  readonly home?: unknown;
  readonly pending?: unknown;
};

/** @param value any value @returns whether it is a plain object */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Canonicalize one home path for a marker file name.
 *
 * `resolve` removes relative segments and trailing separators. Windows also
 * compares paths case-insensitively, so the key is lower-cased there; this is
 * a *file name* key, not a path the engine is asked to open.
 *
 * @param home the active engine home
 * @returns a stable, bounded key
 */
export function canonicalHomeKey(home: string): string {
  const absolute = resolve(home);

  return (process.platform === "win32" ? absolute.toLowerCase() : absolute).replace(/[\\/]+$/, "");
}

/**
 * The marker file for one home.
 *
 * A hash keeps the file name bounded and avoids a directory tree mirroring the
 * home path. The canonical path is also stored inside the document, so a hash
 * collision or a hand-edited file is refused rather than trusted.
 *
 * @param storageRoot the extension's global storage
 * @param home the active engine home
 * @returns the file this home owns
 */
export function firstTierFileFor(storageRoot: string, home: string): string {
  const key = canonicalHomeKey(home);
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 16);

  return join(storageRoot, "settings-first-tier", `${digest}.json`);
}

/**
 * Build the store over one home's file.
 *
 * @param file the JSON file this home owns
 * @param home the canonical home path stored inside it
 * @returns the three operations; failures are reported, never thrown
 */
export function createFirstTierStore(file: string, home: string): FirstTierStore {
  let cache: Set<string> | null = null;
  let unreadable = false;
  let writes: Promise<void> = Promise.resolve();
  let ready: Promise<void> | null = null;
  const canonical = canonicalHomeKey(home);

  /** Read the current document into memory; malformed/foreign is unreadable. */
  async function readDocument(): Promise<void> {
    unreadable = false;

    try {
      const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
      const record = recordOf(raw) as MarkerDocument | null;
      const pending = record?.["pending"];
      const seenHome = record?.["home"];

      if (
        record?.["version"] !== 1 ||
        seenHome !== canonical ||
        !Array.isArray(pending) ||
        pending.some((id) => typeof id !== "string")
      ) {
        unreadable = true;
        cache = null;
        return;
      }

      cache = new Set(pending.filter((id): id is string => typeof id === "string"));
    } catch (error: unknown) {
      const code = recordOf(error)?.["code"];

      if (code === "ENOENT") {
        cache = new Set();
        return;
      }

      unreadable = true;
      cache = null;
    }
  }

  /** Load once; every later read or write refreshes from disk. */
  function load(): Promise<void> {
    ready ??= readDocument();
    return ready;
  }

  /** Serialize writers so two panels cannot interleave one file. */
  function serialize(write: () => Promise<boolean>): Promise<boolean> {
    const result = writes.then(write, write);
    writes = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  }

  /**
   * Write one set through a flushed temporary sibling and read it back.
   *
   * The replacement is atomic: a failure before `rename` leaves the previous
   * document, and therefore every unrelated marker, untouched.
   */
  async function persist(pending: Set<string>): Promise<boolean> {
    const expected = [...pending].sort();
    const text = JSON.stringify({ version: 1, home: canonical, pending: expected }, null, 2) + "\n";
    const temporary = `${file}.${randomUUID()}.tmp`;

    try {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(temporary, text, { encoding: "utf8", flag: "wx", flush: true });
      await rename(temporary, file);

      const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
      const record = recordOf(parsed) as MarkerDocument | null;
      const readPending = record?.["pending"];

      return (
        record?.["version"] === 1 &&
        record?.["home"] === canonical &&
        Array.isArray(readPending) &&
        readPending.length === expected.length &&
        readPending.every((id, index) => id === expected[index])
      );
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined);
      return false;
    }
  }

  return {
    async read(agentId: string): Promise<FirstTierState> {
      await load();
      await writes.catch(() => undefined);
      // Another window may have cleared this marker. A cached "pending" here
      // would re-send standard over a tier the reader has since chosen.
      await readDocument();

      if (unreadable || cache === null) return "unreadable";

      return cache.has(agentId) ? "pending" : "configured";
    },

    async add(agentId: string): Promise<boolean> {
      await load();

      return serialize(async () => {
        await readDocument();

        if (unreadable || cache === null) return false;
        if (cache.has(agentId)) return true;

        cache.add(agentId);

        if (await persist(cache)) return true;

        cache.delete(agentId);
        return false;
      });
    },

    async clear(agentId: string): Promise<boolean> {
      await load();

      return serialize(async () => {
        await readDocument();

        if (unreadable || cache === null) return false;
        if (!cache.delete(agentId)) return true;

        if (await persist(cache)) return true;

        cache.add(agentId);
        return false;
      });
    },
  };
}

/**
 * Build the serialized first-tier hand-off over one store.
 *
 * @param store the durable marker file
 * @returns the hand-off the sender consults at bind time
 */
export function createFirstTier(store: FirstTierStore): FirstTier {
  /** Per-agent tail: a second panel waits for the first bind to finish. */
  const locks = new Map<string, Promise<void>>();

  async function acquire(agentId: string): Promise<() => void> {
    const previous = locks.get(agentId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });

    locks.set(
      agentId,
      previous.then(
        () => current,
        () => current,
      ),
    );

    await previous;
    return release;
  }

  return {
    ready: store.read("__readiness__").then(() => undefined),

    state: (agentId) => store.read(agentId),

    add: (agentId) => store.add(agentId),

    async begin(agentId: string): Promise<FirstTierClaim> {
      await store.read("__readiness__");
      const release = await acquire(agentId);
      const state = await store.read(agentId);

      if (state === "unreadable") {
        release();
        return {
          mode: undefined,
          refusal: "the created-agent marker file is unreadable",
          finish: async () => true,
        };
      }

      if (state !== "pending") {
        release();
        return { mode: undefined, finish: async () => true };
      }

      let finished = false;

      return {
        mode: "standard",
        async finish(verified: boolean): Promise<boolean> {
          if (finished) return true;
          finished = true;

          try {
            if (!verified) return true;

            // The bind landed the safe tier, but the durable marker is still
            // there. The caller must fail the bind before exposing the runtime:
            // a marker that survives this process would apply standard again
            // after a restart, over a tier the reader changed in the meantime.
            return await store.clear(agentId);
          } finally {
            release();
          }
        },
      };
    },
  };
}

/**
 * Build the per-home bank the controller consults at bind and create time.
 *
 * @param storageRoot the extension's global storage
 * @returns a bank that keeps one store instance per canonical home
 */
export function createFirstTierBank(storageRoot: string): FirstTierBank {
  const stores = new Map<string, FirstTier>();

  const forHome = (home: string): FirstTier => {
    const key = canonicalHomeKey(home);
    const existing = stores.get(key);

    if (existing !== undefined) return existing;

    const store = createFirstTier(createFirstTierStore(firstTierFileFor(storageRoot, home), home));
    stores.set(key, store);
    return store;
  };

  return {
    forHome,
    follow: (home) => ({
      ready: Promise.resolve(),
      state: (agentId) => forHome(home()).state(agentId),
      add: (agentId) => forHome(home()).add(agentId),
      begin: (agentId) => forHome(home()).begin(agentId),
    }),
  };
}
