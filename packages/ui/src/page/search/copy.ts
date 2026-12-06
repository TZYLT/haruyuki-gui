/**
 * The message keys the shared search body draws, and the translator shape it
 * accepts.
 *
 * ## Why the component takes `t` instead of calling `useT`
 *
 * The shared catalogues under `i18n/locales` have their own owner, and this
 * module is not allowed to edit them. So it declares the keys it needs and
 * receives a translator from the page that mounts it: a host that owns the
 * catalogue passes its own `t`, and a test passes a small fake catalogue. The
 * component therefore contains no sentence in any language, which is what keeps
 * the English-prose lint rule and the Chinese source rule out of this file.
 *
 * The keys follow the catalogue's own grammar (a closed namespace, then two to
 * four lowerCamelCase segments) so the wiring change can copy them into `en` and
 * `zh-CN` without renaming. Every key below is declared in both catalogues; a
 * host that mounts the body with its own translator is what makes the copy
 * reachable.
 *
 * ## Why the key list is a value
 *
 * The host wiring needs the exact list to add to the catalogue, and a type-only
 * export would make it recover that list from compile errors. Keeping the keys
 * in one frozen object makes the list readable at the seam and keeps a call site
 * from typing a key twice.
 */

import type { MessageValues } from "../../i18n/index.js";

/** Every catalogue key this module draws, in the order the page uses them. */
export const SEARCH_MESSAGE_KEYS = Object.freeze({
  /** The surface title, already present in both catalogues. */
  title: "page.search.title",
  /** Visible label of the query field. */
  label: "page.search.label",
  /** Visible label of the submit button. */
  submit: "page.search.submit",
  /** Scope sentence when the search covers this agent only. */
  scopeAgent: "page.search.scopeAgent",
  /** Scope sentence when the caller explicitly widened to every agent. */
  scopeAllAgents: "page.search.scopeAllAgents",
  /** Scope sentence when a reader-confirmed restricted set is applied, `{agents}` named. */
  scopeRestricted: "page.search.scopeRestricted",
  /** Visible heading of the restricted-set control. */
  scopeTitle: "page.search.scopeTitle",
  /** Button that asks the host for the agents a widening could cover. */
  scopeChoose: "page.search.scopeChoose",
  /** Sentence shown while the host reads the agent listing. */
  scopeLoading: "page.search.scopeLoading",
  /** Button that asks the host to apply the selected agents. */
  scopeApply: "page.search.scopeApply",
  /** Button that asks for every agent the host listed, in one request. */
  scopeChooseAll: "page.search.scopeChooseAll",
  /** Sentence naming the searched agents whose rows the reading carries, `{agents}`. */
  coverageAnswered: "page.search.coverageAnswered",
  /** Sentence for one agent a search did not read, `{agentId}` and `{reason}`. */
  coverageFailed: "page.search.coverageFailed",
  /** Sentence for one searched agent whose messages matched, `{agentId}` and `{count}`. */
  coverageWithHits: "page.search.coverageWithHits",
  /** Sentence for one searched agent that matched nothing, `{agentId}`. */
  coverageNoHits: "page.search.coverageNoHits",
  /** The placeholder reason for an agent the host reported no reason for. */
  coverageUnreportedReason: "page.search.coverageUnreportedReason",
  /** Note saying the coverage describes the list confirmed then, `{count}`. */
  coverageConfirmedList: "page.search.coverageConfirmedList",
  /** Empty-state heading before the first search. */
  idleTitle: "page.search.idleTitle",
  /** One sentence saying how to start a search. */
  idleDescription: "page.search.idleDescription",
  /** Loading sentence naming the query being searched. */
  searching: "page.search.searching",
  /** Accessible name of the focusable results region. */
  resultsLabel: "page.search.resultsLabel",
  /**
   * Visible hint on a row the reader can open.
   *
   * The row draws it beside the snippet so the reader knows the row answers
   * Enter; a row without an opener draws no hint at all.
   */
  openHint: "page.search.openHint",
  /** Group heading naming one agent, `{agentId}` interpolated. */
  agentGroup: "page.search.agentGroup",
  /** Group heading naming one conversation, `{conversationId}` interpolated. */
  conversationGroup: "page.search.conversationGroup",
  /** Empty-state heading for a successful search with no match. */
  emptyTitle: "page.search.emptyTitle",
  /** Empty-state description when only this agent was searched. */
  emptyDescriptionAgent: "page.search.emptyDescriptionAgent",
  /** Empty-state description when a chosen agent set was searched. */
  emptyDescriptionAgents: "page.search.emptyDescriptionAgents",
  /** Empty-state description when every agent was searched. */
  emptyDescriptionAllAgents: "page.search.emptyDescriptionAllAgents",
  /** Sentence reporting the visibility-filtered count, `{count}` interpolated. */
  hidden: "page.search.hidden",
  /** Sentence reporting the unattributable-result count, `{count}` interpolated. */
  unattributed: "page.search.unattributed",
  /** Error heading for a failed search the engine did not refuse. */
  errorTitle: "page.search.errorTitle",
  /** Error heading for a refusal the engine wrote itself. */
  refusedTitle: "page.search.refusedTitle",
} as const);

/** One key this module draws. */
export type SearchMessageKey = (typeof SEARCH_MESSAGE_KEYS)[keyof typeof SEARCH_MESSAGE_KEYS];

/**
 * The translator the body accepts.
 *
 * Two call signatures rather than one function with optional values, so the
 * catalogue's own `Translator` (which is overloaded the same way) can be passed
 * unchanged once the keys above are declared.
 */
export interface SearchTranslate {
  /** A sentence with no interpolation. */
  (key: SearchMessageKey): string;
  /** A sentence with the named values it declares. */
  (key: SearchMessageKey, values: MessageValues): string;
}
