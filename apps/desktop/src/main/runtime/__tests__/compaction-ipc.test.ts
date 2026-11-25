/**
 * The compaction channel, against a small IPC double.
 *
 * The handler is the one place in the desktop shell where a request from the
 * renderer is narrowed, so what these tests exercise is that narrowing and the
 * reply that crosses back -- not the capability module, which has its own tests.
 */

import { describe, expect, it, vi } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";

import {
  type CompactionIpcMain,
  readCompactionRequest,
  registerCompactionIpc,
} from "../compaction-ipc.js";

/** One registered handler, captured so a test can call it. */
interface Registered {
  readonly channel: string;
  readonly listener: (event: unknown, ...args: readonly unknown[]) => unknown;
}

/** An `ipcMain` double that records what was registered. */
function makeIpc(): { readonly ipc: CompactionIpcMain; readonly registered: Registered[] } {
  const registered: Registered[] = [];

  return {
    registered,
    ipc: {
      handle(channel, listener) {
        registered.push({ channel, listener });
      },
      removeHandler(channel) {
        const index = registered.findIndex((entry) => entry.channel === channel);

        if (index !== -1) registered.splice(index, 1);
      },
    },
  };
}

/** The single answer of one request through the registered handler. */
async function ask(
  invoke: Parameters<typeof registerCompactionIpc>[0]["invoke"],
  raw: unknown,
): Promise<unknown> {
  const { ipc, registered } = makeIpc();

  registerCompactionIpc({ ipc, invoke });

  const handler = registered[0];

  if (handler === undefined) throw new Error("no handler was registered");

  return handler.listener({}, raw);
}

describe("the compaction channel", () => {
  it("registers one handler on its own channel and removes it once", () => {
    const { ipc, registered } = makeIpc();

    const dispose = registerCompactionIpc({ ipc, invoke: vi.fn() });

    expect(registered.map((entry) => entry.channel)).toEqual([BRIDGE_CHANNEL_NAMES.compaction]);

    dispose();
    dispose();

    expect(registered).toHaveLength(0);
  });

  it("refuses a prepare that names no owner", async () => {
    const invoke = vi.fn();

    const reply = await ask(invoke, { operation: "prepare", conversationId: "c-1" });

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("carries the owner inside the body a prepare needs", async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, completion: "answered", data: {} });

    await ask(invoke, { operation: "prepare", conversationId: "c-1", agentId: "a-1" });

    expect(invoke).toHaveBeenCalledWith({
      capability: "compaction.prepare",
      body: { conversation_id: "c-1", body: { agent_id: "a-1" } },
    });
  });

  it("passes a commit's handle and the row it picked", async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, completion: "answered", data: {} });

    await ask(invoke, {
      operation: "commit",
      conversationId: "c-1",
      prepareId: "p-1",
      blockIndex: 3,
    });

    expect(invoke).toHaveBeenCalledWith({
      capability: "compaction.commit",
      body: { conversation_id: "c-1", prepare_id: "p-1", block_index: 3 },
    });
  });

  it("omits the row when the commit names none", async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, completion: "answered", data: {} });

    await ask(invoke, { operation: "commit", conversationId: "c-1", prepareId: "p-1" });

    const call = invoke.mock.calls[0]?.[0] as { body: Record<string, unknown> };

    // Absent is a different request from zero: the engine reads it as "use your
    // own rate", where an explicit 0 names a row the table does not have.
    expect(call.body).not.toHaveProperty("block_index");
  });

  it("passes a cancel's handle and nothing else", async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, completion: "answered", data: {} });

    await ask(invoke, { operation: "cancel", conversationId: "c-1", prepareId: "p-1" });

    expect(invoke).toHaveBeenCalledWith({
      capability: "compaction.cancel",
      body: { conversation_id: "c-1", prepare_id: "p-1" },
    });
  });

  it("returns the engine's reply unread", async () => {
    const reply = { ok: false, code: "REJECTED", detail: "x", engineText: "the engine said so" };
    const invoke = vi.fn().mockResolvedValue(reply);

    await expect(
      ask(invoke, { operation: "cancel", conversationId: "c-1", prepareId: "p-1" }),
    ).resolves.toBe(reply);
  });

  it("turns a wiring failure into a reply instead of leaving the page waiting", async () => {
    const invoke = vi.fn().mockRejectedValue(new Error("the command client is not wired"));

    const reply = await ask(invoke, {
      operation: "cancel",
      conversationId: "c-1",
      prepareId: "p-1",
    });

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect((reply as { detail: string }).detail).toBe("the command client is not wired");
  });

  it("refuses before the command client exists", async () => {
    const reply = await ask(undefined, {
      operation: "cancel",
      conversationId: "c-1",
      prepareId: "p-1",
    });

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
  });
});

describe("readCompactionRequest", () => {
  it("rejects an operation that is not one of the three", () => {
    expect(readCompactionRequest({ operation: "prune", conversationId: "c-1" })).toBeNull();
  });

  it("rejects an empty conversation", () => {
    expect(
      readCompactionRequest({ operation: "cancel", conversationId: "", prepareId: "p" }),
    ).toBeNull();
  });

  it("rejects a commit or cancel with no handle", () => {
    expect(readCompactionRequest({ operation: "commit", conversationId: "c-1" })).toBeNull();
    expect(readCompactionRequest({ operation: "cancel", conversationId: "c-1" })).toBeNull();
  });

  it("rejects a row number that names no row", () => {
    const base = { operation: "commit", conversationId: "c-1", prepareId: "p-1" };

    expect(readCompactionRequest({ ...base, blockIndex: 0 })).toBeNull();
    expect(readCompactionRequest({ ...base, blockIndex: -1 })).toBeNull();
    expect(readCompactionRequest({ ...base, blockIndex: 1.5 })).toBeNull();
  });

  it("rejects a request that is not an object", () => {
    expect(readCompactionRequest(null)).toBeNull();
    expect(readCompactionRequest("prepare")).toBeNull();
    expect(readCompactionRequest([])).toBeNull();
  });
});
