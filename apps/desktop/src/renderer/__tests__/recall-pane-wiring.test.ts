/**
 * The recall family on a real pane's command slot.
 *
 * The section's own cases prove what it answers; this one proves it reaches a
 * pane at all. A family that stopped being composed, or one whose gate started
 * demanding a fact the pane does not have, would leave the tree offering four
 * words the slot refuses -- the exact disagreement the composition exists to
 * prevent.
 */

import { describe, expect, it } from "vitest";

import { buildPaneCommandTransports } from "../agent-command-pane-wiring.js";
import { RECALL_COMMAND_PATHS } from "../recall-commands.js";
import { EMBEDDING_COMMAND_PATHS } from "../recall-command-embedding.js";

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
  it("offers the recall family on a bound pane", () => {
    const slot = buildPaneCommandTransports(inputOf());

    for (const path of Object.values(RECALL_COMMAND_PATHS)) {
      expect(slot?.supports(path), path).toBe(true);
    }
  });

  it("offers the vector-index family on the same bound pane", () => {
    const slot = buildPaneCommandTransports(inputOf());

    for (const path of Object.values(EMBEDDING_COMMAND_PATHS)) {
      expect(slot?.supports(path), path).toBe(true);
    }
  });

  it("does not offer it without a bridge", () => {
    const slot = buildPaneCommandTransports(inputOf({ bridge: null }));

    expect(slot?.supports(RECALL_COMMAND_PATHS.status)).not.toBe(true);
    expect(slot?.supports(EMBEDDING_COMMAND_PATHS.status)).not.toBe(true);
  });

  it("does not offer it without a confirmed binding", () => {
    for (const override of [
      { agentId: null },
      { conversationId: null },
      { home: null },
      { generation: null },
    ]) {
      const slot = buildPaneCommandTransports(inputOf(override));

      expect(slot?.supports(RECALL_COMMAND_PATHS.status), JSON.stringify(override)).not.toBe(true);
    }
  });
});
