/**
 * The context pressure the desktop window is showing, as the engine reported it.
 *
 * Why the renderer has to ask
 *   How full a conversation's context is folded by the core and pushed on
 *   `view.context`. The pushed answer is the only source: the selector reads the
 *   conversation entity the fold published, so a view reconstructed here -- from
 *   the blocks the page happens to hold, from a usage count it added up itself, or
 *   from the model's advertised window -- would be a second answer to "how much
 *   room is left" and the two would disagree the moment a report lands.
 *
 * Why the subscription is submitted as a frame
 *   The main process installs the session wiring on its control-frame hook, so a
 *   `session.subscribe` submitted through the ordinary frame channel is answered
 *   with `session.view` frames on the deliver channel. Nothing on the main side
 *   has to change, and this module does not need a channel of its own: it speaks
 *   the one request vocabulary the protocol already defines.
 *
 * Why the store keeps the raw figures and never a percentage
 *   The page divides `tokens` by `limit` itself, because the ratio has to be
 *   checkable against the two numbers printed beside it. A store that computed a
 *   share and handed it over would be a second place where the ratio is decided,
 *   and the one the reader sees would stop being derivable from the page. The
 *   view's own `percentage` field is read through untouched and is not what the
 *   page draws.
 *
 * Why "no answer yet" is the page's loading state and not an empty one
 *   Empty is the engine saying this conversation has reported nothing, which is a
 *   real answer the page explains. Before the first frame there is no answer at
 *   all, and a store that started empty would hand the page a sentence about an
 *   engine that had not spoken. The unknown therefore travels as `loading`, and a
 *   bridge that never loaded travels as `unavailable` -- the page's own arm for a
 *   surface that cannot read the figures at all.
 *
 * Why a conversation change clears the reading
 *   The selector is scoped by conversation, and a window outlives the
 *   conversation it first named. Keeping the previous figures while the new
 *   subscription is in flight would show this reader a context belonging to a page
 *   they can no longer see, and the wrong number would look exactly like a right
 *   one. So the reading drops back to loading the moment the subscription moves,
 *   and the new answer fills it in.
 *
 * Why an answer about another conversation is dropped
 *   The selector restates the params it was asked with, so a `session.view` frame
 *   says which conversation it is about. A frame that names a different one is an
 *   answer that overtook the switch; applying it would put a stranger's figures on
 *   this page. The queue count applies the same rule through its own shared seam,
 *   and this module keeps its own copy because the context page has no such seam
 *   of its own.
 */

import type { ContextPageView, ContextReading } from "@haruyuki/ui";
import { SESSION_UNAVAILABLE } from "@haruyuki/protocol";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

/** The selector this module subscribes to, as the protocol spells it. */
const CONTEXT_VIEW_SELECTOR = "view.context";

/** The page's own arm for a surface that cannot read the figures at all. */
const UNAVAILABLE: ContextReading = Object.freeze({ status: "unavailable" });

/** The page's skeleton, used while a subscription is in flight. */
const LOADING: ContextReading = Object.freeze({ status: "loading" });

/** The four layers a ceiling can come from, as the protocol spells them. */
const SOURCES: ReadonlySet<string> = new Set([
  "conversation-override",
  "agent-config",
  "model-catalog",
  "none",
]);

/** The three components the page reads, in its own order. */
const PART_NAMES = ["system", "tools", "messages"] as const;

/** The one member of the preload surface this module uses. */
export interface ContextViewBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the store needs; every field is already true before it is built. */
export interface ContextViewStoreOptions {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: ContextViewBridgeSurface | null;
  /**
   * The instance id these subscriptions belong to.
   *
   * The core keys its subscription table by instance, so a second id would be a
   * second subscription answering the same selector for the same conversation.
   * It is the page tab's own name, not the window's: two context tabs are two
   * readers, and one instance answering for both would leave the last answer
   * overwriting the other tab's reading.
   */
  readonly instanceId: string;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The store the bridge writes into and the page host reads. */
export interface ContextViewStore {
  /** The reading the page draws. */
  get(): ContextReading;
  /** Subscribe to changes of the reading. */
  subscribe(listener: () => void): () => void;
  /** Apply one `session.view` payload; anything else is ignored. */
  receive(payload: string): void;
  /**
   * Follow one conversation; a different conversation replaces the current
   * subscription and returns the reading to the skeleton until the new answer
   * lands.
   */
  watch(conversationId: string): void;
  /** Release the current subscription and forget the reading. */
  unwatch(): void;
  /** Ask again for the conversation currently followed, after a failed read. */
  retry(): void;
}

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly selector?: unknown;
  /** The params the answer was asked with; a scoped selector restates its scope. */
  readonly params?: Readonly<Record<string, unknown>>;
  readonly revision?: unknown;
  /** Present only on a failed selector run; a success carries none. */
  readonly code?: unknown;
  readonly value?: unknown;
}

/** A correlation id; the core does not answer a subscription on it. */
let nextRequest = 0;

/** @returns a fresh id for one request frame */
function nextRequestId(): string {
  nextRequest += 1;

  return `context-view-${String(nextRequest)}`;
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
      selector: CONTEXT_VIEW_SELECTOR,
      params: conversationId === null ? {} : { conversationId },
    },
    reqId: nextRequestId(),
  });
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a pushed answer's own params name the conversation a host is showing.
 *
 * A frame that names no conversation is not "somewhere else" -- it is unreadable,
 * and the value check refuses it -- while a frame naming a different one is an
 * answer that belongs to a page the reader is not looking at.
 *
 * @param params the answer's params, as the frame body carried them
 * @param conversationId the conversation the host is showing, or `null`
 * @returns whether the answer may be applied
 */
export function isContextAnswerOf(
  params: Readonly<Record<string, unknown>> | undefined,
  conversationId: string | null,
): boolean {
  if (params === undefined) return true;

  const named = params["conversationId"];

  // No readable scope on the answer: leave the decision to the value check
  // rather than inventing a mismatch.
  if (typeof named !== "string" || named === "") return true;

  return named === conversationId;
}

/**
 * Read the three-way estimate the page accepts.
 *
 * An unusable component is left out rather than read as a zero: the page's whole
 * honesty rule is that a report carrying two of three names the third instead of
 * zeroing it.
 *
 * @param value the frame's `parts`
 * @returns the partial estimate, `null` for none; `undefined` when unreadable
 */
function readParts(value: unknown): ContextPageView["parts"] | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;

  const parts: Partial<Record<(typeof PART_NAMES)[number], number>> = {};

  for (const name of PART_NAMES) {
    const count = value[name];

    if (typeof count === "number" && Number.isFinite(count) && count >= 0) parts[name] = count;
  }

  return Object.keys(parts).length === 0 ? null : parts;
}

/** @param value a count @returns it when usable, `null` when absent or unusable */
function countOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** @param value a ceiling @returns it when usable, `null` when absent or unusable */
function limitOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Read a `view.context` value into the view the page draws.
 *
 * The value crossed a process boundary as JSON, so it is narrowed rather than
 * trusted: a core that answers a different shape is a version skew to leave
 * alone, not a reason to throw inside a bridge listener and not a set of zeroes.
 * The key names are the protocol's `ContextView`, and the page's own contract
 * relaxes only `parts`.
 *
 * @param value the frame's `value`
 * @returns the view, or `null` when the value is not one
 */
export function readContextView(value: unknown): ContextPageView | null {
  if (!isRecord(value)) return null;

  const source = value["source"];

  if (typeof source !== "string" || !SOURCES.has(source)) return null;

  const estimated = value["estimated"];
  const tokens = value["tokens"];
  const limit = value["limit"];
  const percentage = value["percentage"];

  if (typeof estimated !== "boolean") return null;
  if (tokens !== null && typeof tokens !== "number") return null;
  if (limit !== null && typeof limit !== "number") return null;
  if (percentage !== null && typeof percentage !== "number") return null;

  const parts = readParts(value["parts"]);

  if (parts === undefined) return null;

  return {
    // A ceiling of zero is not a ceiling to divide by, so it is read as absent;
    // the page refuses to draw a ratio either way.
    limit: limitOrNull(limit),
    source: source as ContextPageView["source"],
    // A negative or non-finite count names no measurement; the page says "not
    // reported" for it rather than printing a figure nobody measured.
    tokens: countOrNull(tokens),
    percentage: typeof percentage === "number" && Number.isFinite(percentage) ? percentage : null,
    parts,
    estimated,
  };
}

/**
 * Build the desktop's context-view store.
 *
 * @param options the bridge, the instance id and the log sink
 * @returns the store, ready to be handed to the page host
 */
export function createContextViewStore(options: ContextViewStoreOptions): ContextViewStore {
  const log = options.log ?? ((): void => undefined);

  let held: ContextReading = options.bridge === null ? UNAVAILABLE : LOADING;
  let watched: string | null = null;
  /** The highest revision applied, so a late frame cannot go back. */
  let seen = -1;

  const listeners = new Set<() => void>();

  /** Publish a new reading, but only when it differs. */
  function commit(next: ContextReading): void {
    if (next === held) return;

    held = next;

    for (const listener of [...listeners]) listener();
  }

  /** Send one request frame, or report that there was nowhere to send it. */
  function submit(frame: string): void {
    if (options.bridge === null) {
      log("CONTEXT_VIEW_NO_BRIDGE", {});
      return;
    }

    void options.bridge.invoke(BRIDGE_CHANNEL_NAMES.frameSubmit, frame).catch(() => {
      // A frame that could not be submitted leaves the subscription unopened and
      // the reading unchanged; the next conversation change re-sends it. There is
      // nothing to show the reader: a reading that never arrived and a page that
      // is still waiting for one draw the same skeleton.
      log("CONTEXT_VIEW_SUBMIT_FAILED", {});
    });
  }

  return {
    get(): ContextReading {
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

      if (!isRecord(parsed)) return;

      const frame = parsed;

      if (frame["t"] !== "session.view") return;

      const body = frame["body"];

      if (!isRecord(body)) return;

      const view = body as SessionViewBody;

      if (view.selector !== CONTEXT_VIEW_SELECTOR) return;
      if (typeof view.revision !== "number") return;

      // An answer about a conversation this window is not showing is one that
      // overtook the switch. The figures are per conversation, so applying it
      // would put a stranger's reading on this page -- and a wrong number looks
      // exactly like a right one.
      if (!isContextAnswerOf(view.params, watched)) return;

      // A frame older than one already applied is a reordering, not news: the
      // core numbers its frames, but a withheld push and a later one can arrive
      // out of order, and applying the older value would put a stale reading on a
      // page that has since moved.
      if (view.revision < seen) return;

      seen = view.revision;

      // A failed selector run carries a code and no usable value. Reading its
      // `value` as the empty state would turn a version skew or an offline core
      // into "this conversation reported nothing", which is a different fact.
      const code = view.code;

      if (typeof code === "string") {
        commit(code === SESSION_UNAVAILABLE ? UNAVAILABLE : { status: "error", detail: code });

        return;
      }

      if (!("value" in view)) {
        log("CONTEXT_VIEW_UNREADABLE", {});
        commit(UNAVAILABLE);

        return;
      }

      if (view.value === null) {
        // The conversation is known and has published no pressure yet: the page's
        // own explanation of what produces figures, not an error.
        commit({ status: "empty" });

        return;
      }

      const reading = readContextView(view.value);

      if (reading === null) {
        log("CONTEXT_VIEW_UNREADABLE", {});
        commit(UNAVAILABLE);

        return;
      }

      commit({ status: "ready", view: reading });
    },

    watch(conversationId: string): void {
      if (watched === conversationId) return;

      if (watched !== null) {
        submit(frameOf("session.unsubscribe", options.instanceId, null));
      }

      watched = conversationId;

      // A different conversation's answers start at the beginning, and its
      // reading starts unknown: a revision is only comparable within one
      // subscription, and the previous conversation's figures are not this one's.
      seen = -1;
      commit(options.bridge === null ? UNAVAILABLE : LOADING);

      submit(frameOf("session.subscribe", options.instanceId, conversationId));
    },

    unwatch(): void {
      const wasWatched = watched !== null;

      watched = null;
      seen = -1;

      // Nothing is being watched, so nothing is known: leaving the last reading
      // in place would keep a strip on screen for a conversation no subscription
      // is reporting on any more. This also covers the host that never found a
      // conversation to watch -- its reading must be `unavailable`, not the
      // skeleton a subscription in flight would draw.
      commit(UNAVAILABLE);

      if (wasWatched) submit(frameOf("session.unsubscribe", options.instanceId, null));
    },

    retry(): void {
      if (watched === null) return;

      // A re-subscribe of the same instance replaces the earlier one in the
      // core's table, so this is the one retry primitive the protocol needs.
      seen = -1;
      commit(options.bridge === null ? UNAVAILABLE : LOADING);
      submit(frameOf("session.subscribe", options.instanceId, watched));
    },
  };
}
