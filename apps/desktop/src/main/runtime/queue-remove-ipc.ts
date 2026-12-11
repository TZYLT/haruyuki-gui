/**
 * The queue-removal route: one parked turn dropped, after the pane is verified.
 *
 * ## What this module contributes
 *
 * The renderer may not name a command, and the engine's removal command addresses a
 * queue row of one conversation. This route therefore narrows an untrusted request,
 * re-resolves the pane claim it presents through the same ledger every scoped route
 * uses, issues the command through the shell's one command client, and decodes the
 * receipt with the core's own reader.
 *
 * ## Why the claim is checked here rather than trusted
 *
 * A removal is a write to a queue the sender may not be showing any more. A tab
 * that has been closed, or one whose pane moved to another conversation, must not be
 * able to drop a row from a queue somebody else is reading, so the token is
 * resolved against this sender's live bindings and the pair it names is compared
 * before a byte is sent.
 *
 * ## Why three answers, and not two
 *
 * The engine's receipt carries the row it dropped. A refused receipt (the row was
 * already gone) is a settled answer, not a failure: the reader's intent is already
 * satisfied. No command client is a third answer: nothing was asked, so there is no
 * refusal to report.
 */

import {
  QUEUE_REMOVE_CAPABILITY,
  decodeQueueRemoveReply,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";

import {
  QUEUE_REMOVE_CHANNEL,
  readQueueRemoveRequest,
  type QueueRemoveReply,
} from "../../shared/channels/queue.js";
import type { PaneBindingRegistry } from "./conversation.js";

/** The claim lookup this route needs, with the generation the sender holds. */
export interface QueueRemoveLedger {
  keyOf(sender: unknown): string | null;
  generationOf(sender: unknown): number;
}

/** The slice of `ipcMain` the registrar needs, so a test can pass a fake. */
export interface QueueRemoveIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/** What the registrar takes. */
export interface QueueRemoveIpcDeps {
  readonly ipc: QueueRemoveIpcMain;
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  readonly bindings: PaneBindingRegistry;
  readonly ledger: QueueRemoveLedger;
}

/** The sentence an unreadable body is answered with. */
const BAD_REQUEST = "The queue removal needs an item id and the pane claim it was issued for.";

/** The sentence a reply this side cannot read is answered with. */
const UNREADABLE_RECEIPT = "The engine answered a removal receipt this build cannot read.";

/**
 * Map one command answer onto the channel's arms.
 *
 * @param reply the command client's answer
 * @returns the removal answer
 */
export function queueRemoveReplyOf(reply: CommandReply): QueueRemoveReply {
  if (!reply.ok) {
    return {
      ok: false,
      kind: "failure",
      failure: {
        code: reply.code,
        message: reply.detail ?? `the removal was refused (${reply.code})`,
        engineText: reply.engineText ?? null,
      },
    };
  }

  if (reply.completion !== "answered") {
    return {
      ok: false,
      kind: "failure",
      failure: { code: "unreadable-answer", message: UNREADABLE_RECEIPT, engineText: null },
    };
  }

  const decoded = decodeQueueRemoveReply(reply.data);

  if (decoded.ok) return { ok: true, removed: true, itemId: decoded.value.itemId };

  // The engine stating `success: false` means the row had already left; anything
  // else is a shape this build cannot read, and reporting it as "already gone"
  // would claim a fact the engine did not state.
  if (decoded.problem === "refused") return { ok: true, removed: false };

  return {
    ok: false,
    kind: "failure",
    failure: { code: "unreadable-answer", message: UNREADABLE_RECEIPT, engineText: null },
  };
}

/**
 * Register the queue-removal channel.
 *
 * @param deps the IPC registry, the command client, the claims and the ledger
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerQueueRemoveIpc(deps: QueueRemoveIpcDeps): () => void {
  deps.ipc.handle(QUEUE_REMOVE_CHANNEL, async (event, raw): Promise<QueueRemoveReply> => {
    const request = readQueueRemoveRequest(raw);

    if (request === null) {
      return {
        ok: false,
        kind: "failure",
        failure: { code: "invalid-request", message: BAD_REQUEST, engineText: null },
      };
    }

    const senderKey = deps.ledger.keyOf(event);

    if (senderKey === null) {
      return {
        ok: false,
        kind: "failure",
        failure: {
          code: "not-claimed",
          message: "the request came from no window",
          engineText: null,
        },
      };
    }

    const binding = deps.bindings.resolve(
      senderKey,
      deps.ledger.generationOf(event),
      request.token,
    );

    if (
      binding === null ||
      binding.agentId !== request.agentId ||
      binding.conversationId !== request.conversationId
    ) {
      return {
        ok: false,
        kind: "failure",
        failure: {
          code: "not-claimed",
          message: "the pane claim no longer names the pair this removal is for",
          engineText: null,
        },
      };
    }

    let reply: CommandReply;

    try {
      reply = await deps.invoke({
        capability: QUEUE_REMOVE_CAPABILITY,
        body: { item_id: request.itemId },
        runtime: { agent_id: request.agentId, conversation_id: request.conversationId },
      });
    } catch {
      return {
        ok: false,
        kind: "failure",
        failure: {
          code: "COMMAND_CHANNEL_UNAVAILABLE",
          message: "the removal could not be sent",
          engineText: null,
        },
      };
    }

    return queueRemoveReplyOf(reply);
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(QUEUE_REMOVE_CHANNEL);
  };
}
