// @vitest-environment jsdom
/**
 * The desktop memory container.
 *
 * The facts pinned here are the ones a reader would notice if they broke: the
 * folder the transport answered is drawn with the engine's total, an empty or
 * partial file list is told apart from a complete one, a base64 body is shown as
 * bytes rather than text, a dropped link clears the page and relays its reason,
 * a changed home, agent or generation clears the previous scope's files and
 * names why, an answer from a scope the pane has left is never painted, both
 * dangerous verbs need their in-place second confirmation before anything is
 * sent, and a refusal keeps the engine's own sentence. The transport is a fake,
 * so no bridge and no main process are involved; the page is the real shared
 * body.
 */

import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createMemoryTranslator } from "@haruyuki/ui";
import type { MemoryTranslator } from "@haruyuki/ui";
import {
  MemoryPageContainer,
  useMemoryPageController,
  type MemoryPageController,
  type MemoryPaneFacts,
} from "../memory-page-container.js";
import {
  memoryFailureKindOf,
  memoryFailureOf,
  memoryFileContentOf,
  memoryHistoryReadingOf,
  memoryListReadingOf,
  memoryScopeOf,
} from "../memory-page-state.js";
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
const TRANSPORT_TIMEOUT = "the engine did not answer inside the request's budget";

/**
 * One list entry in the action's decoded shape.
 *
 * @param path the folder-relative path
 * @param overrides fields this case changes
 * @returns the entry
 */
function entryOf(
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
function listOf(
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
 * One file reading as the route forwards it.
 *
 * @param path the file path
 * @param content the file body
 * @param encoding its encoding
 * @returns the reading
 */
function fileOf(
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
function historyOf(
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
function commitOf(sha: string, message: string): Record<string, unknown> {
  return { sha, message, timestamp: "2026-01-02T03:04:05Z", authorName: "Ada" };
}

/**
 * An answer the transport forwards for an operation.
 *
 * @param operation the operation that was asked
 * @param reading its reading
 * @returns the reply
 */
function answer<Operation extends MemoryOperation>(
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
function refusal<Operation extends MemoryOperation>(
  code: MemoryTransportFailureCode,
  engineText: string | null,
): MemoryTransportReply<Operation> {
  return { ok: false, code, detail: TRANSPORT_TIMEOUT, engineText };
}

/** One panes' facts, with every field a case needs to change. */
function paneOf(overrides: Partial<MemoryPaneFacts> = {}): MemoryPaneFacts {
  return {
    homeId: "home-a",
    agentId: "agent-a",
    generation: 1,
    link: { status: "connected" },
    ...overrides,
  };
}

/** A promise a test settles at the moment it wants an answer to land. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

/**
 * Create a deferred promise.
 *
 * @returns the promise and its resolver
 */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** The fake transport and its spies. */
interface FakeTransport {
  readonly transport: MemoryTransport;
  readonly list: ReturnType<typeof vi.fn>;
  readonly read: ReturnType<typeof vi.fn>;
  readonly write: ReturnType<typeof vi.fn>;
  readonly delete: ReturnType<typeof vi.fn>;
  readonly history: ReturnType<typeof vi.fn>;
  readonly fileAtRef: ReturnType<typeof vi.fn>;
}

/** Handlers a case may replace; every one has a harmless default below. */
interface TransportHandlers {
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
}

/**
 * Build a transport whose six operations a test controls.
 *
 * @param handlers the operations this case overrides
 * @returns the transport and its spies
 */
function fakeTransport(handlers: TransportHandlers = {}): FakeTransport {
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

  return {
    transport: { list, read, write, delete: remove, history, fileAtRef },
    list,
    read,
    write,
    delete: remove,
    history,
    fileAtRef,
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
function draw(
  transport: MemoryTransport,
  facts: MemoryPaneFacts = paneOf(),
  t: MemoryTranslator = createMemoryTranslator(),
) {
  return render(<MemoryPageContainer transport={transport} pane={facts} t={t} />);
}

/** The copy every case draws with, so assertions use the page's own sentences. */
const T = createMemoryTranslator();

/* ------------------------------------------------------------------------- */
/* The listing                                                               */
/* ------------------------------------------------------------------------- */

describe("the memory container's listing", () => {
  it("draws the folder the list answered, with the engine's total", async () => {
    const wire = fakeTransport({
      list: async () =>
        answer("list", listOf([entryOf("notes/today.md"), entryOf("notes/other.md", { size: 7 })])),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-list");
    expect(wire.list).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId("memory-file-row")).toHaveLength(2);
    expect(screen.getByText("notes/today.md")).toBeTruthy();
    expect(screen.getByTestId("memory-list-total").textContent).toContain("2");
    expect(screen.queryByTestId("memory-list-partial")).toBeNull();
  });

  it("draws an empty folder as empty rather than as a read still running", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", listOf([])),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-list-empty");
    expect(screen.getByText(T("page.memory.emptyTitle"))).toBeTruthy();
  });

  it("says memory is off when the list reports memfs disabled", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", listOf([], { memfsEnabled: false })),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-list-empty");
    expect(screen.getByText(T("page.memory.memfsOffTitle"))).toBeTruthy();
  });

  it("says the memory store is not initialized when the list reports it", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", listOf([], { memfsEnabled: true, memfsInitialized: false })),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-list-empty");
    expect(screen.getByText(T("page.memory.memfsUninitializedTitle"))).toBeTruthy();
    expect(screen.queryByText(T("page.memory.emptyTitle"))).toBeNull();
  });

  it("draws an empty folder as empty when the store is initialized", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", listOf([], { memfsEnabled: true, memfsInitialized: true })),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-list-empty");
    expect(screen.getByText(T("page.memory.emptyTitle"))).toBeTruthy();
    expect(screen.queryByText(T("page.memory.memfsUninitializedTitle"))).toBeNull();
  });

  it("marks a truncated list as partial and keeps the engine's total", async () => {
    const wire = fakeTransport({
      list: async () =>
        answer(
          "list",
          listOf([entryOf("notes/a.md")], { total: 3, truncated: true, empty: false }),
        ),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-list-partial");
    expect(screen.getAllByTestId("memory-file-row")).toHaveLength(1);
    expect(screen.getByTestId("memory-list-total").textContent).toContain("3");
  });

  it("keeps the engine's own sentence when the folder read is refused", async () => {
    const wire = fakeTransport({
      list: async () => refusal("permission-denied", "memfs is not enabled for this home"),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-list-error");
    expect(screen.getByText(T("page.memory.permissionDenied"))).toBeTruthy();
    expect(screen.getByText("memfs is not enabled for this home")).toBeTruthy();
  });

  it("does not read at all when the pane names no agent", async () => {
    const wire = fakeTransport();

    draw(wire.transport, paneOf({ agentId: null }));

    await screen.findByTestId("memory-no-agent");
    expect(wire.list).not.toHaveBeenCalled();
  });

  it("maps a short assembled list to not-done even when the route said complete", () => {
    const one = entryOf("notes/a.md");

    expect(
      memoryListReadingOf({
        entries: [one],
        total: 3,
        truncated: false,
        memfsEnabled: true,
      })?.done,
    ).toBe(false);

    // A malformed entry cannot be painted, so the list that is left is not the
    // whole folder either.
    expect(
      memoryListReadingOf({
        entries: [one, "not an entry"],
        total: 2,
        truncated: false,
        memfsEnabled: true,
      })?.done,
    ).toBe(false);

    expect(
      memoryListReadingOf({
        entries: [one],
        total: 1,
        truncated: false,
        memfsEnabled: true,
      })?.done,
    ).toBe(true);
  });

  it("decodes memfsInitialized's three states, keeping an unreported flag null", () => {
    const stated = {
      entries: [],
      total: 0,
      truncated: false,
      memfsEnabled: true,
    };

    expect(memoryListReadingOf({ ...stated, memfsInitialized: false })?.memfsInitialized).toBe(
      false,
    );
    expect(memoryListReadingOf({ ...stated, memfsInitialized: true })?.memfsInitialized).toBe(true);
    // A flag the route did not report is not inferred from the empty entries.
    expect(memoryListReadingOf(stated)?.memfsInitialized).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* The link                                                                  */
/* ------------------------------------------------------------------------- */

describe("the memory container's link", () => {
  it("clears the page and relays the reason when the link is down", async () => {
    const wire = fakeTransport();

    draw(
      wire.transport,
      paneOf({ link: { status: "disconnected", reason: "the engine process exited" } }),
    );

    await screen.findByTestId("memory-disconnected");
    expect(screen.getByText("the engine process exited")).toBeTruthy();
    expect(wire.list).not.toHaveBeenCalled();
  });

  it("maps a refusal with no engine sentence to the page's transport failure", () => {
    expect(memoryFailureOf({ code: "timeout", engineText: null })).toEqual({
      kind: "transport",
      message: "",
    });
    expect(memoryFailureKindOf("permission-denied")).toBe("permission-denied");
    expect(memoryFailureKindOf("not-found")).toBe("not-found");
    expect(memoryFailureKindOf("timeout")).toBe("transport");
    expect(memoryFailureKindOf("stale")).toBe("scope-mismatch");
    expect(memoryFailureKindOf("refused")).toBe("engine");
    expect(memoryFailureKindOf("binary-file")).toBe("unsupported");
  });
});

/* ------------------------------------------------------------------------- */
/* Scope                                                                     */
/* ------------------------------------------------------------------------- */

describe("the memory container's scope", () => {
  it("fills unknown pane facts with the page's own sentinels", () => {
    expect(
      memoryScopeOf({
        homeId: null,
        agentId: null,
        generation: null,
        link: { status: "disconnected", reason: null },
      }),
    ).toEqual({ homeId: "", agentId: "", generation: 0 });
  });

  const scopes = [
    {
      name: "home",
      next: paneOf({ homeId: "home-b" }),
      title: "page.memory.clearedHomeTitle" as const,
    },
    {
      name: "agent",
      next: paneOf({ agentId: "agent-b" }),
      title: "page.memory.clearedAgentTitle" as const,
    },
    {
      name: "generation",
      next: paneOf({ generation: 2 }),
      title: "page.memory.clearedConnectionTitle" as const,
    },
  ];

  for (const scenario of scopes) {
    it(`clears the previous ${scenario.name}'s files and names the reason`, async () => {
      const second = deferred<MemoryTransportReply<"list">>();
      let calls = 0;
      const wire = fakeTransport({
        list: async () => {
          calls += 1;

          return calls === 1 ? answer("list", listOf([entryOf("notes/old.md")])) : second.promise;
        },
      });

      const view = draw(wire.transport);

      await screen.findByTestId("memory-list");
      view.rerender(<MemoryPageContainer transport={wire.transport} pane={scenario.next} t={T} />);

      await screen.findByTestId("memory-cleared");
      expect(screen.getByText(T(scenario.title))).toBeTruthy();
      expect(screen.queryByText("notes/old.md")).toBeNull();

      await act(async () => {
        second.resolve(answer("list", listOf([entryOf("notes/new.md")])));
        await second.promise;
      });

      await screen.findByText("notes/new.md");
      expect(screen.queryByTestId("memory-cleared")).toBeNull();
    });
  }

  it("drops an answer that belongs to the scope the pane has left", async () => {
    const first = deferred<MemoryTransportReply<"list">>();
    const second = deferred<MemoryTransportReply<"list">>();
    let calls = 0;
    const wire = fakeTransport({
      list: async () => {
        calls += 1;

        return calls === 1 ? first.promise : second.promise;
      },
    });

    const view = draw(wire.transport);

    view.rerender(
      <MemoryPageContainer transport={wire.transport} pane={paneOf({ homeId: "home-b" })} t={T} />,
    );

    await act(async () => {
      second.resolve(answer("list", listOf([entryOf("notes/b.md")])));
      await second.promise;
    });
    await screen.findByText("notes/b.md");

    await act(async () => {
      first.resolve(answer("list", listOf([entryOf("notes/a.md")])));
      await first.promise;
    });

    expect(screen.queryByText("notes/a.md")).toBeNull();
    expect(screen.getByText("notes/b.md")).toBeTruthy();
  });
});

/* ------------------------------------------------------------------------- */
/* Files and history                                                         */
/* ------------------------------------------------------------------------- */

describe("the memory container's file read", () => {
  it("reads the file the reader selected and maps its history", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const wire = fakeTransport({
      list: async () => answer("list", listOf([entryOf("notes/today.md")])),
      read: async () => answer("read", fileOf("notes/today.md", "# Today")),
      history: async () =>
        answer("history", historyOf("notes/today.md", [commitOf(sha, "remember the milk")])),
    });

    draw(wire.transport);

    await userEvent.click(await screen.findByTestId("memory-file-row"));
    expect(wire.read).toHaveBeenCalledWith({ path: "notes/today.md" });
    expect(wire.history).toHaveBeenCalledWith({ file_path: "notes/today.md" });

    await screen.findByTestId("memory-file-editor");
    expect(screen.getByTestId<HTMLTextAreaElement>("memory-file-editor").value).toBe("# Today");
    await screen.findByTestId("memory-history-list");
    expect(screen.getByText(sha.slice(0, 8))).toBeTruthy();
    expect(screen.getByText("remember the milk")).toBeTruthy();
  });

  it("carries the route's history truncation into the page injection", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const wire = fakeTransport({
      list: async () => answer("list", listOf([entryOf("notes/today.md")])),
      read: async () => answer("read", fileOf("notes/today.md", "text")),
      history: async () =>
        answer("history", historyOf("notes/today.md", [commitOf(sha, "one")], true)),
    });
    const hook = renderHook<MemoryPageController, unknown>(() =>
      useMemoryPageController({ transport: wire.transport, pane: paneOf(), t: T }),
    );

    await waitFor(() => expect(wire.list).toHaveBeenCalledTimes(1));

    act(() => {
      hook.result.current.injection.actions?.openFile?.("notes/today.md");
    });

    await waitFor(() => expect(hook.result.current.injection.readings.history.kind).toBe("ready"));

    const history = hook.result.current.injection.readings.history;

    expect(history.kind === "ready" ? history.truncated : null).toBe(true);
    expect(wire.history).toHaveBeenCalledTimes(1);
  });

  it("draws the history notice the route's truncation reaches", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const wire = fakeTransport({
      list: async () => answer("list", listOf([entryOf("notes/today.md")])),
      read: async () => answer("read", fileOf("notes/today.md", "text")),
      history: async () =>
        answer("history", historyOf("notes/today.md", [commitOf(sha, "one")], true)),
    });

    draw(wire.transport);

    await userEvent.click(await screen.findByTestId("memory-file-row"));

    const notice = await screen.findByTestId("memory-history-truncated");

    expect(notice.textContent).toContain(T("page.memory.historyTruncatedTitle"));
    expect(notice.textContent).toContain(T("page.memory.historyTruncatedBody"));
    // The rows the notice describes are drawn unchanged beside it.
    expect(screen.getByTestId("memory-history-list").textContent).toContain(sha.slice(0, 8));
  });

  it("does not invent a history truncation the route did not state", () => {
    expect(
      memoryHistoryReadingOf(historyOf("notes/today.md", [commitOf("a".repeat(40), "one")])),
    ).toMatchObject({ truncated: false });

    expect(
      memoryHistoryReadingOf({ filePath: "notes/today.md", commits: [], empty: true }),
    ).toBeNull();
  });

  it("draws a file with no commits as an empty history, not a failure", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", listOf([entryOf("notes/today.md")])),
      read: async () => answer("read", fileOf("notes/today.md", "text")),
      history: async () => answer("history", historyOf("notes/today.md")),
    });

    draw(wire.transport);

    await userEvent.click(await screen.findByTestId("memory-file-row"));
    await screen.findByTestId("memory-history-empty");
    expect(wire.history).toHaveBeenCalledTimes(1);
  });

  it("shows a base64 body as bytes rather than as text", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", listOf([entryOf("images/photo.png")])),
      read: async () => answer("read", fileOf("images/photo.png", "aGVsbG8=", "base64")),
    });

    draw(wire.transport);

    await userEvent.click(await screen.findByTestId("memory-file-row"));

    await screen.findByTestId("memory-file-binary");
    expect(screen.queryByText("aGVsbG8=")).toBeNull();
    expect(screen.queryByTestId("memory-file-editor")).toBeNull();
  });

  it("keeps the engine's sentence when the file read is refused", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", listOf([entryOf("notes/today.md")])),
      read: async () => refusal("permission-denied", "notes is not readable"),
    });

    draw(wire.transport);

    await userEvent.click(await screen.findByTestId("memory-file-row"));

    await screen.findByTestId("memory-file-error");
    expect(screen.getByText("notes is not readable")).toBeTruthy();
  });

  it("does not infer truncation from a byte count", () => {
    expect(memoryFileContentOf(fileOf("notes/today.md", "hello"))?.truncated).toBe(false);
    expect(memoryFileContentOf(fileOf("notes/today.md", "hello"))?.sizeBytes).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* Writing and deleting                                                      */
/* ------------------------------------------------------------------------- */

describe("the memory container's write", () => {
  it("sends nothing until the reader confirms, then reads the file back", async () => {
    let content = "hello";
    let reads = 0;
    const wire = fakeTransport({
      list: async () => answer("list", listOf([entryOf("notes/today.md")])),
      read: async () => {
        reads += 1;

        return answer("read", fileOf("notes/today.md", content));
      },
      write: async (request) => {
        content = request.content;

        return answer("write", {
          path: request.path,
          committed: true,
          commitSha: "0123456789abcdef",
        });
      },
    });

    draw(wire.transport);

    await userEvent.click(await screen.findByTestId("memory-file-row"));
    const editor = await screen.findByTestId<HTMLTextAreaElement>("memory-file-editor");

    await userEvent.clear(editor);
    await userEvent.type(editor, "hello world");
    expect(wire.write).not.toHaveBeenCalled();

    // The first click only arms the in-place confirmation; nothing is sent.
    await userEvent.click(screen.getByTestId("memory-save"));
    expect(wire.write).not.toHaveBeenCalled();
    expect(screen.getByTestId("memory-confirm-write")).toBeTruthy();

    await userEvent.click(screen.getByTestId("memory-confirm-action"));

    await waitFor(() => expect(wire.write).toHaveBeenCalledTimes(1));
    expect(wire.write.mock.calls[0]?.[0]).toEqual({
      path: "notes/today.md",
      content: "hello world",
      confirm: true,
    });

    await waitFor(() =>
      expect(screen.getByTestId<HTMLTextAreaElement>("memory-file-editor").value).toBe(
        "hello world",
      ),
    );
    expect(reads).toBe(2);
  });

  it("keeps the engine's sentence when a write is refused", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", listOf([entryOf("notes/today.md")])),
      read: async () => answer("read", fileOf("notes/today.md", "hello")),
      write: async () => refusal("permission-denied", "the memory store is read-only here"),
    });

    draw(wire.transport);

    await userEvent.click(await screen.findByTestId("memory-file-row"));
    const editor = await screen.findByTestId<HTMLTextAreaElement>("memory-file-editor");
    await userEvent.clear(editor);
    await userEvent.type(editor, "hello again");
    await userEvent.click(screen.getByTestId("memory-save"));
    await userEvent.click(screen.getByTestId("memory-confirm-action"));

    await screen.findByTestId("memory-notice-error");
    expect(screen.getByText("the memory store is read-only here")).toBeTruthy();
  });
});

describe("the memory container's delete", () => {
  it("sends nothing until the reader confirms, then re-lists the folder", async () => {
    let lists = 0;
    const wire = fakeTransport({
      list: async () => {
        lists += 1;

        return lists === 1
          ? answer("list", listOf([entryOf("notes/today.md")]))
          : answer("list", listOf([]));
      },
      read: async () => answer("read", fileOf("notes/today.md", "hello")),
    });

    draw(wire.transport);

    await userEvent.click(await screen.findByTestId("memory-file-row"));
    await screen.findByTestId("memory-file-editor");

    await userEvent.click(screen.getByTestId("memory-delete"));
    expect(wire.delete).not.toHaveBeenCalled();
    expect(screen.getByTestId("memory-confirm-delete")).toBeTruthy();

    await userEvent.click(screen.getByTestId("memory-confirm-action"));

    await waitFor(() => expect(wire.delete).toHaveBeenCalledTimes(1));
    expect(wire.delete.mock.calls[0]?.[0]).toEqual({
      path: "notes/today.md",
      confirm: true,
    });
    await screen.findByTestId("memory-list-empty");
    expect(lists).toBe(2);
  });

  it("keeps the engine's sentence when a delete is refused", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", listOf([entryOf("notes/today.md")])),
      read: async () => answer("read", fileOf("notes/today.md", "hello")),
      delete: async () => refusal("permission-denied", "deleting this file is not permitted"),
    });

    draw(wire.transport);

    await userEvent.click(await screen.findByTestId("memory-file-row"));
    await screen.findByTestId("memory-file-editor");
    await userEvent.click(screen.getByTestId("memory-delete"));
    await userEvent.click(screen.getByTestId("memory-confirm-action"));

    await screen.findByTestId("memory-notice-error");
    expect(screen.getByText("deleting this file is not permitted")).toBeTruthy();
  });
});

/* ------------------------------------------------------------------------- */
/* The ref read                                                              */
/* ------------------------------------------------------------------------- */

describe("the memory container's ref read", () => {
  /**
   * Mount the controller.
   *
   * @param wire the fake transport
   * @returns the hook result
   */
  function mountController(wire: FakeTransport) {
    return renderHook<MemoryPageController, unknown>(() =>
      useMemoryPageController({ transport: wire.transport, pane: paneOf(), t: T }),
    );
  }

  it("reads one file at one revision through the injected transport", async () => {
    const wire = fakeTransport();
    const hook = mountController(wire);
    let outcome: Awaited<ReturnType<MemoryPageController["readFileAtRef"]>> | undefined;

    await act(async () => {
      outcome = await hook.result.current.readFileAtRef({ path: "notes/today.md", ref: "HEAD~1" });
    });

    expect(wire.fileAtRef).toHaveBeenCalledWith({ path: "notes/today.md", ref: "HEAD~1" });
    expect(outcome).toEqual({
      ok: true,
      file: { path: "notes/today.md", ref: "HEAD~1", content: "older" },
    });
  });

  it("keeps the engine's sentence when the ref read is refused", async () => {
    const wire = fakeTransport();
    wire.fileAtRef.mockResolvedValueOnce(refusal("not-found", "the object does not exist"));
    const hook = mountController(wire);
    let outcome: Awaited<ReturnType<MemoryPageController["readFileAtRef"]>> | undefined;

    await act(async () => {
      outcome = await hook.result.current.readFileAtRef({ path: "notes/gone.md", ref: "HEAD~2" });
    });

    expect(outcome).toEqual({
      ok: false,
      failure: { kind: "not-found", message: "the object does not exist" },
    });
  });
});
