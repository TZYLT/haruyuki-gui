/**
 * The queued turns of the conversation on screen, as one subscription.
 *
 * ## Why this is a subscription and not a pull
 *
 * `entity.queue` is one of the selectors the protocol declares as subscribable and
 * scoped by conversation: the session wiring answers it with `session.view` frames
 * and pushes a new one whenever the queue moves. Asking once would draw the queue
 * as it was when the page mounted and never again, which is exactly the surface a
 * concurrent-work page must not be.
 *
 * ## Why an absent entity is drawn as an empty queue
 *
 * The engine publishes a queue entity when a queue frame arrives, so a session that
 * has never queued anything has no entity and the selector refuses. That refusal is
 * not a failure the reader can act on: `view.queuedCount` answers zero for the same
 * state, and an empty list is what that zero means. Every other refusal keeps the
 * last answer and records a code, because a queue this side could not read must not
 * be redrawn as "nothing waiting".
 */

import { queuedTurnsOf, type QueuedTurnView } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import {
  QUEUE_DEPARTURES_SELECTOR,
  readQueueDeparturesPush,
  type QueueDepartureDisposition,
} from "../shared/channels/queue.js";

/** The selector this store subscribes to, as the protocol spells it. */
const QUEUE_SELECTOR = "entity.queue";

/** One conversation's queue, or what this side knows about it. */
export type QueueTurnsReading =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly turns: readonly QueuedTurnView[] }
  | { readonly kind: "error"; readonly message: string };

/** The one member of the preload surface this module uses. */
export interface QueueTurnsBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the store needs. */
export interface QueueTurnsStoreOptions {
  readonly bridge: QueueTurnsBridgeSurface | null;
  readonly instanceId: string;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The store the bridge writes into and the page reads. */
export interface QueueTurnsStore {
  get(): QueueTurnsReading;
  subscribe(listener: () => void): () => void;
  /** Apply one control-channel payload; anything that is not our answer is ignored. */
  receive(payload: string): void;
  /** Follow one conversation, or stop following when it is `null`. */
  watch(conversationId: string | null): void;
  /** Ask again about the conversation being followed; the reading stays. */
  refresh(): void;
  /**
   * The engine's reason one row left the followed queue, when one was pushed.
   *
   * `null` means no reason was reported -- either the push has not arrived yet or
   * the removal had no departure frame behind it -- and the page draws its neutral
   * "left the queue" sentence for it.
   */
  departureOf(itemId: string): QueueDepartureDisposition | null;
}

/** How many departure reasons one subscription remembers. */
const DEPARTURE_MEMORY = 32;

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly selector?: unknown;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly revision?: unknown;
  readonly value?: unknown;
}

/** A correlation id; the core does not answer a subscription on it. */
let nextRequest = 0;

/**
 * The frame text for one subscribe/unsubscribe pair.
 *
 * @param type the request type
 * @param instanceId the instance the subscription belongs to
 * @param conversationId the conversation to scope it to, for a subscription
 * @returns the JSON text the main process hands to the wiring
 */
function frameOf(
  type: "session.subscribe" | "session.unsubscribe",
  instanceId: string,
  conversationId: string | null,
): string {
  nextRequest += 1;

  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: type,
    body: {
      instanceId,
      selector: QUEUE_SELECTOR,
      params: conversationId === null ? {} : { conversationId },
    },
    reqId: `queue-turns-${String(nextRequest)}`,
  });
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read one `entity.queue` value into rows, or `null` when it is not a queue.
 *
 * @param value the answer's `value`
 * @returns the rows, or `null` when the value cannot be read
 */
export function readQueueTurns(value: unknown): readonly QueuedTurnView[] | null {
  if (!isRecord(value)) return null;

  const items = value["items"];

  if (!Array.isArray(items)) return null;
  if (!items.every((item) => isRecord(item))) return null;

  return queuedTurnsOf({ items: items as readonly Readonly<Record<string, unknown>>[] });
}

/**
 * Build the desktop's queue-turns store.
 *
 * @param options the bridge, the instance id and the log sink
 * @returns the store, ready to be handed to the page
 */
export function createQueueTurnsStore(options: QueueTurnsStoreOptions): QueueTurnsStore {
  const log = options.log ?? ((): void => undefined);

  let held: QueueTurnsReading = { kind: "loading" };
  let watched: string | null = null;
  let seen = -1;
  /** The most recent departure reason per item, for the receipt the reader sees. */
  const departed = new Map<string, QueueDepartureDisposition | null>();
  const listeners = new Set<() => void>();

  /** Publish a new reading, but only when it differs. */
  function commit(next: QueueTurnsReading): void {
    if (
      next.kind === held.kind &&
      (next.kind === "loading" ||
        (next.kind === "error" && held.kind === "error" && next.message === held.message) ||
        (next.kind === "ready" && held.kind === "ready" && next.turns === held.turns))
    ) {
      return;
    }

    held = next;

    for (const listener of [...listeners]) listener();
  }

  /** Send one request frame, or report that there was nowhere to send it. */
  function submit(frame: string): void {
    if (options.bridge === null) return;

    void options.bridge.invoke(BRIDGE_CHANNEL_NAMES.frameSubmit, frame).catch(() => {
      log("QUEUE_TURNS_SUBMIT_FAILED", {});
    });
  }

  return {
    get(): QueueTurnsReading {
      return held;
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

      if (!isRecord(parsed) || parsed["t"] !== "session.view") return;

      const body = parsed["body"];

      if (!isRecord(body)) return;

      const view = body as SessionViewBody;

      if (view.selector === QUEUE_DEPARTURES_SELECTOR) {
        // A push, not an answer: it carries no revision to compare, and the only
        // question is whether it describes the conversation being followed.
        const pushed = readQueueDeparturesPush(view.value);

        if (pushed === null || pushed.conversationId !== watched) return;

        for (const departure of pushed.departures) {
          departed.set(departure.itemId, departure.disposition);
        }

        while (departed.size > DEPARTURE_MEMORY) {
          const oldest = departed.keys().next();

          if (oldest.done === true) break;

          departed.delete(oldest.value);
        }

        return;
      }

      if (view.selector !== QUEUE_SELECTOR) return;
      if (typeof view.revision !== "number") return;

      // An answer about a conversation this store is not following overtook the
      // switch. A queue is per conversation, so applying it would put a stranger's
      // backlog on this page.
      const scope = isRecord(view.params) ? view.params["conversationId"] : undefined;

      if (typeof scope !== "string" || scope !== watched) return;
      if (view.revision < seen) return;

      seen = view.revision;

      if (isRecord(view.value) && view.value["ok"] === false) {
        // The selector refuses when no queue frame has ever arrived for this
        // conversation; that is an empty queue, which is the answer the count
        // selector gives for the same state.
        commit({ kind: "ready", turns: Object.freeze([]) });

        return;
      }

      const turns = readQueueTurns(view.value);

      if (turns === null) {
        log("QUEUE_TURNS_UNREADABLE", {});

        return;
      }

      commit({ kind: "ready", turns });
    },

    watch(conversationId: string | null): void {
      if (watched === conversationId) return;

      if (watched !== null) {
        submit(frameOf("session.unsubscribe", options.instanceId, null));
      }

      watched = conversationId;
      seen = -1;
      // A departure reason describes a row of the queue that was being followed;
      // another conversation's reasons are not this one's receipts.
      departed.clear();

      if (conversationId === null) {
        commit({ kind: "loading" });

        return;
      }

      commit({ kind: "loading" });
      submit(frameOf("session.subscribe", options.instanceId, conversationId));
    },

    refresh(): void {
      if (watched === null) return;

      // The reading stays on screen while the new one is in flight: a removal just
      // succeeded, so the rows already drawn are this conversation's, and blinking
      // them out would look like a second failure.
      submit(frameOf("session.subscribe", options.instanceId, watched));
    },

    departureOf(itemId: string): QueueDepartureDisposition | null {
      return departed.get(itemId) ?? null;
    },
  };
}
