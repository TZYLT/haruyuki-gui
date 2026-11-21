/**
 * Stopping a turn that is already answering.
 *
 * Why this is its own module
 *   Capability names are allowed to appear only where a call is actually made,
 *   not anywhere in a shell: a shell that could name a capability would have to
 *   change every time one was added. This is the one place that makes the abort
 *   call, so it is the one place allowed to name it.
 *
 * Why the reply is not the answer
 *   The engine may acknowledge an abort before the turn has unwound, and it may
 *   answer nothing at all: its own capability note says the authoritative result
 *   arrives as state frames. So this returns whether the *request* left, and the
 *   page changes what it shows when the turn actually ends.
 *
 * Why a refusal is reported rather than retried
 *   An abort that the engine refuses means the turn is not running any more,
 *   which is the state the reader asked for. Retrying would be an infinite loop
 *   against a turn that already ended.
 */

import type { CommandErrorCode, CommandReply } from "@haruyuki/core";

/** What the page needs to know after asking. */
export type AbortOutcome =
  /** The request left; the turn will end. */
  | { readonly kind: "requested" }
  /** The engine refused, in its own words. */
  | { readonly kind: "refused"; readonly reason: string }
  /** There was no channel to ask on. */
  | { readonly kind: "unavailable"; readonly reason: string };

/** The narrow slice of the command client this module uses. */
export interface AbortInvoker {
  invoke(capability: string, body: Record<string, unknown>): Promise<unknown>;
}

/**
 * Read one reply's three arms off an untrusted answer.
 *
 * The value crossed the IPC boundary, so this side cannot tell a version skew
 * from a bug: narrowing once here keeps every caller on the typed union.
 *
 * @param value whatever the bridge answered
 * @returns the reply, or a refusal that says it could not be read
 */
function readReply(value: unknown): CommandReply {
  if (typeof value !== "object" || value === null) {
    return { ok: false, code: "COMMAND_BAD_PAYLOAD", detail: "the shell answered nothing" };
  }

  const record = value as {
    readonly ok?: unknown;
    readonly completion?: unknown;
    readonly data?: unknown;
    readonly code?: unknown;
    readonly detail?: unknown;
    readonly engineText?: unknown;
  };

  if (record.ok === true) {
    if (record.completion === "answered") {
      return { ok: true, completion: "answered", data: record.data };
    }

    return { ok: true, completion: "accepted" };
  }

  // The code set is closed for one version of the surface, and a newer shell may
  // legitimately answer with a code this build does not know: that is a version
  // skew, not a malformed reply, and the page already falls back to showing it.
  const code =
    typeof record.code === "string" && record.code !== "" ? record.code : "COMMAND_BAD_PAYLOAD";

  return {
    ok: false,
    code: code as CommandErrorCode,
    ...(typeof record.detail === "string" ? { detail: record.detail } : {}),
    ...(typeof record.engineText === "string" ? { engineText: record.engineText } : {}),
  };
}

/**
 * Read a reply into an outcome.
 *
 * @param reply the dispatcher's three-arm answer
 * @returns the outcome a page can render
 */
export function abortOutcome(reply: CommandReply): AbortOutcome {
  if (reply.ok) return { kind: "requested" };

  // The engine's own sentence first: it is the text its author wrote for the
  // reader, and it is shown verbatim. `detail` is this side's log line, and the
  // code is the last resort because at least the reader can paste it.
  return { kind: "refused", reason: reply.engineText ?? reply.detail ?? reply.code };
}

/**
 * Ask the engine to stop the running turn.
 *
 * Never throws: the caller is a click handler, and a rejection here would be an
 * unhandled promise with nothing to show the reader.
 *
 * @param client the command client
 * @param runId the run to stop; the engine stops the conversation's active turn
 * @returns what happened to the request
 */
export async function abortTurn(
  client: AbortInvoker,
  conversationId: string,
): Promise<AbortOutcome> {
  try {
    const reply = await client.invoke("message.abort", {
      // The wire names the run, and a page that only knows its conversation
      // sends null: the engine stops whatever is active there, which is exactly
      // what "stop this answer" means from a reader's seat.
      run_id: null,
      conversation_id: conversationId,
    });

    return abortOutcome(readReply(reply));
  } catch (thrown: unknown) {
    return {
      kind: "unavailable",
      reason: thrown instanceof Error ? thrown.message : String(thrown),
    };
  }
}
