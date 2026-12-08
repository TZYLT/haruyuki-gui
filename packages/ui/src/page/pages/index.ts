/**
 * The sample pages, the domain pages, and the one call that registers samples.
 *
 * The samples prove the shared contract end to end: two pages that must not be
 * open twice, one that may be, and one that only renders. A sample declares
 * `PageDefinition` and nothing else, so the host's placement table -- not the
 * page -- decides whether a sample is a rail, the main area or something else.
 *
 * The domain pages are the real bodies for search, schedule, memory, topics and
 * dream. They declare no placement either; what makes them different from the
 * samples is only that a host registers them, and that their ports are bound to
 * the explicit not-wired failure in `domain-pages.tsx` until a transport exists.
 *
 * `registerSamplePages` exists so a host bootstrap or a test does not have to
 * know which files to import, and so the set the default layout names and the
 * set this module registers cannot drift apart. The domain pages are exported
 * one by one rather than through a second registrar: a shell owns which of them
 * it can place, and a registrar here would register pages whose host has not
 * decided anything about them.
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
export { useDreamTranslator, useTopicTranslator } from "./domain-copy.js";
export { dreamPage, memoryPage, schedulePage, searchPage, topicsPage } from "./domain-pages.js";
export { navPage } from "./nav.js";
export { patternsPage } from "./patterns.js";
export { treePage } from "./tree.js";
