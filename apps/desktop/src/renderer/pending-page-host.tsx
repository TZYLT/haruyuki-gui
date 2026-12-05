/**
 * The desktop half of the two pages this build declares before it can fill them.
 *
 * Why a desktop module at all
 *   A page never names its container: the shared definitions carry no zone, so the
 *   dock supplies the placement. The frame's sample table answers for the shared
 *   samples only, and it lives in the UI package where the panel host reads it
 *   too. A tab that belongs in the desktop's main area therefore states its own
 *   placement here, the same way the conversation and context hosts do.
 *
 * Why the main area, at the frame's own floor
 *   The statement is a whole page rather than a rail: a side column would show the
 *   sentence at a width it was not written for. `480` is the frame's main-area
 *   minimum, so the page cannot be laid out narrower than the area it is meant
 *   for; no second floor is invented for it.
 *
 * The body itself is the shared one. This shell has nothing to add to a statement
 * about what the build cannot do yet, and a desktop wrapper around it would only
 * be a second place that promise could change.
 */

import { schedulePage, searchPage, type DockPageDefinition } from "@haruyuki/ui";

/** The search page, placed in the main area. */
export const desktopSearchPage: DockPageDefinition = {
  ...searchPage,
  zone: "main",
  minWidth: 480,
};

/** The schedule page, placed the same way for the same reason. */
export const desktopSchedulePage: DockPageDefinition = {
  ...schedulePage,
  zone: "main",
  minWidth: 480,
};
