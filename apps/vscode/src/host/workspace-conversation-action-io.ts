/** Scope, wire reads, and failure handling shared by the workspace conversation actions. */

import {
  CONVERSATION_ACTION_CAPABILITIES,
  type CommandCall,
  type CommandErrorCode,
  type CommandReply,
  type ConversationTarget,
} from "@haruyuki/core";
import type { CapabilityInput } from "@haruyuki/protocol";

/** The engine's id for an agent's primary, never-listed conversation. */
export const BUILT_IN_CONVERSATION_ID = "default";

/** The engine commands this half issues, named once from the shared table. */
const CAPABILITIES = CONVERSATION_ACTION_CAPABILITIES;

/** Reads one agent by id; the explicit agent check the built-in path needs. */
export const READ_AGENT = CAPABILITIES.readAgent;
/** Reads one conversation record by id. */
export const READ_CONVERSATION = CAPABILITIES.readConversation;
/** Patches one conversation through a forwarded update body. */
export const UPDATE_CONVERSATION = CAPABILITIES.update;
/** Forks one conversation and answers the child's id. */
export const FORK_CONVERSATION = CAPABILITIES.fork;
/** Deletes a hidden conversation by id. */
export const DELETE_CONVERSATION = CAPABILITIES.delete;

/** The longest title a caller may hand the rename half. */
export const MAX_TITLE_CHARS = 200;

/** The slice of the workspace runtime these verbs need. */
export interface ConversationActionRuntime {
  /** The home and generation the running child actually serves. */
  connection(): { readonly home: string; readonly generation: number; readonly phase: string };
  /** Send one call to the child serving `home`; the runtime fences the home. */
  invoke(home: string, call: CommandCall): Promise<CommandReply>;
}

/** One engine home and the generation of the child that served it. */
export interface ConversationActionScope {
  readonly home: string;
  readonly generation: number;
}

/** One conversation stamped with the scope it was read under. */
export interface ScopedConversationTarget extends ConversationTarget {
  readonly scope: ConversationActionScope;
}

/** Diagnostic sink: codes, steps and ids, never message text. */
export type ConversationActionLog = (code: string, detail?: Record<string, unknown>) => void;

/** What the visible entry offers the user after a refusal. */
export type ConversationRecoveryAction =
  "none" | "refresh-list" | "retry" | "retry-delete" | "reconnect-then-read";

/** One next step, with the sentence a surface can show beside it. */
export interface ConversationRecovery {
  readonly action: ConversationRecoveryAction;
  readonly detail: string;
}

/** Every way these verbs can fail. The code is the branch key; the rest is text. */
export type ConversationFailureCode =
  | "BAD_REQUEST"
  | "TARGET_STALE"
  | "ALREADY_DELETED"
  | "BUSY"
  | "NOT_IN_HOME"
  | "WRONG_AGENT"
  | "ENGINE_REFUSED"
  | "DISCONNECTED"
  | "UNKNOWN"
  | "DEFAULT_CONVERSATION"
  | "HIDE_UNCONFIRMED"
  | "HIDDEN_NOT_DELETED"
  | "DELETE_UNCONFIRMED"
  | "UNREADABLE";

/** One refusal: the code to branch on, the sentences to show, and the next step. */
export interface ConversationActionFailure {
  readonly ok: false;
  readonly code: ConversationFailureCode;
  /** English ASCII for logs and status lines. */
  readonly detail: string;
  /** The engine's own words when it wrote any; untrusted, shown verbatim. */
  readonly engineText: string | null;
  readonly recovery: ConversationRecovery;
}

/** The conversation is gone: this call deleted it, or a read proved it absent. */
export interface DeleteSuccess {
  readonly ok: true;
  readonly code: "DELETED" | "ALREADY_GONE";
  readonly target: ScopedConversationTarget;
  /**
   * How absence was established. `readback` is the strict proof; `acknowledged`
   * exists for the built-in conversation only, whose record cannot be read back
   * per agent, so the correlated delete answer is named for what it is.
   */
  readonly proof: "readback" | "acknowledged";
  readonly stale: boolean;
}

/** What one delete did. */
export type DeleteResult = DeleteSuccess | ConversationActionFailure;

/** What one restore (unhide) did. */
export type RestoreResult =
  | {
      readonly ok: true;
      readonly code: "RESTORED";
      readonly target: ScopedConversationTarget;
      readonly stale: boolean;
    }
  | ConversationActionFailure;

/** The confirmation one delete was prepared with; it keeps the stamped target. */
export interface DeleteConsent {
  readonly target: ScopedConversationTarget;
  /** The title read while preparing, or `null` for a record with none. */
  readonly title: string | null;
  /** Whether the record already read back as hidden. */
  readonly alreadyHidden: boolean;
  /** Whether this is the built-in, never-listed conversation of the agent. */
  readonly builtIn: boolean;
}

/** What one delete preparation did: a consent to show, or why not. */
export type DeletePreparation =
  { readonly ok: true; readonly consent: DeleteConsent } | ConversationActionFailure;

/** Where one delete actually stopped; the recovery plan is built from this. */
export type DeletionState = "visible" | "hidden" | "deleted" | "unknown" | "stale";

/** The measured state of one delete target. */
export interface DeletionStateReading {
  readonly state: DeletionState;
  /** The record read back belongs to another agent; nothing may be written. */
  readonly agentMismatch: boolean;
}

/** What one conversation record read answered. */
export type RecordReading =
  | { readonly kind: "found"; readonly record: ConversationRecord }
  | { readonly kind: "absent"; readonly detail: string | null }
  | { readonly kind: "unreadable" }
  | { readonly kind: "lost"; readonly reply: ReplyReading };

/** What one agent read answered. */
export type AgentReading =
  | { readonly kind: "found"; readonly agentId: string }
  | { readonly kind: "absent"; readonly detail: string | null }
  | { readonly kind: "unreadable" }
  | { readonly kind: "lost"; readonly reply: ReplyReading };

/** One conversation record, as this module reads it off an answer. */
export interface ConversationRecord {
  readonly id: string;
  readonly agentId: string | null;
  readonly hidden: boolean | null;
  readonly summary: string | null;
}

/** How one command reply was read. */
export type ReplyReading =
  | { readonly kind: "answered"; readonly data: unknown }
  | { readonly kind: "accepted" }
  | {
      readonly kind: "refused";
      readonly code: CommandErrorCode;
      readonly engineText: string | null;
    }
  | { readonly kind: "lost"; readonly code: CommandErrorCode | "THREW"; readonly detail: string };

/** The codes that mean "no live channel": the write may or may not have landed. */
const CHANNEL_LOST_CODES: ReadonlySet<CommandErrorCode> = new Set([
  "NOT_CONNECTED",
  "SEND_FAILED",
  "AUTH_FAILED",
  "COMMAND_CHANNEL_UNAVAILABLE",
]);

/** The codes that mean "no answer arrived": the outcome is unknown, not refused. */
const UNKNOWN_CODES: ReadonlySet<CommandErrorCode> = new Set(["TIMEOUT", "MALFORMED_RESPONSE"]);

/** The sentence shown beside every recovery that needs a fresh read. */
const RECONNECT_DETAIL =
  "Reconnect, then read the conversation again to learn whether the change landed.";
/** The sentence shown beside every recovery that drops a stale target. */
const REFRESH_DETAIL = "Refresh the conversation list and choose the conversation again.";

/** A refusal, with the next step the surface can offer. */
export function failure(
  code: ConversationFailureCode,
  detail: string,
  recovery: ConversationRecoveryAction,
  recoveryDetail: string,
  engineText: string | null = null,
): ConversationActionFailure {
  return {
    ok: false,
    code,
    detail,
    engineText,
    recovery: { action: recovery, detail: recoveryDetail },
  };
}

/** The target was read under another home or generation. */
export function staleFailure(): ConversationActionFailure {
  return failure(
    "TARGET_STALE",
    "the engine home or connection moved after this conversation was listed",
    "refresh-list",
    REFRESH_DETAIL,
  );
}

/** No live channel to ask on. */
export function disconnectedFailure(reading: ReplyReading): ConversationActionFailure {
  const detail =
    reading.kind === "lost" ? reading.detail : "the engine connection is not available";

  return failure(
    "DISCONNECTED",
    `the engine connection is not available: ${detail}`,
    "reconnect-then-read",
    RECONNECT_DETAIL,
  );
}

/** The request went out and no answer arrived; the outcome is unknown. */
export function unansweredFailure(reading: ReplyReading): ConversationActionFailure {
  const detail = reading.kind === "lost" ? reading.detail : "the engine sent no answer";

  return failure(
    "UNKNOWN",
    `the engine's answer never arrived: ${detail}`,
    "reconnect-then-read",
    RECONNECT_DETAIL,
  );
}

/** Turn a lost reply into its refusal: "no channel" is told apart from "no answer". */
export function lostFailure(reading: ReplyReading): ConversationActionFailure {
  if (
    reading.kind === "lost" &&
    (reading.code === "THREW" || CHANNEL_LOST_CODES.has(reading.code as CommandErrorCode))
  ) {
    return disconnectedFailure(reading);
  }

  return unansweredFailure(reading);
}

/** The engine answered the write and said no. */
export function refusedFailure(
  reading: Extract<ReplyReading, { readonly kind: "refused" }>,
  detail: string,
  recovery: ConversationRecoveryAction = "none",
  recoveryDetail = "The engine's sentence explains why it refused.",
): ConversationActionFailure {
  return failure("ENGINE_REFUSED", detail, recovery, recoveryDetail, reading.engineText);
}

/** The engine does not implement this command, or the call was malformed. */
export function unwired(reading: Extract<ReplyReading, { readonly kind: "refused" }>): boolean {
  return (
    reading.code === "UNKNOWN_COMMAND" ||
    reading.code === "COMMAND_UNKNOWN_CAPABILITY" ||
    reading.code === "COMMAND_CAPABILITY_UNAVAILABLE" ||
    reading.code === "COMMAND_SCOPE_REQUIRED" ||
    reading.code === "COMMAND_BAD_PAYLOAD"
  );
}

/** The answer about another agent's record is never written again. */
export function wrongAgentFailure(answeredAgentId: string | null): ConversationActionFailure {
  void answeredAgentId;

  return failure(
    "WRONG_AGENT",
    "the engine answered about a conversation owned by another agent",
    "refresh-list",
    "Refresh the conversation list; this record does not belong to the conversation you chose.",
  );
}

/** The engine has no such record in this home. */
export function notInHomeFailure(): ConversationActionFailure {
  return failure(
    "NOT_IN_HOME",
    "the conversation is not in the engine home this shell is serving",
    "refresh-list",
    "Refresh the conversation list and choose a conversation that exists in this home.",
  );
}

/** This host already proved the target gone. */
export function alreadyDeletedFailure(): ConversationActionFailure {
  return failure(
    "ALREADY_DELETED",
    "this conversation was already deleted in this engine home",
    "none",
    "Nothing was written; refresh the list if the row still shows.",
  );
}

/** Another verb is running on the same conversation. */
export function busyFailure(): ConversationActionFailure {
  return failure(
    "BUSY",
    "another action on this conversation is still running",
    "retry",
    "Wait for the running action to finish, then try again.",
  );
}

/** An answer the declared contract says carries a record did not carry one. */
export function unreadableFailure(): ConversationActionFailure {
  return failure(
    "UNREADABLE",
    "the engine's answer did not carry the record this read was about",
    "reconnect-then-read",
    RECONNECT_DETAIL,
  );
}

/** The built-in conversation, with the engine limit that applies to this verb. */
export function builtInFailure(
  detail: string,
  recoveryDetail: string,
  engineText: string | null = null,
): ConversationActionFailure {
  return failure("DEFAULT_CONVERSATION", detail, "none", recoveryDetail, engineText);
}

/** One unusable target, refused before anything is read or written. */
export function badTargetFailure(): ConversationActionFailure {
  return failure(
    "BAD_REQUEST",
    "the target is not a usable conversation reference",
    "none",
    REFRESH_DETAIL,
  );
}

/** Whether a value names a conversation; empty strings are not names. */
export function validTarget(target: ScopedConversationTarget): boolean {
  return (
    typeof target.agentId === "string" &&
    target.agentId !== "" &&
    typeof target.conversationId === "string" &&
    target.conversationId !== "" &&
    typeof target.scope.home === "string" &&
    target.scope.home !== "" &&
    Number.isSafeInteger(target.scope.generation) &&
    target.scope.generation >= 0
  );
}

/** The live connection, or `null` when reading it failed. */
function liveConnection(
  runtime: ConversationActionRuntime,
): { home: string; generation: number; phase: string } | null {
  try {
    return runtime.connection();
  } catch {
    return null;
  }
}

/** Whether the target's scope is still the live one. */
export function isCurrent(
  runtime: ConversationActionRuntime,
  target: ScopedConversationTarget,
): boolean {
  const live = liveConnection(runtime);

  return (
    live !== null && live.home === target.scope.home && live.generation === target.scope.generation
  );
}

/**
 * The entry check every verb runs before its first engine call: a target from
 * another home or generation is refused, and a child that is not connected has
 * nothing to ask.
 */
export function gate(
  runtime: ConversationActionRuntime,
  target: ScopedConversationTarget,
): ConversationActionFailure | null {
  if (!isCurrent(runtime, target)) return staleFailure();

  const live = liveConnection(runtime);

  if (live === null || live.phase !== "connected") {
    return failure(
      "DISCONNECTED",
      "the engine connection is not available",
      "reconnect-then-read",
      RECONNECT_DETAIL,
    );
  }

  return null;
}

/**
 * Stamp a pair with the scope that produced it. The creation path calls this
 * with the connection read *after* the engine answered.
 */
export function conversationTarget(
  connection: { readonly home: string; readonly generation: number },
  pair: ConversationTarget,
): ScopedConversationTarget {
  return {
    agentId: pair.agentId,
    conversationId: pair.conversationId,
    scope: { home: connection.home, generation: connection.generation },
  };
}

/** The stable key of one stamped conversation. */
export function targetKey(target: ScopedConversationTarget): string {
  return JSON.stringify([
    target.scope.home,
    target.scope.generation,
    target.agentId,
    target.conversationId,
  ]);
}

/**
 * One operation in flight per conversation, shared by every verb. Two clicks
 * submitting the same verb with the same request share one promise; a different
 * verb, or the same verb with a different payload, is refused rather than
 * interleaved.
 */
export interface ConversationActionLock {
  run<T>(
    target: ScopedConversationTarget,
    kind: string,
    request: string,
    task: () => Promise<T>,
  ): Promise<{ readonly kind: "ran"; readonly value: T } | { readonly kind: "busy" }>;
}

/** Build one lock for the verbs of a single workspace connection. */
export function createConversationActionLock(): ConversationActionLock {
  const pending = new Map<string, { kind: string; request: string; promise: Promise<unknown> }>();

  return {
    async run<T>(
      target: ScopedConversationTarget,
      kind: string,
      request: string,
      task: () => Promise<T>,
    ) {
      const key = targetKey(target);
      const running = pending.get(key);

      if (running !== undefined) {
        if (running.kind !== kind || running.request !== request) return { kind: "busy" };

        return { kind: "ran", value: (await running.promise) as T };
      }

      const promise = task();

      pending.set(key, { kind, request, promise });

      try {
        return { kind: "ran", value: await promise };
      } finally {
        pending.delete(key);
      }
    },
  };
}

/** A plain record, or `null`; a non-object is not a record. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string, or `null`. */
export function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** One command, with a thrown call counted as a lost channel. */
export async function askConversation(
  runtime: ConversationActionRuntime,
  home: string,
  capability: string,
  body: Record<string, unknown>,
): Promise<ReplyReading> {
  let reply: CommandReply;

  try {
    reply = await runtime.invoke(home, { capability, body });
  } catch {
    return { kind: "lost", code: "THREW", detail: "the command call threw" };
  }

  return classify(reply);
}

/** Read one command reply into the outcomes this module branches on. */
export function classify(reply: CommandReply): ReplyReading {
  if (reply.ok) {
    return reply.completion === "answered"
      ? { kind: "answered", data: reply.data }
      : { kind: "accepted" };
  }

  if (CHANNEL_LOST_CODES.has(reply.code) || UNKNOWN_CODES.has(reply.code)) {
    return { kind: "lost", code: reply.code, detail: reply.detail ?? reply.code };
  }

  return { kind: "refused", code: reply.code, engineText: reply.engineText ?? null };
}

/** The record a `member` wraps, or the payload itself; `null` when neither is one. */
function wrappedRecord(data: unknown, member: string): Record<string, unknown> | null {
  try {
    const payload = asRecord(data);

    if (payload === null) return null;

    const wrapped = payload[member];

    return asRecord(wrapped === undefined ? payload : wrapped);
  } catch {
    return null;
  }
}

/** Read one conversation record out of an answer, if it carries one. */
export function conversationRecordOf(data: unknown): ConversationRecord | null {
  const record = wrappedRecord(data, "conversation");

  if (record === null) return null;

  const id = textOf(record["id"]);

  if (id === null) return null;

  const hidden = record["hidden"] === true ? true : record["hidden"] === false ? false : null;
  const summary =
    record["summary"] === null || record["summary"] === undefined
      ? null
      : textOf(record["summary"]);

  return { id, agentId: textOf(record["agent_id"]), hidden, summary };
}

/** Read the agent id an agent read answered with. */
export function agentRecordIdOf(data: unknown): string | null {
  const record = wrappedRecord(data, "agent");

  return record === null ? null : (textOf(record["id"]) ?? textOf(record["agent_id"]));
}

/** Read the child id a fork answer named. */
export function forkedIdOf(data: unknown): string | null {
  const record = wrappedRecord(data, "conversation");

  return record === null ? null : textOf(record["id"]);
}

/**
 * Read one conversation's record. A named conversation's retrieve refusal means
 * the engine has no readable record of that id; a build refusal is not absence.
 */
export async function readConversationRecord(
  runtime: ConversationActionRuntime,
  home: string,
  conversationId: string,
): Promise<RecordReading> {
  const body: CapabilityInput<typeof READ_CONVERSATION> = { conversation_id: conversationId };
  const reply = await askConversation(runtime, home, READ_CONVERSATION, { ...body });

  if (reply.kind === "answered") {
    const record = conversationRecordOf(reply.data);

    return record === null ? { kind: "unreadable" } : { kind: "found", record };
  }

  if (reply.kind === "refused") {
    return unwired(reply) ? { kind: "unreadable" } : { kind: "absent", detail: reply.engineText };
  }

  return { kind: "lost", reply };
}

/** Read one agent by id. */
export async function readAgentRecord(
  runtime: ConversationActionRuntime,
  home: string,
  agentId: string,
): Promise<AgentReading> {
  const body: CapabilityInput<typeof READ_AGENT> = { agent_id: agentId };
  const reply = await askConversation(runtime, home, READ_AGENT, { ...body });

  if (reply.kind === "answered") {
    const answered = agentRecordIdOf(reply.data);

    return answered === null ? { kind: "unreadable" } : { kind: "found", agentId: answered };
  }

  if (reply.kind === "refused") {
    return unwired(reply) ? { kind: "unreadable" } : { kind: "absent", detail: reply.engineText };
  }

  return { kind: "lost", reply };
}
