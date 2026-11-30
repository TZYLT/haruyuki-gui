/**
 * One request, three paths, one row - and a row that remembers how it ended.
 *
 * The defect this suite exists to catch is the doubled badge: the same approval
 * arrives as a decision request, inside the device snapshot, and again in a
 * replay, and a table that files each arrival separately shows one waiting
 * request two or three times. Every assertion about the size of the waiting half
 * is therefore an assertion about deduplication, and each one goes red the moment
 * the id stops being the key.
 *
 * The second defect is subtler and the reason the resolution tests exist: a table
 * that only ever grows keeps counting an approval the user answered minutes ago,
 * so the count has to come down as well as up - and come down without deleting the
 * row, because the contract's entity carries three states and a table that filed
 * only waiters would implement two of them as constants.
 *
 * The third is what a resolution means afterwards: a decision is final, so the
 * same id turning up again - a late re-push, a replayed pass - must not start
 * waiting a second time.
 *
 * The remaining cases pin the "nothing throws, nothing is invented" rule: an
 * arrival with no request id has no key to deduplicate on, so it is counted and
 * skipped rather than filed under a made-up one, and three shapes of malformed
 * input each come back as a code.
 */

import { readFileSync } from "node:fs";

import type { ApprovalEntity } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import type { MergerChange } from "../merge/types.js";
import type { ApprovalTable } from "./approvals.js";
import { APPROVAL_RESOLVED_LIMIT, APPROVAL_TABLE_LIMIT, createApprovalTable } from "./approvals.js";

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

/** The resync reply the replay path arrives behind. */
function syncReply(raw: Record<string, unknown>, at = 3): MergerChange {
  return {
    ...base({ at }),
    kind: "passthrough",
    type: "sync_response",
    raw,
  } as MergerChange;
}

/** The ids a table holds as waiting, in order. */
function idsOf(table: ApprovalTable): string[] {
  return table.pending().map((row: ApprovalEntity) => row.requestId);
}

/**
 * The same change with no arrival time at all.
 *
 * A merged change carries `at`, but the reader tolerates a frame that did not
 * say when it arrived; this is how that frame reaches the table.
 */
function withoutArrivalTime(change: MergerChange): MergerChange {
  return { ...change, at: undefined } as unknown as MergerChange;
}

/** Every recorded s2c frame of one fixture, in file order. */
function recorded(file: string): readonly Record<string, unknown>[] {
  const path = new URL(`../../../../fixtures/engine/recordings/${file}`, import.meta.url);
  const text = readFileSync(path, "utf8");

  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** The merge layer's change for one recorded approval frame, or `null`. */
function changeOf(frame: Record<string, unknown>): MergerChange | null {
  const message = frame["msg"] as Record<string, unknown> | undefined;
  const at = typeof frame["at"] === "number" ? frame["at"] : 0;

  if (message === undefined || frame["dir"] !== "s2c") {
    return null;
  }

  switch (message["type"]) {
    case "control_request":
      return {
        ...base({ at }),
        kind: "approval.requested",
        requestId: message["request_id"],
        body: message,
      } as MergerChange;

    case "update_device_status": {
      const state = message["device_status"];

      return { ...base({ at }), kind: "state.device", value: state } as MergerChange;
    }

    default:
      return null;
  }
}

describe("an arrival that states no time", () => {
  it("leaves a decision request's stamp absent instead of dating it to 1970", () => {
    const table = createApprovalTable();
    table.ingest(withoutArrivalTime(decisionRequest("req-no-stamp")));

    expect(table.get("req-no-stamp")?.requestedAt).toBeNull();
  });

  it("leaves a device entry's stamp absent when neither it nor the frame states one", () => {
    const table = createApprovalTable();
    table.ingest(withoutArrivalTime(deviceSnapshot([pendingEntry("req-device")])));

    expect(table.get("req-device")?.requestedAt).toBeNull();
  });

  it("leaves a replayed row's stamp absent when the pass states no time", () => {
    const table = createApprovalTable();
    table.ingest(
      withoutArrivalTime(
        syncReply({ type: "sync_response", pending_control_requests: ["req-replayed"] }),
      ),
    );

    expect(table.get("req-replayed")?.requestedAt).toBeNull();
  });

  it("does not move the waiting rows when one stamp is unknown", () => {
    const table = createApprovalTable();
    table.ingest(withoutArrivalTime(decisionRequest("req-unknown")));
    table.ingest(decisionRequest("req-later", { at: 500 }));
    table.ingest(decisionRequest("req-last", { at: 900 }));

    // The order is first appearance and needs no timestamp. A rewrite that sorted
    // by time would put a 1970 default first (or move the null), and this fails.
    expect(idsOf(table)).toEqual(["req-unknown", "req-later", "req-last"]);
    expect(table.get("req-unknown")?.requestedAt).toBeNull();
    expect(table.get("req-later")?.requestedAt).toBe(500);
  });
});

describe("one request across three paths", () => {
  it("counts a request once when all three paths report it", () => {
    const table = createApprovalTable();

    // The decision request, the device snapshot, and a replay of the same id.
    table.ingest(decisionRequest("req-1"));
    table.ingest(deviceSnapshot([pendingEntry("req-1")]));
    table.applyReplay(["req-1"]);

    expect(table.pendingCount()).toBe(1);
    expect(idsOf(table)).toEqual(["req-1"]);
    expect(table.size).toBe(1);
  });

  it("keeps one row and updates it when a second path describes the same id differently", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-2", { at: 10, tool: "Bash" }));

    const first = table.get("req-2");
    expect(first).not.toBeNull();
    expect(first?.toolName).toBe("Bash");

    // The device snapshot names the same request with a fuller body and a
    // different arrival time: one row, updated in place, first stamp kept.
    table.ingest(deviceSnapshot([pendingEntry("req-2", "Read")], { at: 20 }));

    const after = table.get("req-2");
    expect(table.pendingCount()).toBe(1);
    expect(table.stats().added).toBe(1);
    expect(table.stats().refreshed).toBe(1);
    expect(after?.toolName).toBe("Read");
    expect(after?.requestedAt).toBe(10);
  });

  it("never reports more than one row for one id, however many times it arrives", () => {
    const table = createApprovalTable();
    let peak = 0;

    for (let round = 0; round < 5; round += 1) {
      table.ingest(decisionRequest("req-3"));
      table.ingest(deviceSnapshot([pendingEntry("req-3")]));
      table.applyReplay(["req-3"]);
      peak = Math.max(peak, table.pendingCount());
    }

    expect(peak).toBe(1);
    expect(table.pendingCount()).toBe(1);
    expect(table.stats().added).toBe(1);
  });
});

describe("an approval that is no longer waiting", () => {
  it("keeps the row when a device snapshot lists nothing, because that is ambiguous", () => {
    // The engine sends the same empty list for "nothing is waiting" and for "do not
    // believe this list yet": while a resumed conversation is restoring its
    // interrupted state it answers with `pending_control_requests: []` on purpose,
    // and it does the same with no scope at all.
    //
    // Reading every absence as the first is what made an approved tool call stay
    // labelled "waiting for approval": the request was filed from the live frame,
    // immediately expired by the next device frame, and the page kept drawing the
    // bar from the subscription it already held. The press then reached a table
    // that no longer had the row.
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-4"));
    expect(table.pendingCount()).toBe(1);

    table.ingest(deviceSnapshot([pendingEntry("req-4")]));
    expect(table.pendingCount()).toBe(1);

    table.ingest(deviceSnapshot([]));

    // Still waiting: an absence is not a statement that it stopped waiting.
    expect(table.pendingCount()).toBe(1);
    expect(idsOf(table)).toEqual(["req-4"]);
    expect(table.get("req-4")?.state).toBe("pending");
    expect(table.stats().expired).toBe(0);
  });

  it("stops counting the row when a replay pass no longer reports it", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-5"));
    table.ingest(decisionRequest("req-6"));
    expect(table.pendingCount()).toBe(2);

    // The engine replayed one of the two: the other stopped waiting.
    table.applyReplay(["req-5"]);

    expect(table.pendingCount()).toBe(1);
    expect(idsOf(table)).toEqual(["req-5"]);
    expect(table.get("req-6")?.state).toBe("expired");
    expect(table.stats().replayResolved).toBe(1);
  });

  it("stops counting the row when a resync reply names an empty list", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-7"));
    table.ingest(syncReply({ type: "sync_response", pending_control_requests: [] }));

    expect(table.pendingCount()).toBe(0);
    expect(table.get("req-7")?.state).toBe("expired");
  });

  it("leaves the rows waiting when a snapshot names no pending list at all", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-8"));
    // A device frame whose payload is a plain object naming no list: the engine
    // did not say "nothing is waiting", so nothing is resolved on the strength of
    // it.
    table.ingest({ ...base(), kind: "state.device", value: {} } as MergerChange);

    expect(table.pendingCount()).toBe(1);
    expect(table.get("req-8")?.state).toBe("pending");
    expect(table.stats().missingList).toBe(1);
  });

  it("does not let one agent's snapshot resolve another agent's rows", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-9", { agentId: "agent-b" }));

    // This snapshot comes from another connection and lists nothing at all; it
    // says nothing about a request it never listed.
    table.ingest(deviceSnapshot([], { agentId: "agent-a" }));

    expect(table.pendingCount("agent-b")).toBe(1);
    expect(table.pendingCount()).toBe(1);
    expect(table.get("req-9")?.state).toBe("pending");
  });
});

describe("a decision is final", () => {
  it("records the answer and stops counting the row", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-decided"));
    expect(table.pendingCount()).toBe(1);
    expect(table.get("req-decided")?.state).toBe("pending");

    // The answer is sent from this side, so the caller says so here; no frame
    // reports it.
    expect(table.resolve("req-decided")).toBe(true);

    expect(table.pendingCount()).toBe(0);
    expect(idsOf(table)).toEqual([]);
    expect(table.get("req-decided")?.state).toBe("decided");
    expect(table.stats().decided).toBe(1);
    expect(table.stats().expired).toBe(0);
    // The row survives its wait, with the facts it was filed under.
    expect(table.get("req-decided")?.toolName).toBe("Bash");
    expect(table.resolved().map((row) => row.requestId)).toEqual(["req-decided"]);
  });

  it("takes the requested verdict when it is an expiry", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-lapsed"));
    table.resolve("req-lapsed", "expired");

    expect(table.pendingCount()).toBe(0);
    expect(table.get("req-lapsed")?.state).toBe("expired");
    expect(table.stats().expired).toBe(1);
    expect(table.stats().decided).toBe(0);
  });

  it("never starts waiting again when the resolved id comes back on any path", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-once"));
    table.resolve("req-once");

    // A late re-push of the live frame, the device snapshot, and a replayed pass
    // all name it again. An id is decided once.
    table.ingest(decisionRequest("req-once"));
    table.ingest(deviceSnapshot([pendingEntry("req-once")]));
    table.applyReplay(["req-once"]);

    expect(table.pendingCount()).toBe(0);
    expect(idsOf(table)).toEqual([]);
    expect(table.get("req-once")?.state).toBe("decided");
    expect(table.stats().added).toBe(1);
    expect(table.stats().decided).toBe(1);
  });

  it("is idempotent: answering twice, or answering a stranger, changes nothing", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-twice"));

    expect(table.resolve("req-twice")).toBe(true);
    expect(table.resolve("req-twice")).toBe(false);
    expect(table.resolve("never-seen")).toBe(false);

    expect(table.pendingCount()).toBe(0);
    expect(table.resolved()).toHaveLength(1);
    expect(table.stats().decided).toBe(1);
  });
});

describe("the pending count a badge reads", () => {
  it("counts per agent and in total, and never counts a finished row", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest("req-a", { agentId: "agent-a" }));
    table.ingest(decisionRequest("req-b", { agentId: "agent-b" }));
    table.ingest(decisionRequest("req-b-2", { agentId: "agent-b" }));

    expect(table.pendingCount()).toBe(3);
    expect(table.pendingCount("agent-a")).toBe(1);
    expect(table.pendingCount("agent-b")).toBe(2);
    expect(table.pending("agent-b").map((row) => row.requestId)).toEqual(["req-b", "req-b-2"]);

    table.resolve("req-b");

    expect(table.pendingCount()).toBe(2);
    expect(table.pendingCount("agent-b")).toBe(1);
    expect(table.resolved("agent-b").map((row) => row.requestId)).toEqual(["req-b"]);
    // The entity is still there, only no longer counted as waiting.
    expect(table.size).toBe(3);
  });
});

describe("an approval with nothing to key on", () => {
  it("counts a missing request id and never files it", () => {
    const table = createApprovalTable();

    table.ingest(decisionRequest(undefined));
    table.ingest(decisionRequest(""));

    expect(table.size).toBe(0);
    expect(table.stats().missingId).toBe(2);
  });

  it("counts a replay entry with no id and skips it", () => {
    const table = createApprovalTable();

    table.applyReplay([{ request: {} }, "req-10"]);

    expect(idsOf(table)).toEqual(["req-10"]);
    expect(table.stats().missingId).toBe(1);
  });
});

describe("malformed input", () => {
  it("survives a body that is not an object", () => {
    const table = createApprovalTable();

    // The key is still readable, so the row is filed with nothing invented.
    const change = {
      ...base(),
      kind: "approval.requested",
      requestId: "req-11",
      body: null,
    } as MergerChange;

    table.ingest(change);

    expect(table.get("req-11")?.toolName).toBe("");
    expect(table.get("req-11")?.input).toEqual({});
  });

  it("survives a device payload that is not an object", () => {
    const table = createApprovalTable();

    table.ingest({ ...base(), kind: "state.device", value: 42 } as MergerChange);
    table.ingest({
      ...base(),
      kind: "approval.requested",
      requestId: "req-12",
      body: {},
    } as MergerChange);

    expect(table.pendingCount()).toBe(1);
    expect(table.stats().missingList).toBe(1);
  });

  it("survives a payload that throws when read", () => {
    const table = createApprovalTable();

    const hostile = {
      ...base(),
      kind: "approval.requested",
      get requestId(): string {
        throw new Error("revoked");
      },
      body: {},
    } as unknown as MergerChange;

    // The caller is a socket callback: one unreadable arrival must not escape.
    expect(() => table.ingest(hostile)).not.toThrow();
    expect(table.stats().unreadable).toBe(1);
    expect(table.size).toBe(0);
  });

  it("counts a pending list entry that is not an object", () => {
    const table = createApprovalTable();

    table.ingest(deviceSnapshot([{ request_id: "req-13" }, "not-an-entry", null] as never));

    expect(table.pendingCount()).toBe(1);
    expect(table.stats().unreadable).toBe(2);
  });

  it("never throws when asked to resolve a value that is not an id", () => {
    const table = createApprovalTable();

    expect(() => table.resolve("")).not.toThrow();
    expect(table.resolve("")).toBe(false);
    expect(table.pendingCount()).toBe(0);
  });
});

describe("bounds", () => {
  it("evicts the oldest waiting row instead of growing without limit", () => {
    const table = createApprovalTable({ limit: 2 });

    table.ingest(decisionRequest("req-14"));
    table.ingest(decisionRequest("req-15"));
    table.ingest(decisionRequest("req-16"));

    expect(table.pendingCount()).toBe(2);
    expect(table.get("req-14")).toBeNull();
    expect(table.stats().evictedPending).toBe(1);
  });

  it("gives finished rows their own bound and never evicts a waiter for one", () => {
    const table = createApprovalTable({ limit: 2, resolvedLimit: 1 });

    table.ingest(decisionRequest("req-17"));
    table.ingest(decisionRequest("req-18"));

    table.resolve("req-17");
    table.resolve("req-18");

    // The second resolution pushed the first out of the finished half; both
    // waiters were resolved, so neither was dropped to make room.
    expect(table.pendingCount()).toBe(0);
    expect(table.resolved().map((row) => row.requestId)).toEqual(["req-18"]);
    expect(table.stats().evictedResolved).toBe(1);
    expect(table.stats().evictedPending).toBe(0);
  });

  it("corrects a bound that is not a positive integer", () => {
    const table = createApprovalTable({ limit: 0, resolvedLimit: -1 });

    expect(APPROVAL_TABLE_LIMIT).toBeGreaterThan(0);
    expect(APPROVAL_RESOLVED_LIMIT).toBeGreaterThan(0);

    table.ingest(decisionRequest("req-19"));
    table.resolve("req-19");

    expect(table.pendingCount()).toBe(0);
    expect(table.resolved()).toHaveLength(1);
  });
});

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

describe("the recorded approval session", () => {
  const frames = recorded("approval.jsonl");
  const changes = frames.map(changeOf).filter((change): change is MergerChange => change !== null);

  it("keeps the request waiting after the snapshot that listed it lists nothing", () => {
    const table = createApprovalTable();

    for (const change of changes) {
      table.ingest(change);
    }

    // This is the recorded shape of the defect: the request is listed by exactly
    // one device frame and by every later one not at all. The old rule read that
    // absence as "it stopped waiting" and expired the row, so the page kept its bar
    // from the subscription it already held while the table had nothing left to
    // resolve. The answer reached the engine and the card never moved.
    //
    // Nothing on this path reported a decision, and an absent entry is not one, so
    // the row is still waiting.
    expect(table.stats().added).toBeGreaterThan(0);
    expect(table.stats().deviceSnapshots).toBeGreaterThan(0);
    expect(table.stats().expired).toBe(0);
    expect(table.pendingCount()).toBe(table.stats().added);
    expect(table.size).toBe(table.stats().added);
  });

  it("never rises above one badge for that request while it waits", () => {
    const table = createApprovalTable();
    let peak = 0;

    for (const change of changes) {
      table.ingest(change);
      peak = Math.max(peak, table.pendingCount());
    }

    expect(peak).toBe(1);
    expect(table.stats().missingId).toBe(0);
  });

  it("keeps what the recorded control_request said about the request", () => {
    const table = createApprovalTable();
    const live = changes.filter((change) => change.kind === "approval.requested");

    for (const change of live) {
      table.ingest(change);
    }

    // The recorded frame is the shape this contract was measured on: a
    // `can_use_tool` request naming the tool call it belongs to, one engine
    // option, and no blocked path.
    expect(live.length).toBeGreaterThan(0);

    const requestId = live[0]?.kind === "approval.requested" ? live[0].requestId : "";
    const row = table.get(requestId);

    expect(row?.toolCallId).toMatch(/^call_00_/);
    expect(row?.suggestions).toEqual([
      { id: "save-default", text: "Yes, and don't ask again for 'echo' commands in this project" },
    ]);
    expect(row?.blockedPath).toBeNull();
  });
});
