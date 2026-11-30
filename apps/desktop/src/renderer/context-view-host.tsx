/**
 * The context-reading seam, mounted where the conversation on screen is known.
 *
 * Why a boundary rather than a value threaded from the shell
 *   The reading is scoped by conversation, and the conversation is only known
 *   once the page's own params and the runtime have been resolved: the pair
 *   arrives on the status channel after the shell has already rendered. A
 *   boundary that reads the same store the page reads means one component
 *   re-renders when the reading settles instead of the whole route, and the frame
 *   never sees the store at all.
 *
 * Why the subscription lives here and not in the store
 *   Which conversation is on screen is a fact about this page's tree, not about
 *   the bridge. The store holds and publishes a reading with no subscription at
 *   all (a test does exactly that), and this component is the one place that
 *   decides which conversation the reading is for.
 *
 * Why the store is passed in rather than built here
 *   The bridge writes into the store before any component exists: the first
 *   `session.view` can arrive while the page is still mounting. A store built in
 *   this component would be written into by nobody, and the frames would land on
 *   the boundary's module-scope instance and never reach the chip.
 *
 * Why only a real reading is handed over
 *   The store tells five states apart -- no answer yet, nothing reported, an
 *   unreadable answer, a failure code, and a reading -- and only the last one is
 *   a chip. The page's prop is `ContextPageView | null` rather than the store's
 *   own union, so the narrowing happens here: everything else travels as `null`,
 *   which the page draws as no chip, exactly as it draws a page with no host.
 */

import { useEffect, useMemo, type ReactElement, type ReactNode } from "react";

import { FrameContextViewProvider, type FrameContextViewChannel } from "@haruyuki/ui";

import type { ContextViewStore } from "./context-view.js";

/** Props of {@link ContextViewHost}. */
export interface ContextViewHostProps {
  /** This page's store; written into by the bridge, published here. */
  readonly store: ContextViewStore;
  /**
   * The conversation whose pressure the chip reports, or `null` before one is
   * known.
   *
   * `null` releases the subscription and forgets the reading: there is nothing
   * to scope a reading to, and a selector asked without a conversation id is
   * refused by the core as bad params.
   */
  readonly conversationId: string | null;
  /** The subtree that draws the chip. */
  readonly children: ReactNode;
}

/**
 * Provide the context reading of one conversation to the page below.
 *
 * @param props the store, the conversation and the subtree
 * @returns the provider element
 */
export function ContextViewHost({
  store,
  conversationId,
  children,
}: ContextViewHostProps): ReactElement {
  useEffect(() => {
    if (conversationId === null) {
      store.unwatch();

      return;
    }

    store.watch(conversationId);

    // Releasing on unmount stops the core from pushing frames at a tab that is
    // gone. A conversation change is the store's own business: `watch` cancels
    // the previous subscription, clears the reading and opens the new one.
    return () => {
      store.unwatch();
    };
  }, [conversationId, store]);

  const value = useMemo<FrameContextViewChannel>(
    () => ({
      get: () => {
        const reading = store.get();

        return reading.status === "ready" ? reading.view : null;
      },
      subscribe: (listener) => store.subscribe(listener),
    }),
    [store],
  );

  return <FrameContextViewProvider value={value}>{children}</FrameContextViewProvider>;
}
