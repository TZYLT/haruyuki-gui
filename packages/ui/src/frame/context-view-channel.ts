/**
 * The context reading a conversation page draws in its title band, and the two
 * rules about handing it over.
 *
 * Why the reading is a host seam rather than something the page finds
 *   A page cannot ask the engine anything: it has no channel, no store and no
 *   conversation scope. `view.context` is answered per conversation, and the
 *   conversation a page is showing is the shell's fact, not the page's -- a page
 *   that rebuilt the reading from the blocks it happens to hold, or from the
 *   model's advertised window, would report a figure that could disagree with
 *   the engine's. So the shell reads the pushed answer and hands the reading
 *   over, and a page that is handed nothing draws nothing.
 *
 * Why "no reading yet" is not an empty reading
 *   The context page tells five states apart -- no answer yet, the engine saying
 *   nothing was reported, an unreadable answer, a failure code, and a real
 *   reading -- and only the last one is a chip. The shell narrows its store to
 *   that one state here: an unknown or empty answer travels as `null`, which is
 *   the same shape as a shell that has no reading at all, because both draw no
 *   chip. A zeroed view would instead claim the engine measured this
 *   conversation and found nothing in it.
 *
 * Why a second context rather than a field on the queue-count seam
 *   The two answers come from different selectors, are scoped differently (one
 *   conversation's queue, one conversation's pressure), change independently,
 *   and are read by different subtrees. Folding them into one store would make
 *   every queued-count change re-render the title band and every context change
 *   re-render the line -- two answers to two questions, sharing a render for no
 *   reason. The chip's figure and the context page's figure still come from one
 *   reading, because both shells narrow the same `view.context` store here.
 *
 * Nothing here reads a clock, a socket or a host API; every function is pure and
 * every type is structural, so both shells can share them from this file.
 */

import { createContext, createElement, useContext, type ReactElement, type ReactNode } from "react";

import type { ContextPageView } from "../page/context/contract.js";

/**
 * What a shell supplies so its page host can build the page's `contextView`
 * prop.
 *
 * The two read methods are stable for the lifetime of the store: the page host
 * subscribes with them through `useSyncExternalStore`, so a method that changed
 * identity on every render would re-subscribe on every render.
 */
export interface FrameContextViewChannel {
  /** The reading right now, or `null` while there is none to draw. */
  get(): ContextPageView | null;
  /** Called after each change; returns the unsubscribe handle. */
  subscribe(listener: () => void): () => void;
}

/** Nothing to draw: no subscription yet, or an answer that is not a reading. */
export const NO_CONTEXT_VIEW: ContextPageView | null = null;

/** A subscribe function for a frame host that has no context reading. */
export const NO_CONTEXT_VIEW_SUBSCRIPTION = (): (() => void) => () => undefined;

const CONTEXT = createContext<FrameContextViewChannel | null>(null);

/**
 * Provide the context reading to one frame tree.
 *
 * A context rather than props threaded through `AppFrame`: the reading changes
 * while the frame is mounted, and the shell that owns the subscription is above
 * the frame. Threading it would make the layout document and a reading share a
 * render, which is the coupling the queue count and the approval seam already
 * avoid.
 *
 * @param props the seam, and the subtree that reads it
 * @returns the provider element
 */
export function FrameContextViewProvider({
  value,
  children,
}: {
  readonly value: FrameContextViewChannel;
  readonly children: ReactNode;
}): ReactElement {
  return createElement(CONTEXT.Provider, { value }, children);
}

/**
 * Read the context-view seam, or `null` when this tree has none.
 *
 * `null` rather than a throw: a frame mounted in a test, in the gallery, or in a
 * shell that has not wired the reading yet draws no chip, which is the same
 * state as a shell with nothing reported. A throw would make the absence of the
 * seam a crash in the one place that is supposed to degrade quietly.
 *
 * @returns the seam, when this tree was given one
 */
export function useFrameContextView(): FrameContextViewChannel | null {
  return useContext(CONTEXT);
}
