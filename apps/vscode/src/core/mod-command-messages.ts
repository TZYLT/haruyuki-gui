/**
 * The mod command family over the host/child pipe: one read, one run, one answer.
 *
 * Why this family exists
 *   The panel names a runtime-declared mod command, but every fact that decides
 *   whether it may run -- the current declaration, the connection generation it
 *   was stated on, the engine's handshake answer -- lives in the core child, and
 *   the child is the only process holding a socket. So the extension host asks,
 *   the child answers, and neither ever learns the other's internals. This module
 *   is the pair of shapes that cross, and nothing else: the child composes them
 *   over the narrow mod command channel, the host composes them over the panel
 *   dispatch, and both sides narrow every field they receive.
 *
 * Why the invoke carries the declaration and the connection
 *   A read answer is a snapshot and nothing more. A run answer must be about the
 *   exact declaration the page drew and the exact connection it was read on, so
 *   both travel on the request instead of being re-derived on the child from
 *   whatever is current when the message arrives. The child still re-checks both
 *   against its own catalog before a byte moves; carrying them is what makes the
 *   re-check mechanical rather than a second interpretation of the page's intent.
 *
 * Why the reply keeps the shared outcome's shape
 *   The outcome is already the one vocabulary the two shells share: completed
 *   with a receipt, refused with a code and the engine's words, unknown with the
 *   instruction not to re-send. Flattening it into a pipe-specific reply would
 *   make the host translate a decision it does not own, so the family carries it
 *   verbatim and the host maps it to the panel's reply vocabulary in one place.
 *
 * What this module deliberately does not do
 *   It sends nothing, retries nothing and holds no timer: it is a shape and its
 *   narrowing. A malformed message is a refusal value, never an exception, so a
 *   child that sends garbage degrades the feature instead of the extension host.
 */

import {
  MOD_COMMAND_FAILURE_CODES,
  type ModCatalogSnapshot,
  type ModCommandDeclaration,
  type ModCommandFailureCode,
  type ModCommandOutcome,
} from "@haruyuki/core";

import { isNonEmptyString, isRecord, oneOf, refuse, type NarrowResult } from "./ipc-primitives.js";

/** Host to core: ask for one declaration, or run one declared command. */
export const MOD_COMMAND_INVOKE_KIND = "mod.command.invoke" as const;

/** Core to host: the reading, the outcome, or why neither could be produced. */
export const MOD_COMMAND_REPLY_KIND = "mod.command.reply" as const;

/** The two kinds, in the order the message table lists them. */
export const MOD_COMMAND_KINDS = [MOD_COMMAND_INVOKE_KIND, MOD_COMMAND_REPLY_KIND] as const;

/** The two operations one invoke can name. */
export const MOD_COMMAND_OPS = ["read", "run"] as const;

/** One operation of {@link MOD_COMMAND_OPS}. */
export type ModCommandOp = (typeof MOD_COMMAND_OPS)[number];

/** Most argument text one run may carry; the panel family's own limit. */
const ARGS_CHAR_LIMIT = 4096;

/** Longest id accepted for a call, an agent, a conversation or a command. */
const ID_CHAR_LIMIT = 200;

/** Longest declaration text accepted. */
const TEXT_CHAR_LIMIT = 300;

/** Most entries one snapshot may state. */
const LIST_LIMIT = 200;

/** The pair a reading or a run is about. */
export type ModCommandIpcTarget = {
  readonly agentId: string;
  readonly conversationId: string;
};

/** Host to core: read the current declaration for one pair. */
export interface ModCommandReadInvoke {
  readonly kind: typeof MOD_COMMAND_INVOKE_KIND;
  /** The host's own name for this ask; the answer echoes it. */
  readonly callId: string;
  readonly op: "read";
  readonly target: ModCommandIpcTarget;
}

/** Host to core: run one declaration on the connection it was read on. */
export interface ModCommandRunInvoke {
  readonly kind: typeof MOD_COMMAND_INVOKE_KIND;
  readonly callId: string;
  readonly op: "run";
  readonly target: ModCommandIpcTarget;
  /** The connection generation the declaration was read on. */
  readonly connection: number;
  /** The declaration exactly as the page drew it. */
  readonly declaration: ModCommandDeclaration;
  /** The argument text after the command word, exactly as typed. */
  readonly args: string;
}

/** One inbound invoke. */
export type ModCommandInvoke = ModCommandReadInvoke | ModCommandRunInvoke;

/**
 * What the child knows about one target's mod commands.
 *
 * The three states are the panel's own: a snapshot with no commands is the
 * runtime stating it has none, `unstated` is a connection that has not said
 * anything yet, and `unreadable` is a catalog that failed. Collapsing the last
 * two into "none" would report a wiring fault as an empty mod set.
 */
export type ModCommandIpcReading =
  | { readonly kind: "snapshot"; readonly snapshot: ModCatalogSnapshot }
  | { readonly kind: "unstated" }
  | { readonly kind: "unreadable" };

/** Core to host: the answer to one {@link ModCommandInvoke}. */
export type ModCommandReply =
  | {
      readonly kind: typeof MOD_COMMAND_REPLY_KIND;
      readonly callId: string;
      readonly op: "read";
      readonly ok: true;
      readonly reading: ModCommandIpcReading;
    }
  | {
      readonly kind: typeof MOD_COMMAND_REPLY_KIND;
      readonly callId: string;
      readonly op: "run";
      readonly ok: true;
      readonly outcome: ModCommandOutcome;
    }
  | {
      readonly kind: typeof MOD_COMMAND_REPLY_KIND;
      readonly callId: string;
      readonly op: ModCommandOp;
      readonly ok: false;
      /** English ASCII detail for a log; never translated. */
      readonly reason: string;
    };

/** @param value any value @returns whether it is a non-negative integer */
function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** @param value any value @returns whether it is a bounded non-blank string */
function isBoundedText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit;
}

/**
 * Narrow one target pair.
 *
 * @param value the untrusted field
 * @returns the pair, or the reason it was refused
 */
function narrowTarget(value: unknown): NarrowResult<ModCommandIpcTarget> {
  if (!isRecord(value)) return refuse("mod command target is not an object");

  const agentId = value.agentId;
  const conversationId = value.conversationId;

  if (!isNonEmptyString(agentId) || agentId.length > ID_CHAR_LIMIT) {
    return refuse("mod command target.agentId is not an id");
  }

  if (!isNonEmptyString(conversationId) || conversationId.length > ID_CHAR_LIMIT) {
    return refuse("mod command target.conversationId is not an id");
  }

  return { ok: true, message: { agentId, conversationId } };
}

/**
 * Narrow one declaration.
 *
 * `usage` is the runtime's own argument hint and may be absent; the id and the
 * description are what the command is, so a missing one refuses the declaration.
 *
 * @param value the untrusted field
 * @returns the declaration, or the reason it was refused
 */
function narrowDeclaration(value: unknown): NarrowResult<ModCommandDeclaration> {
  if (!isRecord(value)) return refuse("mod command declaration is not an object");

  const id = value.id;
  const description = value.description;
  const usage = value.usage;

  if (!isNonEmptyString(id) || id.length > TEXT_CHAR_LIMIT) {
    return refuse("mod command declaration.id is not an id");
  }

  if (
    typeof description !== "string" ||
    description.trim() === "" ||
    description.length > TEXT_CHAR_LIMIT
  ) {
    return refuse("mod command declaration.description is not displayable text");
  }

  if (usage !== null && !isBoundedText(usage, TEXT_CHAR_LIMIT)) {
    return refuse("mod command declaration.usage is neither text nor null");
  }

  return { ok: true, message: { id, description, usage } };
}

/**
 * Narrow one declared command inside a snapshot.
 *
 * @param value the untrusted element
 * @returns the command, or `null` when the element is not one
 */
function readCommand(value: unknown): ModCatalogSnapshot["commands"][number] | null {
  if (!isRecord(value)) return null;

  const id = value.id;
  const description = value.description;
  const usage = value.usage;

  if (!isNonEmptyString(id) || id.length > TEXT_CHAR_LIMIT) return null;
  if (
    typeof description !== "string" ||
    description.trim() === "" ||
    description.length > TEXT_CHAR_LIMIT
  ) {
    return null;
  }
  if (usage !== null && !isBoundedText(usage, TEXT_CHAR_LIMIT)) return null;

  return { id, description, usage };
}

/**
 * Narrow one target's snapshot.
 *
 * A malformed element is refused rather than dropped: this side rebuilds the
 * reading the child stated, and silently deleting one command would make the
 * panel offer a different set than the runtime declared.
 *
 * @param value the untrusted field
 * @returns the snapshot, or the reason it was refused
 */
function narrowSnapshot(value: unknown): NarrowResult<ModCatalogSnapshot> {
  if (!isRecord(value)) return refuse("mod command reading is not an object");

  const target = narrowTarget(value.target);

  if (!target.ok) return refuse(target.reason);

  const connection = value.connection;
  const commands = value.commands;
  const blocked = value.blocked;
  const repeated = value.repeated;

  if (!isGeneration(connection))
    return refuse("mod command reading.connection is not a generation");
  if (!Array.isArray(commands) || commands.length > LIST_LIMIT) {
    return refuse("mod command reading.commands is not a list");
  }
  if (!Array.isArray(blocked) || blocked.length > LIST_LIMIT) {
    return refuse("mod command reading.blocked is not a list");
  }
  if (
    !Array.isArray(repeated) ||
    repeated.length > LIST_LIMIT ||
    repeated.some((id: unknown) => !isNonEmptyString(id))
  ) {
    return refuse("mod command reading.repeated is not a list of ids");
  }

  const narrowedCommands: ModCatalogSnapshot["commands"][number][] = [];
  const narrowedBlocked: ModCatalogSnapshot["blocked"][number][] = [];

  for (const item of commands) {
    const command = readCommand(item);

    if (command === null) return refuse("mod command reading.commands carries an unreadable entry");

    narrowedCommands.push(command);
  }

  for (const item of blocked) {
    const command = readCommand(item);

    if (command === null) return refuse("mod command reading.blocked carries an unreadable entry");

    narrowedBlocked.push({ ...command, reason: "reserved-name" });
  }

  return {
    ok: true,
    message: {
      target: target.message,
      connection,
      commands: narrowedCommands,
      blocked: narrowedBlocked,
      repeated: [...repeated],
    },
  };
}

/**
 * Narrow one reading.
 *
 * @param value the untrusted field
 * @returns the reading, or the reason it was refused
 */
function narrowReading(value: unknown): NarrowResult<ModCommandIpcReading> {
  if (!isRecord(value)) return refuse("mod command reading reply is not an object");

  if (value.kind === "unreadable") return { ok: true, message: { kind: "unreadable" } };
  if (value.kind === "unstated") return { ok: true, message: { kind: "unstated" } };

  if (value.kind !== "snapshot") return refuse("mod command reading reply has an unknown state");

  const snapshot = narrowSnapshot(value.snapshot);

  if (!snapshot.ok) return refuse(snapshot.reason);

  return { ok: true, message: { kind: "snapshot", snapshot: snapshot.message } };
}

/**
 * Narrow the optional request id and engine text a refusal or unknown carries.
 *
 * @param requestId the untrusted request id, when present
 * @param engineText the untrusted engine words, when present
 * @returns the fields, or the reason one of them is not
 */
function narrowOptionalText(
  requestId: unknown,
  engineText: unknown,
): NarrowResult<{ readonly requestId?: string; readonly engineText?: string }> {
  if (
    requestId !== undefined &&
    (!isNonEmptyString(requestId) || requestId.length > ID_CHAR_LIMIT)
  ) {
    return refuse("mod command outcome.requestId is not an id");
  }

  if (engineText !== undefined && !isBoundedText(engineText, TEXT_CHAR_LIMIT * LIST_LIMIT)) {
    return refuse("mod command outcome.engineText is not text");
  }

  return {
    ok: true,
    message: {
      ...(requestId === undefined ? {} : { requestId: requestId as string }),
      ...(engineText === undefined ? {} : { engineText: engineText as string }),
    },
  };
}

/**
 * Narrow one settled, refused or unknown outcome.
 *
 * Every field is rebuilt explicitly: the child and the host share this shape, and
 * a spread of the untrusted object would let a field neither side documented
 * reach the panel.
 *
 * @param value the untrusted field
 * @returns the outcome, or the reason it was refused
 */
function narrowOutcome(value: unknown): NarrowResult<ModCommandOutcome> {
  if (!isRecord(value)) return refuse("mod command outcome is not an object");

  const commandId = value.commandId;
  const state = value.state;

  if (!isNonEmptyString(commandId) || commandId.length > TEXT_CHAR_LIMIT) {
    return refuse("mod command outcome.commandId is not an id");
  }

  if (state === "completed") {
    const requestId = value.requestId;
    const output = value.output;
    const declaration = value.declaration;

    if (!isNonEmptyString(requestId) || requestId.length > ID_CHAR_LIMIT) {
      return refuse("mod command outcome.requestId is not an id");
    }

    if (!isBoundedText(output, TEXT_CHAR_LIMIT * LIST_LIMIT)) {
      return refuse("mod command outcome.output is not text");
    }

    if (value.settlement !== "receipt") {
      return refuse("mod command outcome.settlement is not a receipt");
    }

    if (declaration !== "unchanged" && declaration !== "withdrawn") {
      return refuse("mod command outcome.declaration is not a known state");
    }

    return {
      ok: true,
      message: {
        state: "completed",
        requestId,
        commandId,
        output,
        settlement: "receipt",
        declaration,
      },
    };
  }

  const code = value.code;
  const detail = value.detail;

  if (!oneOf(MOD_COMMAND_FAILURE_CODES, code)) {
    return refuse("mod command outcome.code is not a known failure");
  }

  if (!isBoundedText(detail, TEXT_CHAR_LIMIT * LIST_LIMIT)) {
    return refuse("mod command outcome.detail is not text");
  }

  const extra = narrowOptionalText(value.requestId, value.engineText);

  if (!extra.ok) return refuse(extra.reason);

  if (state === "refused") {
    if (typeof value.sent !== "boolean") {
      return refuse("mod command outcome.sent is not a boolean");
    }

    return {
      ok: true,
      message: {
        state: "refused",
        code: code as ModCommandFailureCode,
        detail,
        commandId,
        sent: value.sent,
        ...extra.message,
      },
    };
  }

  if (state !== "unknown") return refuse("mod command outcome has an unknown state");

  if (value.sent !== true) {
    return refuse("mod command outcome.sent is not true for an unknown outcome");
  }

  return {
    ok: true,
    message: {
      state: "unknown",
      code: code as ModCommandFailureCode,
      detail,
      commandId,
      sent: true,
      ...extra.message,
    },
  };
}

/**
 * Narrow one host-to-core mod command invoke.
 *
 * @param raw the candidate message
 * @returns the message, or the reason it was refused
 */
export function narrowModCommandInvoke(
  raw: Record<string, unknown>,
): NarrowResult<ModCommandInvoke> {
  const callId = raw.callId;

  if (!isNonEmptyString(callId) || callId.length > ID_CHAR_LIMIT) {
    return refuse("mod.command.invoke.callId is not an id");
  }

  if (!oneOf(MOD_COMMAND_OPS, raw.op)) {
    return refuse("mod.command.invoke.op is not a known operation");
  }

  const target = narrowTarget(raw.target);

  if (!target.ok) return refuse(target.reason);

  if (raw.op === "read") {
    return {
      ok: true,
      message: { kind: MOD_COMMAND_INVOKE_KIND, callId, op: "read", target: target.message },
    };
  }

  const connection = raw.connection;
  const declaration = narrowDeclaration(raw.declaration);
  const args = raw.args;

  if (!isGeneration(connection)) {
    return refuse("mod.command.invoke.connection is not a generation");
  }

  if (!declaration.ok) return refuse(declaration.reason);

  if (!isBoundedText(args, ARGS_CHAR_LIMIT)) {
    return refuse("mod.command.invoke.args is not bounded text");
  }

  return {
    ok: true,
    message: {
      kind: MOD_COMMAND_INVOKE_KIND,
      callId,
      op: "run",
      target: target.message,
      connection,
      declaration: declaration.message,
      args,
    },
  };
}

/**
 * Narrow one core-to-host mod command reply.
 *
 * @param raw the candidate message
 * @returns the message, or the reason it was refused
 */
export function narrowModCommandReply(raw: Record<string, unknown>): NarrowResult<ModCommandReply> {
  const callId = raw.callId;

  if (!isNonEmptyString(callId) || callId.length > ID_CHAR_LIMIT) {
    return refuse("mod.command.reply.callId is not an id");
  }

  if (!oneOf(MOD_COMMAND_OPS, raw.op)) {
    return refuse("mod.command.reply.op is not a known operation");
  }

  if (raw.ok === false) {
    const reason = raw.reason;

    if (!isNonEmptyString(reason) || reason.length > TEXT_CHAR_LIMIT * LIST_LIMIT) {
      return refuse("mod.command.reply.reason is not text");
    }

    return {
      ok: true,
      message: { kind: MOD_COMMAND_REPLY_KIND, callId, op: raw.op, ok: false, reason },
    };
  }

  if (raw.ok !== true) {
    return refuse("mod.command.reply.ok is not a boolean");
  }

  if (raw.op === "read") {
    const reading = narrowReading(raw.reading);

    if (!reading.ok) return refuse(reading.reason);

    return {
      ok: true,
      message: {
        kind: MOD_COMMAND_REPLY_KIND,
        callId,
        op: "read",
        ok: true,
        reading: reading.message,
      },
    };
  }

  const outcome = narrowOutcome(raw.outcome);

  if (!outcome.ok) return refuse(outcome.reason);

  return {
    ok: true,
    message: {
      kind: MOD_COMMAND_REPLY_KIND,
      callId,
      op: "run",
      ok: true,
      outcome: outcome.message,
    },
  };
}
