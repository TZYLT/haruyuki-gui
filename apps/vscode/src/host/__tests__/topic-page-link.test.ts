/**
 * The topic page's host half as this shell composes it.
 *
 * The shared data plane already has its own suite; the cases below pin what this
 * module adds: which scope a request carries, how the decoded readings are
 * mapped to the page's view shapes, that the agent-wide fan-out keeps its
 * degradation instead of becoming an empty list, that a missing binding answers
 * without touching the engine, and that a marker write goes through the shared
 * action rather than a hand-built request.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  createTopicPageLink,
  type TopicPageLink,
  type TopicPageSaveFile,
} from "../topic-page-link.js";

/** The pair every case runs as, when the host has confirmed one. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/**
 * One decoded marker row, in the engine's spelling.
 *
 * @param id the marker id
 * @param title the marker title
 * @param createdBy who wrote it
 * @param createdAt the write instant
 * @param anchor the anchor message, or `null`
 * @returns the row
 */
function marker(
  id: string,
  title: string,
  createdBy: string,
  createdAt: string,
  anchor: string | null,
): Record<string, unknown> {
  return {
    id,
    title,
    created_by: createdBy,
    created_at: createdAt,
    anchor_message_id: anchor,
    anchor_index: anchor === null ? null : 1,
  };
}

/**
 * One decoded block row, in the engine's spelling.
 *
 * @param index the block index
 * @param title the block title
 * @param markerId the marker the block carries, or `null`
 * @returns the row
 */
function block(
  index: number,
  title: string | null,
  markerId: string | null,
): Record<string, unknown> {
  return {
    index,
    title,
    marker_id: markerId,
    created_by: markerId === null ? null : "user",
    anchor_message_id: null,
    tagged_at: null,
    absorbed_titles: [],
    boundary_message_id: `boundary-${String(index)}`,
    start_index: index,
    end_index: index + 1,
    rewind_turns: 0,
    start_marker_anchor_message_id: null,
    message_count: 2,
    tokens: 9,
    starts_at: "2026-01-01T00:00:00.000Z",
    sparse: false,
    compaction: false,
    summary: null,
  };
}

/** One readable topic list answer for the panel's conversation. */
function listAnswer(overrides: Record<string, unknown> = {}): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    context_message_count: 10,
    markers: [
      marker("marker-1", "Intro", "user", "2026-01-01T00:00:00.000Z", "message-1"),
      marker("marker-2", "Build the page", "agent", "2026-01-02T00:00:00.000Z", "message-4"),
    ],
    blocks: [block(1, "Intro", "marker-1"), block(2, "Build the page", "marker-2")],
    ...overrides,
  };
}

/** One readable marker write receipt. */
function markAnswer(overrides: Record<string, unknown> = {}): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    marker_id: "marker-9",
    anchor_message_id: "message-9",
    context_message_count: 12,
    turns_since_previous: 3,
    ...overrides,
  };
}

/** One page of a conversation listing for the agent-wide fan-out. */
function listConversations(ids: readonly string[]): unknown {
  return {
    conversations: ids.map((id) => ({
      id,
      agent_id: PAIR.agentId,
      title: id,
      updated_at: "2026-01-01T00:00:00.000Z",
    })),
  };
}

/** One list or write request as the panel posts it. */
function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: "topic.page.list", requestId: "list-1", mode: "blocks", ...overrides };
}

/** The harness one case drives. */
interface Harness {
  readonly link: TopicPageLink;
  readonly posted: Record<string, unknown>[];
  readonly invoke: ReturnType<typeof vi.fn>;
  readonly calls: CommandCall[];
  readonly log: ReturnType<typeof vi.fn>;
  /** Replace the binding the link reads on the next request. */
  bind(pair: typeof PAIR | null): void;
  /** Fire the feed settlement the link subscribed to, as the feed would. */
  settleBinding(): void;
  /** Whether the link still holds a settlement subscription. */
  subscribed(): boolean;
}

/**
 * Build one link over recording ports.
 *
 * @param options the reply to answer commands with
 * @returns the link and everything it was handed
 */
function harness(
  options: {
    readonly reply?: (call: CommandCall) => CommandReply;
    readonly saveFile?: TopicPageSaveFile;
  } = {},
): Harness {
  const posted: Record<string, unknown>[] = [];
  const calls: CommandCall[] = [];
  let pair: typeof PAIR | null = PAIR;

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return options.reply?.(call) ?? answered(listAnswer());
  });

  const log = vi.fn();
  let bindingListener: (() => void) | null = null;

  const link = createTopicPageLink({
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    invoke,
    binding: () => pair,
    onBindingChange: (listener) => {
      bindingListener = listener;

      return () => {
        bindingListener = null;
      };
    },
    ...(options.saveFile === undefined ? {} : { saveFile: options.saveFile }),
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
    settleBinding(): void {
      bindingListener?.();
    },
    subscribed(): boolean {
      return bindingListener !== null;
    },
  };
}

describe("the topic page's list direction", () => {
  it("reads the default shape against the pair the host confirmed", async () => {
    const test = harness();

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The frame named a shape and an id; the conversation and the agent are the
    // host's own pair, exactly as the command path trusts them.
    expect(test.calls[0]).toEqual({
      capability: "topic.list",
      body: { conversation_id: PAIR.conversationId, agent_id: PAIR.agentId },
    });

    expect(test.posted[0]).toEqual({
      kind: "topic.page.result",
      requestId: "list-1",
      reading: {
        mode: "blocks",
        conversationId: PAIR.conversationId,
        contextMessageCount: 10,
        blocks: [
          {
            index: 1,
            title: "Intro",
            // The blocks reading carries blocks only, so the host states that it
            // could not resolve a marker number rather than guessing one.
            markerNumber: null,
            anchorMessageId: null,
            boundaryMessageId: "boundary-1",
            messageCount: 2,
            tokens: 9,
            absorbedTitles: [],
            sparse: false,
          },
          {
            index: 2,
            title: "Build the page",
            markerNumber: null,
            anchorMessageId: null,
            boundaryMessageId: "boundary-2",
            messageCount: 2,
            tokens: 9,
            absorbedTitles: [],
            sparse: false,
          },
        ],
      },
    });
  });

  it("reads the markers shape with their write-order numbers", async () => {
    const test = harness();

    test.link.receive(request({ mode: "context", requestId: "list-2" }));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "topic.page.result",
      requestId: "list-2",
      reading: {
        mode: "context",
        conversationId: PAIR.conversationId,
        contextMessageCount: 10,
        markers: [
          {
            number: 1,
            title: "Intro",
            author: "user",
            createdAt: "2026-01-01T00:00:00.000Z",
            anchorMessageId: "message-1",
            anchorInContext: true,
            boundaryMessageId: "boundary-1",
          },
          {
            number: 2,
            title: "Build the page",
            author: "agent",
            createdAt: "2026-01-02T00:00:00.000Z",
            anchorMessageId: "message-4",
            anchorInContext: true,
            boundaryMessageId: "boundary-2",
          },
        ],
      },
    });
  });

  it("keeps an engine refusal as a refusal", async () => {
    const test = harness({
      reply: () => answered({ success: false, error: "this conversation has no topic index" }),
    });

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "topic.page.failed",
      requestId: "list-1",
      failure: { kind: "refused", message: "this conversation has no topic index" },
    });
  });

  it("reads an unreadable answer as a failure, never as an empty list", async () => {
    const test = harness({
      reply: () =>
        answered({ success: true, conversation_id: PAIR.conversationId, markers: "nope" }),
    });

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "topic.page.failed",
      requestId: "list-1",
      failure: { kind: "failed", message: "The engine's topic answer could not be read." },
    });
  });

  it("keeps a command-layer failure's own sentence", async () => {
    const test = harness({
      reply: () => ({
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        detail: "the child is gone",
      }),
    });

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "topic.page.failed",
      requestId: "list-1",
      failure: { kind: "failed", message: "the child is gone" },
    });
  });
});

describe("the agent-wide shape", () => {
  it("fans out over the enumerated conversations and keeps every degradation", async () => {
    const test = harness({
      reply: (call) => {
        if (call.capability === "conversation.list") {
          return answered(listConversations([PAIR.conversationId, "conv-2"]));
        }

        if (call.body["conversation_id"] === "conv-2") {
          return answered({ success: false, error: "this conversation is hidden" });
        }

        return answered(
          listAnswer({
            markers: [marker("marker-1", "Intro", "user", "2026-01-01T00:00:00.000Z", null)],
            blocks: [],
          }),
        );
      },
    });

    test.link.receive(request({ mode: "all", requestId: "list-3" }));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The enumerator asks the shared listing question, and each conversation is
    // then read through the same list capability the narrow shapes use.
    expect(test.calls.map((call) => call.capability)).toEqual([
      "conversation.list",
      "topic.list",
      "topic.list",
    ]);

    expect(test.posted[0]).toEqual({
      kind: "topic.page.result",
      requestId: "list-3",
      reading: {
        mode: "all",
        agentId: PAIR.agentId,
        markers: [
          {
            number: 1,
            title: "Intro",
            author: "user",
            createdAt: "2026-01-01T00:00:00.000Z",
            anchorMessageId: null,
            anchorInContext: false,
            boundaryMessageId: null,
            conversationId: PAIR.conversationId,
          },
        ],
        degradation: {
          reasons: [
            "no-agent-wide-wire",
            "per-conversation-reads",
            "default-conversation-not-listed",
            "visibility-decided-by-host",
          ],
          unreadableConversations: [
            { conversationId: "conv-2", message: "this conversation is hidden" },
          ],
          capped: false,
        },
      },
    });
  });
});

describe("the marker write", () => {
  it("writes through the shared action with the host's pair and the normalised title", async () => {
    const test = harness({ reply: () => answered(markAnswer()) });

    test.link.receive({
      kind: "topic.page.mark",
      requestId: "mark-1",
      title: "  Build   the page  ",
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.calls[0]).toEqual({
      capability: "topic.mark",
      body: {
        conversation_id: PAIR.conversationId,
        agent_id: PAIR.agentId,
        title: "Build the page",
      },
    });

    expect(test.posted[0]).toEqual({
      kind: "topic.page.marked",
      requestId: "mark-1",
      markerId: "marker-9",
      turnsSincePrevious: 3,
    });
  });

  it("keeps an engine refusal of the write as a refusal", async () => {
    const test = harness({
      reply: () => answered({ success: false, error: "this conversation is read-only" }),
    });

    test.link.receive({ kind: "topic.page.mark", requestId: "mark-2", title: "A topic" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "topic.page.mark.failed",
      requestId: "mark-2",
      failure: { kind: "refused", message: "this conversation is read-only" },
    });
  });

  it("refuses an invalid title before anything is sent", async () => {
    const test = harness();

    test.link.receive({ kind: "topic.page.mark", requestId: "mark-3", title: "   " });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted[0]).toMatchObject({
      kind: "topic.page.mark.failed",
      requestId: "mark-3",
      failure: { kind: "failed" },
    });
  });
});

describe("a panel with no confirmed conversation", () => {
  it("answers a read locally, with no engine call", async () => {
    const test = harness();

    test.bind(null);
    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted[0]).toEqual({
      kind: "topic.page.failed",
      requestId: "list-1",
      failure: {
        kind: "failed",
        message: "The topic list has no confirmed conversation to read.",
      },
    });
  });

  it("answers a write locally, with no engine call", async () => {
    const test = harness();

    test.bind(null);
    test.link.receive({ kind: "topic.page.mark", requestId: "mark-1", title: "A topic" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted[0]).toEqual({
      kind: "topic.page.mark.failed",
      requestId: "mark-1",
      failure: {
        kind: "failed",
        message: "The topic marker has no confirmed conversation to write to.",
      },
    });
  });
});

describe("the page link's edges", () => {
  it("logs a frame with no readable id instead of inventing one", () => {
    const test = harness();

    test.link.receive({ kind: "topic.page.list", mode: "blocks" });

    expect(test.posted).toHaveLength(0);
    expect(test.log).toHaveBeenCalledWith("TOPIC_PAGE_UNANSWERABLE", { kind: "topic.page.list" });
  });

  it("answers a readable id with an unreadable shape", async () => {
    const test = harness();

    test.link.receive({ kind: "topic.page.list", requestId: "list-9", mode: "weird" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted[0]).toEqual({
      kind: "topic.page.failed",
      requestId: "list-9",
      failure: { kind: "failed", message: "The topic request could not be read." },
    });
  });

  it("posts nothing after disposal", async () => {
    const test = harness();

    test.link.dispose();
    test.link.receive(request());

    await Promise.resolve();

    expect(test.posted).toHaveLength(0);
    expect(test.invoke).not.toHaveBeenCalled();
  });
});

describe("the binding announcement", () => {
  it("announces the pair when the feed settles, and releases the subscription on disposal", () => {
    const test = harness();

    expect(test.subscribed()).toBe(true);

    test.bind(PAIR);
    test.settleBinding();

    expect(test.posted).toEqual([
      {
        kind: "topic.page.binding",
        agentId: PAIR.agentId,
        conversationId: PAIR.conversationId,
      },
    ]);

    test.link.dispose();

    expect(test.subscribed()).toBe(false);
  });

  it("announces nothing while the feed has named no pair", () => {
    const test = harness();

    test.bind(null);
    test.settleBinding();

    expect(test.posted).toHaveLength(0);
  });
});

describe("the topic page's preview direction", () => {
  /** One transcript answer: four messages, newest first. */
  const transcriptAnswer = {
    messages: [
      {
        id: "message-4",
        message_type: "assistant_message",
        content: [{ type: "text", text: "four" }],
      },
      { id: "message-3", message_type: "user_message", content: [{ type: "text", text: "three" }] },
      {
        id: "message-2",
        message_type: "assistant_message",
        content: [{ type: "text", text: "two" }],
      },
      { id: "message-1", message_type: "user_message", content: [{ type: "text", text: "one" }] },
    ],
    has_more: false,
    next_before: null,
  };

  /** Answer each capability the preview reads. */
  const replyFor = (call: CommandCall): CommandReply =>
    call.capability === "message.list" ? answered(transcriptAnswer) : answered(listAnswer());

  it("rebuilds a preview through the registered transcript pages", async () => {
    const test = harness({ reply: replyFor });

    test.link.receive({ kind: "topic.page.show", requestId: "show-1", selector: "#1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.calls.map((call) => call.capability)).toEqual(["topic.list", "message.list"]);
    expect(test.calls[1]?.body).toMatchObject({
      conversation_id: PAIR.conversationId,
      query: { order: "desc", limit: 100 },
    });

    const answer = test.posted[0] as Record<string, unknown>;
    const reading = answer["reading"] as Record<string, unknown>;
    const target = reading["target"] as Record<string, unknown>;

    expect(answer["kind"]).toBe("topic.page.show.result");
    expect(answer["canExport"]).toBe(false);
    expect(target["number"]).toBe(1);
    expect(reading["completeText"]).toContain("one");
    expect(reading["completeText"]).toContain(
      "The topic ends 3 messages before the newest message of the session.",
    );
  });

  it("locates a title through the agent's topic index", async () => {
    const test = harness({
      reply: (call) => {
        if (call.capability === "topic.index") {
          return answered({
            success: true,
            agent_id: PAIR.agentId,
            entries: [
              {
                conversation_id: PAIR.conversationId,
                topic_id: "marker-2",
                title: "Build the page",
                created_by: "agent",
                created_at: "2026-01-02T00:00:00.000Z",
                anchor_message_id: "message-4",
                evicted: false,
              },
            ],
            total: 1,
            has_more: false,
            next_cursor: null,
          });
        }

        return call.capability === "message.list"
          ? answered(transcriptAnswer)
          : answered(listAnswer());
      },
    });

    test.link.receive({ kind: "topic.page.show", requestId: "show-1", selector: "Build the page" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toMatchObject({
      kind: "topic.page.show.result",
      requestId: "show-1",
      reading: { target: { number: 2, title: "Build the page" } },
    });
    // One index read, one list read for the marker, one transcript page.
    expect(test.calls.map((call) => call.capability)).toEqual([
      "topic.index",
      "topic.list",
      "message.list",
    ]);
  });

  it("asks the data plane for the wider tier when the frame states it", async () => {
    const test = harness({ reply: replyFor });

    test.link.receive({
      kind: "topic.page.show",
      requestId: "show-1",
      selector: "#1",
      full: true,
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    const posted = test.posted[0] as Record<string, unknown>;
    const reading = posted["reading"] as Record<string, unknown>;

    // The wider tier was requested; the data plane picked the budget.
    expect(reading["budgetBytes"]).toBe(30000);
  });

  it("answers a preview failure with the host's sentence", async () => {
    const test = harness({
      reply: () => ({ ok: false, code: "NOT_CONNECTED", detail: "the link is closed" }),
    });

    test.link.receive({ kind: "topic.page.show", requestId: "show-1", selector: "#1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "topic.page.show.failed",
      requestId: "show-1",
      failure: { kind: "failed", message: "the link is closed" },
    });
  });

  it("answers a preview that arrived with no confirmed conversation", async () => {
    const test = harness({ reply: replyFor });

    test.bind(null);
    test.link.receive({ kind: "topic.page.show", requestId: "show-1", selector: "#1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toMatchObject({ kind: "topic.page.show.failed" });
    expect(test.calls).toHaveLength(0);
  });

  it("reports that this host cannot export when it was handed no file write", async () => {
    const test = harness({ reply: replyFor });

    test.link.receive({ kind: "topic.page.show", requestId: "show-1", selector: "#1" });
    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    test.link.receive({ kind: "topic.page.export", requestId: "export-1", selector: "#1" });
    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(2);
    });

    expect(test.posted[1]).toEqual({
      kind: "topic.page.export.failed",
      requestId: "export-1",
      failure: { kind: "failed", message: "this build has no file writer for a topic export" },
    });
  });
});

describe("the topic page's export direction", () => {
  /** One transcript answer: four messages, newest first. */
  const transcriptAnswer = {
    messages: [
      {
        id: "message-4",
        message_type: "assistant_message",
        content: [{ type: "text", text: "four" }],
      },
      { id: "message-3", message_type: "user_message", content: [{ type: "text", text: "three" }] },
      {
        id: "message-2",
        message_type: "assistant_message",
        content: [{ type: "text", text: "two" }],
      },
      { id: "message-1", message_type: "user_message", content: [{ type: "text", text: "one" }] },
    ],
    has_more: false,
    next_before: null,
  };

  /** Answer each capability the export reads. */
  const replyFor = (call: CommandCall): CommandReply =>
    call.capability === "message.list" ? answered(transcriptAnswer) : answered(listAnswer());

  /** One save-file fake that records every call and writes the text exactly. */
  function saveFileOf(overrides: Partial<TopicPageSaveFile> = {}): {
    readonly saveFile: TopicPageSaveFile;
    readonly written: Array<{ path: string; text: string }>;
    readonly confirmed: Array<{ path: string; bytes: number; overwritten: boolean }>;
  } {
    const written: Array<{ path: string; text: string }> = [];
    const confirmed: Array<{ path: string; bytes: number; overwritten: boolean }> = [];
    const saveFile: TopicPageSaveFile = {
      choose: async () => "C:\\tmp\\topic-1-intro.md",
      exists: async () => false,
      confirm: async (request) => {
        confirmed.push(request);

        return true;
      },
      write: async (target, text) => {
        written.push({ path: target, text });

        return Buffer.byteLength(text, "utf8");
      },
      ...overrides,
    };

    return { saveFile, written, confirmed };
  }

  it("writes the rebuild byte for byte after naming the target and the bytes", async () => {
    const test = saveFileOf();
    const link = harness({ reply: replyFor, saveFile: test.saveFile });

    link.link.receive({ kind: "topic.page.show", requestId: "show-1", selector: "#1" });
    await vi.waitFor(() => {
      expect(link.posted).toHaveLength(1);
    });

    const reading = (link.posted[0] as Record<string, unknown>)["reading"] as Record<
      string,
      unknown
    >;
    const completeText = reading["completeText"] as string;
    const bytes = Buffer.byteLength(completeText, "utf8");

    link.link.receive({ kind: "topic.page.export", requestId: "export-1", selector: "#1" });
    await vi.waitFor(() => {
      expect(link.posted).toHaveLength(2);
    });

    expect(test.confirmed).toEqual([
      { path: "C:\\tmp\\topic-1-intro.md", bytes, overwritten: false },
    ]);
    expect(test.written).toEqual([{ path: "C:\\tmp\\topic-1-intro.md", text: completeText }]);
    expect(link.posted[1]).toEqual({
      kind: "topic.page.exported",
      requestId: "export-1",
      path: "C:\\tmp\\topic-1-intro.md",
      bytes,
      overwritten: false,
    });
  });

  it("writes nothing when the reader dismisses the save dialog", async () => {
    const test = saveFileOf({ choose: async () => null });
    const link = harness({ reply: replyFor, saveFile: test.saveFile });

    link.link.receive({ kind: "topic.page.export", requestId: "export-1", selector: "#1" });
    await vi.waitFor(() => {
      expect(link.posted).toHaveLength(1);
    });

    expect(test.written).toHaveLength(0);
    expect(test.confirmed).toHaveLength(0);
    expect(link.posted[0]).toEqual({ kind: "topic.page.export.cancelled", requestId: "export-1" });
  });

  it("writes nothing when the confirmation is declined", async () => {
    const asked: Array<{ path: string; bytes: number; overwritten: boolean }> = [];
    const test = saveFileOf({
      confirm: async (request) => {
        asked.push(request);

        return false;
      },
    });
    const link = harness({ reply: replyFor, saveFile: test.saveFile });

    link.link.receive({ kind: "topic.page.export", requestId: "export-1", selector: "#1" });
    await vi.waitFor(() => {
      expect(link.posted).toHaveLength(1);
    });

    expect(test.written).toHaveLength(0);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.path).toBe("C:\\tmp\\topic-1-intro.md");
    expect(link.posted[0]).toEqual({ kind: "topic.page.export.cancelled", requestId: "export-1" });
  });

  it("refuses a relative target and writes nothing", async () => {
    const test = saveFileOf({ choose: async () => "topic.md" });
    const link = harness({ reply: replyFor, saveFile: test.saveFile });

    link.link.receive({ kind: "topic.page.export", requestId: "export-1", selector: "#1" });
    await vi.waitFor(() => {
      expect(link.posted).toHaveLength(1);
    });

    expect(test.written).toHaveLength(0);
    expect(test.confirmed).toHaveLength(0);
    expect(link.posted[0]).toMatchObject({ kind: "topic.page.export.failed" });
  });

  it("fails the export when the written size does not match the text", async () => {
    const test = saveFileOf({ write: async () => 12 });
    const link = harness({ reply: replyFor, saveFile: test.saveFile });

    link.link.receive({ kind: "topic.page.export", requestId: "export-1", selector: "#1" });
    await vi.waitFor(() => {
      expect(link.posted).toHaveLength(1);
    });

    const answer = link.posted[0] as Record<string, unknown>;

    expect(answer["kind"]).toBe("topic.page.export.failed");
    expect((answer["failure"] as Record<string, unknown>)["message"]).toContain("12");
  });
});
