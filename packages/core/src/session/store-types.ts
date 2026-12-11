/**
 * The session store's vocabulary: the bounds it keeps, what it is built from,
 * what one selector answer looks like, and the readers every part next door
 * shares.
 *
 * No session state lives here, and reading a change is not publishing one: the
 * readers below are the only way a change is ever read - a proxy, a throwing
 * getter or a missing field costs one change, never an exception.
 */

import type { SelectResult, SessionSelectCode, SessionViewBody } from "@haruyuki/protocol";

import type { UsageAggregatePorts } from "../engine/client/usage-aggregate.js";
import { asRecord } from "../merge/envelope.js";
import { readLoop, type ReloadAdvertisement } from "./device.js";
import type { ModCatalog } from "./mod-commands.js";
import type { QueueDeparturesReading } from "./queue.js";
import type { UsageAggregateContact } from "./usage-aggregate.js";

/**
 * How many processed changes are remembered for duplicate suppression.
 *
 * A reconnect re-sends the tail of the stream, and a frame in it must not be
 * folded twice: the turn table would allocate a second ref and the badge would
 * count the turn again. Bounded, because a session that never reconnects would
 * otherwise hold one entry per frame forever.
 */
export const DEDUPE_TURN_LIMIT = 8192;

/** How many usage reports one conversation's trail keeps. */
export const USAGE_HISTORY_LIMIT = 32;

/**
 * What the store is built from.
 *
 * No sink for commands and no reader for files: this module neither sends nor
 * fetches for itself. The one command it can carry - the usage aggregate read -
 * travels on a port the caller supplies, and the store only hands the caller a
 * contact that uses it; a frame body is handed back through `onView` and the shell
 * decides how to send it, as the event merger already does.
 */
export type SessionStoreDeps = {
  readonly isReservedCommandName?: (id: string) => boolean;
  readonly onModCatalog?: (catalog: ModCatalog) => void;
  /**
   * Where a subscription's result goes when the shell routes every frame through
   * one function. A sink passed to `subscribe` is called as well.
   */
  readonly onView?: (body: SessionViewBody) => void;

  /**
   * Reading the clock, for the burst window a subscription keeps per instance.
   *
   * It is only consulted when {@link schedule} is given, and only to notice a
   * window whose timer is late. Absent, the wall clock is used.
   */
  readonly now?: () => number;

  /**
   * Defer one call by a number of milliseconds and return its canceller.
   *
   * Absent means no burst window: a change reaches its subscriptions as it
   * arrives, which is what a caller that wants every frame to be synchronous
   * gets. Given, a burst on one instance is answered once, carrying the last
   * value in it, so a fast producer cannot cost a frame per change.
   */
  readonly schedule?: (fn: () => void, ms: number) => () => void;

  /**
   * Receives the reload-availability contact once, when the store is built.
   *
   * The answer is a connection fact, not a row: it cannot travel on the signed
   * renderer wire (the internal `view.reloadAvailability` selector is how a page
   * reads it), so the shell that owns the menu or the submit check takes this
   * object and asks it about the binding it is showing. The store keeps it fed
   * from the same `state.device` changes that produce the device rows.
   *
   * The contact is also the invalidation entry point, and the shell should route
   * its connection endings here rather than building a second publication path:
   *
   * - {@link ReloadAdvertisement.withdraw} for one agent whose socket ended - it
   *   publishes through the store's one publication path before returning, so a
   *   live subscription is answered immediately and its neighbours are untouched;
   * - {@link ReloadAdvertisement.rebind} when the whole engine ended and no new
   *   connection has taken over - one publication for every withdrawn answer, and
   *   nothing when they were already withdrawn, so a close and a handover in the
   *   same round cost one answer rather than two.
   *
   * The engine client already compares connection identity before it reports a
   * close, so a late close from a replaced socket never reaches this call.
   * Given before the store returns, so no frame can be missed and no shell has to
   * poll.
   *
   * Optional: a store built only for its snapshot, as the tests do, has no need
   * for it.
   */
  readonly onReloadAdvertisement?: (advertisement: ReloadAdvertisement) => void;

  /**
   * The command path the usage aggregate read travels on.
   *
   * The store owns no channel: the read is one command over this port, and it is
   * only built when a caller both supplies the port and takes the contact below.
   * The port may be late-bound - a shell opens its channels after the store
   * exists - so a function that resolves the channel when it is called is the
   * expected shape, and a port that throws is one failed read rather than a
   * broken session.
   */
  readonly usagePort?: UsageAggregatePorts;

  /**
   * Receives the usage aggregate contact once, when the store is built.
   *
   * The reading is one held answer per agent with three states - never read,
   * read, failed - and the session snapshot has no slot for it: no view selector
   * exists for this reading and opening one would be a contract change. So the
   * store hands the contact out here, the same way it hands out the reload
   * advertisement: a synchronous read, a per-agent subscription, and the one
   * `refresh` action. A shell that wants it must also pass {@link usagePort};
   * with no port there is no contact, so a control that could only fail cannot be
   * mounted.
   */
  readonly onUsageAggregate?: (usage: UsageAggregateContact) => void;

  /**
   * Receives one queue's departures whenever a frame states any.
   *
   * The reading is the engine's own reason for a row that left the queue -
   * `dequeued` when its turn started, `cancelled` when the reader withdrew it -
   * and the session snapshot has no slot for it: {@link QueueEntity} is the
   * contract's list of what is still queued, and a departure is a transition that
   * already happened. Opening a snapshot slot or a view selector for it would be
   * a contract change, so the store reports the reading here instead, the same
   * way it hands out the reload advertisement and the usage aggregate contact.
   *
   * Called only for an applied queue change that named at least one departure;
   * a frame with no departures says nothing happened and is not reported. The
   * call is synchronous and made before the store publishes, so a shell that
   * forwards it (to a renderer, or to its own log) sees the reason beside the
   * change that applied it. A sink that throws costs that shell the reading, not
   * the frame.
   */
  readonly onQueueDepartures?: (reading: QueueDeparturesReading) => void;
};

/**
 * One selector answer, plus the refusal code when there was none.
 *
 * The signed result shape has no arm for a failure: a failed run travels back as
 * a `session.result` body with `ok: false` and a code, built by the shell. The
 * code rides on the same object, so no second run or copy of the name is needed.
 */
export type SessionSelection = SelectResult & { readonly code?: SessionSelectCode };

/** One selector run, before it is stamped with the revision and generation. */
type SelectorOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly code: SessionSelectCode };

/**
 * The denominator slots one conversation may name, keyed by the view's source set.
 *
 * Three slots for the resolver's three layers: the conversation's own override,
 * the agent's effective configuration (`model_settings.context_window_limit`) and
 * the catalogue's window. The agent's `llm_config` is deliberately not a slot -
 * the engine resolves it for itself, and its fallback is not a denominator.
 */
type ContextLimits = {
  readonly conversationOverride: number | null;
  readonly agentConfig: number | null;
  readonly modelCatalog: number | null;
};

/** No layer has spoken for a conversation yet. */
const NO_LIMITS: ContextLimits = {
  conversationOverride: null,
  agentConfig: null,
  modelCatalog: null,
};

/** Which layer of {@link ContextLimits} a reported source names. */
const LIMIT_LAYER: Readonly<Record<string, keyof ContextLimits | undefined>> = {
  "conversation-override": "conversationOverride",
  "agent-config": "agentConfig",
  "model-catalog": "modelCatalog",
};

/**
 * The candidates one layer answer leaves behind.
 *
 * A later call overwrites an earlier one for the same slot, because the slots are
 * answers to one question and the newest answer for a slot wins. A source naming
 * no known slot clears all three rather than guessing: an answer nobody can
 * attribute is not an answer.
 *
 * The value is stored as given, with no judgement about what the number means.
 * Provenance lives in {@link LIMIT_LAYER} -- the caller says which layer it read
 * -- and the resolver asks only whether the stored value is a window at all.
 * A number equal to some well-known default is not special here: a 128k ceiling
 * is a real ceiling.
 *
 * @param current the candidates before this answer
 * @param layer the layer the answer belongs to, or `undefined` when unknown
 * @param value the value to store, already read as a usable ceiling or `null`
 * @returns the candidates after it
 */
function limitsAfter(
  current: ContextLimits,
  layer: keyof ContextLimits | undefined,
  value: number | null,
): ContextLimits {
  return layer === undefined ? NO_LIMITS : { ...current, [layer]: value };
}

/** A non-empty string, or `null`. */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A finite arrival time, or `null`. */
function readTime(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Two id lists with the same entries in the same order. */
function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left === right) {
    return true;
  }

  if (left.length !== right.length) {
    return false;
  }

  return left.every((id, index) => id === right[index]);
}

/**
 * Whether two maps publish the same rows, by reference - what makes a revision
 * mean "something visible moved". A fold that produced the row it already had
 * hands back the same entity, and republishing it would tell every subscriber
 * the state changed.
 */
function sameMap<V>(candidate: ReadonlyMap<string, V>, published: ReadonlyMap<string, V>): boolean {
  if (candidate.size !== published.size) {
    return false;
  }

  for (const [key, value] of candidate) {
    if (published.get(key) !== value) {
      return false;
    }
  }

  return true;
}

/**
 * The loop state one change carries, if it carries one.
 *
 * It arrives on its own change kind with the engine's payload kept whole, so the
 * recorded frames nest it under `loop_status` and an already-unwrapped caller
 * hands the state itself. Anything else is "no state", never an empty one: the
 * eight statuses are kept verbatim, and a blank would draw a pulse the engine
 * never gave.
 */
function loopStatusOf(value: unknown): string | null {
  const record = asRecord(value);

  if (record === null) {
    return null;
  }

  const nested = asRecord(record["loop_status"]) ?? asRecord(record["delta"]);

  return readLoop(nested?.["status"] ?? record["status"]);
}

// The store composes the denominators and runs the selectors, so it names this
// vocabulary; none of it is part of the package contract.
export {
  LIMIT_LAYER,
  limitsAfter,
  NO_LIMITS,
  loopStatusOf,
  readText,
  readTime,
  sameIds,
  sameMap,
  type ContextLimits,
  type SelectorOutcome,
};
