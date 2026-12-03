/**
 * A conversation created from an ordinary entry, and the first send into it.
 *
 * This is the reported path: the reader picks an agent in a rail, clicks "new
 * conversation", types, and the runtime answers "this agent's first conversation
 * must be opened from Settings". The creation route therefore has to run the same
 * hand-off Settings runs, and the send that follows has to pass the marker guard
 * because the hand-off cleared it.
 *
 * The command path is a fake; the marker store, the settings actions and the
 * runtime controller are the production ones, so the test pins the wiring rather
 * than a simulated branch.
 */

import type { IpcMain } from "electron";
import { beforeEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply, MergerChange } from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";
import type { EngineHost } from "../../supervision/engine-host.js";
import { rememberShellConversation } from "../conversation.js";
import type { RuntimeLayout } from "../layout.js";
import { registerPageIpc } from "../page-ipc.js";
import { createSettingsActions } from "../settings-actions.js";
import {
  createAgentPendingProbe,
  type PendingAgentState,
  type PendingAgents,
} from "../settings-pending.js";
import { RuntimeController, type RuntimeShellDeps } from "../shell.js";

/** The layout the controller reads; nothing it publishes depends on these paths. */
const LAYOUT: RuntimeLayout = {
  mode: "dev",
  appRoot: "D:/app",
  resourcesRoot: "D:/app",
  engineDir: "D:/app/engine",
  bundlePath: "D:/app/engine/haruyuki.js",
  watchdogPath: "D:/app/runtime/watchdog.cjs",
  lockPath: "D:/app/runtime-lock.json",
  statePath: "D:/user-data/runtime-state.json",
  logsDir: "D:/logs",
};

/** A marker store that records what the hand-off does to it. */
interface Marker extends PendingAgents {
  state: PendingAgentState;
  clears: number;
}

/** A marker store over one agent's state. */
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

/** One answered command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The device-status stream the tier check waits on. */
function deviceStatusStream(): {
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
          device_status: {
            current_permission_mode: "standard",
            permission_mode_locked: false,
          },
        },
      } as unknown as MergerChange;

      for (const listener of listeners) listener(change);
    },
  };
}

/** One stored conversation the fake listing and history answers read. */
interface StoredConversation {
  readonly id: string;
  readonly agentId: string;
  readonly messages: number;
}

/** The fake engine: an empty home whose creates append to a small store. */
function engine(
  stream: ReturnType<typeof deviceStatusStream>,
  options: {
    readonly rows?: readonly StoredConversation[];
    /** Replaces the switch answer for one call, when a test needs a refusal. */
    readonly onSwitch?: () => CommandReply | null;
  } = {},
): {
  readonly calls: CommandCall[];
  readonly store: StoredConversation[];
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
} {
  const calls: CommandCall[] = [];
  const store: StoredConversation[] = [...(options.rows ?? [])];
  let next = store.length + 1;

  return {
    calls,
    store,
    invoke: async (call) => {
      calls.push(call);

      switch (call.capability) {
        case "agent.list":
          return answered({ agents: [{ id: "agent-new", name: "Agent" }] });
        case "conversation.list": {
          const query = call.body["query"] as { agent_id?: unknown } | undefined;
          const agentId = String(query?.agent_id ?? "");

          return answered({
            conversations: store
              .filter((row) => row.agentId === agentId)
              .map((row) => ({
                id: row.id,
                agent_id: row.agentId,
                archived: false,
                created_at: "2026-01-01T00:00:00.000Z",
                updated_at: "2026-01-01T00:00:00.000Z",
                last_message_at: "2026-01-01T00:00:00.000Z",
                summary: null,
                context_message_count: row.messages,
                in_context_message_ids: [],
              })),
          });
        }
        case "message.list": {
          const conversationId = String(call.body["conversation_id"] ?? "");
          const row = store.find((candidate) => candidate.id === conversationId);
          const messages = Array.from({ length: row?.messages ?? 0 }, (_, index) => ({
            id: `${conversationId}-m${String(index)}`,
          }));

          return answered({ messages, has_more: false, next_before: null });
        }
        case "conversation.create": {
          const body = call.body["body"] as { agent_id?: unknown } | undefined;
          const agentId = String(body?.agent_id ?? "");
          const id = `conv-${String(next)}`;

          next += 1;
          store.unshift({ id, agentId, messages: 0 });

          return answered({
            success: true,
            conversation: {
              id,
              agent_id: agentId,
              archived: false,
              created_at: "2026-01-01T00:00:00.000Z",
              updated_at: "2026-01-01T00:00:00.000Z",
              last_message_at: "2026-01-01T00:00:00.000Z",
              summary: null,
              in_context_message_ids: [],
            },
          });
        }
        case "conversation.switch": {
          const override = options.onSwitch?.();

          if (override !== undefined && override !== null) return override;

          return answered({
            runtime: call.runtime,
            created: { agent: false, conversation: false },
          });
        }
        case "conversation.sync":
          stream.emit(call.runtime);

          return answered({});
        case "message.send":
          return answered({ accepted: true, disposition: "started" });
        default:
          return { ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" };
      }
    },
  };
}

/** A window the controller pushes to and whose sender the page channels accept. */
function fakeWindow(): {
  readonly sender: object;
  readonly window: RuntimeShellDeps["window"];
} {
  const sender = {};

  return {
    sender,
    window: {
      webContents: sender,
      isDestroyed: () => false,
    } as unknown as RuntimeShellDeps["window"],
  };
}

/** The window fact the shell deps carry, without importing Electron in the test. */
function asWindow(window: RuntimeShellDeps["window"]): RuntimeShellDeps["window"] {
  return window;
}

/** The controller stores the host; no member is read on the ready path. */
function asHost(): EngineHost {
  return {} as unknown as EngineHost;
}

beforeEach(() => {
  rememberShellConversation(null);
});

describe("a conversation created from an ordinary entry", () => {
  it("is initialized before the first send, so the marker guard lets the turn through", async () => {
    const pending = markerOf("pending");
    const stream = deviceStatusStream();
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
    const { sender, window } = fakeWindow();

    const actions = createSettingsActions({
      invoke: fake.invoke,
      changes: stream.changes,
      currentScope: () => null,
      generation: () => 7,
      rememberConversation: rememberShellConversation,
      noticePath: `${process.env["TEMP"] ?? "/tmp"}/haruyuki-page-ipc-notices.json`,
      pending,
    });

    registerPageIpc({
      ipc,
      window,
      runtime: {} as never,
      homes: {} as never,
      commands: fake.invoke,
      initializeConversation: (agentId, conversationId, zeroHistory) =>
        actions.initializeConversation(agentId, conversationId, zeroHistory),
      send: async () => ({ ok: false, code: "COMMAND_UNAVAILABLE" }),
      log: () => undefined,
    });

    const create = handlers.get(BRIDGE_CHANNEL_NAMES.conversationCreate);
    if (create === undefined) throw new Error("the create channel was not registered");

    const created = await create({ sender }, { agentId: "agent-new" });

    expect(created).toMatchObject({ ok: true, conversationId: "conv-1", reused: false });
    // The hand-off ran before the page saw the conversation: the marker is clear
    // and the bind stated the safe tier.
    expect(pending.state).toBe("configured");
    expect(pending.clears).toBe(1);
    expect(fake.calls.filter((call) => call.capability === "conversation.switch")).toMatchObject([
      { body: { mode: "standard" }, runtime: { agent_id: "agent-new", conversation_id: "conv-1" } },
    ]);

    // The send the reader types next passes the same guard the runtime applies,
    // because it reads the marker store the hand-off just cleared.
    const controller = new RuntimeController(LAYOUT, {
      window: asWindow(window),
      ipcMain: ipc,
      userData: "D:/user-data",
      appVersion: "0.1.0",
      appPath: "D:/app",
      here: "D:/app/dist/main",
      logsDir: "D:/logs",
      onLog: () => undefined,
      onCrash: () => undefined,
      quitSupervisor: null,
      onHost: () => undefined,
      commands: fake.invoke,
      isAgentPending: createAgentPendingProbe(pending),
    });

    controller.ready(asHost());
    await controller.status();

    await expect(
      controller.send("hello", { agentId: "agent-new", conversationId: "conv-1" }),
    ).resolves.toEqual({ ok: true, disposition: "started" });

    expect(fake.calls.some((call) => call.capability === "message.send")).toBe(true);
  });
});
