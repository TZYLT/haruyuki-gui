import { describe, expect, expectTypeOf, it, vi } from "vitest";

// The memory route now mounts the store-lifecycle verbs, whose backup root
// comes from the application profile. No test here touches a file: the
// composition is what is under test, so Electron answers with a fixed path.
vi.mock("electron", () => ({
  app: { getPath: (name: string) => `D:/user-data/${name}` },
}));

import { createMemoryActions, createTopicService, type CommandReply } from "@haruyuki/core";

import { AUTOSTART_RUN_CHANNEL } from "../../../shared/channels/autostart.js";
import { DREAM_RUN_CHANNEL } from "../../../shared/channels/dream.js";
import {
  MEMORY_RUN_CHANNEL,
  MEMORY_RUN_FAILURE_CODES,
  type MemoryRunReply,
} from "../../../shared/channels/memory.js";
import { SCHEDULE_RUN_CHANNEL } from "../../../shared/channels/schedule.js";
import {
  TOPIC_LIST_CHANNEL,
  TOPIC_MARK_CHANNEL,
  TOPIC_RUN_FAILURE_CODES,
  TOPIC_SHOW_CHANNEL,
  type TopicExportRunReply,
  type TopicListRunReply,
  type TopicMarkRunReply,
  type TopicShowRunReply,
} from "../../../shared/channels/topic.js";
import { MEMORY_FAILURE_CODES, MEMORY_IPC_CHANNEL, type MemoryIpcReply } from "../memory-ipc.js";
import { registerMemoryTopicWiring } from "../memory-topic-wiring.js";
import {
  TOPIC_IPC_FAILURE_CODES,
  TOPIC_LIST_IPC_CHANNEL,
  TOPIC_MARK_IPC_CHANNEL,
  type TopicListIpcReply,
  type TopicMarkIpcReply,
} from "../topic-ipc.js";
import {
  TOPIC_SHOW_IPC_CHANNEL,
  type TopicExportIpcReply,
  type TopicShowIpcReply,
} from "../topic-show-ipc.js";

/** One command call the wiring's sender made, in the shape the tests assert. */
interface RecordedCall {
  readonly capability: string;
  readonly body: Record<string, unknown>;
}

/** A fake `ipcMain` holding one handler per channel, so registration is observable. */
function createFakeIpc() {
  const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();

  const ipc = {
    handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void {
      handlers.set(channel, listener);
    },
    removeHandler(channel: string): void {
      handlers.delete(channel);
    },
  };

  return { ipc, handlers };
}

/** The verified pair every claim in these tests resolves to. */
const BINDING = { agentId: "agent-a", conversationId: "conv-a" } as const;

/** The claim a pane presents; its token is opaque to both routes. */
const CLAIM = { token: "token-a", agentId: "agent-a", conversationId: "conv-a" } as const;

/** A claim registry that answers the pair above, or nothing when asked to. */
function createBindings(resolved: { agentId: string; conversationId: string } | null) {
  return { resolve: () => resolved };
}

/** The sender identity and generation; one window in one document for each test. */
const LEDGER = { keyOf: () => "sender-a", generationOf: () => 0 };

/**
 * A command invoker that records every call and answers with a fixed reply.
 *
 * The reply is a function of the call so a test can answer differently per
 * capability without a second fake.
 */
function createCommand(answer: (call: RecordedCall) => CommandReply) {
  const calls: RecordedCall[] = [];

  const invoke = (raw: unknown): Promise<CommandReply> => {
    const call = raw as RecordedCall;
    calls.push({ capability: call.capability, body: call.body });

    return Promise.resolve(answer(call));
  };

  return { command: { invoke }, calls };
}

/** What one answered command reply looks like in the engine client's vocabulary. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

describe("registerMemoryTopicWiring", () => {
  it("registers the seven channels the preload allowlist carries", () => {
    const { ipc, handlers } = createFakeIpc();
    const { command } = createCommand(() => answered({}));

    const dispose = registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    expect(handlers.size).toBe(7);
    expect([...handlers.keys()].sort()).toEqual(
      [
        AUTOSTART_RUN_CHANNEL,
        DREAM_RUN_CHANNEL,
        MEMORY_RUN_CHANNEL,
        SCHEDULE_RUN_CHANNEL,
        TOPIC_LIST_CHANNEL,
        TOPIC_MARK_CHANNEL,
        TOPIC_SHOW_CHANNEL,
      ].sort(),
    );

    dispose();
  });

  it("removes every handler on disposal, and a second disposal removes nothing", () => {
    const { ipc, handlers } = createFakeIpc();
    const { command } = createCommand(() => answered({}));

    const dispose = registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    dispose();
    expect(handlers.size).toBe(0);

    dispose();
    expect(handlers.size).toBe(0);
  });

  it("answers a memory list from the shared action", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command, calls } = createCommand(() =>
      answered({ success: true, entries: [], total: 0, done: true }),
    );

    registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    const handler = handlers.get(MEMORY_RUN_CHANNEL);
    expect(handler).toBeDefined();

    const reply = await handler?.({ sender: {} }, { operation: "list", claim: CLAIM });

    expect(calls).toEqual([{ capability: "memory.list", body: { agent_id: "agent-a" } }]);
    expect(reply).toEqual({
      ok: true,
      operation: "list",
      reading: {
        entries: [],
        total: 0,
        memfsEnabled: null,
        memfsInitialized: null,
        truncated: false,
        empty: true,
        // Zero entries, so the graph the route shaped from this answer is a real
        // empty store: nothing to draw, and not a read that failed.
        graph: {
          kind: "graph",
          graph: { nodes: [], links: [], partial: false, total: 0, refused: [], missing: [] },
        },
      },
    });
  });

  it("passes a memory refusal through with the engine's own words", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command } = createCommand(() => ({
      ok: false,
      code: "REJECTED",
      detail: "the command layer reported a refusal",
      engineText: "memory is disabled for this agent",
    }));

    registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    const handler = handlers.get(MEMORY_RUN_CHANNEL);
    const reply = await handler?.(
      { sender: {} },
      { operation: "read", path: "notes.md", claim: CLAIM },
    );

    expect(reply).toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the command",
      engineText: "memory is disabled for this agent",
    });
  });

  it("refuses a memory request whose claim this process did not issue", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command, calls } = createCommand(() => answered({}));

    registerMemoryTopicWiring(ipc, command, createBindings(null), LEDGER);

    const handler = handlers.get(MEMORY_RUN_CHANNEL);
    const reply = await handler?.({ sender: {} }, { operation: "list", claim: CLAIM });

    expect(reply).toMatchObject({ ok: false, code: "not-claimed" });
    expect(calls).toEqual([]);
  });

  it("answers a topic list from the shared action", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command, calls } = createCommand(() =>
      answered({
        success: true,
        conversation_id: "conv-a",
        markers: [],
        blocks: [],
        context_message_count: 0,
      }),
    );

    registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    const handler = handlers.get(TOPIC_LIST_CHANNEL);
    const reply = await handler?.({ sender: {} }, { mode: "blocks", claim: CLAIM });

    expect(calls).toEqual([
      {
        capability: "topic.list",
        body: { conversation_id: "conv-a", agent_id: "agent-a" },
      },
    ]);
    expect(reply).toEqual({
      ok: true,
      reading: {
        mode: "blocks",
        conversationId: "conv-a",
        contextMessageCount: 0,
        blocks: [],
      },
    });
  });

  it("writes one topic marker through the shared service", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command, calls } = createCommand(() =>
      answered({
        success: true,
        conversation_id: "conv-a",
        marker_id: "marker-9",
        anchor_message_id: "msg-9",
        context_message_count: 12,
        turns_since_previous: null,
      }),
    );

    registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    const handler = handlers.get(TOPIC_MARK_CHANNEL);
    const reply = await handler?.(
      { sender: {} },
      { title: "  The   decision  ", summary: "", claim: CLAIM },
    );

    // The title is normalised before anything is sent, and an empty summary is
    // omitted rather than written as an empty field.
    expect(calls).toEqual([
      {
        capability: "topic.mark",
        body: {
          conversation_id: "conv-a",
          agent_id: "agent-a",
          title: "The decision",
        },
      },
    ]);
    expect(reply).toEqual({
      ok: true,
      receipt: {
        markerId: "marker-9",
        anchorMessageId: "msg-9",
        contextMessageCount: 12,
        turnsSincePrevious: null,
        conversationId: "conv-a",
      },
    });
  });

  it("passes a hidden-conversation mark refusal through untouched", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command } = createCommand(() => ({
      ok: false,
      code: "REJECTED",
      detail: "the command layer reported a refusal",
      engineText: "this conversation is hidden",
    }));

    registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    const handler = handlers.get(TOPIC_MARK_CHANNEL);
    const reply = await handler?.({ sender: {} }, { title: "Hidden", claim: CLAIM });

    expect(reply).toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the topic request",
      engineText: "this conversation is hidden",
    });
  });

  it("enumerates the agent's conversations for the agent-wide list", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command, calls } = createCommand((call) =>
      call.capability === "conversation.list"
        ? answered({
            conversations: [{ id: BINDING.conversationId, agent_id: BINDING.agentId, title: "A" }],
          })
        : answered({
            success: true,
            conversation_id: BINDING.conversationId,
            context_message_count: 3,
            markers: [
              {
                id: "marker-1",
                title: "One",
                created_by: "user",
                anchor_message_id: "message-1",
                anchor_index: 0,
                created_at: "2026-01-01T00:00:00.000Z",
              },
            ],
            blocks: [],
          }),
    );

    registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    const handler = handlers.get(TOPIC_LIST_CHANNEL);
    const reply = await handler?.({ sender: {} }, { mode: "all", claim: CLAIM });

    // The reading is a real fan-out over the listing helper, not an empty list
    // and not a "this build cannot enumerate" refusal: both would state a fact
    // about the agent's topics that nobody read.
    expect(calls.map((call) => call.capability)).toEqual(["conversation.list", "topic.list"]);
    expect(calls[0]?.body).toMatchObject({ query: { agent_id: BINDING.agentId } });
    expect(reply).toMatchObject({ ok: true, reading: { mode: "all" } });
  });

  it("locates a title through the agent's index, sent for the verified agent", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command, calls } = createCommand(() => answered({}));

    registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    const handler = handlers.get(TOPIC_SHOW_CHANNEL);
    const reply = await handler?.(
      { sender: {} },
      { conversationId: "conv-a", selector: "the decision", claim: CLAIM },
    );

    // The title lookup is the shared index reader: one registered capability,
    // sent for the agent the verified claim named.
    expect(calls.map((call) => call.capability)).toEqual(["topic.index"]);
    expect(calls[0]?.body).toMatchObject({ agent_id: BINDING.agentId });
    expect(reply).toMatchObject({ ok: false, code: "unavailable" });
  });

  it("rebuilds a preview from the registered transcript pages", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command, calls } = createCommand((call) =>
      call.capability === "topic.list"
        ? answered({
            success: true,
            conversation_id: BINDING.conversationId,
            markers: [
              {
                id: "marker-1",
                title: "Setup",
                created_by: "user",
                anchor_message_id: "m-1",
                anchor_index: 0,
                created_at: "2026-12-01T09:00:00.000Z",
              },
            ],
            blocks: [],
            context_message_count: 1,
          })
        : answered({
            messages: [
              {
                id: "m-1",
                message_type: "user_message",
                content: [{ type: "text", text: "hello" }],
              },
            ],
            has_more: false,
            next_before: null,
          }),
    );

    registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    const handler = handlers.get(TOPIC_SHOW_CHANNEL);
    const reply = (await handler?.(
      { sender: {} },
      { conversationId: "conv-a", selector: "#1", claim: CLAIM },
    )) as
      | { readonly ok: true; readonly reading: Record<string, unknown> }
      | { readonly ok: false }
      | undefined;

    // One list read to locate the marker, one message page to rebuild the span:
    // the cursor the shell sends is the engine's own backward page.
    expect(calls.map((call) => call.capability)).toEqual(["topic.list", "message.list"]);
    expect(calls[1]?.body).toMatchObject({
      conversation_id: BINDING.conversationId,
      query: { order: "desc", limit: 100 },
    });

    if (reply === undefined || !reply.ok) {
      throw new Error("the preview did not answer a reading");
    }

    expect(reply.reading).toMatchObject({
      messageCount: 1,
      newerMessageCount: 0,
      endsConversation: true,
      topicEndMessageId: "m-1",
      conversationEndMessageId: "m-1",
    });
  });

  it("refuses a preview that names a conversation its claim was not issued for", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command, calls } = createCommand(() => answered({}));

    registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    const handler = handlers.get(TOPIC_SHOW_CHANNEL);
    const reply = await handler?.(
      { sender: {} },
      { conversationId: "conv-elsewhere", selector: "#2", claim: CLAIM },
    );

    // The route reads the pair from the verified claim, never from the payload.
    expect(calls).toEqual([]);
    expect(reply).toMatchObject({ ok: false, code: "claim-mismatch" });
  });

  it("answers a schedule listing through the shared action it mounts beside them", async () => {
    const { ipc, handlers } = createFakeIpc();
    const { command, calls } = createCommand(() => answered({ tasks: [] }));

    const dispose = registerMemoryTopicWiring(ipc, command, createBindings(BINDING), LEDGER);

    const handler = handlers.get(SCHEDULE_RUN_CHANNEL);
    expect(handler).toBeDefined();

    const reply = await handler?.({ sender: {} }, { operation: "list", claim: CLAIM });

    // The scheduled-task route is mounted by the same factory, so its own
    // composition resolves the capability and sends the verified agent; nothing
    // in this module knows a schedule capability name.
    expect(calls).toEqual([{ capability: "schedule.list", body: { agent_id: "agent-a" } }]);
    expect(reply).toEqual({ ok: true, operation: "list", reading: { tasks: [] } });

    dispose();
    expect(handlers.size).toBe(0);
  });
});

describe("memory and topic channel declarations", () => {
  it("names the same channels the routes declare", () => {
    expect(MEMORY_RUN_CHANNEL).toBe(MEMORY_IPC_CHANNEL);
    expect(TOPIC_LIST_CHANNEL).toBe(TOPIC_LIST_IPC_CHANNEL);
    expect(TOPIC_MARK_CHANNEL).toBe(TOPIC_MARK_IPC_CHANNEL);
    expect(TOPIC_SHOW_CHANNEL).toBe(TOPIC_SHOW_IPC_CHANNEL);
  });

  it("carries the routes' failure vocabulary", () => {
    expect(MEMORY_RUN_FAILURE_CODES).toEqual(MEMORY_FAILURE_CODES);
    expect(TOPIC_RUN_FAILURE_CODES).toEqual(TOPIC_IPC_FAILURE_CODES);
  });

  it("declares replies the routes can hand back", () => {
    expectTypeOf<MemoryRunReply>().toEqualTypeOf<MemoryIpcReply>();
    expectTypeOf<TopicListRunReply>().toEqualTypeOf<TopicListIpcReply>();
    expectTypeOf<TopicMarkRunReply>().toEqualTypeOf<TopicMarkIpcReply>();
    expectTypeOf<TopicShowRunReply>().toEqualTypeOf<TopicShowIpcReply>();
    expectTypeOf<TopicExportRunReply>().toEqualTypeOf<TopicExportIpcReply>();
  });
});

describe("the core barrel's memory and topic data planes", () => {
  it("composes the memory action over one injected sender", async () => {
    const calls: RecordedCall[] = [];
    const actions = createMemoryActions({
      send: (request) => {
        calls.push({
          capability: request.capability,
          body: request.body as Record<string, unknown>,
        });

        return Promise.resolve({
          ok: true,
          data: { success: true, path: "notes.md", encoding: "utf8", content: "hello" },
          raw: undefined,
        });
      },
    });

    const settled = await actions.readFile({ agentId: "agent-a", path: "notes.md" });

    expect(settled).toEqual({
      ok: true,
      value: { path: "notes.md", encoding: "utf8", content: "hello" },
    });
    expect(calls).toEqual([
      {
        capability: "memory.readFile",
        body: { agent_id: "agent-a", path: "notes.md", encoding: "utf8" },
      },
    ]);
  });

  it("composes the topic service over one injected sender", async () => {
    const capabilities: string[] = [];
    const service = createTopicService({
      send: (request) => {
        capabilities.push(request.capability);

        return Promise.resolve({
          ok: true,
          data: {
            success: true,
            conversation_id: "conv-a",
            markers: [],
            blocks: [],
            context_message_count: 0,
          },
          raw: undefined,
        });
      },
      mark: () => Promise.resolve({ ok: true, data: {} }),
      listConversations: () => Promise.resolve({ ok: true, ids: [], complete: true }),
      readTranscriptPage: () =>
        Promise.resolve({
          ok: true,
          page: { rows: [], nextBefore: null, hasMore: false },
        }),
      readTitleIndex: () => Promise.resolve({ ok: true, entries: [] }),
    });

    const settled = await service.list({ agentId: "agent-a", conversationId: "conv-a" });

    expect(settled.ok).toBe(true);
    expect(capabilities).toEqual(["topic.list"]);
  });
});
