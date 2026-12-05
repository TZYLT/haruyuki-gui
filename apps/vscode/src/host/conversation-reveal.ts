/**
 * The pointer a search result leaves for the conversation document it opened.
 *
 * ## Why the pointer lives beside the layout document, not inside it
 *
 * A panel's params are written into the editor's saved state, restored the next
 * time the window opens and compared when the same panel is asked for again. A
 * message id written there would outlive the click that produced it: tomorrow's
 * restored tab would scroll to a message nobody searched for, and two opens of one
 * conversation would look like two different panels. The request therefore travels
 * in memory, from the host action that proved the message to the one document that
 * was opened for it.
 *
 * ## Why the document says when it is listening
 *
 * Opening a panel and hearing messages are different moments. The host creates the
 * panel, the editor builds the document, and the document's own script runs after
 * that; a pointer posted in between is posted into a document that has no listener
 * yet. The channel therefore holds a pointer until the document it belongs to has
 * announced itself, and only then hands it over. That is also what makes a revealed
 * tab work: a document that was already on screen announced itself long ago, so the
 * next pointer is handed over at once.
 *
 * ## Why a pointer is consumed once
 *
 * The pointer is a request, not a state: a document that claimed it has moved its
 * reader, and delivering it again on the next announcement (a reload, a restored
 * panel) would move them a second time to a message they had already seen. The
 * pending slot is emptied by the one delivery that carries it.
 *
 * ## Why a late pointer is dropped
 *
 * The engine home, the agent and the connection can all move while the pages of a
 * conversation are still being read. A pointer captured under one generation and
 * delivered under another describes an engine this window is no longer serving; the
 * same ids there are different rows, so the pointer is dropped with its generation
 * in the log instead of scrolling a panel of the new home.
 */

import {
  conversationRevealMessage,
  isConversationRevealReady,
  type ConversationRevealMessage,
} from "../shared/conversation-reveal-messages.js";

/** One agent and one conversation: the pair a message can only belong to. */
export interface ConversationRevealTarget {
  /** The agent that owns the conversation. */
  readonly agentId: string;
  /** The conversation the message belongs to. */
  readonly conversationId: string;
}

/** One message a search result named, ready to be handed to its document. */
export interface ConversationRevealPointer extends ConversationRevealTarget {
  /** The message the reader asked to see. */
  readonly messageId: string;
  /**
   * The generation the pointer was captured under.
   *
   * The host's home/binding generation, read at the moment the target was proven.
   * A pointer delivered after that value moved belongs to another engine state and
   * is dropped.
   */
  readonly generation: number;
}

/** Diagnostic sink: codes and ids, never a message's text. */
export type ConversationRevealLog = (code: string, detail?: Record<string, unknown>) => void;

/** What one channel is built from. */
export interface ConversationRevealDeps {
  /** Whether the generation a pointer was captured under is still current. */
  readonly generation: () => number;
  /** Diagnostic sink. */
  readonly log?: ConversationRevealLog;
}

/** One document's membership in the channel. */
export interface ConversationRevealDocument {
  /**
   * Take one inbound message from the document.
   *
   * Only the ready statement is answered here; every other family belongs to the
   * link's own channels and is left untouched.
   *
   * @param raw whatever reached the panel's inbound subscription
   * @returns whether this channel recognised the message
   */
  receive(raw: unknown): boolean;
  /** Stop listening for a pointer. Idempotent. */
  dispose(): void;
}

/** The channel one window's conversation documents share. */
export interface ConversationRevealChannel {
  /**
   * Publish one pointer for the conversation it names.
   *
   * The newest pointer for a pair replaces any predecessor: two clicks on two
   * results of one conversation are two reads of one panel, and the newer answer is
   * the one the reader is waiting for.
   *
   * @param pointer the proven target and the generation it was proven under
   */
  hold(pointer: ConversationRevealPointer): void;

  /**
   * Register one conversation document as the reader for its pair.
   *
   * A document registered before it is ready holds the pointer for later; one
   * whose ready statement already arrived receives it immediately.
   *
   * @param target the pair this document draws
   * @param post post one frame into this document
   * @returns the document's handle
   */
  connect(
    target: ConversationRevealTarget,
    post: (message: ConversationRevealMessage) => void,
  ): ConversationRevealDocument;

  /**
   * The number of pointers still waiting for a listening document.
   *
   * Exposed because "consumed once" is a fact about this channel that a caller
   * cannot see from a post it received: the search page and its tests both ask.
   *
   * @returns the count of pending pointers
   */
  pendingCount(): number;

  /** Drop every listener and every waiting pointer. Idempotent. */
  dispose(): void;
}

/** One registered document: where it posts, and whether it is listening yet. */
interface DocumentEntry {
  readonly post: (message: ConversationRevealMessage) => void;
  ready: boolean;
}

/** @param target a pair @returns the key the channel files it under */
function targetKey(target: ConversationRevealTarget): string {
  return JSON.stringify([target.agentId, target.conversationId]);
}

/**
 * Build one window's reveal channel.
 *
 * @param deps the generation it fences pointers with and its diagnostic sink
 * @returns the channel the page link and the opener share
 */
export function createConversationRevealChannel(
  deps: ConversationRevealDeps,
): ConversationRevealChannel {
  const log = deps.log ?? ((): void => undefined);

  /** The documents that may receive a pointer, by pair. */
  const documents = new Map<string, Set<DocumentEntry>>();

  /** The one pointer waiting for its pair, by pair. */
  const waiting = new Map<
    string,
    { readonly pointer: ConversationRevealPointer; readonly requestId: string }
  >();

  let closed = false;
  let nextRequestId = 0;

  /**
   * Hand one waiting pointer to a listening document of its pair, if there is one.
   *
   * The pointer is removed before it is posted: a document that receives it has
   * claimed it, and a post that throws into a disposed document must not leave a
   * pointer that a second document would then replay.
   *
   * @param key the pair to deliver
   */
  function deliver(key: string): void {
    const held = waiting.get(key);

    if (held === undefined) return;

    if (held.pointer.generation !== deps.generation()) {
      waiting.delete(key);
      log("CONVERSATION_REVEAL_STALE", { conversationId: held.pointer.conversationId });

      return;
    }

    const entries = documents.get(key);

    if (entries === undefined) return;

    for (const entry of entries) {
      if (!entry.ready) continue;

      waiting.delete(key);

      try {
        entry.post(
          conversationRevealMessage({
            requestId: held.requestId,
            agentId: held.pointer.agentId,
            conversationId: held.pointer.conversationId,
            messageId: held.pointer.messageId,
          }),
        );
      } catch {
        // A disposed document refuses the message. The pointer has already left the
        // waiting slot, so a later document of the same pair is not offered a
        // reveal that belongs to a panel this one replaced.
        log("CONVERSATION_REVEAL_POST_FAILED", {
          conversationId: held.pointer.conversationId,
        });
      }

      return;
    }
  }

  return {
    hold(pointer: ConversationRevealPointer): void {
      if (closed) return;

      if (pointer.generation !== deps.generation()) {
        log("CONVERSATION_REVEAL_STALE", { conversationId: pointer.conversationId });

        return;
      }

      const key = targetKey(pointer);

      nextRequestId += 1;
      waiting.set(key, { pointer, requestId: `reveal-${String(nextRequestId)}` });
      deliver(key);
    },

    connect(target, post): ConversationRevealDocument {
      const key = targetKey(target);
      const entry: DocumentEntry = { post, ready: false };
      const entries = documents.get(key) ?? new Set<DocumentEntry>();

      entries.add(entry);
      documents.set(key, entries);

      let disposed = false;

      return {
        receive(raw: unknown): boolean {
          if (disposed || closed) return false;
          if (!isConversationRevealReady(raw)) return false;

          entry.ready = true;
          deliver(key);

          return true;
        },
        dispose(): void {
          if (disposed) return;

          disposed = true;
          entry.ready = false;

          const live = documents.get(key);

          live?.delete(entry);

          if (live !== undefined && live.size === 0) documents.delete(key);
        },
      };
    },

    pendingCount(): number {
      return waiting.size;
    },

    dispose(): void {
      if (closed) return;

      closed = true;
      documents.clear();
      waiting.clear();
    },
  };
}
