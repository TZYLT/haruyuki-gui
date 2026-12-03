/**
 * One model write per conversation, shared by every document showing it.
 *
 * Why this exists at all
 *   Each webview document holds its own copy of the page state, so two editor
 *   groups showing one conversation cannot see each other's write: both would
 *   offer the picker as idle, and pressing in both would send two model-change
 *   commands for one conversation. The host is the only place the two documents
 *   meet, so the single-flight rule and the "is it saving" fact live here.
 *
 * Why the key is the binding and not the document
 *   A mirror is a second view of one conversation, not a second conversation.
 *   Two documents showing different conversations must not block each other,
 *   and two documents showing the same one must.
 *
 * Why the state is published rather than polled
 *   The document that asks receives the answer to its own request. The other
 *   document has no request to answer, and has to suppress its own re-read while
 *   the write is in flight -- otherwise it draws the model it read a moment ago
 *   over a write that already landed. A push from here is that fact; the
 *   re-read after it is the transport's, and it always goes back to the engine.
 *
 * What this module does not own
 *   It sends no command and reads no reply. The caller that gets `started` runs
 *   the shared write and settles the attempt; this module only decides who may
 *   start one and tells the mirrors when it began and ended.
 */

import type { ConversationTarget } from "@haruyuki/protocol";

import type { PanelModelMessage } from "../shared/model-messages.js";

/** One document, as far as the sync needs to know it. */
export interface ModelReader {
  /** The binding this document shows now, or `null` before it settled. */
  readonly target: () => ConversationTarget | null;
  /** Deliver one message of this family to that document. */
  readonly post: (message: PanelModelMessage) => void;
}

/**
 * What one attempt to start a write produced.
 *
 * `busy` is not a failure of the engine: it means another document (or a second
 * press) already owns this conversation's write, and this caller must not send a
 * second command. It owns nothing, so it cannot settle what it did not start.
 */
export type ModelWriteBegin =
  { readonly kind: "started"; readonly token: string } | { readonly kind: "busy" };

/** The write-state table the panel wiring connects its documents to. */
export interface PanelModelSync {
  /** Claim this binding's write, or answer that another one owns it. */
  begin(target: ConversationTarget): ModelWriteBegin;
  /** Release a claim this caller started; a foreign or spent token is ignored. */
  settle(target: ConversationTarget, token: string): void;
  /** Release every claim: the child that was serving them is gone. */
  failAll(): void;
  /** Attach one document and replay the state its binding has right now. */
  connect(reader: ModelReader): () => void;
  /** Drop every document and claim. Idempotent. */
  dispose(): void;
}

/** @param target one binding @returns the key its write is filed under */
function keyOf(target: ConversationTarget): string {
  return JSON.stringify([target.agentId, target.conversationId]);
}

/**
 * Build the window's one model write table.
 *
 * @param log diagnostic sink: codes only, never command output
 * @returns the sync the panel wiring shares between its documents
 */
export function createPanelModelSync(log: (code: string) => void): PanelModelSync {
  /** The token currently owning each binding's write. */
  const writing = new Map<string, string>();
  const readers = new Set<ModelReader>();
  let attempt = 0;
  let closed = false;

  /** Tell every document showing this binding what its write state is. */
  function publish(target: ConversationTarget, isWriting: boolean): void {
    const key = keyOf(target);

    for (const reader of readers) {
      const current = reader.target();

      if (current === null || keyOf(current) !== key) continue;

      try {
        reader.post({
          kind: "conversation.model.writing",
          agentId: target.agentId,
          conversationId: target.conversationId,
          writing: isWriting,
        });
      } catch {
        // A document that cannot take the message is one that will read the
        // state when it next connects; the other documents still get this one.
        log("PANEL_MODEL_POST_FAILED");
      }
    }
  }

  return {
    begin(target: ConversationTarget): ModelWriteBegin {
      if (closed) return { kind: "busy" };

      const key = keyOf(target);

      if (writing.has(key)) return { kind: "busy" };

      attempt += 1;

      const token = `model-write-${String(attempt)}`;

      writing.set(key, token);
      publish(target, true);

      return { kind: "started", token };
    },

    settle(target: ConversationTarget, token: string): void {
      const key = keyOf(target);

      // A token that no longer owns the entry belongs to an attempt that was
      // already settled (or to a released claim after a disconnect). Publishing
      // on it would tell the documents another write ended after theirs began.
      if (writing.get(key) !== token) return;

      writing.delete(key);
      publish(target, false);
    },

    failAll(): void {
      writing.clear();

      // Every document, not only the ones this table saw writing: a read has no
      // entry here, and it is waiting on the same engine that just went away. The
      // reset is also what releases a mirror's lock, so a document opened after
      // the disconnect starts from a state it can act on.
      for (const reader of readers) {
        const current = reader.target();

        if (current === null) continue;

        try {
          reader.post({
            kind: "conversation.model.reset",
            agentId: current.agentId,
            conversationId: current.conversationId,
          });
        } catch {
          log("PANEL_MODEL_POST_FAILED");
        }
      }
    },

    connect(reader: ModelReader): () => void {
      if (closed) return (): void => undefined;

      readers.add(reader);

      // A document opened while a write is running must not offer the picker as
      // idle: the state it would draw is one the conversation does not have.
      const target = reader.target();

      if (target !== null && writing.has(keyOf(target))) publish(target, true);

      return () => {
        readers.delete(reader);
      };
    },

    dispose(): void {
      if (closed) return;

      closed = true;
      writing.clear();
      readers.clear();
    },
  };
}
