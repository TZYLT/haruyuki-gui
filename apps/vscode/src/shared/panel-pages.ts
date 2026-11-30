/**
 * The pages `haruyuki.openPage` offers, and the command id that offers them.
 *
 * Why this table exists outside the page registry
 *   The registry that mounts a page holds a React component, and it lives in the
 *   webview bundle. The command palette and the editor tab titles live in the
 *   extension host, which is the one bundle that must not import React. Both
 *   sides still have to agree on which pages this build can draw, so the
 *   agreement is this table: an id and the catalogue key its title comes from,
 *   and nothing renderable.
 *
 * Why the declaration carries the title key
 *   The picker labels a row and the editor titles a tab from the same sentence,
 *   so one page cannot be named two ways in the two places. The key itself stays
 *   in the page catalogue; the registry compares it against the definition it
 *   registers, so a declaration that drifted fails a test instead of producing a
 *   tab whose name disagrees with its picker row.
 *
 * Why the settings page is not here
 *   It has a command of its own, and this build registers it only when it can
 *   mount the shared body. Listing it here as well would put two names for one
 *   tab in front of the reader. The entries below are the unconditional registry
 *   entries; adding one here without registering its body is caught by the same
 *   registry test.
 */

import type { MessageKey, PageId } from "@haruyuki/ui";

/**
 * Command that opens one page, or offers the page picker when it is given no id.
 *
 * The palette calls it with no argument, and a sidebar row calls it with its
 * page id, so "open a page" has one implementation and one list of pages.
 */
export const COMMAND_OPEN_PAGE = "haruyuki.openPage";

/**
 * One page the panel can draw and the picker may offer.
 *
 * The id is the frozen catalogue's, not a second spelling: a row here names a
 * page the shared layer already defines.
 */
export interface PanelPageDeclaration {
  /** The page id, as the catalogue and the registry spell it. */
  readonly id: PageId;
  /** The catalogue key the page's picker row and tab title are translated from. */
  readonly titleKey: MessageKey;
}

/**
 * The context and cost page, as the picker and the sidebar row both name it.
 *
 * Exported on its own because the sidebar contributes exactly this one entry and
 * reading it out of the list would make the tree depend on the list's order.
 */
export const CONTEXT_PAGE_DECLARATION = {
  id: "context",
  titleKey: "page.context.title",
} as const satisfies PanelPageDeclaration;

/**
 * Every page the registry registers unconditionally, in the order a picker lists.
 *
 * The conversation comes first because it is the page the panel exists for; the
 * gallery is a reference sheet; the context page is a reading of one
 * conversation. Registration order and picker order are the same list on
 * purpose: one table, read by both sides.
 */
export const PANEL_PAGE_DECLARATIONS = Object.freeze([
  { id: "conversation", titleKey: "page.conversation.title" },
  { id: "patterns", titleKey: "page.patterns.title" },
  CONTEXT_PAGE_DECLARATION,
] as const satisfies readonly PanelPageDeclaration[]);

/** One page id this table offers. */
export type PanelPageId = (typeof PANEL_PAGE_DECLARATIONS)[number]["id"];
