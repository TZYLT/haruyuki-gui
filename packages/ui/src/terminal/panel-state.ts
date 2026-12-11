/**
 * The panel's state seam: the shape a panel starts in, and the hook that owns
 * one instance of the phase machine.
 *
 * Why this is its own module
 *   `panel.tsx` is the rendering and wiring; this is the only piece of React state
 *   the panel keeps. It is exported because a host that already received frames for
 *   a session has to hand the panel a state to start from, and a test needs the same
 *   seam without a bridge.
 */

import { useCallback, useState } from "react";

import { FONT_MAX, FONT_MIN } from "./toolbar.js";
import { reducePhase } from "./state.js";
import type { TerminalPanelState, TerminalSignal } from "./state.js";

/** Default text size, matching the terminal host's own default. */
const DEFAULT_FONT_SIZE = 13;

/** The panel state before anything has happened. */
export function initialPanelState(
  terminalId: string,
  cwd: string | undefined,
  fontSize: number = DEFAULT_FONT_SIZE,
): TerminalPanelState {
  return {
    phase: "idle",
    terminalId,
    pid: null,
    exitCode: null,
    failureDetail: null,
    cwd: cwd ?? null,
    fontSize,
    searchVisible: false,
  };
}

/**
 * The panel's state machine, as a hook.
 *
 * Exported so a host can feed engine frames in from outside and a test can feed
 * them in without a bridge. The panel below owns one instance.
 *
 * @param initial the state to start from
 * @returns the current state and a dispatcher for signals
 */
export function useTerminalPanelState(initial: TerminalPanelState): {
  readonly state: TerminalPanelState;
  readonly dispatch: (signal: TerminalSignal) => void;
  readonly setFontSize: (next: number) => void;
} {
  const [state, setState] = useState(initial);

  const dispatch = useCallback((signal: TerminalSignal) => {
    // Every phase change goes through the pure reducer, including the ones it
    // decides to ignore -- that is what makes "and ignores the rest" testable.
    setState((previous) => reducePhase(previous, signal));
  }, []);

  const setFontSize = useCallback((next: number) => {
    // A view setting, not a session fact, so it does not go through the reducer:
    // the reducer's job is to say what a frame means, and no frame carries this.
    setState((previous) => ({
      ...previous,
      fontSize: Math.min(FONT_MAX, Math.max(FONT_MIN, next)),
    }));
  }, []);

  return { state, dispatch, setFontSize };
}
