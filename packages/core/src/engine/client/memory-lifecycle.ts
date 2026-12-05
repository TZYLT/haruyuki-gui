/**
 * The memory store's lifecycle: enable, disable, sync, reset and the four
 * remote operations, as typed requests over an injected transport.
 *
 * This is the sibling of `./memory`, which owns the file tree. The difference is
 * what the caller is asking about: the file tree is content, while these eight
 * commands are about the store itself — whether it is on, what a validation
 * found, what a reset kept, and which remote the repository is configured to
 * push to.
 *
 * ## What each answer is allowed to say
 *
 * - `enable` answers the memory directory; it says nothing about what is in it.
 * - `disable` answers what was kept (files, history, commits) and what now
 *   refuses to run, each with the gate's own reason. A disabled store still has
 *   its files: a surface that drew it as an empty folder would be wrong, and
 *   this module keeps the kept facts rather than folding them away.
 * - `sync` answers the repository's position; findings arrive as `problems`
 *   data, so a validation that found something is not an error.
 * - `reset` answers the repository, the verified backup the engine took and the
 *   file count. The orchestrator in `./memory-backup` adds the host's own
 *   pre-reset copy, which is what a reader is shown as recoverable.
 * - the remote reads and writes keep the engine's redaction: every URL this
 *   module hands to a surface was redacted by the engine, and nothing here
 *   un-redacts it. `remoteSet` stores without pushing; `remotePush` reports an
 *   attempt (`push.ok`) separately from the command's own success, because a
 *   push that ran and was rejected is a readable receipt, not a failed request.
 *
 * ## Why the URL is checked before it is sent
 *
 * A settings write is a write: an empty URL, a line break or a megabyte of text
 * is refused locally with `invalid-request` before the sender is called, so a
 * cancelled or malformed confirmation is known to have written nothing. The
 * engine applies the same limits; the point of the local rule is that the
 * caller's mistake costs no round trip and leaves no state behind.
 *
 * ## What this module does not own
 *
 * It does not compose the reset's backup: `createMemoryReset` in
 * `./memory-backup` decides what is copied, verifies the copy and only then
 * sends `memory.reset`. This module only builds that request and reads its
 * answer.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import type { EngineClientError } from "./errors.js";
import { classifyMemoryRefusal, readMemoryAgentId } from "./memory.js";
import type { MemoryFailure, MemoryFailureCode, MemoryPorts, MemorySettled } from "./memory.js";
import { decodeMemoryPayload, isCommandResult } from "./memory-codec.js";
import type { MemoryDecoded } from "./memory-codec.js";
import type { CommandRequest } from "./types.js";

/** The eight capabilities this module speaks. */
export const MEMORY_LIFECYCLE_CAPABILITIES = [
  "memory.enable",
  "memory.disable",
  "memory.sync",
  "memory.reset",
  "memory.remoteSet",
  "memory.remoteUnset",
  "memory.remoteStatus",
  "memory.remotePush",
] as const satisfies readonly CapabilityName[];

export type MemoryLifecycleCapability = (typeof MEMORY_LIFECYCLE_CAPABILITIES)[number];

/** The engine's own limit for a stored remote URL. */
export const MEMORY_MAX_REMOTE_URL_CHARS = 2048;

/** The request bodies, projected from the protocol's capability table. */
export type MemoryEnableBody = CapabilityInput<"memory.enable">;
export type MemoryDisableBody = CapabilityInput<"memory.disable">;
export type MemorySyncBody = CapabilityInput<"memory.sync">;
export type MemoryResetBody = CapabilityInput<"memory.reset">;
export type MemoryRemoteSetBody = CapabilityInput<"memory.remoteSet">;
export type MemoryRemoteUnsetBody = CapabilityInput<"memory.remoteUnset">;
export type MemoryRemoteStatusBody = CapabilityInput<"memory.remoteStatus">;
export type MemoryRemotePushBody = CapabilityInput<"memory.remotePush">;

/** A feature that stops running while the agent's MemFS setting is off. */
export interface MemoryUnavailableFeature {
  readonly feature: "reflection" | "memory_sync";
  /** The gate's own sentence for why the feature needs the repository. */
  readonly reason: string;
}

/** What `memory.enable` answered. */
export interface MemoryEnableReading {
  /** The memory directory the engine reports, or `null` when it named none. */
  readonly memoryDirectory: string | null;
}

/**
 * What `memory.disable` answered.
 *
 * `commitsKept` is `null` when the repository had no HEAD to count from: that
 * is "the engine could not count", not "zero commits were kept".
 */
export interface MemoryDisableReading {
  readonly memoryDirectory: string | null;
  /** Regular files still in the working tree, `.git` excluded. */
  readonly filesKept: number;
  readonly gitHistoryKept: boolean;
  readonly commitsKept: number | null;
  readonly unavailable: readonly MemoryUnavailableFeature[];
}

/** What `memory.sync` answered. */
export interface MemorySyncReading {
  readonly memoryDirectory: string | null;
  readonly repoPresent: boolean;
  /** Whether the sync had to create the repository. */
  readonly initialized: boolean;
  readonly head: string | null;
  readonly branch: string | null;
  readonly dirtyFiles: number;
  readonly commits: number;
  /** Validation findings that do not fail the call. */
  readonly problems: readonly string[];
}

/** What `memory.reset` answered. */
export interface MemoryResetReading {
  readonly memoryDirectory: string | null;
  /** The backup the engine itself took and verified, or `null`. */
  readonly backupPath: string | null;
  readonly backedUp: boolean;
  /** Working-tree files the reset replaced. */
  readonly filesRemoved: number;
  readonly initialized: boolean;
}

/** What `memory.remoteStatus` answered. */
export interface MemoryRemoteStatusReading {
  readonly configured: boolean;
  /** The configured URL, redacted by the engine. */
  readonly url: string | null;
  /** The post-commit push log tail, redacted; empty when there is none. */
  readonly pushLog: string;
  readonly repoPresent: boolean;
}

/** What `memory.remoteSet` answered. */
export interface MemoryRemoteSetReading {
  /** The stored URL, redacted. */
  readonly url: string | null;
}

/** What `memory.remoteUnset` answered. `cleared: false` is not a failure. */
export interface MemoryRemoteUnsetReading {
  readonly cleared: boolean;
  readonly previousUrl: string | null;
}

/**
 * What `memory.remotePush` answered.
 *
 * `ok: false` is a push that ran and was rejected; `output` carries the reason.
 * The command itself succeeded either way.
 */
export interface MemoryRemotePushReading {
  readonly ok: boolean;
  readonly branch: string | null;
  readonly url: string | null;
  readonly output: string;
}

/** One agent-scoped request: the shape every lifecycle command starts from. */
export interface MemoryAgentRequest {
  readonly agentId: string;
}

/** One remote-set request. */
export interface MemoryRemoteSetRequest {
  readonly agentId: string;
  /** The git remote URL; trimmed, non-empty, one line, bounded. */
  readonly url: string;
}

/**
 * The eight lifecycle operations a surface mounts.
 *
 * An action never rejects: a refused request, an unreachable link and an
 * unreadable answer are all `{ ok: false }` values, so a caller branches on one
 * shape.
 */
export interface MemoryLifecycleActions {
  readonly enable: (request: MemoryAgentRequest) => Promise<MemorySettled<MemoryEnableReading>>;
  readonly disable: (request: MemoryAgentRequest) => Promise<MemorySettled<MemoryDisableReading>>;
  readonly sync: (request: MemoryAgentRequest) => Promise<MemorySettled<MemorySyncReading>>;
  readonly reset: (request: MemoryAgentRequest) => Promise<MemorySettled<MemoryResetReading>>;
  readonly remoteStatus: (
    request: MemoryAgentRequest,
  ) => Promise<MemorySettled<MemoryRemoteStatusReading>>;
  readonly remoteSet: (
    request: MemoryRemoteSetRequest,
  ) => Promise<MemorySettled<MemoryRemoteSetReading>>;
  readonly remoteUnset: (
    request: MemoryAgentRequest,
  ) => Promise<MemorySettled<MemoryRemoteUnsetReading>>;
  readonly remotePush: (
    request: MemoryAgentRequest,
  ) => Promise<MemorySettled<MemoryRemotePushReading>>;
}

/** A built body, or the failure that stopped it before a send. */
type LifecycleBuild<Body> =
  | { readonly ok: true; readonly body: Body }
  | { readonly ok: false; readonly failure: MemoryFailure };

const AGENT_TEXT = "A memory command needs a non-empty agent id.";
const URL_REQUIRED_TEXT = "A memory remote URL is required.";
const URL_TOO_LONG_TEXT = "A memory remote URL must be at most 2048 characters.";
const URL_ONE_LINE_TEXT = "A memory remote URL must be a single line.";
const UNREADABLE_ANSWER_TEXT = "The engine's memory answer could not be read.";
const TRANSPORT_FAILED_TEXT = "The memory request could not be sent.";

/** Build one agent-only body, or the failure that refused it. */
function buildAgentBody(agentId: unknown): LifecycleBuild<{ agent_id: string }> {
  const read = readMemoryAgentId(agentId);
  return read === null
    ? { ok: false, failure: { code: "invalid-request", message: AGENT_TEXT } }
    : { ok: true, body: { agent_id: read } };
}

/**
 * Read one remote URL: trimmed, non-empty, one line, bounded.
 *
 * @param value the untrusted URL
 * @returns the URL to send, or the failure that refused it
 */
export function readMemoryRemoteUrl(value: unknown): LifecycleBuild<string> {
  if (typeof value !== "string" || value.trim() === "") {
    return { ok: false, failure: { code: "invalid-request", message: URL_REQUIRED_TEXT } };
  }
  const url = value.trim();
  if (url.length > MEMORY_MAX_REMOTE_URL_CHARS) {
    return { ok: false, failure: { code: "invalid-request", message: URL_TOO_LONG_TEXT } };
  }
  if (/[\r\n]/.test(url)) {
    return { ok: false, failure: { code: "invalid-request", message: URL_ONE_LINE_TEXT } };
  }
  return { ok: true, body: url };
}

/* ------------------------------------------------------------------------- */
/* Decoding                                                                  */
/* ------------------------------------------------------------------------- */

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readOptionalText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** Decode one enable answer. */
function decodeEnable(response: unknown): MemoryDecoded<MemoryEnableReading> {
  return decodeMemoryPayload(response, (record) => ({
    memoryDirectory: readOptionalText(record["memory_directory"]),
  }));
}

/** Decode one disable answer, keeping the kept facts and the refusal reasons. */
function decodeDisable(response: unknown): MemoryDecoded<MemoryDisableReading> {
  return decodeMemoryPayload(response, (record) => {
    const filesKept = readCount(record["files_kept"]);
    const gitHistoryKept = readBoolean(record["git_history_kept"]);
    if (filesKept === null || gitHistoryKept === null) return null;
    const unavailable: MemoryUnavailableFeature[] = [];
    const rawUnavailable = record["unavailable"];
    if (rawUnavailable !== undefined) {
      if (!Array.isArray(rawUnavailable)) return null;
      for (const entry of rawUnavailable) {
        const row = readRecord(entry);
        if (row === null) return null;
        const feature = row["feature"];
        const reason = row["reason"];
        if ((feature !== "reflection" && feature !== "memory_sync") || typeof reason !== "string") {
          return null;
        }
        unavailable.push({ feature, reason });
      }
    }
    return {
      memoryDirectory: readOptionalText(record["memory_directory"]),
      filesKept,
      gitHistoryKept,
      commitsKept: readCount(record["commits_kept"]),
      unavailable,
    };
  });
}

/** Decode one sync answer. */
function decodeSync(response: unknown): MemoryDecoded<MemorySyncReading> {
  return decodeMemoryPayload(response, (record) => {
    const repoPresent = readBoolean(record["repo_present"]);
    const initialized = readBoolean(record["initialized"]);
    const dirtyFiles = readCount(record["dirty_files"]);
    const commits = readCount(record["commits"]);
    const problems = record["problems"];
    if (repoPresent === null || initialized === null || dirtyFiles === null || commits === null) {
      return null;
    }
    if (problems !== undefined && !Array.isArray(problems)) return null;
    const rows = (problems ?? []) as readonly unknown[];
    if (!rows.every((row) => typeof row === "string")) return null;
    return {
      memoryDirectory: readOptionalText(record["memory_directory"]),
      repoPresent,
      initialized,
      head: readOptionalText(record["head"]),
      branch: readOptionalText(record["branch"]),
      dirtyFiles,
      commits,
      problems: rows as readonly string[],
    };
  });
}

/** Decode one reset answer. */
function decodeReset(response: unknown): MemoryDecoded<MemoryResetReading> {
  return decodeMemoryPayload(response, (record) => {
    const backedUp = readBoolean(record["backed_up"]);
    const filesRemoved = readCount(record["files_removed"]);
    const initialized = readBoolean(record["initialized"]);
    if (backedUp === null || filesRemoved === null || initialized === null) return null;
    return {
      memoryDirectory: readOptionalText(record["memory_directory"]),
      backupPath: readOptionalText(record["backup_path"]),
      backedUp,
      filesRemoved,
      initialized,
    };
  });
}

/** Decode one remote-status answer. */
function decodeRemoteStatus(response: unknown): MemoryDecoded<MemoryRemoteStatusReading> {
  return decodeMemoryPayload(response, (record) => {
    const configured = readBoolean(record["configured"]);
    const repoPresent = readBoolean(record["repo_present"]);
    const pushLog = record["push_log"];
    if (configured === null || repoPresent === null) return null;
    if (pushLog !== undefined && typeof pushLog !== "string") return null;
    return {
      configured,
      url: readOptionalText(record["url"]),
      pushLog: typeof pushLog === "string" ? pushLog : "",
      repoPresent,
    };
  });
}

/** Decode one remote-set answer. */
function decodeRemoteSet(response: unknown): MemoryDecoded<MemoryRemoteSetReading> {
  return decodeMemoryPayload(response, (record) => ({
    url: readOptionalText(record["url"]),
  }));
}

/** Decode one remote-unset answer. */
function decodeRemoteUnset(response: unknown): MemoryDecoded<MemoryRemoteUnsetReading> {
  return decodeMemoryPayload(response, (record) => {
    const cleared = readBoolean(record["cleared"]);
    return cleared === null
      ? null
      : { cleared, previousUrl: readOptionalText(record["previous_url"]) };
  });
}

/** Decode one remote-push answer, including the attempt summary. */
function decodeRemotePush(response: unknown): MemoryDecoded<MemoryRemotePushReading> {
  return decodeMemoryPayload(response, (record) => {
    const push = readRecord(record["push"]);
    if (push === null) return null;
    const ok = readBoolean(push["ok"]);
    const output = push["output"];
    if (ok === null || typeof output !== "string") return null;
    return {
      ok,
      branch: readOptionalText(push["branch"]),
      url: readOptionalText(push["url"]),
      output,
    };
  });
}

/* ------------------------------------------------------------------------- */
/* Sending                                                                   */
/* ------------------------------------------------------------------------- */

function transportFailure<T>(): MemorySettled<T> {
  return { ok: false, failure: { code: "transport-failed", message: TRANSPORT_FAILED_TEXT } };
}

function unreadableAnswer<T>(): MemorySettled<T> {
  return { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE_ANSWER_TEXT } };
}

/** Turn a non-value decode into the failure arm, keeping the engine's sentence. */
function decodeFailure<T>(decoded: MemoryDecoded<T>): MemorySettled<T> {
  return decoded.kind === "refused"
    ? {
        ok: false,
        failure: { code: classifyMemoryRefusal(decoded.message), message: decoded.message },
      }
    : unreadableAnswer();
}

/** A classified failure from an engine client error: the engine's words first. */
function engineFailure(error: EngineClientError): MemoryFailure {
  return { code: error.code, message: error.engineText ?? error.detail };
}

/** Send one command and answer with its decoded payload or the classified failure. */
async function perform<Body, Decoded, T>(
  ports: MemoryPorts,
  capability: MemoryLifecycleCapability,
  built: LifecycleBuild<Body>,
  decode: (response: unknown) => MemoryDecoded<Decoded>,
  finish: (value: Decoded, body: Body) => MemorySettled<T>,
): Promise<MemorySettled<T>> {
  if (!built.ok) return built;
  let reply: unknown;
  try {
    reply = await ports.send({ capability, body: built.body } as CommandRequest);
  } catch {
    return transportFailure();
  }
  if (!isCommandResult(reply)) return transportFailure();
  if (!reply.ok) return { ok: false, failure: engineFailure(reply.error) };
  const decoded = decode(reply.data);
  return decoded.kind === "value" ? finish(decoded.value, built.body) : decodeFailure(decoded);
}

function accept<T>(value: T): MemorySettled<T> {
  return { ok: true, value };
}

/**
 * Build the eight lifecycle actions over one injected transport.
 *
 * The actions keep no state: each call states its own agent, so a second read
 * cannot reuse an earlier answer, and a refused request is known to have sent
 * nothing.
 */
export function createMemoryLifecycleActions(ports: MemoryPorts): MemoryLifecycleActions {
  return {
    enable: (request) =>
      perform(ports, "memory.enable", buildAgentBody(request.agentId), decodeEnable, accept),
    disable: (request) =>
      perform(ports, "memory.disable", buildAgentBody(request.agentId), decodeDisable, accept),
    sync: (request) =>
      perform(ports, "memory.sync", buildAgentBody(request.agentId), decodeSync, accept),
    reset: (request) =>
      perform(ports, "memory.reset", buildAgentBody(request.agentId), decodeReset, accept),
    remoteStatus: (request) =>
      perform(
        ports,
        "memory.remoteStatus",
        buildAgentBody(request.agentId),
        decodeRemoteStatus,
        accept,
      ),
    remoteSet: (request) => {
      const agent = buildAgentBody(request.agentId);
      if (!agent.ok) return Promise.resolve(agent);
      const url = readMemoryRemoteUrl(request.url);
      if (!url.ok) return Promise.resolve(url);
      return perform(
        ports,
        "memory.remoteSet",
        { ok: true, body: { agent_id: agent.body.agent_id, url: url.body } },
        decodeRemoteSet,
        accept,
      );
    },
    remoteUnset: (request) =>
      perform(
        ports,
        "memory.remoteUnset",
        buildAgentBody(request.agentId),
        decodeRemoteUnset,
        accept,
      ),
    remotePush: (request) =>
      perform(
        ports,
        "memory.remotePush",
        buildAgentBody(request.agentId),
        decodeRemotePush,
        accept,
      ),
  };
}

/** The failure codes this module can add to the shared memory code set. */
export type MemoryLifecycleFailureCode = MemoryFailureCode;
