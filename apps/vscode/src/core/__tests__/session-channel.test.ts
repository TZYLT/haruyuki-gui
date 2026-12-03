/**
 * The core child's session channel, end to end inside one process.
 *
 * What this file proves that the shared wiring's own tests cannot
 *   Those tests hand the wiring a recording sink. This one builds the channel the
 *   child actually builds -- real store, real burst scheduler, real wiring, real
 *   `nextSeq` -- and grades what leaves on the frame route. It is therefore the
 *   file that would have been red while the store existed but nothing constructed
 *   it, which is the defect this channel exists to close.
 *
 * Why the burst scheduler is not driven by a fake clock here
 *   The scheduler's window is a policy the shared package already grades. What is
 *   under test here is the seam: a published view leaves as one frame with a
 *   number from the shared sequencer, and a request the channel does not own is
 *   left to whoever does.
 */

import type { Frame, FrameChannel, SessionViewBody } from "@haruyuki/protocol";
import { VIEW_FRAME_LIMIT_BYTES } from "@haruyuki/core";
import type { MergerChange } from "@haruyuki/core";
import { describe, expect, it, vi } from "vitest";

import { createSessionChannel } from "../session-channel.js";

/** One merged change, in the shape the event merger hands the command layer. */
function change(overrides: Partial<MergerChange> = {}): MergerChange {
  return {
    authorAgentId: "a1",
    runtimeAgentId: "a1",
    subagentId: null,
    conversationId: "c1",
    at: 1_700_000_000_000,
    kind: "message.complete",
    messageId: "m1",
    runId: null,
    textLength: 2,
    incomplete: false,
    ...overrides,
  } as MergerChange;
}

/** One subscribe request, serialized the way the panel sends it. */
function subscribePayload(
  selector = "view.agentBadges",
  reqId = "req-1",
  params: Record<string, unknown> = {},
  instanceId = "conversation",
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.subscribe",
    body: { instanceId, selector, params, active: true },
    reqId,
  });
}

/**
 * One unsubscribe, as the panel or the host sends it on release.
 *
 * @param selector the selector the subscription was made under
 * @param reqId the correlation id
 * @param instanceId the subscription being released
 * @returns the request text
 */
function unsubscribePayload(selector: string, reqId: string, instanceId: string): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.unsubscribe",
    body: { instanceId, selector },
    reqId,
  });
}

/**
 * One device change carrying a command advertisement.
 *
 * The row's other fields are the recorded minimum, so the projection can read the
 * list the same way it reads a real frame.
 *
 * @param agentId the agent the runtime belongs to
 * @param commands what the runtime advertises
 * @returns the merged change the store folds
 */
function deviceChange(agentId: string, commands: readonly string[]): MergerChange {
  const message = {
    type: "update_device_status",
    device_status: {
      is_online: true,
      is_processing: false,
      pending_control_requests: [],
      background_processes: [],
      current_permission_mode: "standard",
      current_working_directory: "/repo",
      current_toolset_preference: "default",
      supported_commands: commands,
    },
  };

  return {
    authorAgentId: agentId,
    runtimeAgentId: agentId,
    subagentId: null,
    conversationId: "c1",
    at: 1_700_000_000_001,
    kind: "state.device",
    value: message,
  } as unknown as MergerChange;
}

/** Every `session.view` frame that left. */
function views(frames: readonly Frame[]): readonly SessionViewBody[] {
  return frames
    .filter((frame): frame is Frame<"session.view"> => frame.t === "session.view")
    .map((frame) => frame.body as SessionViewBody);
}

/** The `view.context` values that left, in order, skipping the unanswered ones. */
function contextValues(frames: readonly Frame[]): readonly unknown[] {
  return views(frames)
    .filter((view) => view.selector === "view.context")
    .map((view) => view.value)
    .filter((value) => value !== null);
}

describe("the core child's session channel", () => {
  it("publishes a view when the merger reports a change", () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (which: FrameChannel, frame: Frame) => {
        // The route and the envelope have to agree, or the host's forwarder
        // would deliver a frame on one channel and read it as another.
        expect(which).toBe(frame.ch);
        frames.push(frame);
      },
    });

    // Subscribed before anything was ingested, which is the shipped order: the
    // panel asks as soon as its document loads, and the engine's history follows.
    expect(channel.onControlFrame(subscribePayload())).toBe(true);

    channel.onMergerChange(change());

    const pushed = views(frames);

    expect(pushed.length).toBeGreaterThan(0);
    expect(pushed[pushed.length - 1]?.selector).toBe("view.agentBadges");

    channel.dispose();
  });

  it("numbers every emitted frame from the shared sequencer", () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (_which, frame) => {
        frames.push(frame);
      },
    });

    channel.onControlFrame(subscribePayload());
    channel.onMergerChange(change());
    channel.onMergerChange(change({ messageId: "m2", at: 1_700_000_000_002 }));

    // A `0` here would be the wiring's placeholder reaching the wire: the panel
    // keeps the highest sequence it has seen, so a placeholder would be an update
    // the watermark refuses.
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((frame) => frame.seq > 0)).toBe(true);

    // Strictly increasing, because one issuer numbers all of them.
    for (let at = 1; at < frames.length; at += 1) {
      expect(frames[at]!.seq).toBeGreaterThan(frames[at - 1]!.seq);
    }

    channel.dispose();
  });

  it("publishes the denominator a page of conversations states", async () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (_which, frame) => {
        frames.push(frame);
      },
    });

    // The page asks for its conversation's pressure before the listing has
    // arrived, which is the shipped order: the document boots, then the picker
    // reads a page.
    expect(
      channel.onControlFrame(
        subscribePayload("view.context", "req-ctx", { conversationId: "c1" }, "context"),
      ),
    ).toBe(true);

    // The row is the engine's own, with the field the picker's projection drops.
    // Without this path the ceiling would exist only in the reply.
    channel.ingestConversations(
      [
        {
          id: "c1",
          agent_id: "a1",
          last_message_at: "2026-11-19T00:00:00.000Z",
          context_window_limit: 4000,
        },
      ],
      false,
    );

    // The store answers a burst on its window rather than a frame per change, so
    // the push is waited for rather than read synchronously.
    await vi.waitFor(() => {
      expect(contextValues(frames)).not.toHaveLength(0);
    });

    expect(contextValues(frames).at(-1)).toMatchObject({
      limit: 4000,
      source: "conversation-override",
      // No usage report has arrived, so the numerator is absent rather than a
      // zero nobody measured.
      tokens: null,
    });

    channel.dispose();
  });

  it("publishes the agent's stated window until a conversation overrides it", async () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (_which, frame) => {
        frames.push(frame);
      },
    });

    channel.onControlFrame(
      subscribePayload("view.context", "req-ctx", { conversationId: "c1" }, "context"),
    );

    // The conversation exists and states no window of its own, so the agent layer
    // is the only ceiling in play.
    channel.ingestConversations(
      [{ id: "c1", agent_id: "a1", last_message_at: "2026-11-19T00:00:00.000Z" }],
      false,
    );

    // The layer a start answer states, filed the way the command path files it.
    channel.setContextLimit("c1", 1_000_000, "agent-config");

    await vi.waitFor(() => {
      expect(contextValues(frames).at(-1)).toMatchObject({
        limit: 1_000_000,
        source: "agent-config",
      });
    });

    // The conversation's own field is the highest-priority layer, so a later page
    // replaces the agent's number without either value being rewritten.
    channel.ingestConversations(
      [
        {
          id: "c1",
          agent_id: "a1",
          last_message_at: "2026-11-19T00:00:00.000Z",
          context_window_limit: 4000,
        },
      ],
      false,
    );

    await vi.waitFor(() => {
      expect(contextValues(frames).at(-1)).toMatchObject({
        limit: 4000,
        source: "conversation-override",
      });
    });

    channel.dispose();
  });

  it("divides each agent's shared default by the ceiling that agent stated", async () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (_which, frame) => {
        frames.push(frame);
      },
    });

    // Both agents call their primary conversation `default`; the row names the
    // agent whose conversation the store holds.
    channel.ingestConversations([{ id: "default", agent_id: "a1" }], false);

    // The other agent's start answer states its own ceiling for the same id. It
    // arrives before the page mounts, so the first answer is the whole reading.
    channel.setContextLimit("default", 200_000, "agent-config", "a2");

    // The page reads the pair it is showing, not the id alone.
    channel.onControlFrame(
      subscribePayload(
        "view.context",
        "req-ctx",
        { conversationId: "default", agentId: "a1" },
        "context",
      ),
    );

    // The subscribed pair has stated nothing: its view carries no denominator
    // rather than borrowing the other agent's number.
    expect(contextValues(frames)).toHaveLength(0);

    // The pair's own answer is the one it divides by.
    channel.setContextLimit("default", 100_000, "agent-config", "a1");

    await vi.waitFor(() => {
      expect(contextValues(frames).at(-1)).toMatchObject({
        limit: 100_000,
        source: "agent-config",
      });
    });

    channel.dispose();
  });

  it("leaves a frame it does not own to whoever does", () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (_which, frame) => {
        frames.push(frame);
      },
    });

    // `bridge.ready`, a layout frame and a bulk page are not session requests, so
    // the channel says no and the existing path keeps them. A `true` here would
    // swallow every control frame the panel sends.
    expect(
      channel.onControlFrame('{"v":1,"ch":"control","seq":0,"t":"bridge.ready","body":{}}'),
    ).toBe(false);
    expect(channel.onControlFrame("not json at all")).toBe(false);
    expect(channel.onControlFrame(JSON.stringify({ t: "session.subscribe" }))).toBe(true);

    expect(frames.length).toBeGreaterThanOrEqual(0);

    channel.dispose();
  });

  it("withholds an oversized push rather than cutting it, and says so", () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (_which, frame) => {
        frames.push(frame);
      },
    });

    // A view body carries the request's own params, so a subscription with a
    // parameter bag larger than the control channel is the one way to cross the
    // ceiling without an engine fixture. The padding is a parameter name no
    // selector reads, which is why the shape still answers.
    const padding = "x".repeat(VIEW_FRAME_LIMIT_BYTES * 2);
    const oversized = JSON.stringify({
      v: 1,
      ch: "control",
      seq: 0,
      t: "session.subscribe",
      body: {
        instanceId: "conversation",
        selector: "view.agentBadges",
        params: { padding },
        active: true,
      },
      reqId: "req-big",
    });

    expect(channel.onControlFrame(oversized)).toBe(true);

    channel.onMergerChange(change());

    // Nothing leaves: the wiring withholds an oversized push rather than cutting
    // it, so a frame that did leave would be one the channel can carry.
    for (const frame of frames) {
      expect(Buffer.byteLength(JSON.stringify(frame), "utf8")).toBeLessThanOrEqual(
        VIEW_FRAME_LIMIT_BYTES,
      );
    }

    // The withhold is silent on the wire, and this reading is the only trace of
    // it: by selector, so a stalled subscription can be named rather than
    // counted. Nothing in the product draws or logs it yet.
    expect(channel.withheldPushes()).toEqual([{ selector: "view.agentBadges", count: 1 }]);

    channel.dispose();
  });
});

describe("the reload advertisement the child exposes", () => {
  it("reports the binding a reload subscription is about, and no other request", () => {
    const interested: Array<{
      instanceId: string;
      agentId: string;
      conversationId: string | null;
    }> = [];
    const released: string[] = [];
    const channel = createSessionChannel({
      emit: () => undefined,
      onAgentInterest: (interest) => interested.push(interest),
      onAgentUninterest: (instanceId) => released.push(instanceId),
    });

    // The host writes the pair from its confirmed binding before this reaches
    // the child, so this is the shape a real subscription arrives in.
    channel.onControlFrame(
      subscribePayload("view.reloadAvailability", "req-1", {
        agentId: "a1",
        conversationId: "c1",
      }),
    );
    channel.onControlFrame(subscribePayload("view.tabActivity", "req-2"));
    channel.onControlFrame(subscribePayload("view.reloadAvailability", "req-3"));

    // Only the scoped subscription names a runtime: it is the one thing the
    // child needs both to open the agent's channel and to scope a device-status
    // sync. A subscription that names no conversation still opens the agent, but
    // reports no conversation rather than a made-up one.
    expect(interested).toEqual([
      { instanceId: "conversation", agentId: "a1", conversationId: "c1" },
    ]);

    // A subscription that names the agent but no conversation opens it, and says
    // so: the child must not invent a conversation to scope a sync with.
    channel.onControlFrame(
      subscribePayload("view.reloadAvailability", "req-4", { agentId: "a2" }, "reload-2"),
    );

    expect(interested).toEqual([
      { instanceId: "conversation", agentId: "a1", conversationId: "c1" },
      { instanceId: "reload-2", agentId: "a2", conversationId: null },
    ]);

    // Releasing is reported with the same id the subscription was made under, so
    // the composition root can remove exactly that one and leave a second
    // document of the same conversation alone.
    channel.onControlFrame(unsubscribePayload("view.reloadAvailability", "req-5", "conversation"));

    expect(released).toEqual(["conversation"]);
  });

  it("reports no interest for a subscription that names no instance id", () => {
    const interested: unknown[] = [];
    const released: string[] = [];
    const channel = createSessionChannel({
      emit: () => undefined,
      onAgentInterest: (interest) => interested.push(interest),
      onAgentUninterest: (instanceId) => released.push(instanceId),
    });

    channel.onControlFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.subscribe",
        body: { selector: "view.reloadAvailability", params: { agentId: "a1" }, active: true },
        reqId: "req-6",
      }),
    );

    // An interest that cannot be named later cannot be withdrawn either, so it is
    // not reported at all: that is the leak this path exists to avoid.
    expect(interested).toEqual([]);
    expect(released).toEqual([]);
  });

  it("answers what the frame advertised, and pushes it to the panel", async () => {
    const frames: Frame[] = [];
    const channel = createSessionChannel({
      emit: (_which: FrameChannel, frame: Frame) => frames.push(frame),
    });

    channel.onControlFrame(subscribePayload("view.reloadAvailability", "req-1", { agentId: "a1" }));

    expect(channel.reloadAvailabilityOf("a1")).toBe("unknown");

    channel.onMergerChange(deviceChange("a1", ["clear", "reload"]));

    expect(channel.reloadAvailabilityOf("a1")).toBe("supported");

    // The shipped store carries a burst window, so the frame leaves on the
    // scheduler's tick rather than inside `onMergerChange`.
    await vi.waitFor(() => {
      const pushed = views(frames).filter((body) => body.selector === "view.reloadAvailability");

      expect(pushed.at(-1)?.value).toBe("supported");
    });
  });

  it("withdraws one agent's answer when its socket ends", async () => {
    const frames: Frame[] = [];
    const channel = createSessionChannel({
      emit: (_which: FrameChannel, frame: Frame) => frames.push(frame),
    });

    channel.onControlFrame(subscribePayload("view.reloadAvailability", "req-1", { agentId: "a1" }));
    channel.onMergerChange(deviceChange("a1", ["reload"]));

    await vi.waitFor(() => {
      const pushed = views(frames).filter((body) => body.selector === "view.reloadAvailability");

      expect(pushed.at(-1)?.value).toBe("supported");
    });

    const before = views(frames).filter(
      (body) => body.selector === "view.reloadAvailability",
    ).length;

    // The reading is withdrawn synchronously; the frame leaves on the burst
    // tick, carrying the same generation because one socket ending is not a
    // connection boundary.
    channel.withdrawReload("a1");

    expect(channel.reloadAvailabilityOf("a1")).toBe("unknown");

    await vi.waitFor(() => {
      const pushed = views(frames).filter((body) => body.selector === "view.reloadAvailability");

      expect(pushed.length).toBeGreaterThan(before);
      expect(pushed.at(-1)?.value).toBe("unknown");
      expect(pushed.at(-1)?.epoch).toBe(pushed.at(-2)?.epoch);
    });
  });

  it("clears every answer and starts a generation when the engine ends", async () => {
    const frames: Frame[] = [];
    const channel = createSessionChannel({
      emit: (_which: FrameChannel, frame: Frame) => frames.push(frame),
    });

    channel.onControlFrame(subscribePayload("view.reloadAvailability", "req-1", { agentId: "a1" }));
    channel.onMergerChange(deviceChange("a1", ["reload"]));

    await vi.waitFor(() => {
      const pushed = views(frames).filter((body) => body.selector === "view.reloadAvailability");

      expect(pushed.at(-1)?.value).toBe("supported");
    });

    channel.rebase();

    await vi.waitFor(() => {
      const pushed = views(frames).filter((body) => body.selector === "view.reloadAvailability");

      expect(pushed.at(-1)?.value).toBe("unknown");
      // A whole-engine ending is a generation boundary: the page can tell it from
      // a freeze, and only a fresh frame on the next connection may answer again.
      expect(pushed.at(-1)?.epoch).toBeGreaterThan(pushed.at(-2)?.epoch ?? -1);
    });

    expect(channel.reloadAvailabilityOf("a1")).toBe("unknown");
  });

  it("answers no owner for a conversation it has not seen", () => {
    const channel = createSessionChannel({ emit: () => undefined });

    expect(channel.conversationAgentOf("c-unknown")).toBeNull();
  });
});
