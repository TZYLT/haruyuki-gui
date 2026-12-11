/**
 * The pages `haruyuki.openPage` offers.
 *
 * Why this table exists outside the page registry
 *   The registry that mounts a page holds a React component, and it lives in the
 *   webview bundle. The command palette and the editor tab titles live in the
 *   extension host, which is the one bundle that must not import React. Both
 *   sides still have to agree on which pages this build can draw, so the
 *   agreement is this table: an id and the catalogue key its title comes from,
 *   and nothing renderable. The command's own identifier is in `./channels.js`,
 *   like every other identifier this shell declares to VS Code.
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
 * The domain pages this build declares.
 *
 * They are declared here rather than left out because the picker, the sidebar and
 * the page command have to agree that the ids are openable: each draws the shared
 * body for its feature, mounted with the explicit failure its transport will
 * replace, so a reader gets the catalogue's own "not wired in this build"
 * sentence instead of a blank box. Declaring an id whose body the registry does
 * not mount is the mistake the registry test next door catches, so the body and
 * the declaration ship together.
 */
export const SEARCH_PAGE_DECLARATION = {
  id: "search",
  titleKey: "page.search.title",
} as const satisfies PanelPageDeclaration;

/** The schedule page, declared the same way for the same reason. */
export const SCHEDULE_PAGE_DECLARATION = {
  id: "schedule",
  titleKey: "page.schedule.title",
} as const satisfies PanelPageDeclaration;

/** The memory page, declared the same way for the same reason. */
export const MEMORY_PAGE_DECLARATION = {
  id: "memory",
  titleKey: "page.memory.title",
} as const satisfies PanelPageDeclaration;

/** The topics page, declared the same way for the same reason. */
export const TOPICS_PAGE_DECLARATION = {
  id: "topics",
  titleKey: "page.topic.title",
} as const satisfies PanelPageDeclaration;

/** The dream page, declared the same way for the same reason. */
export const DREAM_PAGE_DECLARATION = {
  id: "dream",
  titleKey: "page.dream.title",
} as const satisfies PanelPageDeclaration;

/**
 * The concurrent-work page: one conversation's queue and its delegated runs.
 *
 * The title key is the shared definition's own, not a second spelling: the
 * catalogue names this page under the workspace sidebar's group, and the
 * registry compares this declaration with the definition it registers.
 */
export const CONCURRENCY_PAGE_DECLARATION = {
  id: "concurrency",
  titleKey: "page.workspace.sidebar.concurrency",
} as const satisfies PanelPageDeclaration;

/**
 * Every page the registry registers unconditionally, in the order a picker lists.
 *
 * The conversation comes first because it is the page the panel exists for; the
 * gallery is a reference sheet; the context page is a reading of one
 * conversation. Registration order and picker order are the same list on
 * purpose: one table, read by both sides. The domain pages follow, because their
 * statement is about the build rather than about a conversation.
 */
export const PANEL_PAGE_DECLARATIONS = Object.freeze([
  { id: "conversation", titleKey: "page.conversation.title" },
  { id: "patterns", titleKey: "page.patterns.title" },
  CONTEXT_PAGE_DECLARATION,
  SEARCH_PAGE_DECLARATION,
  SCHEDULE_PAGE_DECLARATION,
  MEMORY_PAGE_DECLARATION,
  TOPICS_PAGE_DECLARATION,
  DREAM_PAGE_DECLARATION,
  CONCURRENCY_PAGE_DECLARATION,
] as const satisfies readonly PanelPageDeclaration[]);

/** One page id this table offers. */
export type PanelPageId = (typeof PANEL_PAGE_DECLARATIONS)[number]["id"];

/**
 * Look one page up in the offered list.
 *
 * The single reading of {@link PANEL_PAGE_DECLARATIONS}, because two callers
 * check an id they did not write: the page command takes one from the palette or
 * a sidebar row, and a document's page request takes one from a message. Two
 * lookups would be two answers to "is this page one we can draw", and the second
 * would be the one that offered a tab with nothing behind it.
 *
 * @param value whatever named a page: a command argument or a message field
 * @returns the declaration it names, or `undefined` when it names no offered page
 */
export function declarationOf(value: unknown): PanelPageDeclaration | undefined {
  if (typeof value !== "string") return undefined;

  return PANEL_PAGE_DECLARATIONS.find((page) => page.id === value);
}
