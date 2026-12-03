/**
 * The hand-off that initializes an agent's first conversation.
 *
 * Two entry points share it: the settings page's explicit bind, and the ordinary
 * creation route that a rail click or the empty state reaches. The facts pinned
 * here are the ones the reported refusal depends on -- a normal entry's new
 * conversation carries the safe starting tier, a failed or replaced connection
 * leaves the marker alone, and a later bind does not undo an initialized agent.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply, MergerChange } from "@haruyuki/core";

import { createSettingsCapabilityGuard } from "../../command/settings-capabilities.js";
import { createSettingsActions } from "../settings-actions.js";
import {
  createAgentPendingProbe,
  type PendingAgentState,
  type PendingAgents,
} from "../settings-pending.js";
import { PROVIDERS, answered } from "./settings-actions-fixtures.js";

/** A marker store that records what the hand-off does to it. */
interface Marker extends PendingAgents {
  state: PendingAgentState;
  clears: number;
}

/**
 * A marker store over one agent's state.
 *
 * @param initial the state the store starts in
 * @returns the store, with the mutations it received
 */
function markerOf(initial: PendingAgentState): Marker {
  const handle: Marker = {
    state: initial,
    clears: 0,
    read: async () => handle.state,
    add: async () => {
      handle.state = "pending";
      return true;
    },
    clear: async () => {
      handle.clears += 1;
      handle.state = "configured";
      return true;
    },
  };

  return handle;
}

/**
 * A device-status stream whose scope can move with the pair under test.
 *
 * The tier check only accepts a `state.device` change stamped for the pair it
 * asked about, so a bind to a created conversation and a later bind to the
 * agent-direct one need different scopes on the same stream.
 */
function deviceStatusStream(initial: string | null): {
  readonly changes: { subscribe: (callback: (change: MergerChange) => void) => () => void };
  readonly emit: () => void;
  readonly use: (scope: { agentId: string; conversationId: string }) => void;
  mode: string | null;
} {
  const listeners = new Set<(change: MergerChange) => void>();
  let scope = { agentId: "agent-1", conversationId: "default" };
  const state = {
    mode: initial,
    changes: {
      subscribe: (callback: (change: MergerChange) => void) => {
        listeners.add(callback);

        return () => {
          listeners.delete(callback);
        };
      },
    },
    use: (next: { agentId: string; conversationId: string }): void => {
      scope = next;
    },
    emit: (): void => {
      const change = {
        kind: "state.device",
        value: {
          runtime: { agent_id: scope.agentId, conversation_id: scope.conversationId },
          event_seq: 1,
          device_status: {
            current_permission_mode: state.mode,
            permission_mode_locked: false,
          },
        },
      } as unknown as MergerChange;

      for (const listener of listeners) listener(change);
    },
  };

  return state;
}

/** One command path that records the calls and answers from a script. */
function dispatcher(handler: (call: CommandCall) => CommandReply | Promise<CommandReply>): {
  readonly calls: CommandCall[];
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
} {
  const calls: CommandCall[] = [];

  return {
    calls,
    invoke: async (call) => {
      calls.push(call);

      return await handler(call);
    },
  };
}

/** The switch answer for the runtime the caller named. */
function bound(call: CommandCall): CommandReply {
  return answered({ runtime: call.runtime, created: { agent: false, conversation: false } });
}

/** The action set over one dispatcher, with the given marker and stream. */
function actionsWith(options: {
  readonly handler: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly pending: PendingAgents;
  readonly changes?: {
    subscribe: (callback: (change: MergerChange) => void) => () => void;
  };
  readonly generation?: () => number;
  readonly remember?: (pair: { agentId: string; conversationId: string }) => void;
}) {
  const rig = dispatcher(options.handler);

  return {
    rig,
    actions: createSettingsActions({
      invoke: rig.invoke,
      changes: options.changes ?? { subscribe: () => () => undefined },
      currentScope: () => ({ agentId: "agent-new", conversationId: "conv-1" }),
      generation: options.generation ?? (() => 7),
      rememberConversation: options.remember ?? (() => undefined),
      noticePath: `${process.env["TEMP"] ?? "/tmp"}/haruyuki-first-conversation-notices.json`,
      pending: options.pending,
    }),
  };
}

describe("initializeConversation: a normal entry's first chat", () => {
  it("binds the created conversation at the safe tier and clears the marker", async () => {
    const pending = markerOf("pending");
    const remembered: { agentId: string; conversationId: string }[] = [];
    const stream = deviceStatusStream("standard");
    const switches: CommandCall[] = [];

    const { actions, rig } = actionsWith({
      pending,
      changes: stream.changes,
      remember: (pair) => remembered.push(pair),
      handler: (call) => {
        if (call.capability === "conversation.switch") {
          switches.push(call);
          stream.use({
            agentId: "agent-new",
            conversationId: "conv-1",
          });

          return bound(call);
        }
        if (call.capability === "conversation.sync") {
          stream.emit();

          return answered({});
        }

        return PROVIDERS;
      },
    });

    const result = await actions.initializeConversation("agent-new", "conv-1", false);

    expect(result).toEqual({
      ok: true,
      pair: { agentId: "agent-new", conversationId: "conv-1" },
    });
    // The same shape the settings hand-off sends: the tier is stated, the scope
    // travels as the call's runtime, and the recover flags are the bind's.
    expect(switches).toHaveLength(1);
    expect(switches[0]?.body).toMatchObject({
      mode: "standard",
      force_device_status: true,
      wait_for_replay: true,
      recover_approvals: true,
    });
    expect(switches[0]?.runtime).toEqual({
      agent_id: "agent-new",
      conversation_id: "conv-1",
    });
    expect(pending.clears).toBe(1);
    expect(pending.state).toBe("configured");
    expect(remembered).toEqual([{ agentId: "agent-new", conversationId: "conv-1" }]);
    // Nothing but the bind and the tier read went out.
    expect(rig.calls.map((call) => call.capability)).toEqual([
      "conversation.switch",
      "conversation.sync",
    ]);
  });

  it("initializes on the next attempt after a refused bind", async () => {
    const pending = markerOf("pending");
    const stream = deviceStatusStream("standard");
    let switches = 0;

    const { actions } = actionsWith({
      pending,
      changes: stream.changes,
      handler: (call) => {
        if (call.capability === "conversation.switch") {
          switches += 1;

          if (switches === 1) {
            return {
              ok: false,
              code: "NOT_CONNECTED",
              detail: "the channel closed while the request was in flight",
            };
          }

          stream.use({ agentId: "agent-new", conversationId: "conv-1" });

          return bound(call);
        }
        if (call.capability === "conversation.sync") {
          stream.emit();

          return answered({});
        }

        return PROVIDERS;
      },
    });

    // The reader clicks again after the refusal: the marker was kept, so the
    // second attempt still treats the conversation as needing the safe tier.
    const first = await actions.initializeConversation("agent-new", "conv-1", false);

    expect(first.ok).toBe(false);
    expect(pending.state).toBe("pending");

    const second = await actions.initializeConversation("agent-new", "conv-1", false);

    expect(second.ok).toBe(true);
    expect(pending.state).toBe("configured");
    expect(pending.clears).toBe(1);
  });

  it("sends nothing for an agent whose tier is already verified", async () => {
    const pending = markerOf("configured");
    const { actions, rig } = actionsWith({ pending, handler: () => PROVIDERS });

    const result = await actions.initializeConversation("agent-new", "conv-1", false);

    expect(result.ok).toBe(true);
    expect(rig.calls).toEqual([]);
    expect(pending.clears).toBe(0);
  });

  it("leaves the marker pending when the bind is refused in flight", async () => {
    const pending = markerOf("pending");
    const remembered: unknown[] = [];
    const { actions } = actionsWith({
      pending,
      remember: (pair) => remembered.push(pair),
      handler: (call) =>
        call.capability === "conversation.switch"
          ? {
              ok: false,
              code: "NOT_CONNECTED",
              detail: "the channel closed while the request was in flight",
            }
          : answered({}),
    });

    const result = await actions.initializeConversation("agent-new", "conv-1", false);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.detail).toContain("in flight");
    expect(pending.clears).toBe(0);
    expect(pending.state).toBe("pending");
    expect(remembered).toEqual([]);
  });

  it("does not clear the marker when the connection is replaced by the switch", async () => {
    let generation = 7;
    const pending = markerOf("pending");
    const stream = deviceStatusStream("standard");
    const switches: string[] = [];

    const { actions } = actionsWith({
      pending,
      changes: stream.changes,
      generation: () => generation,
      handler: (call) => {
        if (call.capability !== "conversation.switch") return answered({});

        switches.push("switch");
        generation = 8;

        return bound(call);
      },
    });

    const result = await actions.initializeConversation("agent-new", "conv-1", false);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.detail).toContain("connection changed");
    expect(switches).toHaveLength(1);
    expect(pending.clears).toBe(0);
    expect(pending.state).toBe("pending");
  });

  it("keeps the marker when the tier cannot be verified", async () => {
    const pending = markerOf("pending");
    const stream = deviceStatusStream(null);

    const { actions } = actionsWith({
      pending,
      changes: stream.changes,
      handler: (call) => {
        if (call.capability === "conversation.switch") return bound(call);
        if (call.capability === "conversation.sync") {
          stream.emit();

          return answered({});
        }
        if (call.capability === "device.setState") {
          return { ok: false, code: "COMMAND_BAD_PAYLOAD", detail: "the engine refused the tier" };
        }

        return PROVIDERS;
      },
    });

    const result = await actions.initializeConversation("agent-new", "conv-1", false);

    expect(result.ok).toBe(false);
    expect(pending.clears).toBe(0);
    expect(pending.state).toBe("pending");
  });

  it("refuses on an unreadable marker without asking the engine", async () => {
    const pending = markerOf("unreadable");
    const { actions, rig } = actionsWith({ pending, handler: () => PROVIDERS });

    const result = await actions.initializeConversation("agent-new", "conv-1", false);

    expect(result.ok).toBe(false);
    expect(rig.calls).toEqual([]);
  });

  it("initializes an old zero-history agent whose marker is absent", async () => {
    const pending = markerOf("configured");
    const remembered: { agentId: string; conversationId: string }[] = [];
    const stream = deviceStatusStream("standard");
    const switches: CommandCall[] = [];

    const { actions } = actionsWith({
      pending,
      changes: stream.changes,
      remember: (pair) => remembered.push(pair),
      handler: (call) => {
        if (call.capability === "conversation.switch") {
          switches.push(call);
          stream.use({ agentId: "agent-new", conversationId: "conv-1" });

          return bound(call);
        }
        if (call.capability === "conversation.sync") {
          stream.emit();

          return answered({});
        }

        return PROVIDERS;
      },
    });

    const result = await actions.initializeConversation("agent-new", "conv-1", true);

    expect(result.ok).toBe(true);
    // No marker to clear, but the safe tier is still stated: an engine default
    // must not become this agent's first choice by omission.
    expect(switches.at(-1)?.body).toMatchObject({ mode: "standard" });
    expect(pending.clears).toBe(0);
    expect(remembered).toEqual([{ agentId: "agent-new", conversationId: "conv-1" }]);
  });
});

describe("the two entry points share one hand-off", () => {
  it("a later settings bind of an initialized agent omits the mode", async () => {
    const pending = markerOf("pending");
    const stream = deviceStatusStream("standard");
    const switches: CommandCall[] = [];

    const { actions } = actionsWith({
      pending,
      changes: stream.changes,
      handler: (call) => {
        if (call.capability === "agent.createPreset") {
          return answered({ agent_id: "agent-new", name: "New agent", model: "h" });
        }
        if (call.capability === "conversation.switch") {
          switches.push(call);
          const runtime = call.runtime as { agent_id: string; conversation_id: string };
          stream.use({ agentId: runtime.agent_id, conversationId: runtime.conversation_id });

          return bound(call);
        }
        if (call.capability === "conversation.sync") {
          stream.emit();

          return answered({});
        }

        return PROVIDERS;
      },
    });

    await actions.createAgent({ personality: "blank", modelHandle: "h" });

    await expect(
      actions.initializeConversation("agent-new", "conv-1", false),
    ).resolves.toMatchObject({ ok: true });

    stream.use({ agentId: "agent-new", conversationId: "default" });

    await expect(actions.bindAgent("agent-new")).resolves.toMatchObject({ ok: true });

    expect(switches[0]?.body).toMatchObject({ mode: "standard" });
    // The agent now has a stored tier; restating the safe value would reset a
    // choice the reader made after the first chat.
    expect(switches[1]?.body).not.toHaveProperty("mode");
    // The marker was cleared by the initialization, not by the later bind.
    expect(pending.clears).toBe(1);
  });
});

describe("the settings route is the only authorized path", () => {
  it("still refuses a renderer that names the bind capability on the generic channel", () => {
    const guard = createSettingsCapabilityGuard(() => null);

    expect(
      guard({
        sender: {} as never,
        call: { capability: "conversation.switch", body: {}, runtime: undefined },
        binding: null,
      }),
    ).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
  });

  it("issues the initialization through the settings dispatcher, not a second client", async () => {
    const pending = markerOf("pending");
    const stream = deviceStatusStream("standard");
    const { actions, rig } = actionsWith({
      pending,
      changes: stream.changes,
      handler: (call) => {
        if (call.capability === "conversation.switch") {
          stream.use({ agentId: "agent-new", conversationId: "conv-1" });

          return bound(call);
        }
        if (call.capability === "conversation.sync") {
          stream.emit();

          return answered({});
        }

        return PROVIDERS;
      },
    });

    await actions.initializeConversation("agent-new", "conv-1", false);

    // Every request took the same command path the settings page uses, and each
    // one names a capability only the settings route may issue. The renderer
    // gate above refuses the same name on the generic channel.
    expect(rig.calls.map((call) => call.capability)).toEqual([
      "conversation.switch",
      "conversation.sync",
    ]);
    expect(
      rig.calls.every((call) => call.runtime === undefined || typeof call.runtime === "object"),
    ).toBe(true);
    // The send guard sees the same store: after the hand-off the agent is no
    // longer pending, which is what lets the ordinary Composer send.
    expect(await createAgentPendingProbe(pending)("agent-new")).toBe(false);
  });
});
