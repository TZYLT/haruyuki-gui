/**
 * The pair a `conversation.switch` answer bound.
 *
 * Why the mapping is here
 *   The engine's `runtime_start` answer has one shape, and both shells read the
 *   same three facts out of it: the nested `runtime` scope (the authority for
 *   both ids), the caller's already-known agent as the fallback, and the
 *   `created.agent` flag that says this call is what built the agent. A second
 *   copy in a shell would drift from the frame's shape silently, and the two
 *   shells would then disagree about which runtime is bound.
 *
 * Why the nested scope is the authority
 *   The recorded engine answers with the ids under `runtime`; the top level
 *   carries no agent id of its own. `agent_id` there is the only field naming
 *   the agent a created runtime belongs to, so a reply without it falls back to
 *   the caller's known agent -- the bind-only case, where the caller supplied the
 *   id. A reply with neither leaves the pair unnamed, and that is a failure
 *   rather than a guessed id: sending into a conversation the engine did not
 *   confirm is exactly what the runtime exists to prevent.
 *
 * Why an absent `created` flag is not read as `false`-by-default
 *   It is a build that did not report, and claiming a creation it did not state
 *   would make a status line lie about what the engine now holds. The flag is
 *   read positively: only `created.agent === true` reports a creation.
 */

import type { CommandErrorCode, CommandReply } from "../command/types.js";

/**
 * One agent and its conversation, in the engine's own ids.
 *
 * Structural, so a shell can keep its own name for the same shape (a runtime
 * conversation, a panel conversation) without a nominal wrapper.
 */
export interface ConversationPair {
  /** The engine's id for the agent whose conversation is shown. */
  readonly agentId: string;
  /** The engine's id for that agent's conversation. */
  readonly conversationId: string;
}

/**
 * How one bind attempt ended.
 *
 * The failure arm carries the engine's sentence next to the code because a page
 * has to be able to show why it could not send, and only the engine knows.
 */
export type RuntimeStartResult =
  | {
      readonly ok: true;
      /** The pair the engine bound, which for a fresh home names a new agent. */
      readonly pair: ConversationPair;
      /** Whether this call is what created the agent. */
      readonly createdAgent: boolean;
    }
  | {
      readonly ok: false;
      readonly code: CommandErrorCode;
      /** The engine's own words, or `null` when it said nothing. */
      readonly engineText: string | null;
      /** This side's one-line account, for a log rather than a page. */
      readonly detail: string | null;
    };

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param value any value
 * @returns the value when it is a non-empty string
 */
function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * @param value any value
 * @returns the value when it is a non-array object
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

/**
 * Whether the reply says this call created the agent.
 *
 * Read as "not false" is deliberately avoided: an absent `created` flag is a
 * build that did not report, and claiming a creation it did not state would make
 * a status line lie about what the engine now holds.
 *
 * @param data the reply payload, or `null` when it carried none
 * @returns whether the engine reported creating the agent
 */
function createdAgent(data: Record<string, unknown> | null): boolean {
  const created = data === null ? null : asRecord(data["created"]);

  return created !== null && created["agent"] === true;
}

/**
 * Read one `conversation.switch` answer into the pair it bound.
 *
 * @param reply the command's answer, untrusted
 * @param request the pair the caller asked about and the conversation it named
 * @returns the bound pair, or the refusal
 */
export function mapRuntimeStart(
  reply: CommandReply,
  request: { readonly known: ConversationPair | null; readonly conversationId: string },
): RuntimeStartResult {
  if (!reply.ok) {
    return {
      ok: false,
      code: reply.code,
      engineText: reply.engineText ?? null,
      detail: reply.detail ?? null,
    };
  }

  if (reply.completion !== "answered") {
    return {
      ok: false,
      code: "MALFORMED_RESPONSE",
      engineText: null,
      detail: "the start request was written but never answered",
    };
  }

  const data = isRecord(reply.data) ? reply.data : null;
  const runtime = data === null ? null : asRecord(data["runtime"]);

  const agentId = nonEmptyString(runtime?.["agent_id"]) ?? request.known?.agentId ?? null;

  if (agentId === null) {
    return {
      ok: false,
      code: "MALFORMED_RESPONSE",
      engineText: null,
      detail: "the runtime reply named no agent",
    };
  }

  const conversationId = nonEmptyString(runtime?.["conversation_id"]) ?? request.conversationId;

  return {
    ok: true,
    pair: { agentId, conversationId },
    createdAgent: createdAgent(data),
  };
}
