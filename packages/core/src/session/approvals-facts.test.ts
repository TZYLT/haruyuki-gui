/**
 * What the table publishes about a request, and what a later arrival may change.
 *
 * The approval bar renders three fields the frame carries: the tool call the
 * request belongs to, the engine's own answer options, and the path it reports
 * blocked. This suite pins those three, because the failure they cause is silent:
 * a dropped option is a button that is not there, and an option invented from a
 * half-readable entry is a button that answers something the engine never offered.
 *
 * It also pins the refresh rule, which is the subtler half. A frame that does not
 * mention a field says nothing about it and must leave the reading alone, while a
 * frame that carries an empty list says the engine offered nothing and must
 * replace it. Collapsing the two either wipes the buttons on a path that does not
 * describe them (a replayed bare id, a device entry with no nested request) or
 * keeps options the engine has already withdrawn.
 *
 * The table's own contract - deduplication across the three paths, resolution,
 * bounds, malformed input - is `approvals.test.ts`.
 */

import { describe, expect, it } from "vitest";

import type { MergerChange } from "../merge/types.js";
import { createApprovalTable } from "./approvals.js";

/** The fields every change carries. */
function base(overrides: Partial<MergerChange> = {}): Record<string, unknown> {
  return {
    authorAgentId: "agent-a",
    runtimeAgentId: "agent-a",
    subagentId: null,
    conversationId: "default",
    at: 1,
    ...overrides,
  };
}

/** The three body fields the approval bar reads, as a frame may spell them. */
type WireFacts = {
  /** Omitted entirely when the frame carries no such key. */
  readonly toolCallId?: string | null;
  /** A list, an empty list, or omitted when the key is absent. */
  readonly suggestions?: readonly { readonly id: string; readonly text: string }[];
  readonly blockedPath?: string | null;
};

/**
 * A `control_request` frame as the merge layer would hand it over.
 *
 * `wire` says which of the three fields the frame actually carries: a key that
 * is absent from the object is a frame that said nothing about that field, which
 * is a different fact from a key holding `null` or `[]`.
 */
function decisionRequest(
  requestId: string | undefined,
  options: {
    readonly at?: number;
    readonly tool?: string;
    readonly agentId?: string;
  } & WireFacts = {},
): MergerChange {
  const request: Record<string, unknown> = {
    subtype: "can_use_tool",
    tool_name: options.tool ?? "Bash",
    input: { command: "echo hi" },
  };

  if ("toolCallId" in options) {
    request["tool_call_id"] = options.toolCallId;
  }

  if ("suggestions" in options) {
    request["permission_suggestions"] = options.suggestions;
  }

  if ("blockedPath" in options) {
    request["blocked_path"] = options.blockedPath;
  }

  return {
    ...base({
      at: options.at ?? 1,
      authorAgentId: options.agentId ?? "agent-a",
      runtimeAgentId: options.agentId ?? "agent-a",
    }),
    kind: "approval.requested",
    requestId,
    body: {
      type: "control_request",
      request_id: "should-not-be-the-key",
      request,
    },
  } as MergerChange;
}

/** One entry in a device snapshot's pending list. */
function pendingEntry(
  requestId: string,
  tool = "Bash",
  wire: WireFacts = {},
): Record<string, unknown> {
  const request: Record<string, unknown> = {
    subtype: "can_use_tool",
    tool_name: tool,
    input: { command: "echo hi" },
  };

  if ("toolCallId" in wire) {
    request["tool_call_id"] = wire.toolCallId;
  }

  if ("suggestions" in wire) {
    request["permission_suggestions"] = wire.suggestions;
  }

  if ("blockedPath" in wire) {
    request["blocked_path"] = wire.blockedPath;
  }

  return { request_id: requestId, request };
}

/** A `state.device` change carrying a pending list. */
function deviceSnapshot(
  entries: readonly Record<string, unknown>[],
  options: { readonly at?: number; readonly agentId?: string } = {},
): MergerChange {
  return {
    ...base({
      at: options.at ?? 2,
      authorAgentId: options.agentId ?? "agent-a",
      runtimeAgentId: options.agentId ?? "agent-a",
    }),
    kind: "state.device",
    value: { device_status: { is_online: true, pending_control_requests: entries } },
  } as MergerChange;
}
describe("what the engine said about the request", () => {
  it("keeps the tool call, the engine's own options and the blocked path", () => {
    const table = createApprovalTable();

    table.ingest(
      decisionRequest("req-wire", {
        toolCallId: "call_00_abc",
        suggestions: [
          { id: "save-default", text: "Yes, and don't ask again for 'echo' commands" },
          { id: "allow-once", text: "Yes" },
        ],
        blockedPath: "/work/project/notes.txt",
      }),
    );

    const row = table.get("req-wire");

    expect(row?.toolCallId).toBe("call_00_abc");
    expect(row?.suggestions).toEqual([
      { id: "save-default", text: "Yes, and don't ask again for 'echo' commands" },
      { id: "allow-once", text: "Yes" },
    ]);
    expect(row?.blockedPath).toBe("/work/project/notes.txt");
  });

  it("keeps the engine's order rather than sorting or de-duplicating", () => {
    const table = createApprovalTable();

    // The order is the engine's answer order, so a page renders it as sent. A
    // sort here would be this layer deciding which answer is the obvious one.
    table.ingest(
      decisionRequest("req-order", {
        suggestions: [
          { id: "z-last", text: "Third" },
          { id: "a-first", text: "First" },
          { id: "m-middle", text: "Second" },
        ],
      }),
    );

    expect(table.get("req-order")?.suggestions.map((s) => s.id)).toEqual([
      "z-last",
      "a-first",
      "m-middle",
    ]);
  });

  it("publishes an empty list, never null, when the frame carries no options", () => {
    const table = createApprovalTable();

    // The key is absent from this frame entirely.
    table.ingest(decisionRequest("req-no-options"));

    const row = table.get("req-no-options");

    expect(row?.suggestions).toEqual([]);
    expect(row?.suggestions).not.toBeNull();
    expect(row?.toolCallId).toBeNull();
    expect(row?.blockedPath).toBeNull();
  });

  it("publishes an empty list when the engine offers an empty list", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-explicit-empty", { suggestions: [] }));

    expect(table.get("req-explicit-empty")?.suggestions).toEqual([]);
  });

  it("drops an option it cannot send back rather than inventing one", () => {
    const table = createApprovalTable();

    // An entry without an id is not an answer anybody could send; an entry
    // without text has nothing to render. Both are skipped, the good one stays.
    table.ingest(
      decisionRequest("req-partial", {
        suggestions: [
          { id: "save-default", text: "Yes, and don't ask again" },
          { id: "", text: "no id" },
          { id: "no-text", text: "" },
          { text: "no id at all" },
        ] as readonly { readonly id: string; readonly text: string }[],
      }),
    );

    expect(table.get("req-partial")?.suggestions).toEqual([
      { id: "save-default", text: "Yes, and don't ask again" },
    ]);
  });

  it("reads the three fields off a device snapshot entry too", () => {
    const table = createApprovalTable();

    table.ingest(
      deviceSnapshot([
        pendingEntry("req-snap", "Bash", {
          toolCallId: "call_00_snap",
          suggestions: [{ id: "save-default", text: "Always" }],
          blockedPath: "/work/blocked",
        }),
      ]),
    );

    const row = table.get("req-snap");

    expect(row?.toolCallId).toBe("call_00_snap");
    expect(row?.suggestions).toEqual([{ id: "save-default", text: "Always" }]);
    expect(row?.blockedPath).toBe("/work/blocked");
  });
});

describe("a later refresh of the same request", () => {
  it("takes the newest reading of the three fields", () => {
    const table = createApprovalTable();

    table.ingest(
      decisionRequest("req-refresh", {
        toolCallId: "call_00_first",
        suggestions: [{ id: "save-default", text: "First wording" }],
        blockedPath: null,
      }),
    );

    table.ingest(
      deviceSnapshot([
        pendingEntry("req-refresh", "Bash", {
          toolCallId: "call_00_second",
          suggestions: [{ id: "save-default", text: "Second wording" }],
          blockedPath: "/work/now-blocked",
        }),
      ]),
    );

    const row = table.get("req-refresh");

    expect(row?.toolCallId).toBe("call_00_second");
    expect(row?.suggestions).toEqual([{ id: "save-default", text: "Second wording" }]);
    expect(row?.blockedPath).toBe("/work/now-blocked");
    // Identity and arrival stamp still come from the first sighting.
    expect(row?.requestedAt).toBe(1);
    expect(table.pendingCount()).toBe(1);
  });

  it("replaces the options when a later frame says the engine offered none", () => {
    const table = createApprovalTable();

    table.ingest(
      decisionRequest("req-emptied", {
        suggestions: [{ id: "save-default", text: "Yes, and don't ask again" }],
      }),
    );

    // An empty list is a fact: the engine looked and had nothing to offer.
    table.ingest(deviceSnapshot([pendingEntry("req-emptied", "Bash", { suggestions: [] })]));

    expect(table.get("req-emptied")?.suggestions).toEqual([]);
  });

  it("keeps the options when a later frame does not mention them at all", () => {
    const table = createApprovalTable();

    table.ingest(
      decisionRequest("req-kept", {
        toolCallId: "call_00_kept",
        suggestions: [{ id: "save-default", text: "Yes, and don't ask again" }],
        blockedPath: "/work/kept",
      }),
    );

    // A replayed bare id describes nothing about the request; the options it
    // did not mention are not the same fact as "the engine offered none", so
    // they survive. This is what keeps the buttons from flickering away on a
    // path that simply does not carry them.
    table.applyReplay(["req-kept"]);

    const row = table.get("req-kept");

    expect(row?.suggestions).toEqual([{ id: "save-default", text: "Yes, and don't ask again" }]);
    expect(row?.toolCallId).toBe("call_00_kept");
    expect(row?.blockedPath).toBe("/work/kept");
  });

  it("keeps the options when a snapshot entry carries no nested request", () => {
    const table = createApprovalTable();

    table.ingest(
      decisionRequest("req-bare", {
        suggestions: [{ id: "save-default", text: "Yes, and don't ask again" }],
      }),
    );

    table.ingest(deviceSnapshot([{ request_id: "req-bare" }]));

    expect(table.get("req-bare")?.suggestions).toEqual([
      { id: "save-default", text: "Yes, and don't ask again" },
    ]);
  });

  it("carries the three fields into the finished row", () => {
    const table = createApprovalTable();

    table.ingest(
      decisionRequest("req-finished", {
        toolCallId: "call_00_done",
        suggestions: [{ id: "save-default", text: "Yes, and don't ask again" }],
        blockedPath: "/work/done",
      }),
    );
    table.resolve("req-finished");

    const row = table.get("req-finished");

    expect(row?.state).toBe("decided");
    expect(row?.toolCallId).toBe("call_00_done");
    expect(row?.suggestions).toHaveLength(1);
    expect(row?.blockedPath).toBe("/work/done");
  });
});
