/**
 * The desktop shell's session wiring: an adapter, and nothing more.
 *
 * The behaviour lives in `@haruyuki/core/session/wiring.js` because both shells
 * need all of it, and a second copy would be two answers to "what does a
 * `session.subscribe` turn into". What is left here is the one thing that is
 * genuinely this shell's: the bridge's `send` is the shape core is handed, so
 * the adapter exists to name that decision in one place rather than at the
 * composition root.
 *
 * Why this file still exists at all
 *   The composition root imports from `./session/wiring.js` and the session
 *   tests re-export through it, so deleting it would be a rename of every call
 *   site for no behaviour. Keeping it also gives the desktop a place to say, in
 *   its own vocabulary, which sink it passes — the bridge's producer sink,
 *   never a renderer-bound sender.
 *
 * What it deliberately does not do
 *   It adds no counter, no retry, no filtering and no second copy of the frame
 *   ceiling. The ceiling is `VIEW_FRAME_LIMIT_BYTES` in core, re-exported here
 *   so a desktop test keeps one import path; the constant itself has exactly
 *   one definition and it is not in this file.
 */

import type { Frame } from "@haruyuki/protocol";
import {
  createReloadAvailabilitySync,
  createSessionWiring as createCoreSessionWiring,
} from "@haruyuki/core";
import type {
  CommandReply,
  SessionFrameSink,
  SessionWiring,
  SessionWiringOptions,
} from "@haruyuki/core";

import type { ConversationCommandInvoker } from "../runtime/conversation.js";

/**
 * The ceiling, re-exported rather than redeclared.
 *
 * A test that wants to prove "no pushed frame is over the limit" reads the same
 * number production reads, and there is still exactly one definition of it in
 * the repository.
 */
export { VIEW_FRAME_LIMIT_BYTES } from "@haruyuki/core";

/** What the composition root supplies. */
export interface DesktopSessionWiringOptions {
  /** The assembled store; the shell builds it once for the app's lifetime. */
  readonly store: SessionWiringOptions["store"];
  /**
   * The bridge's producer sink, exactly `BridgeWiring.send`.
   *
   * Named here rather than taking the host object so the wiring stays a pure
   * function of its inputs: the host replaces the session behind it on a reload,
   * and this module must not hold the host to stay correct.
   */
  readonly send: SessionFrameSink;
  /**
   * Diagnostic sink: codes and round numbers, never frame bodies.
   *
   * Optional because the adapter is also built by tests that assert the frame
   * path, and a sink they do not pass is a sink that writes nowhere.
   */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /**
   * The store's reload-advertisement contact, read lazily.
   *
   * A reader rather than the object because of the build order: the contact is
   * handed out while the store is being constructed, and the adapter around that
   * store is built afterwards. Threading the object through would mean either
   * building the store in two steps or keeping a second copy of it here, and a
   * copy would stop being the one the store publishes through.
   *
   * Absent means this shell has no per-agent invalidation, which is the shape a
   * test that only exercises the frame path wants.
   */
  readonly reloadAdvertisement?: () => ReloadAdvertisement | null;
  /**
   * The command client the advertisement primer asks through.
   *
   * The same client the send path and the pane verifier use, which is what makes
   * the request travel on the connection the pane's device state arrives on.
   * Absent means this shell does not ask for an advertisement -- the shape a test
   * that only exercises the frame path wants.
   */
  readonly reloadInvoke?: ConversationCommandInvoker;
  /**
   * Timer seam for the primer's bounded retries.
   *
   * Injected only by tests: a retry that is measured in milliseconds is not
   * something a case can wait out, and a fake clock is the only way to assert the
   * backoff without one.
   */
  readonly timers?: {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

export type { SessionFrameSink, SessionWiring, SessionWiringOptions } from "@haruyuki/core";

/**
 * Whether this process may offer the reload command on one binding.
 *
 * The three words are the core's own vocabulary for the advertisement, and the
 * value arrives from the selector table that folds the device frames; this type
 * names the reading rather than re-deciding it. `unknown` is what a consumer must
 * treat as "do not offer": before the first device frame, and after a connection
 * boundary withdrew the last answer, there is nothing to go on.
 */
export type { ReloadAvailability } from "@haruyuki/core";

/** The advertisement contact the store hands out, named here for the options. */
type ReloadAdvertisement = import("@haruyuki/core").ReloadAdvertisement;

/** The three words, named locally so the interface below can spell them. */
type ReloadAvailability = import("@haruyuki/core").ReloadAvailability;

/**
 * The desktop session handle: the core wiring plus this shell's own read.
 *
 * The extra member exists because the main process has to answer one question
 * the renderer contract does not: "may I run the reload command on this
 * binding?". It reads the same selector a page subscribes to, so the shell and
 * the page cannot disagree about whether reload is offered -- a second source
 * (the engine's command list kept somewhere in the shell) would be exactly that
 * second answer, and it would keep saying `supported` after the store had
 * withdrawn the advertisement.
 */
export interface DesktopSessionWiring extends SessionWiring {
  /**
   * Read one agent's reload advertisement.
   *
   * @param agentId the agent whose runtime was asked
   * @returns the three-word reading; anything unreadable is `unknown`
   */
  availabilityOf(agentId: string): ReloadAvailability;
  /**
   * Withdraw every advertisement this store still holds.
   *
   * Called when the engine behind the store is gone. Only the first report in an
   * engine round acts: an engine that reports `closed` and is then replaced must
   * cost one withdrawal, not two, because a second one would stamp a second
   * generation on answers a page is about to receive anyway.
   *
   * @param reason why the advertisement is being withdrawn; diagnostics only
   * @returns whether this call is the one that withdrew it
   */
  withdrawReload(reason: string): boolean;
  /**
   * Withdraw one agent's advertisement because its socket ended.
   *
   * The narrow half of {@link withdrawReload}: one agent's connection closing
   * says nothing about the other runtimes in the session, so this withdraws that
   * agent's answer and leaves every other one standing. It routes to the store's
   * own per-agent entry, which publishes synchronously -- so a live subscription
   * is answered before this returns rather than on the next device frame.
   *
   * @param agentId the agent whose link ended
   * @param options `requested` when this shell closed the socket itself
   * @returns whether an answer was actually withdrawn
   */
  withdrawAgent(agentId: string, options?: { readonly requested?: boolean }): boolean;
  /**
   * Begin a new engine round, invalidating whatever the previous one left.
   *
   * Called before a new engine's service is built, which is what makes "the old
   * state is already invalid when the new host takes over" true even for an
   * engine that died without reporting it: a handover that follows a clean close
   * finds the withdrawal already done and does not repeat it.
   *
   * @returns the round now in effect
   */
  beginEngineRound(): number;
  /**
   * Ask the engine to report the device state of one verified pair.
   *
   * Called once a pane has a claim, which is the first moment the shell can name a
   * conversation the engine already holds. It is a request and never a value: the
   * advertisement becomes readable when the engine answers with a device frame on
   * this scope, and not before.
   *
   * @param pair the verified binding a pane holds
   */
  primeReload(pair: { readonly agentId: string; readonly conversationId: string }): void;
  /**
   * Ask again for every pair that is still open.
   *
   * The recovery path after a connection or engine boundary: the panes did not
   * move, so their interest is not new and no claim will arrive to say so. Pairs
   * that are already being asked are skipped, which is what keeps one boundary
   * from becoming one request per boundary.
   *
   * @param pairs the open panes' bindings, as the registry reports them
   */
  reprime(pairs: readonly { readonly agentId: string; readonly conversationId: string }[]): void;
  /**
   * One agent's link ended: withdraw its advertisement, then recover its panes.
   *
   * The two halves in one member because their order is the rule. The withdrawal
   * comes first so a page stops offering the command before anything asks the
   * runtime again, and the recovery comes after so a pane that never moved still
   * gets a fresh reading without waiting for a claim that will not come.
   *
   * A close this shell asked for recovers nothing, and an agent with no open pane
   * recovers nothing: the list is filtered to this agent, so a neighbour is never
   * asked on its behalf and an empty list costs no request and no timer.
   *
   * @param agentId the agent whose link ended
   * @param closing the close's cause and the panes the registry still holds
   */
  agentLinkClosed(
    agentId: string,
    closing: {
      readonly requested: boolean;
      readonly pairs: readonly { readonly agentId: string; readonly conversationId: string }[];
    },
  ): void;
}

/** The selector the advertisement is read through, as the protocol spells it. */
const RELOAD_AVAILABILITY_SELECTOR = "view.reloadAvailability";

/**
 * Narrow one selector answer to the three words.
 *
 * @param value whatever the selector answered
 * @returns the reading, with anything unrecognised treated as `unknown`
 */
function readAvailability(value: unknown): ReloadAvailability {
  return value === "supported" || value === "unsupported" ? value : "unknown";
}

/**
 * Build the session wiring over the bridge's sink.
 *
 * @param options the store and the bridge's producer sink
 * @returns the control-frame consumer, the change sink and the disposer
 */
export function createSessionWiring(options: DesktopSessionWiringOptions): DesktopSessionWiring {
  const wiring = createCoreSessionWiring({ store: options.store, send: options.send });

  /**
   * The advertisement primer, when this shell has a command client.
   *
   * Built here rather than by the composition root because the answer depends on
   * the engine round, and the round is this module's fact: a primer that kept its
   * own copy would have to be told about a handover at the same moment
   * {@link createSessionWiring}'s `beginEngineRound` learns about it, which is one
   * instruction away from drifting.
   */
  const primer =
    options.reloadInvoke === undefined
      ? null
      : createReloadAvailabilityPrimer({
          invoke: options.reloadInvoke,
          ...(options.timers === undefined ? {} : { timers: options.timers }),
          ...(options.log === undefined ? {} : { log: options.log }),
        });

  /**
   * The engine round in effect, and the last round already withdrawn.
   *
   * Two counters rather than a boolean because a handover can arrive while the
   * previous round is still current: the withdrawal has to be attributable to
   * the round that ended, so a late report from an older round cannot withdraw a
   * newer one.
   */
  let round = 0;
  let withdrawn = 0;

  /** Withdraw the current round's advertisement, or report that it already was. */
  function withdrawOnce(reason: string): boolean {
    if (withdrawn === round) return false;

    withdrawn = round;

    try {
      // The store's own connection-boundary operation, not a local flag: the
      // advertisement is a property of the link that just ended, and the pages
      // hearing about it are told through the same frames they already read. A
      // shell-side copy of "unsupported" would leave every open page still
      // offering a command whose runtime is gone.
      options.store.rebase();
    } catch {
      // A store that cannot rebase leaves the previous answer standing; there is
      // nothing here that could improve on that.
    }

    options.log?.("SESSION_RELOAD_WITHDRAWN", { reason, round });

    return true;
  }

  /**
   * Withdraw one agent's advertisement and stop its pending requests.
   *
   * @param agentId the agent whose link ended
   * @param options `requested` when this shell closed the socket itself
   * @returns whether an answer was actually withdrawn
   */
  function withdrawAgentImpl(
    agentId: string,
    withdrawal: { readonly requested?: boolean },
  ): boolean {
    // What this close means for the retry budget depends on who closed it, and the
    // primer keeps the count in both cases: a dropped link is recovered under the
    // same cap, and a close the shell asked for is not recovered at all.
    primer?.closeAgent(agentId, { requested: withdrawal.requested === true });

    const advertisement = options.reloadAdvertisement?.() ?? null;

    if (advertisement === null) return false;

    // Read before, because `withdraw` answers nothing: this is what makes the
    // return value "did an answer actually go away" rather than "was there a
    // contact to call".
    const held = advertisement.availabilityOf(agentId);

    try {
      advertisement.withdraw(agentId);

      return held !== "unknown";
    } catch {
      // A withdrawal that threw leaves the previous answer standing; there is
      // nothing here that could improve on that.
      return false;
    }
  }

  /**
   * Ask for every pair in the list, skipping the ones already asked.
   *
   * @param pairs the panes to ask for, in any order
   */
  function reprimeImpl(
    pairs: readonly { readonly agentId: string; readonly conversationId: string }[],
  ): void {
    // One function rather than a loop at every call site: the recovery rule is
    // "every pane that is still open", and a caller that spelled its own loop could
    // forget the de-duplication or ask for a pane that has closed.
    for (const pair of pairs) primer?.arm(pair);
  }

  return {
    ...wiring,
    dispose() {
      // The retries are timers this shell owns, so they die with it: a teardown
      // that left them running would keep invoking a command client whose engine
      // is gone, and one test's budget would leak into the next.
      primer?.dispose();
      wiring.dispose();
    },
    availabilityOf(agentId) {
      // Through the store's own select rather than a second fold of the device
      // frames: the advertisement is a connection fact the store already folds,
      // and a copy kept here would survive the withdrawal a connection boundary
      // performs.
      try {
        const answer = options.store.select({
          instanceId: "",
          selector: RELOAD_AVAILABILITY_SELECTOR,
          params: { agentId },
        });

        return readAvailability(answer.value);
      } catch {
        // A selector that threw is one this build cannot answer. Refusing to
        // offer the command is the safe reading, and it claims nothing about
        // what the engine advertises.
        return "unknown";
      }
    },
    withdrawReload(reason) {
      return withdrawOnce(reason);
    },
    withdrawAgent(agentId, withdrawal) {
      // The store's own per-agent entry, below the round gate: one socket ending
      // is not an engine round, and gating it on the round would swallow a second
      // agent's close in the same round. The entry itself is already idempotent
      // per agent -- an answer that is `unknown` is not published again -- so a
      // repeated close costs no frame.
      return withdrawAgentImpl(agentId, withdrawal ?? {});
    },
    primeReload(pair) {
      // A claim is the pane saying what it shows now, so this is fresh interest
      // rather than a recovery of an earlier request.
      primer?.arm(pair, { fresh: true });
    },
    agentLinkClosed(agentId, closing) {
      // The advertisement first: a page must stop offering a command whose runtime
      // just went away before anything asks the runtime again.
      withdrawAgentImpl(agentId, { requested: closing.requested });

      // A close the shell asked for is a close it meant. Nothing is coming back for
      // it, so nothing is re-asked.
      if (closing.requested) return;

      // The panes that did not move. Their interest is not new -- no claim will
      // arrive to announce it -- which is exactly why the shell has to ask on their
      // behalf. An agent with no open pane passes an empty list and costs nothing:
      // no request, and no timer.
      reprimeImpl(closing.pairs.filter((pair) => pair.agentId === agentId));
    },
    reprime(pairs) {
      reprimeImpl(pairs);
    },
    beginEngineRound() {
      // The previous round ends here whether or not it said so: an engine that
      // died silently still must not leave `supported` behind for the engine
      // taking its place.
      withdrawOnce("engine-handover");
      round += 1;

      // After the increment, deliberately: the primer's dedupe key carries this
      // number, so adopting the round before it moved would leave the old engine's
      // keys looking current and the new engine never being asked.
      primer?.reset(round);

      return round;
    },
  };
}

/** One frame, as the bridge carries it. Re-exported for the desktop's own tests. */
export type { Frame };

/**
 * The reload advertisement, asked for on behalf of a pane that has just bound.
 *
 * Why an explicit request exists
 *   The advertisement is a connection fact the engine publishes with the device
 *   state, and the engine publishes device state on a change. A freshly bound pane
 *   therefore draws whatever the last change said, which on a quiet conversation is
 *   nothing: the action is missing until something unrelated happens to move the
 *   device. Asking for the status once the pane is bound is what makes the first
 *   frame reachable at all.
 *
 * What a successful reply does *not* mean
 *   Only that the request was accepted. The answer is the device state the engine
 *   sends next, on the same scope, and it is the only source of a value: this
 *   module publishes nothing, and no reply is ever turned into an advertisement.
 *   A shell that turned `ok` into "supported" would be offering a command on the
 *   strength of a request rather than on the strength of the engine's answer.
 *
 * Why the sender's own cache is not reused
 *   The send path caches the pair it bound so an ordinary message does not re-read
 *   the conversation. That cache is exactly what made the first reading look
 *   reachable: the shell believed it already knew. This request states the verified
 *   pair itself and goes to the engine every time a new connection identity asks.
 */
export interface ReloadAvailabilityPrimer {
  /**
   * Ask for one pair's device state, unless that pair was already asked in this
   * connection round.
   *
   * @param pair the verified binding a pane holds
   * @param options `fresh` when a pane has just bound, which is new interest rather
   *   than a recovery of the interest an earlier request stood for
   */
  arm(
    pair: { readonly agentId: string; readonly conversationId: string },
    options?: { readonly fresh?: boolean },
  ): void;
  /**
   * Stop one agent's requests because its socket ended.
   *
   * Neither case throws the count away. A link that dropped on its own is a
   * connection the shell still wants, so the keys stop where they are and the
   * recovery that follows spends the next budget under the same cap -- an agent that
   * opens and immediately drops again cannot reset its way to an unbounded number of
   * requests. A close this shell asked for is the opposite: nothing is coming back,
   * so the keys are exhausted here and no later signal can re-open them.
   *
   * @param agentId the agent whose connection ended
   * @param options `requested` when this shell closed the socket itself
   */
  closeAgent(agentId: string, options?: { readonly requested?: boolean }): void;
  /** Adopt a new engine round, dropping every pending request from the old one. */
  reset(round: number): void;
  /** Drop every timer and request. Idempotent. */
  dispose(): void;
}

/**
 * How long to wait before each retry, in order.
 *
 * Five requests in total -- the first immediately, then one per entry here -- so
 * the whole budget is under four seconds of waiting. The wait starts short because
 * a socket that just closed is usually replaced in milliseconds, and it stops so a
 * runtime that stays down does not become a poll: after the last request the
 * advertisement stays `unknown`, which is the honest answer and the one the page
 * keeps offering to retry.
 */
const PRIME_BACKOFF_MS = [250, 500, 1000, 2000] as const;

/** One pair's pending request, kept across its retries. */
interface PrimeAttempt {
  readonly key: string;
  readonly agentId: string;
  readonly conversationId: string;
  readonly round: number;
  /** How many requests have been sent in the current budget. */
  sent: number;
  /** How many budgets this key has already started. */
  cycles: number;
  /** Whether the engine has answered for this key on this connection. */
  answered: boolean;
  /** The retry timer, when one is waiting. */
  timer: unknown;
  done: boolean;
}

/**
 * How many request budgets one connection identity may spend.
 *
 * One budget covers the first attempt; the second is opened by a later recovery
 * signal on the same connection (a ready that arrives after the first budget was
 * already given up). Two is enough for "it was not there yet, then it was", and the
 * cap is what keeps a runtime that flaps -- up, down, up -- from resetting the
 * budget every time it comes back. A new engine round or a reopened socket clears
 * the count, because those are genuinely new connections.
 */
const MAX_PRIME_CYCLES = 2;

/**
 * Build the advertisement primer.
 *
 * @param options the command client, a log sink and a timer seam for tests
 * @returns the primer the composition root drives
 */
export function createReloadAvailabilityPrimer(options: {
  readonly invoke: ConversationCommandInvoker;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  readonly timers?: {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}): ReloadAvailabilityPrimer {
  const log = options.log ?? ((): void => undefined);
  const timers = options.timers ?? {
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
    clearTimeout: (handle: unknown) => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };

  /** One attempt per connection identity, by key. */
  const pending = new Map<string, PrimeAttempt>();

  let round = 0;
  let disposed = false;

  /**
   * The identity a request is deduplicated by.
   *
   * The round is in the key because the engine instance is: a pair asked of the
   * engine that just went away has to be asked again of the engine that replaced
   * it, and a key without the round would look satisfied forever.
   */
  function keyOf(agentId: string, conversationId: string): string {
    return JSON.stringify([agentId, conversationId, round]);
  }

  /** @param attempt the pending request @returns whether it may still act */
  function alive(attempt: PrimeAttempt): boolean {
    return !disposed && !attempt.done && pending.get(attempt.key) === attempt;
  }

  /** @param attempt the request to schedule @returns nothing */
  function retry(attempt: PrimeAttempt): void {
    const delay = PRIME_BACKOFF_MS[attempt.sent - 1];

    if (delay === undefined) {
      // Out of attempts for this budget. The advertisement is left where it is --
      // `unknown` -- and not withdrawn to `unsupported`: the shell did not learn
      // that the engine cannot reload, only that it did not answer.
      //
      // The entry stays so the count of spent budgets is remembered: a later
      // recovery signal may open one more, and after that the key is exhausted
      // until the connection itself is new.
      attempt.done = true;
      log("RELOAD_AVAILABILITY_PRIME_GAVE_UP", {
        agentId: attempt.agentId,
        conversationId: attempt.conversationId,
        attempts: attempt.sent,
        cycles: attempt.cycles,
      });

      return;
    }

    attempt.timer = timers.setTimeout(() => {
      attempt.timer = null;
      send(attempt);
    }, delay);
  }

  /** @param attempt the request to send @returns nothing */
  function send(attempt: PrimeAttempt): void {
    if (!alive(attempt)) return;

    attempt.sent += 1;

    let answer: Promise<CommandReply>;

    try {
      answer = options.invoke(
        createReloadAvailabilitySync({
          agent_id: attempt.agentId,
          conversation_id: attempt.conversationId,
        }),
      );
    } catch (error) {
      answer = Promise.resolve({ ok: false, code: "REJECTED", detail: describeFailure(error) });
    }

    void answer
      .then((reply) => {
        if (!alive(attempt)) return;

        if (reply.ok) {
          // Accepted, not answered. The value arrives as a device frame on this
          // same scope, and this module never invents one.
          //
          // The entry stays, marked done, rather than being removed: this pairing of
          // a pair and a connection has been asked, and a second boundary in the
          // same round (a ready transition right after a handover) must not ask
          // again. A new round and a reopened socket both clear it.
          attempt.done = true;
          attempt.answered = true;
          log("RELOAD_AVAILABILITY_PRIME_ASKED", {
            agentId: attempt.agentId,
            conversationId: attempt.conversationId,
            attempts: attempt.sent,
          });

          return;
        }

        // Only a request that never reached the engine is worth another attempt.
        // A refusal is the engine's answer about this capability, and asking again
        // would repeat a question that was already answered.
        if (reply.code === "NOT_CONNECTED" || reply.code === "COMMAND_CHANNEL_UNAVAILABLE") {
          retry(attempt);

          return;
        }

        attempt.done = true;
        pending.delete(attempt.key);
        log("RELOAD_AVAILABILITY_PRIME_REFUSED", {
          agentId: attempt.agentId,
          conversationId: attempt.conversationId,
          code: reply.code,
        });
      })
      .catch((error: unknown) => {
        if (!alive(attempt)) return;

        retry(attempt);
        log("RELOAD_AVAILABILITY_PRIME_FAILED", {
          agentId: attempt.agentId,
          code: describeFailure(error),
        });
      });
  }

  return {
    arm(pair, arming) {
      if (disposed) return;

      const key = keyOf(pair.agentId, pair.conversationId);
      const held = pending.get(key);
      const fresh = arming?.fresh === true;

      if (held !== undefined) {
        // Two panes on one conversation are one request: the answer is per pair, and
        // a second request would only make the engine repeat it. This holds whether
        // the second caller is a recovery or a fresh claim -- a request already in
        // the air is the same question.
        if (!held.done) return;

        // An answered pair is not asked again on this connection: the engine has
        // already said what it offers, and the next thing that changes it is a new
        // link, not another question.
        if (held.answered && !fresh) return;
      }

      const attempt =
        held ??
        ({
          key,
          agentId: pair.agentId,
          conversationId: pair.conversationId,
          round,
          sent: 0,
          cycles: 0,
          answered: false,
          timer: null,
          done: false,
        } satisfies PrimeAttempt);

      if (fresh) {
        // A pane that just bound is new interest: the count of what this connection
        // has been asked starts over with it. A recovery signal does not, which is
        // what keeps repeated drops of one link bounded.
        attempt.cycles = 0;
        attempt.answered = false;
      }

      // The bound. One connection identity may start this many budgets, however it
      // learns that it should: a runtime that keeps dropping cannot keep re-arming.
      if (attempt.cycles >= MAX_PRIME_CYCLES) return;

      attempt.cycles += 1;
      attempt.done = false;
      attempt.sent = 0;

      pending.set(key, attempt);
      send(attempt);
    },
    closeAgent(agentId, closed) {
      for (const attempt of pending.values()) {
        if (attempt.agentId !== agentId) continue;

        // The link is gone, so a request that is still in the air has no answer
        // coming and a retry would be aimed at a socket nobody holds.
        attempt.done = true;

        if (attempt.timer !== null) {
          timers.clearTimeout(attempt.timer);
          attempt.timer = null;
        }

        // The engine is not answering this connection any more, whatever it said
        // before, so a later request is worth making again.
        attempt.answered = false;

        if (closed?.requested === true) attempt.cycles = MAX_PRIME_CYCLES;

        // The key stays either way: it is what remembers how many budgets this
        // agent has spent on this connection.
      }
    },
    reset(next) {
      for (const attempt of pending.values()) {
        attempt.done = true;

        if (attempt.timer !== null) timers.clearTimeout(attempt.timer);
      }

      pending.clear();
      round = next;
    },
    dispose() {
      if (disposed) return;

      disposed = true;

      for (const attempt of pending.values()) {
        if (attempt.timer !== null) timers.clearTimeout(attempt.timer);
      }

      pending.clear();
    },
  };
}

/** @param error a thrown value @returns one line for the log */
function describeFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
