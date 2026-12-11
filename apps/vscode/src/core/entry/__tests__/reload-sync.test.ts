/**
 * The reload-sync bookkeeping, driven without an engine.
 *
 * Three rules are worth pinning because each one is a decision rather than a
 * detail: a question asked before any engine existed must survive until there is
 * one, a subscription released before that moment must not be asked for at all,
 * and a new engine generation must forget that a binding was already answered --
 * otherwise the panel keeps the previous generation's silence and nothing ever
 * asks again.
 *
 * The engine itself is a double: what is under test is the bookkeeping around
 * the ask, not the command channel it travels on.
 */

import { describe, expect, it, vi } from "vitest";

import type { EngineWiring } from "../engine-wiring.js";
import type { ReloadInterest } from "../../session-channel.js";
import { createReloadSync } from "../reload-sync.js";

/** One verified binding, as the selector reports it. */
function interestOf(
  instanceId: string,
  conversationId: string | null = "conversation-1",
): ReloadInterest {
  return { instanceId, agentId: "agent-1", conversationId };
}

/** The engine lifetime a test hands the bookkeeping. */
function engineDouble(): {
  wiring: EngineWiring;
  ensureAgent: ReturnType<typeof vi.fn>;
  invoke: ReturnType<typeof vi.fn>;
} {
  const ensureAgent = vi.fn();
  const invoke = vi.fn(() => Promise.resolve({ ok: true, completion: "accepted" } as const));

  return {
    wiring: { service: { ensureAgent, invoke } } as unknown as EngineWiring,
    ensureAgent,
    invoke,
  };
}

/** Let the answers the bookkeeping waits on settle. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("the reload-sync bookkeeping", () => {
  it("holds an interest asked for before any engine existed, and replays it once", async () => {
    let wiring: EngineWiring | null = null;
    const reload = createReloadSync({ currentEngine: () => wiring });

    reload.note(interestOf("subscription-1"));

    const { wiring: engine, ensureAgent, invoke } = engineDouble();

    wiring = engine;
    reload.replay();
    await settle();

    expect(ensureAgent).toHaveBeenCalledWith("agent-1");
    expect(invoke).toHaveBeenCalledTimes(1);

    // A second replay asks nothing new: the pair was already answered for this
    // generation and the record says so.
    reload.replay();
    await settle();

    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("does not replay an interest released before the engine arrived", () => {
    let wiring: EngineWiring | null = null;
    const reload = createReloadSync({ currentEngine: () => wiring });
    const { wiring: engine, ensureAgent } = engineDouble();

    reload.note(interestOf("subscription-1"));
    reload.release("subscription-1");

    wiring = engine;
    reload.replay();

    expect(ensureAgent).not.toHaveBeenCalled();
  });

  it("asks a pair again after a new engine generation begins", async () => {
    const { wiring, invoke } = engineDouble();
    const reload = createReloadSync({ currentEngine: () => wiring });

    reload.note(interestOf("subscription-1"));
    await settle();

    expect(invoke).toHaveBeenCalledTimes(1);

    reload.beginRound();
    reload.clearPending();
    reload.replay();
    await settle();

    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("asks again when the agent's socket ends, without a click", async () => {
    const { wiring, invoke } = engineDouble();
    const reload = createReloadSync({ currentEngine: () => wiring });

    reload.note(interestOf("subscription-1"));
    await settle();

    expect(invoke).toHaveBeenCalledTimes(1);

    reload.socketClosed("agent-1");
    await settle();

    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("keeps another agent's answer untouched when one socket ends", async () => {
    const { wiring, invoke } = engineDouble();
    const reload = createReloadSync({ currentEngine: () => wiring });

    reload.note(interestOf("subscription-1"));
    await settle();

    reload.socketClosed("agent-2");
    await settle();

    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("does not ask again for a pair no document shows, even in a new generation", async () => {
    const { wiring, invoke } = engineDouble();
    const reload = createReloadSync({ currentEngine: () => wiring });

    reload.note(interestOf("subscription-1"));
    await settle();

    reload.release("subscription-1");
    reload.beginRound();
    reload.clearPending();
    reload.replay();
    await settle();

    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
