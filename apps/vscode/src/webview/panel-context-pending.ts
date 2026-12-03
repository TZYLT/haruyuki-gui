/**
 * The panel's pending-prefix reader, over the webview's own channel.
 *
 * Why the page does not call the extension host directly
 *   A webview has one outbound `postMessage` and one inbound `message` event,
 *   and both carry the panel's whole vocabulary. A reader that posted on its own
 *   would have to know that vocabulary, and it would be the only page that did;
 *   the mapping lives here, once, so the page keeps one narrow transport.
 *
 * Why every request names itself
 *   The answer crosses a process boundary and may arrive after the reader has
 *   switched tabs or the panel has rebound. Without a name, a late answer would
 *   settle whichever ask happened to be waiting -- one conversation's prefix
 *   reported as another's. The counter outlives a remount of the provider so a
 *   name is never handed out twice in one document.
 *
 * Why an answer to nobody is dropped rather than kept
 *   The host answers the requests this document minted. A name this transport
 *   does not hold is a late answer to an ask it already abandoned (a rebind, a
 *   disposed mirror); resolving anything with it would write into a state the
 *   reader is no longer looking at.
 *
 * Why the wait has a budget
 *   The host answers every request it can read, and a panel that closed has no
 *   document left to draw a timeout in. The budget exists for the paths the host
 *   cannot answer at all -- a message lost in a reload, an engine that never
 *   replied -- and it resolves the page's "nobody answered" arm rather than
 *   leaving the command waiting forever.
 *
 * Why a disposed transport abandons its asks instead of answering them
 *   The page draws the answer as one receipt line, not as a busy state: nothing
 *   is left spinning when a question goes unanswered. Settling an ask whose
 *   binding is gone would therefore paint a sentence about the conversation the
 *   reader left over the one they moved to -- the cross-target display this
 *   family's fence exists to prevent. The ask is dropped with the document that
 *   minted it; the next binding asks its own question.
 */

import type { ContextPendingReply, ContextPendingTransport } from "@haruyuki/ui";

import {
  CONTEXT_PENDING_REQUEST_KIND,
  readContextPendingResult,
} from "../shared/context-pending-messages.js";

/**
 * How long the page waits for an answer before giving the reader control back.
 *
 * The read is one command on the normal family, so this budget is above every
 * path the host can still be working on. It exists for the paths the host cannot
 * answer at all: a document whose link was replaced, a message lost in a reload,
 * a reply that never comes. A caller that kept waiting would leave the command
 * silent forever.
 */
export const CONTEXT_PENDING_REPLY_BUDGET_MS = 60_000;

/** What the page says when no answer arrived inside the budget. */
const NO_REPLY = "The panel did not hear back about the pending changes.";

/** The last number this document gave a pending request. */
let requestSeq = 0;

/**
 * Name one pending request.
 *
 * @returns a name no earlier request in this document used
 */
function mintRequestId(): string {
  requestSeq += 1;

  return `pending-${String(requestSeq)}`;
}

/** What one panel's pending reader needs from its document. */
export interface PanelContextPendingOptions {
  /** Post one message towards the extension host. */
  readonly post: (message: unknown) => void;
  /** The agent this document shows, from the host's confirmed binding. */
  readonly agentId: string;
  /** The conversation this document shows, from the host's confirmed binding. */
  readonly conversationId: string;
  /** Override the wait. Production uses {@link CONTEXT_PENDING_REPLY_BUDGET_MS}. */
  readonly replyBudgetMs?: number;
}

/** The one transport of {@link createPanelContextPending}, plus its inbound half. */
export interface PanelContextPending {
  /** The page's verb; its object identity changes only with the binding. */
  readonly transport: ContextPendingTransport;
  /** Take one message the extension host posted into this document. */
  receive(raw: unknown): void;
  /** Drop every waiting answer. Idempotent. */
  dispose(): void;
}

/**
 * Build one document's pending-prefix transport.
 *
 * @param options the post function and the binding this document shows
 * @returns the transport and the inbound handler that settles its asks
 */
export function createPanelContextPending(
  options: PanelContextPendingOptions,
): PanelContextPending {
  /** One ask this document is waiting on, and the budget that ends it. */
  interface Waiting {
    readonly settle: (answer: ContextPendingReply) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }

  /** The asks this document is waiting on, by the name it minted for each. */
  const waiting = new Map<string, Waiting>();

  const replyBudgetMs = options.replyBudgetMs ?? CONTEXT_PENDING_REPLY_BUDGET_MS;

  let disposed = false;

  /** End one ask with the answer that names it, and forget it. */
  function settleOne(requestId: string, answer: ContextPendingReply): void {
    const ask = waiting.get(requestId);

    if (ask === undefined) return;

    waiting.delete(requestId);
    clearTimeout(ask.timer);
    ask.settle(answer);
  }

  const transport: ContextPendingTransport = {
    ask: (conversationId: string) =>
      new Promise<ContextPendingReply>((resolve) => {
        // A transport that has already been released has no document to answer
        // into, and the page has left the binding this ask was made for.
        if (disposed) return;

        const requestId = mintRequestId();

        const timer = setTimeout(() => {
          // A budget that expires settles its own ask and forgets it. A reply that
          // arrives later names a request this map no longer holds, so it cannot
          // settle a newer ask on the same conversation.
          if (!waiting.has(requestId)) return;

          waiting.delete(requestId);
          resolve({ kind: "no-answer", reason: NO_REPLY });
        }, replyBudgetMs);

        waiting.set(requestId, { settle: resolve, timer });

        options.post({
          kind: CONTEXT_PENDING_REQUEST_KIND,
          requestId,
          conversationId,
        });
      }),
  };

  return {
    transport,

    receive(raw: unknown): void {
      if (disposed) return;

      const answer = readContextPendingResult(raw);

      // Another family's message, or one this build cannot read: there is no ask
      // to settle, and guessing at one would answer a question nobody asked.
      if (answer === null) return;

      // Not this document's ask: a late answer to a request it abandoned (a
      // budget, a rebind), or a message minted by another document. Dropping it
      // is what keeps it from settling a question the reader is asking now.
      settleOne(answer.requestId, answer.answer);
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;

      // Forgotten rather than answered: a sentence here would settle the next
      // binding's receipt from a question asked about the previous one.
      for (const ask of waiting.values()) clearTimeout(ask.timer);

      waiting.clear();
    },
  };
}
