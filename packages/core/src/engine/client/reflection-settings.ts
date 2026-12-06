/**
 * Sleep-time reflection settings: the read and the write `/memory config` needs.
 *
 * ## What the engine answers
 *
 * `settings.getReflection` reads the per-agent record the engine keeps for its
 * sleep-time reflection: when it fires, how many steps it waits, and the optional
 * limits. `settings.setReflection` takes a patch and answers the scope it wrote
 * plus the record the engine now holds. Both are agent-scoped, so every request
 * carries the runtime scope and neither is a property of the process.
 *
 * ## Why the decoder accepts three shapes
 *
 * A reply reaches this module by one of two routes. Over the raw channel the
 * engine answers `{ success, reflection_settings, scope? }` with the verdict
 * present; through a shell's command layer the transport answers an unsuccessful
 * frame as a classified failure and forwards only the payload of a successful
 * correlated answer, so `reflection_settings` with no `success` member is the
 * ordinary shape. The decoder therefore treats the verdict as **optional**:
 *
 * - an explicit `false`, or a non-empty `error` sentence with no verdict, is a
 *   refusal and keeps the engine's own words;
 * - a non-boolean verdict is unreadable;
 * - otherwise the record is decoded.
 *
 * The record's own members follow up the contract rather than the reply's mood.
 * `agent_id`, `trigger`, `step_count`, `merge` and `merge_instructions` are
 * required, so a reply missing one is unreadable instead of half a setting; the
 * four optional members are kept as `null` when the engine did not send them,
 * because "not reported" and "reported as zero" are different facts and this
 * package must not invent the second. An empty `merge_instructions` is a
 * reading, not an absent one: the engine really does store the empty string.
 *
 * ## Why a write is followed by a read
 *
 * `settings.setReflection` answers the record it now holds, and the surface that
 * shows "what the engine holds" must not print the request back as if it were
 * the state. This module therefore sends a fresh `settings.getReflection` after
 * the patch and reports that answer as the value; the patch reply's own record is
 * kept only as the fallback for when the read could not be made, so a write can
 * never be dressed up as a confirmed state it did not confirm.
 *
 * No wire id, frame type or event name appears below: each action names a
 * capability, and the send path resolves the wire.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import type { EngineClientErrorCode } from "./errors.js";
import type { CommandRequest, CommandResult, RuntimeScope } from "./types.js";

/* Constants ---------------------------------------------------------------- */

/** The two capabilities this module sends, named once. */
export const REFLECTION_SETTINGS_CAPABILITIES = {
  read: "settings.getReflection",
  write: "settings.setReflection",
} as const;

/** The three firing modes the contract declares, in wire order. */
export const REFLECTION_TRIGGERS = ["off", "step-count", "compaction-event"] as const;

/** One firing mode. */
export type ReflectionTrigger = (typeof REFLECTION_TRIGGERS)[number];

/** The three settings stores a write can name. */
export const REFLECTION_SETTINGS_SCOPES = ["local_project", "global", "both"] as const;

/** One store a write can be aimed at. */
export type ReflectionSettingsScope = (typeof REFLECTION_SETTINGS_SCOPES)[number];

/** The two values of the deprecated `merge` member, kept for the wire's sake. */
export const REFLECTION_MERGE_MODES = ["auto", "explicit"] as const;

/** Longest scope id this module forwards; longer values are refused. */
export const REFLECTION_SCOPE_ID_MAX_LENGTH = 256;

/* What the surface reads ---------------------------------------------------- */

/**
 * The agent and conversation a reflection request is bound to.
 *
 * Both ids are sent as the request's own runtime scope. The settings are per
 * agent, but the engine keys a scoped frame by the pair, so a frame without a
 * conversation id is not answered at all.
 */
export interface ReflectionScope {
  /** The agent whose settings these are. */
  readonly agentId: string;
  /** The conversation the request rides on. */
  readonly conversationId: string;
}

/**
 * One stored reflection record, as the engine reported it.
 *
 * The required members are the contract's; the optional ones are `null` when the
 * engine did not send them, never a default this build made up.
 */
export interface ReflectionSettingsReading {
  /** The agent the record belongs to, as the engine named it. */
  readonly agentId: string;
  /** When the reflection fires. */
  readonly trigger: ReflectionTrigger;
  /** How many steps it waits in the `step-count` mode. */
  readonly stepCount: number;
  /** Run a reflection after a compaction, or `null` when not reported. */
  readonly onCompaction: boolean | null;
  /** Fire on a user-message interval, or `null` when not reported. */
  readonly everyUserMessages: number | null;
  /** Delete the session after a successful reflection, or `null` when not reported. */
  readonly deleteSessionOnSuccess: boolean | null;
  /** The reflection's own budget in minutes, or `null` when not reported. */
  readonly timeoutMinutes: number | null;
  /** The deprecated merge mode the engine still echoes. */
  readonly merge: string;
  /** The deprecated merge instruction the engine still echoes. */
  readonly mergeInstructions: string;
}

/**
 * The patch a write sends.
 *
 * `trigger` and `step_count` are required by the contract, so every write states
 * both; the four optional members are sent only when the caller supplies them and
 * the engine keeps its stored value for the ones omitted.
 */
export interface ReflectionSettingsPatch {
  /** When the reflection fires. */
  readonly trigger: ReflectionTrigger;
  /** How many steps it waits in the `step-count` mode. */
  readonly stepCount: number;
  /** Run a reflection after a compaction. */
  readonly onCompaction?: boolean;
  /** Fire on a user-message interval. */
  readonly everyUserMessages?: number;
  /** Delete the session after a successful reflection. */
  readonly deleteSessionOnSuccess?: boolean;
  /** The reflection's own budget in minutes. */
  readonly timeoutMinutes?: number;
}

/** What a write answered, once it has been read back. */
export interface ReflectionWriteReading {
  /** The store the engine said it wrote. */
  readonly scope: ReflectionSettingsScope;
  /** The record the engine holds: a fresh read when one answered. */
  readonly settings: ReflectionSettingsReading | null;
  /** Whether `settings` came from a read made after the write. */
  readonly confirmed: boolean;
}

/* Failures and results ------------------------------------------------------ */

/** Why an action or a decode produced no value. */
export type ReflectionSettingsFailureReason =
  "invalid-input" | "invalid-scope" | "malformed-reply" | "command-failed" | "refused";

/** `reason` classifies; `message` is display text and `engineText` verbatim. */
export interface ReflectionSettingsFailure {
  /** The branch key a surface switches on. */
  readonly reason: ReflectionSettingsFailureReason;
  /** The transport code behind the classification, when one exists. */
  readonly clientCode: EngineClientErrorCode | null;
  /** One English ASCII sentence for logs; never the reader's line. */
  readonly message: string;
  /** The engine's own words, untrusted and shown only as text. */
  readonly engineText: string | null;
}

/** Every action answers with this union; none of them rejects. */
export type ReflectionSettingsResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ReflectionSettingsFailure };

/** A decode either produced a value or names the member it could not read. */
export type ReflectionDecoded<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

/* Small readers ------------------------------------------------------------- */

/** A plain object, or `null`. Local so this module imports no sibling helper. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A string, empty included, or `null` when it is not a string. */
function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A non-empty string, or `null`. */
function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** A finite, non-negative, safe integer, or `null`. */
function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** One declared enum member, or `null`. */
function readEnum<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

/** @param detail the English diagnostic @returns the failure value */
function failure(
  reason: ReflectionSettingsFailureReason,
  message: string,
  clientCode: EngineClientErrorCode | null = null,
  engineText: string | null = null,
): ReflectionSettingsFailure {
  return { reason, clientCode, message, engineText };
}

/** A reply this build could not read; never echoes the payload. */
function malformedReply<T>(problem: string): ReflectionSettingsResult<T> {
  return {
    ok: false,
    error: failure(
      "malformed-reply",
      `the engine reply could not be read (${problem}); no value was assumed`,
    ),
  };
}

/** A refusal, with the engine's sentence when it wrote one. */
function refused<T>(engineText: string | null, what: string): ReflectionSettingsResult<T> {
  return {
    ok: false,
    error: failure(
      "refused",
      engineText === null ? `the engine declined to ${what}` : `the engine refused to ${what}`,
      null,
      engineText,
    ),
  };
}

/* Decoding ------------------------------------------------------------------ */

/**
 * Decode one optional boolean member.
 *
 * @param value the member, or `undefined`
 * @param where the member's name, for the problem
 * @returns the value, `null` when absent, or the problem
 */
function readOptionalFlag(value: unknown, where: string): ReflectionDecoded<boolean | null> {
  if (value === undefined) return { ok: true, value: null };
  if (typeof value !== "boolean") return { ok: false, problem: where };
  return { ok: true, value };
}

/**
 * Decode one optional count member.
 *
 * @param value the member, or `undefined`
 * @param where the member's name, for the problem
 * @returns the value, `null` when absent, or the problem
 */
function readOptionalCount(value: unknown, where: string): ReflectionDecoded<number | null> {
  if (value === undefined) return { ok: true, value: null };
  const count = readCount(value);
  return count === null ? { ok: false, problem: where } : { ok: true, value: count };
}

/**
 * Decode one stored reflection record.
 *
 * Every required member is required: a missing one is an unreadable record, not
 * a record with a hole. The optional members are read only when the engine sent
 * them and stay `null` otherwise, so the surface can say "not reported" instead
 * of showing a zero it invented.
 *
 * @param value the reply's `reflection_settings` member
 * @returns the record, or the first member that could not be read
 */
export function decodeReflectionSettings(
  value: unknown,
): ReflectionDecoded<ReflectionSettingsReading> {
  const record = asRecord(value);
  if (record === null) return { ok: false, problem: "reflection_settings" };

  const agentId = readText(record["agent_id"]);
  if (agentId === null) return { ok: false, problem: "agent_id" };

  const trigger = readEnum(record["trigger"], REFLECTION_TRIGGERS);
  if (trigger === null) return { ok: false, problem: "trigger" };

  const stepCount = readCount(record["step_count"]);
  if (stepCount === null) return { ok: false, problem: "step_count" };

  const merge = readString(record["merge"]);
  if (merge === null) return { ok: false, problem: "merge" };

  const mergeInstructions = readString(record["merge_instructions"]);
  if (mergeInstructions === null) return { ok: false, problem: "merge_instructions" };

  const onCompaction = readOptionalFlag(record["onCompaction"], "onCompaction");
  if (!onCompaction.ok) return onCompaction;

  const everyUserMessages = readOptionalCount(record["everyUserMessages"], "everyUserMessages");
  if (!everyUserMessages.ok) return everyUserMessages;

  const deleteSessionOnSuccess = readOptionalFlag(
    record["deleteSessionOnSuccess"],
    "deleteSessionOnSuccess",
  );
  if (!deleteSessionOnSuccess.ok) return deleteSessionOnSuccess;

  const timeoutMinutes = readOptionalCount(record["timeoutMinutes"], "timeoutMinutes");
  if (!timeoutMinutes.ok) return timeoutMinutes;

  return {
    ok: true,
    value: {
      agentId,
      trigger,
      stepCount,
      onCompaction: onCompaction.value,
      everyUserMessages: everyUserMessages.value,
      deleteSessionOnSuccess: deleteSessionOnSuccess.value,
      timeoutMinutes: timeoutMinutes.value,
      merge,
      mergeInstructions,
    },
  };
}

/**
 * Read one reply's verdict and payload.
 *
 * Shared by the read and the write so the two cannot disagree about what a
 * refusal is. The payload member is required in every arm: a reply that carries
 * a verdict but no record is unreadable, and a record the decoder cannot read is
 * unreadable too.
 *
 * @param data the command answer body
 * @param what the operation's name, for the refusal sentence
 * @returns the record (or `null` when the engine reported none), or the failure
 */
function readPayload(
  data: unknown,
  what: string,
): ReflectionSettingsResult<ReflectionSettingsReading | null> {
  const record = asRecord(data);
  if (record === null) return malformedReply("payload");

  const success = record["success"];
  if (success !== undefined && typeof success !== "boolean") {
    return malformedReply("success flag");
  }

  const text = readText(record["error"]);

  if (success === false || (success === undefined && text !== null)) {
    return refused(text, what);
  }

  if (!Object.hasOwn(record, "reflection_settings")) {
    return malformedReply("reflection_settings");
  }

  const raw = record["reflection_settings"];
  if (raw === null) return { ok: true, value: null };

  const decoded = decodeReflectionSettings(raw);
  return decoded.ok ? { ok: true, value: decoded.value } : malformedReply(decoded.problem);
}

/**
 * Decode the answer to one read.
 *
 * @param data the command answer body
 * @returns the record the engine holds (or `null`), or the failure
 */
export function decodeReflectionReadReply(
  data: unknown,
): ReflectionSettingsResult<ReflectionSettingsReading | null> {
  return readPayload(data, "read the sleep-time reflection settings");
}

/**
 * Decode the answer to one write.
 *
 * The echoed scope is required by the contract: a write whose store cannot be
 * read is not a confirmation. The record is required in the same way, so a
 * receipt without one is unreadable rather than "nothing stored".
 *
 * @param data the command answer body
 * @returns the store and record the engine reported, or the failure
 */
export function decodeReflectionWriteReply(data: unknown): ReflectionSettingsResult<{
  readonly scope: ReflectionSettingsScope;
  readonly settings: ReflectionSettingsReading | null;
}> {
  const record = asRecord(data);
  if (record === null) return malformedReply("payload");

  const payload = readPayload(data, "write the sleep-time reflection settings");
  if (!payload.ok) return payload;

  const scope = readEnum(record["scope"], REFLECTION_SETTINGS_SCOPES);
  if (scope === null) return malformedReply("scope");

  return { ok: true, value: { scope, settings: payload.value } };
}

/* Caller values ------------------------------------------------------------- */

/** @param value one id @param what what the id is, for the refusal @returns the id, or the refusal */
function boundedId(value: unknown, what: string): ReflectionSettingsResult<string> {
  if (typeof value !== "string" || value.trim() === "") {
    return {
      ok: false,
      error: failure("invalid-input", `a non-empty ${what} is required`),
    };
  }

  if (value.length > REFLECTION_SCOPE_ID_MAX_LENGTH) {
    return {
      ok: false,
      error: failure(
        "invalid-input",
        `the ${what} is longer than ${String(REFLECTION_SCOPE_ID_MAX_LENGTH)} characters`,
      ),
    };
  }

  return { ok: true, value };
}

/**
 * Bind one scope to a runtime scope, or refuse it.
 *
 * An out-of-range or malformed id is refused here, before any request: the
 * engine would refuse it too, and a local refusal cannot be mistaken for a
 * statement about a stored value.
 *
 * @param scope the caller's scope
 * @returns the runtime scope to send, or the refusal
 */
function bindScope(
  scope: ReflectionScope,
):
  | { readonly ok: true; readonly runtime: RuntimeScope }
  | { readonly ok: false; readonly error: ReflectionSettingsFailure } {
  const agentId = boundedId(scope.agentId, "scope agent id");
  if (!agentId.ok) {
    return { ok: false, error: failure("invalid-scope", agentId.error.message) };
  }

  const conversationId = boundedId(scope.conversationId, "scope conversation id");
  if (!conversationId.ok) {
    return { ok: false, error: failure("invalid-scope", conversationId.error.message) };
  }

  return {
    ok: true,
    runtime: { agent_id: agentId.value, conversation_id: conversationId.value },
  };
}

/** One optional patch member, as the caller stated it. */
type PatchField = Exclude<keyof ReflectionSettingsPatch, "trigger" | "stepCount">;

/**
 * Read one caller patch.
 *
 * The two required members are checked first, then each optional member the
 * caller actually supplied. A malformed member is refused before the send, so a
 * typo cannot become a write the engine had to reject.
 *
 * @param value the caller's patch
 * @returns the wire patch, or the refusal
 */
export function readReflectionPatch(
  value: unknown,
): ReflectionSettingsResult<CapabilityInput<"settings.setReflection">> {
  const record = asRecord(value);
  if (record === null) {
    return {
      ok: false,
      error: failure("invalid-input", "the reflection settings patch must be an object"),
    };
  }

  const trigger = readEnum(record["trigger"], REFLECTION_TRIGGERS);
  if (trigger === null) {
    return {
      ok: false,
      error: failure(
        "invalid-input",
        `the reflection trigger must be one of ${REFLECTION_TRIGGERS.join(", ")}`,
      ),
    };
  }

  const stepCount = readCount(record["stepCount"]);
  if (stepCount === null) {
    return {
      ok: false,
      error: failure("invalid-input", "the step count must be a non-negative whole number"),
    };
  }

  const patch: {
    trigger: ReflectionTrigger;
    step_count: number;
    on_compaction?: boolean;
    every_user_messages?: number;
    delete_session_on_success?: boolean;
    timeout_minutes?: number;
  } = { trigger, step_count: stepCount };

  const flags: readonly {
    readonly from: PatchField;
    readonly wire: "on_compaction" | "delete_session_on_success";
  }[] = [
    { from: "onCompaction", wire: "on_compaction" },
    { from: "deleteSessionOnSuccess", wire: "delete_session_on_success" },
  ];

  for (const { from, wire } of flags) {
    const supplied = record[from];
    if (supplied === undefined) continue;
    if (typeof supplied !== "boolean") {
      return {
        ok: false,
        error: failure("invalid-input", `\`${from}\` must be a boolean`),
      };
    }
    patch[wire] = supplied;
  }

  const counts: readonly {
    readonly from: PatchField;
    readonly wire: "every_user_messages" | "timeout_minutes";
  }[] = [
    { from: "everyUserMessages", wire: "every_user_messages" },
    { from: "timeoutMinutes", wire: "timeout_minutes" },
  ];

  for (const { from, wire } of counts) {
    const supplied = record[from];
    if (supplied === undefined) continue;
    const count = readCount(supplied);
    if (count === null) {
      return {
        ok: false,
        error: failure("invalid-input", `\`${from}\` must be a non-negative whole number`),
      };
    }
    patch[wire] = count;
  }

  return { ok: true, value: { settings: patch } };
}

/* The command path ---------------------------------------------------------- */

/** The engine's own sentence inside a classified rejection, or `null`. */
function refusedTextOf(error: { code: string; detail: string }): string | null {
  if (error.code !== "REJECTED") return null;
  return /^the engine refused request [^:\s]+: (.*)$/s.exec(error.detail)?.[1] ?? null;
}

/** The engine client surface (or a shell adapter) these actions need. */
export interface ReflectionSettingsPort {
  /** Send one command and classify nothing; the actions do that. */
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
}

/** The two verbs a settings surface injects. Every method resolves. */
export interface ReflectionSettingsActions {
  /** Read the record the engine holds for `scope`. Never rejects. */
  readonly read: (
    scope: ReflectionScope,
  ) => Promise<ReflectionSettingsResult<ReflectionSettingsReading | null>>;
  /**
   * Write `patch` for `scope` and read the record back.
   *
   * The value is the engine's own answer after the write: the re-read when it
   * answered, and the write's own record otherwise. Never rejects.
   */
  readonly write: (
    scope: ReflectionScope,
    patch: ReflectionSettingsPatch,
  ) => Promise<ReflectionSettingsResult<ReflectionWriteReading>>;
}

/** One send, with the port's throw contained and a rejection classified. */
async function send(
  port: ReflectionSettingsPort,
  request: CommandRequest,
): Promise<
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: ReflectionSettingsFailure }
> {
  let result: CommandResult;

  try {
    result = await port.send(request);
  } catch {
    return {
      ok: false,
      error: failure("command-failed", "the command port threw instead of answering"),
    };
  }

  if (result.ok) return { ok: true, data: result.data };

  const refusedText = refusedTextOf(result.error);

  return {
    ok: false,
    error: failure(
      "command-failed",
      result.error.detail,
      result.error.code,
      result.error.engineText ?? refusedText,
    ),
  };
}

/**
 * Build the two actions over one command port.
 *
 * The returned object keeps no state: the port is the only thing it captures, so
 * no record is cached and no request is retried.
 *
 * @param port the channel (or a shell's command adapter)
 * @returns the record read and the patch write
 */
export function createReflectionSettings(port: ReflectionSettingsPort): ReflectionSettingsActions {
  return {
    async read(scope) {
      const bound = bindScope(scope);
      if (!bound.ok) return { ok: false, error: bound.error };

      const outcome = await send(port, {
        capability: REFLECTION_SETTINGS_CAPABILITIES.read,
        body: {} satisfies CapabilityInput<"settings.getReflection">,
        runtime: bound.runtime,
      });

      return outcome.ok ? decodeReflectionReadReply(outcome.data) : outcome;
    },

    async write(scope, patch) {
      const bound = bindScope(scope);
      if (!bound.ok) return { ok: false, error: bound.error };

      const typed = readReflectionPatch(patch);
      if (!typed.ok) return typed;

      const receipt = await send(port, {
        capability: REFLECTION_SETTINGS_CAPABILITIES.write,
        body: typed.value satisfies CapabilityInput<"settings.setReflection">,
        runtime: bound.runtime,
      });

      if (!receipt.ok) return receipt;

      const written = decodeReflectionWriteReply(receipt.data);
      if (!written.ok) return written;

      const reread = await send(port, {
        capability: REFLECTION_SETTINGS_CAPABILITIES.read,
        body: {} satisfies CapabilityInput<"settings.getReflection">,
        runtime: bound.runtime,
      });

      if (!reread.ok) {
        // The patch was accepted; the read that would confirm it was not. The
        // receipt's own record is the only state this build can report, and it
        // is reported as unconfirmed so a surface cannot call it the outcome.
        return {
          ok: true,
          value: { scope: written.value.scope, settings: written.value.settings, confirmed: false },
        };
      }

      const decoded = decodeReflectionReadReply(reread.data);
      if (!decoded.ok) {
        return {
          ok: true,
          value: { scope: written.value.scope, settings: written.value.settings, confirmed: false },
        };
      }

      return {
        ok: true,
        value: { scope: written.value.scope, settings: decoded.value, confirmed: true },
      };
    },
  };
}
