/**
 * The pane claim one search presents, and the two readings of it the route owns.
 *
 * ## What a claim is, and why the route never trusts the payload
 *
 * The renderer can send any object on any channel, and every tab of one window
 * arrives over the same `event.sender`, so a request that named its own agent
 * and conversation could search another pane's scope. The claim is the way back:
 * the page presents the opaque token its own bind issued, and this module
 * re-resolves that token through the process's claim registry under the sender
 * key the event carries. The pair the search runs under is therefore the pair
 * the ledger verified, never one the page stated.
 *
 * ## Why two readings, before and after
 *
 * A search can outlive the claim that asked for it: the pane re-binds, the
 * renderer reloads, the reader switches conversation. `verifyClaim` answers which
 * pair this request was issued for; `claimMoved` re-reads the same facts after
 * the engine answered, so a late reading can never be painted onto the
 * conversation now on screen. Both treat a throwing registry or ledger as a
 * refusal: an unverifiable claim is not a permissive one.
 *
 * The module is deliberately free of Electron, of the command layer and of the
 * search action: it is the attribution rule two shells can share, and a test can
 * drive it over a fake sender without a window.
 */

/** Longest agent id, conversation id or claim token this family accepts. */
export const MAX_CLAIM_ID_CHARS = 512;

/** The claim a pane presents: the token and the pair it was issued for. */
export interface MessageSearchClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** The sender identity and document generation, read from the sender itself. */
export interface MessageSearchSenderLedger {
  keyOf(sender: unknown): string | null;
  generationOf(sender: unknown): number;
}

/** The one pane-claim lookup this family needs. */
export interface MessageSearchClaimRegistry {
  resolve(
    senderKey: string,
    generation: number,
    token: string,
  ): { readonly agentId: string; readonly conversationId: string } | null;
}

/** The two ports one claim is read through. */
export interface MessageSearchClaimPorts {
  readonly bindings: MessageSearchClaimRegistry;
  readonly ledger: MessageSearchSenderLedger;
}

/** The verified pane pair a route answers for. */
export interface MessageSearchClaimBinding {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The sentences a route draws when it refuses a claim. */
export const NOT_CLAIMED_TEXT = "the search presents no current pane claim";
export const CLAIM_MISMATCH_TEXT = "the claim does not name the conversation it was issued for";

/** What one presented claim verified to. */
export type ClaimVerdict =
  | { readonly kind: "verified"; readonly binding: MessageSearchClaimBinding }
  | { readonly kind: "not-claimed" }
  | { readonly kind: "mismatch" };

/**
 * @param value any value @returns whether it is a plain record
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A non-blank, length-bounded string, or `null`.
 *
 * The value is returned as sent: trimming an id or a query here would change
 * what the caller asked for. Whitespace-only counts as absent.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
export function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/**
 * Read the claim a request presents.
 *
 * All three members are required: a token without its pair is not a claim, and
 * the pair is what the resolved binding is compared against.
 *
 * @param value the request's `claim` field
 * @returns the claim, or `null`
 */
export function readClaim(value: unknown): MessageSearchClaim | null {
  if (!isRecord(value)) return null;

  const token = textOf(value["token"], MAX_CLAIM_ID_CHARS);
  const agentId = textOf(value["agentId"], MAX_CLAIM_ID_CHARS);
  const conversationId = textOf(value["conversationId"], MAX_CLAIM_ID_CHARS);

  if (token === null || agentId === null || conversationId === null) return null;

  return { token, agentId, conversationId };
}

/**
 * Re-resolve one presented claim.
 *
 * The sender is read from the event, never from the payload: a renderer that
 * could name its own sender key could present another window's claims. A claim
 * that does not resolve is `not-claimed` (the pane must bind again); one that
 * resolves to another pair is `mismatch` (the reader may have switched panes).
 * A registry or ledger that throws is treated as a refusal here.
 *
 * @param ports the ledger and registry
 * @param sender the event's sender, as delivered
 * @param claim the claim the page presented
 * @returns what the claim verified to
 */
export function verifyClaim(
  ports: MessageSearchClaimPorts,
  sender: unknown,
  claim: MessageSearchClaim,
): ClaimVerdict {
  try {
    const senderKey = ports.ledger.keyOf(sender);

    if (senderKey === null) return { kind: "not-claimed" };

    const binding = ports.bindings.resolve(
      senderKey,
      ports.ledger.generationOf(sender),
      claim.token,
    );

    if (binding === null) return { kind: "not-claimed" };

    if (binding.agentId !== claim.agentId || binding.conversationId !== claim.conversationId) {
      return { kind: "mismatch" };
    }

    return {
      kind: "verified",
      binding: { agentId: binding.agentId, conversationId: binding.conversationId },
    };
  } catch {
    return { kind: "not-claimed" };
  }
}

/**
 * Whether the claim that asked for a search has moved since it was verified.
 *
 * Re-read through the ledger's current generation, so a reload or an engine
 * handover (which revokes every claim) counts as a move without the route
 * tracking either fact itself.
 *
 * @param ports the ledger and registry
 * @param sender the event's sender
 * @param claim the presented claim
 * @param binding the pair the claim verified to before the send
 * @returns `true` when the answer must not be delivered to the current pane
 */
export function claimMoved(
  ports: MessageSearchClaimPorts,
  sender: unknown,
  claim: MessageSearchClaim,
  binding: MessageSearchClaimBinding,
): boolean {
  try {
    const senderKey = ports.ledger.keyOf(sender);

    if (senderKey === null) return true;

    const current = ports.bindings.resolve(
      senderKey,
      ports.ledger.generationOf(sender),
      claim.token,
    );

    return (
      current === null ||
      current.agentId !== binding.agentId ||
      current.conversationId !== binding.conversationId
    );
  } catch {
    return true;
  }
}
