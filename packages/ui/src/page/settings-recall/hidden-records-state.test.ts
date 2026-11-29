/**
 * The hidden-record guards, tested without React.
 *
 * The important case is the mixed answer: one row for the requested agent and
 * one for another. Filtering would draw a shorter list that still looks
 * trustworthy; the guard must refuse the whole answer so the scope bug is
 * visible.
 */

import { describe, expect, it } from "vitest";

import {
  HIDDEN_SCOPE_MISMATCH,
  hiddenListStateOf,
  hiddenTranscriptStateOf,
  initialHiddenRecordsState,
} from "./hidden-records-state.js";
import { hiddenRecord, hiddenSummary } from "./test-fixtures.js";

describe("initial hidden-record state", () => {
  it("does not claim to be loading when no agent is selected", () => {
    const state = initialHiddenRecordsState("");

    expect(state.list.kind).toBe("no-agent");
    expect(state.listBusy).toBe(false);
  });

  it("starts loading for a selected agent", () => {
    const state = initialHiddenRecordsState("agent-a");

    expect(state.list.kind).toBe("loading");
    expect(state.listBusy).toBe(true);
  });
});

describe("hidden list guard", () => {
  it("accepts a list of the requested agent", () => {
    const state = hiddenListStateOf("agent-a", {
      ok: true,
      conversations: [hiddenSummary({ id: "conversation-hidden-1" })],
    });

    expect(state.kind).toBe("ready");
  });

  it("draws an empty list as empty, not as an error", () => {
    expect(hiddenListStateOf("agent-a", { ok: true, conversations: [] }).kind).toBe("empty");
  });

  it("refuses the whole answer when one row belongs to another agent", () => {
    const state = hiddenListStateOf("agent-a", {
      ok: true,
      conversations: [
        hiddenSummary({ id: "one", agentId: "agent-a" }),
        hiddenSummary({ id: "two", agentId: "agent-b" }),
      ],
    });

    expect(state.kind).toBe("error");
    if (state.kind === "error") expect(state.error.code).toBe(HIDDEN_SCOPE_MISMATCH);
  });

  it("keeps a transport failure's own code and text", () => {
    const state = hiddenListStateOf("agent-a", {
      ok: false,
      error: { code: "NOT_CONNECTED", message: "the engine is not connected" },
    });

    expect(state).toEqual({
      kind: "error",
      error: { code: "NOT_CONNECTED", message: "the engine is not connected" },
    });
  });
});

describe("hidden record guard", () => {
  it("accepts the requested conversation of the requested agent", () => {
    const state = hiddenTranscriptStateOf("agent-a", "conversation-hidden-1", {
      ok: true,
      conversation: hiddenRecord(),
    });

    expect(state.kind).toBe("ready");
  });

  it("refuses a record for another agent", () => {
    const state = hiddenTranscriptStateOf("agent-a", "conversation-hidden-1", {
      ok: true,
      conversation: hiddenRecord({ agentId: "agent-b" }),
    });

    expect(state.kind).toBe("error");
    if (state.kind === "error") expect(state.error.code).toBe(HIDDEN_SCOPE_MISMATCH);
  });

  it("refuses a record for another conversation of the same agent", () => {
    const state = hiddenTranscriptStateOf("agent-a", "conversation-hidden-1", {
      ok: true,
      conversation: hiddenRecord({ id: "conversation-hidden-2" }),
    });

    expect(state.kind).toBe("error");
    if (state.kind === "error") expect(state.error.code).toBe(HIDDEN_SCOPE_MISMATCH);
  });
});
