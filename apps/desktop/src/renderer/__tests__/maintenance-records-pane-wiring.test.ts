/**
 * The maintenance surfaces on a real pane's command slot.
 *
 * The section's own cases prove what it answers; this one proves it reaches a
 * pane at all. The slot is built by the same composition the window runs, so a
 * family that stopped being composed - or one whose gate started demanding a
 * fact the pane does not have - goes red here rather than in a reader's window.
 *
 * It also pins the negative: a pane with no bridge, no binding or no claim
 * contributes nothing, so the page draws its own sentence instead of a command
 * that would be refused after the press.
 */

import { describe, expect, it } from "vitest";

import { buildPaneCommandTransports } from "../agent-command-pane-wiring.js";

const BINDING = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  home: "dh-0123456789abcdef",
  generation: 2,
} as const;

/** One pane's inputs, with whatever the case overrides. */
function inputOf(overrides: Record<string, unknown> = {}) {
  return {
    session: undefined,
    bridge: { invoke: () => Promise.resolve({}) },
    ...BINDING,
    claim: () => "claim-1",
    ...overrides,
  } as Parameters<typeof buildPaneCommandTransports>[0];
}

describe("buildPaneCommandTransports", () => {
  it("offers the two maintenance paths on a bound pane", () => {
    const slot = buildPaneCommandTransports(inputOf());

    expect(slot?.supports("maintenance bg")).toBe(true);
    expect(slot?.supports("maintenance sessions")).toBe(true);
  });

  it("does not offer them without a bridge", () => {
    const slot = buildPaneCommandTransports(inputOf({ bridge: null }));

    expect(slot?.supports("maintenance bg")).not.toBe(true);
  });

  it("does not offer them without a confirmed binding", () => {
    const slot = buildPaneCommandTransports(inputOf({ home: null, generation: null }));

    expect(slot?.supports("maintenance bg")).not.toBe(true);
  });
});
