/**
 * Public surface of the shared search page body.
 *
 * A shell that wires the search page imports the body, its prop and state
 * types, the injected translator contract and the stylesheet from here rather
 * than reaching into one file. The page registration, the catalogue entries and
 * the transport wiring belong to the host packages, and keeping this barrel out
 * of the shared page export list keeps those edits out of this module's owner.
 *
 * The layer constant is local on purpose: a module that only forwards other
 * modules owns no behaviour, which is what the repository's ownership rule
 * rejects.
 */

/** Identifies the shared search body in diagnostics. */
export const SEARCH_PAGE_LAYER = "page/search" as const;

export { SearchPageBody } from "./search-page.js";
export { SEARCH_MESSAGE_KEYS, type SearchMessageKey, type SearchTranslate } from "./copy.js";
export {
  groupSearchHits,
  type SearchAgentGroup,
  type SearchConversationGroup,
} from "./grouping.js";
export type {
  SearchPageAgentChoices,
  SearchPageAgentOption,
  SearchPageBodyProps,
  SearchPageCoverage,
  SearchPageCoverageFailure,
  SearchPageFailure,
  SearchPageFailureKind,
  SearchPageHit,
  SearchPageReading,
  SearchPageRequest,
  SearchPageState,
} from "./types.js";
export { SEARCH_CSS, SEARCH_STYLE_ELEMENT_ID, ensureSearchStyles } from "./styles.js";
