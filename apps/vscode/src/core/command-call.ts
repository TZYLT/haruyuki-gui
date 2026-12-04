/**
 * The two command-envelope shapes the host/child pipe must not forward blindly.
 *
 * Why this is its own module
 *   A `CommandCall` body is opaque to this pipe, but the envelope is not:
 *   capability must be a non-empty name, the body must be a plain JSON record,
 *   and a scope, when present, must carry both of its fields. That rule is one
 *   responsibility and it has its own module so the message union can stay a
 *   declaration of shapes rather than a narrowing library. The union module
 *   re-exports both names, so every existing caller keeps the path it had.
 *
 * What it deliberately does not do
 *   It does not interpret the body, resolve the capability, or look at the
 *   reply's payload: those belong to the layers that own them. It only proves
 *   the envelope can cross the pipe and be branched on by the other side.
 */

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  isJsonValue,
  isNonEmptyString,
  isRecord,
  refuse,
  type NarrowResult,
} from "./ipc-primitives.js";

/**
 * Check the two command-envelope fields this channel must not forward blindly.
 *
 * A `CommandCall` body is opaque here, but the envelope is not: capability must
 * be a non-empty name, the body must be a plain JSON record, and a scope, when
 * present, must carry both of its fields.
 *
 * @param value candidate `CommandCall`
 * @returns a narrowed copy, or the reason it was refused
 */
export function narrowCommandCall(value: unknown): NarrowResult<CommandCall> {
  if (!isRecord(value)) return refuse("command.call is not an object");

  const capability = value.capability;
  const body = value.body;

  if (!isNonEmptyString(capability)) return refuse("command.call.capability is not a name");
  if (!isRecord(body)) return refuse("command.call.body is not an object");
  if (!isJsonValue(body)) return refuse("command.call.body is not a JSON value");

  const runtime = value.runtime;

  if (runtime === undefined) {
    return { ok: true, message: { capability, body } };
  }

  if (!isRecord(runtime)) return refuse("command.call.runtime is not an object");

  const agentId = runtime.agent_id;
  const conversationId = runtime.conversation_id;

  if (agentId !== null && typeof agentId !== "string") {
    return refuse("command.call.runtime.agent_id is neither a string nor null");
  }

  if (!isNonEmptyString(conversationId)) {
    return refuse("command.call.runtime.conversation_id is not a name");
  }

  return {
    ok: true,
    message: { capability, body, runtime: { agent_id: agentId, conversation_id: conversationId } },
  };
}

/**
 * Check a reply before it is handed to a caller that will branch on `ok`.
 *
 * @param value candidate `CommandReply`
 * @returns whether the value is one of the three reply arms
 */
export function isCommandReply(value: unknown): value is CommandReply {
  if (!isRecord(value)) return false;
  if (typeof value.ok !== "boolean") return false;

  if (value.ok) {
    return value.completion === "answered" || value.completion === "accepted";
  }

  return typeof value.code === "string";
}
