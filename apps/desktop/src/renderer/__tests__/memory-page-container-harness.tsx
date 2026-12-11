// @vitest-environment jsdom
/**
 * The fake transport and the fixtures the memory container's cases share.
 *
 * Extracted from the container's own test file when that file reached the
 * repository's per-file line limit: the fixtures are the part two suites need
 * (the folder and link cases, and the graph cases beside them), and a case that
 * has to rebuild them would drift from the one that does not. Nothing here
 * asserts; it only builds the values a case hands the real container.
 */

import { render } from "@testing-library/react";
import { vi } from "vitest";

import { createMemoryTranslator } from "@haruyuki/ui";
import type { MemoryTranslator } from "@haruyuki/ui";
import { MemoryPageContainer, type MemoryPaneFacts } from "../memory-page-container.js";
import type {
  MemoryOperation,
  MemoryTransport,
  MemoryTransportFailureCode,
  MemoryTransportReply,
} from "../memory-transport.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** Nothing has failed in these refusals; the fields keep their real types. */
export const TRANSPORT_TIMEOUT = "the engine did not answer inside the request's budget";

/**
 * One list entry in the action's decoded shape.
 *
 * @param path the folder-relative path
 * @param overrides fields this case changes
 * @returns the entry
 */
export function entryOf(
  path: string,
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    path,
    isSystem: false,
    description: null,
    content: "",
    size: 12,
    kind: "markdown",
    mimeType: "text/markdown",
    references: null,
    ...overrides,
  };
}

/**
 * One list reading as the route forwards it.
 *
 * @param entries the decoded entries
 * @param overrides fields this case changes
 * @returns the reading
 */
export function listOf(
  entries: readonly unknown[],
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    entries,
    total: entries.length,
    memfsEnabled: true,
    memfsInitialized: null,
    truncated: false,
    empty: entries.length === 0,
    ...overrides,
  };
}

/**
 * One graph as the main route shapes it for a list answer.
 *
 * @param nodes the graph's node paths
 * @param links the links, as `from`/`to` pairs
 * @param overrides fields this case changes
 * @returns the graph reading
 */
export function graphOf(
  nodes: readonly string[],
  links: readonly (readonly [string, string])[] = [],
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    kind: "graph",
    graph: {
      nodes: nodes.map((path) => ({ path, isSystem: false, description: null, kind: "markdown" })),
      links: links.map(([from, to]) => ({ from, to })),
      partial: false,
      total: nodes.length,
      refused: [],
      missing: [],
      ...overrides,
    },
  };
}

/**
 * One file reading as the route forwards it.
 *
 * @param path the file path
 * @param content the file body
 * @param encoding its encoding
 * @returns the reading
 */
export function fileOf(
  path: string,
  content: string,
  encoding: "utf8" | "base64" = "utf8",
): Record<string, unknown> {
  return { path, encoding, content };
}

/**
 * One history reading as the route forwards it.
 *
 * @param filePath the file the commits belong to
 * @param commits the decoded commits
 * @param truncated whether the engine cut the history short
 * @returns the reading
 */
export function historyOf(
  filePath: string,
  commits: readonly unknown[] = [],
  truncated = false,
): Record<string, unknown> {
  return { filePath, commits, truncated, empty: commits.length === 0 };
}

/**
 * One commit in the action's decoded shape.
 *
 * @param sha the full sha
 * @param message the commit message
 * @returns the commit
 */
export function commitOf(sha: string, message: string): Record<string, unknown> {
  return { sha, message, timestamp: "2026-01-02T03:04:05Z", authorName: "Ada" };
}

/**
 * An answer the transport forwards for an operation.
 *
 * @param operation the operation that was asked
 * @param reading its reading
 * @returns the reply
 */
export function answer<Operation extends MemoryOperation>(
  operation: Operation,
  reading: Record<string, unknown>,
): MemoryTransportReply<Operation> {
  return { ok: true, operation, reading };
}

/**
 * A refusal the route classified.
 *
 * @param code the route's code
 * @param engineText the engine's own sentence, when there is one
 * @returns the reply
 */
export function refusal<Operation extends MemoryOperation>(
  code: MemoryTransportFailureCode,
  engineText: string | null,
): MemoryTransportReply<Operation> {
  return { ok: false, code, detail: TRANSPORT_TIMEOUT, engineText };
}

/** One panes' facts, with every field a case needs to change. */
export function paneOf(overrides: Partial<MemoryPaneFacts> = {}): MemoryPaneFacts {
  return {
    homeId: "home-a",
    agentId: "agent-a",
    generation: 1,
    link: { status: "connected" },
    ...overrides,
  };
}

/** A promise a test settles at the moment it wants an answer to land. */
export interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

/**
 * Create a deferred promise.
 *
 * @returns the promise and its resolver
 */
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** The fake transport and its spies. */
export interface FakeTransport {
  readonly transport: MemoryTransport;
  readonly list: ReturnType<typeof vi.fn>;
  readonly read: ReturnType<typeof vi.fn>;
  readonly write: ReturnType<typeof vi.fn>;
  readonly delete: ReturnType<typeof vi.fn>;
  readonly history: ReturnType<typeof vi.fn>;
  readonly fileAtRef: ReturnType<typeof vi.fn>;
  readonly commitDiff: ReturnType<typeof vi.fn>;
}

/** Handlers a case may replace; every one has a harmless default below. */
export interface TransportHandlers {
  readonly list?: () => Promise<MemoryTransportReply<"list">>;
  readonly read?: (request: {
    readonly path: string;
    readonly encoding?: "utf8" | "base64";
  }) => Promise<MemoryTransportReply<"read">>;
  readonly write?: (request: {
    readonly path: string;
    readonly content: string;
    readonly confirm?: boolean;
  }) => Promise<MemoryTransportReply<"write">>;
  readonly delete?: (request: {
    readonly path: string;
    readonly confirm?: boolean;
  }) => Promise<MemoryTransportReply<"delete">>;
  readonly history?: (request?: {
    readonly file_path?: string;
    readonly limit?: number;
  }) => Promise<MemoryTransportReply<"history">>;
  readonly fileAtRef?: (request: {
    readonly path: string;
    readonly ref: string;
  }) => Promise<MemoryTransportReply<"file-at-ref">>;
  readonly commitDiff?: (request: {
    readonly sha: string;
  }) => Promise<MemoryTransportReply<"commit-diff">>;
}

/**
 * Build a transport whose six operations a test controls.
 *
 * @param handlers the operations this case overrides
 * @returns the transport and its spies
 */
export function fakeTransport(handlers: TransportHandlers = {}): FakeTransport {
  const list = vi.fn(
    handlers.list ??
      (async (): Promise<MemoryTransportReply<"list">> => answer("list", listOf([]))),
  );
  const read = vi.fn(
    handlers.read ??
      (async (request: {
        readonly path: string;
        readonly encoding?: "utf8" | "base64";
      }): Promise<MemoryTransportReply<"read">> => answer("read", fileOf(request.path, "hello"))),
  );
  const write = vi.fn(
    handlers.write ??
      (async (request: {
        readonly path: string;
        readonly content: string;
        readonly confirm?: boolean;
      }): Promise<MemoryTransportReply<"write">> =>
        answer("write", { path: request.path, committed: true, commitSha: "0123456789abcdef" })),
  );
  const remove = vi.fn(
    handlers.delete ??
      (async (request: {
        readonly path: string;
        readonly confirm?: boolean;
      }): Promise<MemoryTransportReply<"delete">> =>
        answer("delete", {
          path: request.path,
          found: true,
          committed: true,
          commitSha: "0123456789abcdef",
        })),
  );
  const history = vi.fn(
    handlers.history ??
      (async (request?: {
        readonly file_path?: string;
        readonly limit?: number;
      }): Promise<MemoryTransportReply<"history">> =>
        answer("history", historyOf(request?.file_path ?? ""))),
  );
  const fileAtRef = vi.fn(
    handlers.fileAtRef ??
      (async (request: {
        readonly path: string;
        readonly ref: string;
      }): Promise<MemoryTransportReply<"file-at-ref">> =>
        answer("file-at-ref", {
          filePath: request.path,
          ref: request.ref,
          content: "older",
        })),
  );

  const commitDiff = vi.fn(
    handlers.commitDiff ??
      (async (request: { readonly sha: string }): Promise<MemoryTransportReply<"commit-diff">> =>
        answer("commit-diff", { sha: request.sha, diff: "diff --git a/notes.md b/notes.md" })),
  );

  return {
    transport: { list, read, write, delete: remove, history, fileAtRef, commitDiff },
    list,
    read,
    write,
    delete: remove,
    history,
    fileAtRef,
    commitDiff,
  };
}

/**
 * Render the container.
 *
 * @param transport the fake transport
 * @param facts the pane facts
 * @param t the copy
 * @returns the render result
 */
export function draw(
  transport: MemoryTransport,
  facts: MemoryPaneFacts = paneOf(),
  t: MemoryTranslator = createMemoryTranslator(),
) {
  return render(<MemoryPageContainer transport={transport} pane={facts} t={t} />);
}

/** The copy every case draws with, so assertions use the page's own sentences. */
export const T = createMemoryTranslator();

/** The reply type the list cases build their deferred answers with. */
export type ListReply = MemoryTransportReply<"list">;
