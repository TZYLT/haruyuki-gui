/**
 * The memory page's host half as this shell composes it.
 *
 * The cases below pin what this module adds to the shared memory action: where
 * the agent comes from, what the page is told when there is no confirmed pair,
 * what an engine answer becomes on the page, and that the direction is built and
 * released by the page's own link. A test that drove only the action could pass
 * while the panel never supplied it a binding, and a test that mocked the action
 * could pass while the command call named the wrong capability.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import type { PanelLink } from "../panel.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import { createMemoryPageLink, type MemoryPageLink } from "../memory-page-link.js";

/** The pair every case runs as, when the host has confirmed one. */
const PAIR = { agentId: "agent-a", conversationId: "default" };

/** The scope every answer of that pair is stamped with. */
const SCOPE = { homeId: "", agentId: PAIR.agentId, generation: 0 };

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One list answer the engine could write: one markdown file, finished. */
function listAnswer(overrides: Record<string, unknown> = {}): unknown {
  return {
    success: true,
    entries: [
      {
        relative_path: "notes.md",
        is_system: false,
        description: null,
        content: "the body the reader will not see here",
        size: 12,
        kind: "markdown",
      },
    ],
    done: true,
    total: 1,
    memfs_enabled: true,
    memfs_initialized: true,
    ...overrides,
  };
}

/** One file answer the engine could write. */
function fileAnswer(overrides: Record<string, unknown> = {}): unknown {
  return { success: true, path: "notes.md", content: "the note", encoding: "utf8", ...overrides };
}

/** One history answer the engine could write. */
function historyAnswer(overrides: Record<string, unknown> = {}): unknown {
  return {
    success: true,
    file_path: "notes.md",
    commits: [
      {
        sha: "0123456789abcdef",
        message: "write the note",
        timestamp: "2026-01-02T03:04:05.000Z",
        author_name: "A Reader",
      },
    ],
    ...overrides,
  };
}

/** One read request as the panel posts it. */
function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: "memory.page.request", requestId: "read-1", action: "list", ...overrides };
}

/** The harness one unit case drives. */
interface Harness {
  readonly link: MemoryPageLink;
  readonly posted: Record<string, unknown>[];
  readonly invoke: ReturnType<typeof vi.fn>;
  readonly calls: CommandCall[];
  readonly log: ReturnType<typeof vi.fn>;
  /** Replace the binding the link reads on the next read. */
  bind(pair: typeof PAIR | null): void;
  /** Settle on a pair the way the conversation feed announces one. */
  settle(pair: typeof PAIR | null): void;
}

/**
 * Build one link over recording ports.
 *
 * @param options the reply to answer commands with
 * @returns the link and everything it was handed
 */
function harness(options: { readonly reply?: (call: CommandCall) => CommandReply } = {}): Harness {
  const posted: Record<string, unknown>[] = [];
  const calls: CommandCall[] = [];
  const watchers = new Set<() => void>();
  let pair: typeof PAIR | null = PAIR;

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return options.reply?.(call) ?? answered(listAnswer());
  });

  const log = vi.fn();

  const link = createMemoryPageLink({
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    invoke,
    binding: () => pair,
    onBindingChange: (listener) => {
      watchers.add(listener);

      return () => {
        watchers.delete(listener);
      };
    },
    log,
  });

  return {
    link,
    posted,
    invoke,
    calls,
    log,
    bind(next): void {
      pair = next;
    },
    settle(next): void {
      pair = next;

      for (const watcher of [...watchers]) watcher();
    },
  };
}

describe("the memory page's engine port", () => {
  it("reads the folder for the agent the host confirmed", async () => {
    const test = harness();

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The scope is the host's, never the frame's: the request named no agent.
    // The references are asked for, because the graph is derived from this same
    // answer and the engine omits the field entirely unless it is asked.
    expect(test.calls[0]).toEqual({
      capability: "memory.list",
      body: { agent_id: PAIR.agentId, include_references: true },
      runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
    });

    // The reading is the page's shape: the entry's body is dropped and the byte
    // count keeps the engine's own number.
    expect(test.posted[0]).toEqual({
      kind: "memory.page.list",
      requestId: "read-1",
      scope: SCOPE,
      reading: {
        entries: [
          { path: "notes.md", isSystem: false, description: null, sizeBytes: 12, kind: "markdown" },
        ],
        done: true,
        total: 1,
        memfsEnabled: true,
        memfsInitialized: true,
        // This answer states no entry's links, so the graph is unreadable. It is
        // not an empty graph: "no links stated" and "no links" are two facts.
        graph: { kind: "unreadable" },
      },
    });
  });

  it("shapes the graph from the references the answer resolved", async () => {
    const test = harness({
      reply: () =>
        answered(
          listAnswer({
            entries: [
              {
                relative_path: "today.md",
                is_system: false,
                description: null,
                content: "",
                size: 12,
                kind: "markdown",
                references: ["plan.md", "gone.md"],
              },
              {
                relative_path: "plan.md",
                is_system: false,
                description: null,
                content: "",
                size: 9,
                kind: "markdown",
                references: [],
              },
            ],
            total: 2,
          }),
        ),
    });

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    const reading = test.posted[0]?.["reading"] as Record<string, unknown>;
    const graph = reading["graph"] as { kind: string; graph: Record<string, unknown> };

    expect(graph.kind).toBe("graph");
    // The target the listing states is a node and an edge; the target it does
    // not state is noted as missing and is never drawn as a fifth file.
    expect(graph.graph["links"]).toEqual([{ from: "today.md", to: "plan.md" }]);
    expect(graph.graph["missing"]).toEqual([{ path: "gone.md", from: "today.md" }]);
    expect(graph.graph["partial"]).toBe(true);
    expect((graph.graph["nodes"] as readonly { path: string }[]).map((node) => node.path)).toEqual([
      "today.md",
      "plan.md",
    ]);
  });

  it("marks a listing the engine had not finished as partial", async () => {
    const test = harness({
      reply: () => answered(listAnswer({ done: false, total: 3 })),
    });

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // One chunk of three is not the folder, and the page draws its partial
    // notice from this flag rather than a count it assumed was whole.
    expect(test.posted[0]?.["reading"]).toMatchObject({ done: false, total: 3 });
  });

  it("reads one file and its history under the path the reader selected", async () => {
    const test = harness({
      reply: (call) =>
        answered(call.capability === "memory.readFile" ? fileAnswer() : historyAnswer()),
    });

    test.link.receive(request({ action: "file", requestId: "read-2", path: "notes.md" }));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    test.link.receive(request({ action: "history", requestId: "read-3", path: "notes.md" }));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(2);
    });

    expect(test.calls[0]).toMatchObject({
      capability: "memory.readFile",
      body: { agent_id: PAIR.agentId, path: "notes.md" },
    });
    expect(test.calls[1]).toMatchObject({
      capability: "memory.history",
      body: { agent_id: PAIR.agentId, file_path: "notes.md" },
    });

    expect(test.posted[0]).toMatchObject({
      kind: "memory.page.file",
      requestId: "read-2",
      path: "notes.md",
      file: {
        path: "notes.md",
        content: "the note",
        encoding: "utf8",
        truncated: false,
        sizeBytes: null,
        returnedChars: null,
      },
    });
    expect(test.posted[1]).toEqual({
      kind: "memory.page.history",
      requestId: "read-3",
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

  it("relays the engine's own refusal sentence", async () => {
    const test = harness({
      reply: () =>
        answered({ success: false, error: "ENOENT: notes.md does not exist in the memory store" }),
    });

    test.link.receive(request({ action: "file", path: "notes.md" }));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The command was sent, the engine said no, and the sentence the reader sees
    // is the engine's own -- classified into the page's kinds, never parsed for
    // anything else.
    expect(test.invoke).toHaveBeenCalledTimes(1);
    expect(test.posted[0]).toEqual({
      kind: "memory.page.failed",
      requestId: "read-1",
      scope: SCOPE,
      failure: {
        kind: "not-found",
        message: "ENOENT: notes.md does not exist in the memory store",
      },
    });
  });

  it("refuses a path that escapes the memory root without sending it", async () => {
    const test = harness();

    test.link.receive(request({ action: "file", path: "../outside.md" }));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The shared action validates the path before it builds a body, so this is
    // the one failure with no command behind it and no round trip spent on it.
    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted[0]).toMatchObject({
      kind: "memory.page.failed",
      failure: { kind: "engine" },
    });
    expect(String((test.posted[0]?.["failure"] as { message?: unknown }).message)).toContain(
      "memory root",
    );
  });

  it("turns a dead command channel into a transport failure", async () => {
    const test = harness({
      reply: () => ({
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        detail: "no child is running",
      }),
    });

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The command layer's sentence is the one the reader is shown; the code is
    // classified onto the page's vocabulary rather than passed through.
    expect(test.posted[0]).toMatchObject({
      kind: "memory.page.failed",
      failure: { kind: "transport", message: "no child is running" },
    });
  });

  it("states that it has no scope, and reads nothing, without a confirmed pair", async () => {
    const test = harness();

    test.bind(null);
    test.link.publishBinding();
    test.link.receive(request());

    await Promise.resolve();

    expect(test.invoke).not.toHaveBeenCalled();

    // The host also states which of its optional verbs exist; that statement is
    // not a scope and is counted separately here.
    const bindings = test.posted.filter((message) => message["kind"] === "memory.page.binding");

    expect(bindings).toHaveLength(2);
    expect(bindings[0]).toMatchObject({ kind: "memory.page.binding", scope: null });
    expect(bindings[1]).toMatchObject({ kind: "memory.page.binding", scope: null });
    expect(String(bindings[1]?.["reason"])).toContain("no confirmed conversation");

    // This build was handed no backup location, so it offers no reset.
    expect(
      test.posted.filter((message) => message["kind"] === "memory.page.lifecycle.capabilities"),
    ).toEqual([
      { kind: "memory.page.lifecycle.capabilities", reset: false },
      { kind: "memory.page.lifecycle.capabilities", reset: false },
    ]);
  });

  it("refuses a read whose path is blank without sending it", async () => {
    const test = harness();

    test.link.receive(request({ action: "file", path: "  " }));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted[0]).toMatchObject({
      kind: "memory.page.failed",
      requestId: "read-1",
      failure: { kind: "unsupported" },
    });
  });

  it("ignores a message that is not this family", async () => {
    const test = harness();

    test.link.receive({ kind: "search.page.request", requestId: "search-1", query: "needle" });
    test.link.receive(null);
    test.link.receive({ kind: "memory.page.request" });

    await Promise.resolve();

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted).toHaveLength(0);
  });
});

describe("following the pair the host settles on", () => {
  it("states the scope as soon as the pair exists", async () => {
    const test = harness();

    const bindings = (): Record<string, unknown>[] =>
      test.posted.filter((message) => message["kind"] === "memory.page.binding");

    test.bind(null);
    test.link.publishBinding();

    expect(bindings().at(-1)).toMatchObject({ kind: "memory.page.binding", scope: null });

    // The window settled its conversation after the panel opened: the page has
    // no second announcement of its own, so the host settles it here.
    test.settle(PAIR);

    await vi.waitFor(() => {
      expect(bindings().at(-1)).toEqual({ kind: "memory.page.binding", scope: SCOPE });
    });

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.invoke).toHaveBeenCalledTimes(1);
    });
  });

  it("stops following once the panel let go", () => {
    const test = harness();

    test.link.dispose();
    test.settle(PAIR);

    expect(test.posted).toHaveLength(0);
  });
});

describe("the link's lifetime", () => {
  it("stops answering and stops reading once disposed", async () => {
    const test = harness();

    test.link.dispose();
    test.link.receive(request());

    await Promise.resolve();

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted).toHaveLength(0);
  });

  it("is built by the page link for the memory page and released with it", async () => {
    const invoke = vi.fn(async (): Promise<CommandReply> => answered(listAnswer()));
    const posted: Record<string, unknown>[] = [];
    const links = new Map<"memory", Map<string, PanelLink>>();

    const core = {
      onFrame: () => () => undefined,
      onStatus: () => () => undefined,
      invoke,
      sessionRequest: () => undefined,
      announce: () => undefined,
    } as unknown as CoreHost;

    const feed = {
      identity: PAIR,
      settled: true,
      resolve: async () => undefined,
      adopt: () => undefined,
      subscribe: () => () => undefined,
      publish: () => undefined,
    } as unknown as ConversationFeed;

    const concrete = {
      webview: {
        postMessage(message: unknown): void {
          posted.push(message as Record<string, unknown>);
        },
      },
    } as unknown as Parameters<typeof createPageLink>[2];

    createPageLink(
      {
        core,
        conversation: feed,
        prefs: { set: () => undefined },
        log: { write: () => undefined, event: vi.fn() } as never,
        statusPosters: createPagePosters<StatusMessage>(),
        prefsPosters: createPagePosters<DisplayPrefsPublished>(),
        links,
        publishDisplayPrefs: () => undefined,
        lastStatus: () => null,
        rememberStatus: () => undefined,
        handleAction: () => undefined,
      },
      {
        announcementOf: () => null,
        applyDisplayPrefsChange: () => undefined,
        actionOf: () => null,
      },
      concrete,
      "memory",
      "memory-1",
    );

    const link = links.get("memory")?.get("memory-1");

    if (link === undefined) throw new Error("the memory page's link was not registered");

    // A direction built for a panel that is already listening states its scope
    // at once, and says which optional verbs this build mounts: a restored panel
    // sent its announcement before this link existed.
    expect(posted).toEqual([
      { kind: "memory.page.lifecycle.capabilities", reset: false },
      { kind: "memory.page.binding", scope: { homeId: "", agentId: PAIR.agentId, generation: 0 } },
    ]);

    link.receive(request());

    await vi.waitFor(() => {
      expect(posted).toHaveLength(3);
    });

    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ capability: "memory.list" }));
    expect(posted[2]).toMatchObject({ kind: "memory.page.list", requestId: "read-1" });

    link.dispose();
    link.receive(request({ requestId: "read-2" }));

    await Promise.resolve();

    // The panel's own dispose is what releases the direction: no second command
    // leaves after the panel let go, and no answer is posted into it.
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(posted).toHaveLength(3);
  });
});
