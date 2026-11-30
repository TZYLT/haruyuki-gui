/**
 * The usage aggregate the session keeps: one reading per agent, in one of three
 * states.
 *
 * ## Why the reading lives here
 *
 * The ledger roll-up is one number for one agent, and both shells show the same
 * page. If each shell asked the engine and folded the answer itself, the two
 * would be two numbers with two lifetimes, and a disagreement between the panel
 * and the window would be undebuggable. So the read is owned in the shared half:
 * one held answer per agent, and every surface reads that same answer.
 *
 * ## Three states, and what each is allowed to say
 *
 * - `never-read` - nothing has answered for this agent yet. It is **not** zero
 *   usage: a caller that draws this state draws "no reading", never a zeroed bar.
 * - `read` - the engine answered and the answer decoded: totals, per-run entries
 *   and per-hour buckets. An **all-zero answer is a read**: the engine reports ten
 *   counters on every reply, and an agent that recorded nothing reports zeros. The
 *   zeros are measurements and are handed on unchanged.
 * - `failed` - the read produced no aggregate, and this state carries the reason
 *   plus the engine's own sentence. It is never turned into a zeroed reading:
 *   "we could not ask" and "the answer is nothing" are different facts, and only
 *   one of them is a measurement.
 *
 * ## Why a contact, and not a snapshot row
 *
 * The snapshot is the signed renderer wire and has no slot for this reading, and
 * no view selector exists for it - opening one would be a contract change. So the
 * store hands the shell a contact, the way it already hands out the reload
 * advertisement: a synchronous read, a per-agent subscription that replays the
 * current value immediately, and the one action that asks the engine.
 *
 * ## Who asks, and when
 *
 * The caller does, and this module never polls. Two moments justify a read: a page
 * that starts showing the aggregate, and the end of a turn, because the ledger
 * grew by a turn and the numbers the page holds are now stale. Both are the
 * caller's decision - a timer here would be a poll nobody asked for, and a
 * listener on the event stream would put a second reader of that stream in a layer
 * that only folds the changes it is handed.
 *
 * ## One answer per agent, newest wins
 *
 * A page opening while a turn ends is two refreshes in flight for one agent. Each
 * attempt is numbered, and an answer that arrives after a newer attempt has
 * started is dropped: a slow earlier read must not overwrite newer numbers with
 * older ones.
 */

import { createUsageAggregateReader } from "../engine/client/usage-aggregate.js";
import type {
  UsageAggregateFailure,
  UsageAggregatePorts,
  UsageAggregateReading,
} from "../engine/client/usage-aggregate.js";

/* ------------------------------------------------------------------------- */
/* What a caller reads                                                       */
/* ------------------------------------------------------------------------- */

/**
 * The reading held for one agent, or the reason there is none.
 *
 * The three arms are deliberately not a nullable reading plus an error field: a
 * shell that had to decide "is `reading: null` a failure or a zero" would get it
 * wrong somewhere, and drawing a failed read as zero usage is the one mistake this
 * shape exists to make impossible.
 */
export type UsageAggregateState =
  | {
      /** Nothing has answered for this agent yet. */
      readonly status: "never-read";
      readonly agentId: string;
    }
  | {
      /** The engine answered and the answer decoded. */
      readonly status: "read";
      readonly agentId: string;
      /** Totals, per-run entries and per-hour buckets, as the engine sent them. */
      readonly reading: UsageAggregateReading;
      /** When this answer was held, on the store's clock (millisecond epoch). */
      readonly readAt: number;
    }
  | {
      /** The read produced no aggregate. */
      readonly status: "failed";
      readonly agentId: string;
      /** The classification, and the engine's own sentence when it wrote one. */
      readonly failure: UsageAggregateFailure;
      /** When the failed attempt answered, on the store's clock. */
      readonly attemptedAt: number;
    };

/**
 * The contact a shell keeps for the usage reading.
 *
 * Nothing here throws: a listener that fails is one listener's problem, and every
 * action answers a value rather than rejecting.
 */
export interface UsageAggregateContact {
  /**
   * The current reading for one agent.
   *
   * @param agentId the agent whose ledger is shown
   * @returns the held state, or `never-read` when nothing has answered yet
   */
  readonly stateOf: (agentId: string) => UsageAggregateState;

  /**
   * Watch one agent's reading; the current state is delivered immediately.
   *
   * The immediate call is what lets a page that mounts after a read finished draw
   * the numbers on its first render instead of waiting for the next refresh.
   *
   * @param agentId the agent to watch
   * @param listener called with the current state now, then on every change
   * @returns an idempotent unsubscribe
   */
  readonly subscribe: (
    agentId: string,
    listener: (state: UsageAggregateState) => void,
  ) => () => void;

  /**
   * Ask the engine for this agent's aggregate and hold the answer.
   *
   * The call resolves with the state it produced - or with the state already held,
   * when a newer refresh for the same agent overtook it. It never rejects: a
   * failure is a `failed` state carrying the engine's own sentence.
   *
   * @param agentId the agent whose ledger is asked about
   * @returns the state after this attempt
   */
  readonly refresh: (agentId: string) => Promise<UsageAggregateState>;
}

/** What the store hands the factory. */
export interface UsageAggregateOptions {
  /**
   * The command path the read travels on.
   *
   * Structural, so a channel's `send` satisfies it. It may be late-bound: a shell
   * opens its channels after the store exists, so a function that resolves the
   * channel when called is the expected shape.
   */
  readonly ports: UsageAggregatePorts;

  /** The clock the held timestamps are taken from; the wall clock by default. */
  readonly now?: () => number;
}

/* ------------------------------------------------------------------------- */
/* The store                                                                 */
/* ------------------------------------------------------------------------- */

/** One frozen state, so a holder cannot rewrite what a listener was told. */
function frozen<T extends object>(state: T): T {
  return Object.freeze(state);
}

/**
 * Build the contact the store hands out.
 *
 * The factory owns one reader and no timer: an answer is only ever produced by a
 * `refresh` call, so two surfaces reading the same agent cannot disagree by
 * refreshing at different rates.
 *
 * @param options the command port and the clock
 * @returns the contact, with the read, the subscription and the one action
 */
export function createUsageAggregateStore(options: UsageAggregateOptions): UsageAggregateContact {
  const { ports } = options;
  const now = options.now ?? Date.now;
  const reader = createUsageAggregateReader(ports);

  /** The held state per agent, `never-read` included once it has been asked for. */
  const held = new Map<string, UsageAggregateState>();

  /** One watcher set per agent; an unsubscribed agent loses its set. */
  const listeners = new Map<string, Set<(state: UsageAggregateState) => void>>();

  /** The newest attempt per agent, so a late answer can tell it is stale. */
  const attempts = new Map<string, number>();

  /** The state for an agent nobody has asked about yet. */
  const neverRead = (agentId: string): UsageAggregateState =>
    frozen({ status: "never-read", agentId });

  /**
   * The current state for one agent, remembering `never-read` on first ask.
   *
   * Remembering it costs one entry per agent the surface names, which is the same
   * key space the device rows already use; a fresh object per call would make the
   * getter a new identity on every render, which is exactly what a subscription
   * that compares values cannot tolerate.
   */
  const stateOf = (agentId: string): UsageAggregateState => {
    const current = held.get(agentId);

    if (current !== undefined) {
      return current;
    }

    const created = neverRead(agentId);

    held.set(agentId, created);

    return created;
  };

  /** Tell one agent's listeners its state moved. */
  const emit = (agentId: string): void => {
    const watchers = listeners.get(agentId);

    if (watchers === undefined || watchers.size === 0) {
      return;
    }

    const state = stateOf(agentId);

    for (const listener of watchers) {
      try {
        listener(state);
      } catch {
        // A listener that fails must not take the store's read path with it.
      }
    }
  };

  return {
    stateOf,

    subscribe(agentId, listener) {
      let watchers = listeners.get(agentId);

      if (watchers === undefined) {
        watchers = new Set();
        listeners.set(agentId, watchers);
      }

      watchers.add(listener);

      try {
        listener(stateOf(agentId));
      } catch {
        // Same standing as an emit: the caller's handler, the caller's problem.
      }

      let active = true;

      return () => {
        if (!active) {
          return;
        }

        active = false;

        const current = listeners.get(agentId);

        if (current === undefined) {
          return;
        }

        current.delete(listener);

        if (current.size === 0) {
          listeners.delete(agentId);
        }
      };
    },

    async refresh(agentId) {
      // The zero is the count before the first attempt, a determined initial
      // value rather than a replacement for an unreadable one.
      const attempt = (attempts.get(agentId) ?? 0) + 1;

      attempts.set(agentId, attempt);

      let settled: Awaited<ReturnType<typeof reader.read>>;

      try {
        settled = await reader.read({ agentId });
      } catch {
        // The port promises to answer, not to throw; a shell adapter that does
        // throw costs this read, not the session.
        settled = {
          ok: false,
          failure: { code: "SEND_FAILED", message: "The usage read could not be sent." },
        };
      }

      // A newer attempt owns this agent now: its numbers are later than these.
      if (attempts.get(agentId) !== attempt) {
        return stateOf(agentId);
      }

      const state: UsageAggregateState = settled.ok
        ? frozen({ status: "read", agentId, reading: settled.value, readAt: now() })
        : frozen({ status: "failed", agentId, failure: settled.failure, attemptedAt: now() });

      held.set(agentId, state);
      emit(agentId);

      return state;
    },
  };
}
