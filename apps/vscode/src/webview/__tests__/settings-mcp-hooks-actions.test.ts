/**
 * @vitest-environment jsdom
 *
 * The MCP and hook action groups as the page host builds them.
 *
 * These cases are about the boundary, not the sections: every verb stamps the
 * generation the document draws, a rejected transport becomes the group's own
 * failure shape instead of a thrown error, an answer whose shape this build
 * cannot read is never drawn as an empty list or an empty layer, and only an
 * explicit `approved: true` is consent for a hook save.
 */

import { describe, expect, it, vi } from "vitest";

import {
  hooksActionsOf,
  hooksConfirmationAccepted,
  mcpServersActionsOf,
} from "../settings-mcp-hooks-actions.js";
import type { SettingsActionName } from "../../shared/settings-panel.js";

/** The generation the document draws. */
const GENERATION = 4;

/**
 * A verb the group must supply.
 *
 * The page's contract marks the two write verbs optional so a host can mount a
 * read-only surface; this host supplies both, and these cases exercise them.
 *
 * @param value the verb, or nothing
 * @returns the verb
 */
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("the group did not supply this verb");

  return value;
}

describe("the MCP server action group", () => {
  it("stamps every verb with the generation the document draws", async () => {
    const call = vi.fn(async (_action: SettingsActionName, _params: unknown) => ({
      ok: true,
      value: [],
    }));
    const group = mcpServersActionsOf(call, () => GENERATION);

    await group.readServers("agent-a");
    await required(group.saveServers)({ agentId: "agent-a", servers: [] });
    await required(group.revealSecrets)({ agentId: "agent-a", server: "fs" });

    expect(call.mock.calls).toEqual([
      ["readMcpServers", { agentId: "agent-a", generation: GENERATION }],
      ["saveMcpServers", { agentId: "agent-a", generation: GENERATION, servers: [] }],
      ["revealMcpSecrets", { agentId: "agent-a", server: "fs", generation: GENERATION }],
    ]);
  });

  it("forwards a refusal sentence unchanged and marks the phase", async () => {
    const group = mcpServersActionsOf(
      async () => ({
        ok: false,
        failure: { phase: "save", detail: "the engine refused the list" },
      }),
      () => GENERATION,
    );

    expect(await required(group.saveServers)({ agentId: "agent-a", servers: [] })).toEqual({
      ok: false,
      failure: { phase: "save", detail: "the engine refused the list" },
    });
  });

  it("does not draw a malformed answer as an empty list", async () => {
    const group = mcpServersActionsOf(
      async () => ({ value: [] }),
      () => GENERATION,
    );

    const value = await group.readServers("agent-a");

    expect(value).toEqual({
      ok: false,
      failure: { phase: "read", detail: "The settings action failed." },
    });
  });

  it("does not throw when the transport rejects", async () => {
    const group = mcpServersActionsOf(
      async () => {
        throw new Error("the host closed");
      },
      () => GENERATION,
    );

    expect(await group.readServers("agent-a")).toEqual({
      ok: false,
      failure: { phase: "read", detail: "The settings action failed." },
    });
  });
});

describe("the hook configuration action group", () => {
  it("stamps a read and a save, and reads consent from the host's answer", async () => {
    const answers: unknown[] = [
      { ok: true, value: {} },
      { ok: true, value: {} },
      { approved: true },
    ];
    const call = vi.fn(async (_action: SettingsActionName, _params: unknown) => answers.shift());
    const group = hooksActionsOf(call, () => GENERATION);

    await group.readConfig("project");
    await required(group.saveConfig)({ layer: "project", hooks: { disabled: true } });

    expect(
      await group.confirm({
        layer: "project",
        hooks: { disabled: true },
        changes: { added: 0, removed: 0, disabledChanged: true },
      }),
    ).toBe(true);

    expect(call.mock.calls).toEqual([
      ["readHooksConfig", { layer: "project", generation: GENERATION }],
      ["saveHooksConfig", { layer: "project", generation: GENERATION, hooks: { disabled: true } }],
      [
        "confirmHooksSave",
        { layer: "project", changes: { added: 0, removed: 0, disabledChanged: true } },
      ],
    ]);
  });

  it("treats every answer but an explicit approval as a refusal", async () => {
    expect(hooksConfirmationAccepted({ approved: true })).toBe(true);
    expect(hooksConfirmationAccepted({ approved: false })).toBe(false);
    expect(hooksConfirmationAccepted({ approved: "yes" })).toBe(false);
    expect(hooksConfirmationAccepted({})).toBe(false);
    expect(hooksConfirmationAccepted(null)).toBe(false);

    const group = hooksActionsOf(
      async () => {
        throw new Error("the host closed");
      },
      () => GENERATION,
    );

    expect(
      await group.confirm({
        layer: "user",
        hooks: {},
        changes: { added: 0, removed: 0, disabledChanged: false },
      }),
    ).toBe(false);
  });

  it("keeps a refused save's sentence and phase", async () => {
    const group = hooksActionsOf(
      async () => ({
        ok: false,
        failure: { phase: "save", detail: "the hooks layer is not writable (permission)" },
      }),
      () => GENERATION,
    );

    expect(await required(group.saveConfig)({ layer: "user", hooks: {} })).toEqual({
      ok: false,
      failure: { phase: "save", detail: "the hooks layer is not writable (permission)" },
    });
  });
});
