/**
 * The extension host's mod command route: page words in, one pipe ask out.
 *
 * Why this module is the host half and not another dispatcher
 *   `./panel-mod-command-dispatch.ts` owns the panel channel's decision half --
 *   path grammar, the current declaration, the reply vocabulary -- and it takes
 *   the catalog and the run as ports. In this shell both facts live in the core
 *   child: the device frames are folded there, the catalog is created there and
 *   the only process holding a socket is that one. This module is therefore the
 *   concrete port: it turns one read or run into the mod command family the two
 *   processes already share, and back.
 *
 * Why the reserved names are refused here as well as in the child
 *   The catalog's `blocked` list only names a collision when the child's store
 *   was composed with the command surface's reserved table. The host is the
 *   process that owns that table today, so it refuses the collision before the
 *   ask leaves: a name the application already owns was never a mod command,
 *   whatever a runtime declared, and the reader gets a sentence instead of a
 *   round trip that could only end in the same refusal. The child's own gates
 *   still run, so nothing here replaces them -- it removes an ask that cannot
 *   become a run.
 *
 * Why a pipe failure is a refusal and not a rejection
 *   A closed child, a timeout or an unreadable answer all mean "this ask got no
 *   answer". The shared outcome has one arm for that -- refused with the pipe's
 *   code -- and a rejection would have to be caught by the dispatcher, which
 *   would then invent a second vocabulary for the same fact. The reason travels
 *   in the outcome's detail so the page can show why nothing ran.
 *
 * What this module deliberately does not do
 *   It reads no catalog of its own, mints no request id, retries nothing and
 *   holds no timer: the child owns the run and the pipe's own request lifecycle.
 *   It does not confirm, pick or focus anything either; the panel channel above
 *   it owns what the page sees.
 */

import { randomUUID } from "node:crypto";

import type { CommandReply, ModCommandDeclaration, ModCommandOutcome } from "@haruyuki/core";
import { isReservedConversationCommandName } from "@haruyuki/ui/commands/catalog";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { CoreHost } from "./core-host.js";
import type { ModCommandAsk } from "./core-host-mod-commands.js";
import type { ModCommandReply } from "../core/mod-command-messages.js";
import {
  createPanelModCommandDispatch,
  type PanelModCommandDispatch,
  type PanelModCommandReadout,
  type PanelModCommandRunRequest,
} from "./panel-mod-command-dispatch.js";

/** One pipe ask: the child's own port, narrowed to what this route needs. */
export type ModCommandPort = (ask: ModCommandAsk) => Promise<ModCommandReply>;

/**
 * Wrap the host's optional transport as a port that always answers.
 *
 * A `CoreHost` built without the mod transport is a shell with no route; the
 * refusal says so in the family's own vocabulary instead of leaving the page on
 * a wait. That is the same direction every other missing seam in this host takes.
 *
 * @param core the child, whose transport may be absent
 * @returns the port the dispatcher takes
 */
export function createCoreModCommandAsk(core: Pick<CoreHost, "modCommand">): ModCommandPort {
  return (ask: ModCommandAsk): Promise<ModCommandReply> => {
    const transport = core.modCommand;

    if (transport === undefined) {
      return Promise.resolve({
        kind: "mod.command.reply",
        callId: ask.callId,
        op: ask.op,
        ok: false,
        reason: "this build has no mod command transport to the core child",
      });
    }

    return transport.call(core, ask);
  };
}

/** The instruction a reserved-name refusal carries; one sentence, no wire fact. */
const RESERVED_NAME_DETAIL =
  "the command surface already owns this name, so the runtime's declaration is not offered or run.";

/**
 * The pipe failures that prove the ask never left this process.
 *
 * Only two do: a closed pipe at send time, and a host with no transport at all.
 * Every other failure -- a budget running out, a child that exited while the
 * request was out, a reply this side could not read -- leaves the effect unknown:
 * the ask may have reached the engine, and turning that into a refusal would
 * claim nothing ran, which is exactly the claim a reader would act on.
 */
const NOT_SENT_REASONS: ReadonlySet<string> = new Set([
  "the core child pipe is closed",
  "the core child is not running",
  "this build has no mod command transport to the core child",
]);

/** The instruction a pipe refusal carries when the child stated its own reason. */
function pipeRefusal(commandId: string, reason: string): ModCommandOutcome {
  return {
    state: "refused",
    code: "CHANNEL_UNAVAILABLE",
    detail: reason,
    commandId,
    sent: false,
  };
}

/**
 * The instruction an ambiguous pipe failure carries.
 *
 * `sent: true` is honest rather than optimistic: the only facts this side holds
 * are that the ask was written (or the write was attempted) and no attributed
 * answer came back, so the input is kept and nothing is re-sent.
 *
 * @param commandId the command the ask named
 * @param reason the pipe's own sentence
 * @returns the unknown arm
 */
function pipeUnknown(commandId: string, reason: string): ModCommandOutcome {
  return {
    state: "unknown",
    code: "NO_RECEIPT",
    detail: reason,
    commandId,
    sent: true,
  };
}

/**
 * Build the child port the panel dispatch reads and runs through.
 *
 * @param ask the child's pipe ask
 * @param log diagnostic sink: codes and ids, never argument text
 * @returns the port the dispatcher takes
 */
export function createCoreModCommandSource(
  ask: ModCommandPort,
  log: (code: string, detail?: Record<string, unknown>) => void,
): {
  read(scope: PanelCommandScope): Promise<PanelModCommandReadout>;
  run(request: PanelModCommandRunRequest): Promise<ModCommandOutcome>;
} {
  return {
    async read(scope: PanelCommandScope): Promise<PanelModCommandReadout> {
      const reply = await ask({
        callId: `mod-read-${randomUUID()}`,
        op: "read",
        target: { agentId: scope.agentId, conversationId: scope.conversationId },
      });

      if (reply.op !== "read" || reply.ok !== true) {
        log("MOD_COMMAND_READ_REFUSED", {
          ...(reply.ok ? {} : { reason: reply.reason }),
        });

        return { kind: "unreadable" };
      }

      return reply.reading;
    },

    async run(request: PanelModCommandRunRequest): Promise<ModCommandOutcome> {
      const declaration: ModCommandDeclaration = request.expected;

      // The reader typed a word the command surface already owns. Nothing was
      // sent, so the outcome may claim that with `sent: false`.
      if (isReservedConversationCommandName(declaration.id)) {
        log("MOD_COMMAND_RESERVED_NAME", { command: declaration.id });

        return {
          state: "refused",
          code: "BLOCKED_NAME",
          detail: RESERVED_NAME_DETAIL,
          commandId: declaration.id,
          sent: false,
        };
      }

      const reply = await ask({
        callId: `mod-run-${randomUUID()}`,
        op: "run",
        target: {
          agentId: request.target.agentId,
          conversationId: request.target.conversationId,
        },
        connection: request.target.connection,
        declaration,
        args: request.args,
      });

      if (reply.op !== "run" || reply.ok !== true) {
        const reason = reply.ok ? "the child answered with the wrong operation" : reply.reason;

        log("MOD_COMMAND_RUN_REFUSED", { command: declaration.id, reason });

        // A closed pipe at send time is a refusal: nothing left. A budget or a
        // child that died mid-request is unknown: the ask may have reached the
        // engine, and only the unknown arm keeps that honest.
        return NOT_SENT_REASONS.has(reason)
          ? pipeRefusal(declaration.id, reason)
          : pipeUnknown(declaration.id, reason);
      }

      return reply.outcome;
    },
  };
}

/**
 * Join the shell's existing command chain with the mod channel.
 *
 * The mod paths are a prefix the chain does not carry, so the order is fixed
 * rather than a vote: a path the mod channel owns goes there, and everything else
 * -- including a mod path with a malformed id -- keeps the chain it had. That is
 * what makes the join add a route instead of replacing one.
 *
 * @param base the chain the composition root already built
 * @param mod the mod channel
 * @returns the dispatcher the panel link's command family calls
 */
export function withModCommands(
  base: PanelCommandDispatch,
  mod: PanelModCommandDispatch,
): PanelCommandDispatch {
  return {
    run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      return mod.handles(path) ? mod.run(scope, path, args) : base.run(scope, path, args);
    },
  };
}

/** What one activation owns. */
export interface PanelModCommandWiring {
  /** The mod dispatcher, for a caller that wants its declared-run verb. */
  readonly dispatch: PanelModCommandDispatch;
  /** Join an existing command chain with this dispatcher's paths. */
  join(base: PanelCommandDispatch): PanelCommandDispatch;
}

/**
 * Build the mod command route over the running child.
 *
 * @param ask the child's pipe ask
 * @param log diagnostic sink: codes and ids only
 * @returns the dispatcher and the join helper
 */
export function createPanelModCommandWiring(
  ask: ModCommandPort,
  log: (code: string, detail?: Record<string, unknown>) => void,
): PanelModCommandWiring {
  const dispatch = createPanelModCommandDispatch({
    source: createCoreModCommandSource(ask, log),
    log,
  });

  return {
    dispatch,
    join: (base: PanelCommandDispatch): PanelCommandDispatch => withModCommands(base, dispatch),
  };
}
