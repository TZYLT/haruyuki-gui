/**
 * The panel's reading of the runtime-declared mod commands, as its own store.
 *
 * Why this is not a field of the session views
 *   The session views store already carries the tab figures, the approvals, the
 *   queued count, the context reading, the subagent list and the reload
 *   advertisement, and its file is at the repository's size limit. This reading
 *   has its own subscription, its own instance id and its own connection epoch,
 *   so it is the one selector that can move out without changing any other
 *   reading's contract: a page that has no mod commands asked for nothing, and a
 *   frame for this selector is simply not offered to the other store.
 *
 * Why the words are a list or `null`
 *   `null` is "the runtime has stated nothing yet" and `[]` is the runtime
 *   stating it has none. A menu that drew them the same way would tell a reader
 *   the runtime has no mods when it simply has not answered. An answer this side
 *   cannot read is a third case: it is a skew, not a withdrawal, so the last good
 *   reading stands rather than being cleared by a value nobody understood.
 *
 * Why a declaration is connection-scoped
 *   A reading is stamped with the generation its connection crossed. A frame from
 *   an epoch this panel has left is not news about the words on screen, however
 *   new its own revision looks; a first answer from a newer connection reopens
 *   the revision floor, because the two connections number their snapshots
 *   independently.
 *
 * What this module deliberately does not do
 *   It does not decide whether a command may run, does not build a provider, and
 *   does not read the command tree. It shows what the runtime declared; the host
 *   re-checks every gate at press time.
 */

import { postSessionRequest } from "./session-requests.js";

/** One runtime-declared command, in the shape the command tree offers words. */
export interface ModCommandWord {
  /** The wire id, without a leading slash. */
  readonly id: string;
  readonly description: string;
  /** The runtime's own argument hint, or `null`. */
  readonly usage: string | null;
}

/** The selector this store subscribes to, as the protocol spells it. */
const MOD_COMMANDS_SELECTOR = "view.modCommands";

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly instanceId: string;
  readonly selector: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly revision: number;
  readonly epoch: number;
  readonly value?: unknown;
}

/** The store the panel composition root owns and the transport reads. */
export interface ModCommandsView {
  /** The current words, or `null` when nothing was stated for this pair. */
  getSnapshot(): readonly ModCommandWord[] | null;
  subscribe(listener: () => void): () => void;
  /** Decode and apply one control frame; anything else is ignored. */
  receive(payload: string): void;
  /**
   * Follow one pair's declarations.
   *
   * A different pair starts from "nothing stated": the words on screen belonged
   * to the runtime this panel left.
   *
   * @param instanceId this panel's subscription instance
   * @param agentId the agent whose runtime declares words
   * @param conversationId the conversation the declaration was scoped to
   */
  watch(instanceId: string, agentId: string, conversationId: string): void;
  /** Release the subscription, by the id it was opened with. */
  unwatch(instanceId: string): void;
}

/** What one store is built from; every member has a working default. */
export interface ModCommandsViewOptions {
  /** A per-document prefix, so two panels' instance ids cannot collide. */
  readonly namespace?: string;
  /** Correlation-id source; injected so a test can count them. */
  readonly newRequestId?: () => string;
}

/**
 * Read one `view.modCommands` answer into the words a command tree offers.
 *
 * @param value the selector's value
 * @returns the words, `null` for "nothing stated", or `undefined` when unreadable
 */
function readWords(value: unknown): readonly ModCommandWord[] | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return undefined;

  const commands = (value as Record<string, unknown>)["commands"];

  if (!Array.isArray(commands)) return undefined;

  const words: ModCommandWord[] = [];

  for (const entry of commands) {
    if (typeof entry !== "object" || entry === null) return undefined;

    const row = entry as Record<string, unknown>;
    const id = row["id"];
    const description = row["description"];
    const usage = row["usage"];

    if (typeof id !== "string" || id === "") return undefined;
    if (typeof description !== "string" || description === "") return undefined;
    if (usage !== null && typeof usage !== "string") return undefined;

    words.push({ id, description, usage });
  }

  return words;
}

/**
 * Whether two readings state the same words.
 *
 * Compared by content because every answer builds a fresh list: an identity check
 * would make every frame a change.
 *
 * @param left the newer reading
 * @param right the applied reading
 * @returns whether they say the same thing
 */
function sameWords(
  left: readonly ModCommandWord[] | null,
  right: readonly ModCommandWord[] | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (left.length !== right.length) return false;

  return left.every((word, index) => {
    const other = right[index];

    return (
      other !== undefined &&
      word.id === other.id &&
      word.description === other.description &&
      word.usage === other.usage
    );
  });
}

/**
 * Build one panel's mod reading.
 *
 * @param options the namespace and the id source
 * @returns the store the composition root hands to the transport host
 */
export function createModCommandsView(options: ModCommandsViewOptions = {}): ModCommandsView {
  let next = 0;
  const newRequestId =
    options.newRequestId ??
    ((): string => {
      next += 1;

      return `mod-view-${String(next)}`;
    });
  const scoped = (id: string): string =>
    options.namespace === undefined ? id : `${options.namespace}:${id}`;

  let watching: string | null = null;
  let state: readonly ModCommandWord[] | null = null;
  let epoch = -1;
  let revision = -1;
  const listeners = new Set<() => void>();

  function commit(nextWords: readonly ModCommandWord[] | null): void {
    if (sameWords(nextWords, state)) return;

    state = nextWords;

    for (const listener of [...listeners]) listener();
  }

  return {
    getSnapshot(): readonly ModCommandWord[] | null {
      return state;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    receive(payload: string): void {
      let parsed: unknown;

      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }

      if (typeof parsed !== "object" || parsed === null) return;

      const frame = parsed as Record<string, unknown>;

      if (frame["t"] !== "session.view") return;

      const body = frame["body"];

      if (typeof body !== "object" || body === null) return;

      const view = body as SessionViewBody;

      if (view.selector !== MOD_COMMANDS_SELECTOR) return;
      if (typeof view.revision !== "number") return;
      if (watching === null || view.instanceId !== scoped(watching)) return;

      // A frame from a connection this panel has left is not news about the words
      // on screen, however new its own revision looks.
      const frameEpoch = typeof view.epoch === "number" ? view.epoch : epoch;

      if (frameEpoch < epoch) return;
      if (frameEpoch === epoch && view.revision < revision) return;

      if (frameEpoch > epoch) revision = -1;

      epoch = frameEpoch;
      revision = view.revision;

      const words = readWords(view.value);

      // Unreadable proves nothing about the runtime; the last good reading stands.
      if (words === undefined) return;

      commit(words);
    },

    watch(instanceId: string, agentId: string, conversationId: string): void {
      watching = instanceId;
      epoch = -1;
      revision = -1;
      commit(null);

      const scopedId = scoped(instanceId);

      postSessionRequest("session.subscribe", {
        instanceId: scopedId,
        selector: MOD_COMMANDS_SELECTOR,
        params: { agentId, conversationId },
        active: true,
        reqId: scoped(newRequestId()),
      });
    },

    unwatch(instanceId: string): void {
      if (watching !== instanceId) return;

      watching = null;
      epoch = -1;
      revision = -1;
      commit(null);

      postSessionRequest("session.unsubscribe", {
        instanceId: scoped(instanceId),
        selector: MOD_COMMANDS_SELECTOR,
        reqId: scoped(newRequestId()),
      });
    },
  };
}
