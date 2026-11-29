/**
 * The recall index actions: status, switch, build and cancel for both shells.
 *
 * ## What the recorded engine does, and the rules that follow
 *
 * - **One read answers everything.** Enabled/ready, settings, space, build,
 *   egress and failure. Progress only arrives on device status frames, so this
 *   module subscribes to nothing.
 * - **"Nothing configured" differs from "no runtime port".** The first is a
 *   successful read with `space: null`; the second is a failed read, never an
 *   unconfigured user.
 * - **A command answer is a receipt, not an outcome.** Enable, disable, build
 *   and cancel only report what the request said; every one asks for a re-read.
 * - **Counts are progress, not proof.** Per-unit failures finish `completed`
 *   and never reach the wire; the space answers whether anything landed.
 * - **Scope is explicit.** The space and build are isolated by agent id; the
 *   switch is global, and a scoped frame without a conversation id is dropped.
 *
 * No wire id, frame type or event name appears below: each action names a
 * capability, and the send path resolves the wire.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import type { EngineClientErrorCode } from "./errors.js";
import type { Channel, CommandRequest, CommandResult, RuntimeScope } from "./types.js";

/* Constants ---------------------------------------------------------------- */

/** Longest scope or build id this module forwards; longer values are refused. */
export const RECALL_SCOPE_ID_MAX_LENGTH = 256;

/**
 * The engine's word for "this listener has no runtime port for the scope".
 * A runtime fact, not a configuration fact: an unconfigured index answers a
 * successful status with `space: null`, while a listener with no port answers
 * this token.
 */
export const RECALL_NO_RUNTIME_PORT = "not_configured" as const;

/* What the page sees ------------------------------------------------------- */

/**
 * The agent and conversation an index request is bound to.
 *
 * Both ids are required and sent as the request's own runtime scope. The
 * conversation id is not a selector (the space is per agent), but the engine
 * drops a scoped frame without one, so omitting it would produce a timeout.
 */
export interface RecallScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The six build phases the contract declares. */
export type RecallBuildState =
  "idle" | "running" | "cancelling" | "completed" | "cancelled" | "failed";

/**
 * What the two chunk counts prove about one build.
 *
 * `all-counted` is not "complete": the wire never reports per-unit failures, so
 * `processed === total` cannot say every unit was embedded.
 */
export type RecallCountEvidence =
  "no-units" | "none-processed" | "partial" | "all-counted" | "over-counted";

/**
 * How much of the in-scope work the two counts account for.
 *
 * @param processedChunks chunks the engine reported processed
 * @param totalChunks chunks the engine reported in scope
 * @returns the evidence, never a success verdict
 */
export function recallCountEvidenceOf(
  processedChunks: number,
  totalChunks: number,
): RecallCountEvidence {
  if (totalChunks === 0) {
    return processedChunks === 0 ? "no-units" : "over-counted";
  }
  if (processedChunks <= 0) {
    return "none-processed";
  }
  if (processedChunks < totalChunks) {
    return "partial";
  }
  return processedChunks > totalChunks ? "over-counted" : "all-counted";
}

/** One vector space on disk, as the status read reported it. */
export interface RecallIndexSpace {
  /** The space's own id; the identity a future profile operation would name. */
  readonly spaceId: string;
  /** The model the space was built with. */
  readonly model: string;
  /** Embedding width. */
  readonly dimensions: number;
  /** Storage precision. */
  readonly quantization: "float32" | "int8";
  /** Embeddable text that made it into the index, `0..1`. */
  readonly coverage: number;
  /** Conversations folded into the space. */
  readonly conversations: number;
  /** Chunks in the space. */
  readonly chunks: number;
  /** Bytes the vectors occupy, as the engine estimated them. */
  readonly bytes: number;
  /** ISO timestamp of the build that produced the space, or `null`. */
  readonly builtAt: string | null;
  /** Always `null`: the wire space has no memory-file count. */
  readonly memoryFiles: number | null;
}

/** One build, as the status read reported it. */
export interface RecallIndexBuild {
  /** The engine's build id, or `null` when it reported an empty one. */
  readonly buildId: string | null;
  readonly mode: "incremental" | "full";
  /** The phase at the moment of the read. */
  readonly state: RecallBuildState;
  /** `0..1`, as reported. */
  readonly progress: number;
  readonly processedChunks: number;
  readonly totalChunks: number;
  /** The evidence the counts carry; see {@link recallCountEvidenceOf}. */
  readonly counts: RecallCountEvidence;
  /** Wall-clock estimate in ms, or `null` until the runner has a rate. */
  readonly etaMs: number | null;
  /** ISO timestamp the build started at. */
  readonly startedAt: string;
  /** ISO timestamp the checkpoint was last written. */
  readonly updatedAt: string;
  /**
   * The engine's own failure sentence: show it, never treat it as a verdict.
   * A build interrupted by a lost lock can repeat the previous reason.
   */
  readonly error: string | null;
  /**
   * Constant `"not-reported"`: unit failures finish as `completed` and stay in
   * the on-disk checkpoint, and the wire has no field for them.
   */
  readonly perUnitFailures: "not-reported";
}

/** One authoritative status read. */
export interface RecallIndexStatus {
  /** Whether the vector index is switched on. Independent of `ready`. */
  readonly enabled: boolean;
  /** Whether a matching space exists and can answer queries. */
  readonly ready: boolean;
  /** The configured backend id. */
  readonly backend: "builtin" | "endpoint";
  /**
   * The model this backend is configured to use.
   * For `builtin` this is the engine's top-level model, unchanged. For
   * `endpoint` the engine reports its builtin default there even while the
   * endpoint has its own model, so the endpoint block's `model` is used when it
   * is a usable id; URL and credential fields are never read.
   */
  readonly model: string;
  /** Endpoint backend on a non-loopback URL: query text leaves the machine. */
  readonly egress: boolean;
  /**
   * The space this agent has, or `null`.
   *
   * Settings always arrive with defaults, so "never configured" and "configured
   * but never built" cannot be told apart; both are a successful read with no
   * space, unlike the `runtime-unavailable` failure where no status arrived.
   */
  readonly space: RecallIndexSpace | null;
  /** The live or last build, or `null` when none ran for this agent. */
  readonly build: RecallIndexBuild | null;
  /** The engine's own last failure sentence, or `null` when healthy. */
  readonly failure: string | null;
}

/* Failures ----------------------------------------------------------------- */

/** Why an action or a decode produced no value. */
export type RecallSettingsFailureReason =
  | "invalid-input"
  | "scope-mismatch"
  | "malformed-reply"
  | "command-failed"
  | "runtime-unavailable"
  | "refused";

/** `reason` classifies; `message` is display text and `engineText` verbatim. */
export interface RecallSettingsFailure {
  readonly reason: RecallSettingsFailureReason;
  readonly clientCode: EngineClientErrorCode | null;
  readonly message: string;
  readonly engineText: string | null;
}

/** Every action answers with this union; none of them rejects. */
export type RecallSettingsResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: RecallSettingsFailure };

/* Acknowledgements --------------------------------------------------------- */

/** What every mutation's answer is allowed to be: the request's own echo. */
export interface RecallReceipt {
  readonly rereadRequired: true;
}

/** The answer to an enable or a disable request. */
export interface RecallSwitchAck extends RecallReceipt {
  /** The switch value the engine reported after the write. */
  readonly enabled: boolean;
  /**
   * For an enable: whether it also started the first build. `null` for a
   * disable, and a disable never stops a running build.
   */
  readonly buildStarted: boolean | null;
  /** The engine's reason when enabling declined to start a first build. */
  readonly reason: string | null;
}

/** The answer to a build request. */
export interface RecallBuildAck extends RecallReceipt {
  /** Whether a build was launched; `false` with a reason when it declined. */
  readonly started: boolean;
  /** The launched build's id, when the engine reported one. */
  readonly buildId: string | null;
  /** The engine's own sentence when it accepted the request but did nothing. */
  readonly reason: string | null;
}

/**
 * The answer to a cancel request.
 *
 * `cancelled` is the engine's answer about the request it matched, not the
 * terminal state: a cancel issued before the build directory exists is answered
 * `false` while the build keeps running. The re-read decides; if it still says
 * `running`, the honest sentence is "retry", not "cancelled".
 */
export interface RecallCancelAck extends RecallReceipt {
  readonly cancelled: boolean;
}

/** Options for one build. */
export interface RecallBuildRequest {
  /** Start from scratch instead of resuming a checkpoint; defaults to `false`. */
  readonly full?: boolean;
}

/** Options for one cancel. */
export interface RecallCancelRequest {
  /**
   * The build to stop, from a {@link RecallBuildAck.buildId}. Omitted - and an
   * empty value, the engine's "no id assigned" sentinel - means whichever build
   * is live for this agent. Passing the id makes the association explicit and
   * keeps a stale request from matching a different build.
   */
  readonly buildId?: string;
}

/* The command port --------------------------------------------------------- */

/**
 * What these actions need from the engine client.
 *
 * The scoped channel's public send surface plus the agent it is bound to, so a
 * `Channel` satisfies it without an adapter. The bound agent is checked against
 * every scope: one channel belongs to one agent, so a request for another agent
 * is refused here rather than sent through this socket.
 */
export type RecallCommandPort = Pick<Channel, "agentId" | "send">;

/* The actions -------------------------------------------------------------- */

/** The actions a settings page injects. */
export interface RecallSettingsActions {
  /** Read the authoritative status for `scope`. Never rejects. */
  readonly readStatus: (scope: RecallScope) => Promise<RecallSettingsResult<RecallIndexStatus>>;
  /** Ask the engine to switch vector recall on or off. */
  readonly setEnabled: (
    scope: RecallScope,
    enabled: boolean,
  ) => Promise<RecallSettingsResult<RecallSwitchAck>>;
  /** Ask for a build. */
  readonly build: (
    scope: RecallScope,
    request?: RecallBuildRequest,
  ) => Promise<RecallSettingsResult<RecallBuildAck>>;
  /** Ask for a running build to stop at its next checkpoint. */
  readonly cancel: (
    scope: RecallScope,
    request?: RecallCancelRequest,
  ) => Promise<RecallSettingsResult<RecallCancelAck>>;
}

/* Payload decoding --------------------------------------------------------- */

/** Why a payload could not be decoded. */
export type RecallDecodeProblem = "payload" | "status" | "space" | "build";

/** A decode either produced a value or names the part it could not read. */
export type RecallDecoded<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: RecallDecodeProblem };

/** Narrow an unknown to a plain record without trusting its prototype. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string, or `null`. */
function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** Longest endpoint model id accepted from the endpoint block; longer falls back. */
const ENDPOINT_MODEL_MAX_LENGTH = 256;

/**
 * Read only the endpoint block's model id.
 * The status nests endpoint settings beside the top-level ones. A non-empty,
 * bounded string with no control characters is used; anything else falls back to
 * the configured field. URL, provider kind and credential-shaped keys are never
 * read, so no endpoint location reaches a page through this view.
 * @param value the raw `settings.endpoint`
 */
function readEndpointModel(value: unknown): string | null {
  const endpoint = asRecord(value);

  if (endpoint === null) {
    return null;
  }

  const model = readText(endpoint["model"]);

  if (model === null || model.length > ENDPOINT_MODEL_MAX_LENGTH) {
    return null;
  }

  return /[\u0000-\u001F\u007F]/.test(model) ? null : model;
}

/** A finite, non-negative integer count, or `null`. */
function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A finite, non-negative amount (milliseconds, bytes), or `null`. */
function readAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A finite ratio in `0..1`, or `null`. */
function readRatio(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : null;
}

/**
 * The chunk counts and the evidence they carry.
 *
 * @param processed raw `processed_chunks`
 * @param total raw `total_chunks`
 * @returns the two counts and their evidence, or `null` when either is unreadable
 */
function decodeCounts(
  processed: unknown,
  total: unknown,
): {
  readonly processedChunks: number;
  readonly totalChunks: number;
  readonly counts: RecallCountEvidence;
} | null {
  const processedChunks = readCount(processed);
  const totalChunks = readCount(total);
  if (processedChunks === null || totalChunks === null) {
    return null;
  }
  return {
    processedChunks,
    totalChunks,
    counts: recallCountEvidenceOf(processedChunks, totalChunks),
  };
}

/** Read one build state, or `null` when the string is not a declared phase. */
function readBuildState(value: unknown): RecallBuildState | null {
  switch (value) {
    case "idle":
    case "running":
    case "cancelling":
    case "completed":
    case "cancelled":
    case "failed":
      return value;
    default:
      return null;
  }
}

/** Read one quantization, or `null` when it is not a declared value. */
function readQuantization(value: unknown): "float32" | "int8" | null {
  return value === "float32" || value === "int8" ? value : null;
}

/** Read one build mode, or `null` when it is not a declared value. */
function readBuildMode(value: unknown): "incremental" | "full" | null {
  return value === "incremental" || value === "full" ? value : null;
}

/** Decode one space; a reported `null` stays `null` and is not a failure. */
function decodeSpace(value: unknown): RecallDecoded<RecallIndexSpace | null> {
  if (value === null) {
    return { ok: true, value: null };
  }

  const record = asRecord(value);
  if (record === null) {
    return { ok: false, problem: "space" };
  }
  const spaceId = readText(record["space_id"]);
  const model = readText(record["model"]);
  const dimensions = readCount(record["dimensions"]);
  const quantization = readQuantization(record["quantization"]);
  const coverage = readRatio(record["coverage"]);
  const conversations = readCount(record["conversations"]);
  const chunks = readCount(record["chunks"]);
  const bytes = readCount(record["bytes"]);
  const builtAt = record["built_at"];
  if (
    spaceId === null ||
    model === null ||
    dimensions === null ||
    quantization === null ||
    coverage === null ||
    conversations === null ||
    chunks === null ||
    bytes === null ||
    (builtAt !== null && typeof builtAt !== "string")
  ) {
    return { ok: false, problem: "space" };
  }

  return {
    ok: true,
    value: {
      spaceId,
      model,
      dimensions,
      quantization,
      coverage,
      conversations,
      chunks,
      bytes,
      builtAt,
      memoryFiles: null,
    },
  };
}

/** Decode one build; a reported `null` stays `null` and is not a failure. */
function decodeBuild(value: unknown): RecallDecoded<RecallIndexBuild | null> {
  if (value === null) {
    return { ok: true, value: null };
  }

  const record = asRecord(value);
  if (record === null) {
    return { ok: false, problem: "build" };
  }
  const buildId = record["build_id"];
  const mode = readBuildMode(record["mode"]);
  const state = readBuildState(record["state"]);
  const progress = readRatio(record["progress"]);
  const counts = decodeCounts(record["processed_chunks"], record["total_chunks"]);
  const etaMs = record["eta_ms"];
  const startedAt = readText(record["started_at"]);
  const updatedAt = readText(record["updated_at"]);
  const error = record["error"];
  if (
    typeof buildId !== "string" ||
    mode === null ||
    state === null ||
    progress === null ||
    counts === null ||
    (etaMs !== null && readAmount(etaMs) === null) ||
    startedAt === null ||
    updatedAt === null ||
    (error !== undefined && error !== null && typeof error !== "string")
  ) {
    return { ok: false, problem: "build" };
  }

  return {
    ok: true,
    value: {
      buildId: buildId === "" ? null : buildId,
      mode,
      state,
      progress,
      processedChunks: counts.processedChunks,
      totalChunks: counts.totalChunks,
      counts: counts.counts,
      etaMs: etaMs === null ? null : readAmount(etaMs),
      startedAt,
      updatedAt,
      error: typeof error === "string" ? error : null,
      perUnitFailures: "not-reported",
    },
  };
}

/**
 * Decode one successful status read.
 *
 * The frame reader consumes `success` before this runs, so the payload carries
 * no verdict and `status` is the evidence this decoder requires. A synthetic
 * port that forwards the whole output may still carry an explicit `false`.
 *
 * @param data the reply's `data`
 * @returns the decoded index status, or the part that could not be read
 */
export function decodeRecallStatus(data: unknown): RecallDecoded<RecallIndexStatus> {
  const record = asRecord(data);
  if (record === null) {
    return { ok: false, problem: "payload" };
  }

  const status = asRecord(record["status"]);
  if (status === null) {
    return { ok: false, problem: "status" };
  }

  const enabled = status["enabled"];
  const ready = status["ready"];
  const egress = status["egress"];
  const failure = status["failure"];
  const settings = asRecord(status["settings"]);
  const backend = settings?.["backend"];
  const model = readText(settings?.["model"]);
  if (
    typeof enabled !== "boolean" ||
    typeof ready !== "boolean" ||
    typeof egress !== "boolean" ||
    (failure !== null && typeof failure !== "string") ||
    settings === null ||
    (backend !== "builtin" && backend !== "endpoint") ||
    model === null
  ) {
    return { ok: false, problem: "status" };
  }

  const space = decodeSpace(status["space"]);
  if (!space.ok) {
    return space;
  }

  const build = decodeBuild(status["build"]);
  if (!build.ok) {
    return build;
  }

  // For an endpoint the top-level `model` is the builtin default; its own model
  // lives in the endpoint block, so only that field is read here. Builtin and a
  // malformed endpoint model keep the configured field.
  const endpointModel = backend === "endpoint" ? readEndpointModel(settings["endpoint"]) : null;

  return {
    ok: true,
    value: {
      enabled,
      ready,
      backend,
      model: endpointModel ?? model,
      egress,
      space: space.value,
      build: build.value,
      failure,
    },
  };
}

/* Failures, construction --------------------------------------------------- */

/** One failure value, with every display string already decided. */
function failure(
  reason: RecallSettingsFailureReason,
  message: string,
  clientCode: EngineClientErrorCode | null = null,
  engineText: string | null = null,
): RecallSettingsFailure {
  return { reason, clientCode, message, engineText };
}

/** A refused caller value; never echoes the value. */
function invalidInput<T>(message: string): RecallSettingsResult<T> {
  return { ok: false, error: failure("invalid-input", message) };
}

/** A reply this build could not read; never echoes the payload. */
function malformedReply<T>(problem: RecallDecodeProblem): RecallSettingsResult<T> {
  return {
    ok: false,
    error: failure(
      "malformed-reply",
      `the engine reply could not be read (${problem}); no value was assumed`,
    ),
  };
}

/**
 * The failure for a call the engine cannot serve: it has no runtime port.
 *
 * `read` picks the wording; a refused snapshot is never "never configured".
 *
 * @param read whether the refused call was a status read
 * @param engineText the engine's exact no-port token
 * @param clientCode the transport code behind the classification, when one exists
 */
function noRuntimePort(
  read: boolean,
  engineText: string | null,
  clientCode: EngineClientErrorCode | null = null,
): RecallSettingsFailure {
  return failure(
    "runtime-unavailable",
    read
      ? "the engine returned no recall index status for this scope; this is a failed read, not an unconfigured user"
      : "the engine has no recall runtime port for this scope; this is a failed command, not an unconfigured user",
    clientCode,
    engineText,
  );
}

/**
 * The failure for a mutation the engine answered with `success: false`.
 *
 * @param engineText the reply's own `error` field, when it named one
 * @param refusedMessage the sentence to use when the engine named nothing
 * @returns the classified failure
 */
function mutationRefusal(engineText: string | null, refusedMessage: string): RecallSettingsFailure {
  if (engineText === RECALL_NO_RUNTIME_PORT) {
    return noRuntimePort(false, engineText);
  }

  return failure("refused", engineText ?? refusedMessage, null, engineText);
}

/* Scope and request validation -------------------------------------------- */

/** Whether a string carries a character that does not belong in an id. */
function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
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
function boundedId(value: unknown, label: string): BoundedId {
  if (typeof value !== "string") {
    return { ok: false, message: `${label} is required` };
  }
  const trimmed = value.trim();
  if (trimmed === "") {
    return { ok: false, message: `${label} is required` };
  }
  if (trimmed.length > RECALL_SCOPE_ID_MAX_LENGTH) {
    return {
      ok: false,
      message: `${label} must be at most ${RECALL_SCOPE_ID_MAX_LENGTH} characters`,
    };
  }
  if (hasControlCharacter(trimmed)) {
    return { ok: false, message: `${label} must not contain control characters` };
  }
  return { ok: true, value: trimmed };
}

/** One validated id, or the sentence explaining why none was accepted. */
type BoundedId =
  { readonly ok: true; readonly value: string } | { readonly ok: false; readonly message: string };

/** The result of binding one scope to the port. */
type BoundScope =
  | { readonly ok: true; readonly runtime: RuntimeScope }
  | { readonly ok: false; readonly error: RecallSettingsFailure };

/**
 * Bind a caller's scope to the port's own agent.
 *
 * One channel belongs to one agent, so a scope naming another agent is refused
 * before anything is written rather than answered by whatever agent the socket
 * happens to own.
 *
 * @param port the scoped channel or adapter
 * @param scope the caller's scope
 * @returns the runtime object to send, or the failure to answer with
 */
function bindScope(port: RecallCommandPort, scope: RecallScope): BoundScope {
  const agentId = boundedId(scope.agentId, "a scope agent id");
  if (!agentId.ok) {
    return { ok: false, error: failure("invalid-input", agentId.message) };
  }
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
type CommandOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: RecallSettingsFailure };

/**
 * The engine's words in the channel's `REJECTED` sentence, or `null`.
 *
 * The whole sentence must match: `the engine refused request <id>: <text>`.
 */
function refusedTextOf(error: { code: string; detail: string }): string | null {
  if (error.code !== "REJECTED") {
    return null;
  }
  return /^the engine refused request [^:\s]+: (.*)$/s.exec(error.detail)?.[1] ?? null;
}

/** Send one request, classify a rejection and keep the port's throw contained. */
async function sendCommand(
  port: RecallCommandPort,
  request: CommandRequest,
): Promise<CommandOutcome> {
  let result: CommandResult;
  try {
    result = await port.send(request);
  } catch {
    return {
      ok: false,
      error: failure("command-failed", "the command port threw instead of answering"),
    };
  }

  if (result.ok) {
    return { ok: true, data: result.data };
  }

  const refusedText = refusedTextOf(result.error);
  if (refusedText === RECALL_NO_RUNTIME_PORT) {
    const read = request.capability === "settings.getRecallStatus";
    return { ok: false, error: noRuntimePort(read, refusedText, result.error.code) };
  }

  const { detail, code, engineText } = result.error;
  return { ok: false, error: failure("command-failed", detail, code, engineText ?? null) };
}

/** Read the reply's optional `error` sentence. */
function errorTextOf(record: Record<string, unknown>): string | null {
  return readText(record["error"]);
}

/** Decode the enable/disable reply. */
function decodeSwitchAck(data: unknown, enabled: boolean): RecallSettingsResult<RecallSwitchAck> {
  const record = asRecord(data);
  if (record === null) {
    return malformedReply("payload");
  }
  if (record["success"] === false) {
    return {
      ok: false,
      error: mutationRefusal(errorTextOf(record), "the engine refused to change the recall switch"),
    };
  }

  const reported = record["enabled"];
  if (typeof reported !== "boolean") {
    return malformedReply("payload");
  }

  if (!enabled) {
    return {
      ok: true,
      value: { enabled: reported, buildStarted: null, reason: null, rereadRequired: true },
    };
  }

  const buildStarted = record["build_started"];
  const reason = record["reason"];
  if (typeof buildStarted !== "boolean" || (reason !== undefined && typeof reason !== "string")) {
    return malformedReply("payload");
  }

  return {
    ok: true,
    value: {
      enabled: reported,
      buildStarted,
      reason: typeof reason === "string" ? reason : null,
      rereadRequired: true,
    },
  };
}

/** Decode the build reply. */
function decodeBuildAck(data: unknown): RecallSettingsResult<RecallBuildAck> {
  const record = asRecord(data);
  if (record === null) {
    return malformedReply("payload");
  }
  if (record["success"] === false) {
    return {
      ok: false,
      error: mutationRefusal(errorTextOf(record), "the engine refused to start a recall build"),
    };
  }

  const started = record["started"];
  const buildId = record["build_id"];
  const reason = record["reason"];
  if (
    typeof started !== "boolean" ||
    (buildId !== undefined && typeof buildId !== "string") ||
    (reason !== undefined && typeof reason !== "string")
  ) {
    return malformedReply("payload");
  }

  return {
    ok: true,
    value: {
      started,
      buildId: typeof buildId === "string" && buildId !== "" ? buildId : null,
      reason: typeof reason === "string" ? reason : null,
      rereadRequired: true,
    },
  };
}

/** Decode the cancel reply. */
function decodeCancelAck(data: unknown): RecallSettingsResult<RecallCancelAck> {
  const record = asRecord(data);
  if (record === null) {
    return malformedReply("payload");
  }
  if (record["success"] === false) {
    return {
      ok: false,
      error: mutationRefusal(errorTextOf(record), "the engine refused to cancel the recall build"),
    };
  }

  const cancelled = record["cancelled"];
  if (typeof cancelled !== "boolean") {
    return malformedReply("payload");
  }
  return { ok: true, value: { cancelled, rereadRequired: true } };
}

/* The factory -------------------------------------------------------------- */

/**
 * Build the shared actions over one scoped channel.
 *
 * The returned object keeps no state: the port is the only thing it captures, so
 * no status is cached and no command is retried. Every method resolves; none
 * rejects.
 *
 * @param port the engine client surface (or a shell adapter) for one agent
 * @returns the four actions covering the five recall capabilities
 */
export function createRecallSettingsActions(port: RecallCommandPort): RecallSettingsActions {
  return {
    async readStatus(scope) {
      const bound = bindScope(port, scope);
      if (!bound.ok) {
        return { ok: false, error: bound.error };
      }

      const body: CapabilityInput<"settings.getRecallStatus"> = {};
      const outcome = await sendCommand(port, {
        capability: "settings.getRecallStatus",
        body,
        runtime: bound.runtime,
      });
      if (!outcome.ok) {
        return { ok: false, error: outcome.error };
      }

      const record = asRecord(outcome.data);
      if (record === null) {
        return malformedReply("payload");
      }
      // The reader strips `success`; only an explicit false is a refusal.
      if (record["success"] === false) {
        if (record["status"] !== null && record["status"] !== undefined) {
          return malformedReply("status");
        }
        return { ok: false, error: noRuntimePort(true, errorTextOf(record)) };
      }
      if (record["status"] === null) {
        return malformedReply("status");
      }

      const decoded = decodeRecallStatus(outcome.data);
      return decoded.ok ? { ok: true, value: decoded.value } : malformedReply(decoded.problem);
    },

    async setEnabled(scope, enabled) {
      if (typeof enabled !== "boolean") {
        return invalidInput("the recall switch takes a boolean");
      }
      const bound = bindScope(port, scope);
      if (!bound.ok) {
        return { ok: false, error: bound.error };
      }

      const body: CapabilityInput<"settings.enableRecall"> = {};
      const outcome = await sendCommand(port, {
        capability: enabled ? "settings.enableRecall" : "settings.disableRecall",
        body,
        runtime: bound.runtime,
      });
      return outcome.ok
        ? decodeSwitchAck(outcome.data, enabled)
        : { ok: false, error: outcome.error };
    },

    async build(scope, request = {}) {
      const bound = bindScope(port, scope);
      if (!bound.ok) {
        return { ok: false, error: bound.error };
      }

      const body: CapabilityInput<"settings.buildRecall"> = {
        mode: request?.full === true ? "full" : "incremental",
      };
      const outcome = await sendCommand(port, {
        capability: "settings.buildRecall",
        body,
        runtime: bound.runtime,
      });
      return outcome.ok ? decodeBuildAck(outcome.data) : { ok: false, error: outcome.error };
    },

    async cancel(scope, request = {}) {
      const bound = bindScope(port, scope);
      if (!bound.ok) {
        return { ok: false, error: bound.error };
      }

      const requested = request?.buildId;
      let buildId: string | undefined;
      if (requested !== undefined) {
        const bounded = boundedId(requested, "a build id");
        if (bounded.ok) {
          buildId = bounded.value;
        } else if (typeof requested !== "string" || requested.trim() !== "") {
          return { ok: false, error: failure("invalid-input", bounded.message) };
        }
      }

      const body: CapabilityInput<"settings.cancelRecall"> =
        buildId === undefined ? {} : { build_id: buildId };
      const outcome = await sendCommand(port, {
        capability: "settings.cancelRecall",
        body,
        runtime: bound.runtime,
      });
      return outcome.ok ? decodeCancelAck(outcome.data) : { ok: false, error: outcome.error };
    },
  };
}
