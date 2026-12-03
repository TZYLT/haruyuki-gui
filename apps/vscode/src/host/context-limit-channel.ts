/**
 * The panel's context-window family, answered by the extension host.
 *
 * Why the scope comes from the link and not from the request
 *   The page states a message kind, the conversation it believes it draws and the
 *   window it judged. Which agent and conversation this document may write was
 *   resolved when the host bound the page's feed, and it is the only scope a
 *   window may be written for. A request that named its own pair would make the
 *   host compare an unverified claim with a verified one, and the first
 *   disagreement would write a conversation the reader is not looking at -- which
 *   for the implicit `default` id is another agent's window.
 *
 * Why the activation is read before and after the engine call
 *   A child restart changes the home or the connection generation without moving
 *   the page. A write that was already in flight then lands in an engine that is
 *   gone, and reporting it as this pane's would say a number was filed that the
 *   document on screen never saw. The link's activation is the fence: read once
 *   when the request arrives, compared again before any answer is posted.
 *
 * Why a losing request is still answered
 *   The page holds the reader's line until the write answers, so silence would
 *   leave the composer waiting with no reason. A refusal names the ask and settles
 *   it; a late answer to a document that has since rebound carries an id the new
 *   document never minted, so it settles nothing there.
 */

import type { ContextLimitWriteResult } from "@haruyuki/ui";
import type { CommandCall, CommandReply } from "@haruyuki/core";
import { writeConversationContextWindow } from "@haruyuki/core";
import type { ConversationTarget } from "@haruyuki/protocol";

import {
  CONTEXT_LIMIT_RESULT_KIND,
  readContextLimitRequest,
  type ContextLimitResultMessage,
} from "../shared/context-limit-messages.js";
import type { DraftActivation } from "./draft-sync.js";

/** What one document's window channel needs. */
export interface ContextLimitChannelDeps {
  /** The command path this host issues engine calls on. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The pair this document is bound to, from the link that was built for it. */
  readonly target: () => ConversationTarget | null;
  /** The home and connection generation the link belongs to, when it has a fence. */
  readonly activation?: () => DraftActivation | null;
  /** Post one message into this document. */
  readonly post: (message: ContextLimitResultMessage) => void;
  /** Diagnostic sink: codes and ids only, never a window change. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One document's answerer for the context-window family. */
export interface ContextLimitChannel {
  /** Take one message from the page. Every other kind is ignored. */
  receive(raw: unknown): void;
  /** Stop answering. Idempotent. */
  dispose(): void;
}

/** The sentence a page sees when the panel has not resolved a conversation yet. */
const NO_BINDING = "This panel is not bound to a conversation yet.";

/** The sentence a page sees when the connection it was bound in is gone. */
const NO_CONNECTION = "This panel is not bound to the engine's current connection.";

/** The sentence both sides use when the binding moved under a request. */
const BINDING_LOST = "This conversation is no longer bound.";

/** The sentence a page sees when it writes a conversation this panel is not showing. */
const OTHER_CONVERSATION = "The request names a conversation this panel is not showing.";

/**
 * Build the window answerer for one document.
 *
 * @param deps the command path, the binding and the fence
 * @returns the channel the page link hands this document's messages to
 */
export function createContextLimitChannel(deps: ContextLimitChannelDeps): ContextLimitChannel {
  const log = deps.log ?? ((): void => undefined);

  let closed = false;

  /** Post one answer to the ask that names it, unless this document is gone. */
  function answer(requestId: string, outcome: ContextLimitWriteResult): void {
    if (closed) return;

    deps.post({ kind: CONTEXT_LIMIT_RESULT_KIND, requestId, outcome });
  }

  /**
   * Whether the binding that asked is still the binding this document shows.
   *
   * Read at the moment of the answer rather than remembered: the feed can resolve
   * another pair while the engine call is in flight, and that answer is not this
   * pane's. The activation half is skipped for a link that has no fence (a test
   * host, or the legacy single-home build), where the pair is the whole binding.
   *
   * @param target the pair captured when the request arrived
   * @param activation the activation captured with it, or `null` for no fence
   * @returns whether both halves are unchanged
   */
  function stillCurrent(target: ConversationTarget, activation: DraftActivation | null): boolean {
    const now = deps.target();

    if (
      now === null ||
      now.agentId !== target.agentId ||
      now.conversationId !== target.conversationId
    ) {
      return false;
    }

    if (deps.activation === undefined) return true;

    const current = deps.activation();

    return (
      current !== null &&
      activation !== null &&
      current.home === activation.home &&
      current.generation === activation.generation
    );
  }

  return {
    receive(raw: unknown): void {
      if (closed) return;

      const request = readContextLimitRequest(raw);

      // Another family's message, or a request with no usable name or window:
      // there is no ask to answer and nothing to guess at.
      if (request === null) return;

      const target = deps.target();
      const activation = deps.activation?.() ?? null;

      if (target === null) {
        answer(request.requestId, { kind: "refused", reason: NO_BINDING });

        return;
      }

      if (deps.activation !== undefined && activation === null) {
        answer(request.requestId, { kind: "refused", reason: NO_CONNECTION });

        return;
      }

      // The page's belief and the host's binding are two statements of one fact.
      // A disagreement is the page having lost the binding, and writing the
      // host's pair would change a conversation nobody is looking at.
      if (request.conversationId !== target.conversationId) {
        log("PANEL_CONTEXT_LIMIT_SCOPE_MISMATCH", {
          agentId: target.agentId,
          conversationId: target.conversationId,
        });
        answer(request.requestId, { kind: "refused", reason: OTHER_CONVERSATION });

        return;
      }

      void writeConversationContextWindow(deps.invoke, target, request.tokens, {
        stillCurrent: () => stillCurrent(target, activation),
      }).then(
        (written) => {
          if (!stillCurrent(target, activation)) {
            answer(request.requestId, { kind: "refused", reason: BINDING_LOST });

            return;
          }

          answer(
            request.requestId,
            written.ok ? { kind: "applied" } : { kind: "refused", reason: written.reason },
          );
        },
        (thrown: unknown) => {
          // The shared write answers its own failures as values; a rejection here
          // would be a bug above it, and the page still owes its ask an answer.
          answer(request.requestId, {
            kind: "refused",
            reason:
              thrown instanceof Error && thrown.message !== "" ? thrown.message : BINDING_LOST,
          });
        },
      );
    },

    dispose(): void {
      closed = true;
    },
  };
}
