/**
 * The window's action for opening the hidden-record panel from a command line.
 *
 * Why this is a window-level value rather than a page transport
 *   The settings page is a sibling of the conversation, and only the frame owns
 *   navigation: a page can ask the host's `openPage`, but the section's `run` is
 *   not the page — it is a transport the page calls, built before the frame's own
 *   context is reachable from it. The action is therefore registered here by the
 *   boundary that does have the frame host, and read by the section when the
 *   command is pressed, exactly as the agent commands read their own registered
 *   switch.
 *
 * Why the answer is the frame's own
 *   An action that only reported "I asked" would let a receipt claim a page that
 *   never opened. The registered action answers whether the frame now shows the
 *   records route, so the receipt reports that answer instead of assuming one.
 *
 * Why a missing registration is a real state
 *   A window outside its composition root — a test harness, an embedder — has no
 *   frame to navigate. The read then answers `null` and the section refuses with a
 *   sentence rather than inventing a navigation it does not have.
 */

/** One registered navigation: whether the frame now shows the records route. */
export type MaintenanceRecordsNavigation = () => boolean;

/** The registered action, or `null` when this window offers none. */
let registered: MaintenanceRecordsNavigation | null = null;

/**
 * Register the window's navigation for as long as the calling boundary is
 * mounted.
 *
 * @param navigation the window's action, or `null` when it has none
 * @returns a disposer that removes this registration
 */
export function registerMaintenanceRecordsNavigation(
  navigation: MaintenanceRecordsNavigation | null,
): () => void {
  registered = navigation;

  return () => {
    if (registered === navigation) registered = null;
  };
}

/**
 * Read the window's navigation.
 *
 * @returns the registered action, or `null` when this window offers none
 */
export function readMaintenanceRecordsNavigation(): MaintenanceRecordsNavigation | null {
  return registered;
}
