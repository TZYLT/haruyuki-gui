/**
 * The panel's chat verbs, built from the calls that already exist.
 *
 * Why this is a separate module from the sender it wraps
 *   The sender answers "send this text into a conversation I name". A panel does
 *   not know a conversation: it shows whichever one the shell resolved, and the
 *   reader never sees an id. So the panel's verbs have to bind first and remember,
 *   which is a different lifetime, and the two used to be one file's problem.
 *
 * Why the draft is read from the same store the desktop uses
 *   The two shells write the same kind of file for the same kind of data, and the
 *   store already owns the rules a draft needs (a version, a corrupted copy, one
 *   writer). A second implementation here would be a second answer to "what is a
 *   readable draft", and the two would disagree on the first recovery.
 *
 * Why one of these is shared by every panel rather than built per panel
 *   The desktop frame's rule for "who may send" is not a second sender: it is the
 *   focused pane, enforced where the focus is known. A page is told `active` and
 *   `visible` by the host (`./panel.ts` posts them per panel), and the composer is
 *   read-only while `active` is false, so the unfocused pane is a mirror rather
 *   than a writer. Building one of these per panel would not spread sends -- the
 *   renderer already refuses them -- it would only give each panel its own `bound`
 *   cell over the same conversation, which is the same fact stated twice, and it
 *   would double the binds a fresh home has to pay for.
 *
 *   What the two panels share through this object is the conversation and the
 *   draft *file*: this module keys the draft by conversation id, so whichever pane
 *   writes last wrote the same sentence for both. They do not share the sentence
 *   while it is being typed. A panel's document keeps the unsent text in the
 *   renderer, and this shell mounts no draft-share boundary, so each document
 *   falls back to a private store (`packages/ui/src/page/pages/conversation-live.ts`
 *   takes the provided share when there is one and a private one otherwise). The
 *   second panel therefore shows what was on disk when it opened, not what the
 *   first pane has typed since. Adding the boundary is a change to
 *   `../webview/main.tsx`, which this module cannot make.
 *
 *   The shared `bound` cell is also why two panels cannot show two *different*
 *   conversations today: the pair this module binds comes from the single
 *   conversation feed (`./conversation-feed.ts`), which resolves one conversation
 *   per ready child. That is a limit of the feed, not of this object, and it is
 *   recorded where the feed is built.
 */

import type { SendOutcome } from "@haruyuki/ui";

import type { PageLinkDeps } from "./page-link.js";
import type { PanelConversation, PanelSender } from "./conversation-send.js";

/** What one panel page needs in order to talk. */
export interface PanelChat {
  send(text: string): Promise<SendOutcome>;
  stop(): void;
  readDraft(): Promise<string | null>;
  writeDraft(text: string): Promise<void>;
}

/** Everything the chat verbs need; all of it already exists by the time a page opens. */
export interface PanelChatDeps {
  /** The panel's sender: bind the runtime, then send one message. */
  readonly sender: PanelSender;
  /** The pair the feed resolved, or `null` before one exists. */
  readonly knownPair: () => PanelConversation | null;
  /** Stop the running turn. Never throws. */
  readonly abort: (conversationId: string) => Promise<void>;
  /** The draft store, shared with the desktop shell's file format. */
  readonly drafts: {
    load(conversationId: string): Promise<string | null>;
    save(conversationId: string, text: string): Promise<void>;
  };
  /**
   * Take the pair this panel bound.
   *
   * Called once per bind, after the engine accepted the runtime. A fresh home has
   * no agent to list, so the pair only exists from here on; the page has to learn
   * it or it stays in its starting state and shows nothing.
   */
  readonly adopt?: (pair: PanelConversation) => void;
  /** Diagnostic sink: codes only, never draft or message text. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** How long a send after a bind waits before trying once more. */
const RETRY_AFTER_BIND_MS = 250;

/**
 * Build the chat verbs for one panel.
 *
 * The verbs are handed to every page link, so two panels of one conversation use
 * the same `bound` cell. That is what makes the pair one fact rather than two: a
 * second bind for the same runtime would create a second agent on a fresh home.
 *
 * @param deps the sender, the conversation and the draft store
 * @returns the four verbs a page calls
 */
export function createPanelChat(deps: PanelChatDeps): PanelChat {
  /** The conversation this panel last bound, so a second send does not rebind. */
  let bound: PanelConversation | null = null;

  return {
    async send(text: string): Promise<SendOutcome> {
      if (text.trim() === "") return { kind: "failed", reason: "the message is empty" };

      // Bind once per panel rather than once per message: binding is a round trip
      // and an agent creation on a fresh home, which is not something a reader
      // should pay for on every keystroke.
      /** Whether this call is the one that bound, which is the racing case. */
      const justBound = bound === null;

      if (bound === null) {
        try {
          // The feed's identity is the whole pair or nothing: a conversation id
          // without its agent is not a runtime the engine can bind.
          // Read once: the feed can settle between two reads, and a pair used
          // for the decision has to be the pair that was sent.
          const known = deps.knownPair();
          let started = await deps.sender.start(known);

          // The bind needs the agent's channel too, and that channel is handed out
          // before its connection is up -- the same race the first send has, one
          // step earlier. A panel that reconnected while it was open hits this on
          // the next send, so the retry belongs here as well as below.
          if (!started.ok && started.code === "NOT_CONNECTED") {
            deps.log("PANEL_CHAT_BIND_RETRY", {});

            await new Promise<void>((resolve) => {
              setTimeout(resolve, RETRY_AFTER_BIND_MS);
            });

            started = await deps.sender.start(known);
          }

          if (!started.ok) {
            deps.log("PANEL_CHAT_BIND_FAILED", { code: started.code });

            return {
              kind: "failed",
              reason: started.engineText ?? started.code,
            };
          }

          bound = started.pair;

          // The one fact a support report cannot do without: whether this panel
          // created an agent or adopted one. Without it, "the first send did
          // nothing" cannot be told apart from "the send never arrived".
          deps.adopt?.(started.pair);

          deps.log("PANEL_CHAT_BOUND", {
            created: known === null,
            agentId: started.pair.agentId,
          });
        } catch (thrown: unknown) {
          deps.log("PANEL_CHAT_BIND_THREW", {});

          return {
            kind: "failed",
            reason: thrown instanceof Error ? thrown.message : String(thrown),
          };
        }
      }

      // A bind creates the agent's channel, and a channel is handed out before its
      // connection is up: the pool registers intent and never waits for a socket.
      // The first send after a bind therefore races that dial and can be refused
      // as "not connected" while the channel is in fact connecting. One short
      // retry is what tells the two cases apart -- a channel that never comes up
      // still fails, and the word the reader sees is the engine's own.
      let result = await deps.sender.send(text);

      if (!result.ok && result.code === "NOT_CONNECTED" && justBound) {
        deps.log("PANEL_CHAT_SEND_RETRY", {});

        // The dial this send raced is a local socket: it lands in tens of
        // milliseconds. A short pause is enough to let it, and is bounded so a
        // channel that is never coming up still fails inside one send.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, RETRY_AFTER_BIND_MS);
        });

        result = await deps.sender.send(text);
      }

      if (!result.ok) {
        return { kind: "failed", reason: result.engineText ?? result.detail ?? result.code };
      }

      // The engine's own word for what happened to the message: it decides
      // between "started answering" and "queued behind a running turn".
      return result.disposition === "queued" ? { kind: "queued" } : { kind: "accepted" };
    },

    stop(): void {
      const conversationId = bound?.conversationId ?? deps.knownPair()?.conversationId ?? null;

      // Nothing to stop before a runtime is bound: the button is drawn from the
      // turn's state, and there is no turn without a conversation.
      if (conversationId === null) return;

      void deps.abort(conversationId).catch(() => {
        // A refused abort means the turn already ended, which is what the reader
        // asked for. There is nothing to say about it.
      });
    },

    async readDraft(): Promise<string | null> {
      const conversationId = bound?.conversationId ?? deps.knownPair()?.conversationId ?? null;

      if (conversationId === null) return null;

      try {
        return await deps.drafts.load(conversationId);
      } catch {
        // No draft is the ordinary case for a new conversation.
        return null;
      }
    },

    async writeDraft(text: string): Promise<void> {
      const conversationId = bound?.conversationId ?? deps.knownPair()?.conversationId ?? null;

      if (conversationId === null) return;

      await deps.drafts.save(conversationId, text);
    },
  };
}

/** The shape `page-link.ts` expects; declared here so the two cannot drift. */
export type PageLinkChat = NonNullable<PageLinkDeps["chat"]>;
