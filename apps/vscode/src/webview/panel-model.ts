/**
 * The panel's model control, over the webview's own channel.
 *
 * Why the page does not call the extension host directly
 *   A webview has one outbound `postMessage` and one inbound `message` event,
 *   and both carry the panel's whole vocabulary. A model control that posted on
 *   its own would have to know that vocabulary, and it would be the only page
 *   that did; the mapping lives here, once, so the page keeps one narrow
 *   transport.
 *
 * Why every request names itself
 *   A read can outlive the conversation the picker was drawn for: the reader can
 *   switch tabs, or a write can finish after a rebind. Without a name, a late
 *   answer would settle whichever ask happened to be waiting -- a model for one
 *   conversation drawn over another. The counter outlives a remount of the
 *   provider so a name is never handed out twice in one document.
 *
 * Why an answer to nobody is dropped rather than kept
 *   The host answers the requests this document minted. A name this transport
 *   does not hold is a late answer to an ask it already abandoned (a rebind, a
 *   disposed mirror); resolving anything with it would write into a state the
 *   reader is no longer looking at.
 *
 * Why "writing" is two facts
 *   The document that pressed the control knows its own write is running. A
 *   second editor group showing the same conversation learns it from the host,
 *   because it has no request of its own to answer -- and it has to suppress its
 *   re-read for the same reason: the model it read a moment ago is not what the
 *   conversation will have when the write lands.
 */

import type {
  ConversationModel,
  ConversationModelOption,
  ConversationModelResult,
  ConversationModelSelection,
} from "@haruyuki/core/conversation/model";
import type { ConversationModelTransport } from "@haruyuki/ui";

import {
  MODEL_REQUEST_KIND,
  readModelReset,
  readModelResult,
  readModelWriting,
  type ModelResult,
} from "../shared/model-messages.js";

/**
 * How long a page waits for an answer before it gives the reader control back.
 *
 * The host's own calls are bounded by the command client -- the model family is
 * the 30 s one, and a write adds one fast read plus its receipt -- so this budget
 * is above every path the host can still be working on. It exists for the paths
 * the host cannot answer at all: a document whose link was replaced, a message
 * lost in a reload, a reply that never comes. A caller that kept waiting would
 * leave the picker loading forever.
 */
export const MODEL_REPLY_BUDGET_MS = 90_000;

/** What the page says when no answer arrived inside the budget. */
const NO_REPLY = "The panel did not hear back about the model.";

/** What the page says when the engine connection behind it was replaced. */
const CONNECTION_RESET = "The engine connection changed; the model control was reset.";

/** What an ask answers after this transport has been disposed. */
const NO_PANEL = "this panel is no longer showing a conversation";

/** The last number this document gave a model request. */
let requestSeq = 0;

/**
 * Name one model request.
 *
 * @returns a name no earlier request in this document used
 */
function mintRequestId(): string {
  requestSeq += 1;

  return `model-${String(requestSeq)}`;
}

/** What one panel's model control needs from its document. */
export interface PanelModelOptions {
  /** Post one message towards the extension host. */
  readonly post: (message: unknown) => void;
  /** The agent this document shows, from the host's confirmed binding. */
  readonly agentId: string;
  /** The conversation this document shows, from the host's confirmed binding. */
  readonly conversationId: string;
  /** Override the wait. Production uses {@link MODEL_REPLY_BUDGET_MS}. */
  readonly replyBudgetMs?: number;
}

/** The one transport of {@link createPanelModel}, plus its inbound half. */
export interface PanelModel {
  /** The page's verbs; the object identity changes only with the binding. */
  readonly transport: ConversationModelTransport;
  /** Take one message the extension host posted into this document. */
  receive(raw: unknown): void;
  /** Drop every waiting answer. Idempotent. */
  dispose(): void;
}

/**
 * Build one document's model transport.
 *
 * @param options the post function and the binding this document shows
 * @returns the transport and the inbound handler that settles its requests
 */
export function createPanelModel(options: PanelModelOptions): PanelModel {
  /** One ask this document is waiting on, and the budget that ends it. */
  interface Waiting {
    readonly settle: (result: ModelResult) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }

  /** The asks this document is waiting on, by the name it minted for each. */
  const waiting = new Map<string, Waiting>();

  const replyBudgetMs = options.replyBudgetMs ?? MODEL_REPLY_BUDGET_MS;

  const listeners = new Set<() => void>();

  /** Writes this document started and has not heard back about. */
  let localWrites = 0;

  /** Whether a mirror of this binding is writing, as the host last said. */
  let remoteWriting = false;

  let disposed = false;

  function notify(): void {
    for (const listener of [...listeners]) listener();
  }

  /**
   * End every ask this document is waiting on with one sentence.
   *
   * Used by the two states in which no answer can ever arrive: the transport is
   * disposed, or the engine connection behind it was replaced. Leaving the asks
   * pending is what turns a disconnected control into one that looks busy
   * forever; each of them settles here, once.
   *
   * @param reason the sentence the page shows
   */
  function settleAll(reason: string): void {
    const asks = [...waiting.values()];

    waiting.clear();

    for (const ask of asks) {
      clearTimeout(ask.timer);
      ask.settle({ ok: false, reason });
    }
  }

  /**
   * Ask the host one question and wait for the answer that names it.
   *
   * A request whose answer never arrives is left waiting rather than failed
   * after a timer: the host answers every request it can read, and a panel that
   * closed has no document left to draw a timeout in. The action decides the
   * answer's value type, which is the one thing this cast states.
   *
   * @param action the question
   * @param selection the chosen row, for a write
   * @returns the answer
   */
  async function ask<T>(
    action: "read" | "list" | "write",
    selection?: ConversationModelSelection,
  ): Promise<ConversationModelResult<T>> {
    if (disposed) return { ok: false, reason: NO_PANEL };

    const requestId = mintRequestId();
    const answer = await new Promise<ModelResult>((resolve) => {
      const timer = setTimeout(() => {
        // A budget that expires settles its own ask and forgets it. A reply that
        // arrives later names a request this map no longer holds, so it cannot
        // settle a newer ask on the same conversation.
        if (!waiting.has(requestId)) return;

        waiting.delete(requestId);
        resolve({ ok: false, reason: NO_REPLY });
      }, replyBudgetMs);

      waiting.set(requestId, { settle: resolve, timer });

      options.post({
        kind: MODEL_REQUEST_KIND,
        requestId,
        action,
        ...(selection === undefined ? {} : { selection }),
      });
    });

    return answer as ConversationModelResult<T>;
  }

  const transport: ConversationModelTransport = {
    read: () => ask<ConversationModel>("read"),

    list: () => ask<readonly ConversationModelOption[]>("list"),

    write: async (selection) => {
      // A second press while this document's own write is running is refused
      // here rather than sent: the host would refuse it too, but the page can
      // answer without a round trip and without taking the mirror's slot.
      if (localWrites > 0 || remoteWriting)
        return { ok: false, reason: "This conversation is saving its model settings." };

      localWrites += 1;
      notify();

      try {
        return await ask<ConversationModel>("write", selection);
      } finally {
        // Clamped: a reset releases every lock, and this write still owes its
        // own decrement when its ask settles afterwards.
        localWrites = Math.max(0, localWrites - 1);
        notify();
      }
    },

    subscribe: (listener) => {
      if (disposed) return (): void => undefined;

      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    isWriting: () => localWrites > 0 || remoteWriting,
  };

  return {
    transport,

    receive(raw: unknown): void {
      if (disposed) return;

      const answer = readModelResult(raw);

      if (answer !== null) {
        const ask = waiting.get(answer.requestId);

        // Not this document's ask: a late answer to a request it abandoned (a
        // timeout, a reset), or a message minted by another document. Dropping it
        // is what keeps it from settling a question the reader is asking now.
        if (ask === undefined) return;

        waiting.delete(answer.requestId);
        clearTimeout(ask.timer);
        ask.settle(answer.result);

        return;
      }

      const reset = readModelReset(raw);

      if (reset !== null) {
        // The host publishes a binding, not a document.
        if (reset.agentId !== options.agentId || reset.conversationId !== options.conversationId)
          return;

        settleAll(CONNECTION_RESET);
        // Both locks: this document's own write (if any) and the mirror's state.
        // The host also released its single-flight entry, so a retry can start.
        localWrites = 0;
        remoteWriting = false;
        notify();

        return;
      }

      const state = readModelWriting(raw);

      if (state === null) return;

      // The host publishes a binding, not a document: a state for another
      // conversation is not this transport's to draw.
      if (state.agentId !== options.agentId || state.conversationId !== options.conversationId)
        return;
      if (state.writing === remoteWriting) return;

      remoteWriting = state.writing;
      notify();
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;
      settleAll(NO_PANEL);
      listeners.clear();
    },
  };
}
