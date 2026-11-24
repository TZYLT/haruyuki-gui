/**
 * The session facts a shell hands a conversation page, and the one hook both
 * shells read them through.
 *
 * Why this is a shared shape rather than two private ones
 *   The desktop window and the editor panel are handed the same three facts:
 *   the requests the engine is holding a turn for, how many turns it is holding,
 *   and the subagent runs attached to this conversation. Each shell grew its own
 *   wrapper around `useSyncExternalStore` over its own store, and each decided on
 *   its own how "the shell has not been answered yet" is spelled. That is one
 *   answer living in two places, and two copies of an answer drift: one shell
 *   broadens a sentinel, the other keeps the old one, and the same engine state
 *   renders as two different claims.
 *
 * What this module deliberately is not
 *   It wires neither shell. It names the shape the two will converge on, so the
 *   next change to either one has a single place to change. Nothing here reads a
 *   sockets, a bridge or a clock; the source is injected.
 *
 * `subagents` is re-used from the protocol rather than restated: the entity is
 * being extended, and a copy of its fields here would be a second definition that
 * silently stopped matching the first.
 */

import { useSyncExternalStore } from "react";

import type { ApprovalEntity, SubagentEntity } from "@haruyuki/protocol";

/**
 * An external store a page can read a pushed session view out of.
 *
 * The two methods are what `useSyncExternalStore` needs and nothing more. Both
 * must be stable for the lifetime of the store: React re-subscribes whenever
 * `subscribe` changes identity, and `getSnapshot` is called on every render, so
 * a method that changed per render would turn a subscription into a leak and a
 * read into an allocation.
 *
 * `getSnapshot` must also return the *same object* while nothing has changed.
 * React decides whether to re-render by comparing consecutive snapshots, so a
 * reader that builds a fresh object per call reports a change on every read. The
 * store owns object identity here, which is why this interface cannot ask for a
 * selector or a comparator: either would be a second opinion about identity.
 *
 * What a caller has to keep stable is these two functions, not the object that
 * carries them. `useSyncExternalStore` subscribes with `subscribe`'s identity, so
 * a caller may build `{ subscribe, getSnapshot }` inline on every render as long
 * as both methods come from one store; passing an inline arrow that closes over
 * the store re-subscribes on every render instead. A store object that outlives
 * the render -- which is what both shells own -- satisfies both readings.
 */
export interface SessionViewSource<S> {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => S;
}

/**
 * Read a pushed session view at the point of the render.
 *
 * Why a store and not React state set from a listener
 *   A frame can arrive between a render and its effect. A value copied into
 *   `useState` from a subscription callback loses exactly that frame; an
 *   external store is read while rendering, so the frame is either already in
 *   the snapshot or it wakes the listener afterwards.
 *
 * Why this hook is thin on purpose
 *   No caching, no equality comparison, no shape conversion. The store already
 *   owns object identity, and the page already re-renders from that identity, so
 *   a memo layer here would be a second answer to "did this change" -- and the
 *   two answers would disagree on the first frame the store considered news. A
 *   hook that filtered or rebuilt the snapshot would also hide the disagreement
 *   instead of surfacing it, because the page would then be drawn from a value
 *   no store ever produced.
 *
 * @param source the store to subscribe to and read; its two methods must be stable
 * @returns the source's current snapshot, unchanged
 */
export function useSessionView<S>(source: SessionViewSource<S>): S {
  return useSyncExternalStore(source.subscribe, source.getSnapshot);
}

/**
 * The facts a shell hands a conversation page.
 *
 * **A key that is absent is not zero and not empty.** The distinction is not
 * cosmetic, and it is not about what happens to be drawn today:
 *
 * - `queuedCount: 0` says the engine reported that it is holding no turns. An
 *   absent `queuedCount` says the shell has not been answered yet. Only the first
 *   is a fact about the engine; the second is a fact about the shell.
 * - `pendingApprovals: []` says the engine reported no waiting requests. An
 *   absent `pendingApprovals` says nothing was reported at all.
 * - `subagents: []` says this conversation has no subagent runs. An absent
 *   `subagents` says the shell does not know whether it has any.
 *
 * What the current page does with each of those, checked against the components
 * rather than assumed: `QueuedLine` draws nothing for `0`, `SubagentAnchor`
 * draws nothing for `[]`, and no approvals means no bars. So a shell that
 * collapsed "not known" into `0` or `[]` would look identical on screen *today*
 * -- which is exactly why the collapse is dangerous. It destroys the distinction
 * silently, and the first component that wants to tell "nothing is waiting" from
 * "I have not heard back" (a skeleton, a "checking" line, a retry) would find the
 * information already gone, with nothing in the code to show where it went.
 *
 * So a shell that has not yet received an answer **omits the key**. It does not
 * pass `0` or `[]` as a placeholder, and it does not pass the key holding
 * `undefined`: an omitted key is the only spelling that survives an `in` test and
 * an `Object.keys` walk unchanged, and both shells already build this bag by
 * spreading one key at a time only when the value is known.
 *
 * Every key is independently optional for the same reason. The three answers
 * arrive from different selectors, scoped differently, and change independently,
 * so a shell may know one of them and not the other two.
 */
export type SessionFacts = {
  /** The requests the engine is holding a turn for; absent means not known yet. */
  readonly pendingApprovals?: readonly ApprovalEntity[];
  /** How many turns the engine is holding; absent means not known yet. */
  readonly queuedCount?: number;
  /** The subagent runs attached to this conversation; absent means not known yet. */
  readonly subagents?: readonly SubagentEntity[];
};
