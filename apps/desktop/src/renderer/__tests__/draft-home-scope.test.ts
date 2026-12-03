/**
 * The renderer's draft scope: reading it off a status, and what a refusal means.
 *
 * The renderer cannot derive a home itself -- the token is the main process's
 * answer about the runtime that is actually running -- so these cases pin the two
 * rules that keep it honest: an unreadable scope is treated as absent, and a
 * restart or failure notice never moves the window off the scope it has.
 */

import { describe, expect, it, vi } from "vitest";

import { isDraftRefusal, readDraftReply } from "../conversation-transport-host.js";
import {
  createEngineReadyStore,
  createRuntimeGate,
  readRuntimeStatus,
  type RuntimeGate,
} from "../runtime-gate.js";
import { draftKeyOfForScope, parseDraftHomeRendererKey } from "../../shared/draft-home.js";

/** One scope, as the status carries it. */
const SCOPE = { home: "dh-0123456789abcdef", generation: 2 };

/** A ready status naming one scope. */
const READY = {
  phase: "ready",
  appVersion: "0.1.0",
  conversation: { agentId: "agent-a", conversationId: "conv-7" },
  draftHome: SCOPE,
} as const;

describe("readRuntimeStatus and the draft scope", () => {
  it("keeps a scope this build can carry", () => {
    expect(readRuntimeStatus(READY)).toMatchObject({ draftHome: SCOPE });
  });

  it("drops a scope it cannot read instead of refusing the whole status", () => {
    for (const draftHome of [
      null,
      "dh-0123456789abcdef",
      { home: "not-a-token", generation: 1 },
      { home: "dh-0123456789abcdef", generation: 0 },
      { home: "dh-0123456789abcdef", generation: "2" },
    ]) {
      const parsed = readRuntimeStatus({ ...READY, draftHome });

      expect(parsed).toMatchObject({ phase: "ready" });
      expect(parsed).not.toHaveProperty("draftHome");
    }
  });

  it("carries no scope on a restart notice", () => {
    expect(readRuntimeStatus({ phase: "starting", appVersion: "0.1.0" })).toEqual({
      phase: "starting",
      appVersion: "0.1.0",
    });
  });
});

describe("the gate and the draft scope", () => {
  /** A gate whose scope sink is recorded. */
  function gateWithScope(): {
    readonly sink: ReturnType<typeof vi.fn>;
    readonly gate: RuntimeGate;
  } {
    const sink = vi.fn();
    const gate = createRuntimeGate({
      engineReady: createEngineReadyStore(),
      conversation: vi.fn(),
      draftHome: sink,
    });

    return { sink, gate };
  }

  it("publishes the scope a ready answer names", () => {
    const { sink, gate } = gateWithScope();

    gate.applyStatus(READY);

    expect(sink).toHaveBeenCalledWith(SCOPE);
  });

  it("keeps the previous scope across a restart notice and a failure", () => {
    const { sink, gate } = gateWithScope();

    gate.applyStatus(READY);
    sink.mockClear();

    gate.applyStatus({ phase: "starting", appVersion: "0.1.0" });
    gate.applyStatus({
      phase: "failed",
      failure: { kind: "start-failed", detail: "no" },
      appVersion: "0.1.0",
    });

    expect(sink).not.toHaveBeenCalled();
  });

  it("moves the scope when a committed change names a different one", () => {
    const { sink, gate } = gateWithScope();

    gate.applyStatus(READY);
    gate.applyStatus({ ...READY, draftHome: { home: "dh-fedcba9876543210", generation: 3 } });

    expect(sink).toHaveBeenLastCalledWith({ home: "dh-fedcba9876543210", generation: 3 });
  });
});

describe("the draft key a page carries", () => {
  it("round-trips the scope and the host key through the transport", () => {
    const key = draftKeyOfForScope(SCOPE)({ agentId: "agent-a", conversationId: "conv-7" });

    expect(parseDraftHomeRendererKey(key)).toEqual({
      scope: SCOPE,
      hostKey: "conv-7",
    });
  });

  it("reads a refusal as a refusal, not as an answer with no draft", () => {
    expect(isDraftRefusal({ ok: false, code: "DRAFT_INVALID" })).toBe(true);
    expect(isDraftRefusal({ text: null })).toBe(false);
    expect(isDraftRefusal({ text: "words" })).toBe(false);
    expect(isDraftRefusal(null)).toBe(false);
  });

  it("still reads the stored text out of an answer", () => {
    expect(readDraftReply({ text: "words" })).toBe("words");
    expect(readDraftReply({ text: null })).toBeNull();
  });
});
