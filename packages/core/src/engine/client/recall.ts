/**
 * The recall index types, status decoding, and the transport seam.
 *
 * This module is the read half of the recall surface: the vocabulary, the
 * decoded status shape, the shared failure shape, the injected transport, and
 * the decoder that turns a status reply into {@link RecallStatus}. The state
 * machine lives in `./recall-state`, and the four writes with their re-reads
 * live in `./recall-actions`; both import from here, so nothing in this file
 * depends on them.
 *
 * The status answer is the only authoritative state. A write answer is a
 * receipt: it says what the request did to the immediate question, never what
 * the index looks like afterwards, which is why every write in the sibling
 * action module ends in a re-read.
 *
 * The engine's build reply is the one place where it says "asked and declined"
 * with a successful reply: `started: false` plus a `reason` sentence (index
 * off, a build already live, the space locked). The action module decodes that
 * as a `refused` failure, never as a receipt; a `success: false` answer is a
 * different refusal and keeps the capability's own error text.
 *
 * The injected transport owns the runtime scope, the frame, the request id and
 * the capability-to-wire mapping. This file names capabilities, never wire ids,
 * and never registers one.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import { ENGINE_CLIENT_ERROR_CODES } from "./errors.js";
import type { EngineClientError, EngineClientErrorCode } from "./errors.js";

/* Vocabulary --------------------------------------------------------------- */

/** Longest build id the action module forwards in a cancel or reads in a build. */
export const RECALL_MAX_BUILD_ID_CHARS = 256;

/** Build modes the command accepts; an omitted mode means incremental. */
export const RECALL_BUILD_MODES = ["incremental", "full"] as const;
export type RecallBuildMode = (typeof RECALL_BUILD_MODES)[number];

/** The six build phases the contract declares. */
export const RECALL_BUILD_STATES = [
  "idle",
  "running",
  "cancelling",
  "completed",
  "cancelled",
  "failed",
] as const;
export type RecallBuildState = (typeof RECALL_BUILD_STATES)[number];

/**
 * The phases that mean a build is live.
 *
 * `cancelling` is live: a cancel has been requested but the build has not
 * reached a terminal phase, so it can still be acted on and is not a result.
 */
const LIVE_BUILD_STATES: readonly RecallBuildState[] = ["running", "cancelling"];

/* What a status read says -------------------------------------------------- */

/** One build, as the status read reported it. */
export interface RecallBuildReading {
  /** The engine's build id, or `null` when it reported an empty one. */
  readonly buildId: string | null;
  readonly mode: RecallBuildMode;
  readonly state: RecallBuildState;
  /** `0..1`, as reported; never recomputed from the chunk counts. */
  readonly progress: number;
  /** Chunks written so far, and the total the engine counted in scope. */
  readonly processedChunks: number;
  readonly totalChunks: number;
  /** Wall-clock estimate in ms, or `null` until the runner has a rate. */
  readonly etaMs: number | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  /** The engine's own failure sentence; present only for a failed phase. */
  readonly error: string | null;
}

/**
 * One authoritative status read.
 *
 * Settings and calibration stay out on purpose: they are a different read with
 * different redaction rules, and copying them here would create a second
 * decoder.
 */
export interface RecallStatus {
  /** Whether the vector index is switched on. Global, not per agent. */
  readonly enabled: boolean;
  /** Whether a matching space exists and can answer queries. */
  readonly ready: boolean;
  /** Whether a build is live (running or cancelling). */
  readonly building: boolean;
  /** The live or last build, or `null` when none ran for this agent. */
  readonly build: RecallBuildReading | null;
  /** Endpoint backend on a non-loopback URL: query text leaves the machine. */
  readonly egress: boolean;
  /** The engine's last failure sentence, or `null` when healthy. */
  readonly failure: string | null;
}

/* Failures ----------------------------------------------------------------- */

/**
 * The recall surface's own refusals; the engine client's codes pass through too.
 *
 * `invalid-input` and `state-not-ready` send nothing. `refused` means the
 * engine answered no; `unreadable-answer` that the reply did not decode;
 * `runtime-unavailable` that the listener has no port for the scope;
 * `transport-failed` that the sender threw or broke the reply shape.
 */
const RECALL_FAILURE_CODES = [
  "invalid-input",
  "state-not-ready",
  "refused",
  "unreadable-answer",
  "runtime-unavailable",
  "transport-failed",
] as const;

/** A failure code: one of this surface's own, or an engine client code. */
export type RecallFailureCode = (typeof RECALL_FAILURE_CODES)[number] | EngineClientErrorCode;

/**
 * One failed recall operation. `code` is the only branch key; `message` is a
 * display sentence (the engine's own when it wrote one); `engineText` is the
 * engine's text verbatim, untrusted and never used for control flow.
 */
export interface RecallFailure {
  readonly code: RecallFailureCode;
  readonly message: string;
  readonly engineText: string | null;
}

/** Every operation answers with this union; none of them rejects. */
export type RecallResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: RecallFailure };

/* Failure constructors, shared with `./recall-actions`. -------------------- */

/** One classified failure value. */
export function failure(
  code: RecallFailureCode,
  message: string,
  engineText: string | null,
): RecallFailure {
  return { code, message, engineText };
}

/** A failure result in the `never` value arm. */
function refusedResult(
  code: RecallFailureCode,
  message: string,
  engineText: string | null = null,
): RecallResult<never> {
  return { ok: false, failure: failure(code, message, engineText) };
}

/** The caller's value was refused; nothing was sent. */
export function invalidInputValue(message: string): RecallFailure {
  return failure("invalid-input", message, null);
}

/** The engine answered no; its own sentence is the reason. */
export function refused(engineText: string | null, fallback: string): RecallResult<never> {
  return refusedResult("refused", engineText ?? fallback, engineText);
}

/** The answer arrived but could not be read. */
export function unreadable(): RecallResult<never> {
  return refusedResult(
    "unreadable-answer",
    "the engine's recall answer could not be read; no value was assumed",
  );
}

/** The listener has no runtime port for the scope. */
export function runtimeUnavailable(engineText: string | null): RecallResult<never> {
  return refusedResult(
    "runtime-unavailable",
    "the engine returned no recall status for this scope; this is a failed read, not an unconfigured index",
    engineText,
  );
}

/** The host's sender broke its port contract. */
export function transportFailure(): RecallFailure {
  return failure("transport-failed", "the recall request could not be sent", null);
}

/** One classified engine client failure, passed through unchanged. */
export function engineFailure(error: EngineClientError): RecallFailure {
  return {
    code: error.code,
    message: error.engineText ?? error.detail,
    engineText: error.engineText ?? null,
  };
}

/* The transport seam ------------------------------------------------------- */

/** The five capability names this surface can send. */
type RecallCapability =
  | "settings.getRecallStatus"
  | "settings.enableRecall"
  | "settings.disableRecall"
  | "settings.buildRecall"
  | "settings.cancelRecall";

/**
 * One recall request, as this package states it.
 *
 * `capability` is the capability name, never a wire id. The transport adds the
 * runtime scope, the frame, the request id and the wire spelling.
 */
export type RecallCommand = {
  readonly [C in RecallCapability]: {
    readonly capability: C;
    readonly body: CapabilityInput<C>;
  };
}[RecallCapability];

/**
 * What the host's sender answers.
 *
 * `ok: true` carries the response body untouched, so the decoders here are the
 * only place that read it. `ok: false` carries the host's classified failure (a
 * timeout, a closed channel) unchanged: `code` is the branch key.
 */
export type RecallTransportReply =
  | { readonly ok: true; readonly response: unknown }
  | { readonly ok: false; readonly error: EngineClientError };

/**
 * What the recall surface needs from its owner. The transport is bound to one
 * agent and owns the runtime scope, so this module never states an agent id.
 */
export interface RecallTransport {
  readonly send: (command: RecallCommand) => Promise<RecallTransportReply>;
}

/* Reading untrusted data, shared with `./recall-actions`. ------------------- */

/** A plain record, or `null`. Arrays are never a record reply. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string with no control characters, or `null`. */
export function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" && !/[\u0000-\u001f\u007f]/.test(value)
    ? value
    : null;
}

/** A finite `0..1` ratio, or `null`. */
function readRatio(value: unknown): number | null {
  const numeric = readAmount(value);
  return numeric !== null && numeric <= 1 ? numeric : null;
}

/** A non-negative safe integer count, or `null`. */
function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A non-negative finite amount, or `null`. */
function readAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A non-empty ISO-ish timestamp string, or `null`. */
function readStamp(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= 64 ? value : null;
}

/**
 * An optional display string. Absent, `null` and the empty string all mean "the
 * engine said nothing" and become `null`; any other non-string is unreadable.
 */
export function readOptionalText(
  value: unknown,
): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value === "string") return { ok: true, value: value === "" ? null : value };
  return { ok: false };
}

/** A build id from a reply, or `null` for the engine's empty sentinel. */
export function readBuildId(
  value: unknown,
): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string" || value.length > RECALL_MAX_BUILD_ID_CHARS) return { ok: false };
  return { ok: true, value: value === "" ? null : value };
}

/** Whether a value names a wire-legal build mode. */
export function isBuildMode(value: unknown): value is RecallBuildMode {
  return typeof value === "string" && (RECALL_BUILD_MODES as readonly string[]).includes(value);
}

/** Whether a value names one of the six build phases. */
function isBuildState(value: unknown): value is RecallBuildState {
  return typeof value === "string" && (RECALL_BUILD_STATES as readonly string[]).includes(value);
}

/** Whether a value is one of the engine client's failure codes. */
function isEngineClientErrorCode(value: unknown): value is EngineClientErrorCode {
  return (
    typeof value === "string" && (ENGINE_CLIENT_ERROR_CODES as readonly string[]).includes(value)
  );
}

/** Whether a value is one well-formed transport reply. */
export function isTransportReply(value: unknown): value is RecallTransportReply {
  const record = asRecord(value);
  if (record === null || typeof record["ok"] !== "boolean") return false;
  if (record["ok"]) return true;

  const error = asRecord(record["error"]);
  return (
    error !== null && isEngineClientErrorCode(error["code"]) && typeof error["detail"] === "string"
  );
}

/* Decoders ----------------------------------------------------------------- */

/**
 * Decode one build row. Every field is required by the contract, so a missing
 * or malformed one refuses the whole status instead of producing a half-read
 * build. `eta_ms` is the only nullable numeric field, and the chunk counts are
 * progress, never proof: per-unit failures finish as `completed`.
 *
 * @param value the raw `status.build`
 * @returns the reading, `null`, or the refusal
 */
function decodeBuild(value: unknown): RecallResult<RecallBuildReading | null> {
  if (value === null || value === undefined) return { ok: true, value: null };

  const record = asRecord(value);
  if (record === null) return unreadable();

  const buildId = readBuildId(record["build_id"]);
  if (!buildId.ok) return unreadable();

  const mode = record["mode"];
  const state = record["state"];
  const progress = readRatio(record["progress"]);
  const processedChunks = readCount(record["processed_chunks"]);
  const totalChunks = readCount(record["total_chunks"]);
  const startedAt = readStamp(record["started_at"]);
  const updatedAt = readStamp(record["updated_at"]);
  const errorText = readOptionalText(record["error"]);

  const rawEta = record["eta_ms"];
  let etaMs: number | null = null;
  if (rawEta !== null && rawEta !== undefined) {
    const amount = readAmount(rawEta);
    if (amount === null) return unreadable();
    etaMs = amount;
  }

  if (
    !isBuildMode(mode) ||
    !isBuildState(state) ||
    progress === null ||
    processedChunks === null ||
    totalChunks === null ||
    startedAt === null ||
    updatedAt === null ||
    !errorText.ok
  ) {
    return unreadable();
  }

  return {
    ok: true,
    value: {
      buildId: buildId.value,
      mode,
      state,
      progress,
      processedChunks,
      totalChunks,
      etaMs,
      startedAt,
      updatedAt,
      error: errorText.value,
    },
  };
}

/**
 * Decode one status body.
 *
 * ## The verdict is a parameter, not a member
 *
 * The transport settles the verdict before a decoder sees the body: a frame the
 * engine marks unsuccessful becomes a classified failure, and only an answer's
 * payload is forwarded - without the `success` member the verdict was read from.
 * A decoder that re-read that member therefore refused every live reply as
 * "unreadable", because the fact it demanded was the one the transport had
 * already consumed.
 *
 * So the caller that holds the outcome passes what it knows. {@link decodeRecallStatus}
 * takes the verdict it was told and reads the rest from the body; a caller that
 * passes none gets today's strict reading, where a body without a boolean
 * `success` is unreadable. That keeps a hand-written record from silently
 * becoming an answer while the real path stops demanding a field no longer
 * there.
 *
 * The member wins when both are present, and that ordering is not a tie-break:
 * an explicit `false` is the engine declining, and no caller's "an answer
 * arrived" may turn that into a reading. A present non-boolean is unreadable for
 * the same reason. The caller's answer only decides the case the member cannot -
 * the payload the transport forwarded, where the member is gone.
 *
 * ## What a refusal still looks like
 *
 * `success: false` with a `null` status means this listener has no runtime port
 * for the scope - a broken link, not an unconfigured user. A `false` answer
 * that still carries a snapshot is contradictory and is refused as unreadable,
 * whoever reported the verdict.
 *
 * @param reply the transport response body
 * @param answered the verdict the caller already knows, when it has one
 * @returns the decoded status, or the failure
 */
export function decodeRecallStatus(reply: unknown, answered?: boolean): RecallResult<RecallStatus> {
  const record = asRecord(reply);
  if (record === null) return unreadable();

  const declared = record["success"];

  // The member wins when it is there, because it is the engine's own statement
  // about this reply and a caller forwarding a whole frame has it. The caller's
  // answer is the fallback: it is the only evidence left once the transport has
  // consumed the member, which is what the real path does.
  if (declared !== undefined && typeof declared !== "boolean") return unreadable();

  const success = declared ?? answered;
  if (typeof success !== "boolean") return unreadable();

  const errorText = readOptionalText(record["error"]);
  if (!errorText.ok) return unreadable();

  const rawStatus = record["status"];
  if (!success) {
    return rawStatus === null || rawStatus === undefined
      ? runtimeUnavailable(errorText.value)
      : unreadable();
  }
  if (rawStatus === null || rawStatus === undefined) return runtimeUnavailable(null);

  const status = asRecord(rawStatus);
  if (status === null) return unreadable();

  const enabled = status["enabled"];
  const ready = status["ready"];
  const egress = status["egress"];
  const failureText = readOptionalText(status["failure"]);

  if (
    typeof enabled !== "boolean" ||
    typeof ready !== "boolean" ||
    typeof egress !== "boolean" ||
    !failureText.ok
  ) {
    return unreadable();
  }

  const build = decodeBuild(status["build"]);
  if (!build.ok) return build;

  return {
    ok: true,
    value: {
      enabled,
      ready,
      building: build.value !== null && LIVE_BUILD_STATES.includes(build.value.state),
      build: build.value,
      egress,
      failure: failureText.value,
    },
  };
}
