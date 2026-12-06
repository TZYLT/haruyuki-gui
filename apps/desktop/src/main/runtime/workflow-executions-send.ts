/**
 * The desktop's sender for the shared workflow-execution read.
 *
 * ## Why this module exists
 *
 * The shared read in `packages/core` owns the capability, the request shape and
 * the decoding of the answer; it sends through a port that answers the engine
 * client's own result. The desktop's command client answers the *command
 * layer's* reply instead -- three completion arms and a wider failure code set --
 * so something has to turn one into the other. This module is that seam, and it
 * is the only file the desktop adds to the path.
 *
 * ## Why the capability name is not written here
 *
 * The shared read builds the request, so its capability arrives in
 * `request.capability`; this sender only forwards it. A capability literal in a
 * shell module is the wiring smell the capability gate refuses, and forwarding
 * the name the data plane chose also means a capability change is a core change
 * rather than a second edit here.
 *
 * ## What a failure keeps
 *
 * The command layer's five codes are classified into the engine client's seven,
 * keeping the layer's own sentence as `detail` and the engine's words beside it.
 * An `accepted` completion where the read owed a correlated answer is a contract
 * violation rather than a result: nothing arrived that the decoder could read, so
 * it is reported as `MALFORMED_RESPONSE` instead of being decoded.
 */

import type {
  CommandCall,
  CommandReply,
  CommandRequest,
  CommandResult,
  EngineClientError,
} from "@haruyuki/core";

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Classify one failed command reply for the shared read's port.
 *
 * @param reply the failed command reply
 * @returns the engine-client failure the read sees
 */
function engineFailureOf(reply: Extract<CommandReply, { readonly ok: false }>): EngineClientError {
  const engineText = reply.engineText;

  const withText = (code: EngineClientError["code"], detail: string): EngineClientError => ({
    code,
    detail,
    ...(engineText === undefined ? {} : { engineText }),
  });

  switch (reply.code) {
    case "COMMAND_CHANNEL_UNAVAILABLE":
      return withText("NOT_CONNECTED", reply.detail ?? "the command channel has no engine");
    case "COMMAND_UNKNOWN_CAPABILITY":
      return withText(
        "UNKNOWN_COMMAND",
        reply.detail ?? "the command layer does not know the workflow run list",
      );
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return withText(
        "REJECTED",
        reply.detail ?? "the command layer refused the workflow run list",
      );
    default:
      // Every remaining code is an engine client code: the command layer carries
      // those unchanged, so the read's classification sees the real one.
      return withText(
        reply.code,
        reply.detail ?? "the command layer refused the workflow run list",
      );
  }
}

/**
 * Build the shared read's sender over the shell's command invoker.
 *
 * One attempt, no retry: a read that timed out is a question the engine did not
 * answer, and asking it again would be a second read the caller did not request.
 *
 * @param invoke the command route to the engine
 * @returns the port the shared read sends through
 */
export function createWorkflowExecutionsSend(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): (request: CommandRequest) => Promise<CommandResult> {
  return async (request) => {
    const call: CommandCall = {
      capability: request.capability,
      // The capability's input is empty, and a body is still required: the
      // command layer reads a plain object, not `undefined`.
      body: isRecord(request.body) ? request.body : {},
      ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
    };

    let reply: CommandReply;

    try {
      reply = await invoke(call);
    } catch {
      return {
        ok: false,
        error: {
          code: "SEND_FAILED",
          detail: "the command path threw instead of answering",
        },
      };
    }

    if (reply.ok) {
      return reply.completion === "answered"
        ? { ok: true, data: reply.data, raw: reply.data }
        : {
            ok: false,
            error: {
              code: "MALFORMED_RESPONSE",
              detail: "the workflow read reported acceptance where an answer was owed",
            },
          };
    }

    return { ok: false, error: engineFailureOf(reply) };
  };
}
