/**
 * The draft half of one page's chat vocabulary: read it back, and take a write.
 *
 * Why this is its own module
 *   Reading and writing a draft are the one part of a page's chat vocabulary that
 *   has two backing routes: the window's live mirror when this build has one, and
 *   the engine's own draft file when it does not. Keeping both routes and the
 *   answer shapes beside each other leaves the page link to route the message,
 *   and keeps the link's own file from growing a branch per transport.
 *
 * Why every answer names the ask
 *   A document can have two reads in flight across a re-bind, and an answer that
 *   arrived after the reader moved on must be recognizable as the old ask's
 *   rather than taken for the new one's. A read this host cannot name is answered
 *   without text -- the failure shape -- so the page keeps its slot unread and
 *   can ask again instead of recording a claim it never made.
 *
 * Why a write is silent
 *   A draft that cannot be written is a lost draft, not a lost message: the
 *   reader still has it on screen, and a second failure notice would bury the one
 *   that matters. A write this host refuses because the document is not active is
 *   equally silent for the same reason.
 */

import type { ConversationTarget } from "@haruyuki/core";

import { isKind, readDraftRead, readDraftWrite } from "./chat-messages.js";
import type { DraftReader, PanelDraftSync } from "./draft-sync.js";

/** What the page link hands the draft half of its chat vocabulary. */
export interface DraftPageChannelOptions {
  /** One message to this document's own page. */
  readonly post: (message: unknown) => void;
  /** Whether this document was let go while the answer was in flight. */
  readonly closed: () => boolean;
  /** The pair this document shows, when its feed has confirmed one. */
  readonly identity: () => ConversationTarget | null;
  /** Whether the window reads this document as the one in front. */
  readonly writable: () => boolean;
  /** The window's live mirror, when this build has one. */
  readonly draftSync?: PanelDraftSync;
  /** The mirror's reader for this document, when the link supplies one. */
  readonly draftReader?: DraftReader;
  /**
   * The engine-side draft route, for a build with no window mirror.
   *
   * Absent means this build has no draft store at all, and a read is answered
   * without text the way an unreadable ask is.
   */
  readonly chat?: {
    readDraft(): Promise<string | null>;
    writeDraft(text: string): Promise<void>;
  };
}

/** The one verb the page link needs: hand this message to the draft half. */
export interface DraftPageChannel {
  /**
   * Answer a draft message, if this message is one.
   *
   * @param raw one inbound message
   * @returns whether the message belonged to the draft family
   */
  receive(raw: unknown): boolean;
}

/**
 * Build one document's draft half.
 *
 * @param options the document's own facts and both backing routes
 * @returns the reader the page link calls for every inbound message
 */
export function createDraftPageChannel(options: DraftPageChannelOptions): DraftPageChannel {
  /** Answer one read, pairing the answer with the ask that made it. */
  function read(raw: unknown): void {
    const ask = readDraftRead(raw);

    // A read this host cannot name is a read it cannot answer: the page pairs
    // answers by name, so a text posted here would land in whichever slot the
    // page happens to be waiting on.
    if (ask === null) {
      options.post({ kind: "draft.read.result" });

      return;
    }

    const target = options.identity();
    const reading =
      options.draftSync === undefined
        ? options.chat?.readDraft()
        : options.draftSync.read(target, options.draftReader);

    // Every answer names the ask it belongs to, including the one that could not
    // be answered: a document can have two reads in flight across a re-bind, and
    // an answer that arrived after the reader moved on must be recognizable as
    // the old ask's rather than taken for the new one's.
    void reading
      ?.then((text) => {
        if (!options.closed()) {
          options.post({ kind: "draft.read.result", requestId: ask.requestId, text });
        }
      })
      .catch(() => {
        if (!options.closed()) {
          options.post({ kind: "draft.read.result", requestId: ask.requestId });
        }
      });
  }

  /** Take one write into the mirror, or into the engine's own store. */
  function write(raw: unknown): boolean {
    const draft = readDraftWrite(raw);

    if (draft === null) return false;

    if (options.writable()) {
      if (options.draftSync !== undefined) {
        const target = options.identity();

        if (target !== null) options.draftSync.update(target, draft.text, options.draftReader);

        return true;
      }

      void options.chat?.writeDraft(draft.text).catch(() => {
        // A write that failed is a lost draft, not a lost message: the reader
        // still has the text on screen.
      });
    }

    return true;
  }

  return {
    receive(raw) {
      if (isKind(raw, "draft.read")) {
        read(raw);

        return true;
      }

      return write(raw);
    },
  };
}
