/**
 * The panel's context-window write, over the webview's own channel.
 *
 * Why the page does not call the extension host directly
 *   A webview has one outbound `postMessage` and one inbound `message` event, and
 *   both carry the panel's whole vocabulary. A write that posted on its own would
 *   have to know that vocabulary, and it would be the only page that did; the
 *   mapping lives here, once, so the page keeps one narrow transport.
 *
 * Why every request names itself
 *   A write can outlive the conversation the reader typed it into: they can
 *   switch tabs, and the engine can answer after the panel rebinds. Without a
 *   name, a late answer would settle whichever write happened to be waiting -- one
 *   conversation's window reported as another's. The counter outlives a remount
 *   of the provider so a name is never handed out twice in one document.
 *
 * Why an answer to nobody is dropped rather than kept
 *   The host answers the requests this document minted. A name this transport
 *   does not hold is a late answer to a write it already abandoned (a rebind, a
 *   disposed document); resolving anything with it would clear a draft the reader
 *   has since typed elsewhere, or paint a receipt for a binding they left.
 *
 * Why a released transport abandons its write instead of answering it
 *   The page keeps the reader's line until the write answers, so an abandoned
 *   write leaves the draft where it is -- which is the honest state for a
 *   question about a conversation this document no longer shows. Answering it
 *   with a refusal would clear that line on the strength of a sentence about the
 *   previous binding.
 *
 * Why the wait has a budget
 *   The host answers every request it can read, and a panel that closed has no
 *   document left to draw a timeout in. The budget exists for the paths the host
 *   cannot answer at all -- a message lost in a reload, a connection that went
 *   silent -- and it refuses rather than leaving the composer's line held forever.
 */

import type {
  ContextLimitTransport,
  ContextLimitWrite,
  ContextLimitWriteResult,
} from "@haruyuki/ui";

import {
  CONTEXT_LIMIT_REQUEST_KIND,
  readContextLimitResult,
} from "../shared/context-limit-messages.js";

/**
 * How long the page waits for an answer before giving the reader control back.
 *
 * The write is one command on the normal family, so this budget is above every
 * path the host can still be working on. It exists for the paths the host cannot
 * answer at all: a document whose link was replaced, a message lost in a reload.
 */
export const CONTEXT_LIMIT_REPLY_BUDGET_MS = 60_000;

/** What the page says when no answer arrived inside the budget. */
const NO_REPLY = "The panel did not hear back about the context window.";

/** The last number this document gave a window request. */
let requestSeq = 0;

/**
 * Name one window request.
 *
 * @returns a name no earlier request in this document used
 */
function mintRequestId(): string {
  requestSeq += 1;

  return `context-limit-${String(requestSeq)}`;
}

/** What one panel's window write needs from its document. */
export interface PanelContextLimitOptions {
  /** Post one message towards the extension host. */
  readonly post: (message: unknown) => void;
  /** The agent this document shows, from the host's confirmed binding. */
  readonly agentId: string;
  /** The conversation this document shows, from the host's confirmed binding. */
  readonly conversationId: string;
  /**
   * The model catalogue's own window, when the page's reading names it.
   *
   * Absent, the page refuses a reset and skips the model ceiling rather than
   * guessing a window nobody named. This layer never invents one.
   */
  readonly defaultWindow?: number;
  /** Override the wait. Production uses {@link CONTEXT_LIMIT_REPLY_BUDGET_MS}. */
  readonly replyBudgetMs?: number;
}

/** The one transport of {@link createPanelContextLimit}, plus its inbound half. */
export interface PanelContextLimit {
  /** The page's verb; its object identity changes only with the binding. */
  readonly transport: ContextLimitTransport;
  /** Take one message the extension host posted into this document. */
  receive(raw: unknown): void;
  /** Drop every waiting answer. Idempotent. */
  dispose(): void;
}

/**
 * Build one document's context-window transport.
 *
 * @param options the post function, the binding this document shows and the
 *   catalogue window the page may reset to
 * @returns the transport and the inbound handler that settles its writes
 */
export function createPanelContextLimit(options: PanelContextLimitOptions): PanelContextLimit {
  /** One write this document is waiting on, and the budget that ends it. */
  interface Waiting {
    readonly settle: (result: ContextLimitWriteResult) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }

  /** The writes this document is waiting on, by the name it minted for each. */
  const waiting = new Map<string, Waiting>();

  const replyBudgetMs = options.replyBudgetMs ?? CONTEXT_LIMIT_REPLY_BUDGET_MS;

  let disposed = false;

  const transport: ContextLimitTransport = {
    ...(options.defaultWindow === undefined ? {} : { defaultWindow: options.defaultWindow }),

    write: (conversationId: string, change: ContextLimitWrite) =>
      new Promise<ContextLimitWriteResult>((resolve) => {
        // A transport that has already been released has no document to write
        // into, and the page has left the binding this write was made for. The
        // page's line is left where the reader typed it, which is the honest
        // state for a write nothing answered.
        if (disposed) return;

        const requestId = mintRequestId();

        const timer = setTimeout(() => {
          // A budget that expires settles its own write and forgets it. A reply
          // that arrives later names a request this map no longer holds, so it
          // cannot settle a newer write on the same conversation.
          if (!waiting.has(requestId)) return;

          waiting.delete(requestId);
          resolve({ kind: "refused", reason: NO_REPLY });
        }, replyBudgetMs);

        waiting.set(requestId, { settle: resolve, timer });

        options.post({
          kind: CONTEXT_LIMIT_REQUEST_KIND,
          requestId,
          conversationId,
          tokens: change.tokens,
          reset: change.reset,
          override: change.override,
        });
      }),
  };

  return {
    transport,

    receive(raw: unknown): void {
      if (disposed) return;

      const answer = readContextLimitResult(raw);

      // Another family's message, or one this build cannot read: there is no
      // write to settle, and guessing at one would confirm a write nobody made.
      if (answer === null) return;

      const pending = waiting.get(answer.requestId);

      // Not this document's write: a late answer to one it abandoned (a budget,
      // a rebind), or a message minted by another document. Dropping it is what
      // keeps it from clearing the line the reader has since typed.
      if (pending === undefined) return;

      waiting.delete(answer.requestId);
      clearTimeout(pending.timer);
      pending.settle(answer.outcome);
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;

      // Forgotten rather than answered: a refusal here would clear the next
      // binding's line on the strength of a write about the previous one.
      for (const pending of waiting.values()) clearTimeout(pending.timer);

      waiting.clear();
    },
  };
}
