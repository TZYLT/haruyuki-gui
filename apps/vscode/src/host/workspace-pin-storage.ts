/**
 * The pin document: one file-shaped value, its delayed first read, and the
 * changes made before that read lands.
 *
 * Why this is its own module
 *   Reading and writing a pin list is a storage concern: a document shape, a
 *   validating read, a write that may be delayed, and the order in which an
 *   early change is replayed over the stored value. The pin surface on top owns
 *   a different question -- which home and agent an id belongs to, what a
 *   missing target means, and how the visible rows are ordered. Keeping the two
 *   apart makes the storage testable without an engine and keeps the pin module
 *   from growing a second responsibility.
 *
 * Why the first read can be late
 *   The panel's preference store reads its file asynchronously. A pin clicked
 *   before that read lands must not be treated as "the stored list is empty",
 *   because saving that empty list would erase every other home's pins. The
 *   document therefore starts empty, records each early change as an operation
 *   against one domain and one id, and replays those operations in order over
 *   the loaded value. Only then does it write, so the write is a merge rather
 *   than a replacement.
 *
 * Why an early change reports `persisted: false`
 *   The change is kept, but it has not reached the file yet. A command that
 *   shows "saved" from a write that is still pending would be claiming an
 *   effect only the merge can make true; the reason says the document is still
 *   loading, and the next successful write covers it.
 *
 * What this module does not know
 *   What a domain means. The key is an opaque string made by the navigation
 *   scope; this module stores it, never parses it, and never decides that two
 *   homes are the same.
 */

/** The shape the persisted pin document carries, so a future change can migrate it. */
export const WORKSPACE_PIN_STATE_VERSION = 1 as const;

/** The prefs key the pin document lives under, when the prefs port is the storage. */
export const WORKSPACE_PIN_PREFS_KEY = "workspace.conversationPins";

/** One activation's pin lists, by opaque domain key. */
export interface WorkspacePinsState {
  readonly version: typeof WORKSPACE_PIN_STATE_VERSION;
  readonly domains: Readonly<Record<string, readonly string[]>>;
}

/**
 * Where the pins are kept.
 *
 * Both operations are synchronous because the pin list is rendered from memory:
 * the store behind this port owns whatever write timing it needs. `ready` is the
 * one asynchronous fact the port may state, and it is the promise of the store's
 * first read; a port without it is read synchronously.
 */
export interface WorkspacePinStorage {
  /** The last persisted value, unvalidated; anything unreadable is empty. */
  load(): unknown;
  /** Replace the persisted value. A failing save must not throw out of a toggle. */
  save(state: WorkspacePinsState): void;
  /** Resolves when the backing store's first read has landed. */
  readonly ready?: Promise<unknown>;
}

/** The two preference operations the adapter needs, plus the store's first read. */
export interface PinPrefsPort {
  /** The store's own load promise; forwarded to the document by default. */
  readonly ready?: Promise<unknown>;
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
}

/** One change made before the backing store's first read landed. */
interface PendingPinOperation {
  readonly kind: "pin" | "unpin";
  /** The domain key captured when the change was made, never re-derived later. */
  readonly domain: string;
  readonly conversationId: string;
}

/** What one write attempt did. */
export interface WorkspacePinWrite {
  /** Whether the store now differs from before this call. */
  readonly changed: boolean;
  /** Whether the document reached the injected storage. */
  readonly persisted: boolean;
  /** Why a changed document was not written yet, when it was not. */
  readonly reason?: string;
}

/** The handle the pin surface keeps over the persisted lists. */
export interface WorkspacePinDocument {
  /**
   * Resolves once the backing store's first read has landed and its document is
   * published. Never rejects: a read failure is an empty list, not a refused
   * start. A change made before it resolves is kept in memory and re-applied to
   * the loaded document, so an early click cannot overwrite another domain.
   */
  readonly ready: Promise<void>;
  /** The current document; a fresh object after every change. */
  state(): WorkspacePinsState;
  /** The stored ids of one domain, most recently pinned first. */
  ids(domain: string): readonly string[];
  /**
   * Apply one explicit pin or unpin and read it back.
   *
   * Idempotent: asking for the state the domain already has changes nothing.
   * Before the first read lands, a change is recorded and `persisted` is false.
   *
   * @param domain the opaque domain key
   * @param conversationId the id to move
   * @param pinned `true` for pin, `false` for unpin
   * @returns what the write did
   */
  setPinned(domain: string, conversationId: string, pinned: boolean): WorkspacePinWrite;
  /** Observe document changes; returns the unsubscribe function. */
  subscribe(listener: (state: WorkspacePinsState) => void): () => void;
  /** Stop notifying and saving. Idempotent. */
  dispose(): void;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param error a thrown value @returns a sentence that can be drawn */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;

  const text = String(error);
  return text === "" ? "The pin document could not be read." : text;
}

/** @returns the empty document, with no domain list */
function emptyState(): WorkspacePinsState {
  return { version: WORKSPACE_PIN_STATE_VERSION, domains: {} };
}

/**
 * A domain key is opaque here, but the document only keeps keys a scope can
 * make: exactly two non-empty strings in a JSON pair. Anything else is dropped
 * so a hand-edited or damaged file cannot smuggle a key the surface never
 * produces.
 *
 * @param key the stored key
 * @returns whether the key has the scope shape
 */
function isDomainKey(key: string): boolean {
  try {
    const parsed: unknown = JSON.parse(key);

    return (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      parsed.every((value) => typeof value === "string" && value !== "")
    );
  } catch {
    return false;
  }
}

/**
 * Read a persisted document without trusting it.
 *
 * A damaged file is an empty list, not a refused start; an entry that cannot be
 * read is dropped on its own so one bad domain cannot hide the others.
 *
 * @param raw the storage's answer, unvalidated
 * @returns a document whose domains are frozen arrays of unique non-empty ids
 */
function readState(raw: unknown): WorkspacePinsState {
  if (!isRecord(raw) || raw["version"] !== WORKSPACE_PIN_STATE_VERSION) return emptyState();

  const domains = raw["domains"];

  if (!isRecord(domains)) return emptyState();

  const readable: Record<string, readonly string[]> = {};

  for (const [key, value] of Object.entries(domains)) {
    if (!isDomainKey(key) || !Array.isArray(value)) continue;

    const ids: string[] = [];

    for (const candidate of value) {
      if (typeof candidate !== "string" || candidate === "") continue;
      if (ids.includes(candidate)) continue;

      ids.push(candidate);
    }

    if (ids.length > 0) readable[key] = Object.freeze(ids);
  }

  return { version: WORKSPACE_PIN_STATE_VERSION, domains: Object.freeze(readable) };
}

/**
 * Build the pin document over an injected store.
 *
 * Initialization: the handle starts empty. When the storage names a `ready`
 * promise, changes made before it settles are kept in document order and
 * re-applied to the loaded document, which is then saved once; until then
 * {@link WorkspacePinDocument.ready} has not resolved. Without `ready` the load
 * is synchronous and the handle is ready at return. Writes never replace a
 * document they have not loaded: the merge is loaded-first, so a click made
 * during a slow read cannot erase another home's list.
 *
 * @param options the storage and an optional diagnostic sink
 * @returns the document the pin surface keeps
 */
export function createWorkspacePinDocument(options: {
  readonly storage: WorkspacePinStorage;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}): WorkspacePinDocument {
  const listeners = new Set<(state: WorkspacePinsState) => void>();
  let disposed = false;

  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  let readySettled = false;

  /** Let everybody waiting on {@link WorkspacePinDocument.ready} continue. */
  function settleReady(): void {
    if (readySettled) return;

    readySettled = true;
    resolveReady();
  }

  let loaded = false;
  let pending: PendingPinOperation[] = [];
  let document = emptyState();

  /** @param key a domain key @returns its stored ids */
  function ids(key: string): readonly string[] {
    return document.domains[key] ?? [];
  }

  /**
   * @param left one document
   * @param right another document
   * @returns whether both name the same domains in the same order
   */
  function statesEqual(left: WorkspacePinsState, right: WorkspacePinsState): boolean {
    const before = left.domains;
    const after = right.domains;

    if (Object.keys(before).length !== Object.keys(after).length) return false;

    for (const [key, value] of Object.entries(before)) {
      const other = after[key];

      if (other === undefined || other.length !== value.length) return false;
      if (other.some((id, index) => id !== value[index])) return false;
    }

    return true;
  }

  /**
   * Apply one recorded change to a document.
   *
   * Applying the recorded operations in order to the loaded document is what
   * makes an early click survive the read: the persisted domains are all there,
   * and only the named id of the named domain moves.
   *
   * @param state the document to change
   * @param operation the recorded change
   * @returns the changed document, or the same object when nothing moved
   */
  function applyOperation(
    state: WorkspacePinsState,
    operation: PendingPinOperation,
  ): WorkspacePinsState {
    const current = state.domains[operation.domain] ?? [];

    if (operation.kind === "pin") {
      if (current.includes(operation.conversationId)) return state;

      const domains: Record<string, readonly string[]> = {
        ...state.domains,
        [operation.domain]: Object.freeze([operation.conversationId, ...current]),
      };

      return { version: WORKSPACE_PIN_STATE_VERSION, domains: Object.freeze(domains) };
    }

    if (!current.includes(operation.conversationId)) return state;

    const remaining = current.filter((id) => id !== operation.conversationId);
    const domains: Record<string, readonly string[]> = { ...state.domains };

    if (remaining.length === 0) delete domains[operation.domain];
    else domains[operation.domain] = Object.freeze(remaining);

    return { version: WORKSPACE_PIN_STATE_VERSION, domains: Object.freeze(domains) };
  }

  /** @returns whether the document reached the storage */
  function save(): WorkspacePinWrite {
    try {
      options.storage.save(document);
      return { changed: true, persisted: true };
    } catch (error) {
      // The list on screen is still the user's decision; a failed write is
      // reported and retried by the next change, not rolled back silently.
      const reason = messageOf(error);

      options.log?.("WORKSPACE_PINS_SAVE_FAILED", { reason });
      return { changed: true, persisted: false, reason };
    }
  }

  /** Read the stored document, replay what was changed before it landed, publish it. */
  function publishLoaded(): void {
    if (loaded || disposed) {
      settleReady();
      return;
    }

    let stored: WorkspacePinsState;

    try {
      stored = readState(options.storage.load());
    } catch (error) {
      options.log?.("WORKSPACE_PINS_LOAD_FAILED", { reason: messageOf(error) });
      stored = emptyState();
    }

    let merged = stored;

    for (const operation of pending) merged = applyOperation(merged, operation);

    const mustSave = pending.length > 0 && !statesEqual(stored, merged);

    pending = [];
    loaded = true;
    document = merged;

    if (mustSave) save();

    for (const listener of listeners) listener(document);

    settleReady();
  }

  // A store that names no ready promise was read synchronously; one that does
  // is read once that promise settles. `prefs.ready` never rejects, and the
  // same handler on both arms keeps an unexpected rejection from hanging the
  // handle.
  if (options.storage.ready === undefined) publishLoaded();
  else void Promise.resolve(options.storage.ready).then(publishLoaded, publishLoaded);

  return {
    ready,
    state(): WorkspacePinsState {
      return document;
    },
    ids,
    setPinned(domain: string, conversationId: string, pinned: boolean): WorkspacePinWrite {
      if (disposed)
        return {
          changed: false,
          persisted: false,
          reason: "The pin document is closed.",
        };

      const current = ids(domain);

      if (current.includes(conversationId) === pinned) return { changed: false, persisted: loaded };

      const next =
        pinned && !current.includes(conversationId)
          ? [conversationId, ...current]
          : current.filter((id) => id !== conversationId);
      const domains: Record<string, readonly string[]> = { ...document.domains };

      if (next.length === 0) delete domains[domain];
      else domains[domain] = Object.freeze([...next]);

      const changed: WorkspacePinsState = {
        version: WORKSPACE_PIN_STATE_VERSION,
        domains: Object.freeze(domains),
      };

      document = changed;

      if (!loaded) {
        pending.push({ kind: pinned ? "pin" : "unpin", domain, conversationId });

        for (const listener of listeners) listener(document);

        return {
          changed: true,
          persisted: false,
          reason: "The pin document is still loading.",
        };
      }

      const outcome = save();

      for (const listener of listeners) listener(document);

      return outcome;
    },
    subscribe(listener: (state: WorkspacePinsState) => void): () => void {
      if (disposed) return () => undefined;

      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose(): void {
      if (disposed) return;

      disposed = true;
      listeners.clear();
      settleReady();
    },
  };
}

/**
 * Adapt the panel's preference store to {@link WorkspacePinStorage}.
 *
 * The store reads its file asynchronously, so the adapter forwards
 * `prefs.ready` as the storage's ready promise: the document waits for the real
 * read, then merges any click made meanwhile. The composition root may pass an
 * explicit promise instead when it already holds one. The store's own write
 * window is the durability boundary, so this module arms no timer.
 *
 * @param prefs the panel preference store
 * @param options an explicit first-read promise, when the caller holds one
 * @returns the storage port the document takes
 */
export function createPrefsWorkspacePinStorage(
  prefs: PinPrefsPort,
  options: { readonly ready?: Promise<unknown> } = {},
): WorkspacePinStorage {
  const ready = options.ready ?? prefs.ready;

  return {
    load(): unknown {
      return prefs.get<unknown>(WORKSPACE_PIN_PREFS_KEY);
    },
    save(state: WorkspacePinsState): void {
      prefs.set(WORKSPACE_PIN_PREFS_KEY, state);
    },
    ...(ready === undefined ? {} : { ready }),
  };
}
