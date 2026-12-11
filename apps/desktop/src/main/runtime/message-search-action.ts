/**
 * Composing the shared search action over the desktop's sender and policy.
 *
 * ## Why the action is built per call
 *
 * The visibility re-check is per agent because a search is: the answer to a
 * request scoped to one agent may still carry a row that names another, and
 * showing it would put one agent's words under another agent's search. The core
 * action's `canSee` port has no request in scope -- it is composed once and asked
 * about one hit -- so the composition here builds an action for the agent the
 * request names and lets the port close over it. A widened request names no
 * agent, and every row is in scope by construction; a restricted run calls this
 * once per agent, which is what makes the re-check cover each call rather than
 * only the last one.
 *
 * ## Why the widening policy is read here
 *
 * The route and the action both gate the widening against the same host function,
 * so a surface cannot widen through one door and be refused by the other for a
 * different reason. This module therefore takes the already-composed policy --
 * absent means no grant -- and passes it to every action it builds.
 */

import {
  createMessageSearch,
  type MessageSearchAction,
  type MessageSearchHit,
  type MessageSearchPorts,
} from "@haruyuki/core";

/** What one scoped action is composed from. */
export interface MessageSearchActionComposition {
  /** The sender over the lifecycle's command invoker. */
  readonly send: MessageSearchPorts["send"];
  /** Whether the host authorizes searching every agent; absent means no. */
  readonly allAgentsAllowed?: () => boolean;
}

/**
 * Build the action the route and the restricted run both drive.
 *
 * @param composition the sender and the widening policy
 * @returns one action that re-checks each call's rows against its own agent
 */
export function createScopedSearchAction(
  composition: MessageSearchActionComposition,
): MessageSearchAction {
  /**
   * @param agentId the agent this call is scoped to, or `undefined` when widened
   * @returns the action for that scope
   */
  function actionFor(agentId: string | undefined): MessageSearchAction {
    return createMessageSearch({
      send: composition.send,
      ...(composition.allAgentsAllowed === undefined
        ? {}
        : { allAgentsAllowed: composition.allAgentsAllowed }),
      ...(agentId === undefined
        ? {}
        : { canSee: (hit: MessageSearchHit): boolean => hit.triple.agentId === agentId }),
    });
  }

  return {
    search: (request) => actionFor(request.runtime?.agentId).search(request),
  };
}
