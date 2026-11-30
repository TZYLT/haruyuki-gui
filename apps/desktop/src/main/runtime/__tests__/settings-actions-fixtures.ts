/**
 * The scaffolding the settings-action cases share.
 *
 * A recording command port answers from a script, so every case proves what this
 * desktop sends and how it maps the answer without a socket. The stream helper is
 * the engine's `state.device` change, which the tier check reads after a bind.
 */

import os from "node:os";
import path from "node:path";

import type { CommandCall, CommandReply, MergerChange } from "@haruyuki/core";

import { createSettingsActions } from "../settings-actions.js";
import type { PendingAgents } from "../settings-pending.js";

/** Build a command path from one handler and record what it was asked. */
export function recording(handler: (call: CommandCall) => CommandReply | Promise<CommandReply>): {
  readonly calls: CommandCall[];
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
} {
  const calls: CommandCall[] = [];

  return {
    calls,
    invoke: async (call: CommandCall) => {
      calls.push(call);

      return await handler(call);
    },
  };
}

/** A provider catalogue with one stored row. */
export const PROVIDERS: CommandReply = {
  ok: true,
  completion: "answered",
  data: {
    target: "local",
    providers: [
      {
        id: "deepseek",
        display_name: "DeepSeek",
        fields: [{ key: "apiKey", label: "API key", secret: true, required: true }],
        connected: { is_connected: true },
      },
    ],
  },
};

/** The shared action set over one recording port. */
export function actionsFor(
  handler: (call: CommandCall) => CommandReply | Promise<CommandReply>,
  overrides: {
    readonly remember?: (pair: { agentId: string; conversationId: string }) => void;
    readonly generation?: () => number;
    readonly changes?: { subscribe: (callback: (change: MergerChange) => void) => () => void };
    readonly pending?: PendingAgents;
  } = {},
) {
  const rig = recording(handler);
  const token = String(Date.now());
  const noticePath = path.join(os.tmpdir(), `haruyuki-notices-${token}.json`);

  return {
    rig,
    actions: createSettingsActions({
      invoke: rig.invoke,
      changes: overrides.changes ?? { subscribe: () => () => undefined },
      currentScope: () => ({ agentId: "agent-1", conversationId: "default" }),
      generation: overrides.generation ?? (() => 7),
      rememberConversation: overrides.remember ?? (() => undefined),
      noticePath,
      pendingPath: path.join(os.tmpdir(), `haruyuki-pending-${token}.json`),
      ...(overrides.pending === undefined ? {} : { pending: overrides.pending }),
    }),
  };
}

/**
 * A device-status stream a test can drive.
 *
 * The settings actions read the tier after a bind, so a bind test needs the
 * same `state.device` change the engine would send after `conversation.sync`.
 * The stream stores the current mode and emits one authoritative change per
 * sync; `device.setState` changes the stored mode just before the emitting
 * sync, which is the order the real engine uses.
 */
export function statusStream(initial: string | null): {
  readonly changes: { subscribe: (callback: (change: MergerChange) => void) => () => void };
  readonly emit: () => void;
  mode: string | null;
} {
  const listeners = new Set<(change: MergerChange) => void>();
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
    emit: () => {
      const change = {
        kind: "state.device",
        value: {
          runtime: { agent_id: "agent-1", conversation_id: "default" },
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

/** An answered command reply. */
export function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}
