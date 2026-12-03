/**
 * Cross-agent unread scope, driven through the real session store.
 *
 * Every agent calls its primary conversation `default`, so a badge keyed by the
 * conversation alone paints one agent's count on another's row. The cases below
 * pin the pair as the scope: the same-named conversations stay apart, a reader
 * watching one of them consumes only that one, and a close whose frame names no
 * agent is left unattributed instead of being handed to whoever asks next.
 *
 * The store is the production one, fed through its public ingest/select and
 * subscribe entries; there is no fake below it.
 */
import { describe, expect, it } from "vitest";

import type { SelectResult } from "@haruyuki/protocol";

import type { MergerChange } from "../merge/types.js";
import { createSessionStore } from "./store.js";

const A = "agent-a";
const B = "agent-b";
const DEFAULT_ID = "default";

let at = 0;

/** The fields every change in this suite carries. */
type Base = {
  readonly conversationId: string;
  readonly at: number;
  readonly subagentId: string | null;
  readonly authorAgentId: string | null;
  readonly runtimeAgentId: string;
};

function base(conversationId: string, agentId: string | null): Base {
  at += 1;

  return {
    conversationId,
    at,
    subagentId: null,
    authorAgentId: agentId,
    runtimeAgentId: agentId ?? "",
  };
}

/** One main-line turn opening, authored by `agentId` (or by nobody). */
function message(conversationId: string, agentId: string | null, runId: string): MergerChange {
  return {
    ...base(conversationId, agentId),
    kind: "message.delta",
    messageId: `m-${runId}`,
    runId,
    runSeq: 1,
    text: "hello",
    parts: [],
    first: true,
  };
}

/** The close of a main-line turn authored by `agentId` (or by nobody). */
function stopped(conversationId: string, agentId: string | null, runId: string): MergerChange {
  return {
    ...base(conversationId, agentId),
    kind: "turn.stopped",
    runId,
    turnId: null,
    stopReason: "end_turn",
  };
}

/** One approval request, filed under the agent its frame names. */
function approval(conversationId: string, agentId: string, requestId: string): MergerChange {
  return {
    ...base(conversationId, agentId),
    kind: "approval.requested",
    requestId,
    body: { request: { tool_name: "bash", input: {} } },
  };
}

/** One finished main-line turn on one agent's conversation. */
function closeTurn(
  store: ReturnType<typeof createSessionStore>,
  conversationId: string,
  agentId: string | null,
  runId: string,
): void {
  store.ingest(message(conversationId, agentId, runId));
  store.ingest(stopped(conversationId, agentId, runId));
}

/**
 * Fetch one agent's conversation page.
 *
 * A page is agent scoped, and the conversation table files the row under the
 * agent that named it, so this is how a shell switches the rail from one agent
 * to the other - and how two same-named conversations take turns occupying the
 * one entity slot.
 */
function list(store: ReturnType<typeof createSessionStore>, agentId: string): void {
  store.ingestConversations(
    [{ id: DEFAULT_ID, agent_id: agentId, last_message_at: "2026-01-01T00:00:00.000Z" }],
    { hasMore: false },
  );
}

/** One agent's navigation rows, as the rail asks for them. */
function navRows(store: ReturnType<typeof createSessionStore>, agentId: string) {
  const result = store.select({
    instanceId: `nav-${agentId}`,
    selector: "view.nav",
    params: { agentId, pinned: [], hasMore: false },
  }) as SelectResult;

  return (result.value as { rows: readonly Record<string, unknown>[] }).rows;
}

/** The `default` row of one agent's navigation list. */
function defaultRow(store: ReturnType<typeof createSessionStore>, agentId: string) {
  return navRows(store, agentId).find((row) => row["conversationId"] === DEFAULT_ID);
}

/** One agent's tab figures, as the panel subscribes for them. */
function tabActivity(
  store: ReturnType<typeof createSessionStore>,
  agentId: string | null,
  conversationId = DEFAULT_ID,
): { unread: number; approvals: number } {
  const result = store.select({
    instanceId: "tab-1",
    selector: "view.tabActivity",
    params: {
      instanceId: "tab-1",
      ...(agentId === null ? {} : { agentId }),
      conversationId,
    },
  }) as SelectResult;

  return result.value as { unread: number; approvals: number };
}

/** A store that knows the agents, before either agent's page has been fetched. */
function seeded(agents: readonly string[]) {
  const store = createSessionStore();

  store.ingestAgents(agents.map((agentId) => ({ id: agentId, name: agentId })));

  return store;
}

describe("two agents' same-named primary conversations keep their own unread", () => {
  it("does not paint one agent's count on the other's default", () => {
    const store = seeded([A, B]);

    list(store, A);
    closeTurn(store, DEFAULT_ID, A, "a-1");
    closeTurn(store, DEFAULT_ID, A, "a-2");
    closeTurn(store, DEFAULT_ID, B, "b-1");

    expect(defaultRow(store, A)?.["unread"]).toBe(2);

    list(store, B);

    expect(defaultRow(store, B)?.["unread"]).toBe(1);

    // Switching back must not have moved B's close onto A's row.
    list(store, A);

    expect(defaultRow(store, A)?.["unread"]).toBe(2);
  });

  it("counts a turn closed by end_turn alone under the author of the closing frame", () => {
    const store = seeded([A, B]);

    list(store, A);

    // The recording closes a turn with `end_turn`; the terminal frame may never
    // arrive. The count is asked of the closed record, and the owner of that
    // close is the author the frame itself named - not the conversation id.
    store.ingest(message(DEFAULT_ID, A, "a-1"));
    store.ingest(stopped(DEFAULT_ID, A, "a-1"));

    expect(defaultRow(store, A)?.["unread"]).toBe(1);

    list(store, B);

    expect(defaultRow(store, B)?.["unread"]).toBe(0);
  });

  it("names the owner on each row, so a same-named id is still two rows", () => {
    const store = seeded([A, B]);

    list(store, A);
    const aRow = defaultRow(store, A);

    list(store, B);
    const bRow = defaultRow(store, B);

    // The id and the title cannot tell the two apart; the owner can.
    expect(aRow?.["conversationId"]).toBe(DEFAULT_ID);
    expect(aRow?.["agentId"]).toBe(A);
    expect(bRow?.["conversationId"]).toBe(DEFAULT_ID);
    expect(bRow?.["agentId"]).toBe(B);
  });

  it("keeps an approval filed under one agent off the other agent's badge", () => {
    const store = seeded([A, B]);

    list(store, A);
    list(store, B);

    store.ingest(approval(DEFAULT_ID, B, "req-b"));

    expect(tabActivity(store, A).approvals).toBe(0);
    expect(tabActivity(store, B).approvals).toBe(1);
  });
});

describe("watching one agent's conversation consumes only that agent's unread", () => {
  it("clears its own count and leaves the other agent's close counted", () => {
    const store = seeded([A, B]);

    list(store, A);
    closeTurn(store, DEFAULT_ID, A, "a-1");
    closeTurn(store, DEFAULT_ID, A, "a-2");

    const off = store.subscribe(
      {
        instanceId: "tab-a",
        selector: "view.tabActivity",
        params: { instanceId: "tab-a", agentId: A, conversationId: DEFAULT_ID },
        active: true,
      },
      () => undefined,
    );

    // The reader is on A's default; entering it empties A's badge.
    expect(tabActivity(store, A).unread).toBe(0);

    // B's default finishes a turn while A's is on screen. It is not A's turn,
    // so the watch must not suppress it.
    list(store, B);
    closeTurn(store, DEFAULT_ID, B, "b-1");

    expect(defaultRow(store, B)?.["unread"]).toBe(1);

    list(store, A);

    expect(defaultRow(store, A)?.["unread"]).toBe(0);

    // A close on the watched pair is not news: it is already on screen.
    closeTurn(store, DEFAULT_ID, A, "a-3");

    expect(defaultRow(store, A)?.["unread"]).toBe(0);

    off();
  });

  it("counts again once the reader leaves", () => {
    const store = seeded([A]);

    list(store, A);
    closeTurn(store, DEFAULT_ID, A, "a-1");

    const off = store.subscribe(
      {
        instanceId: "tab-a",
        selector: "view.tabActivity",
        params: { instanceId: "tab-a", agentId: A, conversationId: DEFAULT_ID },
        active: true,
      },
      () => undefined,
    );

    expect(tabActivity(store, A).unread).toBe(0);

    off();

    closeTurn(store, DEFAULT_ID, A, "a-2");

    expect(defaultRow(store, A)?.["unread"]).toBe(1);
  });
});

describe("a close with no agent identity is left unattributed", () => {
  it("never files it under one of two agents", () => {
    const store = seeded([A, B]);

    list(store, A);
    closeTurn(store, DEFAULT_ID, null, "nameless-1");
    expect(defaultRow(store, A)?.["unread"]).toBe(0);

    list(store, B);
    closeTurn(store, DEFAULT_ID, null, "nameless-2");
    expect(defaultRow(store, B)?.["unread"]).toBe(0);
  });

  it("does not guess the agent whose conversation is on screen", () => {
    const store = seeded([A, B]);

    list(store, A);

    const off = store.subscribe(
      {
        instanceId: "tab-a",
        selector: "view.tabActivity",
        params: { instanceId: "tab-a", agentId: A, conversationId: DEFAULT_ID },
        active: true,
      },
      () => undefined,
    );

    // A is the agent on screen, and a nameless close arrives on `default`. The
    // view is not evidence of authorship: the close stays unattributed instead
    // of being counted under A.
    closeTurn(store, DEFAULT_ID, null, "nameless-1");

    expect(defaultRow(store, A)?.["unread"]).toBe(0);

    list(store, B);

    expect(defaultRow(store, B)?.["unread"]).toBe(0);

    off();
  });

  it("still counts it in a one-agent session, where the owner is the only answer", () => {
    const store = seeded([A]);

    list(store, A);

    closeTurn(store, DEFAULT_ID, null, "nameless-1");

    expect(defaultRow(store, A)?.["unread"]).toBe(1);
  });
});

describe("a legacy watch that names only the conversation", () => {
  it("clears the sole agent's badge in a one-agent session", () => {
    const store = seeded([A]);

    list(store, A);
    closeTurn(store, DEFAULT_ID, A, "a-1");

    const off = store.subscribe(
      {
        instanceId: "tab-legacy",
        selector: "view.tabActivity",
        params: { instanceId: "tab-legacy", conversationId: DEFAULT_ID },
        active: true,
      },
      () => undefined,
    );

    expect(defaultRow(store, A)?.["unread"]).toBe(0);

    off();
  });

  it("does not empty either agent's badge when the id could be two agents'", () => {
    const store = seeded([A, B]);

    list(store, A);
    closeTurn(store, DEFAULT_ID, A, "a-1");

    list(store, B);
    closeTurn(store, DEFAULT_ID, B, "b-1");

    const off = store.subscribe(
      {
        instanceId: "tab-legacy",
        selector: "view.tabActivity",
        params: { instanceId: "tab-legacy", conversationId: DEFAULT_ID },
        active: true,
      },
      () => undefined,
    );

    // The claim names no owner and the snapshot holds two, so emptying either
    // would be a guess. Both counts stay exactly as they were.
    list(store, A);
    expect(defaultRow(store, A)?.["unread"]).toBe(1);

    list(store, B);
    expect(defaultRow(store, B)?.["unread"]).toBe(1);

    off();
  });
});
