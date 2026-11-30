/**
 * The capability table one agent reports: what the agent composed, or the
 * builder's answer for an agent nobody has probed yet.
 *
 * The assembled table is the authority once it exists, and nothing is filtered
 * out of it: `unknown` and `unavailable` rows are rows, and which ones a page
 * draws is that page's rule. An empty table is "nobody has probed", not "no
 * capabilities", so the table builder is asked rather than a second rule being
 * invented here - every name comes back, gated ones as `unknown`.
 *
 * No such agent is `null`, an ordinary answer: the contract declares the row
 * nullable, and a page draws its empty state.
 */

import type { AgentEntity } from "@haruyuki/protocol";

import { capabilityTable, type CapabilityTable } from "../capability-gate.js";

/**
 * The capability table for one agent.
 *
 * @param agent the agent, or `null` when the snapshot holds no such row
 * @param engineVersion the engine's reported version, read only when it is needed
 * @returns the table, or `null` for an agent that does not exist
 */
export function capabilitiesOf(
  agent: AgentEntity | null,
  engineVersion: () => string,
): CapabilityTable | null {
  if (agent === null) {
    return null;
  }

  const composed: CapabilityTable = Object.freeze({
    ...agent.capabilities,
  }) as CapabilityTable;

  if (Object.keys(composed).length > 0) {
    return composed;
  }

  return capabilityTable({ probe: { state: "unknown" }, engineVersion: engineVersion() });
}
