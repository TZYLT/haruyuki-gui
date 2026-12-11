/**
 * The restricted-set control: the agents a widening could cover, and the one
 * explicit request that may change the applied scope.
 *
 * Extracted from the page body because it is a self-contained draft state: the
 * body hands it the host's listing and two requests and never reads its
 * checkboxes. Pressing apply hands the reader's whole selection to the host,
 * which confirms it with the reader before anything changes.
 */

import { useEffect, useState, type ReactElement } from "react";

import { Button } from "../../components/index.js";
import { SEARCH_MESSAGE_KEYS } from "./copy.js";
import type { SearchTranslator } from "./copy.js";
import type { SearchPageAgentChoices } from "./types.js";

/**
 * The restricted-set control: the agents a widening could cover, and the one
 * explicit request that may change the applied scope.
 *
 * The body offers no way to widen by itself. Pressing apply hands the reader's
 * whole selection to the host, which asks the reader to confirm a sentence
 * naming every agent before anything changes; a cancel changes nothing. The
 * checkboxes are a draft: they are seeded from the applied set when a listing
 * arrives and dropped when a new listing is requested, so they never mix two
 * listings.
 *
 * The second button names every agent in the listing at once, because checking
 * each box by hand is the cost of asking for the whole home and not a decision
 * about any one agent. It sends the same list of ids the checkboxes send, in the
 * host's order, and goes through the same confirmation: it is a shortcut for the
 * reader's input, never a wider wire request. Its selection is the listing, not
 * the draft, so a reader who ticked some boxes still gets the whole list from
 * it. An empty listing disables it: asking for every agent in a list of none is
 * not a wider search.
 *
 * @param props the host's listing view, the translator and the two requests
 * @returns the control, or `null` when this build cannot ask for a set
 */
export function SearchScopeControl({
  choices,
  t,
  onLoadAgents,
  onChooseAgents,
}: {
  readonly choices: SearchPageAgentChoices;
  readonly t: SearchTranslator;
  readonly onLoadAgents: (() => void) | undefined;
  readonly onChooseAgents: ((agentIds: readonly string[]) => void) | undefined;
}): ReactElement {
  const [draft, setDraft] = useState<readonly string[] | null>(null);

  // A new listing is a new set of rows, so any draft from the previous one is
  // dropped rather than carried over to agents it may never have named.
  useEffect(() => {
    if (choices.status !== "listed") setDraft(null);
  }, [choices.status]);

  const selected = draft ?? choices.selected;

  /**
   * Add or remove one agent from the draft selection.
   *
   * @param agentId the agent the reader toggled
   */
  const toggle = (agentId: string): void => {
    setDraft(
      selected.includes(agentId) ? selected.filter((id) => id !== agentId) : [...selected, agentId],
    );
  };

  return (
    <section className="hz-search__scope-control" aria-label={t(SEARCH_MESSAGE_KEYS.scopeTitle)}>
      <h2 className="hz-search__subheading">{t(SEARCH_MESSAGE_KEYS.scopeTitle)}</h2>
      {choices.status === "idle" && onLoadAgents !== undefined ? (
        <Button onClick={onLoadAgents}>{t(SEARCH_MESSAGE_KEYS.scopeChoose)}</Button>
      ) : null}
      {choices.status === "loading" ? (
        <p className="hz-search__status">{t(SEARCH_MESSAGE_KEYS.scopeLoading)}</p>
      ) : null}
      {choices.status === "listed" ? (
        <>
          <ul className="hz-search__agents">
            {choices.agents.map((agent) => (
              <li key={agent.id} className="hz-search__agent-choice">
                <label>
                  <input
                    type="checkbox"
                    checked={selected.includes(agent.id)}
                    onChange={() => {
                      toggle(agent.id);
                    }}
                  />
                  {agent.name} <span className="hz-search__note">{agent.id}</span>
                </label>
              </li>
            ))}
          </ul>
          <Button
            onClick={() => {
              onChooseAgents?.(choices.agents.map((agent) => agent.id));
            }}
            {...(choices.agents.length === 0 || onChooseAgents === undefined
              ? { disabled: true }
              : {})}
          >
            {t(SEARCH_MESSAGE_KEYS.scopeChooseAll)}
          </Button>
          <Button
            onClick={() => {
              onChooseAgents?.(selected);
            }}
            {...(selected.length === 0 || onChooseAgents === undefined ? { disabled: true } : {})}
          >
            {t(SEARCH_MESSAGE_KEYS.scopeApply)}
          </Button>
        </>
      ) : null}
      {choices.message === null ? null : (
        <p className="hz-search__note" role="status">
          {choices.message}
        </p>
      )}
    </section>
  );
}
