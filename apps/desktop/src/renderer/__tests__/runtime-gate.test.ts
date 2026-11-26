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
import {
  WATCH_INTERVAL_MS,
  WATCH_INTERVAL_WITHOUT_CONVERSATION_MS,
  createEngineReadyStore,
  createRuntimeGate,
  pushNeedsPoll,
  readRuntimeStatus,
} from "../runtime-gate.js";

/** The failure a refused start reports. */
const FAILURE: RuntimeFailure = {
  kind: "start-failed",
  detail: "The engine process exited before it was usable.",
};

/** The status the same refused start leaves behind. */
const FAILED_STATUS: RuntimeStatus = { phase: "failed", failure: FAILURE, appVersion: "0.1.0" };

/** The pair the engine resolves once it is up. */
const PAIR: RuntimeConversation = { agentId: "agent-a", conversationId: "default" };

/** The pair a restarted engine resolves. */
const PAIR_B: RuntimeConversation = { agentId: "agent-b", conversationId: "default" };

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

    // The status answer the failed start leaves behind. The delay is the whole fix:
    // the watch asks again, so a restart from the failure page can still be noticed.
    expect(gate.applyStatus(FAILED_STATUS)).toBe(WATCH_INTERVAL_MS);
    expect(gate.get().failure).toEqual(FAILURE);

    // The failure page's action restarted the runtime; the next answer is the
    // successful one, and the pair it names is what ends the watch.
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

    expect(gate.applyStatus({ phase: "starting", appVersion: "0.1.0" })).toBe(WATCH_INTERVAL_MS);
    expect(gate.applyStatus(undefined)).toBe(WATCH_INTERVAL_MS);
    expect(gate.applyStatus({ phase: "starting", appVersion: "0.1.0" })).toBe(WATCH_INTERVAL_MS);
  });

  it("keeps a pair the status never mentioned, and keeps asking", () => {
    const { conversation, gate } = gateWithSinks();

    // An absent field means the producer did not settle the pair, so the boot URL's
    // pair keeps standing rather than being replaced by a guess. It is not the end
    // of the watch: ignorance is not absence, and a conversation can still appear.
    expect(gate.applyStatus({ phase: "ready", appVersion: "0.1.0", source: "bundled" })).toBe(
      WATCH_INTERVAL_WITHOUT_CONVERSATION_MS,
    );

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

  it("keeps asking slowly while a ready runtime names no conversation", () => {
    const { conversation, engineReady, gate } = gateWithSinks();

    engineReady.setBridgeAccepted();

    // A fresh home: the engine is up before any agent or conversation exists, and
    // the first send is what creates the pair the page reads history for. Stopping
    // on this answer is what left the page on "history unavailable" until a reload.
    expect(gate.applyStatus({ ...READY_STATUS, conversation: null })).toBe(
      WATCH_INTERVAL_WITHOUT_CONVERSATION_MS,
    );

    // The settled `null` still reaches the feed, which reports unavailable rather
    // than asking about a conversation nobody named.
    expect(conversation).toHaveBeenCalledWith(null);
    expect(engineReady.get()).toBe(true);
  });

  it("stops asking once the pair the first send created arrives", () => {
    const { conversation, gate } = gateWithSinks();

    expect(gate.applyStatus({ ...READY_STATUS, conversation: null })).toBe(
      WATCH_INTERVAL_WITHOUT_CONVERSATION_MS,
    );
    expect(gate.applyStatus({ ...READY_STATUS, conversation: PAIR })).toBe(false);

    // The answer that ends the watch is also the one that publishes the pair.
    expect(conversation).toHaveBeenLastCalledWith(PAIR);
  });

  it("applies a pushed status the way an asked one is applied", () => {
    const { conversation, engineReady, gate } = gateWithSinks();

    engineReady.setBridgeAccepted();
    gate.setFailure(FAILURE);

    // What the window's `changed` listener does with the payload: read it, then
    // hand it to the same entry an invoke answer takes.
    const pushed = readRuntimeStatus(READY_STATUS);

    if (pushed === null) throw new Error("the pushed status was refused");

    gate.applyStatus(pushed);

    expect(gate.get().failure).toBeNull();
    expect(engineReady.get()).toBe(true);
    expect(conversation).toHaveBeenCalledWith(PAIR);
  });

  it("refuses a pushed status whose shape this build cannot apply", () => {
    // Half a status is worse than none: applying these would either draw a page
    // with no pair to read or clear a pair that is still good.
    expect(readRuntimeStatus(null)).toBeNull();
    expect(readRuntimeStatus("ready")).toBeNull();
    expect(readRuntimeStatus({ phase: "ready" })).toBeNull();
    expect(readRuntimeStatus({ phase: "elsewhere", appVersion: "0.1.0" })).toBeNull();
    expect(
      readRuntimeStatus({
        ...READY_STATUS,
        conversation: { agentId: "", conversationId: "default" },
      }),
    ).toBeNull();
    expect(readRuntimeStatus({ phase: "failed", appVersion: "0.1.0" })).toBeNull();
  });

  it("hands the window each pair a restart publishes, and nudges only while it can move", () => {
    const { conversation, gate } = gateWithSinks();

    // The pushes a pick-driven restart produces, in order: the settled pair the
    // window already shows, the starting notice, and the new engine's pair.
    const pushed: RuntimeStatus[] = [
      READY_STATUS,
      { phase: "starting", appVersion: "0.1.0", source: "external" },
      { ...READY_STATUS, conversation: PAIR_B },
    ];
    const nudged: string[] = [];

    for (const raw of pushed) {
      const next = readRuntimeStatus(raw);

      if (next === null) throw new Error("the pushed status was refused");

      // What the window's listener does with one push: apply it, then re-arm the
      // watch only when the state can still move.
      gate.applyStatus(next);

      if (pushNeedsPoll(next)) nudged.push(next.phase);
    }

    // Both pairs reach the window without a reload, in the order the engines named
    // them.
    expect(conversation.mock.calls).toEqual([[PAIR], [PAIR_B]]);

    // The starting notice re-arms the watch. The ready pair does not: it has
    // already been applied, and a running watch stops on its own next answer.
    expect(nudged).toEqual(["starting"]);
  });

  it("nudges the watch for a pushed ready answer that names no pair", () => {
    // A restart's starting notice, and a ready engine that has not named its pair
    // yet, are both states the window has to keep asking about.
    expect(pushNeedsPoll({ phase: "starting", appVersion: "0.1.0" })).toBe(true);
    expect(pushNeedsPoll(FAILED_STATUS)).toBe(true);
    expect(pushNeedsPoll({ ...READY_STATUS, conversation: null })).toBe(true);
    expect(pushNeedsPoll({ phase: "ready", appVersion: "0.1.0", source: "bundled" })).toBe(true);

    // A named pair is the settled one.
    expect(pushNeedsPoll(READY_STATUS)).toBe(false);
  });
});
