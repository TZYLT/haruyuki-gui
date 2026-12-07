/**
 * The topic boundaries of the conversation on screen: asked for, not pushed.
 *
 * Why this is a request and not a subscription
 *   The topic index is a request/response capability: the engine answers once and
 *   pushes nothing when a marker is written. The renderer therefore asks when a
 *   conversation opens and again when a turn ends -- the two moments a boundary
 *   can appear -- instead of holding a subscription that would never deliver.
 *
 * Why the agent id is carried with the conversation
 *   The main process makes the call and its comment says why the pair matters: the
 *   implicit `default` conversation is keyed per agent, so a request naming only
 *   the conversation is answered "agent not found" by the backend. Both halves are
 *   therefore required here too, and the store refuses to ask with half of one.
 *
 * Why "not asked yet" is `null` and not `[]`
 *   An empty list is the engine saying the conversation has no topic markers, which
 *   is a real answer a page draws no dividers for. Before the first answer there is
 *   no answer at all, and a store that started at `[]` would be handing the page a
 *   claim nobody made -- which is why the host omits the prop for it.
 *
 * Why a conversation change clears the reading
 *   A window outlives the conversation it first named. Keeping the previous
 *   dividers while the new request is in flight would draw this reader boundaries
 *   from a conversation they are not looking at, and a divider is a claim about
 *   where a topic starts -- the worst kind of stale line to keep.
 *
 * Why a refusal leaves the reading absent
 *   A refusal is the capability layer saying it could not read the index, not the
 *   engine saying there are no markers. Both draw no dividers, but only one of them
 *   is a fact about the conversation, so the refusal is recorded and published as
 *   "not known" rather than as an empty list.
 */

import type { TopicBoundaryReading } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES, type TopicBoundariesReply } from "../shared/bridge.js";

/** The boundaries of one conversation, or `null` while the engine has not answered. */
export type TopicBoundariesReading = readonly TopicBoundaryReading[] | null;

/** The one member of the preload surface this module uses. */
export interface TopicsBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the store needs; every field is already true before it is built. */
export interface TopicBoundariesStoreOptions {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: TopicsBridgeSurface | null;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The conversation pair a request is made for. */
export interface TopicConversation {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The store the host writes into and the frame reads. */
export interface TopicBoundariesStore {
  /** The boundaries right now, or `null` while nothing has been read. */
  get(): TopicBoundariesReading;
  /** Called after each change; returns the unsubscribe handle. */
  subscribe(listener: () => void): () => void;
  /** Follow one conversation: clear the reading and ask once. */
  watch(agentId: string, conversationId: string): void;
  /** Ask again about the conversation being watched, keeping the reading. */
  refresh(): void;
  /** Release the reading: nothing is being watched. */
  clear(): void;
}

/** @param value any value @returns whether it is a non-empty string */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Read one boundary entry out of an untrusted reply.
 *
 * @param raw one element of the reply's list
 * @returns the boundary, or `null` when the entry cannot be read
 */
function readBoundary(raw: unknown): TopicBoundaryReading | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as {
    readonly boundaryMessageId?: unknown;
    readonly anchorMessageId?: unknown;
    readonly title?: unknown;
  };

  if (!isNonEmptyString(record.boundaryMessageId)) return null;

  const title = record.title;

  if (title !== null && typeof title !== "string") return null;

  // Carried, not derived: the page needs the place the marker was set as well as
  // the cut the engine computed from it. A host that sends only the cut keeps
  // working, because the field is omitted rather than invented.
  const anchor = record.anchorMessageId;

  return {
    boundaryMessageId: record.boundaryMessageId,
    ...(isNonEmptyString(anchor) ? { anchorMessageId: anchor } : {}),
    title,
  };
}

/**
 * Read a topic-boundaries reply into the list a page draws dividers from.
 *
 * A reply carrying `error` is a refusal, not an empty index, so it produces
 * `null`: "not known" rather than "none".
 *
 * @param value the untrusted answer
 * @returns the boundaries, or `null` when there is no answer to read
 */
export function readTopicReply(value: unknown): TopicBoundariesReading {
  if (typeof value !== "object" || value === null) return null;

  const record = value as { readonly boundaries?: unknown; readonly error?: unknown };

  if (record.error !== null && record.error !== undefined) return null;
  if (!Array.isArray(record.boundaries)) return null;

  const rows: TopicBoundaryReading[] = [];

  for (const raw of record.boundaries) {
    const boundary = readBoundary(raw);

    if (boundary === null) return null;

    rows.push(boundary);
  }

  return Object.freeze(rows);
}

/**
 * The engine's or the capability layer's own sentence for a refused reply.
 *
 * Read rather than reformatted: the point of carrying it into the log is that it
 * says which of the two refused and why, in the words of whichever did.
 *
 * @param value the raw reply
 * @returns the sentence, or `null` when the reply carried none
 */
function refusalTextOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;

  const error = (value as { readonly error?: unknown }).error;

  return typeof error === "string" && error.trim().length > 0 ? error : null;
}

/** Whether two readings would draw the same dividers. */
function sameBoundaries(a: TopicBoundariesReading, b: TopicBoundariesReading): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.length !== b.length) return false;

  return a.every((boundary, index) => {
    const other = b[index];

    return (
      other !== undefined &&
      boundary.boundaryMessageId === other.boundaryMessageId &&
      boundary.anchorMessageId === other.anchorMessageId &&
      boundary.title === other.title
    );
  });
}

type TopicInvalidationListener = (conversationId: string | null) => void;
const topicInvalidationListeners = new Set<TopicInvalidationListener>();

/** Notify every mounted topic-boundary store that markers changed. */
export function notifyTopicBoundariesChanged(conversationId: string | null = null): void {
  for (const listener of topicInvalidationListeners) {
    listener(conversationId);
  }
}

/** Subscribe to renderer-wide topic-boundary invalidations. */
export function subscribeTopicBoundariesChanged(listener: TopicInvalidationListener): () => void {
  topicInvalidationListeners.add(listener);

  return () => {
    topicInvalidationListeners.delete(listener);
  };
}

/**
 * Build the desktop's topic-boundaries store.
 *
 * @param options the bridge and the log sink
 * @returns the store, ready to be handed to the session-facts boundary
 */
export function createTopicBoundariesStore(
  options: TopicBoundariesStoreOptions,
): TopicBoundariesStore {
  const log = options.log ?? ((): void => undefined);

  let held: TopicBoundariesReading = null;
  let watched: TopicConversation | null = null;

  /**
   * Bumped per request, so an answer to a question asked before the conversation
   * changed cannot land on the new page. `invoke` is one promise per call and the
   * channel carries no correlation id of its own, so the guard has to live here.
   */
  let generation = 0;

  const listeners = new Set<() => void>();

  /** Publish a new reading, but only when it differs. */
  function commit(next: TopicBoundariesReading): void {
    if (sameBoundaries(next, held)) return;

    held = next;

    for (const listener of [...listeners]) listener();
  }

  /** Ask once about the watched conversation. */
  function ask(conversation: TopicConversation): void {
    generation += 1;

    const asked = generation;

    if (options.bridge === null) {
      log("TOPICS_NO_BRIDGE", {});

      return;
    }

    void options.bridge
      .invoke(BRIDGE_CHANNEL_NAMES.topicBoundaries, conversation)
      .then((raw) => {
        if (asked !== generation) return;

        const answer = readTopicReply(raw);

        if (answer === null) {
          // A refusal or a malformed reply is not "no topics": the reading stays
          // unknown, which draws the same page without making the claim.
          //
          // The engine's own sentence travels with the code. Without it a reader
          // looking at a conversation with no dividers has no way to tell "the
          // engine has marked no topic" from "the request was refused", and those
          // need opposite fixes -- one is a correct empty page and the other is a
          // broken feature that looks identical.
          log("TOPICS_UNREADABLE", { reason: refusalTextOf(raw) });

          return;
        }

        commit(answer);
      })
      .catch(() => {
        if (asked !== generation) return;

        log("TOPICS_REQUEST_FAILED", {});
      });
  }

  return {
    get(): TopicBoundariesReading {
      return held;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    watch(agentId: string, conversationId: string): void {
      const switched =
        watched === null ||
        watched.agentId !== agentId ||
        watched.conversationId !== conversationId;

      watched = { agentId, conversationId };

      if (switched) {
        // The previous conversation's dividers are not this one's, and its answer
        // has not arrived: the reading goes back to unknown. Bumping the
        // generation retires the question still in flight with it.
        generation += 1;
        commit(null);
      }

      ask({ agentId, conversationId });
    },

    refresh(): void {
      if (watched === null) return;

      ask(watched);
    },

    clear(): void {
      if (watched === null) return;

      watched = null;
      generation += 1;

      // Nothing is being watched, so nothing is known.
      commit(null);
    },
  };
}
