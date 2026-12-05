/**
 * The window's action for moving to one agent, for the agent commands.
 *
 * Why this is a window-level value rather than a page transport
 *   Loading a saved profile locates an agent; moving the window to it is the
 *   window's own navigation, because only the window holds both the switcher's
 *   selection and the frame layout that follows it. The page's transport host is
 *   built by a boundary the window does not pass props to, so the action is
 *   registered here and read by the pane's wiring when the command runs.
 *
 * Why the answer is the window's read-back
 *   An action that only reported "I moved" would let a receipt claim a switch
 *   that did not happen. The registered action returns whether the frame now
 *   shows the agent it was asked for, so the transport reports that answer
 *   instead of assuming one.
 *
 * Why a missing registration is a real state
 *   A window outside its composition root -- a test harness, an embedder -- has
 *   no navigation to offer. The read then answers `null`, and the transport
 *   makes no claim about switching rather than inventing a success.
 *
 * Why no subscription
 *   A command reads the action when it runs, not while a pane renders: the
 *   registration only has to be current at press time, so a plain value with a
 *   disposer is enough and no component needs to re-render when it moves.
 */

/** One registered switch: the agent id, and whether the frame now shows it. */
export type AgentCommandNavigation = (agentId: string) => boolean;

/** The registered action, or `null` when this window offers none. */
let registered: AgentCommandNavigation | null = null;

/**
 * Register the window's switch for as long as the calling window is mounted.
 *
 * The returned disposer removes only this registration: a window that unmounts
 * after another one registered must not clear the newer action.
 *
 * @param navigation the window's action, or `null` when it has none
 * @returns a disposer that removes this registration
 */
export function registerAgentCommandNavigation(
  navigation: AgentCommandNavigation | null,
): () => void {
  registered = navigation;

  return () => {
    if (registered === navigation) registered = null;
  };
}

/**
 * Read the window's switch.
 *
 * @returns the registered action, or `null` when this window offers none
 */
export function readAgentCommandNavigation(): AgentCommandNavigation | null {
  return registered;
}
