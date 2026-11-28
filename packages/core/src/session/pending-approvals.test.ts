/**
 * The pending-approvals view, as a page sees it through a subscription.
 *
 * `view.pendingApprovals` is the one view whose value must not grow with the
 * session: a page subscribes to it so a new request appears without a poll, and
 * the push channel refuses a frame over its ceiling rather than cutting it. So
 * what these cases pin is not just "the value is right" but "the value stays
 * small enough to travel, and it is re-sent when the set changes".
 *
 * Split from the subscription-table suite because it is about one selector's
 * answer rather than about the table's own rules; the two grow for different
 * reasons.
 */

import { describe, expect, it } from "vitest";

import type { SelectResult } from "@haruyuki/protocol";

import { createSessionStore } from "./store.js";

describe("the pending-approvals view is answered from the store", () => {
  /** One device snapshot, as the engine reports what is still waiting. */
  function deviceListing(at: number, requestIds: readonly string[]) {
    return {
      conversationId: "c-1",
      at,
      subagentId: null,
      kind: "state.device",
      value: {
        type: "update_device_status",
        device_status: {
          is_online: true,
          is_processing: false,
          pending_control_requests: requestIds.map((requestId) => ({ request_id: requestId })),
          background_processes: [],
          current_permission_mode: "default",
          current_working_directory: "/repo",
        },
      },
      authorAgentId: "agent-a",
      runtimeAgentId: "agent-a",
    } as never;
  }

  /** A store with one agent, one conversation, and one waiting request. */
  function withApproval(): ReturnType<typeof createSessionStore> {
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a", name: "Agent A" }]);
    store.ingestConversations(
      [{ id: "c-1", agent_id: "agent-a", last_message_at: "2026-11-19T00:00:00.000Z" }],
      { hasMore: false },
    );
    store.ingest({
      conversationId: "c-1",
      at: 1,
      subagentId: null,
      kind: "approval.requested",
      requestId: "req-1",
      body: {
        request: {
          tool_name: "bash",
          input: { command: "ls" },
          tool_call_id: "call-1",
          blocked_path: "/repo/out",
        },
      },
      authorAgentId: "agent-a",
      runtimeAgentId: "agent-a",
    } as never);

    return store;
  }

  it("sends the live set at subscribe, and again when one is answered", () => {
    const store = withApproval();
    const frames: SelectResult[] = [];
    const release = store.subscribe(
      { instanceId: "tab-1", selector: "view.pendingApprovals", params: { agentId: "agent-a" } },
      (result) => frames.push(result),
    );

    // Answered by the store, not by a fixture: the first frame is the waiting
    // row the change filed a moment ago, whole.
    expect(frames).toHaveLength(1);
    expect(frames[0]?.selector).toBe("view.pendingApprovals");
    expect(frames[0]?.value).toMatchObject([
      {
        requestId: "req-1",
        agentId: "agent-a",
        conversationId: "c-1",
        toolName: "bash",
        toolCallId: "call-1",
        blockedPath: "/repo/out",
        state: "pending",
      },
    ]);

    // The engine reports the request, then reports no list entries. It sends that
    // same empty list while a resumed conversation is still restoring its
    // interrupted state, so absence is not a statement that the request stopped
    // waiting. The view keeps the row; only an authoritative replay pass, or this
    // side's own answer, ends it.
    store.ingest(deviceListing(2, ["req-1"]));
    store.ingest(deviceListing(3, []));

    expect(frames.at(-1)?.value).toMatchObject([{ requestId: "req-1", state: "pending" }]);

    // Answering it here is what ends the wait: the answer is sent by this side, so
    // no inbound frame reports it.
    expect(store.resolveApproval("req-1")).toBe(true);

    expect(frames.length).toBeGreaterThan(1);
    expect(frames.at(-1)?.value).toEqual([]);

    release();
  });

  it("is re-run only for the agent it is scoped to", () => {
    const store = withApproval();
    let runs = 0;

    store.subscribe(
      { instanceId: "tab-1", selector: "view.pendingApprovals", params: { agentId: "agent-a" } },
      () => {
        runs += 1;
      },
    );

    // The first frame.
    expect(runs).toBe(1);

    // A conversation arrives and moves nothing this view reads: it is scoped to
    // approvals, for one agent.
    store.ingestConversations(
      [{ id: "c-2", agent_id: "agent-b", last_message_at: "2026-11-19T00:01:00.000Z" }],
      { hasMore: false },
    );

    expect(runs).toBe(1);
  });

  it("publishes live delegated approvals to the root conversation only", () => {
    const store = withApproval();
    const frames: SelectResult[] = [];
    store.subscribe(
      {
        instanceId: "tab-1",
        selector: "view.pendingApprovals",
        params: { agentId: "agent-a", conversationId: "c-1" },
      },
      (result) => frames.push(result),
    );
    store.ingest({
      conversationId: "c-1",
      at: 2,
      subagentId: null,
      kind: "state.subagents",
      value: {
        subagents: [
          {
            subagent_id: "child",
            parent_agent_id: "agent-a",
            conversation_id: "c-child",
            status: "running",
          },
        ],
      },
      authorAgentId: "agent-a",
      runtimeAgentId: "agent-a",
    } as never);

    for (const [conversationId, agentId] of [
      ["c-other", "agent-a"],
      ["c-child", "agent-child"],
    ]) {
      store.ingest({
        conversationId,
        at: 3,
        subagentId: null,
        kind: "approval.requested",
        requestId: `req-${conversationId}`,
        body: { request: { tool_name: "bash", input: {} } },
        authorAgentId: agentId,
        runtimeAgentId: agentId,
      } as never);
    }

    expect(frames.at(-1)?.value).toMatchObject([
      { requestId: "req-1" },
      { requestId: "req-c-child" },
    ]);
  });

  it("is not woken by another agent's request, which is none of this agent's business", () => {
    // The affinity entry scopes this view to one agent's approvals. That scope is
    // only worth having if the publisher can tell one agent's bucket from
    // another's: while every publish rebuilt all buckets, an unrelated agent's
    // request arrived as "approvals moved" here and re-ran the view with the same
    // value. A page would redraw a bar that had not changed, on every request
    // anyone in the session made.
    const store = withApproval();
    const frames: SelectResult[] = [];
    const release = store.subscribe(
      { instanceId: "tab-1", selector: "view.pendingApprovals", params: { agentId: "agent-a" } },
      (result) => frames.push(result),
    );

    expect(frames).toHaveLength(1);

    store.ingestAgents([{ id: "agent-b", name: "Agent B" }]);
    store.ingestConversations(
      [{ id: "c-2", agent_id: "agent-b", last_message_at: "2026-11-19T00:01:00.000Z" }],
      { hasMore: false },
    );
    store.ingest({
      conversationId: "c-2",
      at: 2,
      subagentId: null,
      kind: "approval.requested",
      requestId: "req-b",
      body: { request: { tool_name: "bash", input: {} } },
      authorAgentId: "agent-b",
      runtimeAgentId: "agent-b",
    } as never);

    // Still the one answer the subscribe produced: agent-b's request does not
    // move anything agent-a's bar can see.
    expect(frames).toHaveLength(1);
    expect(frames[0]?.value).toMatchObject([{ requestId: "req-1" }]);

    release();
  });

  it("drops an answered request from the live set without waiting for the engine", () => {
    // The store cannot learn an answer from the engine: the request just stops
    // appearing in later snapshots. Until one arrives, a page reading the live set
    // would keep drawing the bar and the reader could answer twice.
    const store = withApproval();
    const frames: SelectResult[] = [];
    const release = store.subscribe(
      { instanceId: "tab-1", selector: "view.pendingApprovals", params: { agentId: "agent-a" } },
      (result) => frames.push(result),
    );

    expect(frames).toHaveLength(1);

    expect(store.resolveApproval("req-1")).toBe(true);

    // The page is told, and it is told an empty list rather than nothing.
    expect(frames).toHaveLength(2);
    expect(frames.at(-1)?.value).toEqual([]);

    // A second answer for the same request resolves nothing: the row is gone.
    expect(store.resolveApproval("req-1")).toBe(false);

    release();
  });

  it("ignores a resolution for a request the store never held", () => {
    // Inventing a resolved row from an unknown id would put a request nobody asked
    // about into the finished list.
    const store = withApproval();

    expect(store.resolveApproval("req-never-seen")).toBe(false);
  });
});
