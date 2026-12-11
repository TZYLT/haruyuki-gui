/**
 * The workspace tree data plane: one depth-bounded subtree read, the listing
 * probe that resolves what its truncation flag means, and one file read.
 *
 * What the wire gives and what it does not
 *   `workspace.tree` answers with `entries` and a single `has_more_depth` flag.
 *   That flag is set in two different situations that a surface must draw
 *   differently: the walk stopped at the requested depth (the normal lazy-load
 *   case: expanding a folder asks again), or the engine's own entry ceiling
 *   stopped the walk early (the surface must say the subtree is incomplete, not
 *   offer a deeper read that would return the same first entries). The reply
 *   carries no total, so the two are indistinguishable from the frame alone.
 *
 * How the two are told apart
 *   The entry ceiling is a documented constant of the engine, and a capped walk
 *   returns exactly that many entries. A count at or above {@link
 *   WORKSPACE_TREE_ENTRY_CAP} is therefore the ceiling, and no second command is
 *   needed. Below it the flag means a depth bound when the root's listing agrees
 *   that every child of the root was returned. Because the ceiling is the
 *   engine's number and this file must not assume it never changes, a read large
 *   enough to be worth one extra command (at or above {@link
 *   WORKSPACE_TREE_PROBE_THRESHOLD}) also asks `workspace.list` for the root's
 *   reported total. A probe that fails or answers an unreadable page is not a
 *   reason to fail the read: it only removes the evidence, and the count-based
 *   rule still answers.
 *
 * Why a refusal is classified rather than passed on
 *   Four reasons produce "nothing to draw", and a surface that showed the same
 *   sentence for all four would send a reader looking for the wrong problem:
 *   a directory can be empty, the operating system can refuse it (`EACCES`,
 *   `EPERM`), the agent's permission rules can refuse it (an approval the agent
 *   never granted), or the read can be cut short. The first is a decoded value,
 *   the last is a truncation, and the two refusals are different failure codes
 *   here. Classification reads documented tokens only, and the engine's whole
 *   sentence is kept as the failure message rather than parsed further.
 *
 * What this module does not do
 *   It resolves no capability name through the channel (the body carries the
 *   name, the transport maps it), imports no socket, and keeps no state: every
 *   action is one request and one answer. Registering the transport and exporting
 *   this module from the client barrel are wiring changes outside this file.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import type { EngineClientError, EngineClientErrorCode } from "./errors.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Capabilities and bounds                                                   */
/* ------------------------------------------------------------------------- */

/** The three commands this module speaks. */
export const WORKSPACE_TREE_CAPABILITIES = [
  "workspace.tree",
  "workspace.list",
  "file.read",
] as const satisfies readonly CapabilityName[];

export type WorkspaceTreeCapability = (typeof WORKSPACE_TREE_CAPABILITIES)[number];

/**
 * The engine's own ceiling on one subtree read.
 *
 * A walk that reaches it stops, sets `has_more_depth` and returns exactly this
 * many entries. It is stated here because the count is the evidence that resolves
 * the flag; it is never sent as a request field.
 */
export const WORKSPACE_TREE_ENTRY_CAP = 5000;

/**
 * How large a read must be before one extra listing is spent resolving its flag.
 *
 * Below this size the read is small enough that a depth bound is the only
 * plausible cause, and a probe would double the command count of every expand in
 * the tree for no answer. At or above it the extra command buys the difference
 * between "expand a folder" and "this subtree is incomplete", which is a sentence
 * the reader has to see.
 */
export const WORKSPACE_TREE_PROBE_THRESHOLD = 1000;

/** Depth asked for when a caller names none: two levels under the root. */
export const WORKSPACE_TREE_DEFAULT_DEPTH = 2;

/**
 * The deepest walk this client asks for.
 *
 * The engine walks breadth-first and stops after the entry ceiling, so a deeper
 * request cannot return more than the ceiling anyway; eight levels is already past
 * the size most project trees reach at that budget. A larger depth is refused
 * before sending rather than silently clamped, so a caller's request is never
 * answered by a walk it did not ask for.
 */
export const WORKSPACE_TREE_MAX_DEPTH = 8;

/** Longest path accepted, matching the engine's own filesystem-path ceiling. */
export const WORKSPACE_MAX_PATH_CHARS = 4096;

/** The two entry kinds the tree uses; the same two `workspace.list` pages. */
export type WorkspaceTreeEntryType = "file" | "dir";

/** One row of a decoded subtree. */
export interface WorkspaceTreeEntry {
  /** Root-relative, POSIX-separated, exactly as the engine wrote it. */
  readonly path: string;
  readonly type: WorkspaceTreeEntryType;
}

/** One decoded subtree read. */
export interface WorkspaceTreeReading {
  /** The absolute root the walk started at, as the reply echoed it. */
  readonly root: string;
  readonly entries: readonly WorkspaceTreeEntry[];
  /** The engine's flag: a deeper level, or its entry ceiling, ended the walk. */
  readonly moreDepth: boolean;
}

/** One decoded `workspace.list` page: the probe's reading. */
export interface WorkspaceListReading {
  readonly path: string;
  readonly folders: readonly string[];
  /** Absent when the request did not ask for files; empty then. */
  readonly files: readonly string[];
  /** Whether the engine is holding children past this page. */
  readonly hasMore: boolean;
  /** The engine's count of every child, or `null` when it reported none. */
  readonly total: number | null;
}

/** One decoded `file.read` answer. */
export interface WorkspaceFileReading {
  readonly path: string;
  readonly content: string;
  /** `utf8` for text, `base64` for bytes the caller asked for verbatim. */
  readonly encoding: "utf8" | "base64";
}

/* ------------------------------------------------------------------------- */
/* Decoding                                                                  */
/* ------------------------------------------------------------------------- */

/** The member of a reply this module could not read. */
export type WorkspaceDecodeProblem = "payload" | "path" | "entry" | "flag" | "count" | "content";

/**
 * The outcome of reading one reply, before any request is built.
 *
 * `refused` carries the engine's own sentence; `unreadable` names the member that
 * did not decode. The two are kept apart because a refusal is a fact the engine
 * stated and an unreadable reply is a fault on the way back.
 */
export type WorkspaceDecoded<T> =
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "unreadable"; readonly problem: WorkspaceDecodeProblem };

/** One payload reader's answer: the value it read, or the member that failed. */
type PayloadOutcome<T> =
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "problem"; readonly problem: WorkspaceDecodeProblem };

/** The envelope read: the success/refusal branch before any payload member. */
type EnvelopeRead =
  | { readonly kind: "payload"; readonly record: Record<string, unknown> }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "unreadable"; readonly problem: WorkspaceDecodeProblem };

const REFUSAL_FALLBACK_TEXT = "The engine refused the workspace read without a reason.";

function valueOf<T>(value: T): PayloadOutcome<T> {
  return { kind: "value", value };
}

function problemOf(problem: WorkspaceDecodeProblem): PayloadOutcome<never> {
  return { kind: "problem", problem };
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readNameList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const names: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    names.push(item);
  }
  return names;
}

/**
 * Read the success/refusal envelope before any payload member.
 *
 * The channel strips `success` from successful replies, so an omitted flag with
 * no `error` sentence is a payload; an explicit `false`, or an `error` sentence
 * beside an omitted flag, is the engine stating a refusal. Several handlers send
 * empty payload members on that refusal, which is why this runs first.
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

/** Decode a payload through one reader, keeping refusals and faults apart. */
function decodePayload<T>(
  response: unknown,
  read: (record: Record<string, unknown>) => PayloadOutcome<T>,
): WorkspaceDecoded<T> {
  const envelope = readEnvelope(response);
  if (envelope.kind !== "payload") {
    return envelope.kind === "refused"
      ? envelope
      : { kind: "unreadable", problem: envelope.problem };
  }

  const outcome = read(envelope.record);
  return outcome.kind === "value"
    ? { kind: "value", value: outcome.value }
    : { kind: "unreadable", problem: outcome.problem };
}

/**
 * Decode one `workspace.tree` reply.
 *
 * @param response whatever the transport answered
 * @returns the subtree, the engine's refusal, or the member that did not decode
 */
export function decodeWorkspaceTree(response: unknown): WorkspaceDecoded<WorkspaceTreeReading> {
  return decodePayload(response, (record) => {
    const root = readText(record["path"]);
    if (root === null) return problemOf("path");

    const rawEntries = record["entries"];
    if (!Array.isArray(rawEntries)) return problemOf("entry");

    const entries: WorkspaceTreeEntry[] = [];
    for (const rawEntry of rawEntries) {
      const entry = readRecord(rawEntry);
      if (entry === null) return problemOf("entry");
      const path = readText(entry["path"]);
      if (path === null) return problemOf("path");
      const type = entry["type"];
      if (type !== "file" && type !== "dir") return problemOf("entry");
      entries.push({ path, type });
    }

    const moreDepth = record["has_more_depth"];
    if (typeof moreDepth !== "boolean") return problemOf("flag");

    return valueOf({ root, entries, moreDepth });
  });
}

/**
 * Decode one `workspace.list` page, used only as the truncation probe.
 *
 * `files` is optional on the wire, so its absence is an empty list rather than a
 * decode failure. `total` is optional too; the probe reports `null` when the
 * engine did not count, which leaves the count-based truncation rule in charge.
 *
 * @param response whatever the transport answered
 * @returns the page, the engine's refusal, or the member that did not decode
 */
export function decodeWorkspaceList(response: unknown): WorkspaceDecoded<WorkspaceListReading> {
  return decodePayload(response, (record) => {
    const pagePath = readText(record["path"]);
    if (pagePath === null) return problemOf("path");

    const folders = readNameList(record["folders"]);
    if (folders === null) return problemOf("entry");

    const rawFiles = record["files"];
    const files = rawFiles === undefined ? [] : readNameList(rawFiles);
    if (files === null) return problemOf("entry");

    const hasMore = record["hasMore"];
    if (typeof hasMore !== "boolean") return problemOf("flag");

    const rawTotal = record["total"];
    let total: number | null = null;
    if (rawTotal !== undefined && rawTotal !== null) {
      total = readCount(rawTotal);
      if (total === null) return problemOf("count");
    }

    return valueOf({ path: pagePath, folders, files, hasMore, total });
  });
}

/**
 * Decode one `file.read` reply.
 *
 * A successful frame with `null` content is unreadable rather than empty: the
 * engine writes the reason into `error` and `success: false` when it cannot read
 * a file, so a `null` under a successful envelope is a reply this codec cannot
 * account for, and pretending it is an empty file would hide that.
 *
 * @param response whatever the transport answered
 * @returns the file, the engine's refusal, or the member that did not decode
 */
export function decodeWorkspaceFile(response: unknown): WorkspaceDecoded<WorkspaceFileReading> {
  return decodePayload(response, (record) => {
    const filePath = readText(record["path"]);
    if (filePath === null) return problemOf("path");

    const content = record["content"];
    if (typeof content !== "string") return problemOf("content");

    const encoding = record["encoding"];
    if (encoding !== "utf8" && encoding !== "base64") return problemOf("flag");

    return valueOf({ path: filePath, content, encoding });
  });
}

/* ------------------------------------------------------------------------- */
/* Failure classification                                                    */

/** This module's own codes; an engine client code passes through unchanged. */
export const WORKSPACE_TREE_FAILURE_CODES = [
  "invalid-request",
  "os-permission-denied",
  "agent-permission-denied",
  "not-found",
  "refused",
  "unreadable-answer",
  "transport-failed",
] as const;

export type WorkspaceTreeFailureCode =
  (typeof WORKSPACE_TREE_FAILURE_CODES)[number] | EngineClientErrorCode;

/**
 * One failed workspace operation; `code` is the only branch key.
 *
 * `message` is the engine's own sentence when it wrote one, this module's account
 * otherwise. A surface relays it as text and branches on `code`.
 */
export interface WorkspaceTreeFailure {
  readonly code: WorkspaceTreeFailureCode;
  readonly message: string;
}

export type WorkspaceTreeSettled<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: WorkspaceTreeFailure };

/**
 * The documented sentences that say an agent permission rule refused the read.
 *
 * These are the agent layer's own words, not the operating system's: the engine's
 * tool permission check answers a denied tool call with the first sentence, and a
 * script that may not ask for approval gets the second. Matched before the
 * operating-system tokens because a denial that names a permission rule would
 * otherwise be reported as a filesystem permission error.
 */
const AGENT_PERMISSION_MARKERS: readonly string[] = [
  "request to call tool denied",
  "denied by permission rules",
  "needs approval",
];

/** The operating system's refusal tokens, in the spellings the engine relays. */
const OS_PERMISSION_MARKERS: readonly string[] = [
  "eacces",
  "eperm",
  "permission denied",
  "access is denied",
  "operation not permitted",
];

/** A path that is simply not there, as opposed to one that may not be read. */
const NOT_FOUND_MARKERS: readonly string[] = ["enoent", "does not exist", "directory not found"];

/**
 * Classify one engine refusal sentence.
 *
 * @param message the engine's own sentence
 * @returns the specific code when a documented token is present, `refused` otherwise
 */
export function classifyWorkspaceRefusal(message: string): WorkspaceTreeFailureCode {
  const lower = message.toLowerCase();

  if (AGENT_PERMISSION_MARKERS.some((marker) => lower.includes(marker))) {
    return "agent-permission-denied";
  }

  if (OS_PERMISSION_MARKERS.some((marker) => lower.includes(marker))) {
    return "os-permission-denied";
  }

  if (NOT_FOUND_MARKERS.some((marker) => lower.includes(marker))) {
    return "not-found";
  }

  return "refused";
}

/* ------------------------------------------------------------------------- */
/* Request construction                                                      */
/* ------------------------------------------------------------------------- */

/** What one subtree read states. */
export interface WorkspaceTreeRequest {
  /** Absolute directory to walk; the tree is relative to it. */
  readonly path: string;
  /** Levels below the root; defaults to {@link WORKSPACE_TREE_DEFAULT_DEPTH}. */
  readonly depth?: number;
}

/** What one file read states. */
export interface WorkspaceFileReadRequest {
  readonly path: string;
  /** Omitted means `utf8`; `base64` returns bytes the engine encoded. */
  readonly encoding?: "utf8" | "base64";
}

/** A built body, or the failure that stopped it before a send. */
export type WorkspaceTreeBuild<Body> =
  | { readonly ok: true; readonly body: Body }
  | { readonly ok: false; readonly failure: WorkspaceTreeFailure };

/** The request bodies, projected from the protocol's capability table. */
export type WorkspaceTreeBody = CapabilityInput<"workspace.tree">;
export type WorkspaceListBody = CapabilityInput<"workspace.list">;
export type WorkspaceFileBody = CapabilityInput<"file.read">;

/** Why a path the caller stated cannot be sent. */
export type WorkspacePathProblem = "empty" | "too-long" | "not-absolute";

export type WorkspacePathRead =
  | { readonly kind: "ok"; readonly path: string }
  | { readonly kind: "problem"; readonly problem: WorkspacePathProblem };

/**
 * Whether an absolute path is written in a form the engine resolves.
 *
 * A POSIX root, a drive-letter path and a UNC path are the three shapes the
 * engine's own resolver accepts. A relative path is refused here rather than sent
 * because the engine resolves it against its own working directory, which is not
 * the directory a reader of a tree is looking at.
 *
 * @param value the caller's path
 * @returns the path to send, or the problem that stops the request
 */
export function readWorkspacePath(value: unknown): WorkspacePathRead {
  if (typeof value !== "string") return { kind: "problem", problem: "empty" };
  const trimmed = value.trim();
  if (trimmed === "") return { kind: "problem", problem: "empty" };
  if (trimmed.length > WORKSPACE_MAX_PATH_CHARS) return { kind: "problem", problem: "too-long" };

  const absolute =
    trimmed.startsWith("/") || trimmed.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(trimmed);
  if (!absolute) return { kind: "problem", problem: "not-absolute" };

  return { kind: "ok", path: trimmed };
}

/** One sentence per path problem, for the failure arm and for tests to read. */
const PATH_PROBLEM_TEXT: Record<WorkspacePathProblem, string> = {
  empty: "The workspace read needs a non-empty directory path.",
  "too-long": `The workspace path is longer than ${String(WORKSPACE_MAX_PATH_CHARS)} characters.`,
  "not-absolute": "The workspace read needs an absolute directory path.",
};

function pathFailure(problem: WorkspacePathProblem): WorkspaceTreeBuild<never> {
  return {
    ok: false,
    failure: { code: "invalid-request", message: PATH_PROBLEM_TEXT[problem] },
  };
}

/**
 * Read the depth to send, or `null` when it is not an integer this client asks
 * for. The default is applied by the caller so a stated zero is not mistaken for
 * an omitted value.
 *
 * @param value the caller's depth, if any
 * @returns the depth, or `null` for a value outside `0..WORKSPACE_TREE_MAX_DEPTH`
 */
export function readWorkspaceDepth(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  return value >= 0 && value <= WORKSPACE_TREE_MAX_DEPTH ? value : null;
}

/**
 * Build the `workspace.tree` body.
 *
 * @param request the caller's root and depth
 * @returns the body, or the failure that stopped it before a send
 */
export function buildWorkspaceTreeBody(
  request: WorkspaceTreeRequest,
): WorkspaceTreeBuild<WorkspaceTreeBody> {
  const path = readWorkspacePath(request.path);
  if (path.kind !== "ok") return pathFailure(path.problem);

  const depth = request.depth === undefined ? WORKSPACE_TREE_DEFAULT_DEPTH : request.depth;
  const accepted = readWorkspaceDepth(depth);
  if (accepted === null) {
    return {
      ok: false,
      failure: {
        code: "invalid-request",
        message: `The tree depth must be an integer from 0 to ${String(WORKSPACE_TREE_MAX_DEPTH)}.`,
      },
    };
  }

  return { ok: true, body: { path: path.path, depth: accepted } };
}

/**
 * Build the probe's `workspace.list` body.
 *
 * One page is enough: the probe reads `total`, not the children themselves. Files
 * must be included or the engine counts only folders, which would make a root of
 * one folder and one thousand files look complete.
 *
 * @param path the absolute root the tree read started at
 * @returns the body, or the failure that stopped it before a send
 */
export function buildWorkspaceListProbeBody(path: string): WorkspaceTreeBuild<WorkspaceListBody> {
  const accepted = readWorkspacePath(path);
  if (accepted.kind !== "ok") return pathFailure(accepted.problem);
  return {
    ok: true,
    body: { path: accepted.path, include_files: true, limit: 1, offset: 0 },
  };
}

/**
 * Build the `file.read` body.
 *
 * @param request the caller's path and encoding
 * @returns the body, or the failure that stopped it before a send
 */
export function buildWorkspaceFileBody(
  request: WorkspaceFileReadRequest,
): WorkspaceTreeBuild<WorkspaceFileBody> {
  const path = readWorkspacePath(request.path);
  if (path.kind !== "ok") return pathFailure(path.problem);
  return request.encoding === undefined
    ? { ok: true, body: { path: path.path } }
    : { ok: true, body: { path: path.path, encoding: request.encoding } };
}

/* ------------------------------------------------------------------------- */
/* Truncation                                                                */
/* ------------------------------------------------------------------------- */

/** Why a subtree read holds fewer entries than the tree it describes. */
export type WorkspaceTreeTruncationKind =
  /** The read is complete at the depth it asked for. */
  | "none"
  /** A deeper level exists; asking for that folder returns it. Normal lazy load. */
  | "depth"
  /** The engine's entry ceiling ended the walk; a deeper read cannot help. */
  | "entries";

/** The truncation verdict for one read, with the evidence it was drawn from. */
export interface WorkspaceTreeTruncation {
  readonly kind: WorkspaceTreeTruncationKind;
  readonly returned: number;
  readonly cap: number;
  /** The root's reported child count when the probe answered, else `null`. */
  readonly total: number | null;
}

/**
 * The root's children the read returned: the entries whose path has no separator.
 *
 * The engine writes tree paths POSIX-separated and root-relative, so a depth-one
 * entry is exactly one with no slash. A probe total above this count is the
 * listing saying "the root has more children than this read returned", which only
 * the entry ceiling can cause when the requested depth is at least one.
 *
 * @param entries a decoded subtree
 * @returns how many of its rows sit directly under the root
 */
export function countRootChildren(entries: readonly WorkspaceTreeEntry[]): number {
  return entries.filter((entry) => !entry.path.includes("/")).length;
}

/**
 * Decide what a decoded read's truncation flag means.
 *
 * The order is fixed and each step is evidence, not a guess:
 *
 *   1. The read returned the engine's ceiling: the walk ended on the count, and a
 *      probe cannot change that.
 *   2. No deeper level was flagged: the read is complete at its depth.
 *   3. The root's listing reports more children than the read returned: the walk
 *      stopped inside the root, which again is the ceiling.
 *   4. Otherwise the flag is a depth bound, and expanding a folder is the answer.
 *
 * A probe that failed or reported no total leaves step 3 out; the verdict is then
 * whatever steps 1 and 4 say, which is why a failed probe never fails the read.
 *
 * @param reading the decoded subtree
 * @param probe the root's listing page, or `null` when none was read
 * @returns the verdict, with the count and the evidence it was drawn from
 */
export function classifyWorkspaceTreeTruncation(
  reading: WorkspaceTreeReading,
  probe: WorkspaceListReading | null,
): WorkspaceTreeTruncation {
  const returned = reading.entries.length;
  const total = probe?.total ?? null;
  const evidence = { returned, cap: WORKSPACE_TREE_ENTRY_CAP, total } as const;

  if (returned >= WORKSPACE_TREE_ENTRY_CAP) return { kind: "entries", ...evidence };
  if (!reading.moreDepth) return { kind: "none", ...evidence };

  if (total !== null && total > countRootChildren(reading.entries)) {
    return { kind: "entries", ...evidence };
  }

  return { kind: "depth", ...evidence };
}

/* ------------------------------------------------------------------------- */
/* Actions                                                                   */
/* ------------------------------------------------------------------------- */

/** Send one command and answer with its classified result. */
export type WorkspaceTreeSend = (request: CommandRequest) => Promise<CommandResult>;

/** What this module needs from its owner. */
export interface WorkspaceTreePorts {
  readonly send: WorkspaceTreeSend;
}

/** One read's answer: the subtree and the verdict drawn from its own flag. */
export interface WorkspaceTreeResult {
  readonly tree: WorkspaceTreeReading;
  readonly truncation: WorkspaceTreeTruncation;
  /** Whether the listing probe ran, so a caller can tell "agreed" from "unasked". */
  readonly probed: boolean;
}

/** The two reads a workspace surface mounts. */
export interface WorkspaceTreeActions {
  readonly readTree: (
    request: WorkspaceTreeRequest,
  ) => Promise<WorkspaceTreeSettled<WorkspaceTreeResult>>;
  readonly readFile: (
    request: WorkspaceFileReadRequest,
  ) => Promise<WorkspaceTreeSettled<WorkspaceFileReading>>;
}

const TRANSPORT_FAILED_TEXT = "The workspace command could not be sent.";
const UNREADABLE_ANSWER_TEXT = "The workspace reply could not be read.";

function engineFailure(error: EngineClientError): WorkspaceTreeFailure {
  return { code: error.code, message: error.engineText ?? error.detail };
}

function transportFailure<T>(): WorkspaceTreeSettled<T> {
  return { ok: false, failure: { code: "transport-failed", message: TRANSPORT_FAILED_TEXT } };
}

function unreadableAnswer<T>(): WorkspaceTreeSettled<T> {
  return { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE_ANSWER_TEXT } };
}

function isCommandResult(value: unknown): value is CommandResult {
  return typeof value === "object" && value !== null && "ok" in value;
}

/** Turn a non-value decode into the failure arm. */
function decodeFailure<T>(decoded: WorkspaceDecoded<T>): WorkspaceTreeSettled<T> {
  return decoded.kind === "refused"
    ? {
        ok: false,
        failure: {
          code: classifyWorkspaceRefusal(decoded.message),
          message: decoded.message,
        },
      }
    : unreadableAnswer();
}

/** Send one command and answer with its payload or the classified failure. */
async function sendOnce(
  ports: WorkspaceTreePorts,
  call: CommandRequest,
): Promise<WorkspaceTreeSettled<unknown>> {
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

/**
 * Read the root's listing for the probe, and answer `null` when it did not.
 *
 * A probe is evidence, never a requirement: the read it describes has already
 * succeeded, and failing it because a second command failed would hide the tree
 * the reader asked for behind a diagnosis they did not ask for.
 */
async function probeRootListing(
  ports: WorkspaceTreePorts,
  root: string,
): Promise<WorkspaceListReading | null> {
  const built = buildWorkspaceListProbeBody(root);
  if (!built.ok) return null;
  const sent = await sendOnce(ports, { capability: "workspace.list", body: built.body });
  if (!sent.ok) return null;
  const decoded = decodeWorkspaceList(sent.value);
  return decoded.kind === "value" ? decoded.value : null;
}

/**
 * Build the two reads over one injected transport.
 *
 * The actions keep no state: a second read cannot reuse an earlier answer, and a
 * request refused before sending is known to have sent nothing.
 *
 * @param ports the injected sender
 * @returns the tree read (with its truncation probe) and the file read
 */
export function createWorkspaceTreeActions(ports: WorkspaceTreePorts): WorkspaceTreeActions {
  return {
    readTree: async (request) => {
      const built = buildWorkspaceTreeBody(request);
      if (!built.ok) return built;

      const sent = await sendOnce(ports, { capability: "workspace.tree", body: built.body });
      if (!sent.ok) return sent;

      const decoded = decodeWorkspaceTree(sent.value);
      if (decoded.kind !== "value") return decodeFailure(decoded);
      const tree = decoded.value;

      const probeNeeded = tree.moreDepth && tree.entries.length >= WORKSPACE_TREE_PROBE_THRESHOLD;
      const probe = probeNeeded ? await probeRootListing(ports, tree.root) : null;

      return {
        ok: true,
        value: {
          tree,
          truncation: classifyWorkspaceTreeTruncation(tree, probe),
          probed: probeNeeded && probe !== null,
        },
      };
    },

    readFile: async (request) => {
      const built = buildWorkspaceFileBody(request);
      if (!built.ok) return built;

      const sent = await sendOnce(ports, { capability: "file.read", body: built.body });
      if (!sent.ok) return sent;

      const decoded = decodeWorkspaceFile(sent.value);
      return decoded.kind === "value" ? { ok: true, value: decoded.value } : decodeFailure(decoded);
    },
  };
}
