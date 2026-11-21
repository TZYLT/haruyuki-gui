/**
 * The frame's half of the page catalogue.
 *
 * The catalogue itself lives with the page contract, and this module forwards it
 * rather than repeating it: a copy here would let an id exist in the frame and
 * not in the page contract, and the two shells would disagree about what a page
 * is. What this module still owns is the question "what in a registry is outside
 * the catalogue?" -- that is a question about a *registry*, and the frame is the
 * layer that has one today.
 */

import { PAGE_IDS } from "../page/contract.js";

import type { PageRegistry } from "./types.js";

export { PAGE_IDS };

/** One page id. */
export type PageId = (typeof PAGE_IDS)[number];

/**
 * Page ids in a registry that are not part of the frozen catalogue.
 *
 * @param registry the page registry to inspect
 * @returns unknown ids, sorted; empty when the registry stays inside the catalogue
 */
export function unknownPageDefinitions(registry: PageRegistry): string[] {
  const known = new Set<string>(PAGE_IDS);

  return registry
    .list()
    .map((page) => page.id)
    .filter((id) => !known.has(id))
    .sort();
}
