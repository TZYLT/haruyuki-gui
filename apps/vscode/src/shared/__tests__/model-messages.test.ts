/**
 * The model family's readers, on their own.
 *
 * The host and the page each read these messages, and a field name either side
 * spells differently is a message nobody receives. These cases pin the shapes
 * and, just as importantly, what an unreadable message means: the readers are
 * total, so anything that is not the family they know is `null` rather than a
 * throw on a webview's message event.
 */

import { describe, expect, it } from "vitest";

import {
  MODEL_REQUEST_ID_LIMIT,
  MODEL_REQUEST_KIND,
  MODEL_RESET_KIND,
  MODEL_RESULT_KIND,
  MODEL_WRITING_KIND,
  readModelRequest,
  readModelReset,
  readModelResult,
  readModelWriting,
} from "../model-messages.js";

describe("model requests", () => {
  it("reads the three actions", () => {
    expect(readModelRequest({ kind: MODEL_REQUEST_KIND, requestId: "r1", action: "read" })).toEqual(
      { kind: MODEL_REQUEST_KIND, requestId: "r1", action: "read" },
    );
    expect(readModelRequest({ kind: MODEL_REQUEST_KIND, requestId: "r2", action: "list" })).toEqual(
      { kind: MODEL_REQUEST_KIND, requestId: "r2", action: "list" },
    );

    const selection = { model_id: "row-1", model_handle: "provider/model" };

    expect(
      readModelRequest({ kind: MODEL_REQUEST_KIND, requestId: "r3", action: "write", selection }),
    ).toEqual({ kind: MODEL_REQUEST_KIND, requestId: "r3", action: "write", selection });
  });

  it("leaves the selection unchecked for the engine reader", () => {
    expect(
      readModelRequest({
        kind: MODEL_REQUEST_KIND,
        requestId: "r3",
        action: "write",
        selection: "not a row",
      }),
    ).toMatchObject({ action: "write", selection: "not a row" });
  });

  it("refuses a request it could not answer", () => {
    expect(readModelRequest({ kind: MODEL_REQUEST_KIND, action: "read" })).toBeNull();
    expect(
      readModelRequest({ kind: MODEL_REQUEST_KIND, requestId: "", action: "read" }),
    ).toBeNull();
    expect(
      readModelRequest({
        kind: MODEL_REQUEST_KIND,
        requestId: "x".repeat(MODEL_REQUEST_ID_LIMIT + 1),
        action: "read",
      }),
    ).toBeNull();
    expect(
      readModelRequest({ kind: MODEL_REQUEST_KIND, requestId: "r4", action: "reset" }),
    ).toBeNull();
    expect(readModelRequest({ kind: MODEL_RESULT_KIND, requestId: "r5", result: {} })).toBeNull();
    expect(readModelRequest(null)).toBeNull();
  });
});

describe("model answers", () => {
  it("reads a reading, a catalogue and a refusal", () => {
    expect(
      readModelResult({
        kind: MODEL_RESULT_KIND,
        requestId: "r1",
        result: { ok: true, value: { handle: "m", effort: null, scope: "agent" } },
      }),
    ).toMatchObject({ requestId: "r1", result: { ok: true } });

    expect(
      readModelResult({
        kind: MODEL_RESULT_KIND,
        requestId: "r2",
        result: { ok: true, value: [] },
      }),
    ).toMatchObject({ requestId: "r2", result: { ok: true } });

    expect(
      readModelResult({
        kind: MODEL_RESULT_KIND,
        requestId: "r3",
        result: { ok: false, reason: "The engine said no." },
      }),
    ).toEqual({ requestId: "r3", result: { ok: false, reason: "The engine said no." } });
  });

  it("refuses an answer no caller can branch on", () => {
    expect(readModelResult({ kind: MODEL_RESULT_KIND, requestId: "r1" })).toBeNull();
    expect(
      readModelResult({ kind: MODEL_RESULT_KIND, requestId: "r1", result: { ok: true } }),
    ).toBeNull();
    expect(
      readModelResult({ kind: MODEL_RESULT_KIND, requestId: "r1", result: { ok: false } }),
    ).toBeNull();
    expect(
      readModelResult({ kind: MODEL_RESULT_KIND, requestId: "", result: { ok: true, value: {} } }),
    ).toBeNull();
    expect(readModelResult({ kind: MODEL_REQUEST_KIND, requestId: "r1" })).toBeNull();
  });
});

describe("model lifecycle messages", () => {
  it("reads a write state for one binding", () => {
    expect(
      readModelWriting({
        kind: MODEL_WRITING_KIND,
        agentId: "agent-a",
        conversationId: "conv-1",
        writing: true,
      }),
    ).toEqual({ agentId: "agent-a", conversationId: "conv-1", writing: true });
    expect(
      readModelWriting({
        kind: MODEL_WRITING_KIND,
        agentId: "",
        conversationId: "conv-1",
        writing: true,
      }),
    ).toBeNull();
    expect(
      readModelWriting({
        kind: MODEL_WRITING_KIND,
        agentId: "agent-a",
        conversationId: "conv-1",
        writing: "yes",
      }),
    ).toBeNull();
  });

  it("reads a reset for one binding", () => {
    expect(
      readModelReset({ kind: MODEL_RESET_KIND, agentId: "agent-a", conversationId: "conv-1" }),
    ).toEqual({ agentId: "agent-a", conversationId: "conv-1" });
    expect(readModelReset({ kind: MODEL_RESET_KIND, agentId: "agent-a" })).toBeNull();
    expect(readModelReset({ kind: MODEL_WRITING_KIND })).toBeNull();
  });
});
