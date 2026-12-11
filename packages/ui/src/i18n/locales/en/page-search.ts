/**
 * The search page body.
 *
 * The sentences the shared search body draws, under the `page.search.` prefix.
 * The distinctions the copy has to keep visible are the ones the body itself
 * refuses to blur: the scope line says whether one agent or every agent was
 * searched; the empty state is a successful search that matched nothing, not a
 * failure; and a refusal the engine wrote is a different heading from a search
 * that broke.
 *
 * `page.search.title` and `page.search.unavailable` live in `page-frame.ts`,
 * which owns the page frame these keys arrived with.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`.
 */

export const pageSearch = {
  "page.search.label": "Search query",
  "page.search.submit": "Search",
  "page.search.scopeAgent": "Only this agent's conversations are searched.",
  "page.search.scopeAllAgents": "Every agent's conversations are searched.",
  "page.search.scopeRestricted": "Searching agents {agents}.",
  "page.search.scopeTitle": "Search scope",
  "page.search.scopeChoose": "Choose agents…",
  "page.search.scopeLoading": "Reading the agents this window can search…",
  "page.search.scopeApply": "Apply agent set",
  "page.search.scopeChooseAll": "Every agent in this list",
  "page.search.coverageAnswered": "Searched: {agents}.",
  "page.search.coverageFailed": "Agent {agentId} was not searched: {reason}",
  "page.search.coverageWithHits": "Agent {agentId}: {count} matching messages.",
  "page.search.coverageNoHits": "Agent {agentId}: searched, no matching messages.",
  "page.search.coverageUnreportedReason": "no reason was reported",
  "page.search.coverageConfirmedList":
    "This coverage reflects the {count} agents confirmed when the scope was applied; an agent created afterwards is not included.",
  "page.search.idleTitle": "Search conversations",
  "page.search.idleDescription": "Type a query and press Enter to search this agent's messages.",
  "page.search.searching": "Searching for {query}…",
  "page.search.resultsLabel": "Search results",
  "page.search.openHint": "Press Enter to open this message",
  "page.search.agentGroup": "Agent {agentId}",
  "page.search.conversationGroup": "Conversation {conversationId}",
  "page.search.emptyTitle": "No matches",
  "page.search.emptyDescriptionAgent": "No message from this agent matched the query.",
  "page.search.emptyDescriptionAgents": "No message from the chosen agents matched the query.",
  "page.search.emptyDescriptionAllAgents": "No message from any agent matched the query.",
  "page.search.hidden": "{count} results were hidden because this reader may not see them.",
  "page.search.unattributed":
    "{count} results could not be attributed to an agent and a conversation.",
  "page.search.errorTitle": "The search failed",
  "page.search.refusedTitle": "The engine refused the search",
  // The date bounds and the sentence that repeats the conditions a reading was
  // asked under. A typed bound that does not read as a date is refused, never
  // guessed, and a reversed pair says which way round it is.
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
};
