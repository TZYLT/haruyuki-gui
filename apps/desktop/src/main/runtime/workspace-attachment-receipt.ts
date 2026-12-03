import { setTimeout as delay } from "node:timers/promises";

import type { ConversationCommandInvoker } from "./conversation.js";
import { askMessageHistory } from "./conversation-history.js";
import type { WorkspaceMessageAttachments } from "../../shared/workspace-attachments.js";
import { workspaceMessageContent } from "./workspace-message-attachments.js";

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function matchesPart(
  raw: unknown,
  expected: ReturnType<typeof workspaceMessageContent>[number],
): boolean {
  const part = record(raw);
  if (part === null || part["type"] !== expected.type) return false;
  if ("text" in expected) return part["text"] === expected.text;
  const source = record(part["source"]);
  return (
    source?.["type"] === expected.source.type &&
    source["media_type"] === expected.source.media_type &&
    source["data"] === expected.source.data
  );
}

/** A send acknowledgement can precede image validation and durable message storage. */
export async function attachmentReceipt(
  invoke: ConversationCommandInvoker,
  target: { readonly agentId: string; readonly conversationId: string; readonly text: string },
  files: WorkspaceMessageAttachments,
): Promise<() => Promise<boolean>> {
  async function history(timeout: number) {
    const controller = new AbortController();
    try {
      const reply = await Promise.race([
        askMessageHistory(invoke, {
          agentId: target.agentId,
          conversationId: target.conversationId,
          limit: 6,
        }),
        delay(timeout, null, { signal: controller.signal }),
      ]);
      const rows =
        reply?.ok && reply.completion === "answered" ? record(reply.data)?.["messages"] : null;
      if (!Array.isArray(rows)) return null;
      const read = (rows as readonly unknown[]).map(record);
      return read.every((item) => typeof item?.["id"] === "string") ? read : null;
    } catch {
      return null;
    } finally {
      controller.abort();
    }
  }

  const before = await history(1_000);
  if (before === null) return async () => false;
  const previous = before[0]?.["id"];
  const content = workspaceMessageContent(target.text, files);

  return async () => {
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      const after = await history(Math.max(1, deadline - Date.now()));
      const boundary =
        previous === undefined
          ? after?.length
          : after?.findIndex((item) => item?.["id"] === previous);
      if (
        after !== null &&
        boundary !== undefined &&
        boundary >= 0 &&
        after.slice(0, boundary).some((item) => {
          const parts: unknown = item?.["content"];
          if (item?.["role"] !== "user" || !Array.isArray(parts) || parts.length < content.length)
            return false;
          const start = parts.length - content.length;
          // The engine prepends system reminders to stored user messages.
          return content.every((expected, index) => matchesPart(parts[start + index], expected));
        })
      )
        return true;
      if (Date.now() < deadline) await delay(200);
    }
    return false;
  };
}
