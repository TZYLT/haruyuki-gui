/**
 * The command replies that complete a conversation's denominator.
 *
 * What this file proves
 *   The shared readers are graded where they live; what is graded here is the
 *   shell's use of them. A start answer states the agent's effective window and
 *   the echoed conversation's own field; a listing answer carries each row's
 *   override. Neither is a merged change, so neither would ever reach the store
 *   without this path, and a correct resolver with nothing feeding it is the
 *   defect these cases exist to catch.
 *
 * What every case is guarding against
 *   - The agent's second field: a start answer that carries `llm_config.context_window`
 *     and no model setting does not state a ceiling. The engine resolves that
 *     field itself and writes its own fallback there, so the shared reader
 *     refuses it and this shell files nothing rather than dividing by a
 *     substituted number.
 *   - An unanswered start: `accepted` means the command was written, not that the
 *     engine answered. Filing `null` there would erase a ceiling an earlier answer
 *     legitimately set, so nothing is filed at all.
 *   - A stranger's ceiling: every write goes under the conversation the engine's
 *     own runtime scope named, not under the id this process happened to request.
 *   - A ceiling with nowhere to be read: the page draws a conversation's figures
 *     off its entity, so a start that answers before the first listing must file a
 *     row -- but only when none is held, because a listed row carries an activity
 *     time the answer cannot supply.
 *   - A page read as a whole list: `hasMore` decides whether the store may mark
 *     unnamed conversations as gone, and a reply that fills the request means
 *     there is another page.
 *
 * The last two cases use the real store, because the record survives a reader
 * that is correct about the wire and wrong about the store's shape.
 */

import { createSessionStore } from "@haruyuki/core";
import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { ContextView } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import {
  fileContextWrites,
  fileConversationPage,
  fileRuntimeStart,
  type ContextWriteSink,
} from "../context-writes.js";

/** One write the fake sink received. */
type Write =
  | {
      readonly kind: "limit";
      readonly conversationId: string;
      readonly limit: number | null;
      readonly source: ContextView["source"];
      /** The owner the pair-scoped layer was filed under, when one was stated. */
      readonly agentId?: string;
    }
  | {
      readonly kind: "rows";
      readonly rows: readonly Readonly<Record<string, unknown>>[];
      readonly hasMore: boolean;
    };

/** A sink that records instead of filing. */
function recorder(
  held: readonly string[] = [],
  ownerOf: (conversationId: string) => string | null = () => null,
): { sink: ContextWriteSink; writes: Write[] } {
  const writes: Write[] = [];

  return {
    writes,
    sink: {
      holdsConversation(conversationId) {
        return held.includes(conversationId);
      },
      conversationAgentOf: ownerOf,
      setContextLimit(conversationId, limit, source, agentId) {
        writes.push({
          kind: "limit",
          conversationId,
          limit,
          source,
          ...(agentId === undefined ? {} : { agentId }),
        });
      },
      ingestConversations(rows, hasMore) {
        writes.push({ kind: "rows", rows, hasMore });
      },
    },
  };
}

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One start request, scoped the way the host sends it. */
const START_CALL: CommandCall = {
  capability: "conversation.switch",
  body: {},
  runtime: { agent_id: null, conversation_id: "conv-1" },
};

/** One listing request, as the page's reader builds it. */
function listCall(limit: number | undefined): CommandCall {
  return {
    capability: "conversation.list",
    body: limit === undefined ? { query: {} } : { query: { limit } },
  };
}

/** One listing request scoped to an agent, as both shells build it. */
function scopedListCall(agentId: string, limit: number): CommandCall {
  return { capability: "conversation.list", body: { query: { agent_id: agentId, limit } } };
}

/** The recorded start answer, reduced to the fields a ceiling is stated in. */
const START_REPLY = answered({
  runtime: { agent_id: "agent-a", conversation_id: "conv-1" },
  conversation: { id: "conv-1", context_window_limit: 4000 },
  agent: { model_settings: { context_window_limit: 1_000_000 } },
});

/** A start answer whose only agent window is `llm_config.context_window`. */
const NO_SETTING_REPLY = answered({
  runtime: { agent_id: "agent-a", conversation_id: "conv-1" },
  agent: { llm_config: { context_window: 128_000 } },
});

describe("the start answer's ceiling writes", () => {
  it("files both stated layers under the conversation the runtime named", () => {
    const { sink, writes } = recorder(["conv-1"]);

    fileRuntimeStart(sink, START_CALL, START_REPLY);

    // Highest priority first, as the shared reader orders them, so the store can
    // file them in sequence without re-deciding which layer wins.
    expect(writes).toEqual([
      { kind: "limit", conversationId: "conv-1", limit: 4000, source: "conversation-override" },
      { kind: "limit", conversationId: "conv-1", limit: 1_000_000, source: "agent-config" },
    ]);
  });

  it("files the pair's row when the store has never been shown it", () => {
    const { sink, writes } = recorder();

    fileRuntimeStart(sink, START_CALL, START_REPLY);

    // The ceiling first has somewhere to be read from: the page draws a
    // conversation's figures off its entity, and the start can answer before the
    // first listing.
    expect(writes[0]).toEqual({
      kind: "rows",
      rows: [{ id: "conv-1", agent_id: "agent-a" }],
      // One row is not a listing, so its absences say nothing about the
      // conversations it does not name.
      hasMore: true,
    });
    expect(writes).toHaveLength(3);
  });

  it("does not replace a row the listing already filed", () => {
    const { sink, writes } = recorder(["conv-1"]);

    fileRuntimeStart(sink, START_CALL, START_REPLY);

    // A listed row carries an activity time the answer cannot supply, so a
    // replacement here would erase it.
    expect(writes.every((write) => write.kind === "limit")).toBe(true);
  });

  it("files nothing for a llm_config window, which the engine substitutes itself", () => {
    const { sink, writes } = recorder(["conv-1"]);

    fileRuntimeStart(sink, START_CALL, NO_SETTING_REPLY);

    // Model settings state nothing, and `llm_config.context_window` is not a
    // denominator: the engine fills it with its own fallback, so a page dividing
    // by it would report a share against a number no user chose. The shared
    // reader refuses the field and this shell files nothing.
    expect(writes).toEqual([]);
  });

  it("files nothing when the engine refused or the start was only written", () => {
    const refused: CommandReply = {
      ok: false,
      code: "REJECTED",
      engineText: "no such agent",
      detail: "the engine refused",
    };

    for (const reply of [
      refused,
      { ok: true, completion: "accepted" } as const,
    ] satisfies readonly CommandReply[]) {
      const { sink, writes } = recorder();

      fileRuntimeStart(sink, START_CALL, reply);

      expect(writes).toEqual([]);
    }
  });

  it("files nothing when neither the request nor the answer names a conversation", () => {
    const { sink, writes } = recorder();

    // The answer names the agent but no conversation, and the call names none
    // either. An id invented here would put a ceiling on a conversation nobody
    // started.
    fileRuntimeStart(
      sink,
      { capability: "conversation.switch", body: {} },
      answered({ runtime: { agent_id: "agent-a" } }),
    );

    expect(writes).toEqual([]);
  });

  it("ignores an answer that is no start at all", () => {
    const { sink, writes } = recorder();

    fileRuntimeStart(sink, listCall(50), answered({ conversations: [] }));

    expect(writes).toEqual([]);
  });
});

describe("the listing answer's conversation rows", () => {
  /** One raw engine row, with the field the store's own path reads. */
  const ROW = { id: "conv-1", agent_id: "agent-a", context_window_limit: 4000 };

  it("files the raw rows, with the field the projection would drop", () => {
    const { sink, writes } = recorder();

    fileConversationPage(sink, listCall(50), answered({ conversations: [ROW] }));

    expect(writes).toEqual([{ kind: "rows", rows: [ROW], hasMore: false }]);
  });

  it("knows another page exists when the reply fills the request", () => {
    const { sink, writes } = recorder();
    const rows = [ROW, { ...ROW, id: "conv-2" }];

    fileConversationPage(sink, listCall(2), answered({ conversations: rows }));

    expect(writes).toEqual([{ kind: "rows", rows, hasMore: true }]);
  });

  it("claims no completeness when the request states no usable bound", () => {
    const { sink, writes } = recorder();

    fileConversationPage(sink, listCall(undefined), answered({ conversations: [ROW] }));

    // Without a bound the answer is not known to be the whole list, so the store
    // is told not to mark the rows it did not carry as gone.
    expect(writes).toEqual([{ kind: "rows", rows: [ROW], hasMore: true }]);
  });

  it("files nothing for a refusal or for data that is not a page", () => {
    for (const reply of [
      { ok: false, code: "REJECTED" } as const,
      answered({ conversations: "not a page" }),
      answered({ runtime: { agent_id: "agent-a" } }),
    ] satisfies readonly CommandReply[]) {
      const { sink, writes } = recorder();

      fileConversationPage(sink, listCall(50), reply);

      expect(writes).toEqual([]);
    }
  });
});

/** A sink over the real store, so the write lands where the page reads it. */
function realSink(): { store: ReturnType<typeof createSessionStore>; sink: ContextWriteSink } {
  const store = createSessionStore();

  store.ingestAgents([{ id: "agent-a", name: "Agent A" }]);
  store.ingestUsage("conv-1", { contextTokens: 1000 }, null);

  return {
    store,
    sink: {
      holdsConversation(conversationId) {
        return store.getSnapshot().conversations.get(conversationId) !== undefined;
      },
      setContextLimit(conversationId, limit, source) {
        store.setContextLimit(conversationId, limit, source);
      },
      ingestConversations(rows, hasMore) {
        store.ingestConversations(rows, { hasMore });
      },
    },
  };
}

describe("the two writes through the real store", () => {
  it("gives the page the ceiling the start answer stated, and a row to read it from", () => {
    const { store, sink } = realSink();

    // No listing yet: the usage report is the only reason the conversation's
    // figures are read at all, and there is no entity to read them off.
    expect(store.getSnapshot().conversations.get("conv-1")).toBeUndefined();

    const agentOnly = answered({
      runtime: { agent_id: "agent-a", conversation_id: "conv-1" },
      agent: { model_settings: { context_window_limit: 1_000_000 } },
    });

    fileContextWrites(sink, START_CALL, agentOnly);

    expect(store.getSnapshot().conversations.get("conv-1")?.context).toMatchObject({
      limit: 1_000_000,
      source: "agent-config",
    });
  });

  it("lets a later conversation row overrule the agent's stated window", () => {
    const { store, sink } = realSink();

    const agentOnly = answered({
      runtime: { agent_id: "agent-a", conversation_id: "conv-1" },
      agent: { model_settings: { context_window_limit: 1_000_000 } },
    });

    fileContextWrites(sink, START_CALL, agentOnly);
    fileContextWrites(sink, listCall(50), answered({ conversations: [ROW_WITH_WINDOW] }));

    // The row's own field is the highest-priority layer, so the page divides by
    // it even though the agent's start answer stated a larger window.
    expect(store.getSnapshot().conversations.get("conv-1")?.context).toMatchObject({
      limit: 4000,
      source: "conversation-override",
    });
  });

  it("does not read another agent's conversations as gone from a scoped listing", () => {
    const { store, sink } = realSink();

    store.ingestAgents([{ id: "agent-b", name: "Agent B" }]);

    // A listing that names no agent speaks for the table, so both agents' rows
    // are filed and both are held as present.
    fileConversationPage(
      sink,
      listCall(50),
      answered({
        conversations: [
          { id: "conv-a", agent_id: "agent-a" },
          { id: "conv-b", agent_id: "agent-b" },
        ],
      }),
    );

    expect(rowStateOf(store, "conv-a")).toBe("ok");
    expect(rowStateOf(store, "conv-b")).toBe("ok");

    // The picker's own listing is scoped to one agent and shorter than the
    // request, which used to read as "the whole table". The store has no agent
    // column, so a page filed as complete marks every id it omits gone -- and
    // the other agent's conversation is absent by construction, not deleted.
    fileConversationPage(
      sink,
      scopedListCall("agent-a", 50),
      answered({ conversations: [{ id: "conv-a", agent_id: "agent-a" }] }),
    );

    expect(rowStateOf(store, "conv-a")).toBe("ok");
    expect(rowStateOf(store, "conv-b")).toBe("ok");
  });
});

/** The row the second real-store case files. */
const ROW_WITH_WINDOW = { id: "conv-1", agent_id: "agent-a", context_window_limit: 4000 };

/**
 * One conversation's row state, as a page reads it.
 *
 * Read through the selector rather than through a test-only accessor: the state
 * is what the conversation row draws, and a `gone` row is the visible effect of
 * a listing claiming completeness it does not have.
 *
 * @param store the session store
 * @param conversationId the conversation to read
 * @returns the row's state
 */
function rowStateOf(store: ReturnType<typeof createSessionStore>, conversationId: string) {
  const selection = store.select({
    instanceId: "context-writes-test",
    selector: "view.conversationRow",
    params: { conversationId },
  });

  return (selection.value as { readonly state: string }).state;
}

/** One context-window write, as the narrow route builds it. */
function windowCall(
  conversationId: string,
  tokens: number,
  extra: Record<string, unknown> = {},
): CommandCall {
  return conversationId === "default"
    ? {
        capability: "agent.update",
        body: { agent_id: "agent-a", body: { context_window_limit: tokens, ...extra } },
      }
    : {
        capability: "conversation.update",
        body: {
          conversation_id: conversationId,
          body: { context_window_limit: tokens, ...extra },
        },
      };
}

describe("the confirmed window write", () => {
  it("files the number under the conversation and the owner the store knows", () => {
    const { sink, writes } = recorder(["conv-1"], () => "agent-a");

    fileContextWrites(sink, windowCall("conv-1", 200_000), answered({}));

    // Nothing to ingest: the store already holds the row, so its activity time is
    // kept rather than replaced by the minimal row this write could build.
    expect(writes).toEqual([
      {
        kind: "limit",
        conversationId: "conv-1",
        limit: 200_000,
        source: "conversation-override",
        agentId: "agent-a",
      },
    ]);
  });

  it("files the agent's own window under the default conversation and its agent", () => {
    const { sink, writes } = recorder();

    fileContextWrites(sink, windowCall("default", 200_000), answered({}));

    // The engine never lists the implicit conversation, so the write has to add
    // the row the page reads its figures off; it carries the pair the call named.
    expect(writes).toEqual([
      { kind: "rows", rows: [{ id: "default", agent_id: "agent-a" }], hasMore: true },
      {
        kind: "limit",
        conversationId: "default",
        limit: 200_000,
        source: "conversation-override",
        agentId: "agent-a",
      },
    ]);
  });

  it("files nothing for a write the engine never answered", () => {
    const { sink, writes } = recorder(["conv-1"], () => "agent-a");

    fileContextWrites(sink, windowCall("conv-1", 200_000), {
      ok: true,
      completion: "accepted",
    });

    expect(writes).toEqual([]);
  });

  it("files nothing for a broader patch through the same capability", () => {
    const { sink, writes } = recorder(["conv-1"], () => "agent-a");

    fileContextWrites(sink, windowCall("conv-1", 200_000, { title: "renamed" }), answered({}));

    // A settings write that also changes a name is not this write: its number is
    // not the reader's override, and filing it would claim a window nobody set.
    expect(writes).toEqual([]);
  });

  it("refuses to file the shared default id without an owner", () => {
    const { sink, writes } = recorder();

    fileContextWrites(
      sink,
      { capability: "agent.update", body: { body: { context_window_limit: 200_000 } } },
      answered({}),
    );

    expect(writes).toEqual([]);
  });
});
