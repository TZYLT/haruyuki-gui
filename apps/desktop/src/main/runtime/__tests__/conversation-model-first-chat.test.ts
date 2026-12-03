/**
 * The model IPC on a conversation an ordinary entry just created.
 *
 * The first chat is where the model picker matters most: the reader creates a
 * conversation from a rail, chooses a model, and the pane's claim is what lets
 * the model channel address that conversation at all. This test wires the real
 * creation route, a fake pane claim and the real model registrar, and proves the
 * model verbs answer for the first conversation -- on the pair the hand-off just
 * initialized, not on a second client or a second conversation.
 */

import type { IpcMain } from "electron";
import { beforeEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";
import { registerConversationModelIpc } from "../conversation-model-action.js";
import { rememberShellConversation } from "../conversation.js";
import type { PendingAgentState, PendingAgents } from "../settings-pending.js";
import { createSettingsActions } from "../settings-actions.js";
import { registerPageIpc } from "../page-ipc.js";
import type { MergerChange } from "@haruyuki/core";

/** A marker store that records what the hand-off does to it. */
function markerOf(initial: PendingAgentState): PendingAgents & {
  state: PendingAgentState;
} {
  const handle = {
    state: initial,
    read: async () => handle.state,
    add: async () => {
      handle.state = "pending";
      return true;
    },
    clear: async () => {
      handle.state = "configured";
      return true;
    },
  };

  return handle;
}

/** One answered command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The device-status stream the tier check waits on. */
function statusStream(): {
  readonly changes: { subscribe: (callback: (change: MergerChange) => void) => () => void };
  readonly emit: (runtime: unknown) => void;
} {
  const listeners = new Set<(change: MergerChange) => void>();

  return {
    changes: {
      subscribe: (callback: (change: MergerChange) => void) => {
        listeners.add(callback);

        return () => {
          listeners.delete(callback);
        };
      },
    },
    emit: (runtime: unknown): void => {
      const change = {
        kind: "state.device",
        value: {
          runtime,
          event_seq: 1,
          device_status: { current_permission_mode: "standard", permission_mode_locked: false },
        },
      } as unknown as MergerChange;

      for (const listener of listeners) listener(change);
    },
  };
}

/** A fake engine whose created conversation starts on one model and accepts an update. */
function engine(stream: ReturnType<typeof statusStream>): {
  readonly calls: CommandCall[];
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  model: string;
} {
  const calls: CommandCall[] = [];
  const state = { model: "deepseek/deepseek-flash" };

  return {
    calls,
    get model(): string {
      return state.model;
    },
    set model(next: string) {
      state.model = next;
    },
    invoke: async (call) => {
      calls.push(call);

      switch (call.capability) {
        case "agent.list":
          return answered({ agents: [{ id: "agent-new", name: "Agent" }] });
        case "conversation.list":
          return answered({ conversations: [] });
        case "message.list":
          return answered({ messages: [], has_more: false, next_before: null });
        case "conversation.create":
          return answered({
            success: true,
            conversation: {
              id: "conv-1",
              agent_id: "agent-new",
              archived: false,
              created_at: "2026-01-01T00:00:00.000Z",
              updated_at: "2026-01-01T00:00:00.000Z",
              last_message_at: "2026-01-01T00:00:00.000Z",
              summary: null,
              in_context_message_ids: [],
            },
          });
        case "conversation.switch":
          return answered({
            runtime: call.runtime,
            created: { agent: false, conversation: false },
          });
        case "conversation.sync":
          stream.emit(call.runtime);

          return answered({});
        case "conversation.get":
          return answered({
            conversation: {
              id: "conv-1",
              agent_id: "agent-new",
              model: state.model,
              model_settings: { reasoning: { reasoning_effort: "high" } },
            },
          });
        case "model.list":
          return answered({
            entries: [
              {
                id: "deepseek-flash",
                handle: "deepseek/deepseek-flash",
                label: "DeepSeek Flash",
                updateArgs: {},
                isDefault: true,
              },
            ],
          });
        case "model.update": {
          const payload = call.body["payload"] as { model_handle?: unknown } | undefined;
          state.model = String(payload?.model_handle ?? state.model);

          return answered({ applied_to: "conversation", model_handle: state.model });
        }
        default:
          return { ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" };
      }
    },
  };
}

beforeEach(() => {
  rememberShellConversation(null);
});

describe("the model IPC on the first conversation", () => {
  it("reads and writes the model for the pair a normal entry created, through its pane claim", async () => {
    const pending = markerOf("pending");
    const stream = statusStream();
    const fake = engine(stream);
    const handlers = new Map<string, (event: unknown, request: unknown) => unknown>();
    const ipc = {
      handle(channel: string, listener: (event: unknown, request: unknown) => unknown): void {
        handlers.set(channel, listener);
      },
      removeHandler(channel: string): void {
        handlers.delete(channel);
      },
    } as unknown as IpcMain;
    const sender = {};
    const window = { webContents: sender } as never;

    const settings = createSettingsActions({
      invoke: fake.invoke,
      changes: stream.changes,
      currentScope: () => null,
      generation: () => 7,
      rememberConversation: rememberShellConversation,
      noticePath: `${process.env["TEMP"] ?? "/tmp"}/haruyuki-model-first-notices.json`,
      pending,
    });

    registerPageIpc({
      ipc,
      window,
      runtime: {} as never,
      homes: {} as never,
      commands: fake.invoke,
      initializeConversation: (agentId, conversationId, zeroHistory) =>
        settings.initializeConversation(agentId, conversationId, zeroHistory),
      send: async () => ({ ok: false, code: "COMMAND_UNAVAILABLE" }),
      log: () => undefined,
    });

    const create = handlers.get(BRIDGE_CHANNEL_NAMES.conversationCreate);
    if (create === undefined) throw new Error("the create channel was not registered");

    const created = await create({ sender }, { agentId: "agent-new" });

    expect(created).toMatchObject({ ok: true, conversationId: "conv-1" });
    expect(pending.state).toBe("configured");

    // The claim the pane would hold after opening the created pair. It is a fake
    // because the claim registry's own verification is tested with its module; the
    // fact under test here is that the model route resolves the first chat's pair
    // exactly like any other and that the hand-off did not replace it.
    const binding = {
      token: "claim-1",
      agentId: "agent-new",
      conversationId: "conv-1",
      generation: 7,
      tabId: "tab-1",
    };
    const ledger = {
      keyOf: () => "window-1",
      generationOf: () => 7,
      dispose: () => undefined,
    };
    const bindings = {
      resolve: (_key: string, _generation: number, token: string) =>
        token === binding.token ? binding : null,
    };

    registerConversationModelIpc({
      ipc,
      invoke: fake.invoke,
      bindings: bindings as never,
      ledger,
      generation: () => 7,
    });

    const model = handlers.get(BRIDGE_CHANNEL_NAMES.conversationModel);
    if (model === undefined) throw new Error("the model channel was not registered");

    const read = (await model({ sender }, { token: binding.token, action: "read" })) as {
      ok: boolean;
      value?: { handle: string | null; scope: string };
    };

    expect(read).toMatchObject({
      ok: true,
      value: { handle: "deepseek/deepseek-flash", scope: "conversation" },
    });

    fake.model = "deepseek/deepseek-flash";

    const write = (await model(
      { sender },
      {
        token: binding.token,
        action: "write",
        selection: {
          model_id: "deepseek-flash",
          model_handle: "deepseek/deepseek-flash",
        },
      },
    )) as { ok: boolean; value?: { handle: string | null } };

    expect(write).toMatchObject({ ok: true, value: { handle: "deepseek/deepseek-flash" } });

    // Every model request named the created conversation as its scope, through
    // the same dispatcher the rest of the shell uses.
    expect(
      fake.calls
        .filter((call) => call.runtime !== undefined)
        .every(
          (call) =>
            call.runtime?.["agent_id"] === "agent-new" &&
            call.runtime?.["conversation_id"] === "conv-1",
        ),
    ).toBe(true);
    expect(fake.calls.map((call) => call.capability)).toContain("model.update");
  });
});
