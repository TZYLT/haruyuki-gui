/**
 * The reload advertisement's request leg, as the shell drives it.
 *
 * Why this is its own file
 *   `wiring.test.ts` covers the adapter -- what a frame becomes, and how a
 *   connection boundary is routed. This file covers one behaviour that happens to
 *   live on the same object: the shell asking the engine for device state, and the
 *   budget that bounds those requests. Keeping them together pushed the adapter's
 *   file past the size the repository allows, and the split is by responsibility
 *   rather than by line count.
 *
 * What the engine double means here
 *   It answers only when it is asked, and it publishes the device status a request
 *   causes *only while a reader is listening*. Both properties are the point: a
 *   case that passes with no request would prove the value came from nowhere, and a
 *   case that passes with no listener would prove the shell invented the frame.
 */

import type { CommandCall, CommandReply } from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import { createSessionWiring } from "../wiring.js";

/**
 * A store stand-in whose answers the engine double sets when it is asked.
 *
 * Reading through `select` is what the production adapter does, so the cases below
 * observe the same path a page's subscription would.
 */
function createStore() {
  const answers = new Map<string, string>();

  return {
    answers,
    store: {
      select: (request: { params?: { agentId?: string } }) => ({
        value: answers.get(request.params?.agentId ?? "") ?? "unknown",
      }),
      rebase: () => undefined,
    },
  };
}

/** A timer seam that records the waits and runs them only when told to. */
function createClock() {
  const waits: number[] = [];
  const queued: Array<() => void> = [];

  return {
    waits,
    timers: {
      setTimeout: (callback: () => void, ms: number) => {
        waits.push(ms);
        queued.push(callback);

        return queued.length - 1;
      },
      clearTimeout: () => undefined,
    },
    /** Run the oldest queued wait. @returns whether there was one */
    fire(): boolean {
      const next = queued.shift();

      if (next === undefined) return false;

      next();

      return true;
    },
    get queuedCount(): number {
      return queued.length;
    },
    async drain(): Promise<void> {
      while (queued.length > 0) {
        queued.shift()?.();
        await Promise.resolve();
      }
    },
  };
}

/** The store cast to the one property the wiring reads. */
function storeOf(state: ReturnType<typeof createStore>) {
  return state.store as unknown as Parameters<typeof createSessionWiring>[0]["store"];
}

/**
 * The advertisement request, and the order it depends on.
 *
 * The advertisement is a device fact the engine publishes on a change, so a pane
 * that has just bound and seen no change draws nothing. The shell therefore asks
 * for the status once the claim is verified. Two things about that ask are what
 * these cases exist for:
 *
 *   1. the reply is not the answer -- only the device frame that follows is, so a
 *      case that can pass with no frame proves the value came from the request;
 *   2. the frame only arrives for a listener that was already listening, so a
 *      case that drops it when nobody is listening proves the frame was not
 *      invented by the shell.
 *
 * The engine double below encodes exactly those two rules: it answers a sync with
 * a real-shaped device status *only* while `listening` is true, and it never
 * volunteers one on its own.
 */
describe("the advertisement request after a claim", () => {
  /** A store stand-in whose one agent's answer is set by the engine double. */
  function createAvailabilityStore() {
    const answers = new Map<string, "unknown" | "supported" | "unsupported">();

    return {
      store: {
        select: (request: { params?: { agentId?: string } }) => ({
          value: answers.get(request.params?.agentId ?? "") ?? "unknown",
        }),
        rebase: () => undefined,
      },
      answers,
    };
  }

  /**
   * The engine, as this shell can observe it.
   *
   * Every request is recorded in order. A `conversation.sync` produces a device
   * status only when the shell is listening; otherwise it is recorded as dropped,
   * which is what makes "the frame did not come from nowhere" assertable.
   */
  function createEngineDouble(options: {
    readonly store: ReturnType<typeof createAvailabilityStore>;
    readonly listening: () => boolean;
    readonly reply?: (call: CommandCall) => CommandReply | undefined;
  }) {
    const steps: string[] = [];
    const calls: CommandCall[] = [];

    return {
      steps,
      calls,
      invoke: (call: CommandCall): Promise<CommandReply> => {
        calls.push(call);
        steps.push(`request:${call.capability}`);

        const forced = options.reply?.(call);

        if (forced !== undefined) return Promise.resolve(forced);

        if (!options.listening()) {
          steps.push("dropped:no-listener");

          return Promise.resolve({ ok: true, completion: "accepted" });
        }

        // The real device status: published after the request, on the same scope.
        steps.push("frame:device.status");
        options.store.answers.set("agent-a", "supported");

        return Promise.resolve({ ok: true, completion: "answered", data: {} });
      },
    };
  }

  it("makes the advertisement readable, from the frame the request caused", async () => {
    const availability = createAvailabilityStore();
    const engine = createEngineDouble({ store: availability, listening: () => true });

    const wiring = createSessionWiring({
      store: factory(availability.store),
      send: () => undefined,
      reloadInvoke: engine.invoke,
    });

    // Before the claim there is nothing to read: this is the state the pane would
    // have drawn while it waited.
    expect(wiring.availabilityOf("agent-a")).toBe("unknown");

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();

    expect(engine.steps).toEqual(["request:conversation.sync", "frame:device.status"]);
    expect(wiring.availabilityOf("agent-a")).toBe("supported");
  });

  it("keeps the advertisement unknown when nobody is listening for the frame", async () => {
    const availability = createAvailabilityStore();
    const engine = createEngineDouble({ store: availability, listening: () => false });

    const wiring = createSessionWiring({
      store: factory(availability.store),
      send: () => undefined,
      reloadInvoke: engine.invoke,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();

    // The request went out and was accepted, and still there is no advertisement:
    // the value is the frame's, and the frame needs a listener that was already
    // there. A shell that read the reply as the answer would have written
    // `supported` here, on a reply that says nothing about the command.
    expect(engine.steps).toEqual(["request:conversation.sync", "dropped:no-listener"]);
    expect(wiring.availabilityOf("agent-a")).toBe("unknown");
  });

  it("asks for the pair it was given, with the three fields the request needs", () => {
    const availability = createAvailabilityStore();
    const engine = createEngineDouble({ store: availability, listening: () => true });

    const wiring = createSessionWiring({
      store: factory(availability.store),
      send: () => undefined,
      reloadInvoke: engine.invoke,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });

    expect(engine.calls[0]).toEqual({
      capability: "conversation.sync",
      runtime: { agent_id: "agent-a", conversation_id: "conv-1" },
      body: {
        force_device_status: true,
        recover_approvals: false,
        resume_interrupted_turn: false,
      },
    });
  });

  it("asks once for two panes on one conversation, and again for a new engine", () => {
    const availability = createAvailabilityStore();
    const engine = createEngineDouble({ store: availability, listening: () => true });

    const wiring = createSessionWiring({
      store: factory(availability.store),
      send: () => undefined,
      reloadInvoke: engine.invoke,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    // The second pane's claim names the same pair: the answer is per pair, so the
    // engine is asked once.
    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });

    expect(engine.calls).toHaveLength(1);

    wiring.beginEngineRound();
    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });

    // A new round is a new engine: the pair has to be asked again, and a key that
    // did not carry the round would treat it as already asked.
    expect(engine.calls).toHaveLength(2);
  });

  it("does nothing at all without a command client", () => {
    const availability = createAvailabilityStore();

    const wiring = createSessionWiring({
      store: factory(availability.store),
      send: () => undefined,
    });

    // The shell that cannot ask keeps the behaviour it had: no request, and the
    // advertisement stays whatever the device frames said.
    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });

    expect(wiring.availabilityOf("agent-a")).toBe("unknown");
  });
});

/**
 * The request's retries.
 *
 * A socket that just closed is usually replaced within milliseconds, so the first
 * retry is short; a runtime that stays down must not become a poll, so the waits
 * grow and stop. What these cases pin is the shape of that budget and, at the end of
 * it, that nothing is claimed: the advertisement stays `unknown` rather than being
 * turned into "the engine cannot reload".
 */
describe("the advertisement request's retries", () => {
  /** A command client that answers every request with one fixed reply. */
  function createClient(reply: CommandReply) {
    const calls: string[] = [];

    return {
      calls,
      invoke: (call: CommandCall): Promise<CommandReply> => {
        calls.push(call.capability);

        return Promise.resolve(reply);
      },
    };
  }

  it("retries a request that never reached the engine, then gives up", async () => {
    const clock = createClock();
    const client = createClient({ ok: false, code: "NOT_CONNECTED", detail: "no socket" });

    const wiring = createSessionWiring({
      store: storeOf(createStore()),
      send: () => undefined,
      reloadInvoke: client.invoke,
      timers: clock.timers,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();
    expect(client.calls).toHaveLength(1);

    // Five requests in total: the first immediately, then four waits that grow.
    for (let round = 0; round < 6; round += 1) {
      clock.fire();
      await Promise.resolve();
    }

    expect(client.calls).toHaveLength(5);
    expect(clock.waits).toEqual([250, 500, 1000, 2000]);
    // Nothing left queued: the budget is spent rather than open-ended.
    expect(clock.queuedCount).toBe(0);
    // And nothing was published on the way: no answer arrived, so the reading is
    // still the absence of one.
    expect(wiring.availabilityOf("agent-a")).toBe("unknown");
  });

  it("does not retry an answer the engine already gave", async () => {
    const clock = createClock();
    const client = createClient({ ok: false, code: "REJECTED", detail: "no such capability" });

    const wiring = createSessionWiring({
      store: storeOf(createStore()),
      send: () => undefined,
      reloadInvoke: client.invoke,
      timers: clock.timers,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();

    // A refusal is the engine's verdict about the request, not a lost request:
    // asking again would repeat a question that was already answered.
    expect(client.calls).toHaveLength(1);
    expect(clock.waits).toEqual([]);
  });

  it("stops retrying once the agent's socket closes", async () => {
    const clock = createClock();
    const client = createClient({ ok: false, code: "NOT_CONNECTED", detail: "no socket" });

    const wiring = createSessionWiring({
      store: storeOf(createStore()),
      send: () => undefined,
      reloadInvoke: client.invoke,
      timers: clock.timers,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();

    wiring.withdrawAgent("agent-a");
    clock.fire();
    await Promise.resolve();

    // A closed socket is not a request that failed: the retries go with it, which
    // is what makes the backoff a budget rather than a rebuild loop.
    expect(client.calls).toHaveLength(1);
  });

  it("starts over on the next claim after a socket closed", async () => {
    const clock = createClock();
    const client = createClient({ ok: true, completion: "accepted" });

    const wiring = createSessionWiring({
      store: storeOf(createStore()),
      send: () => undefined,
      reloadInvoke: client.invoke,
      timers: clock.timers,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();
    wiring.withdrawAgent("agent-a");

    // The reconnecting pane claims again: one request per connection, not per pane.
    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();

    expect(client.calls).toHaveLength(2);
  });
});

/**
 * The recovery after a connection that stayed down longer than the budget.
 *
 * The retries are a bounded budget, not a policy: a runtime that answers nothing
 * for a few seconds is left as `unknown`, and the shell has to be able to ask
 * again when it learns the world moved. The boundary that says so is the next
 * engine round, and the panes that are still open are the interest -- so the case
 * below spends the whole budget, confirms the reading is still the absence of an
 * answer, and then crosses that boundary.
 *
 * The engine here answers only when it is asked, which is the property that makes
 * the final reading meaningful: `supported` appears because a request went out,
 * not because the wiring decided it.
 */
describe("the advertisement after a long outage", () => {
  it("asks again at the next engine boundary, and then reads the answer", async () => {
    const state = createStore();
    const clock = createClock();
    let connected = false;
    const sent: string[] = [];

    const wiring = createSessionWiring({
      store: storeOf(state),
      send: () => undefined,
      reloadInvoke: (call: CommandCall): Promise<CommandReply> => {
        sent.push(call.capability);

        if (!connected) return Promise.resolve({ ok: false, code: "NOT_CONNECTED" });

        // The real device status, published because the request was made.
        state.answers.set("agent-a", "supported");

        return Promise.resolve({ ok: true, completion: "answered", data: {} });
      },
      timers: clock.timers,
    });

    // The pane opens while the runtime is still down, and the whole budget is
    // spent: five requests, then no more.
    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();
    await clock.drain();

    expect(sent).toHaveLength(5);
    expect(wiring.availabilityOf("agent-a")).toBe("unknown");

    // A later boundary: the runtime is back, and the pane is still open. Nothing
    // about the pane changed, so no claim will arrive to announce the interest --
    // this is exactly the moment the shell has to ask on its own.
    connected = true;
    wiring.beginEngineRound();
    wiring.reprime([{ agentId: "agent-a", conversationId: "conv-1" }]);
    await Promise.resolve();

    expect(sent).toHaveLength(6);
    expect(sent.at(-1)).toBe("conversation.sync");
    // And now there is an answer to read, because the request reached an engine
    // that had one.
    expect(wiring.availabilityOf("agent-a")).toBe("supported");
  });

  it("asks again when the engine reports ready, with no boundary and no claim", async () => {
    const state = createStore();
    const clock = createClock();
    let connected = false;
    const sent: string[] = [];

    const wiring = createSessionWiring({
      store: storeOf(state),
      send: () => undefined,
      reloadInvoke: (call: CommandCall): Promise<CommandReply> => {
        sent.push(call.capability);

        if (!connected) return Promise.resolve({ ok: false, code: "NOT_CONNECTED" });

        state.answers.set("agent-a", "supported");

        return Promise.resolve({ ok: true, completion: "answered", data: {} });
      },
      timers: clock.timers,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();
    await clock.drain();

    expect(sent).toHaveLength(5);
    expect(wiring.availabilityOf("agent-a")).toBe("unknown");

    // The composition root's own recovery path, unchanged: the engine said `ready`,
    // so it asks for the panes that are still open. Nothing else moves -- not the
    // round, not the claims.
    connected = true;
    wiring.reprime([{ agentId: "agent-a", conversationId: "conv-1" }]);
    await Promise.resolve();

    expect(sent).toHaveLength(6);
    expect(wiring.availabilityOf("agent-a")).toBe("supported");
  });

  it("does not ask twice for one connection, so a late ready cannot double the request", async () => {
    const state = createStore();
    const clock = createClock();
    const sent: string[] = [];

    const wiring = createSessionWiring({
      store: storeOf(state),
      send: () => undefined,
      reloadInvoke: (call: CommandCall): Promise<CommandReply> => {
        sent.push(call.capability);

        return Promise.resolve({ ok: true, completion: "accepted" });
      },
      timers: clock.timers,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();

    // A `ready` that lands right after a handover asks again, and the pair has
    // already been asked on this connection: the engine is not made to repeat
    // itself. Both are cleared by the next round or by a reopened socket.
    wiring.reprime([{ agentId: "agent-a", conversationId: "conv-1" }]);
    await Promise.resolve();

    expect(sent).toHaveLength(1);
  });

  it("does not ask for a pane that closed while the runtime was down", async () => {
    const state = createStore();
    const clock = createClock();
    const sent: string[] = [];

    const wiring = createSessionWiring({
      store: storeOf(state),
      send: () => undefined,
      reloadInvoke: (call: CommandCall): Promise<CommandReply> => {
        sent.push(call.capability);

        return Promise.resolve({ ok: false, code: "NOT_CONNECTED" });
      },
      timers: clock.timers,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();
    await clock.drain();

    const before = sent.length;

    // The socket's own close report, then a boundary with no panes left: a closed
    // pane is not interest, and the spent budget is not reopened for it.
    wiring.withdrawAgent("agent-a");
    wiring.beginEngineRound();
    wiring.reprime([]);

    await clock.drain();

    expect(sent).toHaveLength(before);
  });
});

/**
 * Recovery across a restart, and the bound on it.
 *
 * A restart revokes every claim, so the panes that are still open have to bind
 * again before anything can be asked on their behalf. Whether they do is the
 * renderer's case; what this file owns is what happens when they do: the request
 * may be made again, but only a bounded number of times for one connection. The
 * budget exists so a runtime that flaps cannot turn a restart into a poll.
 */
describe("a second request budget", () => {
  it("opens one more budget on a recovery signal, then stops", async () => {
    const clock = createClock();
    const sent: string[] = [];

    const wiring = createSessionWiring({
      store: storeOf(createStore()),
      send: () => undefined,
      reloadInvoke: (call: CommandCall): Promise<CommandReply> => {
        sent.push(call.capability);

        return Promise.resolve({ ok: false, code: "NOT_CONNECTED" });
      },
      timers: clock.timers,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();
    await clock.drain();

    expect(sent).toHaveLength(5);

    // The first recovery signal after the budget was spent: one more budget.
    wiring.reprime([{ agentId: "agent-a", conversationId: "conv-1" }]);
    await Promise.resolve();
    await clock.drain();

    expect(sent).toHaveLength(10);

    // And that is the end of this connection. A runtime that keeps coming back
    // without ever answering does not reopen it: the count is the bound.
    wiring.reprime([{ agentId: "agent-a", conversationId: "conv-1" }]);
    await Promise.resolve();
    await clock.drain();

    expect(sent).toHaveLength(10);
  });

  it("asks for the panes that are still open when a link drops, without them moving", async () => {
    const state = createStore();
    const clock = createClock();
    const asked: Array<{ agentId: string; conversationId: string }> = [];

    const wiring = createSessionWiring({
      store: storeOf(state),
      send: () => undefined,
      reloadInvoke: (call: CommandCall): Promise<CommandReply> => {
        asked.push({
          agentId: call.runtime?.agent_id ?? "",
          conversationId: call.runtime?.conversation_id ?? "",
        });

        // The answer is a device frame this request caused, on this scope: nothing
        // here turns the reply itself into an advertisement.
        state.answers.set("agent-a", "supported");

        return Promise.resolve({ ok: true, completion: "answered", data: {} });
      },
      timers: clock.timers,
    });

    // The pane bound while the link was healthy, and the engine answered.
    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();

    expect(asked).toHaveLength(1);
    expect(wiring.availabilityOf("agent-a")).toBe("supported");

    // The answer goes away with the link. No pane moved: no claim will arrive to say
    // anything, which is the whole reason the shell has to act on the close itself.
    state.answers.delete("agent-a");

    wiring.agentLinkClosed("agent-a", {
      requested: false,
      pairs: [{ agentId: "agent-a", conversationId: "conv-1" }],
    });

    await Promise.resolve();

    // A second request went out for the pair the registry still holds -- the pair,
    // not whatever a page might have said -- and the reading came back from the
    // frame it caused. The old value was deleted above, so a `supported` here could
    // only have come from the new frame.
    expect(asked).toHaveLength(2);
    expect(asked[1]).toEqual({ agentId: "agent-a", conversationId: "conv-1" });
    expect(wiring.availabilityOf("agent-a")).toBe("supported");
  });

  it("bounds repeated drops of one link", async () => {
    const clock = createClock();
    const sent: string[] = [];

    const wiring = createSessionWiring({
      store: storeOf(createStore()),
      send: () => undefined,
      reloadInvoke: (call: CommandCall): Promise<CommandReply> => {
        sent.push(call.capability);

        return Promise.resolve({ ok: false, code: "NOT_CONNECTED" });
      },
      timers: clock.timers,
    });

    // A link that opens and immediately drops, over and over. Every close may cost
    // one recovery budget, and the count of budgets is what stops it: the loop
    // below is longer than the cap, and the number of requests does not follow it.
    for (let drop = 0; drop < 5; drop += 1) {
      wiring.agentLinkClosed("agent-a", {
        requested: false,
        pairs: [{ agentId: "agent-a", conversationId: "conv-1" }],
      });

      await Promise.resolve();
      await clock.drain();
    }

    // Two budgets of five, however many times it dropped.
    expect(sent).toHaveLength(10);
  });

  it("does nothing for an agent with no open pane", async () => {
    const clock = createClock();
    const sent: string[] = [];

    const wiring = createSessionWiring({
      store: storeOf(createStore()),
      send: () => undefined,
      reloadInvoke: (call: CommandCall): Promise<CommandReply> => {
        sent.push(call.capability);

        return Promise.resolve({ ok: false, code: "NOT_CONNECTED" });
      },
      timers: clock.timers,
    });

    // The registry still holds a pane, but on another agent: nothing is asked on its
    // behalf, and no timer is left behind either.
    wiring.agentLinkClosed("agent-a", {
      requested: false,
      pairs: [{ agentId: "agent-b", conversationId: "conv-2" }],
    });

    await Promise.resolve();
    await clock.drain();

    expect(sent).toEqual([]);
    expect(clock.waits).toEqual([]);
  });

  it("does not reopen the budget for a close this shell asked for", async () => {
    const clock = createClock();
    const sent: string[] = [];

    const wiring = createSessionWiring({
      store: storeOf(createStore()),
      send: () => undefined,
      reloadInvoke: (call: CommandCall): Promise<CommandReply> => {
        sent.push(call.capability);

        return Promise.resolve({ ok: false, code: "NOT_CONNECTED" });
      },
      timers: clock.timers,
    });

    wiring.primeReload({ agentId: "agent-a", conversationId: "conv-1" });
    await Promise.resolve();
    await clock.drain();

    expect(sent).toHaveLength(5);

    // The shell took this runtime down on purpose. Nothing is coming back for it,
    // so a later signal must not spend another budget on the same connection.
    wiring.agentLinkClosed("agent-a", {
      requested: true,
      pairs: [{ agentId: "agent-a", conversationId: "conv-1" }],
    });

    await Promise.resolve();
    await clock.drain();

    expect(sent).toHaveLength(5);
  });
});

/** The store cast to the shape the wiring reads. */
function factory(store: {
  select(request: { params?: { agentId?: string } }): { value: string };
  rebase(): void;
}): Parameters<typeof createSessionWiring>[0]["store"] {
  return store as unknown as Parameters<typeof createSessionWiring>[0]["store"];
}
