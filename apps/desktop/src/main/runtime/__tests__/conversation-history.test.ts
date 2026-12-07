/**
 * The main process's conversation-history page.
 *
 * Three layers are pinned here, each at the seam it owns: the recorded wire page
 * becomes blocks in reading order (the whole reason the parse moved out of the
 * renderer), an untrusted IPC payload becomes a request or a refusal, and a
 * command answer -- refusal, wrong completion, malformed page or a thrown call --
 * becomes the page's `error` rather than an exception.
 *
 * The fixture is the recorder's own output, so the parse is exercised against the
 * engine's snake_case page and not against a shape written to match the parser.
 */

import { fileURLToPath } from "node:url";

import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { CONVERSATION_HISTORY_CHANNEL } from "../../../shared/bridge.js";
import {
  HISTORY_BAD_REQUEST,
  HISTORY_NO_COMMAND,
  HISTORY_PAGE_LIMIT,
  mapMessageListPage,
  readConversationHistoryPage,
  readHistoryRequest,
  registerConversationHistoryIpc,
  type HistoryIpcMain,
} from "../conversation-history.js";

/** The recorded `message.list` answer, read as data so the parser sees the wire. */
const FIXTURE = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../../../../../fixtures/content/message-list/message-list-fixture-home.json",
        import.meta.url,
      ),
    ),
    "utf8",
  ),
) as { readonly response: unknown };

/** The request the renderer sends for the first page. */
const REQUEST = { agentId: "agent-1", conversationId: "conversation-1" } as const;

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One IPC listener, as this module registers it. */
type Listener = (event: unknown, request?: unknown) => Promise<unknown> | unknown;

/** A fake `ipcMain` that keeps its handlers reachable by channel. */
function fakeIpc(): HistoryIpcMain & { handlers: Map<string, Listener> } {
  const handlers = new Map<string, Listener>();

  return {
    handlers,
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };
}

/** The one request body a fake client recorded. */
function bodyOf(invoke: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = invoke.mock.calls[0]?.[0] as CommandCall | undefined;

  return call?.body ?? {};
}

describe("mapMessageListPage", () => {
  it("parses the recorded fixture into blocks in reading order", () => {
    const page = mapMessageListPage(FIXTURE.response);

    expect(page.hasMore).toBe(false);
    expect(page.cursor).toBe("ui-msg-1");
    expect(page.blocks.length).toBeGreaterThan(0);
    // The fixture is newest first; the first block must be the oldest turn.
    expect(page.blocks[0]).toMatchObject({
      type: "text",
      role: "user",
      text: "Explain how this fixture home stores one conversation, then show the transcript header.",
    });
    // The newest turn is the task notification, so it has to be last.
    expect(page.blocks[page.blocks.length - 1]?.type).toBe("notice");
  });

  it("rejects an answer that carries no page fields", () => {
    expect(() => mapMessageListPage({ messages: [] })).toThrow(TypeError);
    expect(() => mapMessageListPage({ has_more: false })).toThrow(TypeError);
    expect(() => mapMessageListPage({ messages: [], has_more: "no" })).toThrow(TypeError);
  });
});

describe("readHistoryRequest", () => {
  it("accepts a pair and the two optional fields", () => {
    expect(readHistoryRequest({ ...REQUEST })).toEqual(REQUEST);
    expect(readHistoryRequest({ ...REQUEST, before: "m1", limit: 20 })).toEqual({
      ...REQUEST,
      before: "m1",
      limit: 20,
    });
  });

  it("refuses half an identity and out-of-range bounds", () => {
    expect(readHistoryRequest({ agentId: "agent-1" })).toBeNull();
    expect(readHistoryRequest({ ...REQUEST, agentId: "" })).toBeNull();
    expect(readHistoryRequest({ ...REQUEST, conversationId: 7 })).toBeNull();
    expect(readHistoryRequest({ ...REQUEST, before: "" })).toBeNull();
    expect(readHistoryRequest({ ...REQUEST, limit: 0 })).toBeNull();
    expect(readHistoryRequest({ ...REQUEST, limit: 1.5 })).toBeNull();
    expect(readHistoryRequest({ ...REQUEST, limit: 201 })).toBeNull();
    expect(readHistoryRequest(null)).toBeNull();
  });
});

describe("readConversationHistoryPage", () => {
  it("asks message.list for the page and returns the parse", async () => {
    const invoke = vi.fn(() => Promise.resolve(answered(FIXTURE.response)));

    const reply = await readConversationHistoryPage(invoke, REQUEST);

    expect(invoke).toHaveBeenCalledWith({
      capability: "message.list",
      body: {
        conversation_id: "conversation-1",
        query: {
          agent_id: "agent-1",
          limit: HISTORY_PAGE_LIMIT,
          order: "desc",
          include_out_of_context: true,
        },
      },
    });
    expect(reply.error).toBeNull();
    expect(reply.hasMore).toBe(false);
    expect(reply.cursor).toBe("ui-msg-1");
    expect(reply.blocks.length).toBeGreaterThan(0);
  });

  it("forwards the cursor and an explicit page size", async () => {
    const invoke = vi.fn(() => Promise.resolve(answered(FIXTURE.response)));

    await readConversationHistoryPage(invoke, { ...REQUEST, before: "m9", limit: 10 });

    expect(bodyOf(invoke)).toEqual({
      conversation_id: "conversation-1",
      query: {
        agent_id: "agent-1",
        limit: 10,
        order: "desc",
        include_out_of_context: true,
        before: "m9",
      },
    });
  });

  it("reports a refusal with the engine's own text", async () => {
    const invoke = vi.fn(() =>
      Promise.resolve({
        ok: false,
        code: "REJECTED",
        detail: "the command was rejected",
        engineText: "Agent agent-1 not found",
      } satisfies CommandReply),
    );

    const reply = await readConversationHistoryPage(invoke, REQUEST);

    expect(reply.error).toBe("Agent agent-1 not found");
    expect(reply.blocks).toEqual([]);
  });

  it("reports an answer that carries no page and a call that throws", async () => {
    const noPage = await readConversationHistoryPage(
      vi.fn(() => Promise.resolve({ ok: true, completion: "accepted" } satisfies CommandReply)),
      REQUEST,
    );

    expect(noPage.error).toBe("the engine sent no message page");

    const malformed = await readConversationHistoryPage(
      vi.fn(() => Promise.resolve(answered({ messages: [] }))),
      REQUEST,
    );

    expect(malformed.error).toBe("the history answer carried no has_more flag");

    const thrown = await readConversationHistoryPage(
      vi.fn(() => Promise.reject(new Error("the socket closed"))),
      REQUEST,
    );

    expect(thrown.error).toBe("the socket closed");
  });

  it("refuses when the runtime holds no command client", async () => {
    const reply = await readConversationHistoryPage(undefined, REQUEST);

    expect(reply).toEqual({
      blocks: [],
      hasMore: false,
      cursor: null,
      error: HISTORY_NO_COMMAND,
    });
  });
});

describe("registerConversationHistoryIpc", () => {
  it("answers the registered channel and refuses a malformed request", async () => {
    const ipc = fakeIpc();
    const invoke = vi.fn(() => Promise.resolve(answered(FIXTURE.response)));

    const dispose = registerConversationHistoryIpc({ ipc, invoke });
    const handler = ipc.handlers.get(CONVERSATION_HISTORY_CHANNEL);

    expect(handler).toBeDefined();
    expect(await handler?.({}, { ...REQUEST })).toMatchObject({ error: null, hasMore: false });
    expect(await handler?.({}, { agentId: "agent-1" })).toEqual({
      blocks: [],
      hasMore: false,
      cursor: null,
      error: HISTORY_BAD_REQUEST,
    });

    dispose();
    expect(ipc.handlers.has(CONVERSATION_HISTORY_CHANNEL)).toBe(false);

    // A second teardown on a reload path removes nothing the second time.
    expect(() => dispose()).not.toThrow();
  });
});

/** One page whose older message carries one whole reminder, newest first like the wire. */
const REMINDER_PAGE = {
  messages: [
    { id: "m2", message_type: "assistant_message", role: "assistant", content: "hi" },
    {
      id: "m1",
      message_type: "user_message",
      role: "user",
      content: [{ type: "text", text: "<system-reminder>\ncontext\n</system-reminder>" }],
    },
  ],
  has_more: false,
  next_before: "m1",
};

describe("the reminder opt-in", () => {
  it("accepts the flag and refuses a value that is not a boolean", () => {
    expect(readHistoryRequest({ ...REQUEST, includeReminders: true })).toEqual({
      ...REQUEST,
      includeReminders: true,
    });
    expect(readHistoryRequest({ ...REQUEST, includeReminders: false })).toEqual({
      ...REQUEST,
      includeReminders: false,
    });
    expect(readHistoryRequest({ ...REQUEST, includeReminders: "yes" })).toBeNull();
  });

  it("returns the page's reminders only when the request asked for them", async () => {
    const asked = await readConversationHistoryPage(
      vi.fn(() => Promise.resolve(answered(REMINDER_PAGE))),
      { ...REQUEST, includeReminders: true },
    );

    expect(asked.error).toBeNull();
    expect(asked.reminders).toEqual([{ messageId: "m1", text: "context" }]);
    // The reminder never comes back inside the blocks, even on this path.
    expect(JSON.stringify(asked.blocks)).not.toContain("system-reminder");

    const plain = await readConversationHistoryPage(
      vi.fn(() => Promise.resolve(answered(REMINDER_PAGE))),
      REQUEST,
    );

    expect("reminders" in plain).toBe(false);
    expect(JSON.stringify(plain.blocks)).not.toContain("system-reminder");
  });

  it("still sends the same message.list request when the reminders are asked for", async () => {
    const invoke = vi.fn(() => Promise.resolve(answered(REMINDER_PAGE)));

    await readConversationHistoryPage(invoke, { ...REQUEST, includeReminders: true });

    // The flag is a reading choice, not a wider request: the engine is asked for
    // exactly the same page.
    expect(bodyOf(invoke)).toEqual({
      conversation_id: "conversation-1",
      query: {
        agent_id: "agent-1",
        limit: HISTORY_PAGE_LIMIT,
        order: "desc",
        include_out_of_context: true,
      },
    });
  });
});
