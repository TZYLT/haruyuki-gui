/**
 * The queued turns the desktop window is showing, as the engine reported them.
 *
 * Why the renderer has to ask
 *   How many turns the engine is holding for a conversation is folded by the core
 *   and pushed on `view.queuedCount`. The pushed answer is the only source: the
 *   selector reads the queue entity the fold published, so a count reconstructed
 *   here -- from the blocks the page happens to hold, from the frames it saw, or
 *   from the device's approval counter -- would be a second answer to "how many
 *   are waiting" and the two would disagree the moment a turn starts.
 *
 * Why the subscription is submitted as a frame
 *   The main process installs the session wiring on its control-frame hook, so a
 *   `session.subscribe` submitted through the ordinary frame channel is answered
 *   with `session.view` frames on the deliver channel. Nothing on the main side
 *   has to change, and this module does not need a channel of its own: it speaks
 *   the one request vocabulary the protocol already defines.
 *
 * Why "no answer yet" is `null` and not zero
 *   Zero is the engine saying nothing is waiting, which is a real answer the line
 *   draws nothing for. Before the first frame there is no answer at all, and a
 *   store that started at zero would be handing the page a figure nobody reported
 *   -- the exact "guessed number" the page's prop refuses. The unknown therefore
 *   travels as `null`, and the frame host omits the prop for it.
 *
 * Why a conversation change clears the count
 *   The selector is scoped by conversation, and a window outlives the
 *   conversation it first named. Keeping the previous figure while the new
 *   subscription is in flight would show this reader a queue belonging to a page
 *   they can no longer see, and the wrong number would look exactly like a right
 *   one. So the count drops back to unknown the moment the subscription moves,
 *   and the new answer fills it in.
 */

import {
  isQueuedCountOf,
  readQueuedCount,
  type FrameQueueCount,
  type QueuedCountReading,
} from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

/** The selector this module subscribes to, as the protocol spells it. */
const QUEUED_COUNT_SELECTOR = "view.queuedCount";

/** The one member of the preload surface this module uses. */
export interface QueueCountBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the store needs; every field is already true before it is built. */
export interface QueueCountStoreOptions {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: QueueCountBridgeSurface | null;
  /**
   * The instance id these subscriptions belong to.
   *
   * The core keys its subscription table by instance, so a second id would be a
   * second subscription answering the same selector for the same conversation.
   * It is the window's own name, not any page tab's: one window shows one
   * conversation's queue.
   */
  readonly instanceId: string;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The store the bridge writes into and the frame reads. */
export interface QueueCountStore extends FrameQueueCount {
  /** Apply one `session.view` payload; anything else is ignored. */
  receive(payload: string): void;
  /**
   * Follow one conversation; a different conversation replaces the current
   * subscription and returns the count to unknown until the new answer lands.
   */
  watch(conversationId: string): void;
  /** Release the current subscription and forget the count. */
  unwatch(): void;
}

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly instanceId?: unknown;
  readonly selector?: unknown;
  /** The params the answer was asked with; a scoped selector restates its scope. */
  readonly params?: Readonly<Record<string, unknown>>;
  readonly revision?: unknown;
  readonly value?: unknown;
}

/** A correlation id; the core does not answer a subscription on it. */
let nextRequest = 0;

/** @returns a fresh id for one request frame */
function nextRequestId(): string {
  nextRequest += 1;

  return `queue-count-${String(nextRequest)}`;
}

/**
 * Build the frame text for one subscribe/unsubscribe pair.
 *
 * `seq` is zero, as it is for every renderer-originated control frame: numbering
 * what a renderer sends would collide with the numbers the core issues on the
 * same channel.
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
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: type,
    body: {
      instanceId,
      selector: QUEUED_COUNT_SELECTOR,
      params: conversationId === null ? {} : { conversationId },
    },
    reqId: nextRequestId(),
  });
}

/**
 * Build the desktop's queue-count store.
 *
 * @param options the bridge, the instance id and the log sink
 * @returns the store, ready to be handed to the frame
 */
export function createQueueCountStore(options: QueueCountStoreOptions): QueueCountStore {
  const log = options.log ?? ((): void => undefined);

  let held: QueuedCountReading = null;
  let watched: string | null = null;
  /** The highest revision applied, so a late frame cannot go back. */
  let seen = -1;

  const listeners = new Set<() => void>();

  /** Publish a new reading, but only when it differs. */
  function commit(next: QueuedCountReading): void {
    if (next === held) return;

    held = next;

    for (const listener of [...listeners]) listener();
  }

  /** Send one request frame, or report that there was nowhere to send it. */
  function submit(frame: string): void {
    if (options.bridge === null) {
      log("QUEUE_COUNT_NO_BRIDGE", {});
      return;
    }

    void options.bridge.invoke(BRIDGE_CHANNEL_NAMES.frameSubmit, frame).catch(() => {
      // A frame that could not be submitted leaves the subscription unopened and
      // the count unknown; the next conversation change re-sends it. There is
      // nothing to show the reader: an unknown count and an empty queue draw the
      // same page, and a notice for the second would cry wolf on a reload.
      log("QUEUE_COUNT_SUBMIT_FAILED", {});
    });
  }

  return {
    get(): QueuedCountReading {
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

      if (typeof parsed !== "object" || parsed === null) return;

      const frame = parsed as Record<string, unknown>;

      if (frame["t"] !== "session.view") return;

      const body = frame["body"];

      if (typeof body !== "object" || body === null) return;

      const view = body as SessionViewBody;

      if (view.selector !== QUEUED_COUNT_SELECTOR) return;
      if (typeof view.revision !== "number") return;

      // An answer about a conversation this window is not showing is one that
      // overtook the switch. A count is per conversation, so applying it would
      // put a stranger's figure on this page -- and a wrong number looks exactly
      // like a right one. The rule is the shared seam's, so both shells agree.
      if (!isQueuedCountOf(view.params, watched)) return;

      // A frame older than one already applied is a reordering, not news: the
      // core numbers its frames, but a withheld push and a later one can arrive
      // out of order, and applying the older value would put a stale figure on a
      // line that has since moved.
      if (view.revision < seen) return;

      seen = view.revision;

      const next = readQueuedCount(view.value);

      // An unreadable value is a version skew, not an empty queue: reading it as
      // zero would claim nothing is waiting on the strength of a value this side
      // could not read. The last answer stands instead.
      if (next === null) {
        log("QUEUE_COUNT_UNREADABLE", {});
        return;
      }

      commit(next);
    },

    watch(conversationId: string): void {
      if (watched === conversationId) return;

      if (watched !== null) {
        submit(frameOf("session.unsubscribe", options.instanceId, null));
      }

      watched = conversationId;

      // A different conversation's answers start at the beginning, and its
      // figure starts unknown: a revision is only comparable within one
      // subscription, and the previous conversation's count is not this one's.
      seen = -1;
      commit(null);

      submit(frameOf("session.subscribe", options.instanceId, conversationId));
    },

    unwatch(): void {
      if (watched === null) return;

      watched = null;
      seen = -1;

      // Nothing is being watched, so nothing is known: leaving the last figure
      // in place would keep a line on screen for a conversation no subscription
      // is reporting on any more.
      commit(null);

      submit(frameOf("session.unsubscribe", options.instanceId, null));
    },
  };
}
