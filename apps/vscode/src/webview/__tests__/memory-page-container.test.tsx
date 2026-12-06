// @vitest-environment jsdom
/**
 * The memory page's panel half, from a host statement to the state the body
 * draws.
 *
 * What these cases pin that the body's own suite cannot: the body is handed one
 * injection and draws it, so it can prove nothing about who produced it. The
 * container below is the producer, and the claims about it are the ones a
 * screenshot cannot show:
 *
 * - a page with no confirmed binding draws its own missing-binding surface and
 *   posts no read at all;
 * - a stated scope is read immediately, and the answer is applied under the
 *   request id it answers;
 * - an answer for a scope this document has left is dropped, so one Agent's
 *   folder cannot be painted under another Agent's name;
 * - a failed read draws the host's sentence rather than an empty folder;
 * - selecting a file asks for its body and its history, and both are drawn;
 * - the definition the panel registers mounts the container on the panel's own
 *   channel, which is the path every real document takes.
 *
 * The channel is a recorder in most cases, the same way the panel's other suites
 * stand one in: nothing here posts to an editor, and the one case that exercises
 * the real channel installs the same page handle the editor provides.
 */

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import {
  LocaleProvider,
  memoryPage,
  createTranslator,
  type PageProps,
  type MemoryScope,
} from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import {
  MEMORY_LIFECYCLE_CAPABILITIES_KIND,
  MEMORY_LIFECYCLE_MESSAGE_KIND,
} from "../memory-lifecycle-channel.js";
import {
  MemoryPageContainer,
  readMemoryPageMessage,
  withMemoryPageContainer,
  type MemoryPageRequestMessage,
  type MemoryPagePort,
} from "../memory-page-container.js";

/** The translator every case asserts through, so copy is read from the catalogue. */
const t = createTranslator("en");

/** The scope the host confirms in the ordinary case. */
const SCOPE: MemoryScope = { homeId: "", agentId: "agent-a", generation: 0 };

/** One channel whose sends are recorded and whose answers the case delivers. */
interface RecordingPort {
  readonly port: MemoryPagePort;
  /** Every message this document posted, in order. */
  readonly posted: MemoryPageRequestMessage[];
  /** Deliver one host message into the document. */
  deliver(message: unknown): void;
}

/**
 * Build one recording channel.
 *
 * @returns the channel and the two halves a case uses
 */
function recordingPort(): RecordingPort {
  const posted: MemoryPageRequestMessage[] = [];
  const listeners = new Set<(message: unknown) => void>();

  return {
    posted,
    port: {
      post(message: MemoryPageRequestMessage): void {
        posted.push(message);
      },
      subscribe(next: (message: unknown) => void): () => void {
        listeners.add(next);

        return () => {
          listeners.delete(next);
        };
      },
    },
    deliver(message: unknown): void {
      // The container's own read subscription and the lifecycle channel's share
      // the document's channel: every listener hears each host message.
      for (const listener of [...listeners]) listener(message);
    },
  };
}

/** One list row the host could send. */
function row(path: string): unknown {
  return { path, isSystem: false, description: null, sizeBytes: 12, kind: "markdown" };
}

/** One graph the host could send beside a listing. */
function graphOf(
  nodes: readonly string[],
  links: readonly (readonly [string, string])[] = [],
  overrides: Record<string, unknown> = {},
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
 * One finished listing the host could send.
 *
 * @param requestId the request this answers
 * @param paths the folder's paths
 * @param overrides fields of the frame this case changes
 * @param readingOverrides fields of the reading this case changes
 * @returns the frame
 */
function listAnswer(
  requestId: string,
  paths: readonly string[],
  overrides = {},
  readingOverrides: Record<string, unknown> = {},
): unknown {
  return {
    kind: "memory.page.list",
    requestId,
    scope: SCOPE,
    reading: {
      entries: paths.map(row),
      done: true,
      total: paths.length,
      memfsEnabled: true,
      memfsInitialized: true,
      ...readingOverrides,
    },
    ...overrides,
  };
}

/** The latest request this document posted for one action, or a failure when it posted none. */
function postedFor(channel: RecordingPort, action: MemoryPageRequestMessage["action"]): string {
  const found = [...channel.posted].reverse().find((message) => message.action === action);

  if (found === undefined) throw new Error(`no ${action} request was posted`);

  return found.requestId;
}

describe("the memory page with no confirmed binding", () => {
  it("draws its own missing-binding surface and posts nothing", async () => {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({
        kind: "memory.page.binding",
        scope: null,
        reason: "This memory page has no confirmed conversation, so nothing was read.",
      });
    });

    expect(screen.getByTestId("memory-disconnected")).toBeDefined();
    expect(
      screen.getByText("This memory page has no confirmed conversation, so nothing was read."),
    ).toBeDefined();

    // Zero reads: a read sent without a scope would be a read of memory nobody
    // named, and the page has its own surface for saying so.
    expect(channel.posted).toHaveLength(0);
  });

  it("draws the surface before the host has said anything", () => {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    // The first paint is not an empty folder: the page does not know which
    // memory it may read yet, and says exactly that.
    expect(screen.getByTestId("memory-disconnected")).toBeDefined();
    expect(channel.posted).toHaveLength(0);
  });
});

describe("the memory page with a confirmed scope", () => {
  it("reads the folder at once and draws the listing the host answered with", () => {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    expect(channel.posted).toHaveLength(1);
    expect(channel.posted[0]).toEqual({
      kind: "memory.page.request",
      requestId: "list-1",
      action: "list",
    });

    act(() => {
      channel.deliver(listAnswer("list-1", ["notes.md"]));
    });

    expect(screen.getByTestId("memory-file-row").getAttribute("data-path")).toBe("notes.md");
    expect(screen.getByTestId("memory-scope").textContent).toContain("agent-a");
    expect(screen.queryByTestId("memory-disconnected")).toBeNull();
  });

  it("draws the graph the host shaped, from the same answer as the folder", () => {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    act(() => {
      channel.deliver(
        listAnswer(
          "list-1",
          ["today.md", "plan.md"],
          {},
          {
            graph: graphOf(["today.md", "plan.md"], [["today.md", "plan.md"]]),
          },
        ),
      );
    });

    const drawing = screen.getByTestId("memory-graph-drawing");

    expect(drawing.getAttribute("data-nodes")).toBe("2");
    expect(drawing.getAttribute("data-links")).toBe("1");
  });

  it("says the graph could not be read when the frame states no links", () => {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    act(() => {
      channel.deliver(listAnswer("list-1", ["notes.md"]));
    });

    expect(screen.getByTestId("memory-graph-unreadable")).toBeDefined();
    expect(screen.queryByTestId("memory-graph-no-links")).toBeNull();
  });

  it("says files link to nothing when the frame stated empty links", () => {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    act(() => {
      channel.deliver(listAnswer("list-1", ["notes.md"], {}, { graph: graphOf(["notes.md"]) }));
    });

    expect(screen.getByTestId("memory-graph-no-links")).toBeDefined();
    expect(screen.queryByTestId("memory-graph-unreadable")).toBeNull();
  });

  it("states the same scope twice without re-reading", () => {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    act(() => {
      // The host repeats the statement whenever the document announces itself;
      // a reload is not a new scope, and a second read would throw away what the
      // panel already shows.
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    expect(channel.posted).toHaveLength(1);
  });

  it("keeps a read in flight across a repeated scope statement", () => {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    act(() => {
      // A panel that was hidden and shown again announces itself, and the host
      // repeats the statement. The read the reader is waiting for is still the
      // read that answers this scope.
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    act(() => {
      channel.deliver(listAnswer("list-1", ["notes.md"]));
    });

    expect(screen.getByTestId("memory-file-row").getAttribute("data-path")).toBe("notes.md");
    expect(channel.posted).toHaveLength(1);
  });

  it("drops an answer for a scope the page has left", () => {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    const first = postedFor(channel, "list");

    act(() => {
      // The panel's conversation was replaced: another Agent, another folder.
      channel.deliver({
        kind: "memory.page.binding",
        scope: { homeId: "", agentId: "agent-b", generation: 0 },
      });
    });

    const second = postedFor(channel, "list");

    expect(second).not.toBe(first);
    expect(screen.getByTestId("memory-list-loading")).toBeDefined();

    act(() => {
      channel.deliver(listAnswer(first, ["stale.md"]));
    });

    expect(screen.queryByText("stale.md")).toBeNull();
    expect(screen.getByTestId("memory-list-loading")).toBeDefined();

    act(() => {
      channel.deliver(
        listAnswer(second, ["fresh.md"], {
          scope: { homeId: "", agentId: "agent-b", generation: 0 },
        }),
      );
    });

    expect(screen.getByText("fresh.md")).toBeDefined();
    expect(screen.queryByText("stale.md")).toBeNull();
  });

  it("draws the host's sentence for a failed read instead of an empty folder", () => {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    act(() => {
      channel.deliver({
        kind: "memory.page.failed",
        requestId: postedFor(channel, "list"),
        scope: SCOPE,
        failure: {
          kind: "permission-denied",
          message: "EACCES: the memory store refused the read",
        },
      });
    });

    expect(screen.getByTestId("memory-list-error")).toBeDefined();
    expect(screen.getByText("EACCES: the memory store refused the read")).toBeDefined();
    // A failed read is not a folder with nothing in it.
    expect(screen.queryByTestId("memory-list-empty")).toBeNull();
  });

  it("reads the selected file and its history under one selection", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    act(() => {
      channel.deliver(listAnswer("list-1", ["notes.md"]));
    });

    await user.click(screen.getByTestId("memory-file-row"));

    const fileId = postedFor(channel, "file");
    const historyId = postedFor(channel, "history");

    expect(channel.posted).toContainEqual({
      kind: "memory.page.request",
      requestId: fileId,
      action: "file",
      path: "notes.md",
    });
    expect(channel.posted).toContainEqual({
      kind: "memory.page.request",
      requestId: historyId,
      action: "history",
      path: "notes.md",
    });

    act(() => {
      channel.deliver({
        kind: "memory.page.file",
        requestId: fileId,
        scope: SCOPE,
        path: "notes.md",
        file: {
          path: "notes.md",
          content: "the note body",
          encoding: "utf8",
          truncated: false,
          sizeBytes: null,
          returnedChars: null,
        },
      });
    });

    act(() => {
      channel.deliver({
        kind: "memory.page.history",
        requestId: historyId,
        scope: SCOPE,
        path: "notes.md",
        commits: [
          {
            sha: "0123456789abcdef",
            message: "write the note",
            timestamp: "2026-01-02T03:04:05.000Z",
            authorName: "A Reader",
          },
        ],
        truncated: false,
      });
    });

    expect(screen.getByTestId("memory-file-content").textContent).toBe("the note body");
    expect(screen.getByTestId("memory-history-list").textContent).toContain("write the note");
  });

  it("re-reads the folder when the reader asks", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    act(() => {
      channel.deliver(listAnswer("list-1", ["notes.md"]));
    });

    await user.click(screen.getByTestId("memory-refresh"));

    expect(channel.posted).toHaveLength(2);
    expect(channel.posted[1]).toMatchObject({ action: "list" });
  });
});

describe("the frames this document reads", () => {
  it("refuses a binding statement with an unreadable scope", () => {
    expect(
      readMemoryPageMessage({ kind: "memory.page.binding", scope: { agentId: "agent-a" } }),
    ).toBeNull();
    expect(
      readMemoryPageMessage({
        kind: "memory.page.binding",
        scope: { homeId: "", agentId: "a", generation: 1.5 },
      }),
    ).toBeNull();
  });

  it("refuses an answer whose reading is not the shape the body draws", () => {
    expect(
      readMemoryPageMessage({
        kind: "memory.page.list",
        requestId: "list-1",
        scope: SCOPE,
        reading: { entries: [{ path: "notes.md" }], done: true, total: 1 },
      }),
    ).toBeNull();

    expect(
      readMemoryPageMessage({
        kind: "memory.page.failed",
        requestId: "list-1",
        scope: SCOPE,
        failure: { kind: "not-a-kind", message: "x" },
      }),
    ).toBeNull();
  });
});

describe("the registered page", () => {
  afterEach(() => {
    resetWebviewApi();
    Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  });

  it("mounts the container on the panel's own channel and applies a host answer", () => {
    const posted: MemoryPageRequestMessage[] = [];

    // The handle the editor provides: one `acquireVsCodeApi`, one postMessage.
    Reflect.set(globalThis, "acquireVsCodeApi", () => ({
      postMessage(message: unknown): void {
        posted.push(message as MemoryPageRequestMessage);
      },
    }));
    resetWebviewApi();

    const Page = withMemoryPageContainer(memoryPage).component;
    const props: PageProps = {
      instanceId: "memory-1",
      params: {},
      active: true,
      visible: true,
      setTitle: () => undefined,
      setBadge: () => undefined,
      openPage: () => "opened",
      close: () => undefined,
    };

    render(
      <LocaleProvider locale="en">
        <Page {...props} />
      </LocaleProvider>,
    );

    // The shared body is mounted, and with no scope stated it draws its own
    // missing-binding surface rather than an empty folder.
    expect(screen.getByTestId("memory-disconnected")).toBeDefined();
    expect(posted).toHaveLength(0);

    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", { data: { kind: "memory.page.binding", scope: SCOPE } }),
      );
    });

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: "memory.page.request", action: "list" });

    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: listAnswer(posted[0]?.requestId ?? "", ["notes.md"]),
        }),
      );
    });

    expect(screen.getByTestId("memory-file-row").getAttribute("data-path")).toBe("notes.md");
  });
});

/** One posted lifecycle request, which the recording port keeps beside reads. */
function lifecyclePost(
  channel: RecordingPort,
  action: string,
): Record<string, unknown> | undefined {
  return channel.posted.find(
    (message) => (message as unknown as Record<string, unknown>)["action"] === action,
  ) as Record<string, unknown> | undefined;
}

describe("the reset control the host mounts", () => {
  /** The plan a host reads for the reset confirmation. */
  const PLAN = {
    agentId: "agent-a",
    repoPresent: true,
    files: 2,
    storeEnabled: true,
    backupRoot: "C:/storage/memory-backups",
  };

  /** One plan answer for the request the document posted. */
  function planAnswer(requestId: string): unknown {
    return {
      kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
      requestId,
      scope: SCOPE,
      action: "plan-reset",
      outcome: { kind: "reset-plan", plan: PLAN },
    };
  }

  /** One reset answer. */
  function resetAnswer(requestId: string): unknown {
    return {
      kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
      requestId,
      scope: SCOPE,
      action: "reset",
      outcome: {
        kind: "reset",
        memoryDirectory: "C:/home/agent-a/memory",
        backupPath: "C:/storage/memory-backups/agent-a/20261205T214456123",
        filesRemoved: 2,
        initialized: true,
        engineBackupPath: null,
        filesCopied: 2,
      },
    };
  }

  /** Render the container with a scope, a listing and the optional verbs. */
  function mount(reset: boolean): RecordingPort {
    const channel = recordingPort();

    render(<MemoryPageContainer t={t} port={channel.port} />);

    act(() => {
      channel.deliver({ kind: "memory.page.binding", scope: SCOPE });
    });

    act(() => {
      channel.deliver(listAnswer("list-1", ["notes.md"]));
    });

    act(() => {
      channel.deliver({ kind: MEMORY_LIFECYCLE_CAPABILITIES_KIND, reset });
    });

    return channel;
  }

  it("draws no reset when the host announced none", () => {
    mount(false);

    expect(screen.queryByTestId("memory-lifecycle-reset")).toBeNull();
  });

  it("names the agent, the impact and the backup strategy before it confirms", async () => {
    const user = userEvent.setup();
    const channel = mount(true);

    await user.click(screen.getByTestId("memory-lifecycle-reset"));

    const planRequest = lifecyclePost(channel, "plan-reset");

    expect(planRequest).toBeDefined();

    await act(async () => {
      channel.deliver(planAnswer(String(planRequest?.["requestId"])));
    });

    const confirm = screen.getByTestId("memory-lifecycle-confirm-reset");
    const plan = screen.getByTestId("memory-lifecycle-plan");

    // The agent, what it replaces and where the copy goes are the host's facts.
    expect(plan.textContent).toContain("agent-a");
    expect(plan.textContent).toContain("C:/storage/memory-backups");
    expect(confirm.textContent).toContain("agent's memory store");
    expect(confirm.textContent).toContain("backup location");
  });

  it("sends nothing when the confirmation is cancelled", async () => {
    const user = userEvent.setup();
    const channel = mount(true);

    await user.click(screen.getByTestId("memory-lifecycle-reset"));

    await act(async () => {
      channel.deliver(planAnswer(String(lifecyclePost(channel, "plan-reset")?.["requestId"])));
    });

    await user.click(screen.getByTestId("memory-lifecycle-confirm-keep"));

    // Cancelling is the reader changing their mind, not a request.
    expect(lifecyclePost(channel, "reset")).toBeUndefined();
    expect(screen.queryByTestId("memory-lifecycle-confirm-reset")).toBeNull();
  });

  it("sends the confirmed plan once the reader confirms", async () => {
    const user = userEvent.setup();
    const channel = mount(true);

    await user.click(screen.getByTestId("memory-lifecycle-reset"));

    await act(async () => {
      channel.deliver(planAnswer(String(lifecyclePost(channel, "plan-reset")?.["requestId"])));
    });

    await user.click(screen.getByTestId("memory-lifecycle-confirm-action"));

    const resetRequest = lifecyclePost(channel, "reset");

    expect(resetRequest).toMatchObject({ kind: MEMORY_LIFECYCLE_MESSAGE_KIND, plan: PLAN });

    await act(async () => {
      channel.deliver(resetAnswer(String(resetRequest?.["requestId"])));
    });

    expect(screen.getByTestId("memory-lifecycle-backup-path").textContent).toContain(
      "C:/storage/memory-backups/agent-a/20261205T214456123",
    );
  });
});
