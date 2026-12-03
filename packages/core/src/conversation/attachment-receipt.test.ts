import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "../command/types.js";
import { attachmentReceipt } from "./attachment-receipt.js";

const target = { agentId: "agent-a", conversationId: "default", text: "Read this" };
const files = { attachments: [{ kind: "text" as const, name: "note.txt", text: "Line one\n" }] };
const user = {
  id: "new-id",
  role: "user",
  content: [
    { type: "text", text: "<system-reminder>…" },
    { type: "text", text: "Read this" },
    { type: "text", text: "Attachment: note.txt\n\nLine one\n" },
  ],
};

function page(messages: readonly unknown[]): CommandReply {
  const data = { messages };
  return { ok: true, completion: "answered", data };
}

describe("attachment storage receipt", () => {
  it("recognizes exact content in a new user row scoped to the selected agent", async () => {
    const existing = { ...user, id: "old-id" };
    const invoke = vi
      .fn<(call: CommandCall) => Promise<CommandReply>>()
      .mockResolvedValueOnce(page([existing]))
      .mockResolvedValueOnce(page([user, existing]));
    const confirm = await attachmentReceipt(invoke, target, files);
    await expect(confirm()).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith({
      capability: "message.list",
      body: { conversation_id: "default", query: { agent_id: "agent-a", limit: 6, order: "desc" } },
    });
  });

  it("retains the attachment when the pre-send page cannot establish a baseline", async () => {
    const invoke = vi
      .fn<(call: CommandCall) => Promise<CommandReply>>()
      .mockRejectedValue(new Error("offline"));
    const confirm = await attachmentReceipt(invoke, target, files);
    await expect(confirm()).resolves.toBe(false);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("reads nothing at all once the send's connection is gone", async () => {
    const invoke = vi.fn<(call: CommandCall) => Promise<CommandReply>>();
    const confirm = await attachmentReceipt(invoke, target, files, {
      stillCurrent: () => false,
    });

    await expect(confirm()).resolves.toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("discards a baseline read that outlived the connection", async () => {
    let current = true;
    const invoke = vi.fn(async () => {
      // The answer arrives, and the child underneath it is replaced while it
      // travels: a baseline from the next engine is not this send's baseline.
      current = false;

      return page([]);
    });
    const confirm = await attachmentReceipt(invoke, target, files, {
      stillCurrent: () => current,
    });

    await expect(confirm()).resolves.toBe(false);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("discards a matching row read after the connection changed", async () => {
    let current = true;
    const existing = { ...user, id: "old-id" };
    let reads = 0;
    const invoke = vi.fn(async () => {
      reads += 1;

      if (reads === 1) return page([existing]);

      // The confirmation read would match, but it answered for the engine that
      // took the connection over, so the match says nothing about this send.
      current = false;

      return page([user, existing]);
    });
    const confirm = await attachmentReceipt(invoke, target, files, {
      stillCurrent: () => current,
    });

    await expect(confirm()).resolves.toBe(false);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
