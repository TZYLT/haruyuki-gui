/**
 * The memory store's two words on a real pane's command slot.
 *
 * The section's own cases prove what it answers; this one proves it reaches a
 * pane at all. A section that stopped being composed, or one whose gate started
 * demanding a fact the pane does not have, would leave the tree offering words
 * the slot refuses -- the disagreement the composition exists to prevent.
 */

import { describe, expect, it } from "vitest";

import { MEMORY_STORE_COMMAND_PATHS } from "../memory-command.js";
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

describe("buildPaneCommandTransports for the memory store", () => {
  it("offers both store words on a bound pane", () => {
    const slot = buildPaneCommandTransports(inputOf());

    for (const path of Object.values(MEMORY_STORE_COMMAND_PATHS)) {
      expect(slot?.supports(path), path).toBe(true);
    }
  });

  it("runs one word through the slot to the wire the page mounts", async () => {
    const channels: string[] = [];
    const slot = buildPaneCommandTransports(
      inputOf({
        bridge: {
          invoke: (channel: string) => {
            channels.push(channel);

            return Promise.resolve({
              ok: true,
              operation: "enable",
              outcome: { kind: "enabled", memoryDirectory: "/mem/agent-ada" },
            });
          },
        },
      }),
    );

    const result = await slot?.run("memory memfs", "enable");

    expect(channels).toEqual(["bridge:control.memory.run"]);
    expect(result).toMatchObject({ kind: "completed" });
  });

  it("does not offer either word without a bridge", () => {
    const slot = buildPaneCommandTransports(inputOf({ bridge: null }));

    for (const path of Object.values(MEMORY_STORE_COMMAND_PATHS)) {
      expect(slot?.supports(path), path).not.toBe(true);
    }
  });

  it("does not offer either word without the confirmed pair", () => {
    for (const override of [{ agentId: null }, { conversationId: null }]) {
      const slot = buildPaneCommandTransports(inputOf(override));

      for (const path of Object.values(MEMORY_STORE_COMMAND_PATHS)) {
        expect(slot?.supports(path), `${path} ${JSON.stringify(override)}`).not.toBe(true);
      }
    }
  });
});
