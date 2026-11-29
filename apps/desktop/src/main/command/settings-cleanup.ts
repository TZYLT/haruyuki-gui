/**
 * The one cleanup a failed settings create needs.
 *
 * A create can succeed at the engine and then fail locally while recording the
 * id that makes its first bind initialize the permission tier. The id was never
 * exposed, so the agent would otherwise sit in the engine's listing forever with
 * no route that could ever initialize or remove it. This is a best-effort
 * compensation only: a delete that also fails is reported as part of the create
 * failure, never retried in a loop.
 */

import type { CommandCall, CommandReply } from "@haruyuki/core";

/** The one capability this module owns. */
const AGENT_DELETE = "agent.delete";

/**
 * Ask the engine to remove an agent whose id was never exposed.
 *
 * @param invoke the current command path
 * @param agentId the engine id to discard
 * @returns whether the engine answered successfully; never rejects
 */
export async function discardCreatedAgent(
  invoke: (call: CommandCall) => Promise<CommandReply>,
  agentId: string,
): Promise<boolean> {
  try {
    const reply = await invoke({
      capability: AGENT_DELETE,
      body: { agent_id: agentId },
    });

    return reply.ok;
  } catch {
    return false;
  }
}
