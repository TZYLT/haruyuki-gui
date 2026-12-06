/**
 * One small fake catalogue and one hit factory, shared by this module's tests.
 *
 * The body draws every sentence through an injected translator, so the tests
 * need a translation table but not the real catalogue. The strings here are
 * deliberately recognisable and short; a test that asserted against the shipped
 * English text would fail on an unrelated translation change while proving
 * nothing about the component.
 *
 * Test support only: `index.ts` does not export this file, and production code
 * must not import it.
 */

import type { SearchTranslate } from "./copy.js";
import type { SearchMessageKey } from "./copy.js";
import type { MessageValues } from "../../i18n/index.js";
import type { SearchPageHit } from "./types.js";

/** Every key the body draws, resolved to a test sentence. */
export const SEARCH_TEST_COPY: Readonly<Record<SearchMessageKey, string>> = {
  "page.search.title": "Search",
  "page.search.label": "Search messages",
  "page.search.submit": "Search",
  "page.search.scopeAgent": "This agent only",
  "page.search.scopeAllAgents": "All agents",
  "page.search.scopeRestricted": "Agents {agents}",
  "page.search.scopeTitle": "Scope",
  "page.search.scopeChoose": "Choose agents",
  "page.search.scopeLoading": "Reading agents",
  "page.search.scopeApply": "Apply set",
  "page.search.scopeChooseAll": "Every agent in this list",
  "page.search.coverageAnswered": "Answered by {agents}",
  "page.search.coverageFailed": "Agent {agentId} was not searched: {reason}",
  "page.search.coverageWithHits": "{agentId}: {count} matching messages",
  "page.search.coverageNoHits": "{agentId}: searched, no matching messages",
  "page.search.coverageUnreportedReason": "no reason was reported",
  "page.search.coverageConfirmedList":
    "Coverage of the {count} agents confirmed when the scope was applied",
  "page.search.idleTitle": "Nothing searched yet",
  "page.search.idleDescription": "Type a word and press Enter",
  "page.search.searching": "Searching for {query}",
  "page.search.resultsLabel": "Search results",
  "page.search.openHint": "Open this message",
  "page.search.agentGroup": "Agent {agentId}",
  "page.search.conversationGroup": "Conversation {conversationId}",
  "page.search.emptyTitle": "No matches",
  "page.search.emptyDescriptionAgent": "No message this agent wrote contains that word",
  "page.search.emptyDescriptionAgents": "No message those agents wrote contains that word",
  "page.search.emptyDescriptionAllAgents": "No message any agent wrote contains that word",
  "page.search.hidden": "{count} hidden by the visibility check",
  "page.search.unattributed": "{count} could not be attributed",
  "page.search.errorTitle": "The search failed",
  "page.search.refusedTitle": "The search was refused",
};

/**
 * Interpolate `{name}` placeholders the way the catalogue would.
 *
 * @param template the sentence
 * @param values the named values, if any
 * @returns the resolved sentence
 */
function interpolate(template: string, values: MessageValues | undefined): string {
  if (values === undefined) return template;

  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (match, name: string) => {
    const value = values[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * A translator backed by {@link SEARCH_TEST_COPY}.
 *
 * @param key the message key
 * @param values the interpolated values, if any
 * @returns the test sentence
 */
export const fakeTranslate = ((key: SearchMessageKey, values?: MessageValues): string =>
  interpolate(SEARCH_TEST_COPY[key], values)) as SearchTranslate;

/**
 * One hit, with defaults a test can override.
 *
 * @param overrides the fields this case cares about
 * @returns a complete hit
 */
export function hit(overrides: Partial<SearchPageHit> = {}): SearchPageHit {
  return {
    agentId: "agent-a",
    conversationId: "conversation-a",
    messageId: "message-a",
    createdAt: "2026-01-01T00:00:00Z",
    snippet: "a matching passage",
    ...overrides,
  };
}
