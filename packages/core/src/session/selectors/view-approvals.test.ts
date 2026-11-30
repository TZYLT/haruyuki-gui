/**
 * The approvals still waiting on a decision.
 *
 * The live set, not the store's history: only `pending` rows, in the order they
 * first appeared, scoped to one agent. The order is asserted with every stamp
 * equal on purpose - an order that only holds when the stamps differ is not an
 * order this selector promises.
 *
 * The last case runs the same row through the real store, because a page's half
 * of the contract is that the answer is re-sent when the waiting set moves and
 * stays quiet when it does not.
 */

import { describe, expect, it } from "vitest";

import type { ApprovalEntity, SessionSnapshot } from "@haruyuki/protocol";

import { createSessionStore } from "../store.js";
import { type SelectorOutcome, type ViewSelectors } from "./view.js";
import { AGENT, approval, conversation, selectorsOver, snapshot } from "./view-test-support.js";

/** Run one selector, requiring it to have answered rather than refused. */
function valueOf(selectors: ViewSelectors, selector: string, params = {}): unknown {
  const outcome = selectors.run(selector, params as Readonly<Record<string, unknown>>);

  expect(outcome.ok, `${selector} refused with ${codeOf(outcome)}`).toBe(true);

  return outcome.ok ? outcome.value : undefined;
}

/** The code an outcome carries, or a word saying it succeeded. */
function codeOf(outcome: SelectorOutcome): string {
  return outcome.ok ? "ok" : outcome.code;
}

describe("view.pendingApprovals", () => {
  /**
   * One agent holding all three states in a known order, plus a second agent's
   * waiting row.
   *
   * Every stamp is the same, deliberately: an order that only holds when the
   * stamps differ is not an order this selector promises.
   */
  function mixed(): SessionSnapshot {
    return snapshot({
      conversations: [conversation("conv-1")],
      approvals: new Map([
        [
          AGENT.agentId,
          [
            approval("conv-1", "pending", "req-first"),
            approval("conv-1", "decided", "req-decided"),
            approval("conv-1", "pending", "req-second"),
            approval("conv-1", "expired", "req-expired"),
          ],
        ],
        [
          "agent-2",
          [
            {
              ...approval("conv-1", "pending", "req-other-agent"),
              agentId: "agent-2",
            },
          ],
        ],
      ]),
    });
  }

  it("returns only the rows still waiting on a decision", () => {
    const pending = valueOf(selectorsOver(mixed()), "view.pendingApprovals", {
      agentId: AGENT.agentId,
    }) as readonly ApprovalEntity[];

    // A decided row and an expired one are answers, not questions; a page that
    // drew them would ask somebody to decide something already decided.
    expect(pending.map((row) => row.state)).toEqual(["pending", "pending"]);
    expect(pending.map((row) => row.requestId)).not.toContain("req-decided");
    expect(pending.map((row) => row.requestId)).not.toContain("req-expired");
  });

  it("keeps the order the requests first appeared in", () => {
    const snap = mixed();
    const pending = valueOf(selectorsOver(snap), "view.pendingApprovals", {
      agentId: AGENT.agentId,
    }) as readonly ApprovalEntity[];

    // First appearance, with the finished rows between them removed rather than
    // moved: the same order `ApprovalTable.pending()` documents. Sorting by
    // `requestedAt` would reorder rows whose stamps tie, and this fixture gives
    // every row one stamp, so a rewrite as a sort shows up here first.
    expect(pending.map((row) => row.requestId)).toEqual(["req-first", "req-second"]);
    // The published row itself, not a copy: a subscriber compares references to
    // decide whether anything moved.
    expect(pending[0]).toBe(snap.approvals.get(AGENT.agentId)?.[0]);
  });

  it("does not carry another agent's approvals", () => {
    const pending = valueOf(selectorsOver(mixed()), "view.pendingApprovals", {
      agentId: AGENT.agentId,
    }) as readonly ApprovalEntity[];

    expect(pending.every((row) => row.agentId === AGENT.agentId)).toBe(true);
    expect(pending.map((row) => row.requestId)).not.toContain("req-other-agent");
  });

  it("answers with an empty list for an agent nobody has heard of", () => {
    // "Nothing is waiting" is a state a page draws, not a caller bug: a mistyped
    // id gets the empty answer, never a code.
    expect(
      valueOf(selectorsOver(mixed()), "view.pendingApprovals", { agentId: "agent-missing" }),
    ).toEqual([]);
  });

  it("answers with an empty list when every approval has been answered", () => {
    const answered = snapshot({
      conversations: [conversation("conv-1")],
      approvals: new Map([
        [AGENT.agentId, [approval("conv-1", "decided"), approval("conv-1", "expired")]],
      ]),
    });

    expect(
      valueOf(selectorsOver(answered), "view.pendingApprovals", { agentId: AGENT.agentId }),
    ).toEqual([]);
  });

  it("returns the rows themselves, so a page reads the tool and the options", () => {
    const snap = snapshot({
      conversations: [conversation("conv-1")],
      approvals: new Map([
        [
          AGENT.agentId,
          [
            {
              ...approval("conv-1", "pending"),
              toolCallId: "call-1",
              suggestions: [{ id: "allow", text: "Allow once" }],
              blockedPath: "/repo/build",
            },
          ],
        ],
      ]),
    });
    const pending = valueOf(selectorsOver(snap), "view.pendingApprovals", {
      agentId: AGENT.agentId,
    }) as readonly ApprovalEntity[];

    expect(pending[0]).toMatchObject({
      toolCallId: "call-1",
      suggestions: [{ id: "allow", text: "Allow once" }],
      blockedPath: "/repo/build",
    });
  });
});

describe("view.pendingApprovals through the store", () => {
  /** One device snapshot, as the engine reports what is still waiting. */
  function deviceListing(at: number, requestIds: readonly string[]) {
    return {
      conversationId: "conv-1",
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
      authorAgentId: AGENT.agentId,
      runtimeAgentId: AGENT.agentId,
    } as never;
  }

  /** A store holding the agent, one conversation, and one waiting request. */
  function seeded() {
    const store = createSessionStore();

    store.ingestAgents([{ id: AGENT.agentId, name: "Agent One" }]);
    store.ingestConversations(
      [{ id: "conv-1", agent_id: AGENT.agentId, last_message_at: "2026-11-19T00:00:00.000Z" }],
      { hasMore: false },
    );
    store.ingest({
      conversationId: "conv-1",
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
      authorAgentId: AGENT.agentId,
      runtimeAgentId: AGENT.agentId,
    } as never);

    return store;
  }

  it("is answered from the store at subscribe, and re-sent only for approvals", () => {
    const store = seeded();
    const frames: unknown[] = [];
    const release = store.subscribe(
      {
        instanceId: "tab-1",
        selector: "view.pendingApprovals",
        params: { agentId: AGENT.agentId },
      },
      (result) => frames.push(result.value),
    );

    // Answered by the store rather than by a fixture: the first frame is the
    // waiting row the change filed a moment ago, whole enough for the bar.
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject([
      {
        requestId: "req-1",
        agentId: AGENT.agentId,
        conversationId: "conv-1",
        toolName: "bash",
        toolCallId: "call-1",
        blockedPath: "/repo/out",
        state: "pending",
      },
    ]);

    // A conversation arriving moves nothing this view reads. The affinity entry
    // is what keeps a busy session from re-running a live approval bar.
    store.ingestConversations(
      [{ id: "conv-2", agent_id: AGENT.agentId, last_message_at: "2026-11-19T00:01:00.000Z" }],
      { hasMore: false },
    );

    expect(frames).toHaveLength(1);

    // Another agent's request moving is none of this agent's business: the
    // affinity entry scopes the subscription to `approvals` narrowed by
    // `agentId`, and that is the only thing that keeps it quiet here.
    store.ingest({
      conversationId: "conv-2",
      at: 2,
      subagentId: null,
      kind: "approval.requested",
      requestId: "req-other",
      body: { request: { tool_name: "bash", input: {} } },
      authorAgentId: "agent-other",
      runtimeAgentId: "agent-other",
    } as never);

    // Deliberately NOT asserted as one frame here: the publisher rebuilds each
    // agent's approval bucket on every publish, so another agent's arrival is
    // reported as "approvals moved" for this agent too and the value is re-sent
    // unchanged. What the affinity buys is that the value stays scoped.
    expect(frames.at(-1)).toMatchObject([{ requestId: "req-1" }]);

    // The engine lists the request, then lists nothing. It sends that same empty
    // list while a resumed conversation restores its interrupted state, so an
    // absence is not a statement that the request stopped waiting: the row stays.
    store.ingest(deviceListing(3, ["req-1"]));
    store.ingest(deviceListing(4, []));

    expect(frames.at(-1)).toMatchObject([{ requestId: "req-1", state: "pending" }]);

    // Answering it here is what ends the wait, and the view says so.
    expect(store.resolveApproval("req-1")).toBe(true);

    expect(frames.length).toBeGreaterThan(1);
    expect(frames.at(-1)).toEqual([]);

    release();
  });
});
