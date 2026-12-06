/**
 * The MCP and hooks words on a real pane's command slot.
 *
 * The section's own cases prove what it answers; this one proves it reaches a
 * pane at all. A family that stopped being composed, or one whose gate started
 * demanding a fact the pane does not have, would leave the tree offering the two
 * words the slot refuses -- the exact disagreement the composition exists to
 * prevent.
 */

import { describe, expect, it, vi } from "vitest";

import { buildPaneCommandTransports } from "../agent-command-pane-wiring.js";
import { SETTINGS_MCP_HOOKS_COMMAND_PATHS } from "../settings-mcp-hooks-commands.js";
import { SETTINGS_CHANNELS } from "../../shared/bridge.js";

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
  it("offers the two settings words on a bound pane", () => {
    const slot = buildPaneCommandTransports(inputOf());

    for (const path of Object.values(SETTINGS_MCP_HOOKS_COMMAND_PATHS)) {
      expect(slot?.supports(path), path).toBe(true);
    }
  });

  it("does not offer them without a bridge", () => {
    const slot = buildPaneCommandTransports(inputOf({ bridge: null }));

    expect(slot?.supports(SETTINGS_MCP_HOOKS_COMMAND_PATHS.mcp)).not.toBe(true);
  });

  it("does not offer them without a confirmed binding", () => {
    for (const override of [{ agentId: null }, { conversationId: null }, { generation: null }]) {
      const slot = buildPaneCommandTransports(inputOf(override));

      expect(
        slot?.supports(SETTINGS_MCP_HOOKS_COMMAND_PATHS.mcp),
        JSON.stringify(override),
      ).not.toBe(true);
    }
  });

  it("runs the MCP word through the pane's settings route", async () => {
    const invoke = vi.fn((channel: string, payload?: unknown) => {
      expect(channel).toBe(SETTINGS_CHANNELS.invoke);

      const envelope = payload as { readonly action: string };

      expect(envelope.action).toBe("mcpReadServers");

      return Promise.resolve({ ok: true, value: [] });
    });
    const slot = buildPaneCommandTransports(inputOf({ bridge: { invoke } }));

    const result = await slot?.run(SETTINGS_MCP_HOOKS_COMMAND_PATHS.mcp, "");

    expect(result?.kind).toBe("completed");
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
