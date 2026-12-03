/**
 * One conversation's pending-prefix report, read the same way in both shells.
 *
 * Why this lives in the core
 *   The engine refuses a backend without a frozen prefix with `success: false`
 *   and `not_supported`, a build without the command answers no frame at all,
 *   and an ordinary no is neither. Turning those three into "refused", "no
 *   answer" and "a report" is a property of the wire, not of a host: a second
 *   copy in a shell would drift from the first, and the two shells would then
 *   word the same engine answer differently.
 *
 * Why a timeout is not "unsupported"
 *   They are different measurements. The engine's own handler answers
 *   `not_supported:` when it exists and the backend cannot serve the read; a
 *   build without the command produces no frame, which the transport reports as
 *   `TIMEOUT`. Only the first may be worded as "this engine does not offer the
 *   report". An engine that received the command and said `not_found` or
 *   `not_available` is a refusal too, not a missing capability.
 *
 * Why the report is narrowed before it crosses a process boundary
 *   The flags that decide between "changes are waiting", "no frozen prefix",
 *   "the memory delta is unknown" and "nothing is waiting" are all the page
 *   needs, plus the tool names that keep an empty name pair from being drawn as
 *   "nothing changed". Sending the rest would make each shell narrow a payload
 *   it does not read, and would put the shape of a pending report in two places.
 *
 * Why the pair is required
 *   The report mixes the conversation's frozen snapshot with the owning agent's
 *   memory repository, and the engine keys its implicit `default` conversation
 *   by agent: the same conversation id under the wrong agent answers a different
 *   report instead of failing. A request that names only half of the pair is
 *   refused rather than completed with a default no caller supplied.
 */

import type { CommandCall, CommandReply } from "../command/types.js";
import type { CapabilityName } from "../engine/client/capability-names.js";

/**
 * The capability this module reads.
 *
 * Named once, in the module that issues the call, so a shell never writes a
 * wire name down. Typed as a capability name so a rename in the table is a
 * compile error rather than a command nobody answers.
 */
export const CONTEXT_PENDING_CAPABILITY: CapabilityName = "context.pending";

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

/** The refusal when the host was assembled without a command client. */
export const CONTEXT_PENDING_NO_COMMAND = "the command channel is not available" as const;

/** The refusal for a request that names no conversation. */
export const CONTEXT_PENDING_BAD_REQUEST = "the pending request named no conversation" as const;

/** The refusal when the engine answered without a report this side can read. */
export const CONTEXT_PENDING_NO_REPORT = "the engine sent no pending report" as const;

/** The agent and conversation one pending question is scoped to. */
export interface ContextPendingScope {
  /** The engine's id for the agent that owns the conversation. */
  readonly agentId: string;
  /** The engine's conversation id the page is showing. */
  readonly conversationId: string;
}

/**
 * The part of the engine's report a page reads.
 *
 * Four flags, because "empty" means more than one thing:
 *
 * - `hasSnapshot: false` is a conversation with no frozen prefix yet, not a
 *   clean one: there is nothing registered to compare against.
 * - `memoryReachable: false` is the report's own admission that the memory half
 *   could not be read, so the delta is unknown rather than empty. It is absent
 *   when memfs is off, which is a third state and not "matched".
 * - `dirty` is the uncommitted memory working tree, which is deliberately not
 *   part of `hasPending`.
 * - `tools` names travel because a changed declaration can keep every name; a
 *   reader with only `changed` would draw an empty pair as "nothing changed".
 */
export interface ConversationContextPendingFacts {
  /** Whether the conversation has a frozen prefix to compare against at all. */
  readonly hasSnapshot: boolean;
  /** Whether a registered change is waiting to be applied. */
  readonly hasPending: boolean;
  /** Whether the memory delta could be read; `false` means unknown, not empty. */
  readonly memoryReachable?: boolean;
  /** Uncommitted memory working-tree changes; never counted in `hasPending`. */
  readonly dirty: boolean;
  /** The tool-declaration half, names included, so an empty pair is not a lie. */
  readonly tools: {
    /** Whether the live declaration set differs from the frozen one. */
    readonly changed: boolean;
    /** Names only in the live set. */
    readonly added: readonly string[];
    /** Names only in the frozen set. */
    readonly removed: readonly string[];
  };
}

/**
 * What one pending question produced.
 *
 * Three arms, and the difference between the first two is the point: `refused`
 * is the engine answering (and `unsupported` says it answered "this backend
 * cannot serve the read"), while `no-answer` is nobody answering -- a timeout, a
 * dropped frame, a call that threw. Worded as one sentence, a timeout would
 * claim something about the engine that nothing measured.
 */
export type ConversationContextPending =
  | { readonly kind: "refused"; readonly reason: string; readonly unsupported: boolean }
  | { readonly kind: "no-answer"; readonly reason: string }
  | { readonly kind: "report"; readonly report: ConversationContextPendingFacts };

/**
 * One command, as a shell's host issues it.
 *
 * The narrow local alias rather than the package's `CommandCall`: a host that
 * binds a runtime cell hands in a function of its own, and this is the whole
 * shape the read needs from it.
 */
export type ContextPendingInvoker = (call: CommandCall) => Promise<CommandReply>;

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
 * Both halves are required: half a conversation is not one, and completing it
 * with a default would be a second source of truth for an id the engine owns --
 * and, on the implicit `default` conversation, a wrong agent answers another
 * agent's report without failing.
 *
 * @param raw the untrusted request body
 * @returns the narrow scope, or `null` when it is not one
 */
export function contextPendingScopeOf(raw: unknown): ContextPendingScope | null {
  if (!isRecord(raw)) return null;

  const agentId = raw["agentId"];
  const conversationId = raw["conversationId"];

  if (!isNonEmptyString(agentId) || !isNonEmptyString(conversationId)) return null;

  return { agentId, conversationId };
}

/**
 * Build the one call this family issues.
 *
 * The pair travels as the capability's own input fields rather than under a
 * `query` wrapper: `context.pending` declares `conversation_id` and `agent_id`
 * directly, and the parameter table is what the command layer validates against.
 *
 * @param scope the agent and conversation to read
 * @returns the command call a shell's invoker sends
 */
export function contextPendingCall(scope: ContextPendingScope): CommandCall {
  return {
    capability: CONTEXT_PENDING_CAPABILITY,
    body: {
      conversation_id: scope.conversationId,
      agent_id: scope.agentId,
    },
  };
}

/**
 * Ask the engine for one conversation's pending-prefix report.
 *
 * Every failure is a value: the reply's `reason` carries the text, so a caller
 * can show "this could not be read" without catching anything. A command reply
 * that did not answer, a payload with no report, and a thrown call are all
 * "nobody answered" -- none of them is an empty list of changes.
 *
 * @param invoke the command client, or `undefined` when none was injected
 * @param scope the validated pair
 * @returns the facts the engine produced, or the reason it produced none
 */
export async function readConversationContextPending(
  invoke: ContextPendingInvoker | undefined,
  scope: ContextPendingScope,
): Promise<ConversationContextPending> {
  if (invoke === undefined) return noAnswer(CONTEXT_PENDING_NO_COMMAND);

  let reply: CommandReply;

  try {
    reply = await invoke(contextPendingCall(scope));
  } catch (error) {
    return noAnswer(messageOf(error, "the pending request failed"));
  }

  if (!reply.ok) {
    if (NO_ANSWER_CODES.has(reply.code)) return noAnswer(refusalTextOf(reply));

    // The engine's own prefix is the decisive signal for "this backend cannot
    // serve the read"; an ordinary `not_found` / `not_available` text is a
    // refusal about this conversation, and a page words it differently.
    const unsupported =
      UNSUPPORTED_CODES.has(reply.code) || (reply.detail ?? "").includes(NOT_SUPPORTED_PREFIX);

    return { kind: "refused", reason: refusalTextOf(reply), unsupported };
  }

  if (reply.completion !== "answered") return noAnswer(CONTEXT_PENDING_NO_REPORT);

  const facts = readContextPendingReport(reply.data);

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
 * Narrow one answered payload to the flags and names a page reads.
 *
 * A payload missing `report`, `has_snapshot`, `has_pending`, `dirty` or the tool
 * block is refused rather than defaulted: `false` is a claim that the engine
 * compared the prefix and found nothing, and a frame that never carried the field
 * did not make it.
 *
 * @param data the command's answered payload, untrusted
 * @returns the facts, or `null` when the payload is not one
 */
export function readContextPendingReport(data: unknown): ConversationContextPendingFacts | null {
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
function readTools(value: unknown): ConversationContextPendingFacts["tools"] | null {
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

/** A reply that carries no report and one reason. */
function noAnswer(reason: string): ConversationContextPending {
  return { kind: "no-answer", reason };
}

/** The message of a caught value, or a fallback when it carries none. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}
