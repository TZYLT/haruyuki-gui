/**
 * What this window may offer for the reload command, as the engine advertised it.
 *
 * Why a store of its own rather than a field on the conversation transport
 *   The advertisement is scoped by agent and lives on the connection, while the
 *   transport is scoped by conversation and lives with the page. A composer that
 *   read it from the transport would have to re-read it whenever the page
 *   remounted, and a page that remounted after a reconnect would be drawing the
 *   answer to a question asked on the previous link.
 *
 * Why it subscribes through the existing frame entry
 *   The main process installs the session wiring on its control-frame hook, so a
 *   `session.subscribe` submitted through the ordinary frame channel is answered
 *   with `session.view` frames on the deliver channel. Nothing on the main side
 *   has to change, and this module needs no channel of its own: it speaks the one
 *   request vocabulary the protocol already defines, exactly as the queue count
 *   does.
 *
 * Why the answer is three words and not a boolean
 *   `unknown` is not `unsupported`. Before the first device frame, and after a
 *   connection boundary withdrew the last answer, nothing is known, and a
 *   two-valued store would have to pick one of them -- either offering a command
 *   no runtime has claimed, or hiding one that is simply not answered yet. The
 *   core keeps the distinction for this reason and this module carries it
 *   through unchanged.
 *
 * Why the instance and the agent are both part of the subscription key
 *   The selector is scoped by agent, and the core replaces an instance's entry
 *   when it is re-subscribed. A store that kept its instance while the agent
 *   changed would keep receiving another agent's answer, and a store that used a
 *   fresh instance per agent would leave a second entry answering the same
 *   selector. So the pair is the key: either half moving releases the old
 *   subscription and opens the new one.
 */

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

/** The selector this module subscribes to, as the protocol spells it. */
const RELOAD_AVAILABILITY_SELECTOR = "view.reloadAvailability";

/**
 * The three-word answer, spelled here rather than imported.
 *
 * The renderer may type-import the Node packages and never value-import them, and
 * this module has to read the value off a frame at runtime -- so the member set
 * is restated as a value this file owns. A reading this build does not recognise
 * is `unknown`, the same way an absent answer is.
 */
export type ReloadAvailability = "unknown" | "supported" | "unsupported";

/**
 * One reading, with the subscription generation it belongs to.
 *
 * The generation is what lets a consumer drop an answer to a question it is no
 * longer asking. A value alone cannot: `supported` read before an agent switch
 * and `supported` read after it are the same bytes carrying two different
 * meanings, and a caller comparing values would treat the older one as news.
 */
export interface ReloadReading {
  /** The three-word answer; `unknown` until the first frame for this key. */
  readonly availability: ReloadAvailability;
  /** Connection that supplied the current answer, when the frame identifies it. */
  readonly epoch: number | null;
  /**
   * Increments on every key change and every reconnect.
   *
   * A consumer keeps the generation it acted on and ignores a reading whose
   * generation is older, which is the one rule that makes a late frame harmless.
   */
  readonly generation: number;
}

/** The reading before anything has been asked: nothing is known. */
export const UNKNOWN_READING: ReloadReading = Object.freeze({
  availability: "unknown",
  epoch: null,
  generation: 0,
});

/** The one member of the preload surface this module uses. */
export interface ReloadBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the store needs; every field is already true before it is built. */
export interface ReloadAvailabilityStoreOptions {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: ReloadBridgeSurface | null;
  /**
   * The instance id these subscriptions belong to.
   *
   * One subscription per window, as the queue count has: the core replaces an
   * instance's entry when it is re-subscribed, and a second id would leave a
   * second entry answering the same selector -- two frames per change, racing to
   * set the same reading.
   */
  readonly instanceId: string;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The store the bridge writes into and a consumer reads. */
export interface ReloadAvailabilityStore {
  /** The current reading. */
  get(): ReloadReading;
  /** Observe changes; the listener runs after the reading moved. */
  subscribe(listener: () => void): () => void;
  /** Apply one control-channel payload; anything that is not this answer is ignored. */
  receive(payload: string): void;
  /**
   * Follow one agent; a different agent replaces the subscription.
   *
   * `null` releases it and returns the reading to unknown: there is no agent to
   * ask about, and leaving the previous answer standing would keep offering a
   * command whose owner is unknown.
   */
  watch(agentId: string | null): void;
  /** Release the subscription and forget the reading. */
  unwatch(): void;
}

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly instanceId?: unknown;
  readonly selector?: unknown;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly revision?: unknown;
  readonly epoch?: unknown;
  readonly value?: unknown;
}

/** A correlation id; the core does not answer a subscription on it. */
let nextRequest = 0;

/** @returns a fresh id for one request frame */
function nextRequestId(): string {
  nextRequest += 1;

  return `reload-availability-${String(nextRequest)}`;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the three-word reading it names, or `null` */
function readAvailability(value: unknown): ReloadAvailability | null {
  return value === "supported" || value === "unsupported" || value === "unknown" ? value : null;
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
 * @param agentId the agent to scope it to, for a subscription
 * @returns the JSON text the main process hands to the wiring
 */
function frameOf(
  type: "session.subscribe" | "session.unsubscribe",
  instanceId: string,
  agentId: string | null,
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: type,
    body: {
      instanceId,
      selector: RELOAD_AVAILABILITY_SELECTOR,
      params: agentId === null ? {} : { agentId },
    },
    reqId: nextRequestId(),
  });
}

/**
 * Build the desktop's reload-advertisement store.
 *
 * @param options the bridge, the instance id and the log sink
 * @returns the store, ready to be handed to the window
 */
export function createReloadAvailabilityStore(
  options: ReloadAvailabilityStoreOptions,
): ReloadAvailabilityStore {
  const log = options.log ?? ((): void => undefined);

  let held: ReloadReading = UNKNOWN_READING;
  let watched: string | null = null;
  /** The highest revision applied for the current key, so a late frame cannot go back. */
  let seen = -1;
  /** The highest connection generation applied, for the same reason across a reconnect. */
  let epoch = -1;

  const listeners = new Set<() => void>();

  /** Publish a new reading, but only when it differs. */
  function commit(next: ReloadReading): void {
    if (next.availability === held.availability && next.epoch === held.epoch) return;

    held = next;

    for (const listener of [...listeners]) listener();
  }

  /** Send one request frame, or report that there was nowhere to send it. */
  function submit(frame: string): void {
    if (options.bridge === null) {
      log("RELOAD_AVAILABILITY_NO_BRIDGE", {});
      return;
    }

    void options.bridge.invoke(BRIDGE_CHANNEL_NAMES.frameSubmit, frame).catch(() => {
      // A frame that could not be submitted leaves the subscription unopened and
      // the answer unknown, which draws the same menu a page with no runtime
      // draws: reload hidden. Nothing is shown for it, because there is nothing
      // to say and the next agent change re-sends the frame.
      log("RELOAD_AVAILABILITY_SUBMIT_FAILED", {});
    });
  }

  return {
    get(): ReloadReading {
      return held;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    receive(payload: string): void {
      if (watched === null) return;

      let parsed: unknown;

      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }

      if (!isRecord(parsed)) return;
      if (parsed["t"] !== "session.view") return;

      const body = parsed["body"];

      if (!isRecord(body)) return;

      const view = body as SessionViewBody;

      if (view.selector !== RELOAD_AVAILABILITY_SELECTOR) return;
      if (view.instanceId !== options.instanceId) return;
      if (!isRecord(view.params) || view.params["agentId"] !== watched) return;

      // A frame from a connection that has since been replaced: the advertisement
      // is a statement about one link, and a link that ended cannot describe the
      // one now open. Applying it would show `supported` for a runtime that has
      // not said anything yet.
      const frameEpoch = typeof view.epoch === "number" ? view.epoch : null;
      /** The epoch this frame belongs to, for frames that do not carry one. */
      const effective = frameEpoch ?? epoch;

      if (frameEpoch !== null && frameEpoch < epoch) return;

      if (typeof view.revision !== "number") return;

      // A revision is only comparable within one subscription, and an agent
      // switch starts a new one; `watch` resets both counters for that reason.
      if (effective === epoch && view.revision < seen) return;

      const next = readAvailability(view.value);

      // An unreadable value is a version skew, not an empty advertisement:
      // reading it as `unsupported` would claim the engine listed its commands
      // and omitted reload, which this side cannot know.
      if (next === null) {
        log("RELOAD_AVAILABILITY_UNREADABLE", {});
        return;
      }

      if (frameEpoch !== null) epoch = frameEpoch;
      seen = view.revision;

      commit({
        availability: next,
        epoch: epoch < 0 ? null : epoch,
        generation: held.generation + 1,
      });
    },

    watch(agentId: string | null): void {
      if (watched === agentId) return;

      if (watched !== null) {
        submit(frameOf("session.unsubscribe", options.instanceId, null));
      }

      watched = agentId;

      // A different agent's answer starts at the beginning, and its reading
      // starts unknown: a revision and an epoch are only comparable within one
      // subscription, and the previous agent's advertisement is not this one's.
      seen = -1;
      epoch = -1;
      commit({ availability: "unknown", epoch: null, generation: held.generation + 1 });

      if (agentId !== null) {
        submit(frameOf("session.subscribe", options.instanceId, agentId));
      }
    },

    unwatch(): void {
      if (watched === null) return;

      watched = null;
      seen = -1;
      epoch = -1;

      // Nothing is being watched, so nothing is known: leaving the last answer
      // in place would keep the menu offering a command for an agent this window
      // no longer follows.
      commit({ availability: "unknown", epoch: null, generation: held.generation + 1 });

      submit(frameOf("session.unsubscribe", options.instanceId, null));
    },
  };
}
