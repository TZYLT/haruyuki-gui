/**
 * The read half of the renderer's memory route: the four operations that leave
 * the store untouched.
 *
 * A read is the list (with its empty flag), one file, a history, or a ref read.
 * Each one builds the action's request from the verified agent, awaits it, and
 * reads the answer into the shape this shell publishes. Nothing here decides who
 * the caller is: the route in `memory-ipc.ts` resolves the pane claim and passes
 * the verified `agentId` in, which is why no request type below carries a scope
 * the page could have written.
 *
 * Truncation and emptiness are the action's facts, not this module's: the list
 * answer is passed through with its own `truncated` and `empty` flags, and an
 * empty list is a successful reading rather than a failure.
 *
 * The write half lives beside this file and imports the two shared words below
 * (the encoding and the action outcome) from here, so the import edge runs one
 * way and no module needs the route that calls it.
 */

import { memoryGraphOf, type MemoryGraphReading } from "@haruyuki/core";

/** The two encodings the file commands accept. */
export type MemoryEncoding = "utf8" | "base64";

/** What one action call settled to: the value, or a classified failure. */
export type MemoryActionOutcome =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly failure: { readonly code: string; readonly message: string };
    };

/** The four read operations, as the page spells them. */
export const READ_OPERATIONS = ["list", "read", "history", "file-at-ref", "commit-diff"] as const;

/** One operation from {@link READ_OPERATIONS}. */
export type ReadOperation = (typeof READ_OPERATIONS)[number];

/**
 * One read operation in the action's own vocabulary: structurally the request
 * the shared memory action accepts, restated rather than imported because this
 * shell build cannot reach that module through the package entry yet. The wiring
 * passes the action's functions straight in, so a drift between the two shapes
 * is a type error at the composition site instead of a runtime surprise.
 */
export interface MemoryListActionRequest {
  readonly agentId: string;
  readonly includeReferences?: boolean;
}

export interface MemoryReadActionRequest {
  readonly agentId: string;
  readonly path: string;
  readonly encoding?: MemoryEncoding;
}

export interface MemoryHistoryActionRequest {
  readonly agentId: string;
  /** Absent reads the whole tree. */
  readonly filePath?: string;
  readonly limit?: number;
}

export interface MemoryFileAtRefActionRequest {
  readonly agentId: string;
  readonly path: string;
  readonly ref: string;
}

export interface MemoryCommitDiffActionRequest {
  readonly agentId: string;
  readonly sha: string;
}

/** One successful reading, in the shape the shared action produces. */
export interface MemoryListReadingView {
  /** Passed through undecoded: the action owns the entries' shape. */
  readonly entries: readonly unknown[];
  /**
   * The graph this answer states, derived here from the same value.
   *
   * It is shaped in the main process because the answer's entries carry the
   * resolved references, and the renderer may not value-import the engine
   * client that knows how to read them. The renderer therefore decodes a
   * reading it can prove, rather than resolving a second time from a
   * projection that has already dropped the field.
   */
  readonly graph: MemoryGraphReading;
  readonly total: number;
  /** `null` when the answer did not state it. */
  readonly memfsEnabled: boolean | null;
  /** `null` when the answer did not state it. */
  readonly memfsInitialized: boolean | null;
  /** The read holds less than the tree; the action marked it, not this route. */
  readonly truncated: boolean;
  /** The tree answered with nothing and nothing was cut. */
  readonly empty: boolean;
}

export interface MemoryFileReadingView {
  readonly path: string;
  readonly encoding: MemoryEncoding;
  readonly content: string;
}

export interface MemoryHistoryReadingView {
  readonly filePath: string;
  /** Passed through undecoded: the action owns the commits' shape. */
  readonly commits: readonly unknown[];
  /** The engine's limit was reached, so older commits may exist. */
  readonly truncated: boolean;
  readonly empty: boolean;
}

export interface MemoryFileAtRefReadingView {
  readonly filePath: string;
  readonly ref: string;
  readonly content: string;
}

export interface MemoryCommitDiffReadingView {
  readonly sha: string;
  readonly diff: string;
}

/** The read slice of the action the route drives. */
export interface MemoryReadPorts {
  readonly list: (request: MemoryListActionRequest) => Promise<MemoryActionOutcome>;
  readonly readFile: (request: MemoryReadActionRequest) => Promise<MemoryActionOutcome>;
  readonly history: (request: MemoryHistoryActionRequest) => Promise<MemoryActionOutcome>;
  readonly fileAtRef: (request: MemoryFileAtRefActionRequest) => Promise<MemoryActionOutcome>;
  readonly commitDiff?: (request: MemoryCommitDiffActionRequest) => Promise<MemoryActionOutcome>;
}

/** One read request as the page stated it, without the claim the route verifies. */
export type MemoryReadRequest =
  | { readonly operation: "list"; readonly includeReferences?: boolean }
  | {
      readonly operation: "read";
      readonly path: string;
      readonly encoding?: MemoryEncoding;
    }
  | {
      readonly operation: "history";
      readonly filePath?: string;
      readonly limit?: number;
    }
  | {
      readonly operation: "file-at-ref";
      readonly path: string;
      readonly ref: string;
    }
  | {
      readonly operation: "commit-diff";
      readonly sha: string;
    };

/** One successful read answer, in the shape the page receives. */
export type MemoryReadReply =
  | { readonly ok: true; readonly operation: "list"; readonly reading: MemoryListReadingView }
  | { readonly ok: true; readonly operation: "read"; readonly reading: MemoryFileReadingView }
  | { readonly ok: true; readonly operation: "history"; readonly reading: MemoryHistoryReadingView }
  | {
      readonly ok: true;
      readonly operation: "file-at-ref";
      readonly reading: MemoryFileAtRefReadingView;
    }
  | {
      readonly ok: true;
      readonly operation: "commit-diff";
      readonly reading: MemoryCommitDiffReadingView;
    };

/**
 * What one read settled to: a reply, the reason the answer was not its reading,
 * or the action's failure. The failure arm is deliberately the action's own code
 * and sentence, so the route classifies it once for both halves.
 */
export type MemoryReadSettled =
  | { readonly kind: "answered"; readonly reply: MemoryReadReply }
  | { readonly kind: "unreadable"; readonly detail: string }
  | {
      readonly kind: "failed";
      readonly failure: { readonly code: string; readonly message: string };
    };

/* ------------------------------------------------------------------------- */
/* Reading untrusted values                                                  */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value the value to narrow @returns `true` for one of the two encodings */
export function isMemoryEncoding(value: unknown): value is MemoryEncoding {
  return value === "utf8" || value === "base64";
}

/** @param value any value @returns a finite number field, or `null` */
function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** @param value any value @returns a boolean field, or `null` */
function boolOf(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** @param value any value @returns a string field, or `null` */
function stringOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/* ------------------------------------------------------------------------- */
/* Reading the action's answers                                              */
/* ------------------------------------------------------------------------- */

/** @param value the action's value @returns the list reading, or `null` */
function readListReading(value: unknown): MemoryListReadingView | null {
  if (!isRecord(value)) return null;

  const entries = value["entries"];
  const total = countOf(value["total"]);
  const truncated = boolOf(value["truncated"]);
  const empty = boolOf(value["empty"]);
  const memfsEnabled = value["memfsEnabled"];
  const memfsInitialized = value["memfsInitialized"];

  if (
    !Array.isArray(entries) ||
    total === null ||
    truncated === null ||
    empty === null ||
    (memfsEnabled !== null && memfsEnabled !== undefined && typeof memfsEnabled !== "boolean") ||
    (memfsInitialized !== null &&
      memfsInitialized !== undefined &&
      typeof memfsInitialized !== "boolean")
  ) {
    return null;
  }

  return {
    entries,
    // The graph is a reading of this same answer, and only of this answer: the
    // entries above still carry the resolved references the action decoded.
    graph: memoryGraphOf(value),
    total,
    memfsEnabled: typeof memfsEnabled === "boolean" ? memfsEnabled : null,
    memfsInitialized: typeof memfsInitialized === "boolean" ? memfsInitialized : null,
    truncated,
    empty,
  };
}

/** @param value the action's value @returns the file reading, or `null` */
function readFileReading(value: unknown): MemoryFileReadingView | null {
  if (!isRecord(value)) return null;

  const path = stringOf(value["path"]);
  const encoding = value["encoding"];
  const content = stringOf(value["content"]);

  if (path === null || content === null || !isMemoryEncoding(encoding)) return null;

  return { path, encoding, content };
}

/** @param value the action's value @returns the history reading, or `null` */
function readHistoryReading(value: unknown): MemoryHistoryReadingView | null {
  if (!isRecord(value)) return null;

  const filePath = stringOf(value["filePath"]);
  const commits = value["commits"];
  const truncated = boolOf(value["truncated"]);
  const empty = boolOf(value["empty"]);

  if (filePath === null || !Array.isArray(commits) || truncated === null || empty === null) {
    return null;
  }

  return { filePath, commits, truncated, empty };
}

/** @param value the action's value @returns the ref reading, or `null` */
function readFileAtRefReading(value: unknown): MemoryFileAtRefReadingView | null {
  if (!isRecord(value)) return null;

  const filePath = stringOf(value["filePath"]);
  const ref = stringOf(value["ref"]);
  const content = stringOf(value["content"]);

  if (filePath === null || ref === null || content === null) return null;

  return { filePath, ref, content };
}

/** @param value the action's value @returns the commit diff reading, or `null` */
function readCommitDiffReading(value: unknown): MemoryCommitDiffReadingView | null {
  if (!isRecord(value)) return null;

  const sha = stringOf(value["sha"]);
  const diff = stringOf(value["diff"]);

  if (sha === null || diff === null) return null;

  return { sha, diff };
}

/* ------------------------------------------------------------------------- */
/* The read operation                                                        */
/* ------------------------------------------------------------------------- */

/**
 * Call the one read function the request names.
 *
 * The agent is the one the route verified: the page states a path and an
 * operation, never a scope.
 *
 * @param ports the read slice of the action
 * @param request the decoded read request
 * @param agentId the verified agent
 * @returns what the action settled to
 */
function callReadAction(
  ports: MemoryReadPorts,
  request: MemoryReadRequest,
  agentId: string,
): Promise<MemoryActionOutcome> {
  switch (request.operation) {
    case "list":
      return ports.list({
        agentId,
        ...(request.includeReferences === undefined
          ? {}
          : { includeReferences: request.includeReferences }),
      });
    case "read":
      return ports.readFile({
        agentId,
        path: request.path,
        ...(request.encoding === undefined ? {} : { encoding: request.encoding }),
      });
    case "history":
      return ports.history({
        agentId,
        ...(request.filePath === undefined ? {} : { filePath: request.filePath }),
        ...(request.limit === undefined ? {} : { limit: request.limit }),
      });
    case "file-at-ref":
      return ports.fileAtRef({ agentId, path: request.path, ref: request.ref });
    case "commit-diff":
      return ports.commitDiff === undefined
        ? Promise.resolve({
            ok: false,
            failure: { code: "unsupported", message: "memory commit diff is not wired" },
          })
        : ports.commitDiff({ agentId, sha: request.sha });
    default:
      return Promise.resolve({
        ok: false,
        failure: { code: "invalid-request", message: "unsupported read operation" },
      });
  }
}

/**
 * Read one settled value into the page's reply for its operation.
 *
 * @param request the decoded read request
 * @param value the action's value
 * @returns the reply, or the sentence saying the answer was not its reading
 */
function readReplyOf(request: MemoryReadRequest, value: unknown): MemoryReadSettled {
  switch (request.operation) {
    case "list": {
      const reading = readListReading(value);

      return reading === null
        ? { kind: "unreadable", detail: "the action answered no readable list" }
        : { kind: "answered", reply: { ok: true, operation: "list", reading } };
    }
    case "read": {
      const reading = readFileReading(value);

      return reading === null
        ? { kind: "unreadable", detail: "the action answered no readable file" }
        : { kind: "answered", reply: { ok: true, operation: "read", reading } };
    }
    case "history": {
      const reading = readHistoryReading(value);

      return reading === null
        ? { kind: "unreadable", detail: "the action answered no readable history" }
        : { kind: "answered", reply: { ok: true, operation: "history", reading } };
    }
    case "file-at-ref": {
      const reading = readFileAtRefReading(value);

      return reading === null
        ? { kind: "unreadable", detail: "the action answered no readable ref file" }
        : { kind: "answered", reply: { ok: true, operation: "file-at-ref", reading } };
    }
    default: {
      const reading = readCommitDiffReading(value);

      return reading === null
        ? { kind: "unreadable", detail: "the action answered no readable commit diff" }
        : { kind: "answered", reply: { ok: true, operation: "commit-diff", reading } };
    }
  }
}

/**
 * Run one read once and read its answer.
 *
 * One attempt, no retry: a silent retry is a second read the page did not ask
 * for. The action's throw is not caught here; the route turns any throw into
 * `transport-failed` for both halves at once.
 *
 * @param ports the read slice of the action
 * @param request the decoded read request
 * @param agentId the verified agent
 * @returns what the read settled to
 */
export async function runReadOperation(
  ports: MemoryReadPorts,
  request: MemoryReadRequest,
  agentId: string,
): Promise<MemoryReadSettled> {
  const outcome = await callReadAction(ports, request, agentId);

  return outcome.ok
    ? readReplyOf(request, outcome.value)
    : { kind: "failed", failure: outcome.failure };
}
