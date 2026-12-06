/**
 * The MCP-server and hooks-configuration payloads at the settings IPC boundary.
 *
 * What this file proves, in the order a request travels:
 *
 * - **The family table.** The verbs the registrar routes are exactly the ones the
 *   channel publishes, so a name added on one side only is caught here.
 * - **The decode.** A request without a pair or a generation, with a missing list,
 *   or with a hooks layer that is really a path is refused in the page's own
 *   failure shape, and a request that names a `path` at all is refused rather
 *   than ignored.
 * - **The fence before the engine.** A stale generation or a claim that did not
 *   verify is refused by the verbs before the recorded port sees anything.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandRequest, CommandResult, McpServerConfig } from "@haruyuki/core";

import {
  HOOKS_SETTINGS_ACTION_NAMES,
  MCP_SETTINGS_ACTION_NAMES,
  SETTINGS_ACTION_NAMES,
  type SettingsRevealedSecret,
} from "../../../shared/channels/settings.js";
import type { McpHooksVerbSet } from "../settings-actions-mcp-hooks.js";
import { createMcpHooksVerbs } from "../settings-actions-mcp-hooks.js";
import {
  MCP_HOOKS_SETTINGS_ACTION_NAMES,
  isMcpHooksSettingsAction,
  runMcpHooksSettingsAction,
} from "../settings-actions-mcp-hooks-ipc.js";

const SCOPE = { agentId: "agent-1", conversationId: "default" } as const;

/** The shapes the helper answers with, for a reader who wants the failure arm. */
interface Failure {
  readonly ok: false;
  readonly failure: { readonly phase: "read" | "save"; readonly detail: string };
}

/** One fake verb group whose calls are recorded. */
function fakeVerbs(): McpHooksVerbSet & {
  readonly calls: string[];
} {
  const calls: string[] = [];

  return {
    calls,
    mcpServers: {
      readServers: async () => {
        calls.push("readServers");

        return { ok: true as const, value: [] as readonly McpServerConfig[] };
      },
      saveServers: async () => {
        calls.push("saveServers");

        return { ok: true as const, value: [] as readonly McpServerConfig[] };
      },
      revealSecrets: async () => {
        calls.push("revealSecrets");

        return { ok: true as const, value: [] as readonly SettingsRevealedSecret[] };
      },
    },
    hooks: {
      readConfig: async () => {
        calls.push("readConfig");

        return { ok: true as const, value: {} };
      },
      saveConfig: async () => {
        calls.push("saveConfig");

        return { ok: true as const, value: {} };
      },
    },
  };
}

describe("the routed family", () => {
  it("is exactly the verbs the settings channel publishes", () => {
    expect([...MCP_HOOKS_SETTINGS_ACTION_NAMES]).toEqual([
      ...MCP_SETTINGS_ACTION_NAMES,
      ...HOOKS_SETTINGS_ACTION_NAMES,
    ]);

    for (const action of MCP_HOOKS_SETTINGS_ACTION_NAMES) {
      expect(SETTINGS_ACTION_NAMES).toContain(action);
      expect(isMcpHooksSettingsAction(action)).toBe(true);
    }

    expect(isMcpHooksSettingsAction("mcpSomethingElse")).toBe(false);
  });
});

describe("the payload decoder", () => {
  it("refuses a request that is not an object", async () => {
    const verbs = fakeVerbs();

    expect(await runMcpHooksSettingsAction(verbs, "mcpReadServers", null)).toMatchObject({
      ok: false,
      failure: { phase: "read" },
    } as Failure);
    expect(verbs.calls).toEqual([]);
  });

  it("requires the pair and the generation every settings request carries", async () => {
    const verbs = fakeVerbs();

    const noPair = await runMcpHooksSettingsAction(verbs, "mcpReadServers", {
      generation: 3,
    });
    const noGeneration = await runMcpHooksSettingsAction(verbs, "hooksSaveConfig", {
      scope: SCOPE,
      layer: "user",
      hooks: {},
    });

    expect(noPair).toMatchObject({ ok: false, failure: { phase: "read" } } as Failure);
    expect(noGeneration).toMatchObject({ ok: false, failure: { phase: "save" } } as Failure);
    expect(verbs.calls).toEqual([]);
  });

  it("refuses a save with no list and a reveal with no server name", async () => {
    const verbs = fakeVerbs();

    const noList = await runMcpHooksSettingsAction(verbs, "mcpSaveServers", {
      scope: SCOPE,
      generation: 3,
    });
    const noServer = await runMcpHooksSettingsAction(verbs, "mcpRevealSecrets", {
      scope: SCOPE,
      generation: 3,
    });

    expect(noList).toMatchObject({ ok: false, failure: { phase: "save" } } as Failure);
    expect(noServer).toMatchObject({ ok: false, failure: { phase: "read" } } as Failure);
    expect(verbs.calls).toEqual([]);
  });

  it("refuses a layer that is not one of the engine's three, and any path field", async () => {
    const verbs = fakeVerbs();

    const pathLayer = await runMcpHooksSettingsAction(verbs, "hooksReadConfig", {
      scope: SCOPE,
      generation: 3,
      layer: "/home/someone/.haruyuki/settings.json",
    });
    const pathField = await runMcpHooksSettingsAction(verbs, "hooksSaveConfig", {
      scope: SCOPE,
      generation: 3,
      layer: "user",
      hooks: {},
      path: "/home/someone/.haruyuki/settings.json",
    });

    expect(pathLayer).toMatchObject({ ok: false, failure: { phase: "read" } } as Failure);
    expect(pathField).toMatchObject({ ok: false, failure: { phase: "save" } } as Failure);
    expect(verbs.calls).toEqual([]);
  });

  it("routes each verb with the pair and generation it decoded", async () => {
    const verbs = fakeVerbs();
    const spies = {
      readServers: vi.fn(verbs.mcpServers.readServers),
      saveServers: vi.fn(verbs.mcpServers.saveServers),
      revealSecrets: vi.fn(verbs.mcpServers.revealSecrets),
      readConfig: vi.fn(verbs.hooks.readConfig),
      saveConfig: vi.fn(verbs.hooks.saveConfig),
    };
    const group: McpHooksVerbSet = { mcpServers: spies, hooks: spies };

    await runMcpHooksSettingsAction(group, "mcpSaveServers", {
      scope: SCOPE,
      generation: 4,
      servers: [],
    });
    await runMcpHooksSettingsAction(
      group,
      "mcpRevealSecrets",
      { scope: SCOPE, generation: 4, server: "local-tools" },
      SCOPE,
    );
    await runMcpHooksSettingsAction(group, "hooksSaveConfig", {
      scope: SCOPE,
      generation: 4,
      layer: "project",
      hooks: {},
    });

    expect(spies.saveServers).toHaveBeenCalledWith(SCOPE, [], 4, undefined);
    expect(spies.revealSecrets).toHaveBeenCalledWith(SCOPE, "local-tools", 4, SCOPE);
    expect(spies.saveConfig).toHaveBeenCalledWith(SCOPE, "project", {}, 4, undefined);
  });
});

describe("the fence before the engine", () => {
  /** A recorded port over the real verbs. */
  function realVerbs() {
    const calls: CommandRequest[] = [];
    const verbs = createMcpHooksVerbs({
      send: async (request: CommandRequest): Promise<CommandResult> => {
        calls.push(request);

        return {
          ok: true,
          data: { success: true, servers: [], scope: "user", hooks: {} },
          raw: null,
        };
      },
      generation: () => 3,
      currentScope: () => SCOPE,
    });

    return { calls, verbs };
  }

  it("refuses a stale generation and a claim that did not verify before sending", async () => {
    const { calls, verbs } = realVerbs();

    const stale = await runMcpHooksSettingsAction(
      verbs,
      "mcpReadServers",
      { scope: SCOPE, generation: 2 },
      undefined,
    );
    const unverified = await runMcpHooksSettingsAction(
      verbs,
      "mcpSaveServers",
      { scope: SCOPE, generation: 3, servers: [] },
      null,
    );

    expect(stale).toMatchObject({ ok: false, failure: { phase: "read" } } as Failure);
    expect(unverified).toMatchObject({ ok: false, failure: { phase: "save" } } as Failure);
    expect(calls).toEqual([]);
  });

  it("sends an accepted request with the pair this window serves", async () => {
    const { calls, verbs } = realVerbs();

    const answer = await runMcpHooksSettingsAction(verbs, "hooksReadConfig", {
      scope: SCOPE,
      generation: 3,
      layer: "user",
    });

    expect(answer).toEqual({ ok: true, value: {} });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({ scope: "user" });
  });
});
