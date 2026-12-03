/**
 * Bind and send for one runtime. Panels showing the same conversation share
 * these verbs, including the in-flight bind on a fresh home. The extension
 * host owns draft mirroring and checks which panel may write.
 */

import type { MessageAttachments } from "@haruyuki/core";
import type { SendOutcome } from "@haruyuki/ui";

import type { PageLinkDeps } from "./page-link.js";
import type { PanelConversation, PanelSender } from "./conversation-send.js";
import type { PanelDraftScope } from "./panel-drafts.js";

/**
 * What an accepted send reports besides its outcome.
 *
 * Only a send that carried files has `attachmentStored`: it is the read-back
 * that says the engine stored the exact content the page previewed. Absent is
 * "no files were sent", not "not stored".
 */
export type PanelSendOutcome = SendOutcome & { readonly attachmentStored?: boolean };

/** What one panel page needs in order to talk. */
export interface PanelChat {
  send(text: string, attachments?: MessageAttachments): Promise<PanelSendOutcome>;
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
  /**
   * The engine home this panel bound in.
   *
   * Compared again before every send. A same-home reconnect legitimately changes
   * the child's generation, so this guard is deliberately about the home: the
   * pair is only meaningful inside the engine that produced it.
   */
  readonly boundHome?: {
    capture(): string;
    current(token: string): boolean;
  };
  /** Stop the running turn. Never throws. */
  readonly abort: (conversationId: string, agentId?: string) => Promise<void>;
  /** The draft store, shared with the desktop shell's file format. */
  readonly drafts: {
    load(conversationId: string, scope?: PanelDraftScope): Promise<string | null>;
    save(conversationId: string, text: string, scope?: PanelDraftScope): Promise<void>;
  };
  /**
   * The home and agent a draft read or write belongs to, for the conversation
   * this panel is showing.
   *
   * The panel's own four verbs are the fallback path: when the host supplies a
   * draft mirror, the mirror writes the scoped key and this never runs. Absent
   * keeps the legacy unscoped key -- the conversation id alone -- because a host
   * that cannot name the home must not guess one.
   */
  readonly draftScope?: (target: PanelConversation) => PanelDraftScope | null;
  /**
   * Take the pair this panel bound.
   *
   * Called once per bind, after the engine accepted the runtime. A fresh home has
   * no agent to list, so the pair only exists from here on; the page has to learn
   * it or it stays in its starting state and shows nothing.
   */
  readonly adopt?: (pair: PanelConversation) => void;
  /**
   * Called after the engine accepted this pair, on every bind, including a
   * selected conversation that is not the primary one.
   *
   * The host uses this as the proof that a created agent's first tier really
   * landed; until then the marker must keep applying.
   */
  readonly onBound?: (pair: PanelConversation) => void;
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
  /** The home `bound` belongs to; `null` until a bind succeeds. */
  let boundHome: string | null = null;

  /** Whether this panel's pair belongs to a home the shell has left. */
  const homeStale = (): boolean =>
    bound !== null &&
    boundHome !== null &&
    deps.boundHome !== undefined &&
    !deps.boundHome.current(boundHome);

  /**
   * The scope a draft belongs to, or `undefined` to keep the legacy key.
   *
   * Read at the call, not captured: the home a pair belongs to is the host's to
   * name, and this module never invents one.
   *
   * @param target the conversation the draft is for
   * @returns the home and agent, or `undefined` when the host named none
   */
  const scopeOf = (target: PanelConversation): PanelDraftScope | undefined =>
    deps.draftScope?.(target) ?? undefined;

  return {
    async send(text: string, attachments?: MessageAttachments): Promise<PanelSendOutcome> {
      if (text.trim() === "" && attachments === undefined)
        return { kind: "failed", reason: "the message is empty" };

      if (homeStale()) {
        return {
          kind: "failed",
          reason: "The engine home changed; reopen this conversation.",
        };
      }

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
          const startingHome = deps.boundHome?.capture() ?? null;
          const startingHomeIsStale = () =>
            startingHome !== null && deps.boundHome?.current(startingHome) === false;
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

            if (!startingHomeIsStale()) started = await deps.sender.start(known);
          }

          if (!started.ok) {
            deps.log("PANEL_CHAT_BIND_FAILED", { code: started.code });

            return {
              kind: "failed",
              reason: started.engineText ?? started.detail ?? started.code,
            };
          }

          if (startingHomeIsStale()) {
            return {
              kind: "failed",
              reason: "The engine home changed; reopen this conversation.",
            };
          }

          bound = started.pair;
          boundHome = startingHome;

          // The one fact a support report cannot do without: whether this panel
          // created an agent or adopted one. Without it, "the first send did
          // nothing" cannot be told apart from "the send never arrived".
          deps.adopt?.(started.pair);
          deps.onBound?.(started.pair);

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
      if (homeStale()) {
        return {
          kind: "failed",
          reason: "The engine home changed; reopen this conversation.",
        };
      }

      let result = await deps.sender.send(text, attachments);

      if (!result.ok && result.code === "NOT_CONNECTED" && justBound) {
        deps.log("PANEL_CHAT_SEND_RETRY", {});

        // The dial this send raced is a local socket: it lands in tens of
        // milliseconds. A short pause is enough to let it, and is bounded so a
        // channel that is never coming up still fails inside one send.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, RETRY_AFTER_BIND_MS);
        });

        if (!homeStale()) result = await deps.sender.send(text, attachments);
      }

      if (!result.ok) {
        return { kind: "failed", reason: result.engineText ?? result.detail ?? result.code };
      }

      // The engine's own word for what happened to the message: it decides
      // between "started answering" and "queued behind a running turn".
      const outcome: SendOutcome =
        result.disposition === "queued" ? { kind: "queued" } : { kind: "accepted" };

      return result.attachmentStored === undefined
        ? outcome
        : { ...outcome, attachmentStored: result.attachmentStored };
    },

    stop(): void {
      if (homeStale()) return;

      const pair = bound ?? deps.knownPair();

      if (pair === null) return;

      void deps.abort(pair.conversationId, pair.agentId).catch(() => {
        // A refused abort means the turn already ended, which is what the reader
        // asked for. There is nothing to say about it.
      });
    },

    async readDraft(): Promise<string | null> {
      if (homeStale()) return null;

      const pair = bound ?? deps.knownPair();

      if (pair === null) return null;

      try {
        return await deps.drafts.load(pair.conversationId, scopeOf(pair));
      } catch {
        // No draft is the ordinary case for a new conversation.
        return null;
      }
    },

    async writeDraft(text: string): Promise<void> {
      if (homeStale()) return;

      const pair = bound ?? deps.knownPair();

      if (pair === null) return;

      await deps.drafts.save(pair.conversationId, text, scopeOf(pair));
    },
  };
}

/** The shape `page-link.ts` expects; declared here so the two cannot drift. */
export type PageLinkChat = NonNullable<PageLinkDeps["chat"]>;
