/**
 * The dream and schedule families on a real pane's command slot.
 *
 * The sections' own cases prove what they answer; this one proves they reach a
 * pane at all. A family that stopped being composed, or one whose gate started
 * demanding a fact the pane does not have, would leave the tree offering words
 * the slot refuses -- the exact disagreement the composition exists to prevent.
 */

import { describe, expect, it } from "vitest";

import { buildPaneCommandTransports } from "../agent-command-pane-wiring.js";
import { DREAM_COMMAND_PATHS } from "../dream-command-words.js";
import { SCHEDULE_COMMAND_PATHS } from "../schedule-command-words.js";

const BINDING = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  home: "dh-0123456789abcdef",
  generation: 2,
} as const;

/** The words this build wires for each family. */
const WIRED = [
  ...Object.values(DREAM_COMMAND_PATHS),
  ...Object.values(SCHEDULE_COMMAND_PATHS),
] as const;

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

describe("buildPaneCommandTransports for dream and schedule", () => {
  it("offers both families on a bound pane", () => {
    const slot = buildPaneCommandTransports(inputOf());

    for (const path of WIRED) {
      expect(slot?.supports(path), path).toBe(true);
    }
  });

  it("does not offer either family without a bridge", () => {
    const slot = buildPaneCommandTransports(inputOf({ bridge: null }));

    for (const path of WIRED) {
      expect(slot?.supports(path), path).not.toBe(true);
    }
  });

  it("does not offer either family without the confirmed pair", () => {
    for (const override of [{ agentId: null }, { conversationId: null }]) {
      const slot = buildPaneCommandTransports(inputOf(override));

      for (const path of [...Object.values(DREAM_COMMAND_PATHS)]) {
        expect(slot?.supports(path), `${path} ${JSON.stringify(override)}`).not.toBe(true);
      }

      for (const path of [...Object.values(SCHEDULE_COMMAND_PATHS)]) {
        expect(slot?.supports(path), `${path} ${JSON.stringify(override)}`).not.toBe(true);
      }
    }
  });
});
