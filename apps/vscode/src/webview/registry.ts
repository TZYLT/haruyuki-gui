/**
 * The webview's dock registry.
 *
 * `registerSamplePages` throws when it meets an id that is already registered,
 * and that is the right behaviour for the layer: two bootstraps in one registry
 * means the panel mounted twice, and swallowing it would leave a broken mount
 * looking correct. This module therefore owns the *call site* instead of the
 * rule: the registry is built once per module instance and handed out again on
 * every later request, so no second registration can happen even if a hot
 * reload re-runs a module that asks for it.
 *
 * The registry is the dock's, not the shared page registry: the frame places
 * each sample from its own table, and the shared page registry alone has no
 * placement to give.
 *
 * Module scope is the right lifetime because a webview document is one panel
 * session. A reload gets a fresh module instance and a fresh registry, which is
 * the same rule the layout document follows: nothing here outlives the panel.
 */

import {
  createDockPageRegistry,
  registerSamplePages,
  type DockPlacement,
  type PageRegistry,
} from "@haruyuki/ui";

/** Built on the first request; `null` until then so a failure is not cached. */
let registry: PageRegistry<DockPlacement> | null = null;

/**
 * The registry every consumer in this webview shares.
 *
 * @returns the process-wide registry, with the sample pages registered
 */
export function createRegistry(): PageRegistry<DockPlacement> {
  if (registry !== null) return registry;

  const next = createDockPageRegistry();

  registerSamplePages(next);
  registry = next;

  return registry;
}
