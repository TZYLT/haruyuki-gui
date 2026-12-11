/**
 * The command-shaped sender the context page's routes share.
 *
 * ## Why one adapter
 *
 * The core readers this shell mounts (plan usage, the memory store) speak the
 * engine client's request/result pair, while the extension host's command route
 * speaks the command layer's call/reply pair. Renaming a request and classifying
 * an answer is all that separates them, and both the quota route and the memory
 * statistics route would otherwise spell that rename twice.
 *
 * ## Why a dispatcher refusal is `REJECTED`
 *
 * `answered` and `accepted` say different things, and the difference is
 * load-bearing: `accepted` means the command was written to the channel and
 * nothing more, so a silent capability cannot prove a reading. This adapter
 * therefore reports an acceptance without a payload, and the reader above it
 * answers "unreadable" rather than inventing data. Every other refusal is a
 * request the engine or the command layer refused, which is what `REJECTED`
 * says; the child's own sentence travels beside the code for the reader to show.
 */

import type { CommandCall, CommandReply, CommandRequest, CommandResult } from "@haruyuki/core";

/**
 * Turn one client request into the command call the child takes.
 *
 * Only the two field names differ; the body is forwarded verbatim, and a request
 * with no scope stays unscoped rather than being given an empty pair.
 *
 * @param request the client-level request
 * @returns the command-layer call
 */
export function commandCallOf(request: CommandRequest): CommandCall {
  return {
    capability: request.capability,
    body: request.body as Record<string, unknown>,
    ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
  };
}

/**
 * Classify one child answer for the client-shaped sender.
 *
 * @param reply the child's answer
 * @returns the channel-shaped result the reader consumes
 */
export function commandResultOf(reply: CommandReply): CommandResult {
  if (reply.ok) {
    return reply.completion === "answered"
      ? { ok: true, data: reply.data, raw: reply.data }
      : { ok: true, data: undefined, raw: undefined };
  }

  return {
    ok: false,
    error: {
      code: reply.code === "NOT_CONNECTED" ? "NOT_CONNECTED" : "REJECTED",
      detail: reply.detail ?? `the command was refused (${reply.code})`,
      ...(reply.engineText === undefined ? {} : { engineText: reply.engineText }),
    },
  };
}
