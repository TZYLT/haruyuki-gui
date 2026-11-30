/**
 * One conversation's pending-prefix report, read in the main process.
 *
 * Why the read lives here
 *   The engine answers nine top-level fields and a memory diff on request, and
 *   the page draws none of them yet. What the page must not draw, though, is a
 *   *guess*: the engine refuses a backend without a frozen prefix with
 *   `success: false` and `not_supported`, and a build that does not have the
 *   command at all may answer nothing at all. This module is the one place that
 *   hears which of the three happened, so the reply carries "refused, here is
 *   why", "nobody answered" or "the engine answered, here are the facts" -- never
 *   a report nobody produced.
 *
 * Why a timeout is not "unsupported"
 *   They are different measurements. The engine's own handler answers
 *   `not_supported:` when it exists and the backend cannot serve the read; a
 *   build without the command produces no frame, which the transport reports as
 *   `TIMEOUT`. Only the first may be worded as "this engine does not offer the
 *   report". An engine that received the command and said `not_found` or
 *   `not_available` is a refusal too, not a missing capability.
 *
 * Why the report is narrowed before it crosses
 *   The flags that decide between "changes are waiting", "no frozen prefix",
 *   "the memory delta is unknown" and "nothing is waiting" are all the page
 *   needs, plus the tool names that keep an empty name pair from being drawn as
 *   "nothing changed". Sending the rest would make the renderer narrow a payload
 *   it does not read, and would put the shape of a pending report in two places.
 *
 * Why the pair is required
 *   The report mixes the conversation's frozen snapshot with the owning agent's
 *   memory repository, and the engine keys its implicit `default` conversation
 *   by agent: the same conversation id under the wrong agent answers a different
 *   report instead of failing. The pair therefore comes from the pane's binding,
 *   where it is known, and a request that names only half of it is refused here.
 */

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  CONTEXT_PENDING_CHANNEL,
  type ContextPendingFacts,
  type ContextPendingReply,
  type ContextPendingRequest,
} from "../../shared/channels/context-pending.js";
import type { ConversationCommandInvoker } from "./conversation.js";

/**
 * The capability this module reads.
 *
 * Named here, in the one module that issues the call, so no other file in this
 * shell has to know it. `scripts/check-capabilities.mjs` allows exactly this file
 * to hold the literal, and still checks the name against the capability table.
 */
const CONTEXT_PENDING = "context.pending";

/**
 * The prefix the engine's own error text uses for "this backend cannot serve the
 * read" (`not_supported: ...`).
 *
 * A prefix rather than a message: the engine's wording after it is free-form, and
 * this module only needs the class.
 */
const NOT_SUPPORTED_PREFIX = "not_supported:";

/** The transport's code for "the engine does not implement this capability". */
const UNKNOWN_COMMAND = "UNKNOWN_COMMAND";

/**
 * The failures that mean no report was produced.
 *
 * A timeout, a closed or missing channel, a dropped write, an undecodable frame,
 * and the command layer's own "the call was built wrong" arm all share one fact:
 * nobody answered the question. Calling any of them "unsupported" would state
 * something nothing measured.
 */
const NO_ANSWER_CODES: ReadonlySet<string> = new Set([
  "TIMEOUT",
  "NOT_CONNECTED",
  "SEND_FAILED",
  "MALFORMED_RESPONSE",
  "COMMAND_CHANNEL_UNAVAILABLE",
  "COMMAND_BAD_PAYLOAD",
  "COMMAND_SCOPE_REQUIRED",
]);

/**
 * The failures that mean this build does not offer the read.
 *
 * The engine's own "I do not implement that capability", plus the two command
 * layer codes that say the same thing one process earlier: a capability outside
 * the frozen table, and one this runtime's availability gate hides.
 */
const UNSUPPORTED_CODES: ReadonlySet<string> = new Set([
  UNKNOWN_COMMAND,
  "COMMAND_UNKNOWN_CAPABILITY",
  "COMMAND_CAPABILITY_UNAVAILABLE",
]);

/** The refusal when the runtime was assembled without a command client. */
export const CONTEXT_PENDING_NO_COMMAND = "the command channel is not available" as const;

/** The refusal for a malformed IPC payload. */
export const CONTEXT_PENDING_BAD_REQUEST = "the pending request named no conversation" as const;

/** The refusal when the engine answered without a report this shell can read. */
export const CONTEXT_PENDING_NO_REPORT = "the engine sent no pending report" as const;

/** The slice of `ipcMain` the registrar needs, so a test can pass a fake. */
export interface ContextPendingIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/** What the registrar takes. */
export interface ContextPendingIpcDeps {
  readonly ipc: ContextPendingIpcMain;
  /** The one command client the shell has, or `undefined` before it exists. */
  readonly invoke: ConversationCommandInvoker | undefined;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a non-empty string */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Read the two documented fields off an untrusted request.
 *
 * Both halves are required: half a conversation is not one, and completing it with
 * a default would be a second source of truth for an id the engine owns -- and,
 * on the implicit `default` conversation, a wrong agent answers another agent's
 * report without failing.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the narrow request, or `null` when it is not one
 */
export function readContextPendingRequest(raw: unknown): ContextPendingRequest | null {
  if (!isRecord(raw)) return null;

  const agentId = raw["agentId"];
  const conversationId = raw["conversationId"];

  if (!isNonEmptyString(agentId) || !isNonEmptyString(conversationId)) return null;

  return { agentId, conversationId };
}

/**
 * Ask the engine for one conversation's pending-prefix report.
 *
 * Every failure is a value: the reply's `reason` carries the text, so the page can
 * say "this could not be read" without catching anything. A command reply that did
 * not answer, a payload with no report, and a thrown call are all "nobody
 * answered" -- none of them is an empty list of changes.
 *
 * @param invoke the command client, or `undefined` when none was injected
 * @param request the validated pair
 * @returns the facts the engine produced, or the reason it produced none
 */
export async function readContextPending(
  invoke: ConversationCommandInvoker | undefined,
  request: ContextPendingRequest,
): Promise<ContextPendingReply> {
  if (invoke === undefined) return noAnswer(CONTEXT_PENDING_NO_COMMAND);

  const call: CommandCall = {
    capability: CONTEXT_PENDING,
    // The pair travels as the capability's own input fields rather than under a
    // `query` wrapper: `context.pending` declares `conversation_id` and `agent_id`
    // directly, and the parameter table is what the command layer validates
    // against.
    body: {
      conversation_id: request.conversationId,
      agent_id: request.agentId,
    },
  };

  let reply: CommandReply;

  try {
    reply = await invoke(call);
  } catch (error) {
    return noAnswer(messageOf(error, "the pending request failed"));
  }

  if (!reply.ok) {
    if (NO_ANSWER_CODES.has(reply.code)) return noAnswer(refusalTextOf(reply));

    // The engine's own prefix is the decisive signal for "this backend cannot
    // serve the read"; an ordinary `not_found` / `not_available` text is a
    // refusal about this conversation, and the page words it differently.
    const unsupported =
      UNSUPPORTED_CODES.has(reply.code) || (reply.detail ?? "").includes(NOT_SUPPORTED_PREFIX);

    return { kind: "refused", reason: refusalTextOf(reply), unsupported };
  }

  if (reply.completion !== "answered") return noAnswer(CONTEXT_PENDING_NO_REPORT);

  const facts = readReport(reply.data);

  return facts === null ? noAnswer(CONTEXT_PENDING_NO_REPORT) : { kind: "report", report: facts };
}

/**
 * The engine's own words for a refusal, in the widest form the transport kept.
 *
 * `engineText` is set for the one capability whose text is a field of its own, so
 * for a refusal it is the cleanest source; `detail` otherwise, which wraps it in
 * the transport's own sentence; the code last, because a reader can still act on
 * a class even when nobody wrote a sentence.
 *
 * @param reply the failed command reply
 * @returns the text to quote back
 */
function refusalTextOf(reply: Extract<CommandReply, { ok: false }>): string {
  return reply.engineText ?? reply.detail ?? reply.code;
}

/**
 * Narrow one answered payload to the flags and names the page reads.
 *
 * A payload missing `report`, `has_snapshot`, `has_pending`, `dirty` or the tool
 * block is refused rather than defaulted: `false` is a claim that the engine
 * compared the prefix and found nothing, and a frame that never carried the field
 * did not make it.
 *
 * @param data the command's answered payload, untrusted
 * @returns the facts, or `null` when the payload is not one
 */
function readReport(data: unknown): ContextPendingFacts | null {
  if (!isRecord(data)) return null;

  const report = data["report"];

  if (!isRecord(report)) return null;

  const hasSnapshot = report["has_snapshot"];
  const hasPending = report["has_pending"];
  const dirty = report["dirty"];

  if (
    typeof hasSnapshot !== "boolean" ||
    typeof hasPending !== "boolean" ||
    typeof dirty !== "boolean"
  ) {
    return null;
  }

  const tools = readTools(report["tools"]);

  if (tools === null) return null;

  const memory = report["memory"];
  const reachable = isRecord(memory) ? memory["reachable"] : undefined;

  return {
    hasSnapshot,
    hasPending,
    dirty,
    tools,
    // Absent means memory is not in play (the engine's memfs is off), which is a
    // third state and not "readable": only a real boolean travels.
    ...(typeof reachable === "boolean" ? { memoryReachable: reachable } : {}),
  };
}

/**
 * Read the tool-declaration half.
 *
 * The two name lists are what let a reader tell "a declaration changed and no name
 * did" from "nothing about the tools changed"; the two opaque canonical JSON
 * blobs are not carried because nothing draws them.
 *
 * @param value the report's `tools` block, untrusted
 * @returns the narrowed block, or `null` when it is not one
 */
function readTools(value: unknown): ContextPendingFacts["tools"] | null {
  if (!isRecord(value)) return null;

  const changed = value["changed"];
  const added = namesOf(value["added"]);
  const removed = namesOf(value["removed"]);

  if (typeof changed !== "boolean" || added === null || removed === null) return null;

  return { changed, added, removed };
}

/** @param value any value @returns the strings it holds, or `null` when it is not a list of them */
function namesOf(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  if (!value.every((entry): entry is string => typeof entry === "string")) return null;

  return value;
}

/**
 * Register the pending-report channel.
 *
 * Registered beside the history and topic routes because it answers from the same
 * provider -- the command client the runtime already holds -- which exists before
 * the engine does. A request that arrives while the engine is still starting
 * therefore comes back as a refusal the page can show, not as a missing handler.
 *
 * @param deps the IPC registry and the command client
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerContextPendingIpc(deps: ContextPendingIpcDeps): () => void {
  deps.ipc.handle(CONTEXT_PENDING_CHANNEL, async (_event, raw) => {
    const request = readContextPendingRequest(raw);

    if (request === null) return noAnswer(CONTEXT_PENDING_BAD_REQUEST);

    return readContextPending(deps.invoke, request);
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(CONTEXT_PENDING_CHANNEL);
  };
}

/** A reply that carries no report and one reason. */
function noAnswer(reason: string): ContextPendingReply {
  return { kind: "no-answer", reason };
}

/** The message of a caught value, or a fallback when it carries none. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}
