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

/**
 * The engine's implicit conversation id.
 *
 * Every agent has one conversation under this id, and they are different
 * conversations: it is the only id in the engine's vocabulary that two agents
 * can share. Every other id is allocated once for the home and is therefore
 * unique across agents, which is why only this one needs its owner beside it.
 */
export const IMPLICIT_CONVERSATION_ID = "default";

/**
 * The selector the engine's agent directory is read through.
 *
 * The directory is the engine's own agent listing fold, so it is the one place a
 * shell can learn how many agents the home has without inventing a second
 * vocabulary for the same fact.
 */
const AGENT_DIRECTORY_SELECTOR = "entity.agents";

/**
 * The page's own arm for "there are no figures this tab may report".
 *
 * Reused rather than added: the page already draws "no context figures yet" for
 * a conversation that has reported nothing, which is the honest drawing of a
 * reading this tab cannot attribute to its own pair. The chip narrows the same
 * arm to no chip, which is what it already draws while there is no reading.
 */
const UNATTRIBUTED: ContextReading = Object.freeze({ status: "empty" });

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
  /**
   * The engine's agent directory, when this host has one.
   *
   * Supplied, the store draws an implicit conversation's reading only while the
   * directory proves the home has one agent, and returns the page's own "no
   * figures" arm otherwise. It is the same subscription `view.context` travels
   * on, so a directory that changes reaches this store without a second
   * transport.
   */
  readonly directory?: AgentDirectoryStore;
  /**
   * The agent this reader's pair names, or `null` when it names none.
   *
   * The window moves and a pane is pinned, so this is a starting answer: the
   * host updates it through {@link ContextViewStore.setScopeAgentId} whenever
   * the pair it resolves changes.
   */
  readonly scopeAgentId?: string | null;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The store the bridge writes into and the page host reads. */
export interface ContextViewStore {
  /**
   * The reading the page draws.
   *
   * Already judged: when the conversation is the implicit id and the agent
   * directory does not prove a single agent, this is the page's "no figures"
   * arm rather than a reading whose owner is unknown.
   */
  get(): ContextReading;
  /** Subscribe to changes of the reading. */
  subscribe(listener: () => void): () => void;
  /** Apply one `session.view` payload; anything else is ignored. */
  receive(payload: string): void;
  /**
   * Record the agent this reader's pair names, after the host resolves one.
   *
   * A pair change is not a conversation change: the same implicit id can move
   * from one agent's `default` to another's, and the reading must be withdrawn
   * when it can no longer be attributed.
   */
  setScopeAgentId(agentId: string | null): void;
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
  /**
   * The connection generation the answer was read in.
   *
   * The core advances it when the link is replaced, so two answers from two
   * connections are not comparable by revision alone.
   */
  readonly epoch?: unknown;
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

/** The one member of the preload surface the directory subscription uses. */
interface AgentDirectoryBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the directory store needs; every field is already true before it is built. */
interface AgentDirectoryStoreOptions {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: AgentDirectoryBridgeSurface | null;
  /** The instance id this reader's directory subscription belongs to. */
  readonly instanceId: string;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * The engine's agent directory, as one reader observes it.
 *
 * `null` is "no usable answer": nothing has arrived yet, the selector was
 * refused, or the value could not be read. It is deliberately not an empty
 * list -- "the engine reported no agents" is also not a proof that there is one
 * agent, and a proof is the only thing this store exists to supply.
 */
export interface AgentDirectoryStore {
  /** The ids the newest answer named, or `null` when there is no usable answer. */
  get(): readonly string[] | null;
  /** Observe changes of that answer. */
  subscribe(listener: () => void): () => void;
  /** Subscribe to the directory, once per watched conversation. */
  watch(): void;
  /** Release the subscription and forget the answer. */
  unwatch(): void;
  /** Apply one `session.view` payload; anything else is ignored. */
  receive(payload: string): void;
  /** Release everything; idempotent. */
  dispose(): void;
}

/** A correlation id; the core does not answer a subscription on it. */
let nextDirectoryRequest = 0;

/**
 * The frame text for one subscribe/unsubscribe pair.
 *
 * `seq` is zero, as for every renderer-originated control frame; the instance id
 * is the reader's own, so two readers of the same directory cannot replace each
 * other's subscription in the core's table.
 *
 * @param type the request type
 * @param instanceId the instance the subscription belongs to
 * @returns the JSON text the main process hands to the wiring
 */
function agentDirectoryFrame(
  type: "session.subscribe" | "session.unsubscribe",
  instanceId: string,
): string {
  nextDirectoryRequest += 1;

  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: type,
    body: { instanceId, selector: AGENT_DIRECTORY_SELECTOR, params: {} },
    reqId: `context-agents-${String(nextDirectoryRequest)}`,
  });
}

/**
 * Read one directory answer into the ids it names.
 *
 * A value that is not a list of agent rows is unreadable rather than empty: the
 * difference between the two is the difference between "no proof" and "proof
 * there is no agent", and only the first one is true here.
 *
 * @param value the frame's `value`
 * @returns the ids, or `null` when the value is not a usable directory
 */
export function agentIdsOfDirectory(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;

  const ids: string[] = [];

  for (const row of value) {
    if (!isRecord(row)) return null;

    const id = row["agentId"];

    if (typeof id !== "string" || id === "") return null;

    ids.push(id);
  }

  return Object.freeze(ids);
}

/** @param left one answer @param right another @returns whether they name the same agents */
function sameAgentIds(left: readonly string[] | null, right: readonly string[] | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (left.length !== right.length) return false;

  return left.every((id, index) => id === right[index]);
}

/**
 * Build the store one reader observes the engine's agent directory through.
 *
 * @param options the bridge, the reader's instance id and the log sink
 * @returns the store, ready to be watched
 */
export function createAgentDirectoryStore(
  options: AgentDirectoryStoreOptions,
): AgentDirectoryStore {
  const log = options.log ?? ((): void => undefined);

  let held: readonly string[] | null = null;
  let watching = false;
  let disposed = false;
  /** The highest revision applied, so a late frame cannot go back. */
  let seen = -1;

  const listeners = new Set<() => void>();

  /** Publish a new answer, but only when it differs. */
  function commit(next: readonly string[] | null): void {
    if (sameAgentIds(next, held)) return;

    held = next;

    for (const listener of [...listeners]) listener();
  }

  /** Send one request frame, or report that there was nowhere to send it. */
  function submit(type: "session.subscribe" | "session.unsubscribe"): void {
    if (options.bridge === null) {
      log("CONTEXT_AGENTS_NO_BRIDGE", {});

      return;
    }

    void options.bridge
      .invoke(BRIDGE_CHANNEL_NAMES.frameSubmit, agentDirectoryFrame(type, options.instanceId))
      .catch(() => {
        // A frame that could not be submitted leaves the proof absent, which is
        // the safe direction: no answer and an unreadable answer both draw the
        // page's "no figures" arm and no chip.
        log("CONTEXT_AGENTS_SUBMIT_FAILED", {});
      });
  }

  return {
    get(): readonly string[] | null {
      return held;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    watch(): void {
      if (disposed || watching) return;

      watching = true;
      seen = -1;
      commit(null);
      submit("session.subscribe");
    },

    unwatch(): void {
      if (disposed || !watching) return;

      watching = false;
      seen = -1;
      commit(null);
      submit("session.unsubscribe");
    },

    receive(payload: string): void {
      if (disposed || !watching) return;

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
      if (body["selector"] !== AGENT_DIRECTORY_SELECTOR) return;

      // Only the answer to this reader's own subscription is evidence. Every
      // reader applies every frame it receives, so an answer about another
      // instance is not this one's proof.
      if (body["instanceId"] !== options.instanceId) return;

      const revision = body["revision"];

      if (typeof revision !== "number") return;
      if (revision < seen) return;

      seen = revision;

      if (typeof body["code"] === "string") {
        log("CONTEXT_AGENTS_UNREADABLE", {});
        commit(null);

        return;
      }

      if (!("value" in body)) {
        commit(null);

        return;
      }

      const ids = agentIdsOfDirectory(body["value"]);

      if (ids === null) {
        log("CONTEXT_AGENTS_UNREADABLE", {});
        commit(null);

        return;
      }

      commit(ids);
    },

    dispose(): void {
      if (disposed) return;

      if (watching) {
        watching = false;
        submit("session.unsubscribe");
      }

      disposed = true;
      held = null;
      listeners.clear();
    },
  };
}

/** The facts a pressure reading's ownership is judged against. */
export interface PressureProvenance {
  /** The conversation the reading is about, or `null` before one is known. */
  readonly conversationId: string | null;
  /** The agent the reader's pair names, or `null` when it names none. */
  readonly scopeAgentId: string | null;
  /** The engine's directory as the last answer named it, or `null` without one. */
  readonly agentIds: readonly string[] | null;
}

/**
 * Whether a pressure reading may be drawn as the reading of this reader's pair.
 *
 * A named conversation proves its own owner, because the engine allocates those
 * ids once for the home. The implicit id proves nothing on its own: the reading
 * may be drawn only when the engine's directory names exactly one agent, which
 * is the only case where two agents' `default` cannot both exist. A reader that
 * names a different agent than that single one is not a `default` of this home
 * and is never shown a reading.
 *
 * @param provenance the conversation, the reader's owner and the directory
 * @returns whether the reading is attributable to the reader's pair
 */
export function pressureIsAttributable(provenance: PressureProvenance): boolean {
  const conversationId = provenance.conversationId;

  if (conversationId === null) return false;
  if (conversationId !== IMPLICIT_CONVERSATION_ID) return true;

  const agentIds = provenance.agentIds;

  if (agentIds === null || agentIds.length !== 1) return false;

  const soleAgentId = agentIds[0];

  return provenance.scopeAgentId === null || provenance.scopeAgentId === soleAgentId;
}

/**
 * The reading a reader may draw.
 *
 * Only a real reading can leak one agent's number to another agent's page;
 * loading, empty, failed and unavailable readings name no figure, so they travel
 * unchanged and the page keeps drawing the arm it already had. An unattributable
 * ready reading becomes the page's existing empty arm, never a zero and never a
 * foreign figure; the context page draws that arm and the chip draws no chip,
 * which is what each already draws for a conversation that reported nothing.
 *
 * @param reading the store's raw reading
 * @param provenance the facts its ownership is judged against
 * @returns the reading to hand the page
 */
export function pressureReadingOf(
  reading: ContextReading,
  provenance: PressureProvenance,
): ContextReading {
  if (reading.status !== "ready") return reading;

  return pressureIsAttributable(provenance) ? reading : UNATTRIBUTED;
}

/**
 * Build the desktop's context-view store.
 *
 * @param options the bridge, the instance id, the evidence source and the log sink
 * @returns the store, ready to be handed to the page host
 */
export function createContextViewStore(options: ContextViewStoreOptions): ContextViewStore {
  const log = options.log ?? ((): void => undefined);
  const directory = options.directory ?? null;

  let held: ContextReading = options.bridge === null ? UNAVAILABLE : LOADING;
  let shown: ContextReading = held;
  let watched: string | null = null;
  let scopeAgentId: string | null = options.scopeAgentId ?? null;
  /** The highest revision applied, so a late frame cannot go back. */
  let seen = -1;
  /**
   * The connection generation the newest applied answer was read in.
   *
   * A revision is only comparable within one connection: a reconnect continues
   * the store's numbering, but an answer already in flight when the link was
   * replaced belongs to the link that asked and may carry a revision the new
   * one has not reached. The epoch is the core's own boundary between the two,
   * so an older generation is dropped before its revision is even read.
   */
  let epoch = -1;

  const listeners = new Set<() => void>();

  /** The reading this reader may draw, judged against the evidence it has. */
  function attributed(reading: ContextReading): ContextReading {
    return pressureReadingOf(reading, {
      conversationId: watched,
      scopeAgentId,
      agentIds: directory?.get() ?? null,
    });
  }

  /** Publish the drawing a change produced, but only when it differs. */
  function publish(): void {
    const next = attributed(held);

    if (next === shown) return;

    shown = next;

    for (const listener of [...listeners]) listener();
  }

  /** Take one answer into the held reading and publish what may be drawn. */
  function commit(next: ContextReading): void {
    held = next;
    publish();
  }

  // The directory is evidence, not a second reading: when it moves the drawing
  // can move with it even though no `view.context` frame arrived.
  directory?.subscribe(publish);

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
      return shown;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    setScopeAgentId(agentId: string | null): void {
      if (scopeAgentId === agentId) return;

      scopeAgentId = agentId;
      publish();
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

      // The connection generation is the first thing compared: an answer from a
      // link this window has since replaced is not news about the reading on
      // screen, however new its revision looks. A first answer from a newer
      // generation reopens the revision floor, because the two connections
      // number their snapshots independently.
      const frameEpoch = typeof view.epoch === "number" ? view.epoch : epoch;

      if (frameEpoch < epoch) return;
      if (frameEpoch === epoch && view.revision < seen) return;

      if (frameEpoch > epoch) {
        epoch = frameEpoch;
        seen = -1;
      }

      // A frame older than one already applied is a reordering, not news: the
      // core numbers its frames, but a withheld push and a later one can arrive
      // out of order, and applying the older value would put a stale reading on a
      // page that has since moved.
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

      // The implicit id is the only one whose owner a frame cannot name, so it is
      // the only one that needs the directory proof. A named id releases it.
      if (conversationId === IMPLICIT_CONVERSATION_ID) {
        directory?.watch();
      } else {
        directory?.unwatch();
      }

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
      directory?.unwatch();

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
