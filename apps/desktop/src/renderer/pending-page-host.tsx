/**
 * The desktop placement table for the shared domain pages.
 *
 * Why a desktop module at all
 *   A page never names its container: the shared definitions carry no zone, so the
 *   dock supplies the placement. The frame's sample table answers for the shared
 *   samples only, and it lives in the UI package where the panel host reads it
 *   too. A tab that belongs in the desktop's main area therefore states its own
 *   placement here, the same way the conversation and context hosts do.
 *
 * Why the main area, at the frame's own floor
 *   Each of these is a whole page rather than a rail: a side column would draw a
 *   result list, a schedule table or a file reader at a width it was not written
 *   for. `480` is the frame's main-area minimum, so the page cannot be laid out
 *   narrower than the area it is meant for; no second floor is invented for it.
 *
 * Why these bodies are the shared ones
 *   This shell has nothing to add to the page itself. The bodies arrive from the
 *   shared package already bound to the explicit not-wired ports this build can
 *   honour, and a desktop wrapper that replaced them would be a second place the
 *   promise could change. Placement is the only fact this file owns.
 *
 * The file name is historical: it used to hold the two placeholder pages. It now
 * holds the same placement rule for every domain page a host registers, so a new
 * page adds one entry here rather than a new host module.
 */

import {
  dreamPage,
  memoryPage,
  schedulePage,
  searchPage,
  topicsPage,
  type DockPageDefinition,
} from "@haruyuki/ui";

/** One shared domain page, placed in the desktop's main area. */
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

/** The memory page, placed the same way for the same reason. */
export const desktopMemoryPage: DockPageDefinition = {
  ...memoryPage,
  zone: "main",
  minWidth: 480,
};

/** The topics page, placed the same way for the same reason. */
export const desktopTopicsPage: DockPageDefinition = {
  ...topicsPage,
  zone: "main",
  minWidth: 480,
};

/** The dream page, placed the same way for the same reason. */
export const desktopDreamPage: DockPageDefinition = {
  ...dreamPage,
  zone: "main",
  minWidth: 480,
};

/**
 * Every domain page this shell places, in reading order.
 *
 * A list as well as the named exports, so the frame registry cannot register one
 * page twice or forget the newest one while a test can still name a single page.
 */
export const DESKTOP_DOMAIN_PAGES = [
  desktopSearchPage,
  desktopSchedulePage,
  desktopMemoryPage,
  desktopTopicsPage,
  desktopDreamPage,
] as const;
