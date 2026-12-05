/**
 * The panel command channel: which host owner answers which declared path.
 *
 * Why the table decides rather than a fixed nesting
 *   The channel used to join three owners in a fixed order -- agent, then
 *   session, then maintenance -- and leave every other path to the composer's
 *   unknown refusal. That order was a second copy of the whitelist: a path could
 *   be listed as carried and still reach no owner, or reach one that happened to
 *   answer it first. The declared rows now name their owner, so this module asks
 *   exactly the owner a path belongs to and nothing else. A domain adds an action
 *   by adding a row and registering its owner; neither this file nor the message
 *   family moves.
 *
 * Why the later owners are readers, not values
 *   The session, maintenance and domain channels are built after the dispatcher
 *   that carries them is handed to the controller: the controller's option is read
 *   when a panel link is created, which can happen after activation. A lazy reader
 *   lets the channel reach objects built moments later instead of pinning the
 *   `undefined` that existed when the chain was assembled.
 *
 * Why the unknown arm is the shared composer's
 *   A path no row declares is refused with the panel vocabulary's
 *   `COMMAND_UNKNOWN_CAPABILITY` and the sentence the agent/session composer
 *   already returns. Restating that refusal here would be a second wording of the
 *   same answer.
 */

import type { PanelCommandDispatch } from "../shared/panel-command-messages.js";
import { panelCommandOwnerOf } from "../shared/panel-command-actions.js";
import { createComposedPanelCommandDispatch } from "./agent-command-assembly.js";

/** A dispatcher that declares which canonical paths it carries. */
export interface PanelCommandChainDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/** One owner a later domain registers, under the id its rows declare. */
export interface PanelCommandChainOwner {
  /** The owner id a row in the action table names. */
  readonly owner: string;
  /** The dispatcher for that owner, read at run time. */
  readonly current: () => PanelCommandChainDispatch | undefined;
}

/** The path owners one panel command channel can reach. */
export interface PanelCommandChainDeps {
  /** The agent verbs, when this activation built them. */
  readonly agent?: PanelCommandChainDispatch | undefined;
  /** The session verbs, read at run time. */
  readonly session?: (() => PanelCommandChainDispatch | undefined) | undefined;
  /** The maintenance verbs, read at run time. */
  readonly maintenance?: (() => PanelCommandChainDispatch | undefined) | undefined;
  /**
   * Owners a domain registered, keyed by the id its table rows name.
   *
   * Absent is a build whose only owners are the three named ones: every path a
   * domain declared is then refused like any other path nobody answers.
   */
  readonly owners?: readonly PanelCommandChainOwner[] | undefined;
}

/**
 * Join the declared owners into the one dispatcher a panel command channel runs.
 *
 * @param deps the owners, later ones read lazily
 * @returns the dispatcher the panel command channel runs
 */
export function createPanelCommandChain(deps: PanelCommandChainDeps): PanelCommandChainDispatch {
  const session = deps.session ?? ((): undefined => undefined);
  const maintenance = deps.maintenance ?? ((): undefined => undefined);
  const registered = new Map<string, () => PanelCommandChainDispatch | undefined>(
    (deps.owners ?? []).map((owner) => [owner.owner, owner.current]),
  );

  // The one refusal every unrouted path shares: the composer's own sentence, so a
  // reader debugging a missing owner does not have to find out which of two
  // wordings said no.
  const unrouted = createComposedPanelCommandDispatch(undefined, () => undefined);

  /**
   * @param owner an owner id a table row named
   * @returns that owner's dispatcher, or `undefined` when this build has none
   */
  function current(owner: string): PanelCommandChainDispatch | undefined {
    if (owner === "agent") return deps.agent;
    if (owner === "session") return session();
    if (owner === "maintenance") return maintenance();

    return registered.get(owner)?.();
  }

  return {
    handles(path: string): boolean {
      const owner = panelCommandOwnerOf(path);

      if (owner === undefined) return false;

      return current(owner)?.handles(path) === true;
    },

    run(scope, path, args) {
      const owner = panelCommandOwnerOf(path);
      const dispatcher = owner === undefined ? undefined : current(owner);

      // A row whose owner is absent, or whose owner does not carry the path, is
      // refused by the shared composer: the page gets the same sentence either
      // way, and no other owner is asked to answer a path it did not declare.
      if (dispatcher !== undefined && dispatcher.handles(path)) {
        return dispatcher.run(scope, path, args);
      }

      return unrouted.run(scope, path, args);
    },
  };
}
