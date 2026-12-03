/**
 * The desktop projections around the shared settings actions.
 *
 * These cases use a recording command port, so they prove what this desktop
 * sends and how it maps the answer without a socket: the page's provider rows,
 * the credential scrub on a refused connect, and the explicit-create handoff
 * that must not create a second agent.
 */

import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createSettingsActions } from "../settings-actions.js";
import {
  actionsFor,
  answered,
  PROVIDERS,
  recording,
  statusStream,
} from "./settings-actions-fixtures.js";

describe("provider projections", () => {
  it("refreshes the model catalogue and falls back when the engine refuses the refresh", async () => {
    const bodies: unknown[] = [];
    const { actions } = actionsFor((call) => {
      expect(call.capability).toBe("model.list");
      bodies.push(call.body);
      return bodies.length === 1
        ? { ok: false, code: "REJECTED", detail: "refresh failed" }
        : answered({ entries: [{ handle: "deepseek/deepseek-flash", label: "Flash" }] });
    });
    expect(await actions.readModels()).toMatchObject({
      ok: true,
      value: [{ handle: "deepseek/deepseek-flash" }],
    });
    expect(bodies).toEqual([{ force: true }, {}]);
  });

  it("maps the shared catalogue onto the page's rows", async () => {
    const { actions } = actionsFor(() => PROVIDERS);

    const result = await actions.readProviders();

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual([
      {
        id: "deepseek",
        displayName: "DeepSeek",
        fields: [{ key: "apiKey", secret: true, required: true }],
        configured: true,
        verification: "unchecked",
      },
    ]);
  });

  it("never returns the submitted credential in a refused connect", async () => {
    const secret = "sk-live-abcdefgh";
    const { actions, rig } = actionsFor((call) =>
      call.capability === "provider.connect"
        ? {
            ok: false,
            code: "REJECTED",
            detail: `the provider refused ${secret}`,
            engineText: `bad key ${secret}`,
          }
        : PROVIDERS,
    );

    const result = await actions.connectProvider({
      providerId: "deepseek",
      fields: { apiKey: secret },
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.failure.detail).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain(secret);
    // The secret did travel to the engine command, and nowhere else.
    expect(rig.calls).toHaveLength(1);
    expect(JSON.stringify(rig.calls[0]?.body)).toContain(secret);
  });
});

describe("a refused create", () => {
  it("hands the engine's own words to the page, not the client's wrapper", async () => {
    // The acceptance failure: the engine created the agent and then failed to
    // initialize its memory repository ("env: failed to run command
    // '.git/hooks/pre-commit': Permission denied"). The page drew only "the
    // engine refused the change", because the reason never left this action.
    // Red when: the failure carries the client's sentence, which prefixes the
    // reason with "the engine refused request <id>: ".
    const engineText =
      "Command failed: git commit -m chore: initialize local memory\n" +
      "env: failed to run command '.git/hooks/pre-commit': Permission denied";
    const { actions } = actionsFor(() => ({
      ok: false,
      code: "REJECTED",
      detail: `the engine refused request req-1: ${engineText}`,
      engineText,
    }));

    const result = await actions.createAgent({ personality: "blank", modelHandle: "h" });

    expect(result).toMatchObject({ ok: false, failure: { phase: "save", detail: engineText } });
  });

  it("falls back to the client's sentence when the engine said nothing", async () => {
    // Red when: an absent engine text becomes undefined in the page's failure,
    // which drops the only reason the shell has.
    const { actions } = actionsFor(() => ({
      ok: false,
      code: "REJECTED",
      detail: "the engine refused request req-1",
    }));

    const result = await actions.createAgent({ personality: "blank", modelHandle: "h" });

    expect(result).toMatchObject({
      ok: false,
      failure: { phase: "save", detail: "the engine refused request req-1" },
    });
  });
});

describe("the explicit-create handoff", () => {
  it("binds a newly created agent at standard, then rebinds it without a mode", async () => {
    const bodies: Record<string, unknown>[] = [];
    const remembered: { agentId: string; conversationId: string }[] = [];
    const status = statusStream("standard");

    const { actions } = actionsFor(
      (call) => {
        if (call.capability === "agent.createPreset") {
          return answered({ agent_id: "agent-1", name: "New agent", model: "h" });
        }

        if (call.capability === "conversation.switch") {
          bodies.push(call.body);

          return answered({
            runtime: { agent_id: "agent-1", conversation_id: "default" },
            created: { agent: false, conversation: false },
          });
        }

        if (call.capability === "conversation.sync") {
          status.emit();

          return answered({});
        }

        return PROVIDERS;
      },
      {
        changes: status.changes,
        remember: (pair) => {
          remembered.push(pair);
        },
      },
    );

    const created = await actions.createAgent({ personality: "blank", modelHandle: "h" });

    expect(created.ok).toBe(true);

    const first = await actions.bindAgent("agent-1");

    expect(first.ok).toBe(true);
    expect(bodies.at(-1)?.["mode"]).toBe("standard");
    expect(remembered.at(-1)).toEqual({ agentId: "agent-1", conversationId: "default" });

    const second = await actions.bindAgent("agent-1");

    expect(second.ok).toBe(true);
    // The agent now has a stored tier; restating `standard` would reset a choice
    // the reader made after the creation.
    expect(bodies.at(-1)).not.toHaveProperty("mode");
  });

  it("never creates an agent from the bind path", async () => {
    const status = statusStream("standard");
    const { actions, rig } = actionsFor(
      (call) =>
        call.capability === "conversation.sync"
          ? (status.emit(), answered({}))
          : answered({
              runtime: { agent_id: "agent-1", conversation_id: "default" },
              created: { agent: false, conversation: false },
            }),
      { changes: status.changes },
    );

    await actions.bindAgent("agent-1");

    // The switch is the only mutation; the tier read follows it.
    expect(rig.calls.map((call) => call.capability)).toEqual([
      "conversation.switch",
      "conversation.sync",
    ]);
    expect(rig.calls[0]?.body).not.toHaveProperty("create_agent");
  });

  it("still states the safe tier when a created agent reconnects before its first bind", async () => {
    let generation = 7;
    const bodies: Record<string, unknown>[] = [];
    const status = statusStream(null);
    const writes: string[] = [];

    const { actions } = actionsFor(
      (call) => {
        if (call.capability === "agent.createPreset") {
          return answered({ agent_id: "agent-1", name: "New agent", model: "h" });
        }

        if (call.capability === "conversation.switch") {
          bodies.push(call.body);

          return answered({
            runtime: { agent_id: "agent-1", conversation_id: "default" },
            created: { agent: false, conversation: false },
          });
        }

        if (call.capability === "device.setState") {
          const payload = call.body["payload"] as { mode?: unknown } | undefined;
          writes.push(String(payload?.mode));

          return answered({});
        }

        if (call.capability === "conversation.sync") {
          // After the write, the engine would report the new value; before it,
          // the created agent has no tier at all.
          if (writes.length > 0) status.mode = "standard";

          status.emit();

          return answered({});
        }

        return PROVIDERS;
      },
      { changes: status.changes, generation: () => generation },
    );

    await actions.createAgent({ personality: "blank", modelHandle: "h" });

    generation = 8;

    const bound = await actions.bindAgent("agent-1");

    expect(bound.ok).toBe(true);
    // The agent was created but never verified: an omitted mode here would let
    // the engine's own default become the tier.
    expect(bodies.at(-1)?.["mode"]).toBe("standard");
    // The empty reading is repaired, not treated as a choice.
    expect(writes).toEqual(["standard"]);
  });

  it("preserves a changed tier when an initialized agent reconnects", async () => {
    let generation = 7;
    const bodies: Record<string, unknown>[] = [];
    const status = statusStream("standard");

    const { actions } = actionsFor(
      (call) => {
        if (call.capability === "agent.createPreset") {
          return answered({ agent_id: "agent-1", name: "New agent", model: "h" });
        }

        if (call.capability === "conversation.switch") {
          bodies.push(call.body);

          return answered({
            runtime: { agent_id: "agent-1", conversation_id: "default" },
            created: { agent: false, conversation: false },
          });
        }

        if (call.capability === "conversation.sync") {
          status.emit();

          return answered({});
        }

        return PROVIDERS;
      },
      { changes: status.changes, generation: () => generation },
    );

    await actions.createAgent({ personality: "blank", modelHandle: "h" });
    await actions.bindAgent("agent-1");

    generation = 8;
    status.mode = "acceptEdits";

    const rebound = await actions.bindAgent("agent-1");

    expect(rebound.ok).toBe(true);
    // The first bind was verified, so the reconnect reads the reader's later
    // choice and must not restate `standard`.
    expect(bodies.at(-1)).not.toHaveProperty("mode");
  });

  it("carries the uninitialized marker across a full process restart", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "haruyuki-pending-restart-"));
    const pendingPath = path.join(root, "settings-pending-agents.json");
    const status = statusStream(null);
    const bodies: Record<string, unknown>[] = [];
    const writes: string[] = [];

    const deps = {
      changes: status.changes,
      noticePath: path.join(root, "settings-notices.json"),
      pendingPath,
    };
    const handler = (call: CommandCall): CommandReply => {
      if (call.capability === "agent.createPreset") {
        return answered({ agent_id: "agent-1", name: "New agent", model: "h" });
      }

      if (call.capability === "conversation.switch") {
        bodies.push(call.body);

        return answered({
          runtime: { agent_id: "agent-1", conversation_id: "default" },
          created: { agent: false, conversation: false },
        });
      }

      if (call.capability === "device.setState") {
        const payload = call.body["payload"] as { mode?: unknown } | undefined;
        writes.push(String(payload?.mode));
        status.mode = "standard";

        return answered({});
      }

      if (call.capability === "conversation.sync") {
        status.emit();

        return answered({});
      }

      return PROVIDERS;
    };

    const firstProcess = createSettingsActions({
      ...deps,
      invoke: async (call) => handler(call),
      currentScope: () => ({ agentId: "agent-1", conversationId: "default" }),
      generation: () => 7,
      rememberConversation: () => undefined,
    });
    const created = await firstProcess.createAgent({ personality: "blank", modelHandle: "h" });

    expect(created.ok).toBe(true);

    // A new action set is the restart: the in-memory marker is gone, the file
    // is the only evidence that this agent has never had a verified tier.
    const secondProcess = createSettingsActions({
      ...deps,
      invoke: async (call) => handler(call),
      currentScope: () => ({ agentId: "agent-1", conversationId: "default" }),
      generation: () => 8,
      rememberConversation: () => undefined,
    });

    const [bound, concurrent] = await Promise.all([
      secondProcess.bindAgent("agent-1"),
      secondProcess.bindAgent("agent-1"),
    ]);

    expect(bound.ok).toBe(true);
    expect(concurrent).toEqual(bound);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.["mode"]).toBe("standard");
    expect(writes).toEqual(["standard"]);

    const record = JSON.parse(await readFile(pendingPath, "utf8")) as { pending: string[] };

    expect(record.pending).toEqual([]);

    await rm(root, { recursive: true, force: true });
  });

  it("removes a created agent when its durable marker cannot be written", async () => {
    const calls: string[] = [];

    const { actions } = actionsFor(
      (call) => {
        calls.push(call.capability);

        if (call.capability === "agent.createPreset") {
          return answered({ agent_id: "agent-1", name: "New agent", model: "h" });
        }

        return answered({});
      },
      {
        pending: {
          add: async () => false,
          read: async () => "configured",
          clear: async () => true,
        },
      },
    );

    const result = await actions.createAgent({ personality: "blank", modelHandle: "h" });

    expect(result).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(calls).toEqual(["agent.createPreset", "agent.delete"]);
  });

  it("keeps an in-process marker when the compensating delete also fails", async () => {
    const status = statusStream("standard");
    const bodies: Record<string, unknown>[] = [];

    const { actions } = actionsFor(
      (call) => {
        if (call.capability === "agent.createPreset") {
          return answered({ agent_id: "agent-1", name: "New agent", model: "h" });
        }

        if (call.capability === "agent.delete") {
          return { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };
        }

        if (call.capability === "conversation.switch") {
          bodies.push(call.body);

          return answered({
            runtime: { agent_id: "agent-1", conversation_id: "default" },
            created: { agent: false, conversation: false },
          });
        }

        if (call.capability === "conversation.sync") {
          status.emit();

          return answered({});
        }

        return PROVIDERS;
      },
      {
        changes: status.changes,
        pending: {
          add: async () => false,
          read: async () => "configured",
          clear: async () => true,
        },
      },
    );

    const created = await actions.createAgent({ personality: "blank", modelHandle: "h" });

    expect(created).toMatchObject({ ok: false, failure: { phase: "save" } });

    const bound = await actions.bindAgent("agent-1");

    expect(bound.ok).toBe(true);
    // The durable marker was never written, so this run's in-memory marker is
    // the only thing that makes the bind state the safe tier.
    expect(bodies.at(-1)?.["mode"]).toBe("standard");
  });

  it("refuses a handoff when the marker store cannot be read", async () => {
    const calls: string[] = [];

    const { actions } = actionsFor(
      (call) => {
        calls.push(call.capability);

        return answered({});
      },
      {
        pending: {
          add: async () => false,
          read: async () => "unreadable",
          clear: async () => false,
        },
      },
    );

    const bound = await actions.bindAgent("agent-1");

    expect(bound.ok).toBe(false);
    if (!bound.ok) expect(bound.detail).toContain("could not be read");
    expect(calls).toEqual([]);
  });

  it("serializes handoffs for different agents so the remembered pair is the verified one", async () => {
    const status = statusStream("acceptEdits");
    const switches: string[] = [];
    let onEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      onEntered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const { actions } = actionsFor(
      async (call) => {
        if (call.capability === "conversation.switch") {
          const agentId = call.runtime?.agent_id ?? "";

          switches.push(agentId);

          if (agentId === "agent-1") {
            onEntered();
            await gate;
          }

          return answered({
            runtime: { agent_id: agentId, conversation_id: "default" },
            created: { agent: false, conversation: false },
          });
        }

        if (call.capability === "conversation.sync") {
          status.emit();

          return answered({});
        }

        return PROVIDERS;
      },
      { changes: status.changes },
    );

    const first = actions.bindAgent("agent-1");
    const second = actions.bindAgent("agent-2");

    try {
      await entered;
      expect(switches).toEqual(["agent-1"]);
    } finally {
      release();
    }
    await Promise.all([first, second]);

    expect(switches).toEqual(["agent-1", "agent-2"]);
  });

  it("does not restate the tier for an already-configured existing agent", async () => {
    const status = statusStream("acceptEdits");
    const bodies: Record<string, unknown>[] = [];
    const writes: string[] = [];

    const { actions } = actionsFor(
      (call) => {
        if (call.capability === "conversation.switch") {
          bodies.push(call.body);

          return answered({
            runtime: { agent_id: "agent-1", conversation_id: "default" },
            created: { agent: false, conversation: false },
          });
        }

        if (call.capability === "device.setState") {
          writes.push("write");

          return answered({});
        }

        if (call.capability === "conversation.sync") {
          status.emit();

          return answered({});
        }

        return PROVIDERS;
      },
      { changes: status.changes },
    );

    const bound = await actions.bindAgent("agent-1");

    expect(bound.ok).toBe(true);
    expect(bodies.at(-1)).not.toHaveProperty("mode");
    expect(writes).toEqual([]);
  });

  it("retries the switch only when the refusal proves nothing was written", async () => {
    // The first frame of a fresh profile's hand-off can overtake the agent
    // channel's dial and be refused before it is written. That one refusal is
    // provably unsent, so the same switch may be sent again - once the channel
    // answers, the bind is complete and the reader never sees the race.
    const status = statusStream("standard");
    const switches: CommandCall[] = [];
    let refused = false;

    const { actions } = actionsFor(
      (call) => {
        if (call.capability === "conversation.switch") {
          switches.push(call);

          if (!refused) {
            refused = true;

            return { ok: false, code: "NOT_CONNECTED", detail: "engine has not become ready" };
          }

          return answered({
            runtime: { agent_id: "agent-1", conversation_id: "default" },
            created: { agent: false, conversation: false },
          });
        }

        if (call.capability === "conversation.sync") {
          status.emit();

          return answered({});
        }

        return PROVIDERS;
      },
      { changes: status.changes },
    );

    const bound = await actions.bindAgent("agent-1");

    expect(bound.ok).toBe(true);
    expect(switches).toHaveLength(2);
    // The retry is the same request, not a changed one.
    expect(switches[1]?.body).toEqual(switches[0]?.body);
  });

  it("never repeats a switch that may already have been applied", async () => {
    // Same code, one clause later: the channel closed while the request was in
    // flight, so the engine may have taken it. Replaying this would bind twice.
    const capabilities: string[] = [];

    const { actions } = actionsFor((call) => {
      capabilities.push(call.capability);

      return call.capability === "conversation.switch"
        ? {
            ok: false,
            code: "NOT_CONNECTED",
            detail: "the channel closed while the request was in flight",
          }
        : answered({});
    });

    const bound = await actions.bindAgent("agent-1");

    expect(bound.ok).toBe(false);
    expect(capabilities.filter((name) => name === "conversation.switch")).toHaveLength(1);
    if (bound.ok) return;

    expect(bound.detail).toContain("in flight");
  });

  it("refuses a bind whose connection was replaced while the switch travelled", async () => {
    // The switch answered, but for a connection this bind no longer owns. The
    // result must not be used: no tier is verified against the new host, the
    // pending marker is left alone, and the pair is not remembered.
    let generation = 7;
    const capabilities: string[] = [];
    const remembered: unknown[] = [];

    const { actions } = actionsFor(
      (call) => {
        capabilities.push(call.capability);

        if (call.capability !== "conversation.switch") return answered({});

        generation = 8;

        return answered({
          runtime: { agent_id: "agent-1", conversation_id: "default" },
          created: { agent: false, conversation: false },
        });
      },
      {
        generation: () => generation,
        remember: (pair) => {
          remembered.push(pair);
        },
      },
    );

    const bound = await actions.bindAgent("agent-1");

    expect(bound.ok).toBe(false);
    if (bound.ok) return;

    expect(bound.detail).toContain("connection changed");
    // Nothing past the switch ran, and the pair was not handed over.
    expect(capabilities).toEqual(["conversation.switch"]);
    expect(remembered).toEqual([]);
  });

  it("sends nothing when the marker read outlives the connection", async () => {
    // `pending.read` awaits, so the connection can be replaced before the first
    // request. The switch must then never be sent: its channel is not this bind's.
    let generation = 7;
    const capabilities: string[] = [];

    const { actions } = actionsFor(
      (call) => {
        capabilities.push(call.capability);

        return answered({});
      },
      {
        generation: () => generation,
        pending: {
          add: async () => true,
          read: async () => {
            generation = 8;

            return "configured";
          },
          clear: async () => true,
        },
      },
    );

    const bound = await actions.bindAgent("agent-1");

    expect(bound.ok).toBe(false);
    if (bound.ok) return;

    expect(bound.detail).toContain("connection changed");
    expect(capabilities).toEqual([]);
  });

  it("does not remember the pair when the marker clear outlives the connection", async () => {
    // The clear awaits; a connection replaced inside it must not leave the page
    // remembering a pair from the connection this bind started on.
    let generation = 7;
    let cleared = 0;
    const remembered: unknown[] = [];
    const status = statusStream("standard");

    const { actions } = actionsFor(
      (call) => {
        if (call.capability === "conversation.switch") {
          return answered({
            runtime: { agent_id: "agent-1", conversation_id: "default" },
            created: { agent: false, conversation: false },
          });
        }

        if (call.capability === "conversation.sync") {
          status.emit();

          return answered({});
        }

        return PROVIDERS;
      },
      {
        changes: status.changes,
        generation: () => generation,
        remember: (pair) => {
          remembered.push(pair);
        },
        pending: {
          add: async () => true,
          read: async () => "pending",
          clear: async () => {
            cleared += 1;
            generation = 8;

            return true;
          },
        },
      },
    );

    const bound = await actions.bindAgent("agent-1");

    expect(bound.ok).toBe(false);
    expect(cleared).toBe(1);
    expect(remembered).toEqual([]);
  });

  it("stops retrying when the connection is replaced while the bind waits", async () => {
    // A rebind during the pause means the pair now belongs to another
    // connection; the retry must not enter it under the old bind's authority.
    let generation = 7;
    const switches: string[] = [];

    const { actions } = actionsFor(
      (call) => {
        if (call.capability !== "conversation.switch") return answered({});

        switches.push("switch");
        generation = 8;

        return { ok: false, code: "NOT_CONNECTED", detail: "engine has not become ready" };
      },
      { generation: () => generation },
    );

    const bound = await actions.bindAgent("agent-1");

    expect(bound.ok).toBe(false);
    expect(switches).toHaveLength(1);
  });
});

describe("hidden transcript reads", () => {
  const row = {
    id: "hidden-1",
    agent_id: "agent-1",
    archived: false,
    created_at: "2026-11-29T05:42:27.506Z",
    updated_at: "2026-11-29T05:42:27.590Z",
    last_message_at: "2026-11-29T05:42:27.508Z",
    summary: "a hidden record",
    in_context_message_ids: [],
    hidden: true,
    origin: "unknown",
    context_message_count: 0,
  };

  it("reads a hidden transcript whose id is not the live conversation", async () => {
    const { actions, rig } = actionsFor((call) => {
      if (call.capability === "conversation.get") return answered({ conversation: row });
      if (call.capability === "message.list") {
        return answered({ messages: [], next_before: null, has_more: false });
      }

      return PROVIDERS;
    });

    const result = await actions.hiddenRead("agent-1", "hidden-1", 7);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.conversation).toMatchObject({
      id: "hidden-1",
      agentId: "agent-1",
      title: "a hidden record",
      blocks: [],
    });
    expect(rig.calls.map((call) => call.capability)).toEqual(["conversation.get", "message.list"]);
  });

  it("refuses a hidden read for another agent before the engine is asked", async () => {
    const { actions, rig } = actionsFor(() => PROVIDERS);

    const result = await actions.hiddenRead("agent-2", "hidden-1", 7);

    expect(result).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(rig.calls).toHaveLength(0);
  });

  it("refuses a hidden read stamped for the previous connection", async () => {
    const { actions, rig } = actionsFor(() => PROVIDERS, { generation: () => 8 });

    const result = await actions.hiddenRead("agent-1", "hidden-1", 7);

    expect(result).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(rig.calls).toHaveLength(0);
  });
});

describe("scoped action guards", () => {
  it("refuses a read whose generation stopped being current after the page stamped it", async () => {
    let generation = 7;
    const { actions, rig } = actionsFor(() => PROVIDERS, { generation: () => generation });

    generation = 8;

    const result = await actions.readSession({
      scope: { agentId: "agent-1", conversationId: "default" },
      generation: 7,
    });

    expect(result.ok).toBe(false);
    expect(rig.calls).toHaveLength(0);
  });

  it("refuses a write for a pair that is no longer the shown session", async () => {
    const { actions, rig } = actionsFor(() => PROVIDERS);

    const result = await actions.writeCwd({
      scope: { agentId: "agent-1", conversationId: "other" },
      generation: 7,
      cwd: "/tmp",
    });

    expect(result.ok).toBe(false);
    expect(rig.calls).toHaveLength(0);
  });
});

describe("recall receipts", () => {
  it("returns the switch acknowledgement without pretending it is the index state", async () => {
    const { actions } = actionsFor((call) =>
      call.capability === "settings.enableRecall"
        ? {
            ok: true,
            completion: "answered",
            data: { success: true, enabled: true, build_started: true, reason: "first build" },
          }
        : PROVIDERS,
    );

    const result = await actions.recallSetEnabled(
      { agentId: "agent-1", conversationId: "default" },
      true,
      7,
    );

    expect(result).toEqual({ ok: true, started: true, reason: "first build" });
  });
});

describe("notice acknowledgements", () => {
  it("records a dismissal for one agent and reports it back", async () => {
    const file = path.join(os.tmpdir(), `haruyuki-notices-${String(Date.now())}-a.json`);
    const build = () =>
      createSettingsActions({
        invoke: async () => PROVIDERS,
        changes: { subscribe: () => () => undefined },
        currentScope: () => ({ agentId: "agent-1", conversationId: "default" }),
        generation: () => 7,
        rememberConversation: () => undefined,
        noticePath: file,
      });

    // Two action sets over one path prove the record is written rather than
    // cached inside one process-wide map.
    const actions = build();
    const other = build();

    const open = await actions.readAllowAllNotice("agent-1");

    expect(open).toEqual({ ok: true, value: "open" });

    const dismissed = await other.dismissAllowAllNotice("agent-1");

    expect(dismissed).toEqual({ ok: true, value: "dismissed" });

    // A fresh action set over the same path proves the acknowledgement was
    // written to disk rather than kept only in the first set's memory.
    const reader = build();
    const reread = await reader.readAllowAllNotice("agent-1");

    expect(reread).toEqual({ ok: true, value: "dismissed" });
  });

  it("recovers from a failed write before the next dismissal", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "haruyuki-notices-retry-"));
    const file = path.join(root, "missing", "settings-notices.json");
    const actions = createSettingsActions({
      invoke: async () => PROVIDERS,
      changes: { subscribe: () => () => undefined },
      currentScope: () => ({ agentId: "agent-1", conversationId: "default" }),
      generation: () => 7,
      rememberConversation: () => undefined,
      noticePath: file,
    });

    // The first write fails because the parent does not exist. The chain must
    // not stay rejected: a later dismissal has to be able to write.
    const failed = await actions.dismissAllowAllNotice("agent-1");

    expect(failed).toMatchObject({ ok: false, failure: { phase: "save" } });

    await mkdir(path.dirname(file), { recursive: true });

    const retried = await actions.dismissAllowAllNotice("agent-1");

    expect(retried).toEqual({ ok: true, value: "dismissed" });

    await rm(root, { recursive: true, force: true });
  });
});
