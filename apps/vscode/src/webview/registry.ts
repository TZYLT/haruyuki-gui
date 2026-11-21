/**
 * The pages this panel can draw.
 *
 * The panel shows one page at a time, and the editor is the dock, so the set here
 * is not "every page a layout document might name" but "the pages this webview
 * has a body for". Two entries, and both are the shared page layer's own
 * definitions: the panel contributes the host, never a second copy of a page.
 *
 * Why the registry is built once per module instance
 *
 *   `register` throws on a duplicate id, which is the right rule for the layer:
 *   two bootstraps in one registry means the panel mounted twice, and swallowing
 *   it would leave a broken mount looking correct. This module therefore owns the
 *   call site rather than the rule -- it builds the registry on the first request
 *   and hands the same one out afterwards, so a hot reload that re-runs a module
 *   asking for it cannot register a second time.
 *
 * Why only these two pages
 *
 *   A page is registered when this shell can name a body for it. The navigation
 *   rail, the file tree, the memory browser, the viewer and the settings pages
 *   are declared in the shared catalogue but have no body here yet; registering
 *   one would put an id in the panel's picker that draws nothing. Registering a
 *   page is therefore a statement about this build, not about the catalogue.
 *
 * Module scope is the right lifetime because a webview document is one panel
 * session: a reload gets a fresh module instance and a fresh registry, which is
 * the rule the panel's transport follows too. Nothing here outlives the panel.
 */

import {
  conversationPage,
  createPageRegistry,
  patternsPage,
  type PageDefinition,
  type PageRegistry,
} from "@haruyuki/ui";

/** Built on the first request; `null` until then so a failure is not cached. */
let registry: PageRegistry | null = null;

/**
 * The registry every consumer in this webview shares.
 *
 * @returns the panel's registry, with its pages registered
 */
export function createRegistry(): PageRegistry {
  if (registry !== null) return registry;

  const next = createPageRegistry();

  for (const page of PANEL_PAGES) {
    next.register(page);
  }

  registry = next;

  return registry;
}

/**
 * The pages this build draws, in the order a picker should list them.
 *
 * Registration order is the reading order the registry preserves, so the
 * conversation -- the page a user comes for -- comes first and the gallery,
 * which is a reference sheet, after it.
 */
export const PANEL_PAGES: readonly PageDefinition[] = [conversationPage, patternsPage];
