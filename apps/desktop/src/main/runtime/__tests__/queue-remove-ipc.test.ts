/**
 * The queue-removal route.
 *
 * What is checked here is the route's own contribution: the claim is re-resolved
 * before anything is sent, the command carries the row id and the verified pair, and
 * the engine's receipt is forwarded arm for arm -- a removal, an "already gone", or
 * a classified refusal. The command client is a fake; the decoder and the claim
 * comparison are the real ones.
 */

import { describe, expect, it, vi } from "vitest";

import { QUEUE_REMOVE_CAPABILITY, type CommandCall, type CommandReply } from "@haruyuki/core";

import { QUEUE_REMOVE_CHANNEL } from "../../../shared/channels/queue.js";
import { registerQueueRemoveIpc, type QueueRemoveIpcMain } from "../queue-remove-ipc.js";

const SENDER = { id: "window-1" };

/** One fake `ipcMain` that keeps the handlers it was given. */
function fakeIpc(): QueueRemoveIpcMain & {
  readonly handlers: Map<string, (event: unknown, request?: unknown) => unknown>;
} {
  const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();

  return {
    handlers,
    handle: (channel, listener) => {
      handlers.set(channel, listener);
    },
    removeHandler: (channel) => {
      handlers.delete(channel);
    },
  };
}

/** @param data the receipt payload @returns an answered command reply */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** @param binding the pair the claim still resolves to @returns the route deps */
function depsOf(options: {
  readonly reply?: CommandReply;
  readonly binding?: { readonly agentId: string; readonly conversationId: string } | null;
}) {
  const ipc = fakeIpc();
  const invoke = vi.fn((_call: CommandCall) =>
    Promise.resolve(options.reply ?? answered({ item_id: "row-1", success: true })),
  );
  const binding = options.binding ?? { agentId: "agent-a", conversationId: "conv-1" };

  const dispose = registerQueueRemoveIpc({
    ipc,
    invoke,
    bindings: {
      resolve: () => binding,
    } as unknown as Parameters<typeof registerQueueRemoveIpc>[0]["bindings"],
    ledger: {
      keyOf: () => "sender-1",
      generationOf: () => 3,
    },
  });

  return { ipc, invoke, dispose };
}

const REQUEST = {
  itemId: "row-1",
  token: "token-1",
  agentId: "agent-a",
  conversationId: "conv-1",
};

/** @param ipc the fake registry @returns the registered listener's answer */
async function send(ipc: ReturnType<typeof fakeIpc>, request: unknown = REQUEST): Promise<unknown> {
  return Promise.resolve(ipc.handlers.get(QUEUE_REMOVE_CHANNEL)?.(SENDER, request));
}

describe("registerQueueRemoveIpc", () => {
  it("sends the removal for the verified pair and answers the receipt", async () => {
    const { ipc, invoke } = depsOf({});

    await expect(send(ipc)).resolves.toEqual({ ok: true, removed: true, itemId: "row-1" });

    expect(invoke).toHaveBeenCalledWith({
      capability: QUEUE_REMOVE_CAPABILITY,
      body: { item_id: "row-1" },
      runtime: { agent_id: "agent-a", conversation_id: "conv-1" },
    });
  });

  it("answers the engine's refusal as already gone, not as a failure", async () => {
    const { ipc } = depsOf({ reply: answered({ success: false }) });

    await expect(send(ipc)).resolves.toEqual({ ok: true, removed: false });
  });

  it("refuses a claim that no longer names the pair", async () => {
    const { ipc, invoke } = depsOf({ binding: { agentId: "agent-b", conversationId: "conv-1" } });

    const reply = (await send(ipc)) as { ok: boolean; kind?: string };

    expect(reply.ok).toBe(false);
    expect(reply.kind).toBe("failure");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses a body it cannot read", async () => {
    const { ipc, invoke } = depsOf({});

    const reply = (await send(ipc, { itemId: "row-1" })) as {
      ok: boolean;
      failure?: { code: string };
    };

    expect(reply.ok).toBe(false);
    expect(reply.failure?.code).toBe("invalid-request");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("forwards a command refusal with the engine's sentence", async () => {
    const { ipc } = depsOf({
      reply: {
        ok: false,
        code: "REJECTED",
        detail: "the queue refused",
        engineText: "item not found",
      },
    });

    const reply = (await send(ipc)) as {
      ok: boolean;
      failure?: { code: string; message: string; engineText: string | null };
    };

    expect(reply.ok).toBe(false);
    expect(reply.failure).toEqual({
      code: "REJECTED",
      message: "the queue refused",
      engineText: "item not found",
    });
  });

  it("releases the channel on dispose", () => {
    const { ipc, dispose } = depsOf({});

    dispose();

    expect(ipc.handlers.has(QUEUE_REMOVE_CHANNEL)).toBe(false);

    // A second disposal removes nothing and does not throw.
    dispose();
  });
});
