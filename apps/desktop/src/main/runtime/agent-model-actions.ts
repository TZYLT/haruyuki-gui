/**
 * One agent's model change: the engine's patch, and the read that proves it.
 *
 * ## Why this lives apart from the settings action table
 *
 * The table is at its size ceiling, and this verb is a whole pair rather than one
 * more projection: a write and the reread that gives it a value to answer with.
 * Keeping the pair together is also what keeps the answer honest -- a caller
 * cannot take the write without the reading, so a row can never draw what it
 * merely asked for.
 *
 * ## Why the answer is the list, not the patched record
 *
 * The write's own reply is the engine echoing the patch. The page draws its rows
 * from the device read, so the applied handle has to come from that same read:
 * otherwise a normalized handle would appear in one spelling after a write and
 * another after a reload. The reread is what makes "the value on screen" and "the
 * value the next page load shows" the same fact.
 *
 * ## What a failure means
 *
 * A refused patch is a `save` failure carrying whatever the engine said, in the
 * engine's words. A patch that was accepted but whose reread failed is an
 * `effect` failure: the change may well be in force, and saying "not saved" would
 * be a claim this module cannot support. Neither case invents a reason.
 */

import { agentModelWriteRequest, type CommandCall, type CommandReply } from "@haruyuki/core";
import type { AgentModelReading, AgentModelWriteRequest, Settled } from "@haruyuki/ui";

import type { DeviceReads } from "./settings-reads.js";

/** What the write needs from the process that owns the engine. */
export interface AgentModelWriteDeps {
  /** The live command dispatcher. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The device-wide reads already held by this process; only the agent list is used. */
  readonly reads: Pick<DeviceReads, "listAgents">;
}

/** @returns a failure in the page's settled shape */
function failed<T>(phase: "save" | "effect", detail: string): Settled<T> {
  return { ok: false, failure: { phase, detail } };
}

/**
 * Change one agent's model, then answer with what the engine's record now names.
 *
 * @param deps the dispatcher and the agent read
 * @param request the agent and the catalogue handle
 * @returns the applied reading, or the failure that stopped it
 */
export async function writeAgentModel(
  deps: AgentModelWriteDeps,
  request: AgentModelWriteRequest,
): Promise<Settled<AgentModelReading>> {
  const agentId = request.agentId.trim();
  const modelHandle = request.modelHandle.trim();

  if (agentId === "") return failed("save", "an agent id is required");
  if (modelHandle === "") {
    return failed("save", "a model from the catalogue is required to change an agent's model");
  }

  // The patch is built in the command layer, which is the only place a wire name
  // belongs: both shells issue the same call, so a capability rename cannot land
  // in one of them and not the other. The engine normalizes the handle it takes.
  const written = await deps.invoke(agentModelWriteRequest({ agentId, modelHandle }));

  if (!written.ok) {
    return failed(
      "save",
      written.engineText ?? written.detail ?? `the command was refused (${written.code})`,
    );
  }

  const reread = await deps.reads.listAgents();

  if (!reread.ok) return failed("effect", reread.error.message);

  const row = reread.value.find((agent) => agent.id === agentId);

  if (row === undefined) return failed("effect", "the engine no longer lists that agent");

  const applied = typeof row.model === "string" && row.model.trim() !== "" ? row.model : null;

  return { ok: true, value: { agentId, model: applied } };
}
