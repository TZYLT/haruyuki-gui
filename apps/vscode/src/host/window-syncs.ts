/**
 * The facts every document of one window shares, kept for the window's lifetime.
 *
 * Two documents can show one conversation, and the host is the only place they
 * meet. Each of these tables answers one of those meetings: a reload is one
 * command across every mirror, a model change is one write across every mirror,
 * and both have to tell a mirror that something is running so it does not offer
 * the action a second time.
 *
 * Built together because they share that lifetime: both are created when a
 * controller starts and disposed when it closes, and a caller that forgot one of
 * the two would leave a document waiting on a state nobody publishes.
 */

import { createPanelModelSync, type PanelModelSync } from "./model-sync.js";
import { createPanelReloadSync, type PanelReloadSync } from "./reload-sync.js";

/** The window-wide tables, and the one call that drops both. */
export interface PanelWindowSyncs {
  readonly reload: PanelReloadSync;
  readonly model: PanelModelSync;
  /** Tell every document the engine behind it is gone; both tables release. */
  failAll(): void;
  /** Release every document and claim. Idempotent. */
  dispose(): void;
}

/**
 * Build the window-wide tables.
 *
 * @param log diagnostic sink: codes only, never command output
 * @returns the two tables, disposed together
 */
export function createPanelWindowSyncs(log: (code: string) => void): PanelWindowSyncs {
  const reload = createPanelReloadSync(log);
  const model = createPanelModelSync(log);

  return {
    reload,
    model,

    failAll(): void {
      reload.failAll();
      model.failAll();
    },

    dispose(): void {
      reload.dispose();
      model.dispose();
    },
  };
}
