/**
 * The renderer's runtime gate, driven without a DOM.
 *
 * The rule under test is the one that made a recovered engine invisible: a failure
 * is not the end of the status watch. The failure page's own action restarts the
 * runtime, so the watch keeps asking while the runtime is not ready, and the answer
 * it eventually reads is what turns the terminal's auto-start condition on, publishes
 * the conversation pair and dismisses the failure.
 */

import { describe, expect, it, vi } from "vitest";

import type { RuntimeConversation, RuntimeFailure, RuntimeStatus } from "../../shared/runtime.js";
import { createEngineReadyStore, createRuntimeGate } from "../runtime-gate.js";

/** The failure a refused start reports. */
const FAILURE: RuntimeFailure = {
  kind: "start-failed",
  detail: "The engine process exited before it was usable.",
};

/** The status the same refused start leaves behind. */
const FAILED_STATUS: RuntimeStatus = { phase: "failed", failure: FAILURE, appVersion: "0.1.0" };

/** The pair the engine resolves once it is up. */
const PAIR: RuntimeConversation = { agentId: "agent-a", conversationId: "default" };

/** The status a runtime that came up after a retry answers. */
const READY_STATUS: RuntimeStatus = {
  phase: "ready",
  appVersion: "0.1.0",
  source: "bundled",
  conversation: PAIR,
};

/** A gate wired the way `main.tsx` wires it, with the two sinks recorded. */
function gateWithSinks(): {
  engineReady: ReturnType<typeof createEngineReadyStore>;
  conversation: ReturnType<typeof vi.fn>;
  gate: ReturnType<typeof createRuntimeGate>;
} {
  const engineReady = createEngineReadyStore();
  const conversation = vi.fn();
  const gate = createRuntimeGate({ engineReady, conversation });

  return { engineReady, conversation, gate };
}

describe("the runtime gate", () => {
  it("keeps the watch alive through a failure and turns ready when the retry lands", () => {
    const { engineReady, conversation, gate } = gateWithSinks();

    // The bridge handshake precedes the engine; on its own it must not start a
    // session, because a spawn sent then is answered "channel unavailable".
    engineReady.setBridgeAccepted();
    expect(engineReady.get()).toBe(false);

    gate.setFailure(FAILURE);
    expect(gate.get().failure).toEqual(FAILURE);
    expect(engineReady.get()).toBe(false);

    // The status answer the failed start leaves behind. `true` is the whole fix: the
    // watch asks again, so a restart from the failure page can still be noticed.
    expect(gate.applyStatus(FAILED_STATUS)).toBe(true);
    expect(gate.get().failure).toEqual(FAILURE);

    // The failure page's action restarted the runtime; the next answer is the
    // successful one.
    gate.clearFailure();
    expect(gate.applyStatus(READY_STATUS)).toBe(false);

    // The terminal page auto-starts on exactly this flag (its panel's effect), and
    // the conversation feed reads history from exactly this pair.
    expect(engineReady.get()).toBe(true);
    expect(conversation).toHaveBeenCalledWith(PAIR);
    expect(gate.get()).toEqual({ failure: null, notice: null });
  });

  it("turns ready and dismisses a failure the page still shows", () => {
    const { engineReady, gate } = gateWithSinks();

    engineReady.setBridgeAccepted();
    gate.setFailure(FAILURE);

    // A ready status is the runtime's own verdict, so the failure it explains is
    // over even when the action that restarted it did not clear the page first.
    expect(gate.applyStatus(READY_STATUS)).toBe(false);
    expect(gate.get().failure).toBeNull();
    expect(engineReady.get()).toBe(true);
  });

  it("asks again while the runtime is not ready, including for an unreadable answer", () => {
    const { gate } = gateWithSinks();

    expect(gate.applyStatus({ phase: "starting", appVersion: "0.1.0" })).toBe(true);
    expect(gate.applyStatus(undefined)).toBe(true);
    expect(gate.applyStatus({ phase: "starting", appVersion: "0.1.0" })).toBe(true);
  });

  it("keeps the pair a window already shows when the status settles none", () => {
    const { conversation, gate } = gateWithSinks();

    // An absent field means the producer did not settle the pair, so the boot URL's
    // pair keeps standing rather than being replaced by a guess.
    gate.applyStatus({ phase: "ready", appVersion: "0.1.0", source: "bundled" });

    expect(conversation).not.toHaveBeenCalled();
  });

  it("publishes a settled `null` pair, which the feed reports as unavailable", () => {
    const { conversation, gate } = gateWithSinks();

    gate.applyStatus({
      phase: "ready",
      appVersion: "0.1.0",
      source: "bundled",
      conversation: null,
    });

    expect(conversation).toHaveBeenCalledWith(null);
  });

  it("keeps the recovery notice in the gate and drops a failure without one", () => {
    const { gate } = gateWithSinks();

    gate.applyStatus({
      phase: "ready",
      appVersion: "0.1.0",
      source: "bundled",
      externalNotice: "External engine unavailable; using the bundled engine.",
      conversation: PAIR,
    });

    expect(gate.get().notice).toBe("External engine unavailable; using the bundled engine.");

    gate.setFailure(FAILURE);

    // A failure replaces the notice: the page explains the failure, and a stale
    // "recovered" sentence above it would contradict the screen.
    expect(gate.get().notice).toBeNull();
  });
});
