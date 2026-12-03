/**
 * The settings catalogue read, and the denominator it files.
 *
 * Why this module exists
 *   The catalogue states a model's own window, and a conversation whose user set
 *   no limit and whose agent states no window has no other place to get one. The
 *   shared reader for that field (`@haruyuki/core`'s catalogue-window module) was
 *   written and tested but had no production caller, so this case still drew
 *   "unknown" on a real machine: the rule existed, the answer never reached the
 *   store. This module is the caller. It reads the catalogue the settings page
 *   asked for, takes the window the catalogue states for the agent's model, and
 *   files it through the store's one writing entry.
 *
 * Why the read lives here rather than beside the action
 *   The desktop's settings action module is at its size limit and may not grow.
 *   The verb is moved here whole -- the forced read, the one retry the engine's
 *   own refusal earns, the projection the page draws and the filing -- so the
 *   action module keeps one call and this module owns the step.
 *
 * What silence means
 *   Filing a window is best effort: nothing about it may turn a catalogue the
 *   page can draw into a failure. Every missing fact files nothing and leaves
 *   the denominator unknown rather than writing a zero or a guessed default:
 *
 *   - no store installed, or no pair the page is showing: nothing to file into;
 *   - the agent listing fails, or names no model for the agent: there is no
 *     handle to match, so the catalogue cannot be said to answer for it;
 *   - the catalogue lists no entry for that handle: the catalogue is silent
 *     about the model, and an earlier answer keeps standing;
 *   - the catalogue lists the model and names no window: it answered, and the
 *     answer states no ceiling, so the layer is cleared -- that rule belongs to
 *     the shared reader, not to this module.
 *
 * The read itself still answers the page when filing fails: a catalogue read is
 * what the settings page asked for, and a denominator nobody could file is not
 * a reason to refuse it.
 */

import { fileCatalogWindow, type ModelSummary, type ProviderSettingsActions } from "@haruyuki/core";
import type { SessionStore } from "@haruyuki/protocol";
import type { ModelEntry, Settled } from "@haruyuki/ui";

import { installedSessionStore } from "./page-channels.js";

/** The agent a settings page is showing; only its id is needed to file a window. */
export interface CatalogWindowScope {
  readonly agentId: string;
}

/** What a catalogue read needs from the shared provider actions. */
type CatalogueReader = Pick<ProviderSettingsActions, "listModels" | "listAgents">;

/** What filing a window needs from the shared provider actions. */
type AgentReader = Pick<ProviderSettingsActions, "listAgents">;

/** A failed reading the page can show, attributed to its phase. */
function failed<T>(phase: "read" | "save", detail: string): Settled<T> {
  return { ok: false, failure: { phase, detail } };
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
 * The catalogue states a window per model and the store files a denominator per
 * conversation, so one answer covers every conversation of the agent that uses
 * the model. A failed agent listing, a model the listing does not name, or a
 * catalogue entry for another handle all file nothing and say so by returning
 * zero: the denominator stays unknown instead of becoming a number nobody
 * stated.
 *
 * @param agents the provider actions, for the agent's model handle
 * @param store the store to file into, or `null` before one is installed
 * @param scope the agent the page is showing, or `null` before one is bound
 * @param entries the catalogue's entries, as the read answered them
 * @returns how many conversations were filed
 */
async function fileAgentCatalogWindow(
  agents: AgentReader,
  store: SessionStore | null,
  scope: CatalogWindowScope | null,
  entries: readonly unknown[],
): Promise<number> {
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
      // The conversation ids come from this agent's own entity, so the page's
      // agent is the owner by construction. Naming it keeps two agents' shared
      // `default` from dividing by each other's catalogue window.
      store.setContextLimit(id, limit, source, scope.agentId),
    );
  } catch {
    // A denominator is bookkeeping beside a catalogue read the page did ask
    // for; a throw here would turn that read into a failure it is not.
    return 0;
  }
}

/**
 * Read the model catalogue and file the window it states.
 *
 * The forced read is the page's own refresh: the engine answers the whole store,
 * and a refusal of that refresh earns one ordinary retry, which is what this
 * shell has always done. The projection is mapped after the filing because the
 * page's rows drop the raw window field the filing reads.
 *
 * @param providers the shared provider actions
 * @param scope the agent the page is showing, or `null` before one is bound
 * @returns the page's rows, or the read failure
 */
export async function readModelCatalogue(
  providers: CatalogueReader,
  scope: CatalogWindowScope | null,
): Promise<Settled<readonly ModelEntry[]>> {
  const fresh = await providers.listModels({ force: true });
  const result =
    !fresh.ok && fresh.error.clientCode === "REJECTED" ? await providers.listModels() : fresh;

  if (!result.ok) return failed("read", result.error.message);

  await fileAgentCatalogWindow(providers, installedSessionStore(), scope, result.value.entries);

  return {
    ok: true,
    value: rowsOf(result.value.entries),
  };
}

/**
 * The page's rows: one per model handle.
 *
 * Why this folds entries together
 *   The engine's catalogue is keyed by entry id, not by handle, and it answers one
 *   entry per reasoning effort: a measured engine sent `deepseek/deepseek-v4-pro`
 *   three times (`…-none`, `…-high`, `…-max`, identical label) and
 *   `deepseek/deepseek-flash` four times. Those ids are distinct and the entries
 *   really are different -- but this page selects with the handle alone (the
 *   create request carries `model` and no effort), so drawing all seven rows gives
 *   three identical radio buttons that all check together, and three identical
 *   React keys in one list.
 *
 * Why the first occurrence wins
 *   Order is the engine's, and the first entry for a handle is the one the engine
 *   lists for that model first. Keeping it leaves the page's order unchanged and
 *   keeps the entry's own label, description and default mark, instead of
 *   composing a row from two entries the engine never joined.
 *
 * @param entries the catalogue's entries, as the read answered them
 * @returns the page's rows, one per handle, in the catalogue's order
 */
function rowsOf(entries: readonly ModelSummary[]): readonly ModelEntry[] {
  const seen = new Set<string>();
  const rows: ModelEntry[] = [];

  for (const entry of entries) {
    if (seen.has(entry.handle)) continue;

    seen.add(entry.handle);
    rows.push({
      handle: entry.handle,
      label: entry.label.trim() === "" ? entry.handle : entry.label,
      description: entry.description.trim() === "" ? null : entry.description,
      ...(entry.isDefault ? { isDefault: true } : {}),
    });
  }

  return rows;
}
