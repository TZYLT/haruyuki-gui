/**
 * Waiting for one scoped status, and the one retry a cold channel earns.
 *
 * ## Why this exists
 *
 * A per-agent channel is built lazily, and its socket connects asynchronously.
 * The settings page's first scoped read is often the request that builds the
 * channel, so the first `conversation.sync` can meet a channel that is not ready
 * yet. The frozen `Channel.send` answers that state with `NOT_CONNECTED` before
 * anything is written.
 *
 * `NOT_CONNECTED` alone is not enough: `Channel.close()` also answers
 * `NOT_CONNECTED` for requests that were already written and were in flight when
 * the channel closed. `channel-errors` keeps the two cases apart in the detail:
 * a channel that never came up says exactly `engine has not become ready`, while
 * a dropped or closing channel appends a clause. Only the exact pre-ready detail
 * proves nothing was sent; retrying any other `NOT_CONNECTED` could replay a
 * request the engine already received.
 *
 * That one state is safe to retry for a read: the engine never saw the request,
 * so a second attempt cannot duplicate anything. This module owns exactly that
 * retry, and nothing else:
 *
 * - **Only a definitely-unsent read.** The retry is offered to
 *   `conversation.sync` only, through a sender the caller passes; a write is
 *   never wrapped by it, so no write is ever replayed. `NOT_CONNECTED` with any
 *   other detail, `TIMEOUT` (the request may have been written), `SEND_FAILED`
 *   (an unknown boundary) and `AUTH_FAILED` (a fact that will not improve by
 *   waiting) are all returned on the first answer.
 * - **Bounded in time and attempts.** Four attempts at fifty milliseconds apart
 *   bound the wait at 150 ms before the read reports the engine unreachable. The
 *   settle window that follows a successful send is separate and unchanged.
 * - **Scoped and generation-fenced.** The waiter is built for one
 *   `(agent_id, conversation_id)` and one caller generation, and every frame is
 *   decoded by {@link decodeDeviceStatus}, which refuses another scope and
 *   stamps the caller's generation. A retry does not change the target.
 * - **The reread boundary survives a retry.** Each attempt is a new eligibility
 *   window: a status frame that arrives between attempts belongs to no request
 *   this read made, so it is dropped before the next attempt begins. Without
 *   that reset, a frame from another surface could answer a read it never saw.
 */

import type { MergerChange } from "../../merge/types.js";

import { decodeDeviceStatus } from "./settings-device-status.js";
import type { SessionSettingsStatus } from "./session-settings-reading.js";
import type { CommandResult, RuntimeScope } from "./types";

/**
 * Total attempts one status read may make, the first one included.
 *
 * A loopback socket normally finishes connecting well inside the first interval;
 * four attempts leave room for a slow start without turning an unreachable
 * engine into a long wait.
 */
export const STATUS_READ_RETRY_ATTEMPTS = 4;

/** Delay between two attempts, in milliseconds. The total wait is 150 ms. */
export const STATUS_READ_RETRY_INTERVAL_MS = 50;

/**
 * The exact detail `Channel.send` uses when the channel was never ready.
 *
 * `channel-errors.notConnectedError` appends a clause for a dropped or closing
 * channel - including the in-flight close that has already written the request -
 * so equality, not a prefix, is the discriminator: only this bare wording proves
 * the request was refused before a frame was written.
 */
export const PRE_READY_DETAIL = "engine has not become ready";

/** The change stream a waiter subscribes to: one callback per merged change. */
export interface StatusChangeStream {
  subscribe(callback: (change: MergerChange) => void): () => void;
}

/** The timers a waiter and the retry need; the host's own timers fit. */
export interface StatusReadTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * One scope's collector: the eligible matched readings, and one wait.
 *
 * The subscription is opened before the write so that nothing emitted while the
 * change applies is missed, but this module subscribes before it sends anything,
 * and status frames are coalescable: a frame already travelling - the previous
 * read's replay, another surface's directory change - can arrive after this write
 * was dispatched and before the forced replay. Taking it as the answer invents a
 * receipt.
 *
 * `begin()` is the fix, and it is a moment rather than a watermark: a watermark
 * ("newer than the last frame I saw") admits any later frame, including an
 * unrelated one. The boundary the wire affords is that the forced replay has been
 * asked for - from then on the latest frame in the window is the replay.
 *
 * Latest, not first: the replay is emitted after any unrelated frame that raced
 * ahead.
 */
export interface StatusWaiter {
  /** Accept frames as answers to the reread about to be sent. */
  begin(): void;
  /**
   * Drop every reading and close the window before another attempt.
   *
   * Called between attempts of {@link sendStatusRead}. A frame received while no
   * attempt was eligible cannot answer the next attempt, so it must not survive
   * into it.
   */
  reset(): void;
  /** The latest eligible reading already here, the next one, or `null` at the deadline. */
  wait(ms: number): Promise<SessionSettingsStatus | null>;
  /** Stop listening and release a pending wait with `null`. */
  close(): void;
}

/** What one waiter is bound to. */
export interface StatusWaiterOptions {
  /** The merged change stream. */
  readonly changes: StatusChangeStream;
  /** The exact pair every answer must name. */
  readonly scope: RuntimeScope;
  /** The caller's connection generation, stamped onto every answer. */
  readonly generation: number;
  /** Timers for the deadline. */
  readonly timers: StatusReadTimers;
}

/**
 * Open a waiter for exactly `scope` in `generation`.
 *
 * A change is matched by {@link decodeDeviceStatus}, so a frame about another
 * conversation, one with no usable scope, or one that does not decode is not a
 * receipt and never replaces a previous reading.
 *
 * @param options the stream, the pair, the generation and the timers
 * @returns the waiter
 */
export function createStatusWaiter(options: StatusWaiterOptions): StatusWaiter {
  const { changes, scope, generation, timers } = options;
  let latest: SessionSettingsStatus | null = null;
  let pending: Promise<SessionSettingsStatus | null> | null = null;
  let settle: ((reading: SessionSettingsStatus | null) => void) | null = null;
  let handle: unknown = null;
  let eligible = false;

  /** Settle the pending wait, once, and stop the deadline that would undo it. */
  function release(reading: SessionSettingsStatus | null): void {
    const resolve = settle;

    settle = null;

    if (handle !== null) {
      timers.clearTimeout(handle);
      handle = null;
    }

    if (resolve !== null) {
      resolve(reading);
    }
  }

  const unsubscribe = changes.subscribe((change) => {
    // A frame delivered before the reread was asked for cannot answer it: it may
    // name the value for reasons that have nothing to do with this command.
    if (!eligible) {
      return;
    }

    const reading = decodeDeviceStatus(change, { scope, generation });

    if (reading.outcome !== "authoritative") {
      return;
    }

    latest = reading;
    release(reading);
  });

  return {
    begin: () => {
      eligible = true;
    },
    reset: () => {
      latest = null;
      eligible = false;
    },
    wait: (ms) => {
      if (latest !== null) {
        return Promise.resolve(latest);
      }

      if (pending !== null) {
        return pending;
      }

      pending = new Promise<SessionSettingsStatus | null>((resolve) => {
        settle = resolve;
        handle = timers.setTimeout(() => {
          release(null);
        }, ms);
      });

      return pending;
    },
    close: () => {
      unsubscribe();
      release(null);
    },
  };
}

/** What one status read needs. */
export interface StatusReadOptions {
  /** Send the one scoped replay request. Called once per attempt. */
  readonly send: () => Promise<CommandResult>;
  /** The waiter bound to the same scope and generation. */
  readonly waiter: StatusWaiter;
  /** Timers for the interval between attempts. */
  readonly timers: StatusReadTimers;
  /** The caller's connection generation, the same one the waiter was built for. */
  readonly generation: number;
  /**
   * The host's current generation, when it can name one.
   *
   * Read before every attempt, including the first: a host that was replaced or
   * rebound between the caller's stamp and the next attempt must not receive a
   * request that belongs to the previous connection. Omitted by a single-host
   * caller whose connection never changes; a throw from it is treated as moved,
   * because an unknown generation is not the one the read was stamped for.
   */
  readonly currentGeneration?: () => number;
}

/** The outcome of a status read: an answer, or a connection that moved first. */
export type StatusReadOutcome =
  { readonly kind: "answered"; readonly reply: CommandResult } | { readonly kind: "stale" };

/**
 * Whether an answer is the one refusal that proves nothing was sent.
 *
 * The code alone is not enough: a close can answer `NOT_CONNECTED` for a request
 * that was already in flight, and a dropped channel answers it too. Only the
 * exact pre-ready wording is the pre-send refusal.
 *
 * @param result the send's answer
 * @returns whether the read may safely try again
 */
function isPreReadyRefusal(result: CommandResult): boolean {
  return (
    !result.ok && result.error.code === "NOT_CONNECTED" && result.error.detail === PRE_READY_DETAIL
  );
}

/**
 * Send one status read, retrying only the exact pre-ready `NOT_CONNECTED`.
 *
 * Each attempt opens a fresh eligibility window before it sends, so the frame
 * that answers the successful attempt is the only frame the wait may return.
 * The function returns the first answer that is not a retryable refusal; the
 * caller classifies it exactly as it classified the first attempt before.
 *
 * The retry belongs to the read, not to the channel: the send path owns
 * correlation, timeouts and reconnection, and a general retry there would replay
 * writes. Only the closure passed in is retried.
 *
 * A generation change stops the loop before the next send. That check is what
 * keeps a retry from re-entering a newly attached host: the closure may resolve
 * the current host on every call, while the scope and generation it carries
 * belong to the connection the caller asked about.
 *
 * @param options the sender, the waiter, the timers and the two generations
 * @returns the answer the caller should act on, or `stale`
 */
export async function sendStatusRead(options: StatusReadOptions): Promise<StatusReadOutcome> {
  const { send, waiter, timers } = options;

  for (let attempt = 1; ; attempt += 1) {
    if (generationMoved(options.currentGeneration, options.generation)) {
      return { kind: "stale" };
    }

    waiter.reset();
    waiter.begin();

    const reply = await send();

    if (!isPreReadyRefusal(reply) || attempt >= STATUS_READ_RETRY_ATTEMPTS) {
      return { kind: "answered", reply };
    }

    await pause(timers, STATUS_READ_RETRY_INTERVAL_MS);
  }
}

/**
 * Whether the host's generation is no longer the one a request was stamped for.
 *
 * Exported because the action must ask the same question once more after the
 * read settles: a generation can move while a successful send is being answered,
 * and that answer belongs to the connection the caller replaced. A host that
 * cannot name a generation is treated as unchanged, which is the
 * single-connection case; a host whose accessor throws is treated as moved,
 * because a generation this build cannot read is not evidence of the same one.
 *
 * @param currentGeneration the host's accessor, or `undefined` when it has none
 * @param generation the generation the request was stamped with
 * @returns whether the retry must stop and no reading may be trusted
 */
export function generationMoved(
  currentGeneration: (() => number) | undefined,
  generation: number,
): boolean {
  if (currentGeneration === undefined) {
    return false;
  }

  try {
    return currentGeneration() !== generation;
  } catch {
    return true;
  }
}

/**
 * Wait one retry interval on the injected timers.
 *
 * @param timers the host's timers
 * @param ms the interval
 * @returns a promise resolved by the timer
 */
function pause(timers: StatusReadTimers, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    timers.setTimeout(resolve, ms);
  });
}
