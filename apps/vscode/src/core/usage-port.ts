/**
 * The usage aggregate's command port for the core child.
 *
 * The session store owns the reading, and it asks through the engine client's
 * port rather than through a second copy of the request: the capability name,
 * the body and the budget are the client's, and a shell that spelled them itself
 * would be a second place the wire is defined. What is left here is the
 * translation between the client's envelope and the command service the child
 * already owns -- the same two adapters the desktop's main process keeps beside
 * its store, for the same reason.
 *
 * The service is late-bound: the store is built once per child process and
 * outlives every engine, so this port resolves the current service when the
 * client sends rather than capturing one that may have been replaced.
 */

import type {
  CommandCall,
  CommandReply,
  CommandRequest,
  CommandResult,
  UsageAggregatePorts,
} from "@haruyuki/core";

/**
 * One engine-client request as a command call.
 *
 * @param request the client's request
 * @returns the call the command service dispatches
 */
function callOf(request: CommandRequest): CommandCall {
  return {
    capability: request.capability,
    body: request.body as Record<string, unknown>,
    ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
  };
}

/**
 * Classify one command answer for the engine client.
 *
 * The port speaks the client's error vocabulary while the dispatcher answers
 * with its own three arms. Every dispatcher refusal is a request the engine or
 * the command layer refused, so `REJECTED` is the honest class; the detail
 * carries the distinction for a reader without inventing a code. This is the
 * same reading the desktop's usage port makes.
 *
 * @param reply the command's answer
 * @returns the channel-shaped result the client consumes
 */
function resultOf(reply: CommandReply): CommandResult {
  if (reply.ok) {
    return reply.completion === "accepted"
      ? { ok: true, data: undefined, raw: undefined }
      : { ok: true, data: reply.data, raw: reply.data };
  }

  return {
    ok: false,
    error: {
      code: reply.code === "NOT_CONNECTED" ? "NOT_CONNECTED" : "REJECTED",
      detail: reply.detail ?? `the command was refused (${reply.code})`,
      ...(reply.engineText === undefined || reply.engineText === null
        ? {}
        : { engineText: reply.engineText }),
    },
  };
}

/**
 * Build the usage port over a late-bound command service.
 *
 * @param invoke the current service's invoke, or `null` before one exists
 * @returns the port the session store's reader sends through
 */
export function createUsagePort(
  invoke: () => ((call: CommandCall) => Promise<CommandReply>) | null,
): UsageAggregatePorts {
  return {
    send: async (request: CommandRequest): Promise<CommandResult> => {
      const call = invoke();

      if (call === null) {
        return {
          ok: false,
          error: {
            code: "NOT_CONNECTED",
            detail: "the engine is not connected",
          },
        };
      }

      try {
        return resultOf(await call(callOf(request)));
      } catch {
        // A command path that throws is a lifecycle bug, not a reply; it still
        // must not become an unhandled rejection in whichever page asked.
        return {
          ok: false,
          error: {
            code: "REJECTED",
            detail: "the command path threw instead of answering",
          },
        };
      }
    },
  };
}
