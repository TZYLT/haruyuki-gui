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
});
