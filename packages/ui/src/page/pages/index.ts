/**
 * The sample pages and the one call that registers them.
 *
 * The samples prove the shared contract end to end: two pages that must not be
 * open twice, one that may be, and one that only renders. A sample declares
 * `PageDefinition` and nothing else, so the host's placement table -- not the
 * page -- decides whether a sample is a rail, the main area or something else.
 *
 * `registerSamplePages` exists so a host bootstrap or a test does not have to
 * know which files to import, and so the set the default layout names and the
 * set this module registers cannot drift apart.
 */

import type { PageRegistry } from "../types.js";

import { conversationPage } from "./conversation.js";
import { navPage } from "./nav.js";
import { patternsPage } from "./patterns.js";
import { treePage } from "./tree.js";

/**
 * The samples, in registration order.
 *
 * Left rail, main, right rail -- the order is the reading order a dock host
 * places them in, so a page picker that lists this array without grouping still
 * reads sensibly. The gallery sits next to the conversation because both are
 * main-area pages, and a picker that lists registration order shows them
 * together.
 */
export const SAMPLE_PAGES = [navPage, conversationPage, patternsPage, treePage] as const;

/**
 * Register every sample page.
 *
 * Throws if a sample is already registered: that means two bootstraps ran, and
 * silently ignoring it would hide a double mount behind a correct-looking layout.
 * A host that cannot satisfy a sample's declared requirement may skip it; the
 * registry decides that, not this function.
 *
 * @param registry the registry the host will read
 */
export function registerSamplePages(registry: PageRegistry): void {
  for (const page of SAMPLE_PAGES) {
    registry.register(page);
  }
}

export { conversationPage } from "./conversation.js";
export { navPage } from "./nav.js";
export { patternsPage } from "./patterns.js";
export { schedulePage, searchPage } from "./pending-pages.js";
export { treePage } from "./tree.js";
