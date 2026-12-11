/**
 * The message keys the shared search body draws, the English defaults it falls
 * back to, and the translator shape it accepts.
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
 * ## Why some keys have a default and the catalogue has none yet
 *
 * A surface needs its sentences before the catalogue can hold them. Keys that
 * are already declared in both catalogues are drawn through the injected
 * translator, and a key that is not declared yet carries its English default
 * here: {@link createSearchTranslator} asks the injected translator first and
 * falls back to the default when the catalogue does not know the key. That keeps
 * the injection compatible with the catalogue's own `Translator` -- its key type
 * never grows past `MessageKey` -- and keeps the new sentences reachable without
 * editing a directory this module does not own. When the catalogue gains the
 * key, the injected translator answers first and the default stops being drawn.
 *
 * ## Why the key list is a value
 *
 * The host wiring needs the exact list to add to the catalogue, and a type-only
 * export would make it recover that list from compile errors. Keeping the keys
 * in one frozen object makes the list readable at the seam and keeps a call site
 * from typing a key twice.
 */

import { formatMessage } from "../../i18n/index.js";
import type { MessageValues } from "../../i18n/index.js";
import { FALLBACK_LOCALE } from "../../i18n/index.js";

/**
 * Every key this module draws that both catalogues already declare.
 *
 * These are the only keys the injected translator is asked for by type, which is
 * what keeps a host's `Translator` assignable to {@link SearchTranslate}. The
 * default-only keys live in {@link SEARCH_DEFAULT_ONLY_KEYS}.
 */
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

/** One key the catalogue already declares. */
export type SearchMessageKey = (typeof SEARCH_MESSAGE_KEYS)[keyof typeof SEARCH_MESSAGE_KEYS];

/**
 * Every key this module draws that the shared catalogue does not declare yet.
 *
 * They are drawn through the English defaults below until the catalogue gains
 * them; the merge list is exactly this object's values.
 */
export const SEARCH_DEFAULT_ONLY_KEYS = Object.freeze({
  /** Visible label of the lower date bound. */
  dateStartLabel: "page.search.dateStartLabel",
  /** Visible label of the upper date bound. */
  dateEndLabel: "page.search.dateEndLabel",
  /** Button that empties both date bounds. */
  dateClear: "page.search.dateClear",
  /** Sentence for a typed bound that does not read as a date. */
  dateUnreadable: "page.search.dateUnreadable",
  /** Sentence for a pair whose start is later than its end. */
  dateReversed: "page.search.dateReversed",
  /** Sentence repeating the query an answer was asked for, `{query}`. */
  conditionsQuery: "page.search.conditionsQuery",
  /** Sentence repeating the scope the search was sent under, `{scope}`. */
  conditionsScope: "page.search.conditionsScope",
  /** Sentence repeating a two-ended date range, `{start}` and `{end}`. */
  conditionsDatesRange: "page.search.conditionsDatesRange",
  /** Sentence repeating a lower date bound only, `{start}`. */
  conditionsDatesFrom: "page.search.conditionsDatesFrom",
  /** Sentence repeating an upper date bound only, `{end}`. */
  conditionsDatesUntil: "page.search.conditionsDatesUntil",
  /** Sentence saying the search carried no date condition. */
  conditionsDatesNone: "page.search.conditionsDatesNone",
} as const);

/** One key drawn from this module's English defaults until the catalogue has it. */
export type SearchDefaultOnlyKey =
  (typeof SEARCH_DEFAULT_ONLY_KEYS)[keyof typeof SEARCH_DEFAULT_ONLY_KEYS];

/** One key the body draws, from either table. */
export type SearchCopyKey = SearchMessageKey | SearchDefaultOnlyKey;

/**
 * The translator the body accepts from its host.
 *
 * Two call signatures rather than one function with optional values, so the
 * catalogue's own `Translator` (which is overloaded the same way) can be passed
 * unchanged. The key type stays inside `MessageKey`: a key the catalogue does not
 * declare is resolved by {@link createSearchTranslator}'s defaults, never by
 * widening this parameter.
 */
export interface SearchTranslate {
  /** A sentence with no interpolation. */
  (key: SearchMessageKey): string;
  /** A sentence with the named values it declares. */
  (key: SearchMessageKey, values: MessageValues): string;
}

/**
 * The translator every part of the body draws through.
 *
 * Wider than {@link SearchTranslate} on purpose: the surface needs the keys the
 * catalogue does not declare yet, and those are resolved internally. Only
 * {@link createSearchTranslator} produces one.
 */
export interface SearchTranslator {
  /** A sentence with no interpolation. */
  (key: SearchCopyKey): string;
  /** A sentence with the named values it declares. */
  (key: SearchCopyKey, values: MessageValues): string;
}

/** The English sentences for the keys the catalogue does not declare yet. */
const SEARCH_DEFAULTS: Readonly<Record<SearchDefaultOnlyKey, string>> = Object.freeze({
  "page.search.dateStartLabel": "From date",
  "page.search.dateEndLabel": "To date",
  "page.search.dateClear": "Clear dates",
  "page.search.dateUnreadable":
    "That date could not be read. Enter a calendar date such as 2026-01-31.",
  "page.search.dateReversed": "The start date is after the end date.",
  "page.search.conditionsQuery": "Searched for {query}",
  "page.search.conditionsScope": "Scope: {scope}",
  "page.search.conditionsDatesRange": "Dates: {start} to {end}",
  "page.search.conditionsDatesFrom": "Dates: from {start}",
  "page.search.conditionsDatesUntil": "Dates: until {end}",
  "page.search.conditionsDatesNone": "Dates: none",
});

/**
 * Interpolate `{name}` placeholders the way the catalogue would.
 *
 * Only the simple named form is used by the defaults above, so a full ICU
 * formatter is not needed; a missing value is left as the placeholder rather
 * than blanked, which is the kind of gap a reader can still act on.
 *
 * @param template the sentence @param values the named values, if any
 * @returns the resolved sentence
 */
function interpolate(template: string, values: MessageValues | undefined): string {
  if (values === undefined) return template;

  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (match, name: string) => {
    const value = values[name];
    return value === undefined ? match : String(value);
  });
}

/** @param key a key of either table @returns whether the catalogue cannot answer it */
function isDefaultOnlyKey(key: SearchCopyKey): key is SearchDefaultOnlyKey {
  return key in SEARCH_DEFAULTS;
}

/**
 * Build the translator the body draws through.
 *
 * The injected translator is asked first, so a host whose catalogue has gained
 * the key states it in its own locale. Only a throw falls back: the catalogue's
 * own translator throws on a key it does not declare (and the development build
 * throws on a missing interpolation value), so the catch is the one signal this
 * module needs. A translator that deliberately answers the key text -- a
 * passthrough used by a table-driven test -- is answering, not failing, and its
 * answer is drawn unchanged; treating an echoed key as missing would make this
 * module override the translator its host supplied.
 *
 * @param injected the host's translator, when this host has a catalogue
 * @returns a translator total over every key the body draws
 */
export function createSearchTranslator(injected?: SearchTranslate): SearchTranslator {
  return ((key: SearchCopyKey, values?: MessageValues): string => {
    if (injected !== undefined) {
      try {
        // The catalogue may already declare a default-only key; its sentence
        // wins. The cast is the one place the wider key is offered to a
        // translator typed to the catalogue's keys, and the throw is the reason
        // the fallback exists.
        const ask = injected as unknown as (
          catalogued: SearchCopyKey,
          named?: MessageValues,
        ) => string;
        const resolved = values === undefined ? ask(key) : ask(key, values);

        if (typeof resolved === "string") return resolved;
      } catch {
        // The catalogue does not declare this key yet: the default below is the
        // sentence that keeps the surface readable until it does.
      }
    }

    if (isDefaultOnlyKey(key)) return interpolate(SEARCH_DEFAULTS[key], values);

    return formatMessage(FALLBACK_LOCALE, key, values);
  }) as SearchTranslator;
}
