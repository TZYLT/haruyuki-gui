/**
 * The shapes and decoders of one vector-index settings answer.
 *
 * ## Why this is a second module beside the actions
 *
 * The capability family behind the vector index answers nine payloads, and every
 * one of them is decoded strictly before a page sees it. That decoding, together
 * with the shapes it produces, is the larger half of the surface; the actions
 * module that sends the requests was already at the file-size limit without it.
 * The split is the same one the recall status read already uses: a codec module
 * owning the evidence shapes, and an actions module owning the command path.
 *
 * ## The decoding rules
 *
 * - **A contract-required member is required.** A config without a `weight` is
 *   not a partial config a page may draw: the answer is unreadable and the caller
 *   turns that into a classified failure.
 * - **A nullable member stays `null`.** The endpoint block, the profile's
 *   width/bytes/timestamp and the device's degraded reason are nullable in the
 *   contract, so `null` and "the engine did not report it" are the same fact and
 *   a page draws its own sentence for it.
 * - **A value outside the contract is malformed.** An unknown backend, a
 *   negative thread count and an array where an object belongs are protocol
 *   violations; converting any of them to a default would hide a real skew.
 *
 * Nothing here sends a command or names a wire id.
 */

import {
  asRecord,
  readAmount,
  readCount,
  readGpuRole,
  readQuantization,
  readRatio,
  readText,
} from "./recall-evidence.js";
import type {
  RecallDecodeProblem,
  RecallGpuRole,
  RecallIndexCalibration,
} from "./recall-evidence.js";

/** Why a vector-index payload could not be decoded. */
export type EmbeddingDecodeProblem = RecallDecodeProblem | "settings" | "device" | "profiles";

/** A decode either produced a value or names the part it could not read. */
export type EmbeddingDecoded<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: EmbeddingDecodeProblem };

/* Shapes ------------------------------------------------------------------- */

/** Which implementation computes vectors. */
export type EmbeddingBackend = "builtin" | "endpoint";

/** HTTP dialect of a remote embedding endpoint. */
export type EmbeddingEndpointKind = "openai" | "ollama";

/** Where a build may run its acceleration. */
export type EmbeddingGpuRole = RecallGpuRole;

/** Storage precision of the vector file. */
export type EmbeddingQuantization = "float32" | "int8";

/**
 * One external endpoint, as the resolved settings render it.
 *
 * The credential is write-only on the connect verb and is never part of this
 * shape, so a read-back can be shown without redaction.
 */
export interface EmbeddingEndpoint {
  readonly kind: EmbeddingEndpointKind;
  readonly baseUrl: string;
  readonly model: string;
  readonly dimensions: number;
  /** Per-request budget in ms, or `null` when the engine omitted it. */
  readonly timeoutMs: number | null;
}

/** The resolved settings the engine reports it is running with. */
export interface EmbeddingConfig {
  readonly enabled: boolean;
  readonly backend: EmbeddingBackend;
  readonly model: string;
  /** The external endpoint, or `null` when the backend is the builtin one. */
  readonly endpoint: EmbeddingEndpoint | null;
  /** Vector-arm weight in `0..1`; `0` means lexical only. */
  readonly weight: number;
  /** Per-arm candidate depth; the two arms are always equal. */
  readonly candidateDepth: number;
  readonly chunkTarget: number;
  readonly chunkMax: number;
  readonly chunkOverlap: number;
  readonly maxChunksPerMessage: number;
  readonly threads: number;
  readonly gpu: EmbeddingGpuRole;
  readonly quantization: EmbeddingQuantization;
  readonly keepSpaces: number;
}

/** One build-knob row the config read answers. */
export interface EmbeddingConfigRow {
  readonly key: string;
  readonly value: number | string;
}

/** One stored vector space, as the profile list reports it. */
export interface EmbeddingProfile {
  /** The 1-based row number the select/delete/pin bodies take. */
  readonly index: number;
  /** The stable alternative to the row number. */
  readonly spaceId: string;
  readonly model: string;
  readonly dimensions: number | null;
  readonly quantization: string | null;
  readonly chunks: number;
  readonly bytes: number | null;
  readonly builtAt: string | null;
  readonly active: boolean;
  readonly pinned: boolean;
  /** A space that predates the profile metadata file; selecting it is refused. */
  readonly legacy: boolean;
}

/**
 * Which device the last build actually used, as its state file recorded it.
 *
 * `degradedReason` is already redacted by the engine, so it is safe to show.
 */
export interface EmbeddingDevice {
  readonly backend: EmbeddingBackend;
  readonly requested: readonly string[];
  readonly initialized: readonly string[];
  /** True when a non-CPU provider was accepted. */
  readonly gpu: boolean;
  readonly degraded: boolean;
  /** Why the device was degraded, or `null` when it was not. */
  readonly degradedReason: string | null;
  readonly threads: number;
  readonly warmupMs: number;
  /** ISO timestamp of the run that recorded the block. */
  readonly measuredAt: string;
}

/** The last bounded calibration pass, as the device test reports it. */
export type EmbeddingCalibration = RecallIndexCalibration;

/* Reading the caller's own values ------------------------------------------ */

/** Longest knob key the actions forward; the engine is the authority on names. */
export const CONFIG_KEY_MAX_LENGTH = 64;

/** Longest string knob value the actions forward. */
export const CONFIG_VALUE_MAX_LENGTH = 128;

/** Longest scope or space id the actions forward. */
export const EMBEDDING_ID_MAX_LENGTH = 256;

/* Decoding ----------------------------------------------------------------- */

/** Longest endpoint URL or model id accepted from a reply. */
const ENDPOINT_TEXT_MAX_LENGTH = 2048;

/** Longest provider name accepted in the device block. */
const PROVIDER_NAME_MAX_LENGTH = 64;

/** Most provider names one device block may carry. */
const PROVIDER_LIST_MAX = 16;

/** Read one declared backend, or `null` when it is not one of them. */
export function readBackend(value: unknown): EmbeddingBackend | null {
  return value === "builtin" || value === "endpoint" ? value : null;
}

/** Read one endpoint dialect, or `null` when it is not a declared value. */
export function readEndpointKind(value: unknown): EmbeddingEndpointKind | null {
  return value === "openai" || value === "ollama" ? value : null;
}

/**
 * Read a string that may be empty, bounded and free of control characters.
 *
 * @param value the candidate
 * @param maxLength the longest accepted length
 * @returns the string, or `null` when it is not one
 */
export function readBoundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string" || value.length > maxLength) return null;

  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;

    if (code < 0x20 || code === 0x7f) return null;
  }

  return value;
}

/**
 * Decode one endpoint block.
 *
 * @param value the raw endpoint member
 * @returns the endpoint, or `null` when it is not decodable
 */
export function decodeEndpoint(value: unknown): EmbeddingEndpoint | null {
  const record = asRecord(value);

  if (record === null) return null;

  const kind = readEndpointKind(record["kind"]);
  const baseUrl = readBoundedString(record["base_url"], ENDPOINT_TEXT_MAX_LENGTH);
  const model = readBoundedString(record["model"], ENDPOINT_TEXT_MAX_LENGTH);
  const dimensions = readCount(record["dimensions"]);
  const timeout = record["timeout_ms"];

  if (kind === null || baseUrl === null || model === null || dimensions === null) return null;
  if (timeout !== undefined && timeout !== null && readAmount(timeout) === null) return null;

  return {
    kind,
    baseUrl,
    model,
    dimensions,
    timeoutMs: timeout === undefined || timeout === null ? null : readAmount(timeout),
  };
}

/**
 * Decode one resolved settings block.
 *
 * Every member the contract requires must be readable; a block that is missing
 * one is not a partial config, it is an answer this build cannot read.
 *
 * @param value the raw `settings` member
 * @returns the decoded config, or the part that was malformed
 */
export function decodeEmbeddingConfig(value: unknown): EmbeddingDecoded<EmbeddingConfig> {
  const record = asRecord(value);

  if (record === null) return { ok: false, problem: "settings" };

  const enabled = record["enabled"];
  const backend = readBackend(record["backend"]);
  const model = readText(record["model"]);
  const weight = readRatio(record["weight"]);
  const candidateDepth = readCount(record["candidate_depth"]);
  const chunkTarget = readCount(record["chunk_target"]);
  const chunkMax = readCount(record["chunk_max"]);
  const chunkOverlap = readCount(record["chunk_overlap"]);
  const maxChunksPerMessage = readCount(record["max_chunks_per_message"]);
  const threads = readCount(record["threads"]);
  const gpu = readGpuRole(record["gpu"]);
  const quantization = readQuantization(record["quantization"]);
  const keepSpaces = readCount(record["keep_spaces"]);
  const endpoint = record["endpoint"];
  const decodedEndpoint = endpoint === null ? null : decodeEndpoint(endpoint);

  if (
    typeof enabled !== "boolean" ||
    backend === null ||
    model === null ||
    weight === null ||
    candidateDepth === null ||
    chunkTarget === null ||
    chunkMax === null ||
    chunkOverlap === null ||
    maxChunksPerMessage === null ||
    threads === null ||
    gpu === null ||
    quantization === null ||
    keepSpaces === null ||
    (endpoint !== null && decodedEndpoint === null)
  ) {
    return { ok: false, problem: "settings" };
  }

  return {
    ok: true,
    value: {
      enabled,
      backend,
      model,
      endpoint: decodedEndpoint,
      weight,
      candidateDepth,
      chunkTarget,
      chunkMax,
      chunkOverlap,
      maxChunksPerMessage,
      threads,
      gpu,
      quantization,
      keepSpaces,
    },
  };
}

/**
 * Decode the config read's knob rows.
 *
 * @param value the raw `keys` member
 * @returns the rows, or the part that was malformed
 */
export function decodeEmbeddingConfigRows(
  value: unknown,
): EmbeddingDecoded<readonly EmbeddingConfigRow[]> {
  if (!Array.isArray(value)) return { ok: false, problem: "settings" };

  const rows: EmbeddingConfigRow[] = [];

  for (const entry of value) {
    const record = asRecord(entry);

    if (record === null) return { ok: false, problem: "settings" };

    const key = readText(record["key"]);
    const raw = record["value"];

    if (key === null) return { ok: false, problem: "settings" };
    if (typeof raw !== "number" && typeof raw !== "string") {
      return { ok: false, problem: "settings" };
    }
    if (typeof raw === "number" && !Number.isFinite(raw)) {
      return { ok: false, problem: "settings" };
    }

    rows.push({ key, value: raw });
  }

  return { ok: true, value: rows };
}

/** Read a list of provider names, or `null` when it is not one. */
function decodeProviderNames(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || value.length > PROVIDER_LIST_MAX) return null;

  const names: string[] = [];

  for (const entry of value) {
    const name = readBoundedString(entry, PROVIDER_NAME_MAX_LENGTH);

    if (name === null || name.trim() === "") return null;

    names.push(name);
  }

  return names;
}

/**
 * Decode the device block the last build recorded.
 *
 * A reported `null` stays `null`: the engine has no device record for this
 * agent, which is a different fact from a degraded device.
 *
 * @param value the raw `device` member
 * @returns the device, its absence, or the part that was malformed
 */
export function decodeEmbeddingDevice(value: unknown): EmbeddingDecoded<EmbeddingDevice | null> {
  if (value === null || value === undefined) return { ok: true, value: null };

  const record = asRecord(value);

  if (record === null) return { ok: false, problem: "device" };

  const backend = readBackend(record["backend"]);
  const requested = decodeProviderNames(record["requested"]);
  const initialized = decodeProviderNames(record["initialized"]);
  const gpu = record["gpu"];
  const degraded = record["degraded"];
  const degradedReason = record["degraded_reason"];
  const threads = readCount(record["threads"]);
  const warmupMs = readAmount(record["warmup_ms"]);
  const measuredAt = readText(record["measured_at"]);

  if (
    backend === null ||
    requested === null ||
    initialized === null ||
    typeof gpu !== "boolean" ||
    typeof degraded !== "boolean" ||
    (degradedReason !== undefined &&
      degradedReason !== null &&
      typeof degradedReason !== "string") ||
    threads === null ||
    warmupMs === null ||
    measuredAt === null
  ) {
    return { ok: false, problem: "device" };
  }

  return {
    ok: true,
    value: {
      backend,
      requested,
      initialized,
      gpu,
      degraded,
      degradedReason: typeof degradedReason === "string" ? degradedReason : null,
      threads,
      warmupMs,
      measuredAt,
    },
  };
}

/**
 * Decode the profile list.
 *
 * An empty list is a legitimate answer: this agent has no stored space yet.
 *
 * @param value the raw `profiles` member
 * @returns the rows, or the part that was malformed
 */
export function decodeEmbeddingProfiles(
  value: unknown,
): EmbeddingDecoded<readonly EmbeddingProfile[]> {
  if (!Array.isArray(value)) return { ok: false, problem: "profiles" };

  const profiles: EmbeddingProfile[] = [];

  for (const entry of value) {
    const record = asRecord(entry);

    if (record === null) return { ok: false, problem: "profiles" };

    const index = readCount(record["index"]);
    const spaceId = readText(record["space_id"]);
    const model = readText(record["model"]);
    const dimensions = record["dimensions"];
    const quantization = record["quantization"];
    const chunks = readCount(record["chunks"]);
    const bytes = record["bytes"];
    const builtAt = record["built_at"];
    const active = record["active"];
    const pinned = record["pinned"];
    const legacy = record["legacy"];

    if (
      index === null ||
      index < 1 ||
      spaceId === null ||
      model === null ||
      (dimensions !== null && dimensions !== undefined && readCount(dimensions) === null) ||
      (quantization !== null && quantization !== undefined && typeof quantization !== "string") ||
      chunks === null ||
      (bytes !== null && bytes !== undefined && readAmount(bytes) === null) ||
      (builtAt !== null && builtAt !== undefined && readText(builtAt) === null) ||
      typeof active !== "boolean" ||
      typeof pinned !== "boolean" ||
      typeof legacy !== "boolean"
    ) {
      return { ok: false, problem: "profiles" };
    }

    profiles.push({
      index,
      spaceId,
      model,
      dimensions: dimensions === undefined || dimensions === null ? null : readCount(dimensions),
      quantization: typeof quantization === "string" ? quantization : null,
      chunks,
      bytes: bytes === undefined || bytes === null ? null : readAmount(bytes),
      builtAt: builtAt === undefined || builtAt === null ? null : readText(builtAt),
      active,
      pinned,
      legacy,
    });
  }

  return { ok: true, value: profiles };
}

/* The caller's values ------------------------------------------------------ */

/**
 * The caller's values are read with the same strictness as the engine's answers.
 *
 * A renderer can send any object, so each verb's request is read field by field
 * before it is sent: a bounded id, a whole row number, a finite number or a
 * bounded string. Nothing is trimmed into shape silently and no value is echoed
 * back in a refusal, because a credential travels in one of these fields.
 */

/** One validated string, or the sentence explaining why none was accepted. */
export type BoundedText =
  { readonly ok: true; readonly value: string } | { readonly ok: false; readonly message: string };

/** Whether a string carries a character that does not belong in an id. */
export function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;

    if (code < 0x20 || code === 0x7f) return true;
  }

  return false;
}

/**
 * Validate one id and return its trimmed form.
 *
 * @param value the caller's id
 * @param label the field name, for the refusal sentence
 * @returns the trimmed id, or the sentence to refuse with
 */
export function boundedId(value: unknown, label: string): BoundedText {
  if (typeof value !== "string") return { ok: false, message: `${label} is required` };

  const trimmed = value.trim();

  if (trimmed === "") return { ok: false, message: `${label} is required` };
  if (trimmed.length > EMBEDDING_ID_MAX_LENGTH) {
    return {
      ok: false,
      message: `${label} must be at most ${EMBEDDING_ID_MAX_LENGTH} characters`,
    };
  }
  if (hasControlCharacter(trimmed)) {
    return { ok: false, message: `${label} must not contain control characters` };
  }

  return { ok: true, value: trimmed };
}

/** Check one bounded token without echoing it. */
export function boundedToken(value: unknown, label: string, maxLength: number): BoundedText {
  if (typeof value !== "string") return { ok: false, message: `${label} must be a string` };

  const trimmed = value.trim();

  if (trimmed === "") return { ok: false, message: `${label} is required` };
  if (trimmed.length > maxLength) {
    return { ok: false, message: `${label} must be at most ${maxLength} characters` };
  }
  if (hasControlCharacter(trimmed)) {
    return { ok: false, message: `${label} must not contain control characters` };
  }

  return { ok: true, value: trimmed };
}

/** One profile selector, as the three verbs accept it. */
export type ProfileSelector =
  | { readonly ok: true; readonly index?: number; readonly spaceId?: string }
  | { readonly ok: false; readonly message: string };

/**
 * Read a profile selector: at least one of the two names, each well formed.
 *
 * Both may be given; the engine prefers the row number, and accepting both lets a
 * page state what it drew rather than choosing for it.
 *
 * @param target the caller's selector
 * @param required whether one of the two is mandatory
 * @returns the selector to send, or the sentence to refuse with
 */
export function profileSelector(
  target: EmbeddingProfileTargetLike,
  required: boolean,
): ProfileSelector {
  const selector: { index?: number; spaceId?: string } = {};

  if (target.index !== undefined) {
    if (
      typeof target.index !== "number" ||
      !Number.isSafeInteger(target.index) ||
      target.index < 1
    ) {
      return { ok: false, message: "a profile row number must be a whole number of 1 or more" };
    }

    selector.index = target.index;
  }

  if (target.spaceId !== undefined) {
    const spaceId = boundedId(target.spaceId, "a profile space id");

    if (!spaceId.ok) return { ok: false, message: spaceId.message };

    selector.spaceId = spaceId.value;
  }

  if (required && selector.index === undefined && selector.spaceId === undefined) {
    return { ok: false, message: "a profile row number or space id is required" };
  }

  return { ok: true, ...selector };
}

/** The selector fields a profile verb takes; declared here so the reader owns it. */
export interface EmbeddingProfileTargetLike {
  readonly index?: number;
  readonly spaceId?: string;
}

/** One validated knob write. */
export type KnobWrite =
  | { readonly ok: true; readonly key: string; readonly value: number | string }
  | { readonly ok: false; readonly message: string };

/**
 * Read one knob write: a bounded key and a finite number or a bounded string.
 *
 * @param request the caller's write
 * @returns the body fields to send, or the sentence to refuse with
 */
export function readKnobWrite(request: {
  readonly key: string;
  readonly value: number | string;
}): KnobWrite {
  const key = boundedToken(request.key, "a config key", CONFIG_KEY_MAX_LENGTH);

  if (!key.ok) return key;

  if (typeof request.value === "number") {
    return Number.isFinite(request.value)
      ? { ok: true, key: key.value, value: request.value }
      : { ok: false, message: "a config value must be a finite number or a string" };
  }

  const text = boundedToken(request.value, "a config value", CONFIG_VALUE_MAX_LENGTH);

  return text.ok ? { ok: true, key: key.value, value: text.value } : text;
}

/** One connect-patch field reader's answer. */
export type PatchField =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string };

/** Read one endpoint patch: `null` clears it, otherwise every field must decode. */
export function readEndpointPatch(value: unknown): PatchField {
  if (value === null) return { ok: true, value: null };

  const decoded = decodeEndpoint(value);

  return decoded === null
    ? {
        ok: false,
        message: "an endpoint needs a declared kind, a base URL, a model id and a width",
      }
    : { ok: true, value: decoded };
}

/** Map one caller-facing camelCase knob onto the wire's snake_case body key. */
function snakeCase(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

/**
 * The countable knobs the connect patch accepts, and the body key each becomes.
 *
 * One table rather than a switch arm per knob: the wire names differ from the
 * caller's names only by case, and a table cannot forget one.
 */
const COUNT_PATCH_KEYS = new Map([
  ["candidateDepth", "candidate_depth"],
  ["chunkTarget", "chunk_target"],
  ["chunkMax", "chunk_max"],
  ["chunkOverlap", "chunk_overlap"],
  ["maxChunksPerMessage", "max_chunks_per_message"],
  ["threads", "threads"],
  ["keepSpaces", "keep_spaces"],
]);

/** One validated connect patch. */
export function readConnectPatch(patch: unknown):
  | {
      readonly ok: true;
      readonly body: Record<string, unknown>;
    }
  | { readonly ok: false; readonly message: string } {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
    return { ok: false, message: "the connect request needs a settings patch" };
  }

  const body: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) continue;

    if (key === "enabled") {
      if (typeof value !== "boolean") return { ok: false, message: "enabled takes a boolean" };
      body["enabled"] = value;
    } else if (key === "backend") {
      if (value !== "builtin" && value !== "endpoint") {
        return { ok: false, message: "the backend is not one the engine declares" };
      }
      body["backend"] = value;
    } else if (key === "model") {
      const model = boundedToken(value, "a model id", CONFIG_VALUE_MAX_LENGTH);
      if (!model.ok) return model;
      body["model"] = model.value;
    } else if (key === "endpoint") {
      const endpoint = readEndpointPatch(value);
      if (!endpoint.ok) return endpoint;
      body["endpoint"] = endpoint.value;
    } else if (key === "apiKey") {
      const credential = boundedToken(value, "a credential", CONFIG_VALUE_MAX_LENGTH);
      if (!credential.ok) return credential;
      body["api_key"] = credential.value;
    } else if (key === "weight") {
      const weight = readRatio(value);
      if (weight === null) return { ok: false, message: "the arm weight must be between 0 and 1" };
      body["weight"] = weight;
    } else if (key === "gpu") {
      const gpu = readGpuRole(value);
      if (gpu === null) {
        return { ok: false, message: "the acceleration role is not one the engine declares" };
      }
      body["gpu"] = gpu;
    } else if (key === "quantization") {
      const quantization = readQuantization(value);
      if (quantization === null) {
        return { ok: false, message: "the quantization is not one the engine declares" };
      }
      body["quantization"] = quantization;
    } else if (COUNT_PATCH_KEYS.has(key)) {
      const count = readCount(value);
      if (count === null) {
        return { ok: false, message: `${key} must be a whole number of 0 or more` };
      }
      body[snakeCase(key)] = count;
    } else {
      return { ok: false, message: "the connect patch names a field the engine does not accept" };
    }
  }

  return { ok: true, body };
}
