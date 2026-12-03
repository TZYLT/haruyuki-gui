/**
 * The engine's posture as the window reads it: whether a runtime is reachable, and
 * the gate that shows a start failure.
 *
 * Why the flag and the gate share a module
 *   The gate's state is what the failure page renders, the flag is what the terminal
 *   page reads, and the watch that moves them is in the runtime gate view. Building
 *   them together here is what keeps "the runtime is up" and "there is a failure to
 *   show" one decision rather than two that can disagree.
 */

import type { RuntimeFailure } from "../shared/runtime.js";
import { publishRuntimeConversation, publishRuntimeDraftHome } from "./stores.js";
import { createEngineReadyStore, createRuntimeGate } from "./runtime-gate.js";

/**
 * Whether an engine is reachable, as the terminal page reads it.
 *
 * A module-scope store rather than React state because the value arrives from a
 * frame and from the runtime, before or after any particular panel mounts; a panel
 * that subscribed through props would make the whole frame re-render for one
 * boolean. It starts false: the safe default is "no engine", because the opposite
 * guess enables a Reopen button whose command would fail.
 */
export const engineReady = createEngineReadyStore();

/**
 * The runtime gate: the failure page's state, and the rule that decides whether the
 * status watch asks again.
 *
 * Module scope for the same reason as the flag it moves, and because the watch and
 * the failure page must agree on one state: the page's action is what restarts the
 * runtime, and the watch is what notices that it came up.
 */
export const runtimeGate = createRuntimeGate({
  engineReady,
  conversation: publishRuntimeConversation,
  draftHome: publishRuntimeDraftHome,
});

/**
 * Hand the gate a failure that did not come from the status watch.
 *
 * The main process pushes a failure for every start it attempts, and the watch is
 * re-armed by that push; a pick that failed before it started anything leaves the
 * watch running, because the failure that put the page up is the one that is still
 * being watched. So this only decides what the page shows.
 *
 * @param failure the failure to show, or `null` when the action that replaced it
 *   restarted the runtime
 */
export function showFailure(failure: RuntimeFailure | null): void {
  if (failure === null) {
    runtimeGate.clearFailure();
    return;
  }

  runtimeGate.setFailure(failure);
}
