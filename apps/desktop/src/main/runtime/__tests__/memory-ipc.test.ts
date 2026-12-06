/**
 * The main process's renderer route over the shell's memory store.
 *
 * Three layers are pinned here, each at the seam it owns: an untrusted payload
 * becomes an explicit operation or a refusal; a presented claim is re-resolved to
 * the agent the pane was verified for (or refused); and a settled operation
 * becomes its reading, one classified failure, or `stale` when the answer
 * outlived its pane. The action is a fake, so no Electron process, no engine and
 * no command layer is involved.
 *
 * Two facts this file exists to defend, because a reader of the code cannot see
 * them by eye: the agent the action receives is the verified claim and never a
 * field the page wrote, and a payload that merely carries a path or content can
 * never mutate the store.
 */

import { describe, expect, it, vi } from "vitest";

import {
  MEMORY_IPC_CHANNEL,
  createMemoryRoute,
  memoryPathProblem,
  readMemoryIpcRequest,
  registerMemoryIpc,
  type MemoryActionOutcome,
  type MemoryActionPorts,
  type MemoryClaim,
  type MemoryIpcDeps,
  type MemoryIpcMain,
  type MemoryIpcReply,
  type MemoryListActionRequest,
  type MemoryReadActionRequest,
  type MemoryWriteActionRequest,
} from "../memory-ipc.js";

/** The pair every claim in this file was verified for. */
const PANE = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** One claim a pane presents. */
const CLAIM: MemoryClaim = {
  token: "claim-1",
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
} as const;

/** One list answer, in the shape the shared action produces. */
const LIST_VALUE = {
  entries: [{ path: "notes/one.md", kind: "markdown" }],
  total: 1,
  memfsEnabled: true,
  memfsInitialized: true,
  truncated: false,
  empty: false,
} as const;

/** One empty list; a successful answer, not a failure. */
const EMPTY_LIST_VALUE = {
  entries: [],
  total: 0,
  memfsEnabled: false,
  memfsInitialized: false,
  truncated: false,
  empty: true,
} as const;

/** The graph zero entries produce: an honest empty store, not a failure. */
const EMPTY_GRAPH = {
  kind: "graph",
  graph: { nodes: [], links: [], partial: false, total: 0, refused: [], missing: [] },
} as const;

/** One file answer. */
const FILE_VALUE = { path: "notes/one.md", encoding: "utf8", content: "hello" } as const;

/** One write receipt. */
const WRITE_VALUE = { path: "notes/one.md", committed: true, commitSha: "a".repeat(40) } as const;

/** One delete receipt for a path that was already absent. */
const DELETE_VALUE = {
  path: "notes/gone.md",
  found: false,
  committed: false,
  commitSha: null,
} as const;

/** One history answer. */
const HISTORY_VALUE = {
  filePath: "notes/one.md",
  commits: [{ sha: "b".repeat(40), message: "add note" }],
  truncated: false,
  empty: false,
} as const;

/** One ref answer. */
const REF_VALUE = {
  filePath: "notes/one.md",
  ref: "HEAD~1",
  content: "older",
} as const;

/** @param value the action's value @returns one successful outcome */
function answered(value: unknown): MemoryActionOutcome {
  return { ok: true, value };
}

/** @param code the failure code @param message its sentence @returns one failed outcome */
function failed(code: string, message: string): MemoryActionOutcome {
  return { ok: false, failure: { code, message } };
}

/** One page payload, with the fields a test wants changed. */
function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { operation: "list", claim: { ...CLAIM }, ...overrides };
}

/** What one harness holds. */
interface Harness {
  readonly listCalls: readonly MemoryListActionRequest[];
  readonly readCalls: readonly MemoryReadActionRequest[];
  readonly writeCalls: readonly MemoryWriteActionRequest[];
  readonly deleteCalls: readonly unknown[];
  readonly historyCalls: readonly unknown[];
  readonly fileAtRefCalls: readonly unknown[];
  send(body: unknown, event?: unknown): Promise<MemoryIpcReply>;
}

/** What a harness may be told to do. */
interface HarnessOptions {
  readonly binding?: { readonly agentId: string; readonly conversationId: string } | null;
  readonly outcome?: MemoryActionOutcome;
  readonly outcomeFor?: (operation: string) => MemoryActionOutcome | undefined;
  readonly duringOperation?: { readonly agentId: string; readonly conversationId: string } | null;
  readonly senderKey?: string | null;
  readonly throwOnOperation?: boolean;
}

/**
 * Build the route over fakes.
 *
 * `duringOperation` replaces the resolved binding while the fake action is
 * running, which is how a pane move is staged without a timer.
 */
function harnessOf(options: HarnessOptions = {}): Harness {
  const listCalls: MemoryListActionRequest[] = [];
  const readCalls: MemoryReadActionRequest[] = [];
  const writeCalls: MemoryWriteActionRequest[] = [];
  const deleteCalls: unknown[] = [];
  const historyCalls: unknown[] = [];
  const fileAtRefCalls: unknown[] = [];
  let binding: { readonly agentId: string; readonly conversationId: string } | null =
    options.binding === undefined ? PANE : options.binding;

  const settle = async (operation: string): Promise<MemoryActionOutcome> => {
    if (options.duringOperation !== undefined) binding = options.duringOperation;

    if (options.throwOnOperation === true) throw new Error("the action is broken");

    const override = options.outcomeFor?.(operation);

    return options.outcome ?? override ?? answered(LIST_VALUE);
  };

  const memory: MemoryActionPorts = {
    list: vi.fn(async (request: MemoryListActionRequest) => {
      listCalls.push(request);

      return settle("list");
    }),
    readFile: vi.fn(async (request: MemoryReadActionRequest) => {
      readCalls.push(request);

      return settle("read");
    }),
    writeFile: vi.fn(async (request: MemoryWriteActionRequest) => {
      writeCalls.push(request);

      return settle("write");
    }),
    deleteFile: vi.fn(async (request: unknown) => {
      deleteCalls.push(request);

      return settle("delete");
    }),
    history: vi.fn(async (request: unknown) => {
      historyCalls.push(request);

      return settle("history");
    }),
    fileAtRef: vi.fn(async (request: unknown) => {
      fileAtRefCalls.push(request);

      return settle("file-at-ref");
    }),
  };

  const deps: MemoryIpcDeps = {
    ipc: { handle: () => undefined, removeHandler: () => undefined },
    bindings: { resolve: () => binding },
    ledger: {
      keyOf: () => (options.senderKey === undefined ? "win-1" : options.senderKey),
      generationOf: () => 1,
    },
    memory,
  };

  const route = createMemoryRoute(deps);

  return {
    listCalls,
    readCalls,
    writeCalls,
    deleteCalls,
    historyCalls,
    fileAtRefCalls,
    send: (body, event = { sender: {} }) => route(event, body),
  };
}

/** @param operation the operation name @returns a payload carrying it */
function operationPayload(operation: string, overrides: Record<string, unknown> = {}) {
  return payload({ operation, ...overrides });
}

describe("readMemoryIpcRequest", () => {
  it("accepts a list request and keeps the flag the capability documents", () => {
    expect(readMemoryIpcRequest(payload({ include_references: true }))).toEqual({
      operation: "list",
      includeReferences: true,
      claim: CLAIM,
      confirmed: false,
    });
  });

  it("accepts the minimal request and leaves omitted members to the action", () => {
    expect(readMemoryIpcRequest(payload())).toEqual({
      operation: "list",
      claim: CLAIM,
      confirmed: false,
    });
  });

  it("accepts a read request with an optional encoding", () => {
    expect(
      readMemoryIpcRequest(operationPayload("read", { path: "notes/one.md", encoding: "base64" })),
    ).toEqual({
      operation: "read",
      path: "notes/one.md",
      encoding: "base64",
      claim: CLAIM,
      confirmed: false,
    });
  });

  it("accepts a write request and keeps an empty body as a legitimate file", () => {
    expect(
      readMemoryIpcRequest(
        operationPayload("write", {
          path: "notes/one.md",
          content: "",
          commit_message: "add a note",
          confirm: true,
        }),
      ),
    ).toEqual({
      operation: "write",
      path: "notes/one.md",
      content: "",
      commitMessage: "add a note",
      claim: CLAIM,
      confirmed: true,
    });
  });

  it("accepts a history request with an optional file and limit", () => {
    expect(
      readMemoryIpcRequest(operationPayload("history", { file_path: "notes/one.md" })),
    ).toEqual({
      operation: "history",
      filePath: "notes/one.md",
      claim: CLAIM,
      confirmed: false,
    });

    expect(readMemoryIpcRequest(operationPayload("history", { limit: 10 }))).toEqual({
      operation: "history",
      limit: 10,
      claim: CLAIM,
      confirmed: false,
    });
  });

  it("accepts a ref request", () => {
    expect(
      readMemoryIpcRequest(
        operationPayload("file-at-ref", { path: "notes/one.md", ref: "HEAD~1" }),
      ),
    ).toEqual({
      operation: "file-at-ref",
      path: "notes/one.md",
      ref: "HEAD~1",
      claim: CLAIM,
      confirmed: false,
    });
  });

  it("ignores a member it does not read, so a page can grow one", () => {
    const request = readMemoryIpcRequest(payload({ agent_id: "agent-b", scope: "other" }));

    expect(request).not.toBeNull();
    expect(request).not.toHaveProperty("agentId");
  });

  it("refuses a payload that names no operation, whatever else it carries", () => {
    // A path and a body are not an operation: nothing here may be inferred.
    expect(readMemoryIpcRequest({ path: "notes/one.md", content: "x", claim: CLAIM })).toBeNull();
    expect(readMemoryIpcRequest(payload({ operation: "destroy" }))).toBeNull();
    expect(readMemoryIpcRequest(payload({ operation: 3 }))).toBeNull();
    expect(readMemoryIpcRequest(null)).toBeNull();
    expect(readMemoryIpcRequest([])).toBeNull();
  });

  it("refuses a payload with no readable claim", () => {
    expect(readMemoryIpcRequest(payload({ claim: undefined }))).toBeNull();
    expect(readMemoryIpcRequest(payload({ claim: { ...CLAIM, token: "" } }))).toBeNull();
    expect(readMemoryIpcRequest(payload({ claim: { token: "claim-1" } }))).toBeNull();
  });

  it("refuses a confirm flag that is not a literal boolean", () => {
    // Coercing "yes" would turn a typo into a delete; the flag is read strictly.
    expect(readMemoryIpcRequest(operationPayload("delete", { path: "a.md", confirm: "yes" }))).toBe(
      null,
    );
    expect(
      readMemoryIpcRequest(operationPayload("delete", { path: "a.md", confirm: 1 })),
    ).toBeNull();
  });

  it("refuses a member of the wrong type for its operation", () => {
    expect(readMemoryIpcRequest(operationPayload("read", { path: 7 }))).toBeNull();
    expect(
      readMemoryIpcRequest(operationPayload("read", { path: "a.md", encoding: "latin1" })),
    ).toBe(null);
    expect(
      readMemoryIpcRequest(operationPayload("write", { path: "a.md", content: 7 })),
    ).toBeNull();
    expect(
      readMemoryIpcRequest(
        operationPayload("write", { path: "a.md", content: "x", commit_message: 7 }),
      ),
    ).toBeNull();
    expect(readMemoryIpcRequest(operationPayload("history", { limit: "10" }))).toBeNull();
    expect(readMemoryIpcRequest(operationPayload("history", { limit: Number.NaN }))).toBeNull();
    expect(
      readMemoryIpcRequest(operationPayload("list", { include_references: "yes" })),
    ).toBeNull();
    expect(
      readMemoryIpcRequest(operationPayload("file-at-ref", { path: "a.md", ref: "" })),
    ).toBeNull();
  });
});

describe("memoryPathProblem", () => {
  it("accepts a relative path, including a nested one", () => {
    expect(memoryPathProblem("notes/one.md")).toBeNull();
    expect(memoryPathProblem("notes/deep/one.md")).toBeNull();
  });

  it("refuses an absolute path, a drive letter and a leading separator", () => {
    expect(memoryPathProblem("/etc/passwd")).toBe("absolute");
    expect(memoryPathProblem("C:\\Windows\\win.ini")).toBe("absolute");
    expect(memoryPathProblem("\\\\server\\share\\one.md")).toBe("absolute");
  });

  it("refuses a segment that climbs out of the root", () => {
    expect(memoryPathProblem("../outside.md")).toBe("escaping");
    expect(memoryPathProblem("notes/../../outside.md")).toBe("escaping");
    expect(memoryPathProblem("notes\\..\\..\\outside.md")).toBe("escaping");
  });

  it("refuses a value that is not a file name at all", () => {
    expect(memoryPathProblem("")).toBe("empty");
    expect(memoryPathProblem("   ")).toBe("empty");
    expect(memoryPathProblem("notes/\u0000one.md")).toBe("invalid");
    expect(memoryPathProblem("a".repeat(4097))).toBe("too-long");
  });
});

describe("the memory route", () => {
  it("answers a list with the reading and the claim's agent", async () => {
    const harness = harnessOf();

    await expect(harness.send(payload({ include_references: true }))).resolves.toEqual({
      ok: true,
      operation: "list",
      // The route shapes the graph from the same answer. This fake entry states
      // no references at all, so the reading is "unreadable" rather than an
      // empty graph -- the distinction the page draws differently.
      reading: { ...LIST_VALUE, graph: { kind: "unreadable" } },
    });

    // The scope is the verified claim, not a field the page stated.
    expect(harness.listCalls).toEqual([{ agentId: PANE.agentId, includeReferences: true }]);
  });

  it("reports an empty list as a reading, not as a refusal", async () => {
    const harness = harnessOf({ outcome: answered(EMPTY_LIST_VALUE) });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: true,
      operation: "list",
      // Zero entries is a real, empty graph: there is nothing to draw, and that
      // is a fact about the store rather than a failure to read it.
      reading: { ...EMPTY_LIST_VALUE, graph: EMPTY_GRAPH },
    });
  });

  it("forwards both memory-store flags and the history truncation, keeping an unstated flag null", async () => {
    const uninitialized = harnessOf({
      outcome: answered({ ...LIST_VALUE, memfsInitialized: false }),
    });

    await expect(uninitialized.send(payload())).resolves.toEqual({
      ok: true,
      operation: "list",
      reading: { ...LIST_VALUE, memfsInitialized: false, graph: { kind: "unreadable" } },
    });

    // An action that leaves the initialization flag out still yields an
    // explicit `null`; this route does not infer it from emptiness.
    const unstated = harnessOf({
      outcome: answered({
        entries: [],
        total: 0,
        memfsEnabled: null,
        truncated: false,
        empty: true,
      }),
    });

    await expect(unstated.send(payload())).resolves.toEqual({
      ok: true,
      operation: "list",
      reading: {
        entries: [],
        total: 0,
        memfsEnabled: null,
        memfsInitialized: null,
        truncated: false,
        empty: true,
        graph: EMPTY_GRAPH,
      },
    });

    const cut = harnessOf({
      outcome: answered({ ...HISTORY_VALUE, truncated: true }),
    });

    await expect(
      cut.send(operationPayload("history", { file_path: "notes/one.md" })),
    ).resolves.toEqual({
      ok: true,
      operation: "history",
      reading: { ...HISTORY_VALUE, truncated: true },
    });
  });

  it("answers a read with the file and the claim's agent", async () => {
    const harness = harnessOf({ outcome: answered(FILE_VALUE) });

    await expect(
      harness.send(operationPayload("read", { path: "notes/one.md", encoding: "utf8" })),
    ).resolves.toEqual({ ok: true, operation: "read", reading: FILE_VALUE });

    expect(harness.readCalls).toEqual([
      { agentId: PANE.agentId, path: "notes/one.md", encoding: "utf8" },
    ]);
  });

  it("answers a history and a ref read", async () => {
    const history = harnessOf({ outcome: answered(HISTORY_VALUE) });

    await expect(
      history.send(operationPayload("history", { file_path: "notes/one.md" })),
    ).resolves.toEqual({ ok: true, operation: "history", reading: HISTORY_VALUE });

    const ref = harnessOf({ outcome: answered(REF_VALUE) });

    await expect(
      ref.send(operationPayload("file-at-ref", { path: "notes/one.md", ref: "HEAD~1" })),
    ).resolves.toEqual({ ok: true, operation: "file-at-ref", reading: REF_VALUE });
  });

  it("writes only when the page asked for a write and confirmed it", async () => {
    const harness = harnessOf({ outcome: answered(WRITE_VALUE) });

    await expect(
      harness.send(
        operationPayload("write", { path: "notes/one.md", content: "hello", confirm: true }),
      ),
    ).resolves.toEqual({ ok: true, operation: "write", reading: WRITE_VALUE });

    expect(harness.writeCalls).toEqual([
      { agentId: PANE.agentId, path: "notes/one.md", content: "hello" },
    ]);
  });

  it("refuses a write the page did not confirm", async () => {
    const harness = harnessOf({ outcome: answered(WRITE_VALUE) });

    await expect(
      harness.send(operationPayload("write", { path: "notes/one.md", content: "hello" })),
    ).resolves.toEqual({
      ok: false,
      code: "not-confirmed",
      detail: "writing to memory requires the page's explicit action",
      engineText: null,
    });
    expect(harness.writeCalls).toEqual([]);
  });

  it("never mutates from a read-shaped payload", async () => {
    const harness = harnessOf();

    // The body and the path are present, but the operation is a list: the store
    // is not touched by the fields alone.
    await harness.send(payload({ path: "notes/one.md", content: "hello" }));

    expect(harness.writeCalls).toEqual([]);
    expect(harness.deleteCalls).toEqual([]);
    expect(harness.listCalls).toEqual([{ agentId: PANE.agentId }]);
  });

  it("refuses a delete the page did not confirm", async () => {
    const harness = harnessOf({ outcome: answered(DELETE_VALUE) });

    await expect(
      harness.send(operationPayload("delete", { path: "notes/gone.md" })),
    ).resolves.toEqual({
      ok: false,
      code: "not-confirmed",
      detail: "writing to memory requires the page's explicit action",
      engineText: null,
    });
    expect(harness.deleteCalls).toEqual([]);
  });

  it("answers a confirmed delete, keeping a found-less receipt an answer", async () => {
    const harness = harnessOf({ outcome: answered(DELETE_VALUE) });

    await expect(
      harness.send(operationPayload("delete", { path: "notes/gone.md", confirm: true })),
    ).resolves.toEqual({ ok: true, operation: "delete", reading: DELETE_VALUE });

    expect(harness.deleteCalls).toEqual([{ agentId: PANE.agentId, path: "notes/gone.md" }]);
  });

  it("keeps the engine's own sentence when it refused for its own reason", async () => {
    const sentence = "refused: the memory store is read-only for this agent";
    const harness = harnessOf({ outcome: failed("refused", sentence) });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the memory operation",
      engineText: sentence,
    });

    // The command layer's own refusal code reaches the same branch.
    const rejected = harnessOf({ outcome: failed("REJECTED", "the engine said no") });

    await expect(rejected.send(payload())).resolves.toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the command",
      engineText: "the engine said no",
    });
  });

  it("keeps the engine's sentence for a missing file and a denied permission", async () => {
    const missing = harnessOf({ outcome: failed("not-found", "ENOENT: notes/gone.md") });

    await expect(
      missing.send(operationPayload("read", { path: "notes/gone.md" })),
    ).resolves.toEqual({
      ok: false,
      code: "not-found",
      detail: "the memory file does not exist",
      engineText: "ENOENT: notes/gone.md",
    });

    const denied = harnessOf({ outcome: failed("permission-denied", "EACCES: notes/one.md") });

    await expect(denied.send(operationPayload("read", { path: "notes/one.md" }))).resolves.toEqual({
      ok: false,
      code: "permission-denied",
      detail: "the memory store refused this operation",
      engineText: "EACCES: notes/one.md",
    });
  });

  it("classifies a timeout as its own outcome", async () => {
    const harness = harnessOf({ outcome: failed("TIMEOUT", "timeout after 10000 ms") });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "timeout",
      detail: "timeout after 10000 ms",
      engineText: null,
    });
  });

  it("classifies a closed link as disconnected", async () => {
    for (const code of ["NOT_CONNECTED", "SEND_FAILED"]) {
      const harness = harnessOf({ outcome: failed(code, "the link is closed") });

      await expect(harness.send(payload())).resolves.toEqual({
        ok: false,
        code: "disconnected",
        detail: "the link is closed",
        engineText: null,
      });
    }
  });

  it("classifies an answer it cannot read as unreadable", async () => {
    const badValue = harnessOf({ outcome: answered({ entries: "not a list" }) });

    await expect(badValue.send(payload())).resolves.toEqual({
      ok: false,
      code: "unreadable-answer",
      detail: "the action answered no readable list",
      engineText: null,
    });

    const badCode = harnessOf({
      outcome: failed("unreadable-answer", "the answer was not a payload"),
    });

    await expect(badCode.send(payload())).resolves.toEqual({
      ok: false,
      code: "unreadable-answer",
      detail: "the answer was not a payload",
      engineText: null,
    });
  });

  it("is a transport failure, never a throw, when the action throws", async () => {
    const harness = harnessOf({ throwOnOperation: true });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "transport-failed",
      detail: "the memory action failed before it could answer",
      engineText: null,
    });
  });

  it("refuses a payload that is not an operation before the action is touched", async () => {
    const harness = harnessOf();

    await expect(harness.send({ path: "notes/one.md", content: "x" })).resolves.toEqual({
      ok: false,
      code: "invalid-request",
      detail: "the request is not a memory operation with a readable claim",
      engineText: null,
    });
    expect(harness.listCalls).toEqual([]);
  });

  it("refuses a claim the ledger does not know", async () => {
    const harness = harnessOf({ binding: null });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "not-claimed",
      detail: "the request presents no current pane claim",
      engineText: null,
    });
    expect(harness.listCalls).toEqual([]);
  });

  it("refuses a request from a sender this process does not track", async () => {
    const harness = harnessOf({ senderKey: null });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "not-claimed",
      detail: "the request presents no current pane claim",
      engineText: null,
    });
  });

  it("refuses a claim that resolves to another agent", async () => {
    const harness = harnessOf({ binding: { agentId: "agent-b", conversationId: "conv-1" } });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "claim-mismatch",
      detail: "the claim does not name the agent it was issued for",
      engineText: null,
    });

    // Another conversation of the same agent is the same refusal.
    const moved = harnessOf({ binding: { agentId: "agent-a", conversationId: "conv-2" } });

    await expect(moved.send(payload())).resolves.toMatchObject({ code: "claim-mismatch" });
    expect(moved.listCalls).toEqual([]);
  });

  it("refuses an escaping path before the action is called", async () => {
    const harness = harnessOf();

    await expect(
      harness.send(operationPayload("read", { path: "../../etc/passwd" })),
    ).resolves.toEqual({
      ok: false,
      code: "outside-root",
      detail: "the path is outside the memory root",
      engineText: null,
    });

    await expect(
      harness.send(operationPayload("delete", { path: "C:\\Windows\\win.ini", confirm: true })),
    ).resolves.toEqual({
      ok: false,
      code: "outside-root",
      detail: "the path is outside the memory root",
      engineText: null,
    });

    expect(harness.readCalls).toEqual([]);
    expect(harness.deleteCalls).toEqual([]);
  });

  it("refuses a path that cannot be a file name before the action is called", async () => {
    const harness = harnessOf();

    await expect(
      harness.send(
        operationPayload("write", { path: "notes/\u0000one.md", content: "x", confirm: true }),
      ),
    ).resolves.toEqual({
      ok: false,
      code: "invalid-path",
      detail: "the path is not a relative file name",
      engineText: null,
    });
    expect(harness.writeCalls).toEqual([]);
  });

  it("does not deliver an answer that arrived after the pane moved", async () => {
    // The action answers, but the claim now names another conversation: the
    // reading belongs to the pane that asked and must not reach the new one.
    const harness = harnessOf({
      duringOperation: { agentId: "agent-a", conversationId: "conv-2" },
    });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "stale",
      detail: "the agent changed while the memory operation was running",
      engineText: null,
    });
    expect(harness.listCalls).toEqual([{ agentId: PANE.agentId }]);
  });

  it("is stale when the claim disappeared while the operation was out", async () => {
    const harness = harnessOf({ duringOperation: null });

    await expect(harness.send(payload())).resolves.toMatchObject({ code: "stale" });
  });

  it("logs a refusal code and never the request body", async () => {
    const logged: (readonly [string, Record<string, unknown> | undefined])[] = [];
    const memory: MemoryActionPorts = {
      list: vi.fn(async () => answered(LIST_VALUE)),
      readFile: vi.fn(async () => answered(FILE_VALUE)),
      writeFile: vi.fn(async () => answered(WRITE_VALUE)),
      deleteFile: vi.fn(async () => answered(DELETE_VALUE)),
      history: vi.fn(async () => answered(HISTORY_VALUE)),
      fileAtRef: vi.fn(async () => answered(REF_VALUE)),
    };
    const route = createMemoryRoute({
      ipc: { handle: () => undefined, removeHandler: () => undefined },
      bindings: { resolve: () => null },
      ledger: { keyOf: () => "win-1", generationOf: () => 1 },
      memory,
      log: (code, detail) => logged.push([code, detail]),
    });

    await route({ sender: {} }, payload());

    expect(logged).toEqual([["memory.claim-refused", undefined]]);
    expect(memory.list).not.toHaveBeenCalled();
  });
});

describe("registerMemoryIpc", () => {
  it("registers the one channel and removes exactly that handler", async () => {
    const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();
    const ipc: MemoryIpcMain = {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    };
    const memory: MemoryActionPorts = {
      list: vi.fn(async () => answered(LIST_VALUE)),
      readFile: vi.fn(async () => answered(FILE_VALUE)),
      writeFile: vi.fn(async () => answered(WRITE_VALUE)),
      deleteFile: vi.fn(async () => answered(DELETE_VALUE)),
      history: vi.fn(async () => answered(HISTORY_VALUE)),
      fileAtRef: vi.fn(async () => answered(REF_VALUE)),
    };

    const dispose = registerMemoryIpc({
      ipc,
      bindings: { resolve: () => PANE },
      ledger: { keyOf: () => "win-1", generationOf: () => 1 },
      memory,
    });

    // The name is the one the preload allowlist and the renderer must also use;
    // pinning it here is what keeps those three from drifting silently.
    expect(MEMORY_IPC_CHANNEL).toBe("bridge:control.memory.run");

    const listener = handlers.get(MEMORY_IPC_CHANNEL);

    expect(listener).toBeDefined();
    await expect(listener?.({ sender: {} }, payload())).resolves.toEqual({
      ok: true,
      operation: "list",
      reading: { ...LIST_VALUE, graph: { kind: "unreadable" } },
    });

    dispose();
    dispose();

    expect(handlers.has(MEMORY_IPC_CHANNEL)).toBe(false);
  });
});
