/**
 * The chat half of one page's message vocabulary.
 *
 * ## Why this is its own module
 *
 * `./page-link.ts` assembles one document's channels in a fixed order and is at
 * its file-size ceiling. The chat half is a closed vocabulary of its own -- a
 * send with its files, a stop, and the draft the page is typing into -- and every
 * branch of it owes the page an answer. Stating that vocabulary beside the
 * channels it shares the same outbox with is how the assembly grew to the
 * ceiling.
 *
 * ## Why every branch answers
 *
 * A page that sent a message is waiting for the answer that carries its call id
 * and cannot leave its `sending` state without one, so a refusal that dropped the
 * id would disable the box for good. The id is therefore echoed whenever it can
 * be read, and the reader's text is never touched here: a message that did not
 * leave is still theirs to retry.
 *
 * An ask with no readable id is answered without one. That is the order-based
 * wire this message had before ids existed; inventing an id would answer an ask
 * the page never made.
 *
 * ## Why a stop is a separate branch
 *
 * The stop goes through the link's own action fence, which is why it travels in
 * as a callback: stopping twice is one stop, and the fence decides that before
 * any command is built.
 */

import { readMessageAttachments } from "@haruyuki/core";
import type { ConversationTarget, MessageAttachments } from "@haruyuki/core";
import type { SendOutcome } from "@haruyuki/ui";

import { isKind, readSendCallId, readSendRequest } from "./chat-messages.js";
import type { PanelDraftSync } from "./draft-sync.js";

/** What one document's chat half needs from its link. */
export interface PageLinkChatDeps {
  /** Postal address of this document's webview. */
  readonly post: (message: unknown) => void;
  /** The draft family, which answers its own messages before this half reads them. */
  readonly draftChannel: { receive(raw: unknown): boolean };
  /** Stop this conversation's turn, through the link's action fence. */
  readonly stopTurn: () => void;
  /** The pair the link's feed resolved, or `null` before one. */
  readonly binding: () => ConversationTarget | null;
  /** The engine verbs, when this build has an engine to talk to. */
  readonly chat?: {
    send(
      text: string,
      attachments?: MessageAttachments,
    ): Promise<SendOutcome & { readonly attachmentStored?: boolean }>;
    stop(): void;
  };
  /** Whether this document may write, when the window has an opinion. */
  readonly writable?: () => boolean;
  /** The draft mirror, when this build has one. */
  readonly draftSync?: PanelDraftSync;
  /** Whether the document that would hear an answer is already gone. */
  readonly isClosed: () => boolean;
}

/** The handler one inbound message is handed to. */
export type PageLinkChat = (raw: unknown) => void;

/**
 * Build one document's chat half.
 *
 * The return value answers every message of its family and leaves every other
 * message untouched, including the ones the draft channel already consumed.
 *
 * @param deps the document's poster, the draft family, the fence and the engine
 * @returns the handler the link calls last in `receive`
 */
export function createPageLinkChat(deps: PageLinkChatDeps): PageLinkChat {
  const { post } = deps;

  /**
   * Answer a send this host will not pass to the engine.
   *
   * @param callId the ask this refusal answers, when it can be named
   * @param reason the sentence the page shows the reader
   */
  function refuseSend(callId: string | null, reason: string): void {
    post({
      kind: "conversation.send.result",
      ...(callId === null ? {} : { callId }),
      outcome: { kind: "failed", reason },
    });
  }

  return function chat(raw: unknown): void {
    // The draft family answers its own messages -- including the reads it cannot
    // pair -- before the send half reads the same message as something else.
    if (deps.draftChannel.receive(raw)) return;

    const send = readSendRequest(raw);

    if (send?.kind === "refused") {
      refuseSend(readSendCallId(raw), send.reason);

      return;
    }

    if (send?.kind === "conversation.send") {
      // Read once, before any refusal: every answer below names the ask it
      // settles, or the page cannot tell which send it belongs to.
      const callId = readSendCallId(raw);
      const answer = callId === null ? {} : { callId };

      if (deps.chat === undefined) {
        refuseSend(callId, "This build has no engine to send the message to.");

        return;
      }

      if (deps.writable?.() === false) {
        refuseSend(callId, "Focus this conversation to send its draft.");

        return;
      }

      // The files are validated here, on the side that turns them into engine
      // content. A page that sent a shape this build cannot read is refused with
      // the same sentence an empty message gets: the text and the files are one
      // message, so neither leaves alone.
      let files: MessageAttachments | undefined;

      if (send.attachments !== undefined) {
        const read = readMessageAttachments({ attachments: send.attachments });

        if (read === null) {
          refuseSend(callId, "This message's attachments could not be read.");

          return;
        }

        files = read;
      }

      const target = deps.binding();
      const finish = deps.draftSync?.beginSend(target);

      void deps.chat
        .send(send.text, files)
        .then((result) => {
          const pair = target ?? deps.binding();
          const outcome: SendOutcome =
            result.kind === "failed"
              ? { kind: "failed", reason: result.reason }
              : { kind: result.kind };

          finish?.(outcome.kind === "failed" ? null : pair);

          if (!deps.isClosed())
            post({
              kind: "conversation.send.result",
              ...answer,
              outcome,
              ...(result.attachmentStored === undefined
                ? {}
                : { attachmentStored: result.attachmentStored }),
            });
        })
        .catch(() => {
          finish?.(null);
          if (!deps.isClosed())
            post({
              kind: "conversation.send.result",
              ...answer,
              outcome: {
                kind: "failed",
                reason: "The message could not be sent.",
              },
            });
        });

      return;
    }

    if (isKind(raw, "conversation.stop")) {
      deps.stopTurn();

      return;
    }
  };
}
