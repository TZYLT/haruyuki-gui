/**
 * Whether a send's attachments really reached the conversation.
 *
 * Why acceptance is not storage
 *   `input_accepted` says the engine took the turn; it can arrive before image
 *   validation and before the message is durably stored. A surface that cleared
 *   the reader's files on that acknowledgement would claim a fact nobody
 *   observed. This module is the observation: it reads the conversation's newest
 *   user row after the send and matches the exact content parts the send built.
 *
 * Why the row is read instead of waiting for a frame
 *   The engine reports no per-attachment frame. The message listing is the only
 *   place the stored content appears, and matching it part for part is what
 *   distinguishes "stored as sent" from "stored with an image omitted".
 *
 * Why an unreadable page means "not stored"
 *   The caller keeps the reader's files when the answer is false, and loses them
 *   only on true. A timeout or a failed read is therefore reported as false; the
 *   opposite default would erase a draft on evidence nobody had.
 */

import { setTimeout as delay } from "node:timers/promises";

import type { CommandCall, CommandReply } from "../command/types.js";
import type { MessageAttachments } from "./attachments.js";
import { messageContent } from "./attachments.js";

/** The message read one page of a conversation's stored rows. */
const MESSAGE_LIST = "message.list";

/** How long the pre-send baseline read may take. */
const BASELINE_TIMEOUT_MS = 1_000;

/** How long the confirmation may keep reading for the stored row. */
const RECEIPT_TIMEOUT_MS = 2_000;

/** How many rows one receipt read asks for. */
const RECEIPT_PAGE_LIMIT = 6;

/** @param value any value @returns it as a record, or `null` */
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Whether one stored part is the part the send built.
 *
 * @param raw the stored part, untrusted
 * @param expected the part the send built
 * @returns whether the two state the same content
 */
function matchesPart(raw: unknown, expected: ReturnType<typeof messageContent>[number]): boolean {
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

/** One row of the conversation's history, as the receipt reads it. */
type HistoryRow = Readonly<Record<string, unknown>>;

/**
 * Read one page of the conversation's newest rows.
 *
 * @param invoke the command path
 * @param target the pair and the text the send used
 * @param timeoutMs the read's own budget
 * @returns the rows, or `null` when the engine did not answer a readable page
 */
async function history(
  invoke: (call: CommandCall) => Promise<CommandReply>,
  target: { readonly agentId: string; readonly conversationId: string },
  timeoutMs: number,
): Promise<readonly HistoryRow[] | null> {
  const controller = new AbortController();

  try {
    const reply = await Promise.race([
      invoke({
        capability: MESSAGE_LIST,
        body: {
          conversation_id: target.conversationId,
          query: { agent_id: target.agentId, limit: RECEIPT_PAGE_LIMIT, order: "desc" },
        },
      }),
      delay(timeoutMs, null, { signal: controller.signal }),
    ]);
    const rows =
      reply?.ok && reply.completion === "answered" ? record(reply.data)?.["messages"] : null;

    if (!Array.isArray(rows)) return null;

    const read = (rows as readonly unknown[]).map(record);

    if (!read.every((item) => typeof item?.["id"] === "string")) return null;

    return read.filter((item): item is HistoryRow => item !== null);
  } catch {
    return null;
  } finally {
    controller.abort();
  }
}

/**
 * What a receipt needs besides the command path.
 *
 * A send is scoped to the engine home and child generation it started on. Those
 * ids are not proof on their own: another home can hold an agent and conversation
 * with the same ids, and a read that ran after the switch would describe that
 * other engine. Every read below is therefore guarded by the caller's fence.
 */
export interface AttachmentReceiptOptions {
  /**
   * Whether the send still belongs to the connection it started on.
   *
   * Read before and after every command, so a read that outlives the connection
   * is discarded instead of being matched against another home's rows.
   */
  readonly stillCurrent?: () => boolean;
}

/**
 * Build the confirmation for one send that carries attachments.
 *
 * The baseline is read before the send leaves, which is what lets the
 * confirmation tell the new row from the rows that were already there. A
 * baseline that cannot be read answers `false` for every later call: a receipt
 * with no "before" would match an older message of the same content.
 *
 * @param invoke the command path
 * @param target the pair the send used and the text it carried
 * @param files the attachments the send carried
 * @param options the fence the connection is checked against
 * @returns a function that answers whether the row is stored, after the send
 */
export async function attachmentReceipt(
  invoke: (call: CommandCall) => Promise<CommandReply>,
  target: {
    readonly agentId: string;
    readonly conversationId: string;
    readonly text: string;
  },
  files: MessageAttachments,
  options: AttachmentReceiptOptions = {},
): Promise<() => Promise<boolean>> {
  const stillCurrent = options.stillCurrent ?? ((): boolean => true);

  // A connection that is already gone gets no read at all: the caller will not
  // send either, and a baseline from the new home would be the wrong "before".
  if (!stillCurrent()) return async () => false;

  const before = await history(invoke, target, BASELINE_TIMEOUT_MS);

  if (!stillCurrent()) return async () => false;
  if (before === null) return async () => false;

  const previous = before[0]?.["id"];
  const content = messageContent(target.text, files);

  return async () => {
    const deadline = Date.now() + RECEIPT_TIMEOUT_MS;

    while (Date.now() < deadline) {
      // No read once the connection is gone: the same ids in the next home are a
      // different conversation, and a match there would clear files for a message
      // that home never received.
      if (!stillCurrent()) return false;

      const after = await history(invoke, target, Math.max(1, deadline - Date.now()));

      // The read itself may have outlived the connection. Its rows answer for
      // another engine, so they are discarded rather than matched.
      if (!stillCurrent()) return false;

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
        // The match only counts while the connection that answered is still the
        // one the send started on.
        return stillCurrent();

      if (Date.now() < deadline) await delay(200);
    }

    return false;
  };
}
