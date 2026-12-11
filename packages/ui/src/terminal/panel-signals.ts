/**
 * The panel's half of the frame feed: which delivered signals are this panel's,
 * and the effect that installs the receiver.
 *
 * Why the filter is here and not in the reducer
 *   The reducer compares the terminal id as well, because a host may dispatch into
 *   it directly. But the drop is a property of *this* subscription: one feed
 *   delivers every open terminal's frames to every panel, and a panel that passed
 *   a sibling's frame on would make the reducer responsible for a routing decision
 *   it can only answer by ignoring. Doing both means neither a second dispatch
 *   path nor a future feed can reintroduce the cross-talk.
 *
 * Pure apart from the React effect: no DOM, no terminal, no clock.
 */

import { useEffect } from "react";

import type { TerminalSignal } from "./state.js";

/**
 * Whether a signal names the terminal it is about.
 *
 * Only the two frame signals do; a local intent (`spawn-requested`, a refusal)
 * belongs to the panel that dispatched it and has no id to compare. Spelled as a
 * type guard so the comparison reads as `signal.terminalId` rather than a cast.
 *
 * @param signal a signal arriving from the feed
 * @returns true when the signal carries a terminal id
 */
export function namesTerminal(
  signal: TerminalSignal,
): signal is Extract<TerminalSignal, { readonly terminalId: string }> {
  return signal.kind === "spawned" || signal.kind === "exited";
}

/** What the subscription hook needs from the panel. */
export interface TerminalFeedSubscriptionOptions {
  /** The host's subscription, when the host has a feed to offer. */
  readonly subscribe?: ((receive: (signal: TerminalSignal) => void) => () => void) | undefined;

  /** The session this panel owns. */
  readonly terminalId: string;

  /** The panel's own dispatch: every signal it owns is reduced, and nothing else. */
  readonly dispatch: (signal: TerminalSignal) => void;
}

/**
 * Subscribe to the feed and hand the reducer only this terminal's signals.
 *
 * @param options the subscription, the panel's id, and its dispatch
 */
export function useTerminalFeedSubscription(options: TerminalFeedSubscriptionOptions): void {
  const { subscribe, terminalId, dispatch } = options;

  useEffect(() => {
    if (subscribe === undefined) return;

    return subscribe((signal) => {
      if (namesTerminal(signal) && signal.terminalId !== terminalId) return;

      dispatch(signal);
    });
  }, [dispatch, subscribe, terminalId]);
}
