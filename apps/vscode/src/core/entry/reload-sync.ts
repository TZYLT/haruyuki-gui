/**
 * The background work that asks each verified binding's runtime to report itself.
 *
 * A page that subscribes to the reload advertisement is showing an agent, and an
 * agent's runtime advertises nothing until its channel is open. The interest
 * opens that channel, and the question about the device status is what makes the
 * first advertisement arrive before any click. The answer is only bookkeeping:
 * the advertisement itself is the device frame the engine pushes afterwards,
 * which the session store folds. Nothing here fabricates a `supported` value --
 * a reply proves the *question* was accepted, never that the runtime advertises
 * the command.
 *
 * The bookkeeping is per engine generation, because a replaced engine advertised
 * from scratch: a record that this binding was already asked must not survive
 * it, or the new engine would never be asked and the panel would keep the
 * previous generation's silence.
 */

import { createReloadAvailabilitySync } from "@haruyuki/core";

import type { ReloadInterest } from "../session-channel.js";
import type { EngineWiring } from "./engine-wiring.js";

/** How many times one saw fit to ask again; bounded so a dead engine is not retried forever. */
const RELOAD_SYNC_MAX_ATTEMPTS = 4;

/**
 * The waits between attempts, in order.
 *
 * Short first, because the common case is a channel that is still opening and
 * will be ready in a moment. Long later, because a channel that is not opening
 * will not open because this process asked more often.
 */
const RELOAD_SYNC_BACKOFF_MS = [0, 250, 750, 2000] as const;

/**
 * The failures worth asking again for.
 *
 * Only "the channel was not there": a refusal, an unknown capability or a
 * timeout is an answer, and repeating the question would cost the engine work
 * without changing it.
 */
const RETRYABLE_SYNC_CODES: ReadonlySet<string> = new Set([
  "NOT_CONNECTED",
  "COMMAND_CHANNEL_UNAVAILABLE",
]);

/** The bookkeeping one process keeps about the bindings a panel says it shows. */
export interface ReloadSync {
  /**
   * Record one interest and, when there is an engine, ask it now.
   *
   * @param interest the verified binding
   */
  note(interest: ReloadInterest): void;
  /**
   * Release one subscription's interest.
   *
   * @param instanceId the subscription being released
   */
  release(instanceId: string): void;
  /**
   * One agent's socket ended: forget that it was asked and ask again.
   *
   * @param agentId the agent whose channel closed
   */
  socketClosed(agentId: string): void;
  /** Start a new generation: every answer the previous one gave is void. */
  beginRound(): void;
  /** Drop every record of the current generation and stop its retries. */
  clearPending(): void;
  /** Ask every pair a live subscription still holds, in the order they were noted. */
  replay(): void;
}

/** What the bookkeeping needs from the wiring around it. */
export interface ReloadSyncOptions {
  /**
   * The engine lifetime running now, or `null` when none is.
   *
   * A function rather than the handle because a lifetime is replaced while this
   * bookkeeping outlives it.
   */
  readonly currentEngine: () => EngineWiring | null;
}

/**
 * Build the reload-sync bookkeeping for one process.
 *
 * @param options the accessor for the engine lifetime running now
 * @returns the four operations the session channel and the start path drive
 */
export function createReloadSync(options: ReloadSyncOptions): ReloadSync {
  /**
   * The bindings a panel has said it is showing, as the host vouched for them.
   *
   * Remembered here, not only in the service: a panel can ask before the engine
   * has started, and that question must survive until there is a service to
   * answer it - otherwise the selected conversation's runtime is never opened,
   * never advertises, and the action stays closed for a reason nobody can see.
   *
   * Keyed by subscription id rather than by the pair: two documents of one
   * conversation are two subscriptions, and the one that goes away must be the
   * one released. The pair is still what the ask below is scoped by -- "open this
   * agent" is not enough to make an engine report one conversation's device
   * status -- so the pairs are derived from these values, deduplicated.
   */
  const reloadInterests = new Map<string, ReloadInterest>();

  /**
   * The engine generation the sync bookkeeping belongs to.
   *
   * @see the file comment for why a generation exists at all
   */
  let reloadRound = 0;

  /** Which binding generations were answered with a successful sync. */
  const reloadSyncSent = new Set<string>();

  /** Which binding generations have a request on the wire right now. */
  const reloadSyncInFlight = new Set<string>();

  /** The retries waiting for their moment, by binding generation. */
  const reloadSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** @param interest one verified binding @returns its pair key in both collections above */
  function reloadInterestKeyOf(interest: ReloadInterest): string {
    return JSON.stringify([interest.agentId, interest.conversationId]);
  }

  /** @returns the distinct pairs some live subscription is still watching */
  function reloadPairs(): ReloadInterest[] {
    const pairs = new Map<string, ReloadInterest>();

    for (const interest of reloadInterests.values()) {
      pairs.set(reloadInterestKeyOf(interest), interest);
    }

    return [...pairs.values()];
  }

  /** @param key one pair key @returns whether any live subscription still wants it */
  function hasReloadPair(key: string): boolean {
    for (const interest of reloadInterests.values()) {
      if (reloadInterestKeyOf(interest) === key) return true;
    }

    return false;
  }

  /** Stop every scheduled retry; a closed generation has no work left. */
  function clearReloadSyncTimers(): void {
    for (const timer of reloadSyncTimers.values()) clearTimeout(timer);

    reloadSyncTimers.clear();
  }

  /**
   * Ask the engine to report the device status of one verified binding.
   *
   * The call is the core's: this file never spells its capability or its body.
   * Only the answer's success matters, and even that is used for bookkeeping --
   * the advertisement itself is the device frame the engine pushes afterwards,
   * which the session store folds and the selector publishes.
   *
   * @param interest the verified binding
   * @param attempt which attempt this is, counting from zero
   */
  function sendReloadSync(interest: ReloadInterest, attempt: number): void {
    const wiring = options.currentEngine();

    if (wiring === null) return;
    if (interest.conversationId === null) return;

    const generation = `${String(reloadRound)}|${reloadInterestKeyOf(interest)}`;

    if (reloadSyncSent.has(generation)) return;
    if (reloadSyncInFlight.has(generation)) return;
    if (reloadSyncTimers.has(generation)) return;

    reloadSyncInFlight.add(generation);
    wiring.service.ensureAgent(interest.agentId);

    const call = createReloadAvailabilitySync({
      agent_id: interest.agentId,
      conversation_id: interest.conversationId,
    });

    void wiring.service
      .invoke(call)
      .then((reply) => {
        reloadSyncInFlight.delete(generation);

        if (reply.ok) {
          reloadSyncSent.add(generation);

          return;
        }

        if (!RETRYABLE_SYNC_CODES.has(reply.code)) return;

        const next = attempt + 1;

        if (next >= RELOAD_SYNC_MAX_ATTEMPTS) return;
        // The document may have closed while this answer was in flight. A retry
        // for an interest nobody holds any more is exactly the background work a
        // released subscription has to stop.
        if (!hasReloadPair(reloadInterestKeyOf(interest))) return;

        const delay =
          RELOAD_SYNC_BACKOFF_MS[Math.min(attempt, RELOAD_SYNC_BACKOFF_MS.length - 1)] ?? 0;
        const timer = setTimeout(() => {
          reloadSyncTimers.delete(generation);

          if (!hasReloadPair(reloadInterestKeyOf(interest))) return;

          sendReloadSync(interest, next);
        }, delay);

        reloadSyncTimers.set(generation, timer);
      })
      .catch(() => {
        // The service promises an answer arm. A throw is a service bug, and one
        // bug must not become a retry storm; the next interest asks again.
        reloadSyncInFlight.delete(generation);
      });
  }

  return {
    note(interest: ReloadInterest): void {
      // One subscription, one entry: a document that rebinds replaces its own
      // interest instead of adding a second one for the conversation it left.
      reloadInterests.set(interest.instanceId, interest);

      const wiring = options.currentEngine();

      if (wiring === null) return;

      wiring.service.ensureAgent(interest.agentId);
      sendReloadSync(interest, 0);
    },
    release(instanceId: string): void {
      const released = reloadInterests.get(instanceId);

      if (released === undefined) {
        reloadInterests.delete(instanceId);

        return;
      }

      reloadInterests.delete(instanceId);

      const key = reloadInterestKeyOf(released);

      if (hasReloadPair(key)) return;

      // Nobody wants this pair any more: a retry still waiting must not fire for a
      // conversation no document shows.
      const generation = `${String(reloadRound)}|${key}`;

      clearTimeout(reloadSyncTimers.get(generation));
      reloadSyncTimers.delete(generation);
    },
    socketClosed(agentId: string): void {
      // The withdrawal that runs beside this leaves the panel on `unknown`; asking
      // again on the next channel is what turns the advertisement back on without
      // anybody clicking. Only the entries for that agent are cleared, and the retry
      // budget starts fresh, because a new socket is a new chance rather than a
      // continuation of the old one's failures.
      for (const interest of reloadPairs()) {
        if (interest.agentId !== agentId) continue;

        const generation = `${String(reloadRound)}|${reloadInterestKeyOf(interest)}`;

        reloadSyncSent.delete(generation);
        sendReloadSync(interest, 0);
      }
    },
    beginRound(): void {
      reloadRound += 1;
    },
    clearPending(): void {
      clearReloadSyncTimers();
      reloadSyncSent.clear();
      reloadSyncInFlight.clear();
    },
    replay(): void {
      // Every panel that asked before this engine existed now has a service to
      // open its binding on, in the order the engine needs: the service is built
      // and attached before this runs, and this only replays the interest it never
      // heard.
      const wiring = options.currentEngine();

      if (wiring === null) return;

      for (const interest of reloadPairs()) {
        wiring.service.ensureAgent(interest.agentId);
        sendReloadSync(interest, 0);
      }
    },
  };
}
