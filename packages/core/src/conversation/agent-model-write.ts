/**
 * Patching one agent's model, written once so both shells cannot drift.
 *
 * Why the wire name lives in the core
 *   A capability name belongs to the command layer. Two shells that each wrote
 *   `agent.update` down would be two copies of one wire fact, and the copies are
 *   exactly where a rename lands in one shell and not the other: one shell would
 *   then patch an agent and the other would send a command nobody answers. The
 *   same reasoning already moved the context-window write and the pending-prefix
 *   read into this directory, and this is the third call of that shape.
 *
 * What this module does not do
 *   It builds the request and nothing else. The reread that proves the change
 *   stays with each shell, because the read a shell owns is already there: the
 *   desktop settings actions read the agent directory they hold, and the panel's
 *   settings action asks its provider. Moving that read here would mean carrying
 *   two different read paths through one function, which is a larger change than
 *   the drift this module exists to stop. The empty-argument refusals stay in the
 *   shells for the same reason: each one words its own refusal, and neither is a
 *   fact about the wire.
 *
 * Why the patch is a named shape rather than two strings
 *   A caller that has an agent id and a model handle should be unable to pass
 *   them in the wrong order; the two are both plain strings, so only a named
 *   shape makes the mistake a compile error rather than a call that reads as if
 *   it worked. The body is typed against the capability's own input, so a change
 *   to the declared fields is a compile error here instead of a field the engine
 *   silently ignores.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import type { CommandCall } from "../command/types.js";
import type { CapabilityName } from "../engine/client/capability-names.js";

/**
 * The capability that patches one agent.
 *
 * Named here, in the module that issues the call, so a shell never writes a wire
 * name down. Typed as a capability name so a rename in the table is a compile
 * error rather than a command nobody answers.
 */
export const AGENT_MODEL_WRITE_CAPABILITY: CapabilityName = "agent.update";

/** The update body this patch forwards, as the capability's own input declares it. */
type AgentModelPatch = CapabilityInput<"agent.update">["body"];

/**
 * One agent whose model is being changed.
 *
 * The id is the engine's, and the handle is a catalogue handle the shell has
 * already accepted from the page; neither is validated here, because refusing a
 * blank value is the shell's own sentence and not a property of the wire.
 */
export interface AgentModelWrite {
  /** The engine's agent id. */
  readonly agentId: string;
  /** The catalogue handle to patch onto the record. */
  readonly modelHandle: string;
}

/**
 * Build the one call that changes an agent's model.
 *
 * The patch nests under `body` because the capability forwards an update body
 * rather than a bare field: `agent.update` declares `agent_id` plus that body, so
 * `model` beside `agent_id` would be a field the engine does not read.
 *
 * @param write the agent and the handle to patch onto it
 * @returns the command call a shell's invoker sends
 */
export function agentModelWriteRequest(write: AgentModelWrite): CommandCall {
  const patch: AgentModelPatch = { model: write.modelHandle };

  return {
    capability: AGENT_MODEL_WRITE_CAPABILITY,
    body: { agent_id: write.agentId, body: patch },
  };
}
