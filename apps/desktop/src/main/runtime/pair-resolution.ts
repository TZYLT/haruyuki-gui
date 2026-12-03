/**
 * Asking a freshly published engine which conversation it shows.
 *
 * Why the answer is asked more than once
 *   The command service connects to a newly published host asynchronously and
 *   refuses calls made before the connection opens. The pair resolution runs once
 *   per ready transition, so a refusal during the dial would otherwise be
 *   reported as "this engine lists no conversation" for the rest of the session.
 *   Only the codes that mean "no connection yet" are retried: an answered reply,
 *   including an empty agent list, is the engine's final answer and settles at
 *   once. Six attempts 120 ms apart cover a local dial with room to spare, and an
 *   engine with no agent settles as soon as its first answered reply arrives, so
 *   the ready status is never held back for the full budget on that path.
 *
 * Why the generation is stamped
 *   A restarted or failed runtime bumps the generation, and an answer asked for
 *   an engine that is gone must not be published as the current one. Every retry
 *   compares the generation it began under with the one the caller serves now, so
 *   a transition that no longer owns the status stops asking instead of landing
 *   a stale pair.
 */

import type { CommandErrorCode } from "@haruyuki/core";

import type { RuntimeConversation } from "../../shared/runtime.js";
import { resolveShellConversation, type ConversationCommandInvoker } from "./conversation.js";

/** How long the resolution keeps asking while the command channel dials. */
const CHANNEL_ATTEMPTS = 6;

/** Pause between two attempts, in milliseconds. */
const CHANNEL_RETRY_MS = 120;

/**
 * The codes a call gets while the command path has no open connection.
 *
 * `COMMAND_CHANNEL_UNAVAILABLE` is the command layer's answer for a pool that does
 * not exist (or was closed); `NOT_CONNECTED` is the channel's for a socket that has
 * not finished dialling, or that dropped. Neither is the engine answering the
 * question, so the resolution treats both as "ask again".
 *
 * @param code the reply's failure code
 * @returns whether the call failed for want of a connection
 */
function isDiallingCode(code: CommandErrorCode): boolean {
  return code === "COMMAND_CHANNEL_UNAVAILABLE" || code === "NOT_CONNECTED";
}

/**
 * Resolve the pair the engine shows, asking again while the channel dials.
 *
 * @param invoke the command path
 * @param generation the ready transition this answer belongs to
 * @param currentGeneration the transition this process is serving now
 * @returns the pair, or `null` once the attempts are spent or a later readiness
 *   owns the status
 */
export async function resolveConversationWhileDialling(
  invoke: ConversationCommandInvoker,
  generation: number,
  currentGeneration: () => number,
): Promise<RuntimeConversation | null> {
  /** The command path, retrying while the command channel reports no connection. */
  const retrying: ConversationCommandInvoker = async (call) => {
    for (let attempt = 1; ; attempt += 1) {
      const reply = await invoke(call);

      if (
        reply.ok ||
        !isDiallingCode(reply.code) ||
        attempt >= CHANNEL_ATTEMPTS ||
        generation !== currentGeneration()
      ) {
        return reply;
      }

      await new Promise<void>((resolve) => setTimeout(resolve, CHANNEL_RETRY_MS));
    }
  };

  return resolveShellConversation(retrying);
}
