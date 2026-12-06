/**
 * The vector-index settings actions: config, device, connection and profiles.
 *
 * ## Why the index lifecycle does not own these
 *
 * The index module covers switch, build, cancel and the status read that
 * summarises them. The same product surface also exposes the *stored* settings
 * behind that lifecycle: the resolved config keys, the device the last build
 * recorded, the connection patch, and the stored spaces a reader can select, pin
 * or delete. They have their own payloads and their own read-back rules, so they
 * live here over the same command port and failure vocabulary; the payload shapes
 * and decoders are in `embedding-settings-codec.ts`.
 *
 * ## The rules this module keeps
 *
 * - **A write is read back before it is reported as applied.** Every write sends
 *   its request, then reads the state the receipt claims through the ordinary
 *   read verb; the value handed to a page is the read-back, never the receipt. A
 *   read-back that fails says the effect is unknown, because "sent" is not
 *   "applied".
 * - **A malformed answer is a failure, never an empty config.** A successful read
 *   this build cannot decode is refused as unreadable; a page is never given
 *   defaults the engine did not state.
 * - **A refusal is classified.** The engine's "no runtime port for this scope"
 *   token is `runtime-unavailable`, an explicit `success: false` is `refused`,
 *   and an unreadable payload is `malformed-reply`.
 * - **Scope is explicit.** Every request carries the runtime scope, and a scope
 *   that names another agent than the port's own is refused before it is sent.
 *
 * No wire id, frame type or event name appears below: each action names a
 * capability, and the send path resolves the wire.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import type { EngineClientErrorCode } from "./errors.js";
import { asRecord, decodeCalibration, readCount, readText } from "./recall-evidence.js";
import { RECALL_NO_RUNTIME_PORT, type RecallScope } from "./recall-settings.js";
import {
  boundedId,
  decodeEmbeddingConfig,
  decodeEmbeddingConfigRows,
  decodeEmbeddingDevice,
  decodeEmbeddingProfiles,
  profileSelector,
  readConnectPatch,
  readKnobWrite,
} from "./embedding-settings-codec.js";
import type {
  EmbeddingBackend,
  EmbeddingCalibration,
  EmbeddingConfig,
  EmbeddingConfigRow,
  EmbeddingDecodeProblem,
  EmbeddingDevice,
  EmbeddingEndpoint,
  EmbeddingGpuRole,
  EmbeddingProfile,
  EmbeddingQuantization,
} from "./embedding-settings-codec.js";
import type { Channel, CommandRequest, CommandResult, RuntimeScope } from "./types.js";

/* What the page sees ------------------------------------------------------- */

/** The agent and conversation a vector-index request is bound to. */
export type EmbeddingScope = RecallScope;

/** Why one answer produced no value. */
export type EmbeddingFailureReason =
  | "invalid-input"
  | "scope-mismatch"
  | "malformed-reply"
  | "command-failed"
  | "runtime-unavailable"
  | "refused"
  /** The write was sent but the state it claims could not be read back. */
  | "readback-unconfirmed";

/** `reason` classifies; `message` is display text and `engineText` verbatim. */
export interface EmbeddingFailure {
  readonly reason: EmbeddingFailureReason;
  readonly clientCode: EngineClientErrorCode | null;
  readonly message: string;
  readonly engineText: string | null;
}

/** Every action answers with this union; none of them rejects. */
export type EmbeddingResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: EmbeddingFailure };

/** The config read: the resolved settings and the knob rows that came with them. */
export interface EmbeddingConfigReading {
  readonly config: EmbeddingConfig;
  readonly keys: readonly EmbeddingConfigRow[];
}

/** What a config write answers, after its read-back. */
export interface EmbeddingConfigWriteReading extends EmbeddingConfigReading {
  /** True when the written value invalidated the stored space. */
  readonly requiresRebuild: boolean;
}

/** What the connect verb answers, after its read-back. */
export interface EmbeddingConnectReading extends EmbeddingConfigWriteReading {
  /** The space the merged settings address, or `null` when no id resolved. */
  readonly spaceId: string | null;
}

/** What a profile selection answers, after its read-back. */
export interface EmbeddingSelectReading extends EmbeddingConfigWriteReading {
  /** The engine's reason when it accepted the request but did not select. */
  readonly reason: string | null;
}

/** What the device test answers. */
export interface EmbeddingTestReading {
  /** The measured calibration pass, or `null` when the engine measured none. */
  readonly calibration: EmbeddingCalibration | null;
}

/** What a delete answers, after the profile list was read again. */
export interface EmbeddingDeleteReading {
  readonly profiles: readonly EmbeddingProfile[];
  /** Spaces removed; `0` when the request was only a preview. */
  readonly removedSpaces: number;
  readonly requiresRebuild: boolean;
  /** True when the destructive call needs `confirm: true` to proceed. */
  readonly requiresConfirmation: boolean;
  /** The engine's preview of what a confirmed call would remove. */
  readonly preview: string | null;
}

/* Requests ----------------------------------------------------------------- */

/** Which space a select, pin or delete names; at least one field is required. */
export interface EmbeddingProfileTarget {
  /** The 1-based row number from the list. */
  readonly index?: number;
  /** The stable space id, as an alternative to the row number. */
  readonly spaceId?: string;
}

/** Which stored spaces a delete removes; omitted means `current`. */
export type EmbeddingProfileDeleteScope = "current" | "all" | "model";

/** One delete request, before validation. */
export interface EmbeddingDeleteRequest extends EmbeddingProfileTarget {
  readonly scope?: EmbeddingProfileDeleteScope;
  /**
   * The destructive call needs this. Without it the engine answers a preview, so
   * a caller that has not asked the reader first gets words, not a removal.
   */
  readonly confirm?: boolean;
}

/** One set of settings to merge in, as the connect verb accepts it. */
export interface EmbeddingConnectPatch {
  readonly enabled?: boolean;
  readonly backend?: EmbeddingBackend;
  readonly model?: string;
  readonly endpoint?: EmbeddingEndpoint | null;
  readonly apiKey?: string;
  readonly weight?: number;
  readonly candidateDepth?: number;
  readonly chunkTarget?: number;
  readonly chunkMax?: number;
  readonly chunkOverlap?: number;
  readonly maxChunksPerMessage?: number;
  readonly threads?: number;
  readonly gpu?: EmbeddingGpuRole;
  readonly quantization?: EmbeddingQuantization;
  readonly keepSpaces?: number;
}

/* The command port --------------------------------------------------------- */

/** What these actions need from the engine client. */
export type EmbeddingCommandPort = Pick<Channel, "agentId" | "send">;

/** The actions a settings page injects. */
export interface EmbeddingSettingsActions {
  /** Read the resolved config and its knob rows. */
  readonly readConfig: (scope: EmbeddingScope) => Promise<EmbeddingResult<EmbeddingConfigReading>>;
  /** Write one knob, then read the config back. */
  readonly writeConfig: (
    scope: EmbeddingScope,
    request: { readonly key: string; readonly value: number | string },
  ) => Promise<EmbeddingResult<EmbeddingConfigWriteReading>>;
  /** Read the device block the last build recorded, if any. */
  readonly readDevice: (scope: EmbeddingScope) => Promise<EmbeddingResult<EmbeddingDevice | null>>;
  /** Ask the engine to measure the device again. */
  readonly testDevice: (scope: EmbeddingScope) => Promise<EmbeddingResult<EmbeddingTestReading>>;
  /** Merge one settings patch in, then read the config back. */
  readonly connect: (
    scope: EmbeddingScope,
    patch: EmbeddingConnectPatch,
  ) => Promise<EmbeddingResult<EmbeddingConnectReading>>;
  /** List the stored spaces for this agent. */
  readonly listProfiles: (
    scope: EmbeddingScope,
  ) => Promise<EmbeddingResult<readonly EmbeddingProfile[]>>;
  /** Select one stored space, then read the config back. */
  readonly selectProfile: (
    scope: EmbeddingScope,
    target: EmbeddingProfileTarget,
  ) => Promise<EmbeddingResult<EmbeddingSelectReading>>;
  /** Delete stored spaces, then read the profile list again. */
  readonly deleteProfile: (
    scope: EmbeddingScope,
    request: EmbeddingDeleteRequest,
  ) => Promise<EmbeddingResult<EmbeddingDeleteReading>>;
  /** Pin or unpin one stored space, then read the profile list again. */
  readonly pinProfile: (
    scope: EmbeddingScope,
    request: EmbeddingProfileTarget & { readonly pinned: boolean },
  ) => Promise<EmbeddingResult<readonly EmbeddingProfile[]>>;
}

/* Failures ----------------------------------------------------------------- */

/**
 * One failure value, with every display string already decided.
 *
 * Exported for the space-reset module beside this one: it speaks the same
 * failure vocabulary over the same port, and a second copy of these four
 * constructors would let the two classifications drift.
 */
export function failure(
  reason: EmbeddingFailureReason,
  message: string,
  clientCode: EngineClientErrorCode | null = null,
  engineText: string | null = null,
): EmbeddingFailure {
  return { reason, clientCode, message, engineText };
}

/** A refused caller value; never echoes the value. */
export function invalidInput<T>(message: string): EmbeddingResult<T> {
  return { ok: false, error: failure("invalid-input", message) };
}

/** The failure for a reply this build could not read; never echoes the payload. */
export function malformed(problem: EmbeddingDecodeProblem): EmbeddingFailure {
  return failure(
    "malformed-reply",
    `the engine reply could not be read (${problem}); no value was assumed`,
  );
}

/** The result a malformed reply produces. */
export function malformedReply<T>(problem: EmbeddingDecodeProblem): EmbeddingResult<T> {
  return { ok: false, error: malformed(problem) };
}

/** The failure for a call the engine cannot serve: it has no runtime port. */
function noRuntimePort(
  read: boolean,
  engineText: string | null,
  clientCode: EngineClientErrorCode | null = null,
): EmbeddingFailure {
  return failure(
    "runtime-unavailable",
    read
      ? "the engine returned no vector-index settings for this scope; this is a failed read, not an unconfigured user"
      : "the engine has no vector-index runtime port for this scope; this is a failed command, not an unconfigured user",
    clientCode,
    engineText,
  );
}

/** The failure for a mutation the engine answered with `success: false`. */
export function mutationRefusal(
  engineText: string | null,
  refusedMessage: string,
): EmbeddingFailure {
  if (engineText === RECALL_NO_RUNTIME_PORT) return noRuntimePort(false, engineText);

  return failure("refused", engineText ?? refusedMessage, null, engineText);
}

/**
 * The failure a write gets when its read-back did not arrive.
 *
 * The write's receipt exists, so the honest answer is that the effect is unknown;
 * a page may offer a re-read but must not say the change applied.
 */
function unconfirmed(write: string): EmbeddingFailure {
  return failure(
    "readback-unconfirmed",
    `the engine answered the ${write} request but the state it claims could not be read back; the effect is unknown, so re-read before treating it as applied`,
  );
}

/* Scope and input validation ---------------------------------------------- */

/** The result of binding one scope to the port. */
export type BoundScope =
  | { readonly ok: true; readonly runtime: RuntimeScope }
  | { readonly ok: false; readonly error: EmbeddingFailure };

/** Bind a caller's scope to the port's own agent. */
export function bindScope(port: EmbeddingCommandPort, scope: EmbeddingScope): BoundScope {
  const agentId = boundedId(scope.agentId, "a scope agent id");

  if (!agentId.ok) return { ok: false, error: failure("invalid-input", agentId.message) };

  const conversationId = boundedId(scope.conversationId, "a scope conversation id");

  if (!conversationId.ok) {
    return { ok: false, error: failure("invalid-input", conversationId.message) };
  }

  if (agentId.value !== port.agentId) {
    return {
      ok: false,
      error: failure(
        "scope-mismatch",
        "the scope names a different agent than the channel this action is bound to",
      ),
    };
  }

  return {
    ok: true,
    runtime: { agent_id: agentId.value, conversation_id: conversationId.value },
  };
}

/* The command path --------------------------------------------------------- */

/** A command outcome before it is turned into an action's answer. */
export type CommandOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: EmbeddingFailure };

/**
 * The engine's words in the channel's `REJECTED` sentence, or `null`.
 *
 * The whole sentence must match: `the engine refused request <id>: <text>`.
 */
function refusedTextOf(error: { code: string; detail: string }): string | null {
  if (error.code !== "REJECTED") return null;

  return /^the engine refused request [^:\s]+: (.*)$/s.exec(error.detail)?.[1] ?? null;
}

/** Send one request, classify a rejection and keep the port's throw contained. */
export async function sendCommand(
  port: EmbeddingCommandPort,
  capability: CapabilityName,
  body: unknown,
  runtime: RuntimeScope,
  read: boolean,
): Promise<CommandOutcome> {
  let result: CommandResult;

  try {
    result = await port.send({ capability, body, runtime } satisfies CommandRequest);
  } catch {
    return {
      ok: false,
      error: failure("command-failed", "the command port threw instead of answering"),
    };
  }

  if (result.ok) return { ok: true, data: result.data };

  const refusedText = refusedTextOf(result.error);

  if (refusedText === RECALL_NO_RUNTIME_PORT) {
    return { ok: false, error: noRuntimePort(read, refusedText, result.error.code) };
  }

  const { detail, code, engineText } = result.error;

  return { ok: false, error: failure("command-failed", detail, code, engineText ?? null) };
}

/** Read the reply's optional `error` sentence. */
function errorTextOf(record: Record<string, unknown>): string | null {
  return readText(record["error"]);
}

/** A reply's record, once its envelope has been read. */
type ReplyRecord =
  | { readonly ok: true; readonly record: Record<string, unknown> }
  | { readonly ok: false; readonly error: EmbeddingFailure };

/**
 * Decode the shared envelope of one reply.
 *
 * @param data the reply
 * @param refused the sentence to use when the engine refused without words
 * @returns the reply record, or the classified failure
 */
function replyRecord(data: unknown, refused: string): ReplyRecord {
  const record = asRecord(data);

  if (record === null) return { ok: false, error: malformed("payload") };

  if (record["success"] === false) {
    return { ok: false, error: mutationRefusal(errorTextOf(record), refused) };
  }

  return { ok: true, record };
}

/** One decoded config read, or the failure that replaced it. */
type ConfigReadingOutcome =
  | { readonly ok: true; readonly value: EmbeddingConfigReading }
  | { readonly ok: false; readonly error: EmbeddingFailure };

/** Decode one config read out of a reply record. */
function configReadingOf(record: Record<string, unknown>): ConfigReadingOutcome {
  const keys = decodeEmbeddingConfigRows(record["keys"]);

  if (!keys.ok) return { ok: false, error: malformed(keys.problem) };

  const config = decodeEmbeddingConfig(record["settings"]);

  // A successful config read that carries no settings is not "no config"; it is
  // an answer this build cannot read, and a page must not draw defaults.
  if (!config.ok) return { ok: false, error: malformed(config.problem) };

  return { ok: true, value: { config: config.value, keys: keys.value } };
}

/** A decoded profile list, or the failure that replaced it. */
type ProfilesOutcome =
  | { readonly ok: true; readonly value: readonly EmbeddingProfile[] }
  | { readonly ok: false; readonly error: EmbeddingFailure };

/** Decode one profile list reply. */
function profilesOf(data: unknown): ProfilesOutcome {
  const reply = replyRecord(data, "the engine refused to list the stored spaces");

  if (!reply.ok) return { ok: false, error: reply.error };

  const profiles = decodeEmbeddingProfiles(reply.record["profiles"]);

  return profiles.ok ? { ok: true, value: profiles.value } : malformedReply(profiles.problem);
}

/* The factory -------------------------------------------------------------- */

/**
 * Build the actions over one scoped channel.
 *
 * The returned object keeps no state: the port is the only thing it captures, so
 * no config is cached and no command is retried. Every method resolves; none
 * rejects, and every write ends in the read-back it reports.
 *
 * @param port the engine client surface (or a shell adapter) for one agent
 * @returns the nine actions covering the nine registered capabilities
 */
export function createEmbeddingSettingsActions(
  port: EmbeddingCommandPort,
): EmbeddingSettingsActions {
  /** Read one config, as both the read verb and every write's read-back use it. */
  async function readConfigBound(
    runtime: RuntimeScope,
  ): Promise<EmbeddingResult<EmbeddingConfigReading>> {
    const outcome = await sendCommand(
      port,
      "settings.getRecallConfig",
      {} satisfies CapabilityInput<"settings.getRecallConfig">,
      runtime,
      true,
    );

    if (!outcome.ok) return { ok: false, error: outcome.error };

    const record = asRecord(outcome.data);

    if (record === null) return malformedReply("payload");

    if (record["success"] === false) {
      // A refusal that still carries settings is an answer this build cannot
      // read, not an unconfigured user.
      if (record["settings"] !== null && record["settings"] !== undefined) {
        return malformedReply("settings");
      }

      const engineText = errorTextOf(record);

      return engineText === RECALL_NO_RUNTIME_PORT
        ? { ok: false, error: noRuntimePort(true, engineText) }
        : {
            ok: false,
            error: mutationRefusal(engineText, "the engine refused to read the config"),
          };
    }

    return configReadingOf(record);
  }

  /** Read the profile list, as both the read verb and every write's read-back use it. */
  async function listProfilesBound(
    runtime: RuntimeScope,
  ): Promise<EmbeddingResult<readonly EmbeddingProfile[]>> {
    const outcome = await sendCommand(
      port,
      "settings.listRecallProfiles",
      {} satisfies CapabilityInput<"settings.listRecallProfiles">,
      runtime,
      true,
    );

    return outcome.ok ? profilesOf(outcome.data) : { ok: false, error: outcome.error };
  }

  return {
    async readConfig(scope) {
      const bound = bindScope(port, scope);

      return bound.ok ? await readConfigBound(bound.runtime) : { ok: false, error: bound.error };
    },

    async writeConfig(scope, request) {
      const bound = bindScope(port, scope);

      if (!bound.ok) return { ok: false, error: bound.error };

      const knob = readKnobWrite(request);

      if (!knob.ok) return invalidInput(knob.message);

      const outcome = await sendCommand(
        port,
        "settings.setRecallConfig",
        { key: knob.key, value: knob.value } satisfies CapabilityInput<"settings.setRecallConfig">,
        bound.runtime,
        false,
      );

      if (!outcome.ok) return { ok: false, error: outcome.error };

      const reply = replyRecord(outcome.data, "the engine refused to store the config value");

      if (!reply.ok) return { ok: false, error: reply.error };

      const requiresRebuild = reply.record["requires_rebuild"];

      if (typeof requiresRebuild !== "boolean") return malformedReply("payload");

      const readBack = await readConfigBound(bound.runtime);

      return readBack.ok
        ? { ok: true, value: { ...readBack.value, requiresRebuild } }
        : { ok: false, error: unconfirmed("set") };
    },

    async readDevice(scope) {
      const bound = bindScope(port, scope);

      if (!bound.ok) return { ok: false, error: bound.error };

      const outcome = await sendCommand(
        port,
        "settings.getRecallDevice",
        {} satisfies CapabilityInput<"settings.getRecallDevice">,
        bound.runtime,
        true,
      );

      if (!outcome.ok) return { ok: false, error: outcome.error };

      const reply = replyRecord(outcome.data, "the engine refused to read the device");

      if (!reply.ok) return { ok: false, error: reply.error };

      const device = decodeEmbeddingDevice(reply.record["device"]);

      return device.ok ? { ok: true, value: device.value } : malformedReply(device.problem);
    },

    async testDevice(scope) {
      const bound = bindScope(port, scope);

      if (!bound.ok) return { ok: false, error: bound.error };

      const outcome = await sendCommand(
        port,
        "settings.testRecallDevice",
        {} satisfies CapabilityInput<"settings.testRecallDevice">,
        bound.runtime,
        false,
      );

      if (!outcome.ok) return { ok: false, error: outcome.error };

      const reply = replyRecord(outcome.data, "the engine refused to test the device");

      if (!reply.ok) return { ok: false, error: reply.error };

      const calibration = decodeCalibration(reply.record["calibration"]);

      return calibration.ok
        ? { ok: true, value: { calibration: calibration.value } }
        : malformedReply(calibration.problem);
    },

    async connect(scope, patch) {
      const bound = bindScope(port, scope);

      if (!bound.ok) return { ok: false, error: bound.error };

      if (patch === null || typeof patch !== "object") {
        return invalidInput("the connect request needs a settings patch");
      }

      const typed = readConnectPatch(patch);

      if (!typed.ok) return invalidInput(typed.message);

      const outcome = await sendCommand(
        port,
        "settings.connectRecall",
        { patch: typed.body } satisfies CapabilityInput<"settings.connectRecall">,
        bound.runtime,
        false,
      );

      if (!outcome.ok) return { ok: false, error: outcome.error };

      const reply = replyRecord(outcome.data, "the engine refused to apply the settings patch");

      if (!reply.ok) return { ok: false, error: reply.error };

      const requiresRebuild = reply.record["requires_rebuild"];
      const spaceId = reply.record["space_id"];

      if (
        typeof requiresRebuild !== "boolean" ||
        (spaceId !== null && spaceId !== undefined && typeof spaceId !== "string")
      ) {
        return malformedReply("payload");
      }

      const readBack = await readConfigBound(bound.runtime);

      if (!readBack.ok) return { ok: false, error: unconfirmed("connect") };

      return {
        ok: true,
        value: {
          ...readBack.value,
          requiresRebuild,
          spaceId: typeof spaceId === "string" && spaceId !== "" ? spaceId : null,
        },
      };
    },

    async listProfiles(scope) {
      const bound = bindScope(port, scope);

      return bound.ok ? await listProfilesBound(bound.runtime) : { ok: false, error: bound.error };
    },

    async selectProfile(scope, target) {
      const bound = bindScope(port, scope);

      if (!bound.ok) return { ok: false, error: bound.error };

      const selector = profileSelector(target, true);

      if (!selector.ok) return invalidInput(selector.message);

      const outcome = await sendCommand(
        port,
        "settings.selectRecallProfile",
        {
          ...(selector.index === undefined ? {} : { index: selector.index }),
          ...(selector.spaceId === undefined ? {} : { space_id: selector.spaceId }),
        } satisfies CapabilityInput<"settings.selectRecallProfile">,
        bound.runtime,
        false,
      );

      if (!outcome.ok) return { ok: false, error: outcome.error };

      const reply = replyRecord(outcome.data, "the engine refused to select the stored space");

      if (!reply.ok) return { ok: false, error: reply.error };

      const requiresRebuild = reply.record["requires_rebuild"];
      const reason = reply.record["reason"];

      if (
        typeof requiresRebuild !== "boolean" ||
        (reason !== undefined && typeof reason !== "string")
      ) {
        return malformedReply("payload");
      }

      const readBack = await readConfigBound(bound.runtime);

      if (!readBack.ok) return { ok: false, error: unconfirmed("select") };

      return {
        ok: true,
        value: {
          ...readBack.value,
          requiresRebuild,
          reason: typeof reason === "string" ? reason : null,
        },
      };
    },

    async deleteProfile(scope, request) {
      const bound = bindScope(port, scope);

      if (!bound.ok) return { ok: false, error: bound.error };

      const deleteScope = request.scope;

      if (
        deleteScope !== undefined &&
        deleteScope !== "current" &&
        deleteScope !== "all" &&
        deleteScope !== "model"
      ) {
        return invalidInput("a delete scope is current, all or model");
      }

      if (request.confirm !== undefined && typeof request.confirm !== "boolean") {
        return invalidInput("the confirmation flag takes a boolean");
      }

      // A selector is required unless the whole agent or a model is named: those
      // two scopes are defined by their own field.
      const needsSelector = deleteScope === undefined || deleteScope === "current";
      const selector = profileSelector(request, needsSelector);

      if (!selector.ok) return invalidInput(selector.message);

      const outcome = await sendCommand(
        port,
        "settings.deleteRecallProfile",
        {
          ...(deleteScope === undefined ? {} : { scope: deleteScope }),
          ...(selector.index === undefined ? {} : { index: selector.index }),
          ...(selector.spaceId === undefined ? {} : { space_id: selector.spaceId }),
          ...(request.confirm === undefined ? {} : { confirm: request.confirm }),
        } satisfies CapabilityInput<"settings.deleteRecallProfile">,
        bound.runtime,
        false,
      );

      if (!outcome.ok) return { ok: false, error: outcome.error };

      const reply = replyRecord(outcome.data, "the engine refused to delete the stored space");

      if (!reply.ok) return { ok: false, error: reply.error };

      const removedSpaces = readCount(reply.record["removed_spaces"]);
      const requiresRebuild = reply.record["requires_rebuild"];
      const requiresConfirmation = reply.record["requires_confirmation"];
      const preview = reply.record["preview"];

      if (
        removedSpaces === null ||
        typeof requiresRebuild !== "boolean" ||
        (requiresConfirmation !== undefined && typeof requiresConfirmation !== "boolean") ||
        (preview !== undefined && preview !== null && typeof preview !== "string")
      ) {
        return malformedReply("payload");
      }

      const readBack = await listProfilesBound(bound.runtime);

      if (!readBack.ok) return { ok: false, error: unconfirmed("delete") };

      return {
        ok: true,
        value: {
          profiles: readBack.value,
          removedSpaces,
          requiresRebuild,
          requiresConfirmation: requiresConfirmation === true,
          preview: typeof preview === "string" ? preview : null,
        },
      };
    },

    async pinProfile(scope, request) {
      const bound = bindScope(port, scope);

      if (!bound.ok) return { ok: false, error: bound.error };

      if (typeof request.pinned !== "boolean") {
        return invalidInput("the pin state takes a boolean");
      }

      const selector = profileSelector(request, true);

      if (!selector.ok) return invalidInput(selector.message);

      const outcome = await sendCommand(
        port,
        "settings.pinRecallProfile",
        {
          ...(selector.index === undefined ? {} : { index: selector.index }),
          ...(selector.spaceId === undefined ? {} : { space_id: selector.spaceId }),
          pinned: request.pinned,
        } satisfies CapabilityInput<"settings.pinRecallProfile">,
        bound.runtime,
        false,
      );

      if (!outcome.ok) return { ok: false, error: outcome.error };

      const reply = replyRecord(outcome.data, "the engine refused to change the pin");

      if (!reply.ok) return { ok: false, error: reply.error };

      // The reply carries the list it just wrote; it is a receipt, so the list is
      // read again rather than trusted as the new state.
      const readBack = await listProfilesBound(bound.runtime);

      return readBack.ok
        ? { ok: true, value: readBack.value }
        : { ok: false, error: unconfirmed("pin") };
    },
  };
}
