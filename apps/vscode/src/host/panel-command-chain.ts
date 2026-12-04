/**
 * The join order of one panel command channel: the agent paths, then the
 * session paths, then the maintenance paths, and an explicit refusal after all
 * three.
 *
 * Why the order is fixed here rather than voted by the dispatchers
 *   The three path sets are disjoint by construction -- the shared whitelist is
 *   the one place they could overlap, and it refuses a path twice before it gets
 *   here -- so the order only decides who answers *first*, never who may answer.
 *   Naming it once gives a reader one place to check the chain and a test one
 *   object to drive, instead of a nesting of composition calls reproduced at
 *   every composition root.
 *
 * Why the later owners are readers, not values
 *   The session and maintenance channels are built after the dispatcher that
 *   carries them is handed to the controller: the controller's option is read
 *   when a panel link is created, which can happen after activation. A lazy
 *   reader lets that one channel reach the objects built moments later, instead
 *   of pinning the `undefined` that existed when the chain was assembled.
 *
 * Why the unknown arm is the shared composer's
 *   A path none of the three carries is refused with the panel vocabulary's
 *   `COMMAND_UNKNOWN_CAPABILITY` and the sentence the agent/session composer
 *   already returns. Restating that refusal here would be a second wording of
 *   the same answer.
 */

import type { PanelCommandDispatch } from "../shared/panel-command-messages.js";
import { createComposedPanelCommandDispatch } from "./agent-command-assembly.js";

/** A dispatcher that declares which canonical paths it carries. */
export interface PanelCommandChainDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/** The path owners one panel command channel joins, in the order they are asked. */
export interface PanelCommandChainDeps {
  /** The agent verbs, when this activation built them. */
  readonly agent?: PanelCommandChainDispatch | undefined;
  /** The session verbs, read at run time. */
  readonly session?: (() => PanelCommandChainDispatch | undefined) | undefined;
  /** The maintenance verbs, read at run time. */
  readonly maintenance?: (() => PanelCommandChainDispatch | undefined) | undefined;
}

/**
 * Join the three path owners into the one dispatcher a panel command channel
 * runs.
 *
 * The agent and session halves are joined first with the shared composer,
 * because that is the composition the shell already ships; the maintenance half
 * is the third owner and is asked only after both of those declined. Any path
 * left over is refused by the shared composer's own unknown arm.
 *
 * @param deps the three owners, later ones read lazily
 * @returns the dispatcher the panel command channel runs
 */
export function createPanelCommandChain(deps: PanelCommandChainDeps): PanelCommandChainDispatch {
  const session = deps.session ?? ((): undefined => undefined);
  const maintenance = deps.maintenance ?? ((): undefined => undefined);
  const firstTwo = createComposedPanelCommandDispatch(deps.agent, session);

  return createComposedPanelCommandDispatch(firstTwo, maintenance);
}
