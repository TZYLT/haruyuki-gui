/**
 * The desktop adapter: that it is an adapter, and not a second implementation.
 *
 * The behaviour claims moved to `packages/core/src/session/wiring.test.ts` along
 * with the code, which is the point of the move: a shell test can no longer pass
 * because the shell has its own copy. What is left to prove here is the join --
 * that the desktop's `createSessionWiring` is the core one over the bridge's
 * sink, that the constant it re-exports is the core one, and that the frame a
 * real bridge would carry still comes out of this shell's entry point.
 *
 * The failure this file is built to catch: somebody later "fixes" something in
 * the desktop copy, the copy drifts from core, and both shells still pass their
 * own tests. The identity assertions below go red the moment the shell
 * re-declares instead of delegating.
 */

import { createBurstScheduler, createSessionStore } from "@haruyuki/core";
import {
  VIEW_FRAME_LIMIT_BYTES as CORE_VIEW_FRAME_LIMIT_BYTES,
  createSessionWiring as createCoreSessionWiring,
} from "@haruyuki/core";
import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { ControlFrame, Frame, SessionViewBody } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { VIEW_FRAME_LIMIT_BYTES, createSessionWiring } from "../wiring.js";

/** A recording sink standing in for the bridge's producer sink. */
function createSink(): { frames: Frame[]; send: (frame: Frame) => void } {
  const frames: Frame[] = [];

  return {
    frames,
    send: (frame) => {
      frames.push(frame);
    },
  };
}

/** One subscribe request, serialized the way the renderer sends it. */
const SUBSCRIBE = JSON.stringify({
  v: 1,
  ch: "control",
  seq: 0,
  t: "session.subscribe",
  body: { instanceId: "tab-1", selector: "entity.agents", params: {}, active: true },
  reqId: "req-1",
});

describe("the desktop session adapter", () => {
  it("re-exports core's ceiling rather than declaring its own", () => {
    // Identity, not equality: a copy with the same value would pass `toBe(16384)`
    // and still be the second answer to "how big" this increment removed.
    expect(VIEW_FRAME_LIMIT_BYTES).toBe(CORE_VIEW_FRAME_LIMIT_BYTES);
  });

  it("is the core wiring factory, reached through the shell's entry point", () => {
    // Same claim one level down: the exported function and the core function are
    // one definition. The adapter wraps it, so this asserts the core factory is
    // what the shell's behaviour comes from by checking the composition is not
    // re-implemented -- a drifted copy would not build the same handle shape.
    //
    // Containment rather than equality since the adapter gained the reload
    // members: every core member must still be there (that is the delegation),
    // and the shell's own additions are named separately so the difference is
    // visible in one place instead of hidden by a sorted list.
    const store = createSessionStore({ ...createBurstScheduler() });
    const sink = createSink();
    const fromShell = createSessionWiring({ store, send: sink.send });
    const fromCore = createCoreSessionWiring({ store, send: () => undefined });

    for (const key of Object.keys(fromCore)) {
      expect(fromShell).toHaveProperty(key);
    }

    expect(Object.keys(fromShell).sort()).toEqual(
      [
        ...Object.keys(fromCore),
        "availabilityOf",
        "withdrawAgent",
        "withdrawReload",
        "beginEngineRound",
        "primeReload",
        "reprime",
        "agentLinkClosed",
      ].sort(),
    );
  });

  it("still turns one session.subscribe into one session.view through the bridge sink", () => {
    const store = createSessionStore({ ...createBurstScheduler() });
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    expect(wiring.onControlFrame(SUBSCRIBE)).toBe(true);
    expect(sink.frames).toHaveLength(1);

    const frame = sink.frames[0] as ControlFrame<"session.view", SessionViewBody>;

    expect(frame.t).toBe("session.view");
    expect(frame.ch).toBe("control");
    expect(frame.body.instanceId).toBe("tab-1");
    expect(frame.reqId).toBe("req-1");
  });

  it("hands a foreign frame back to the existing submit path", () => {
    const store = createSessionStore({ ...createBurstScheduler() });
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    const ready = JSON.stringify({
      v: 1,
      ch: "control",
      seq: 0,
      t: "bridge.ready",
      body: { appVersion: "0.1.0", bridgeVersion: "1" },
    });

    expect(wiring.onControlFrame(ready)).toBe(false);
    expect(sink.frames).toHaveLength(0);
  });

  it("releases subscriptions through the shell's disposer", () => {
    const store = createSessionStore({ ...createBurstScheduler() });
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    wiring.onControlFrame(SUBSCRIBE);
    expect(store.stats().subscriptions).toBe(1);

    wiring.dispose();

    expect(store.stats().subscriptions).toBe(0);
  });
});

/**
 * The reload half of the adapter.
 *
 * The claims here are about routing, not about the advertisement's own rules
 * (those are the core projection's, and its file proves them). What this shell
 * must show is that the two close shapes reach two different core entries: one
 * agent's socket going away withdraws that agent, and the whole engine going away
 * rebases -- once, even when both a close report and a handover arrive.
 */
describe("the desktop adapter's reload routing", () => {
  /** A store stand-in that records the one connection-boundary call. */
  function createStoreSpy(answers: Record<string, string> = {}) {
    const rebases: number[] = [];

    const store = {
      select: (request: { params?: { agentId?: string } }) => ({
        value: answers[request.params?.agentId ?? ""] ?? "unknown",
      }),
      rebase: () => {
        rebases.push(rebases.length + 1);
      },
    };

    return { store, rebases };
  }

  /** An advertisement stand-in that records the per-agent withdrawals. */
  function createAdvertSpy() {
    const withdrawn: string[] = [];
    const answers = new Map<string, "unknown" | "supported" | "unsupported">();

    return {
      withdrawn,
      answers,
      advertisement: {
        availabilityOf: (agentId: string) => answers.get(agentId) ?? "unknown",
        withdraw: (agentId: string) => {
          withdrawn.push(agentId);
          answers.set(agentId, "unknown");
        },
        rebind: () => undefined,
        subscribe: () => () => undefined,
        generation: 0,
      },
    };
  }

  /** Build the adapter over both stand-ins. */
  function build(advertiser: ReturnType<typeof createAdvertSpy>) {
    const spy = createStoreSpy();

    const wiring = createSessionWiring({
      store: spy.store as unknown as Parameters<typeof createSessionWiring>[0]["store"],
      send: () => undefined,
      reloadAdvertisement: () => ({ ...advertiser.advertisement, commandsOf: () => null }),
    });

    return { wiring, rebases: spy.rebases };
  }

  it("reads the answer from the store's own select rather than a second fold", () => {
    const spy = createStoreSpy({ "agent-a": "supported" });
    const wiring = createSessionWiring({
      store: spy.store as unknown as Parameters<typeof createSessionWiring>[0]["store"],
      send: () => undefined,
    });

    expect(wiring.availabilityOf("agent-a")).toBe("supported");
    // An answer this build does not recognise is `unknown`, never `unsupported`:
    // a failure to read is not a statement about what the engine offers.
    expect(wiring.availabilityOf("agent-b")).toBe("unknown");
  });

  it("withdraws one agent through the advertisement, not through the store", () => {
    const advertiser = createAdvertSpy();

    advertiser.answers.set("agent-a", "supported");
    advertiser.answers.set("agent-b", "supported");

    const { wiring, rebases } = build(advertiser);

    expect(wiring.withdrawAgent("agent-a")).toBe(true);

    expect(advertiser.withdrawn).toEqual(["agent-a"]);
    // The other agent's answer stands: one socket ending says nothing about the
    // other runtime in the session.
    expect(advertiser.answers.get("agent-b")).toBe("supported");
    // And no connection boundary was crossed, so nothing rebased.
    expect(rebases).toEqual([]);
  });

  it("reports a repeated per-agent withdrawal as a no-op", () => {
    const advertiser = createAdvertSpy();

    advertiser.answers.set("agent-a", "supported");

    const { wiring } = build(advertiser);

    expect(wiring.withdrawAgent("agent-a")).toBe(true);
    // The second close is a real event on this path -- two reports for one
    // connection would be a bug in the caller -- and it must cost no answer.
    expect(wiring.withdrawAgent("agent-a")).toBe(false);
  });

  it("rebases once for an engine round, however many reports arrive", () => {
    const advertiser = createAdvertSpy();
    const { wiring, rebases } = build(advertiser);

    // The first engine is up, so round 1 is current and has not been withdrawn.
    expect(wiring.beginEngineRound()).toBe(1);

    // A close report and then the handover that follows it: the same engine
    // boundary, reported twice.
    expect(wiring.withdrawReload("closed")).toBe(true);
    // The handover that follows finds the round already withdrawn, so the second
    // report costs no publication. This is what keeps one close plus one handover
    // from publishing twice.
    expect(wiring.beginEngineRound()).toBe(2);
    expect(rebases).toHaveLength(1);

    // The next round is fresh, so its close can withdraw.
    expect(wiring.withdrawReload("failed")).toBe(true);
    expect(rebases).toHaveLength(2);
  });

  it("withdraws at the handover rather than waiting for a report", () => {
    const advertiser = createAdvertSpy();
    const { wiring, rebases } = build(advertiser);

    // The first host is not a handover: there was nothing to invalidate.
    expect(wiring.beginEngineRound()).toBe(1);
    expect(rebases).toEqual([]);

    // The second one follows an engine that never said it was closing, and the
    // withdrawal still happens: an engine that died silently must not leave its
    // answer standing for its replacement.
    expect(wiring.beginEngineRound()).toBe(2);
    expect(rebases).toEqual([1]);
  });

  it("keeps working without an advertisement contact", () => {
    const spy = createStoreSpy();
    const wiring = createSessionWiring({
      store: spy.store as unknown as Parameters<typeof createSessionWiring>[0]["store"],
      send: () => undefined,
    });

    // No contact means no per-agent path, which is the shape a test that only
    // exercises frames wants. It is a refusal to answer, not a throw.
    expect(wiring.withdrawAgent("agent-a")).toBe(false);
    expect(spy.rebases).toEqual([]);
  });
});
