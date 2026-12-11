/**
 * The reload receipt one document's link holds.
 *
 * ## Why this is its own module
 *
 * `./page-link.ts` assembles one document's channels in a fixed order and is at
 * its file-size ceiling. The reload receipt is a decision of its own: one attempt
 * per conversation across every document showing it, an answer owed to the ask
 * that lost, and a teardown that marks this document's own attempts unanswered
 * without touching a successor's. Stating that decision beside the channels it
 * happens to sit between is how the assembly grew to the ceiling.
 *
 * ## Why the decision happens before the command path
 *
 * One attempt per conversation, across every document showing it. Passing a
 * losing press on and refusing it afterwards would have already sent the
 * command -- which is the duplicate this exists to prevent. The binding is the
 * one the link's feed resolved, never the pair the message carries: a page
 * states what it believes it is showing, and the host replies on the binding it
 * can vouch for.
 *
 * ## Why there is no second check on the call id
 *
 * A repeated id cannot reach the command path. An attempt on the conversation is
 * in flight, `begin` answers `busy`, and the press is answered here before
 * anything is sent -- which is exactly the "never send it twice" rule. Adding an
 * id check would give one fact two refusals, and a reader debugging a refused
 * reload would have to find out which of the two said no.
 *
 * ## Why the attempt map is per link
 *
 * An attempt belongs to the document that started it: this map is what lets one
 * document's teardown mark its own attempt as unanswered without touching the
 * attempt a neighbour started. A host-wide map would let either document close
 * the other's command.
 */

import type { CommandReply, ConversationTarget } from "@haruyuki/core";

import { reloadStateOf, type PanelReloadSync } from "./reload-sync.js";

/** The sentence a press that lost the single-flight decision is answered with. */
export const RELOAD_BUSY_DETAIL = "a reload of this conversation is already running";

/**
 * What one inbound message settled to.
 *
 * `claimed` and `pass` both continue down the link's message path: only `busy`
 * is finished with here, because a press that lost must not reach the command
 * path. The distinction is kept because a test can observe which happened.
 */
export type ReloadClaim =
  | { readonly kind: "pass" }
  | { readonly kind: "claimed" }
  | { readonly kind: "busy"; readonly callId: string; readonly reply: CommandReply };

/** What one link's reload receipt needs from the link. */
export interface PageLinkReloadDeps {
  /** The window's shared reload state, when this build has one. */
  readonly reloadSync?: PanelReloadSync;
  /** The pair the link's feed resolved, or `null` before one. */
  readonly binding: () => ConversationTarget | null;
}

/** The handle the assembly keeps. */
export interface PageLinkReload {
  /**
   * Decide whether this document sends the reload it just asked for.
   *
   * @param raw the inbound message
   * @returns `busy` when the press is answered here, otherwise `pass`/`claimed`
   */
  claim(raw: unknown): ReloadClaim;
  /** Publish one reply's verdict to the shared receipt, when this link owes one. */
  settle(callId: string, reply: CommandReply): void;
  /** Mark this document's in-flight attempts unanswered. Idempotent. */
  failAll(): void;
}

/**
 * Build one link's reload receipt.
 *
 * @param deps the shared state and the binding it is claimed on
 * @returns the handle the assembly uses in `receive` and `dispose`
 */
export function createPageLinkReload(deps: PageLinkReloadDeps): PageLinkReload {
  const attempts = new Map<
    string,
    { readonly target: ConversationTarget; readonly token: string }
  >();

  return {
    claim(raw: unknown): ReloadClaim {
      const sync = deps.reloadSync;

      if (sync === undefined) return { kind: "pass" };
      if (typeof raw !== "object" || raw === null) return { kind: "pass" };

      const record = raw as Record<string, unknown>;

      if (record["kind"] !== "reload.invoke") return { kind: "pass" };

      const callId = record["callId"];

      // A message with no usable id is the command path's to refuse: it has its
      // own wording for a malformed intent, and answering one here would mean two
      // readers of the same message disagreeing about which ids are usable.
      if (typeof callId !== "string" || callId === "") return { kind: "pass" };

      const target = deps.binding();

      // No confirmed binding means no attempt: the command path refuses this on
      // its own, with the sentence that says the target could not be checked.
      if (target === null) return { kind: "pass" };

      const begun = sync.begin(target);

      if (begun.kind === "busy") {
        return {
          kind: "busy",
          callId,
          reply: { ok: false, code: "REJECTED", detail: RELOAD_BUSY_DETAIL },
        };
      }

      attempts.set(callId, { target, token: begun.token });

      return { kind: "claimed" };
    },

    settle(callId: string, reply: CommandReply): void {
      const attempt = attempts.get(callId);

      if (attempt === undefined) return;

      attempts.delete(callId);

      // The receipt is published to every document showing the binding before the
      // sender's own reply goes out, so a mirror cannot observe the reply first
      // and the receipt second.
      deps.reloadSync?.settle(attempt.target, attempt.token, reloadStateOf(reply));
    },

    failAll(): void {
      // This document's own in-flight attempts, and only those: it is the link
      // that carried them that is gone, so nothing will ever answer them. A
      // successor's attempt has a different token and is therefore untouched.
      for (const attempt of attempts.values()) {
        deps.reloadSync?.fail(attempt.target, attempt.token);
      }

      attempts.clear();
    },
  };
}
