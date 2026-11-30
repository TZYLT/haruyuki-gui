/**
 * The capability table one agent reports.
 *
 * Three readings have to stay distinct: the table the agent composed (every
 * verdict kept, `unknown` included), the full table the builder answers for an
 * agent nobody has probed yet, and `null` for an agent that does not exist.
 * Filtering the tri-state, or reporting "no capabilities" where the truth is
 * "not probed", is what these cases are here to catch.
 */

import type { AgentEntity, CapabilityName } from "@haruyuki/protocol";
import { CAPABILITY_META } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { type SelectorOutcome, type ViewSelectors } from "./view.js";
import { AGENT, FULL, selectorsOver, snapshot } from "./view-test-support.js";

/** Run one selector, requiring it to have answered rather than refused. */
function valueOf(selectors: ViewSelectors, selector: string, params = {}): unknown {
  const outcome = selectors.run(selector, params as Readonly<Record<string, unknown>>);

  expect(outcome.ok, `${selector} refused with ${codeOf(outcome)}`).toBe(true);

  return outcome.ok ? outcome.value : undefined;
}

/** The code an outcome carries, or a word saying it succeeded. */
function codeOf(outcome: SelectorOutcome): string {
  return outcome.ok ? "ok" : outcome.code;
}

describe("view.capabilities", () => {
  it("keeps all three verdicts, unknown included", () => {
    const table = valueOf(selectorsOver(FULL), "view.capabilities", {
      agentId: AGENT.agentId,
    }) as Readonly<Record<string, { state: string }>>;

    // A table that filtered these rows would hide a feature on no evidence.
    expect(table["agent.get"]?.state).toBe("available");
    expect(table["agent.list"]?.state).toBe("unavailable");
    expect(table["memory.read"]?.state).toBe("unknown");
    expect(Object.keys(table)).toEqual(["agent.get", "agent.list", "memory.read"]);
  });

  it("answers for every name in the contract when nothing was composed yet", () => {
    const unprobed: AgentEntity = { ...AGENT, capabilities: {} };
    const snap = snapshot({ agents: [unprobed] });
    const table = valueOf(selectorsOver(snap), "view.capabilities", {
      agentId: unprobed.agentId,
    }) as Readonly<Record<CapabilityName, unknown>>;

    // Still a full table: "nobody probed" is a row, not an omission.
    expect(Object.keys(table).sort()).toEqual(Object.keys(CAPABILITY_META).sort());
    expect(Object.values(table).every((row) => typeof row === "object" && row !== null)).toBe(true);
  });

  it("answers null for an agent that does not exist", () => {
    expect(
      valueOf(selectorsOver(FULL), "view.capabilities", { agentId: "agent-missing" }),
    ).toBeNull();
  });
});
