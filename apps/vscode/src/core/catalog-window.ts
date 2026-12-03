/**
 * The window a model catalogue states, filed into this host's session store.
 *
 * Why this module exists
 *   The catalogue is the last of the four denominator layers, and it answers the
 *   ordinary case: the user set no limit, the agent states no window, and the
 *   model is one the catalogue knows. The shared reader for that field states the
 *   answer, but nothing in a shipped shell called it, so the case still drew
 *   "unknown". This module is that caller for the core child: it takes the
 *   catalogue the panel just read, asks the agent listing which model the bound
 *   agent uses, and files the catalogue's window for that agent's conversations
 *   through the store's one writing entry.
 *
 * Why the store arrives as an installation
 *   The store is built inside the session channel, which the settings host has
 *   no reference to: the host is handed a command port and a change stream, not
 *   the session. The channel installs the store once, here, the same way the
 *   desktop's listing handler is handed one -- and a build that never installs a
 *   store files nothing instead of failing a read it was not asked to change.
 *
 * What silence means
 *   Filing a window is bookkeeping beside a catalogue read the panel did ask
 *   for, so it never turns that read into a failure and never invents a
 *   denominator. Nothing is written when:
 *
 *   - no store is installed, or no pair is bound: there is nowhere to file;
 *   - the agent listing fails, or names no model for the agent: no handle exists
 *     to match the catalogue against;
 *   - the catalogue lists no entry for that handle: the catalogue is silent about
 *     the model, and an earlier answer keeps standing.
 *
 *   A catalogue that lists the model and names no window is not silent: the
 *   shared reader clears the layer, because the catalogue answered about this
 *   model and the answer states no ceiling.
 */

import { fileCatalogWindow, type ProviderSettingsActions } from "@haruyuki/core";
import type { SessionStore } from "@haruyuki/protocol";

/** The agent the panel is bound to; only its id is needed to file a window. */
export interface CatalogWindowScope {
  readonly agentId: string;
}

/** The store the filing writes through, installed once by the session channel. */
let installed: SessionStore | null = null;

/**
 * Install the store a catalogue answer files its window into.
 *
 * @param store the session store this child writes through, or `null` to clear it
 */
export function installCatalogWindowStore(store: SessionStore | null): void {
  installed = store;
}

/**
 * The conversations the store holds for one agent.
 *
 * The store already answers this question: an agent entity keeps the ids of the
 * conversations that name it, in the order they arrived. Reading that answer is
 * the whole lookup -- walking the conversation table to rebuild it would be a
 * second membership rule, and the two would disagree the first time a listing
 * paged in half a list.
 *
 * @param store the session store
 * @param agentId the agent whose conversations are wanted
 * @returns the ids, empty when the store holds none for the agent
 */
function conversationsOf(store: SessionStore, agentId: string): readonly string[] {
  return store.getSnapshot().agents.get(agentId)?.conversations ?? [];
}

/**
 * File the catalogue's window for one agent's conversations.
 *
 * The catalogue states one window per model and the store files a denominator
 * per conversation, so a single answer covers every conversation of the agent
 * that uses the model.
 *
 * @param agents the shared provider actions, for the agent's model handle
 * @param scope the agent the panel is bound to, or `null` before one is confirmed
 * @param entries the catalogue's entries, as the read answered them
 * @returns how many conversations were filed
 */
export async function fileAgentCatalogWindow(
  agents: Pick<ProviderSettingsActions, "listAgents">,
  scope: CatalogWindowScope | null,
  entries: readonly unknown[],
): Promise<number> {
  const store = installed;

  if (store === null || scope === null) return 0;

  try {
    const conversations = conversationsOf(store, scope.agentId);
    const listing = await agents.listAgents();

    // A listing that could not be read states no model, and a catalogue asked
    // about a model nobody named has no answer. The window is left alone rather
    // than filed for a handle this shell invented.
    const model = listing.ok
      ? (listing.value.find((agent) => agent.id === scope.agentId)?.model ?? null)
      : null;

    return fileCatalogWindow(entries, model, conversations, (id, limit, source) =>
      // The conversation ids come from this agent's own entity, so the bound agent
      // is the owner by construction. Naming it keeps two agents' shared `default`
      // from dividing by each other's catalogue window.
      store.setContextLimit(id, limit, source, scope.agentId),
    );
  } catch {
    // A denominator is bookkeeping beside a catalogue read the panel did ask
    // for; a throw here would turn that read into a failure it is not.
    return 0;
  }
}
