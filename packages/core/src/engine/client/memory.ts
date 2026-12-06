/**
 * The memory data plane: the seven registered `memory.*` reads and writes as
 * typed request construction, an injected transport, and a failure union a
 * surface branches on.
 *
 * The reply codec lives in `./memory-codec`, which decodes every payload, reads
 * the `success`/`error` envelope before any member, and decides whether a UTF-8
 * body is text. This module owns what a caller states and what it sends: the
 * request bodies, the pre-send path checks, the ports, and the seven actions.
 * Nothing here imports a socket or writes a wire id.
 *
 * A refusal is never an empty answer: several handlers answer `success: false`
 * with empty payload members, and the codec keeps that failure visible. Refusals
 * are classified from documented tokens (`ENOENT`, `EACCES`, `EPERM`, the
 * handler's path sentences, git's `fatal: path ... does not exist in` /
 * `bad object`); everything else is `refused` with the engine's sentence kept as
 * the message.
 *
 * Truncation is marked, never silent: the list read stops at
 * {@link MEMORY_MAX_LIST_ENTRIES}, and also marks a missing final `done` or an
 * engine `total` larger than what it delivered; history marks its `limit`.
 *
 * Writes are checked before they are sent: an absolute path, a drive letter, a
 * leading separator or a `..` segment is refused locally with `outside-root`
 * before the sender is called, so a refused request changes and sends nothing.
 * The same normalisation runs for reads and history paths.
 *
 * Registering the transport and exporting this module from the client barrel are
 * wiring changes outside this file.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";
import type { EngineClientError, EngineClientErrorCode } from "./errors.js";
import {
  MEMORY_MAX_ID_CHARS,
  MEMORY_MAX_PATH_CHARS,
  MEMORY_MAX_REF_CHARS,
  decodeDeleteReceipt,
  decodeMemoryCommitDiff,
  decodeMemoryFile,
  decodeMemoryFileAtRef,
  decodeMemoryHistory,
  decodeMemoryListChunk,
  decodeWriteReceipt,
  isBinaryText,
  isCommandResult,
  readEncoding,
} from "./memory-codec.js";
import type {
  MemoryCommitDiffReading,
  MemoryDecoded,
  MemoryDeleteReceipt,
  MemoryEncoding,
  MemoryFileAtRefReading,
  MemoryFileReading,
  MemoryFileView,
  MemoryHistoryPayload,
  MemoryHistoryReading,
  MemoryWriteReceipt,
} from "./memory-codec.js";
import type { CommandRequest, CommandResult } from "./types.js";

export {
  MEMORY_MAX_ID_CHARS,
  MEMORY_MAX_PATH_CHARS,
  MEMORY_MAX_REF_CHARS,
  decodeMemoryCommitDiff,
  decodeMemoryFile,
  decodeMemoryFileAtRef,
  decodeMemoryHistory,
  decodeMemoryListChunk,
} from "./memory-codec.js";
export type {
  MemoryCommitDiffReading,
  MemoryCommitView,
  MemoryDecodeProblem,
  MemoryDecoded,
  MemoryDeleteReceipt,
  MemoryEncoding,
  MemoryFileAtRefReading,
  MemoryFileReading,
  MemoryFileView,
  MemoryHistoryPayload,
  MemoryHistoryReading,
  MemoryListChunk,
  MemoryWriteReceipt,
} from "./memory-codec.js";

/** The seven capabilities this module speaks. */
export const MEMORY_CAPABILITIES = [
  "memory.list",
  "memory.readFile",
  "memory.writeFile",
  "memory.deleteFile",
  "memory.history",
  "memory.fileAtRef",
  "memory.commitDiff",
] as const satisfies readonly CapabilityName[];

export type MemoryCapability = (typeof MEMORY_CAPABILITIES)[number];
export const MEMORY_MAX_COMMIT_MESSAGE_CHARS = 4096;
/** The engine's own default for `memory.history`. */
export const MEMORY_DEFAULT_HISTORY_LIMIT = 50;
export const MEMORY_MIN_HISTORY_LIMIT = 1;
export const MEMORY_MAX_HISTORY_LIMIT = 200;
/** Most list entries one read will accumulate before it marks the read truncated. */
export const MEMORY_MAX_LIST_ENTRIES = 500;

/** This module's codes; an engine client code passes through unchanged. */
const MEMORY_FAILURE_CODES = [
  "invalid-request",
  "outside-root",
  "not-found",
  "permission-denied",
  "binary-file",
  "refused",
  "unreadable-answer",
  "transport-failed",
  /** The host could not copy the store before a reset; nothing was reset. */
  "backup-failed",
  /** The pre-reset copy exists but could not be read back; nothing was reset. */
  "backup-unreadable",
  /** The store no longer matches the facts the reset was confirmed on. */
  "target-changed",
] as const;

export type MemoryFailureCode = (typeof MEMORY_FAILURE_CODES)[number] | EngineClientErrorCode;

/** One failed memory operation; `code` is the only branch key. */
export interface MemoryFailure {
  readonly code: MemoryFailureCode;
  /** The engine's own text when it wrote one, this module's account otherwise. */
  readonly message: string;
}

export type MemorySettled<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: MemoryFailure };

/** The request bodies, projected from the protocol's capability table. */
export type MemoryListBody = CapabilityInput<"memory.list">;
export type MemoryReadFileBody = CapabilityInput<"memory.readFile">;
export type MemoryWriteFileBody = CapabilityInput<"memory.writeFile">;
export type MemoryDeleteFileBody = CapabilityInput<"memory.deleteFile">;
export type MemoryHistoryBody = CapabilityInput<"memory.history">;
export type MemoryFileAtRefBody = CapabilityInput<"memory.fileAtRef">;
export type MemoryCommitDiffBody = CapabilityInput<"memory.commitDiff">;

export interface MemoryListRequest {
  readonly agentId: string;
  /** Ask the engine to resolve wiki links between entries. */
  readonly includeReferences?: boolean;
}

export interface MemoryReadFileRequest {
  readonly agentId: string;
  readonly path: string;
  /** Defaults to `utf8`; use `base64` for bytes. */
  readonly encoding?: MemoryEncoding;
}

export interface MemoryWriteFileRequest {
  readonly agentId: string;
  readonly path: string;
  readonly content: string;
  readonly encoding?: MemoryEncoding;
  /** Omitted when empty; the engine then writes its own default subject. */
  readonly commitMessage?: string;
}

export interface MemoryDeleteFileRequest {
  readonly agentId: string;
  readonly path: string;
  readonly commitMessage?: string;
}

export interface MemoryHistoryRequest {
  readonly agentId: string;
  /** Narrow to one relative path; omitted reads the whole tree. */
  readonly filePath?: string;
  /** Clamped to `[1, MEMORY_MAX_HISTORY_LIMIT]`; defaults to 50. */
  readonly limit?: number;
}

export interface MemoryFileAtRefRequest {
  readonly agentId: string;
  readonly path: string;
  readonly ref: string;
}

export interface MemoryCommitDiffRequest {
  readonly agentId: string;
  readonly sha: string;
}

/** A built body, or the failure that stopped it before a send. */
export type MemoryBuild<Body> =
  | { readonly ok: true; readonly body: Body }
  | { readonly ok: false; readonly failure: MemoryFailure };

export interface MemoryListReading {
  readonly entries: readonly MemoryFileView[];
  /** The engine's own count of files in the tree. */
  readonly total: number;
  /** `false` is an answer, not a failure: the tree is empty because memory is off. */
  readonly memfsEnabled: boolean | null;
  readonly memfsInitialized: boolean | null;
  /** The read holds less than the engine's tree, for one of the reasons above. */
  readonly truncated: boolean;
  /** The engine answered with no entries and nothing was cut. */
  readonly empty: boolean;
  readonly chunks: number;
}

/**
 * The tokens that turn an engine sentence into a specific failure code. This is
 * the only place engine prose is inspected; the rest of the sentence is kept as
 * the failure's message and never parsed.
 */
const MEMORY_REFUSAL_MARKERS: readonly {
  readonly marker: string;
  readonly code: MemoryFailureCode;
}[] = [
  { marker: "path must resolve inside the memory root", code: "outside-root" },
  { marker: "path must be a non-empty relative path", code: "outside-root" },
  { marker: "ENOENT", code: "not-found" },
  { marker: "does not exist in", code: "not-found" },
  { marker: "but not in", code: "not-found" },
  { marker: "bad object", code: "not-found" },
  { marker: "invalid object name", code: "not-found" },
  { marker: "EACCES", code: "permission-denied" },
  { marker: "EPERM", code: "permission-denied" },
  { marker: "memfs is not enabled", code: "permission-denied" },
];

/**
 * Classify one engine refusal sentence.
 *
 * @param message the engine's own sentence
 * @returns the specific code when a documented token is present, `refused` otherwise
 */
export function classifyMemoryRefusal(message: string): MemoryFailureCode {
  for (const entry of MEMORY_REFUSAL_MARKERS) {
    if (message.includes(entry.marker)) return entry.code;
  }
  return "refused";
}

/** Why a path was refused before a send. */
export type MemoryPathProblem = "empty" | "too-long" | "invalid" | "absolute" | "escaping";

export type MemoryPathRead =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly problem: MemoryPathProblem };

/** Control characters and the drive-letter colon: not part of a relative path. */
const MEMORY_PATH_INVALID_PATTERN = /[\u0000-\u001f\u007f:]/;
const MEMORY_SHA_PATTERN = /^[0-9a-f]{4,64}$/i;
/** Strict padded base64: what the engine's Buffer decode round-trips. */
const MEMORY_BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Validate and normalise one memory-relative path. Backslashes are rewritten to
 * `/`, because callers run on either host and a git pathspec always uses `/`;
 * the result is the spelling the engine's own `relative()` check agrees with.
 *
 * @param value the untrusted path
 * @returns the normalised path, or the problem that refused it
 */
export function readMemoryPath(value: unknown): MemoryPathRead {
  if (typeof value !== "string" || value.trim() === "") return { ok: false, problem: "empty" };
  if (value.length > MEMORY_MAX_PATH_CHARS) return { ok: false, problem: "too-long" };
  if (value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/.test(value)) {
    return { ok: false, problem: "absolute" };
  }
  if (MEMORY_PATH_INVALID_PATTERN.test(value)) return { ok: false, problem: "invalid" };
  const segments: string[] = [];
  for (const segment of value.split(/[\\/]+/)) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return { ok: false, problem: "escaping" };
    segments.push(segment);
  }
  // `.`, `./` and a bare separator name the root itself, which is not a file.
  return segments.length === 0
    ? { ok: false, problem: "empty" }
    : { ok: true, path: segments.join("/") };
}

function readAgentId(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "" || value.length > MEMORY_MAX_ID_CHARS) {
    return null;
  }
  return MEMORY_PATH_INVALID_PATTERN.test(value) ? null : value;
}

/**
 * Read one agent id for a memory command, or `null` when it cannot name one.
 *
 * Exported so a sibling memory module identifies an agent by the same rule
 * instead of growing a second one.
 *
 * @param value the untrusted agent id
 * @returns the id, or `null`
 */
export function readMemoryAgentId(value: unknown): string | null {
  return readAgentId(value);
}

/** Only hex: the engine passes the sha as a bare `git show` argument. */
function readSha(value: unknown): string | null {
  return typeof value === "string" && MEMORY_SHA_PATTERN.test(value) ? value : null;
}

/** A `-` prefix would be an option; a `:` would move git's ref/path separator. */
function readRef(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "" || value.length > MEMORY_MAX_REF_CHARS) {
    return null;
  }
  if (value.startsWith("-") || value.includes(":")) return null;
  return /[\u0000-\u001f\u007f\s]/.test(value) ? null : value;
}

/** An optional text read: `null` means "omit the member". */
type OptionalTextRead =
  { readonly ok: true; readonly value: string | null } | { readonly ok: false };

/** Read an optional commit message, trimmed; empty means omit. */
function readCommitMessage(value: unknown): OptionalTextRead {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string" || value.length > MEMORY_MAX_COMMIT_MESSAGE_CHARS) {
    return { ok: false };
  }
  const trimmed = value.trim();
  return { ok: true, value: trimmed === "" ? null : trimmed };
}

/** Read one path that may be omitted: `undefined` or `null` means "all paths". */
function readOptionalPath(value: unknown): MemoryBuild<string | null> {
  if (value === undefined || value === null) return { ok: true, body: null };
  const read = readMemoryPath(value);
  return read.ok
    ? { ok: true, body: read.path }
    : { ok: false, failure: memoryPathFailure(read.problem) };
}

/**
 * A non-number is refused rather than clamped: the engine's inbound guard does
 * not check this type, so a string would reach `git --max-count` and the command
 * would answer nothing, which a caller would see as a timeout.
 */
function readHistoryLimit(value: unknown): number | null {
  if (value === undefined) return MEMORY_DEFAULT_HISTORY_LIMIT;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const floored = Math.floor(value);
  return Math.min(MEMORY_MAX_HISTORY_LIMIT, Math.max(MEMORY_MIN_HISTORY_LIMIT, floored));
}

const AGENT_TEXT = "A memory command needs a non-empty agent id.";
const PATH_TEXT = "A memory path must be a non-empty relative path.";
const ABSOLUTE_PATH_TEXT = "A memory path must be relative to the memory root.";
const ESCAPING_PATH_TEXT = "A memory path must stay inside the memory root.";
const INVALID_PATH_TEXT = "A memory path contains a character the memory root cannot hold.";
const ENCODING_TEXT = "A memory encoding must be utf8 or base64.";
const BASE64_TEXT = "A base64 memory body must be valid base64.";
const CONTENT_TEXT = "A memory write needs string content.";
const COMMIT_MESSAGE_TEXT = "A memory commit message must be a short string.";
const LIMIT_TEXT = "A memory history window must be a number.";
const SHA_TEXT = "A memory commit sha must be hexadecimal.";
const REF_TEXT = "A memory ref must be a revision expression without whitespace.";
const INCLUDE_REFERENCES_TEXT = "includeReferences must be a boolean.";
const UNREADABLE_ANSWER_TEXT = "The engine's memory answer could not be read.";
const TRANSPORT_FAILED_TEXT = "The memory request could not be sent.";
const BINARY_TEXT = "The memory file is binary; read it with base64 encoding.";
const ENCODING_MISMATCH_TEXT = "The engine answered a memory read in a different encoding.";

/**
 * The failure for one refused path problem.
 *
 * Exported so a sibling module that applies the same path rule (the memory
 * graph's reader) relays the same sentence instead of writing a second one.
 */
export function memoryPathFailure(problem: MemoryPathProblem): MemoryFailure {
  switch (problem) {
    case "absolute":
      return { code: "outside-root", message: ABSOLUTE_PATH_TEXT };
    case "escaping":
      return { code: "outside-root", message: ESCAPING_PATH_TEXT };
    case "invalid":
      return { code: "invalid-request", message: INVALID_PATH_TEXT };
    case "empty":
    case "too-long":
      return { code: "invalid-request", message: PATH_TEXT };
  }
}

/** One build failure with a fixed sentence. */
function buildFailure<Body>(code: MemoryFailureCode, message: string): MemoryBuild<Body> {
  return { ok: false, failure: { code, message } };
}

/** Build one list body, or the failure that stopped it. */
export function buildMemoryListBody(request: MemoryListRequest): MemoryBuild<MemoryListBody> {
  const agentId = readAgentId(request.agentId);
  const includeReferences = request.includeReferences;
  if (agentId === null) return buildFailure("invalid-request", AGENT_TEXT);
  if (includeReferences !== undefined && typeof includeReferences !== "boolean") {
    return buildFailure("invalid-request", INCLUDE_REFERENCES_TEXT);
  }
  return {
    ok: true,
    body: {
      agent_id: agentId,
      ...(includeReferences === true ? { include_references: true } : {}),
    },
  };
}

/** Build one file-read body, or the failure that stopped it. */
export function buildMemoryReadFileBody(
  request: MemoryReadFileRequest,
): MemoryBuild<MemoryReadFileBody> {
  const agentId = readAgentId(request.agentId);
  const path = readMemoryPath(request.path);
  const encoding = request.encoding ?? "utf8";
  if (agentId === null) return buildFailure("invalid-request", AGENT_TEXT);
  if (!path.ok) return { ok: false, failure: memoryPathFailure(path.problem) };
  if (readEncoding(encoding) === null) return buildFailure("invalid-request", ENCODING_TEXT);
  return { ok: true, body: { agent_id: agentId, path: path.path, encoding } };
}

/**
 * Build one file-write body, or the failure that stopped it. The base64 body is
 * validated here because the engine's `Buffer.from` silently skips characters it
 * cannot decode: a typo would otherwise write different bytes than the caller
 * holds, with no error anywhere.
 */
export function buildMemoryWriteFileBody(
  request: MemoryWriteFileRequest,
): MemoryBuild<MemoryWriteFileBody> {
  const agentId = readAgentId(request.agentId);
  const path = readMemoryPath(request.path);
  const encoding = request.encoding ?? "utf8";
  const commitMessage = readCommitMessage(request.commitMessage);
  if (agentId === null) return buildFailure("invalid-request", AGENT_TEXT);
  if (!path.ok) return { ok: false, failure: memoryPathFailure(path.problem) };
  if (readEncoding(encoding) === null) return buildFailure("invalid-request", ENCODING_TEXT);
  if (typeof request.content !== "string") return buildFailure("invalid-request", CONTENT_TEXT);
  if (encoding === "base64" && !MEMORY_BASE64_PATTERN.test(request.content)) {
    return buildFailure("invalid-request", BASE64_TEXT);
  }
  if (!commitMessage.ok) return buildFailure("invalid-request", COMMIT_MESSAGE_TEXT);
  return {
    ok: true,
    body: {
      agent_id: agentId,
      path: path.path,
      content: request.content,
      encoding,
      ...(commitMessage.value === null ? {} : { commit_message: commitMessage.value }),
    },
  };
}

/** Build one file-delete body, or the failure that stopped it. */
export function buildMemoryDeleteFileBody(
  request: MemoryDeleteFileRequest,
): MemoryBuild<MemoryDeleteFileBody> {
  const agentId = readAgentId(request.agentId);
  const path = readMemoryPath(request.path);
  const commitMessage = readCommitMessage(request.commitMessage);
  if (agentId === null) return buildFailure("invalid-request", AGENT_TEXT);
  if (!path.ok) return { ok: false, failure: memoryPathFailure(path.problem) };
  if (!commitMessage.ok) return buildFailure("invalid-request", COMMIT_MESSAGE_TEXT);
  return {
    ok: true,
    body: {
      agent_id: agentId,
      path: path.path,
      ...(commitMessage.value === null ? {} : { commit_message: commitMessage.value }),
    },
  };
}

/** Build one history body, or the failure that stopped it. */
export function buildMemoryHistoryBody(
  request: MemoryHistoryRequest,
): MemoryBuild<MemoryHistoryBody> {
  const agentId = readAgentId(request.agentId);
  const limit = readHistoryLimit(request.limit);
  const filePath = readOptionalPath(request.filePath);
  if (agentId === null) return buildFailure("invalid-request", AGENT_TEXT);
  if (limit === null) return buildFailure("invalid-request", LIMIT_TEXT);
  if (!filePath.ok) return filePath;
  return {
    ok: true,
    body: {
      agent_id: agentId,
      limit,
      ...(filePath.body === null ? {} : { file_path: filePath.body }),
    },
  };
}

/** Build one read-at-ref body, or the failure that stopped it. */
export function buildMemoryFileAtRefBody(
  request: MemoryFileAtRefRequest,
): MemoryBuild<MemoryFileAtRefBody> {
  const agentId = readAgentId(request.agentId);
  const filePath = readMemoryPath(request.path);
  const ref = readRef(request.ref);
  if (agentId === null) return buildFailure("invalid-request", AGENT_TEXT);
  if (!filePath.ok) return { ok: false, failure: memoryPathFailure(filePath.problem) };
  if (ref === null) return buildFailure("invalid-request", REF_TEXT);
  return { ok: true, body: { agent_id: agentId, file_path: filePath.path, ref } };
}

/** Build one commit-diff body, or the failure that stopped it. */
export function buildMemoryCommitDiffBody(
  request: MemoryCommitDiffRequest,
): MemoryBuild<MemoryCommitDiffBody> {
  const agentId = readAgentId(request.agentId);
  const sha = readSha(request.sha);
  if (agentId === null) return buildFailure("invalid-request", AGENT_TEXT);
  if (sha === null) return buildFailure("invalid-request", SHA_TEXT);
  return { ok: true, body: { agent_id: agentId, sha } };
}

/** A classified failure from an engine client error: the engine's words first. */
function engineFailure(error: EngineClientError): MemoryFailure {
  return { code: error.code, message: error.engineText ?? error.detail };
}

function transportFailure<T>(): MemorySettled<T> {
  return { ok: false, failure: { code: "transport-failed", message: TRANSPORT_FAILED_TEXT } };
}

function unreadableAnswer<T>(): MemorySettled<T> {
  return { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE_ANSWER_TEXT } };
}

/** Turn a non-value decode into the failure arm. */
function decodeFailure<T>(decoded: MemoryDecoded<T>): MemorySettled<T> {
  return decoded.kind === "refused"
    ? {
        ok: false,
        failure: { code: classifyMemoryRefusal(decoded.message), message: decoded.message },
      }
    : unreadableAnswer();
}

/** Send one command and answer with its payload or the classified failure. */
async function sendOnce(ports: MemoryPorts, call: CommandRequest): Promise<MemorySettled<unknown>> {
  let reply: unknown;
  try {
    reply = await ports.send(call);
  } catch {
    return transportFailure();
  }
  if (!isCommandResult(reply)) return transportFailure();
  if (!reply.ok) return { ok: false, failure: engineFailure(reply.error) };
  return { ok: true, value: reply.data };
}

export type MemorySend = (request: CommandRequest) => Promise<CommandResult>;

/**
 * Run the chunked list command. `memory.list` answers with several frames under
 * one request id, and the ordinary sender settles on the first matching frame. A
 * host that wants the whole tree must route the later frames itself and call
 * `receive` with each payload in arrival order, including the first. The
 * returned promise settles with the channel's outcome; its `data` is ignored
 * when `receive` was called.
 */
export type MemoryListStream = (
  request: CommandRequest,
  receive: (chunk: unknown) => void,
) => Promise<CommandResult>;

/** What this module needs from its owner. */
export interface MemoryPorts {
  /** Send one command and answer with its classified result. */
  readonly send: MemorySend;
  /**
   * Deliver every `memory.list` chunk. A host that cannot route the later
   * frames omits this: list reads then assemble the one chunk the sender answers
   * and are marked truncated whenever that chunk is not the last.
   */
  readonly streamList?: MemoryListStream;
}

/** The seven reads and writes a memory surface mounts. */
export interface MemoryActions {
  readonly list: (request: MemoryListRequest) => Promise<MemorySettled<MemoryListReading>>;
  readonly readFile: (request: MemoryReadFileRequest) => Promise<MemorySettled<MemoryFileReading>>;
  readonly writeFile: (
    request: MemoryWriteFileRequest,
  ) => Promise<MemorySettled<MemoryWriteReceipt>>;
  readonly deleteFile: (
    request: MemoryDeleteFileRequest,
  ) => Promise<MemorySettled<MemoryDeleteReceipt>>;
  readonly history: (request: MemoryHistoryRequest) => Promise<MemorySettled<MemoryHistoryReading>>;
  readonly fileAtRef: (
    request: MemoryFileAtRefRequest,
  ) => Promise<MemorySettled<MemoryFileAtRefReading>>;
  readonly commitDiff: (
    request: MemoryCommitDiffRequest,
  ) => Promise<MemorySettled<MemoryCommitDiffReading>>;
}

/**
 * Assemble decoded list chunks into one reading. The entry cap is applied while
 * appending, so a tree larger than {@link MEMORY_MAX_LIST_ENTRIES} still answers
 * with the first entries and a marked truncation. A refusal in any chunk fails
 * the whole read: a list with a hole would otherwise present as complete.
 */
function assembleMemoryList(chunks: readonly unknown[]): MemorySettled<MemoryListReading> {
  if (chunks.length === 0) return unreadableAnswer();
  const entries: MemoryFileView[] = [];
  let total = 0;
  let done = false;
  let memfsEnabled: boolean | null = null;
  let memfsInitialized: boolean | null = null;
  let truncated = false;
  for (const chunk of chunks) {
    const decoded = decodeMemoryListChunk(chunk);
    if (decoded.kind !== "value") return decodeFailure(decoded);
    const part = decoded.value;
    total = Math.max(total, part.total);
    done = done || part.done;
    memfsEnabled = part.memfsEnabled ?? memfsEnabled;
    memfsInitialized = part.memfsInitialized ?? memfsInitialized;
    for (const entry of part.entries) {
      if (entries.length >= MEMORY_MAX_LIST_ENTRIES) {
        truncated = true;
        continue;
      }
      entries.push(entry);
    }
  }
  if (!done || (done && entries.length < total)) truncated = true;
  return {
    ok: true,
    value: {
      entries,
      total,
      memfsEnabled,
      memfsInitialized,
      truncated,
      empty: entries.length === 0 && !truncated,
      chunks: chunks.length,
    },
  };
}

/** The list read, including its optional chunk stream. */
async function listMemoryFiles(
  ports: MemoryPorts,
  request: MemoryListRequest,
): Promise<MemorySettled<MemoryListReading>> {
  const built = buildMemoryListBody(request);
  if (!built.ok) return built;
  const call: CommandRequest = { capability: "memory.list", body: built.body };
  const stream = ports.streamList;
  if (stream === undefined) {
    const sent = await sendOnce(ports, call);
    return sent.ok ? assembleMemoryList([sent.value]) : sent;
  }
  const chunks: unknown[] = [];
  let settled: unknown;
  try {
    settled = await stream(call, (chunk) => {
      chunks.push(chunk);
    });
  } catch {
    return transportFailure();
  }
  if (!isCommandResult(settled)) return transportFailure();
  if (!settled.ok) return { ok: false, failure: engineFailure(settled.error) };
  return assembleMemoryList(chunks.length === 0 ? [settled.data] : chunks);
}

/** One command through the shared plumbing. */
async function perform<Body, Decoded, T>(
  ports: MemoryPorts,
  capability: MemoryCapability,
  built: MemoryBuild<Body>,
  decode: (response: unknown) => MemoryDecoded<Decoded>,
  finish: (value: Decoded, body: Body) => MemorySettled<T>,
): Promise<MemorySettled<T>> {
  if (!built.ok) return built;
  const sent = await sendOnce(ports, { capability, body: built.body });
  if (!sent.ok) return sent;
  const decoded = decode(sent.value);
  return decoded.kind === "value" ? finish(decoded.value, built.body) : decodeFailure(decoded);
}

function accept<T>(value: T): MemorySettled<T> {
  return { ok: true, value };
}

/** Mark a UTF-8 reading binary, and refuse an encoding the caller did not ask for. */
function finishFileReading(
  value: MemoryFileReading,
  body: MemoryReadFileBody,
): MemorySettled<MemoryFileReading> {
  if (value.encoding !== (body.encoding ?? "utf8")) {
    return { ok: false, failure: { code: "unreadable-answer", message: ENCODING_MISMATCH_TEXT } };
  }
  return value.encoding === "utf8" && isBinaryText(value.content)
    ? { ok: false, failure: { code: "binary-file", message: BINARY_TEXT } }
    : { ok: true, value };
}

function finishFileAtRef(value: MemoryFileAtRefReading): MemorySettled<MemoryFileAtRefReading> {
  return isBinaryText(value.content)
    ? { ok: false, failure: { code: "binary-file", message: BINARY_TEXT } }
    : { ok: true, value };
}

/** Mark history truncated when the engine's own cap was reached. */
function finishHistory(
  value: MemoryHistoryPayload,
  body: MemoryHistoryBody,
): MemorySettled<MemoryHistoryReading> {
  const limit = body.limit ?? MEMORY_DEFAULT_HISTORY_LIMIT;
  return {
    ok: true,
    value: {
      ...value,
      truncated: value.commits.length >= limit,
      empty: value.commits.length === 0,
    },
  };
}

/**
 * Build the seven actions over one injected transport. The actions keep no
 * state, so a second read cannot reuse an earlier answer and a refused request
 * is known to have sent nothing.
 */
export function createMemoryActions(ports: MemoryPorts): MemoryActions {
  return {
    list: (request) => listMemoryFiles(ports, request),
    readFile: (request) =>
      perform(
        ports,
        "memory.readFile",
        buildMemoryReadFileBody(request),
        decodeMemoryFile,
        finishFileReading,
      ),
    writeFile: (request) =>
      perform(
        ports,
        "memory.writeFile",
        buildMemoryWriteFileBody(request),
        decodeWriteReceipt,
        accept,
      ),
    deleteFile: (request) =>
      perform(
        ports,
        "memory.deleteFile",
        buildMemoryDeleteFileBody(request),
        decodeDeleteReceipt,
        accept,
      ),
    history: (request) =>
      perform(
        ports,
        "memory.history",
        buildMemoryHistoryBody(request),
        decodeMemoryHistory,
        finishHistory,
      ),
    fileAtRef: (request) =>
      perform(
        ports,
        "memory.fileAtRef",
        buildMemoryFileAtRefBody(request),
        decodeMemoryFileAtRef,
        finishFileAtRef,
      ),
    commitDiff: (request) =>
      perform(
        ports,
        "memory.commitDiff",
        buildMemoryCommitDiffBody(request),
        decodeMemoryCommitDiff,
        accept,
      ),
  };
}
