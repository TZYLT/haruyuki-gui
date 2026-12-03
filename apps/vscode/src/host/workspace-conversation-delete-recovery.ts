/**
 * The recovery plan for a delete that stopped short.
 *
 * A delete can end in a state a user must act on: hidden but not deleted, the
 * answer lost in a disconnect, or the target already gone. The surface must not
 * ask the user to read an English sentence and guess; it needs a typed answer
 * saying what state the target is in and which of the two real actions exist.
 *
 * This module builds that answer. It owns no engine call of its own: it reads
 * the state through the delete half, and `retry`/`restore` delegate back to it.
 * Both actions close over `target`, the stamped conversation the plan was built
 * for, so a button press never falls through to whichever conversation happens
 * to be selected at that moment. The scope is checked again inside the delete
 * half before anything is written.
 *
 * `visible` means nothing is hidden; `hidden` means the hide is proved and the
 * record still exists; `deleted` means it cannot be read back; `unknown` means
 * the last write's outcome is open; `stale` means the target's home or
 * generation moved. `canRetry` covers the first three non-terminal states;
 * `canRestore` covers only a proved hide.
 */

import {
  alreadyDeletedFailure,
  staleFailure,
  wrongAgentFailure,
  type DeleteConsent,
  type DeleteResult,
  type DeletionState,
  type DeletionStateReading,
  type RestoreResult,
  type ScopedConversationTarget,
} from "./workspace-conversation-action-io.js";

/**
 * The structured answer a surface draws after a delete stops short.
 *
 * `state` and the two booleans decide which controls exist; `retry` and
 * `restore` are the only ways to act on them. Both operate on `target`, the
 * stamped conversation the plan was built for, never on whatever is selected
 * when the button is pressed.
 */
export interface DeletionRecovery {
  readonly state: DeletionState;
  /** Whether `retry` can finish the delete (it may write nothing when already gone). */
  readonly canRetry: boolean;
  /** Whether `restore` can unhide the record. */
  readonly canRestore: boolean;
  readonly target: ScopedConversationTarget;
  /** Re-read the target and rebuild this plan from what the engine now says. */
  refresh(): Promise<DeletionRecovery>;
  /** Finish the deletion of `target`; no-op success when it is already gone. */
  retry(): Promise<DeleteResult>;
  /** Unhide `target`; refused unless the hide is proved. */
  restore(): Promise<RestoreResult>;
}

/** What the planner needs from the delete half. */
export interface DeletionRecoveryPlannerOptions {
  /** Measure the target's actual state, in its own stamped scope. */
  stateOf(consent: DeleteConsent): Promise<DeletionStateReading>;
  /** Finish the delete; `alreadyHidden` tells it whether the hide still has to run. */
  retry(consent: DeleteConsent): Promise<DeleteResult>;
  /** Unhide the target. */
  restore(consent: DeleteConsent): Promise<RestoreResult>;
}

/** The recovery half the actions object exposes. */
export interface DeletionRecoveryPlanner {
  /** Read where a stopped delete is and build its typed plan. */
  recover(consent: DeleteConsent): Promise<DeletionRecovery>;
}

/**
 * Build the recovery planner over one delete half.
 *
 * @param options the state read plus the two actions it plans
 * @returns the planner
 */
export function createDeletionRecoveryPlanner(
  options: DeletionRecoveryPlannerOptions,
): DeletionRecoveryPlanner {
  /** One plan, built from the state read once so every field agrees. */
  async function recover(consent: DeleteConsent): Promise<DeletionRecovery> {
    const observed = await options.stateOf(consent);
    const state = observed.state;
    const canRetry =
      !observed.agentMismatch && (state === "visible" || state === "hidden" || state === "unknown");
    const canRestore = !observed.agentMismatch && state === "hidden";

    return {
      state,
      canRetry,
      canRestore,
      target: consent.target,
      refresh: () => recover(consent),
      async retry(): Promise<DeleteResult> {
        if (observed.agentMismatch) return wrongAgentFailure(null);
        if (state === "stale") return staleFailure();
        if (state === "deleted") return alreadyDeletedFailure();

        // A proved hide is not repeated: the retry goes straight to the delete.
        return options.retry({
          target: consent.target,
          title: consent.title,
          alreadyHidden: state === "hidden",
          builtIn: consent.builtIn,
        });
      },
      async restore(): Promise<RestoreResult> {
        if (observed.agentMismatch) return wrongAgentFailure(null);
        if (state === "stale") return staleFailure();
        if (state === "deleted") return alreadyDeletedFailure();

        return options.restore(consent);
      },
    };
  }

  return { recover };
}
