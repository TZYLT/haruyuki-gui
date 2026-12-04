/**
 * One runtime-declared mod command, bound to the connection that can run it.
 *
 * Why this module exists beside the shared actions
 *   The mod command actions already own every decision: the declaration must be
 *   current for the pair, its description and usage must still match what the
 *   page drew, a reserved name is refused, one request may be in flight per
 *   target, and the engine must advertise request-correlated answers before a
 *   byte moves. What they do not own is *the connection*: they take a `send`
 *   port and trust the shell to put the request on the channel the declaration
 *   was stated on. A shell that resolved the channel once, at composition time,
 *   would hold a dead socket across a reconnect; a shell that resolved it by
 *   agent id alone could hand the request to a link the runtime built after the
 *   declaration ended. Both mistakes look like success in the code and like a
 *   hang in the product.
 *
 *   This module is that missing half, and only that half. It builds the shared
 *   actions over a send that resolves the agent's channel at the moment of the
 *   send, fences the request against the catalog's connection counter before and
 *   after the write, and exposes the narrow surface a shell route needs. The
 *   decisions stay in the shared actions: nothing here re-checks a declaration,
 *   a reserved name or the capability flag, and a test can prove that by
 *   watching which refusals arrive without a send.
 *
 * What "exact" means on the wire
 *   The request is the one the shared actions built: capability `slash.exec`,
 *   the command id and trimmed arguments as the body, the target's two ids as
 *   the runtime scope, and the request id they minted. This module never mints a
 *   second id, never rewrites the body and never sends on the control channel:
 *   a mod command without an agent is not addressable at all, so that case is a
 *   refusal rather than a device-wide call.
 *
 * Why the connection counter is read twice
 *   Once immediately before the channel is resolved and once immediately after
 *   the answer. The first read tells the request which connection it is leaving
 *   on; if the counter moved while the channel was being resolved, the channel
 *   may already belong to the next link and the request is refused instead of
 *   being reported as the old target's. The second read is the answer's
 *   provenance: bytes that arrived after the link ended describe a target that
 *   no longer exists, so they are answered as an unknown outcome and never as a
 *   completed command. The shared actions perform their own post-send check; the
 *   two agree by construction because both read the same counter.
 *
 * Why withdrawal is an epoch rather than a deletion
 *   A link can end while the engine is still working on the request. The store
 *   withdraws that agent's declarations synchronously, and the answer, when it
 *   arrives, is still true about the old link -- it is just no longer an answer
 *   about the conversation the reader is looking at. Marking the agent's epoch
 *   on withdrawal lets the pending run resolve as unknown instead of completed,
 *   without inventing a second flight table or cancelling a `send` that is
 *   already on the wire. Nothing is replayed onto the new link.
 *
 * What this module deliberately does not do
 *   It opens no socket, holds no timer, retries nothing and queues nothing. It
 *   reads the catalog and the engine facts through the ports it was given, so a
 *   shell composes it once for the lifetime of its engine and a test drives it
 *   without one.
 */

import type { CommandRequest, CommandResult } from "../engine/client/types.js";
import {
  createModCommandActions,
  type ModCommandActions,
  type ModCommandDeclaration,
  type ModCommandEngineFacts,
  type ModCommandOutcome,
  type ModCommandTarget,
} from "../conversation/mod-command-actions.js";
import type { ModCatalog, ModCatalogSnapshot, ModTarget } from "../session/mod-commands.js";
import type { CommandSendChannel } from "./dispatch.js";

/**
 * One target's declaration reading, in the catalog's own three states.
 *
 * The three are kept apart because a surface draws them differently: a
 * {@link ModCatalogSnapshot} with an empty `commands` list is the runtime
 * stating it has none, `none` is a connection that has not stated anything yet,
 * and `unreadable` is a catalog that failed. Reporting the last two as "no
 * commands" is the mistake the shared actions already refuse to make.
 */
export type ModCommandReadout =
  | { readonly kind: "snapshot"; readonly snapshot: ModCatalogSnapshot }
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" };

/** What one composition needs from its shell. */
export interface ModCommandChannelOptions {
  /** The session's mod catalog: declarations plus the live connection counter. */
  readonly catalog: ModCatalog;
  /** The live engine facts: readiness and the handshake answer, read per run. */
  readonly engine: ModCommandEngineFacts;
  /**
   * Resolve the *current* channel for one agent, at send time.
   *
   * Returns `undefined` rather than throwing when this agent has no live
   * channel: "not connected yet" and "the link closed" are normal states of a
   * pool, and a run answered with a refusal is better than a thrown promise the
   * caller would have to catch around every command.
   */
  readonly getChannel: (agentId: string) => CommandSendChannel | undefined;
  /** Optional request-id source; the shared actions' default is used when absent. */
  readonly mintRequestId?: () => string;
  /** Diagnostic sink: codes and command ids, never argument text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * The narrow surface a shell route needs from a mod command channel.
 *
 * Reading, running and withdrawing are separate on purpose: a route that lists
 * declarations never sends, a route that runs one always re-reads first, and a
 * lifecycle hook that withdraws an agent's link never needs the catalog's write
 * half. Nothing here exposes the shared actions themselves, so a caller cannot
 * reach around the connection fence.
 */
export interface ModCommandChannel {
  /** The connection generation this channel currently acts on. */
  readonly connection: number;

  /**
   * Read one target's declaration.
   *
   * @param target the agent and conversation to read
   * @returns the snapshot, "not stated yet", or "unreadable"
   */
  read(target: ModTarget): ModCommandReadout;

  /**
   * Run one declared command on the connection it was declared on.
   *
   * @param target the agent, conversation and connection generation the caller read
   * @param expected the declaration the caller drew
   * @param args the argument text after the command word, or absent
   * @returns the settled outcome, a refusal, or the unknown arm
   */
  run(
    target: ModCommandTarget,
    expected: ModCommandDeclaration,
    args?: string,
  ): Promise<ModCommandOutcome>;

  /**
   * The request id in flight for one target, or `null` when none is.
   *
   * @param target the agent and conversation to ask about
   * @returns the id this channel is still waiting for
   */
  pending(target: ModTarget): string | null;

  /**
   * Withdraw one agent's link.
   *
   * Runs already in flight for that agent resolve as unknown rather than as that
   * target's completed outcome, and nothing is re-sent. The catalog's own
   * withdrawal is the store's; this only fences the answers this channel is
   * waiting for.
   *
   * @param agentId the agent whose link ended
   * @returns whether any run was in flight for that agent
   */
  withdraw(agentId: string): boolean;
}

/** @param value any value @returns whether it is a non-negative integer */
function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * The target key the channel's own in-flight bookkeeping uses.
 *
 * @param agentId the agent id
 * @param conversationId the conversation id
 * @returns one opaque key
 */
function keyOf(agentId: string, conversationId: string): string {
  return `${agentId}\u0000${conversationId}`;
}

/**
 * The classified failure for "there is no live channel to write on".
 *
 * @param detail the English sentence for a log
 * @returns the channel-result failure arm the shared actions classify
 */
function notConnected(detail: string): CommandResult {
  return { ok: false, error: { code: "NOT_CONNECTED", detail } };
}

/**
 * The outcome a withdrawn agent's pending run is answered with.
 *
 * An unknown outcome is the honest one: the request may have run, and nothing
 * this side can read proves whether it did. `RECONNECTED` is the code the shared
 * actions already use for "the answer belongs to a link that is gone", so a page
 * that switches over the code does not need a second branch for this module.
 *
 * @param outcome the outcome the shared actions produced
 * @returns the withdrawn answer
 */
function withdrawnOutcome(outcome: ModCommandOutcome): ModCommandOutcome {
  if (outcome.state === "refused") {
    // A refusal claims no effect, so withdrawing the link cannot make it less
    // true: the reader still needs the reason it was refused for.
    return outcome;
  }

  return {
    state: "unknown",
    code: "RECONNECTED",
    detail:
      "the connection that declared this mod command ended while the request was in flight; the answer is not reported as the current target's outcome and is not replayed.",
    commandId: outcome.commandId,
    sent: true,
    ...(outcome.requestId === undefined ? {} : { requestId: outcome.requestId }),
  };
}

/**
 * Build the channel over one shell's ports.
 *
 * @param options the catalog, the engine facts and the channel lookup
 * @returns the narrow surface a shell route calls
 */
export function createModCommandChannel(options: ModCommandChannelOptions): ModCommandChannel {
  const log = options.log ?? ((): void => undefined);

  /** The connection generation, or `null` when the catalog cannot state one. */
  const connectionOf = (): number | null => {
    try {
      const value: unknown = options.catalog.connection;

      return isGeneration(value) ? value : null;
    } catch {
      return null;
    }
  };

  /**
   * The send the shared actions receive.
   *
   * It is the only place the connection is decided. The request is forwarded
   * unchanged -- the shared actions own its capability, body and request id --
   * and only the channel it travels on is resolved here.
   *
   * @param request the exact request the shared actions built
   * @returns the channel's result, classified the way the engine client does
   */
  const send = async (request: CommandRequest): Promise<CommandResult> => {
    const agentId = request.runtime?.agent_id ?? null;

    if (typeof agentId !== "string" || agentId === "") {
      // A mod command is a runtime-scoped fact; there is no device-wide channel
      // to fall back to, and sending on the control connection would address a
      // process that never declared the command.
      return notConnected(
        "a mod command names no agent, so there is no runtime connection to send it on.",
      );
    }

    const sentOn = connectionOf();

    if (sentOn === null) {
      return notConnected(
        "the connection generation could not be read, so the channel this request belongs to cannot be proven.",
      );
    }

    let channel: CommandSendChannel | undefined;

    try {
      channel = options.getChannel(agentId);
    } catch {
      // A throwing lookup is a wiring fault, and the safe direction is a refusal
      // the shared actions classify instead of a rejection the caller must catch.
      return notConnected(
        "the channel lookup failed, so no live connection could be proven for this request.",
      );
    }

    if (channel === undefined) {
      return notConnected(
        "no live channel is available for the agent this command was declared on.",
      );
    }

    if (connectionOf() !== sentOn) {
      // The pool may already belong to the next link. A request written onto it
      // would be reported as the old target's answer, which is exactly the
      // attribution this fence exists to refuse.
      log("MOD_COMMAND_CONNECTION_FENCE", { agentId, stage: "resolve" });

      return notConnected(
        "the connection moved while this request's channel was being resolved, so nothing was sent.",
      );
    }

    const result = await channel.send(request);

    if (connectionOf() !== sentOn) {
      log("MOD_COMMAND_CONNECTION_FENCE", { agentId, stage: "settle" });

      // The bytes belong to a link that has ended. Reporting them as this
      // target's answer would revive a declaration the boundary withdrew.
      return notConnected(
        "the connection moved while the request was in flight, so its answer belongs to a link that no longer exists.",
      );
    }

    return result;
  };

  const actions: ModCommandActions = createModCommandActions({
    catalog: options.catalog,
    engine: options.engine,
    send,
    ...(options.mintRequestId === undefined ? {} : { mintRequestId: options.mintRequestId }),
  });

  /** Withdrawal epochs, by agent. A link that ends bumps its agent's number. */
  const epochs = new Map<string, number>();

  /** Target keys currently waiting for an answer, so withdrawal can answer. */
  const running = new Set<string>();

  /** @param agentId the agent to read @returns its current withdrawal epoch */
  const epochOf = (agentId: string): number => epochs.get(agentId) ?? 0;

  return {
    get connection(): number {
      return connectionOf() ?? 0;
    },

    read(target: ModTarget): ModCommandReadout {
      try {
        const snapshot = options.catalog.snapshotOf(target.agentId, target.conversationId);

        return snapshot === null ? { kind: "none" } : { kind: "snapshot", snapshot };
      } catch {
        // A catalog that failed proves nothing about the target; reporting it as
        // "nothing declared" would make a wiring fault look like an empty mod set.
        return { kind: "unreadable" };
      }
    },

    async run(
      target: ModCommandTarget,
      expected: ModCommandDeclaration,
      args?: string,
    ): Promise<ModCommandOutcome> {
      const key = keyOf(target.agentId, target.conversationId);
      const epoch = epochOf(target.agentId);

      running.add(key);

      try {
        const outcome = await actions.run(target, expected, args);

        if (epochOf(target.agentId) !== epoch) {
          log("MOD_COMMAND_WITHDRAWN_IN_FLIGHT", { command: expected.id });

          return withdrawnOutcome(outcome);
        }

        return outcome;
      } finally {
        running.delete(key);
      }
    },

    pending(target: ModTarget): string | null {
      return actions.pending(target);
    },

    withdraw(agentId: string): boolean {
      const moved = [...running].some((key) => key.startsWith(`${agentId}\u0000`));

      epochs.set(agentId, epochOf(agentId) + 1);

      return moved;
    },
  };
}
