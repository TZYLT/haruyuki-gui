/**
 * The memory family's reply codec: the success/refusal envelope, the decoding
 * of every memory reply into the views a surface paints, the binary-content
 * decision, and the port's reply guard.
 *
 * This module is the lower half of the memory data plane. It resolves no
 * capability name and builds no request; `./memory` owns those and re-exports
 * this surface. Nothing here imports `./memory`, so the dependency runs one way.
 *
 * A refusal is never an empty answer: the envelope is read before any payload
 * member, because several handlers send `entries: []`, `content: null` or
 * `diff: null` beside `success: false`.
 *
 * The engine decodes both file reads as UTF-8 unconditionally, so invalid bytes
 * arrive as U+FFFD; a UTF-8 body carrying one is what {@link isBinaryText}
 * reports, so the action can answer `binary-file` instead of painting mojibake.
 */

import { ENGINE_CLIENT_ERROR_CODES, type EngineClientErrorCode } from "./errors.js";
import type { CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Bounds shared with the request validators                                 */
/* ------------------------------------------------------------------------- */

export const MEMORY_MAX_PATH_CHARS = 4096;
export const MEMORY_MAX_ID_CHARS = 256;
export const MEMORY_MAX_REF_CHARS = 256;

/** The encodings the two file commands accept. */
export type MemoryEncoding = "utf8" | "base64";

/** U+FFFD: what the engine's UTF-8 decode writes for a byte it cannot read. */
const MEMORY_REPLACEMENT_CHARACTER = "\uFFFD";

const REFUSAL_FALLBACK_TEXT = "The engine refused the memory command without a reason.";

/* ------------------------------------------------------------------------- */
/* Narrowing helpers                                                         */
/* ------------------------------------------------------------------------- */

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readText(value: unknown, max: number): string | null {
  return typeof value === "string" && value !== "" && value.length <= max ? value : null;
}

function readString(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function readEncoding(value: unknown): MemoryEncoding | null {
  return value === "utf8" || value === "base64" ? value : null;
}

function isEngineClientErrorCode(value: unknown): value is EngineClientErrorCode {
  return (
    typeof value === "string" && (ENGINE_CLIENT_ERROR_CODES as readonly string[]).includes(value)
  );
}

/* ------------------------------------------------------------------------- */
/* Decoded readings                                                          */
/* ------------------------------------------------------------------------- */

export interface MemoryFileView {
  readonly path: string;
  readonly isSystem: boolean;
  readonly description: string | null;
  /** The entry body, or `""` for an image entry. */
  readonly content: string;
  readonly size: number;
  readonly kind: "markdown" | "image";
  readonly mimeType: string | null;
  /** Resolved wiki references, or `null` when they were not requested. */
  readonly references: readonly string[] | null;
}

export interface MemoryFileReading {
  readonly path: string;
  readonly encoding: MemoryEncoding;
  readonly content: string;
}

export interface MemoryCommitView {
  readonly sha: string;
  readonly message: string;
  readonly timestamp: string;
  readonly authorName: string | null;
}

/** The commit list a history reply decodes to, before the cap is applied. */
export interface MemoryHistoryPayload {
  readonly filePath: string;
  readonly commits: readonly MemoryCommitView[];
}

export interface MemoryHistoryReading extends MemoryHistoryPayload {
  /** The engine's `limit` was reached, so older commits may exist. */
  readonly truncated: boolean;
  readonly empty: boolean;
}

export interface MemoryFileAtRefReading {
  readonly filePath: string;
  readonly ref: string;
  readonly content: string;
}

export interface MemoryCommitDiffReading {
  readonly sha: string;
  readonly diff: string;
}

export interface MemoryWriteReceipt {
  readonly path: string;
  /** `false` means the write made no change. */
  readonly committed: boolean;
  readonly commitSha: string | null;
}

export interface MemoryDeleteReceipt {
  readonly path: string;
  /**
   * Delete is idempotent and reports success without a commit when the path was
   * already absent, so "no commit" is how the reply says "nothing to remove".
   */
  readonly found: boolean;
  readonly committed: boolean;
  readonly commitSha: string | null;
}

/** One decoded `memory.list` chunk. */
export interface MemoryListChunk {
  readonly entries: readonly MemoryFileView[];
  readonly total: number;
  readonly done: boolean;
  readonly memfsEnabled: boolean | null;
  readonly memfsInitialized: boolean | null;
}

/* ------------------------------------------------------------------------- */
/* Decoding                                                                  */
/* ------------------------------------------------------------------------- */

/** The member of a success reply this module could not read. */
export type MemoryDecodeProblem = "payload" | "entry" | "count" | "field";

export type MemoryDecoded<T> =
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "unreadable"; readonly problem: MemoryDecodeProblem };

/** The reply envelope, read before any payload member is looked at. */
type EnvelopeRead =
  | { readonly kind: "payload"; readonly record: Record<string, unknown> }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "unreadable"; readonly problem: MemoryDecodeProblem };

/**
 * Read the `success`/`error` envelope. This runs before every payload decode on
 * purpose: several handlers send empty payload members on a refusal, so reading
 * the member first would turn "the engine said no" into "there is nothing
 * there".
 *
 * `frame-reader.ts` strips `success` from successful replies before forwarding
 * `data`, so an omitted `success` (with no `error` string) is treated as a
 * payload envelope too (matching `topic-decode.ts`).
 */
function readEnvelope(response: unknown): EnvelopeRead {
  const record = readRecord(response);
  if (record === null) return { kind: "unreadable", problem: "payload" };
  const success = record["success"];
  if (success !== undefined && typeof success !== "boolean") {
    return { kind: "unreadable", problem: "payload" };
  }
  const rawError = record["error"];
  const message = typeof rawError === "string" && rawError.trim() !== "" ? rawError : null;
  if (success === false || (success === undefined && message !== null)) {
    return { kind: "refused", message: message ?? REFUSAL_FALLBACK_TEXT };
  }
  return { kind: "payload", record };
}

function valueOf<T>(value: T): MemoryDecoded<T> {
  return { kind: "value", value };
}

function unreadableOf(problem: MemoryDecodeProblem): MemoryDecoded<never> {
  return { kind: "unreadable", problem };
}

/** Decode a payload through one reader, refusing a `null` read. */
function decodePayload<T>(
  response: unknown,
  read: (record: Record<string, unknown>) => T | null,
): MemoryDecoded<T> {
  const envelope = readEnvelope(response);
  if (envelope.kind !== "payload") {
    return envelope.kind === "refused" ? envelope : unreadableOf(envelope.problem);
  }
  const value = read(envelope.record);
  return value === null ? unreadableOf("payload") : valueOf(value);
}

/**
 * Decode one memory payload through one reader, with the envelope read first.
 *
 * Exported so a sibling module over the same family decodes an answer by this
 * module's rule rather than by a second one: a refusal is never an empty answer,
 * and a member that cannot be read is an unreadable answer rather than a value
 * with `null` in it.
 *
 * @param response whatever the transport answered
 * @param read the payload reader; `null` refuses the answer
 * @returns the decoded value, the engine's refusal, or an unreadable problem
 */
export function decodeMemoryPayload<T>(
  response: unknown,
  read: (record: Record<string, unknown>) => T | null,
): MemoryDecoded<T> {
  return decodePayload(response, read);
}

/** The resolved wiki references, `null` when absent, `undefined` when malformed. */
function readReferenceList(value: unknown): readonly string[] | null | undefined {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return undefined;
  return value.every((item) => typeof item === "string") ? value : undefined;
}

/**
 * Read one list entry. Display-only members (`description`, `kind`,
 * `mime_type`) fall back instead of refusing the chunk; the path, the body and
 * the size are structural and an unreadable one refuses it.
 */
function readFileEntry(value: unknown): MemoryFileView | null {
  const record = readRecord(value);
  if (record === null) return null;
  const path = readText(record["relative_path"], MEMORY_MAX_PATH_CHARS);
  const isSystem = record["is_system"];
  const content = record["content"];
  const size = readCount(record["size"]);
  const references = readReferenceList(record["references"]);
  if (
    path === null ||
    typeof isSystem !== "boolean" ||
    typeof content !== "string" ||
    size === null ||
    references === undefined
  ) {
    return null;
  }
  const description = readString(record["description"], MEMORY_MAX_PATH_CHARS);
  const mimeType = readString(record["mime_type"], MEMORY_MAX_ID_CHARS);
  const kindWord = record["kind"];
  const kind =
    kindWord === "markdown" || kindWord === "image"
      ? kindWord
      : mimeType !== null && mimeType.startsWith("image/")
        ? "image"
        : "markdown";
  return { path, isSystem, description, content, size, kind, mimeType, references };
}

/** Decode one `memory.list` chunk. */
export function decodeMemoryListChunk(response: unknown): MemoryDecoded<MemoryListChunk> {
  const envelope = readEnvelope(response);
  if (envelope.kind !== "payload") {
    return envelope.kind === "refused" ? envelope : unreadableOf(envelope.problem);
  }
  const record = envelope.record;
  const rawEntries = record["entries"];
  const done = record["done"];
  const total = readCount(record["total"]);
  if (!Array.isArray(rawEntries) || typeof done !== "boolean" || total === null) {
    return unreadableOf("payload");
  }
  const entries: MemoryFileView[] = [];
  for (const raw of rawEntries) {
    const entry = readFileEntry(raw);
    if (entry === null) return unreadableOf("entry");
    entries.push(entry);
  }
  return valueOf({
    entries,
    total,
    done,
    memfsEnabled: readBoolean(record["memfs_enabled"]),
    memfsInitialized: readBoolean(record["memfs_initialized"]),
  });
}

/** Decode one `memory.readFile` reply; a success with `null` content is unreadable. */
export function decodeMemoryFile(response: unknown): MemoryDecoded<MemoryFileReading> {
  return decodePayload(response, (record) => {
    const path = readText(record["path"], MEMORY_MAX_PATH_CHARS);
    const encoding = readEncoding(record["encoding"]);
    const content = record["content"];
    return path === null || encoding === null || typeof content !== "string"
      ? null
      : { path, encoding, content };
  });
}

/** Decode one `memory.fileAtRef` reply. */
export function decodeMemoryFileAtRef(response: unknown): MemoryDecoded<MemoryFileAtRefReading> {
  return decodePayload(response, (record) => {
    const filePath = readText(record["file_path"], MEMORY_MAX_PATH_CHARS);
    const ref = readText(record["ref"], MEMORY_MAX_REF_CHARS);
    const content = record["content"];
    return filePath === null || ref === null || typeof content !== "string"
      ? null
      : { filePath, ref, content };
  });
}

/** Decode one `memory.history` reply. */
export function decodeMemoryHistory(response: unknown): MemoryDecoded<MemoryHistoryPayload> {
  return decodePayload(response, (record) => {
    const filePath = record["file_path"];
    const rawCommits = record["commits"];
    if (typeof filePath !== "string" || !Array.isArray(rawCommits)) return null;
    const commits: MemoryCommitView[] = [];
    for (const raw of rawCommits) {
      const commit = readRecord(raw);
      if (commit === null) return null;
      const sha = readText(commit["sha"], 64);
      const message = typeof commit["message"] === "string" ? commit["message"] : null;
      const timestamp = readText(commit["timestamp"], 64);
      if (sha === null || message === null || timestamp === null) return null;
      commits.push({
        sha,
        message,
        timestamp,
        authorName: readString(commit["author_name"], MEMORY_MAX_ID_CHARS),
      });
    }
    return { filePath, commits };
  });
}

/** Decode one `memory.commitDiff` reply. */
export function decodeMemoryCommitDiff(response: unknown): MemoryDecoded<MemoryCommitDiffReading> {
  return decodePayload(response, (record) => {
    const sha = readText(record["sha"], 64);
    const diff = record["diff"];
    return sha === null || typeof diff !== "string" ? null : { sha, diff };
  });
}

/** Decode one write receipt; `committed` is required, not optional. */
export function decodeWriteReceipt(response: unknown): MemoryDecoded<MemoryWriteReceipt> {
  return decodePayload(response, (record) => {
    const path = readText(record["path"], MEMORY_MAX_PATH_CHARS);
    const committed = record["committed"];
    const rawSha = record["commit_sha"];
    if (path === null || typeof committed !== "boolean") return null;
    if (rawSha !== undefined && (typeof rawSha !== "string" || rawSha === "")) return null;
    return { path, committed, commitSha: typeof rawSha === "string" ? rawSha : null };
  });
}

/** Decode one delete receipt; `found` is derived from the idempotent `committed`. */
export function decodeDeleteReceipt(response: unknown): MemoryDecoded<MemoryDeleteReceipt> {
  return decodePayload(response, (record) => {
    const path = readText(record["path"], MEMORY_MAX_PATH_CHARS);
    const committed = record["committed"];
    const rawSha = record["commit_sha"];
    if (path === null || typeof committed !== "boolean") return null;
    if (rawSha !== undefined && (typeof rawSha !== "string" || rawSha === "")) return null;
    return {
      path,
      found: committed,
      committed,
      commitSha: typeof rawSha === "string" ? rawSha : null,
    };
  });
}

/* ------------------------------------------------------------------------- */
/* Port guard and binary decision                                            */
/* ------------------------------------------------------------------------- */

/** Whether a UTF-8 body carries bytes the engine's decoder replaced. */
export function isBinaryText(content: string): boolean {
  return content.includes(MEMORY_REPLACEMENT_CHARACTER);
}

/**
 * Whether a value is a well-formed command result. The port is a boundary: a
 * host that answers `undefined`, or an object with no readable `ok`, broke its
 * contract and is a transport failure rather than an answer to decode.
 */
export function isCommandResult(value: unknown): value is CommandResult {
  const record = readRecord(value);
  if (record === null || typeof record["ok"] !== "boolean") return false;
  if (record["ok"]) return "data" in record;
  const error = readRecord(record["error"]);
  return (
    error !== null && isEngineClientErrorCode(error["code"]) && typeof error["detail"] === "string"
  );
}
