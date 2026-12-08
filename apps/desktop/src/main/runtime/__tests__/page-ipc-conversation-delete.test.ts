import type { BrowserWindow, IpcMain } from "electron";
import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";
import { registerPageIpc } from "../page-ipc.js";

function setup(invoke: (call: CommandCall) => Promise<CommandReply>) {
  const handlers = new Map<string, (event: unknown, request: unknown) => unknown>();
  const ipc = {
    handle(channel: string, listener: (event: unknown, request: unknown) => unknown): void {
      handlers.set(channel, listener);
    },
    removeHandler(channel: string): void {
      handlers.delete(channel);
    },
  } as unknown as IpcMain;

  const sender = { id: 1 };
  const window = { webContents: sender } as unknown as BrowserWindow;

  registerPageIpc({
    ipc,
    window,
    runtime: {} as never,
    homes: {} as never,
    commands: invoke,
    send: async () => ({ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" }),
    log: () => undefined,
  });

  const handler = handlers.get(BRIDGE_CHANNEL_NAMES.conversationDelete);
  if (handler === undefined) throw new Error("conversationDelete handler not registered");

  return { handler, sender };
}

describe("registerPageIpc conversationDelete", () => {
  it("forwards conversation.delete and returns ok on success", async () => {
    const calls: CommandCall[] = [];
    const { handler, sender } = setup(async (call) => {
      calls.push(call);
      return { ok: true, completion: "answered", data: {} };
    });

    const result = await handler({ sender }, { conversationId: "conv-42" });
    expect(result).toEqual({ ok: true, conversationId: "conv-42" });
    expect(calls).toEqual([
      { capability: "conversation.delete", body: { conversation_id: "conv-42" } },
    ]);
  });

  it("rejects untrusted senders and the default conversation without calling engine", async () => {
    const calls: CommandCall[] = [];
    const { handler, sender } = setup(async (call) => {
      calls.push(call);
      return { ok: true, completion: "answered", data: {} };
    });

    const untrusted = await handler({ sender: { id: 999 } }, { conversationId: "conv-42" });
    expect(untrusted).toMatchObject({ ok: false, code: "failed" });

    const defaultConv = await handler({ sender }, { conversationId: "default" });
    expect(defaultConv).toMatchObject({ ok: false, code: "failed" });

    const empty = await handler({ sender }, { conversationId: "   " });
    expect(empty).toMatchObject({ ok: false, code: "failed" });

    expect(calls).toHaveLength(0);
  });

  it("returns failed when the engine refuses", async () => {
    const { handler, sender } = setup(async () => ({
      ok: false,
      code: "REJECTED",
      detail: "not found",
    }));

    const result = await handler({ sender }, { conversationId: "conv-missing" });
    expect(result).toEqual({ ok: false, code: "failed", detail: "not found" });
  });
});
