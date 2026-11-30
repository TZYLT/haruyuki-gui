/**
 * One conversation's pending-prefix report, as it crosses the bridge.
 *
 * Why its own route
 *   The report is a question about one conversation's frozen prefix, and the
 *   answer's shape says more than the report itself: an engine that cannot hold a
 *   frozen prefix refuses, and a reader that turned that refusal into an empty
 *   list would tell the reader there is nothing to apply when nobody looked. The
 *   route exists so the main process is the one that hears the refusal and
 *   answers in the same shape the page classifies -- a page that had to guess
 *   from an empty list whether the engine answered or failed could not keep the
 *   two apart.
 *
 * Why the pair is required
 *   The report mixes the conversation's frozen snapshot with the owning agent's
 *   memory repository, so the main process needs both ids; it has them from the
 *   pane's binding, which is where "which conversation is this page showing" is
 *   decided. Neither id has a defensible default here.
 *
 * Why the reply is not the engine's whole report
 *   The engine answers nine top-level fields, down to a full memory diff on
 *   request. This page draws none of them yet -- the sentence waits on catalogue
 *   keys -- and a payload wider than what is read is a second shape to keep in
 *   step. The three flags below are the ones that decide between "changes are
 *   waiting", "the engine says none are" and "nobody could answer".
 */

/**
 * The channel the renderer asks on.
 *
 * Declared here rather than in `conversation.ts` because this is a route of its
 * own: nothing else on the conversation channels answers a question about the
 * frozen prefix, and a name added to the conversation table would group it with
 * the routes it deliberately does not share a handler with.
 */
export const CONTEXT_PENDING_CHANNEL = "bridge:control.context.pending";

/** What the renderer asks for: the report of one conversation. */
export interface ContextPendingRequest {
  /** The engine's conversation id the page is showing. */
  readonly conversationId: string;
  /** The engine's id for the agent that owns it. */
  readonly agentId: string;
}

/**
 * The part of the engine's report this shell carries.
 *
 * Four flags and the tool name lists, because "empty" means more than one thing
 * in this report:
 *
 * - `hasSnapshot: false` is a conversation with no frozen prefix yet, not a clean
 *   one: there is nothing registered to compare against.
 * - `memoryReachable: false` is the report's own admission that the memory half
 *   could not be read, so the delta is unknown rather than empty. It is absent
 *   when memfs is off, which is a third state and not "matched".
 * - `dirty` is the uncommitted memory working tree, which is deliberately not
 *   part of `hasPending`.
 * - `tools` names travel because a changed declaration can keep every name; a
 *   reader with only `changed` would draw an empty pair as "nothing changed".
 */
export interface ContextPendingFacts {
  /** Whether the conversation has a frozen prefix to compare against at all. */
  readonly hasSnapshot: boolean;
  /** Whether a registered change is waiting to be applied. */
  readonly hasPending: boolean;
  /** Whether the memory delta could be read; `false` means unknown, not empty. */
  readonly memoryReachable?: boolean;
  /** Uncommitted memory working-tree changes; never counted in `hasPending`. */
  readonly dirty: boolean;
  /** The tool-declaration half, names included. */
  readonly tools: {
    /** Whether the live declaration set differs from the frozen one. */
    readonly changed: boolean;
    /** Names only in the live set. */
    readonly added: readonly string[];
    /** Names only in the frozen set. */
    readonly removed: readonly string[];
  };
}

/**
 * What the main process answers.
 *
 * The three arms mirror the page's own `ContextPendingAnswer`, deliberately: the
 * renderer forwards this unread, and the one place that decides what an empty
 * answer means stays the page. `refused` is the engine answering `success: false`;
 * `no-answer` is a question nobody answered -- a timeout, a dropped frame, an
 * accepted reply with no report, or a call that threw.
 */
export type ContextPendingReply =
  | { readonly kind: "refused"; readonly reason: string; readonly unsupported: boolean }
  | { readonly kind: "no-answer"; readonly reason: string }
  | { readonly kind: "report"; readonly report: ContextPendingFacts };
