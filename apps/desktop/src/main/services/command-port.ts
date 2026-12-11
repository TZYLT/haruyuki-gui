/**
 * The two adapters between the shell's own vocabulary and the command layer's.
 *
 * The command layer owns the envelope and the runtime carrier, while the usage
 * port speaks the engine client's request/result shapes. Renaming a request and
 * classifying an answer is all that separates them, and both live here so the
 * assembly that wires them stays a sequence of calls.
 *
 * The turn-end predicate is here too: an aggregate is a ledger roll-up, so the
 * first frame that can have moved its numbers is the moment the assembly
 * refreshes, and that question is answered by one comparison.
 */

import type {
  CommandCall,
  CommandReply,
  CommandRequest,
  CommandResult,
  MergerChange,
} from "@haruyuki/core";

/**
 * Turn one client request into the command layer's call.
 *
 * The command layer owns the envelope and the runtime carrier; this adapter only
 * renames the two fields. A request that already carries a runtime keeps it, and
 * a device-wide one stays unscoped rather than being given an empty pair. It is
 * the same rename the settings port performs, kept here because the usage read
 * is the assembly's own dependency and the settings port's copy is private to it.
 *
 * @param request the client-level request
 * @returns the command-layer call
 */
export function callOf(request: CommandRequest): CommandCall {
  return {
    capability: request.capability,
    body: request.body as Record<string, unknown>,
    ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
  };
}

/**
 * Classify one command answer for the usage port.
 *
 * The port speaks the engine client's error vocabulary, while the dispatcher
 * answers with its own three arms. Every dispatcher refusal is a request the
 * engine or the command layer refused, so `REJECTED` is the honest class; the
 * detail carries the distinction for a reader without inventing a code. This is
 * the same reading the settings port makes, for the same reason.
 *
 * @param reply the command's answer
 * @returns the channel-shaped result the usage reader consumes
 */
export function resultOf(reply: CommandReply): CommandResult {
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
 * Whether one merged change closes a turn.
 *
 * The aggregate is a ledger roll-up, so a turn ending is the first moment its
 * numbers can have moved. `message.complete` is not the edge: a turn that ran a
 * tool keeps going after its last message, and the engine still owes the ledger
 * the tool's usage.
 *
 * @param change one merged change
 * @returns whether a turn ended
 */
export function isTurnEnd(change: MergerChange): boolean {
  return change.kind === "turn.finished" || change.kind === "turn.stopped";
}
