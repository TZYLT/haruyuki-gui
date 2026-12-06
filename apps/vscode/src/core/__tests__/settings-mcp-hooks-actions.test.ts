/**
 * The core child's MCP server and hook configuration actions.
 *
 * The cases pin what this module adds over the two shared factories:
 *
 * - **A write answers the store's list.** The value the page receives for a
 *   save is the list the engine reported afterwards, never the request echoed.
 * - **A refusal is an answer.** It keeps the child's sentence, and the store
 *   still holds the layer that was there before: reading again proves the write
 *   did not land, and a refused MCP write's carried list is *not* painted as a
 *   confirmed save.
 * - **The two fences run before any command leaves.** A stale generation and an
 *   MCP request for a different agent are refused without touching the port.
 * - **Secrets pass through verbatim.** The list read is returned exactly as the
 *   engine answered it, and the save sends the caller's list unchanged: no
 *   masking happens below the page.
 *
 * The engine payloads are synthetic and follow the registered contract
 * spellings; no real session content is here.
 */

import { describe, expect, it } from "vitest";

import {
  HOOKS_CONFIG_CAPABILITIES,
  MCP_SERVERS_CAPABILITIES,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";

import { CORE_SETTINGS_ACTIONS, createCoreSettingsHost } from "../settings-actions.js";
import {
  createMcpHooksSettingsRunner,
  HOOKS_LAYERS_WITH_KNOWN_ACCESS,
  isMcpHooksSettingsActionName,
  MCP_HOOKS_SETTINGS_ACTION_NAMES,
  runMcpHooksSettingsAction,
  type McpHooksSettingsRunnerDeps,
} from "../settings-mcp-hooks-actions.js";

/** The pair and generation the page is drawing. */
const SCOPE = { agentId: "agent-a", conversationId: "conversation-a" } as const;
const GENERATION = 3;

/**
 * One answered command reply.
 *
 * `data` is the payload a decoder receives: the command layer has already
 * answered an unsuccessful frame as a failure and removed the verdict from a
 * successful one, so the member named `success` is never on it.
 */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One stored server, with a secret in its environment. */
function stdioServer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "fs",
    transport: "stdio",
    command: "node",
    args: ["server.js"],
    env: { TOKEN: "s3cr3t" },
    ...overrides,
  };
}

/** One stored hook layer with a single command hook. */
function hookLayer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] }],
    ...overrides,
  };
}

/**
 * A stateful engine double: it stores what a write sends and answers reads from
 * the store, which is what lets a refusal be proved by reading again.
 *
 * @param options whether writes are refused, and with which refusal family
 * @returns the invoke port, the calls it saw and the current stored values
 */
function engine(
  options: {
    readonly refuseMcp?: string;
    readonly refuseHooks?: string;
  } = {},
): {
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  readonly calls: CommandCall[];
  readonly state: {
    servers: readonly Record<string, unknown>[];
    hookLayer: Record<string, unknown>;
  };
} {
  const calls: CommandCall[] = [];
  const state = {
    servers: [stdioServer()] as readonly Record<string, unknown>[],
    hookLayer: hookLayer(),
  };

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    if (call.capability === MCP_SERVERS_CAPABILITIES.read) {
      return answered({ servers: state.servers });
    }

    if (call.capability === MCP_SERVERS_CAPABILITIES.write) {
      if (options.refuseMcp !== undefined) {
        return answered({ success: false, servers: state.servers, error: options.refuseMcp });
      }

      state.servers = call.body["servers"] as readonly Record<string, unknown>[];

      return answered({ servers: state.servers });
    }

    if (call.capability === HOOKS_CONFIG_CAPABILITIES.read) {
      return answered({ scope: call.body["scope"], hooks: state.hookLayer });
    }

    if (call.capability === HOOKS_CONFIG_CAPABILITIES.write) {
      if (options.refuseHooks !== undefined) {
        return answered({
          success: false,
          scope: call.body["scope"],
          hooks: state.hookLayer,
          error: options.refuseHooks,
        });
      }

      state.hookLayer = call.body["hooks"] as Record<string, unknown>;

      return answered({ scope: call.body["scope"], hooks: state.hookLayer });
    }

    throw new Error(`unexpected capability in test: ${call.capability}`);
  };

  return { invoke, calls, state };
}

/** The runner over one engine double and the page's identity facts. */
function runner(deps: {
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
}): (action: string, params: unknown) => Promise<unknown | undefined> {
  const full: McpHooksSettingsRunnerDeps = {
    invoke: deps.invoke,
    generation: () => GENERATION,
    scope: () => SCOPE,
  };

  return createMcpHooksSettingsRunner(full);
}

/** Wait for one action's answer. */
async function answerOf(
  run: (action: string, params: unknown) => Promise<unknown | undefined>,
  action: string,
  params: unknown,
): Promise<Record<string, unknown>> {
  const value = await run(action, params);

  expect(value).toBeDefined();

  return value as Record<string, unknown>;
}

describe("the MCP and hook action family", () => {
  it("names only its own five verbs and refuses every other name", async () => {
    expect([...MCP_HOOKS_SETTINGS_ACTION_NAMES]).toEqual([
      "readMcpServers",
      "saveMcpServers",
      "revealMcpSecrets",
      "readHooksConfig",
      "saveHooksConfig",
    ]);

    for (const name of MCP_HOOKS_SETTINGS_ACTION_NAMES) {
      expect(isMcpHooksSettingsActionName(name)).toBe(true);
      expect(CORE_SETTINGS_ACTIONS).toContain(name);
    }

    expect(isMcpHooksSettingsActionName("readProviders")).toBe(false);
    expect(isMcpHooksSettingsActionName("confirmHooksSave")).toBe(false);

    const engineDouble = engine();
    const run = runner(engineDouble);

    expect(await run("readProviders", {})).toBeUndefined();
    expect(engineDouble.calls).toHaveLength(0);
  });

  it("states no layer's writability before the engine tries", () => {
    // The read contract carries no access field, so claiming a layer is
    // read-only would be a guess. The refusal path is the only statement.
    expect(HOOKS_LAYERS_WITH_KNOWN_ACCESS).toEqual([]);
  });
});

describe("the MCP server verbs", () => {
  it("reads one agent's list through the composed read capability", async () => {
    const engineDouble = engine();
    const run = runner(engineDouble);

    const value = await answerOf(run, "readMcpServers", {
      agentId: SCOPE.agentId,
      generation: GENERATION,
    });

    expect(value).toEqual({ ok: true, value: [stdioServer()] });
    expect(engineDouble.calls).toHaveLength(1);
    expect(engineDouble.calls[0]?.capability).toBe(MCP_SERVERS_CAPABILITIES.read);
    expect(engineDouble.calls[0]?.runtime).toEqual({
      agent_id: SCOPE.agentId,
      conversation_id: "",
    });
  });

  it("writes the whole list and answers the list the store read back", async () => {
    const engineDouble = engine();
    const run = runner(engineDouble);
    const next = [stdioServer({ command: "node2", env: { TOKEN: "s3cr3t", EXTRA: "kept" } })];

    const value = await answerOf(run, "saveMcpServers", {
      agentId: SCOPE.agentId,
      generation: GENERATION,
      servers: next,
    });

    expect(engineDouble.calls[0]?.capability).toBe(MCP_SERVERS_CAPABILITIES.write);
    expect(engineDouble.calls[0]?.body).toEqual({ servers: next });
    expect(value).toEqual({ ok: true, value: next });
  });

  it("sends the environment and header values exactly as the caller gave them", async () => {
    const engineDouble = engine();
    const run = runner(engineDouble);
    const remote = {
      name: "remote",
      transport: "http",
      url: "https://example.test/mcp",
      headers: { Authorization: "Bearer not-masked" },
    };

    await run("saveMcpServers", {
      agentId: SCOPE.agentId,
      generation: GENERATION,
      servers: [remote],
    });

    const sent = engineDouble.calls[0]?.body["servers"] as readonly Record<string, unknown>[];

    // No bullets, no placeholder: the value is the one the caller sent.
    expect(sent).toEqual([remote]);
  });

  it("keeps the engine's stored list when the write is refused", async () => {
    const engineDouble = engine({ refuseMcp: "the engine refused the list" });
    const run = runner(engineDouble);

    const refused = await answerOf(run, "saveMcpServers", {
      agentId: SCOPE.agentId,
      generation: GENERATION,
      servers: [stdioServer({ command: "node2" })],
    });

    expect(refused).toEqual({
      ok: false,
      failure: { phase: "save", detail: "the engine refused the list" },
    });

    // Reading again proves the refusal persisted nothing: the draft the save
    // carried is not what the store answers.
    const reread = await answerOf(run, "readMcpServers", {
      agentId: SCOPE.agentId,
      generation: GENERATION,
    });

    expect(reread).toEqual({ ok: true, value: [stdioServer()] });
  });

  it("shows one server's stored secrets when the page asks to reveal them", async () => {
    const engineDouble = engine();
    const run = runner(engineDouble);

    const value = await answerOf(run, "revealMcpSecrets", {
      agentId: SCOPE.agentId,
      generation: GENERATION,
      server: "fs",
    });

    expect(value).toEqual({ ok: true, value: [{ key: "TOKEN", value: "s3cr3t" }] });
    // The reveal is a read: nothing was sent to the engine's write capability.
    expect(
      engineDouble.calls.every((call) => call.capability === MCP_SERVERS_CAPABILITIES.read),
    ).toBe(true);
  });

  it("refuses a reveal for a server the store does not name", async () => {
    const run = runner(engine());

    const value = await answerOf(run, "revealMcpSecrets", {
      agentId: SCOPE.agentId,
      generation: GENERATION,
      server: "missing",
    });

    expect(value["ok"]).toBe(false);
  });

  it("refuses an agent this document is not bound to, before any command", async () => {
    const engineDouble = engine();
    const run = runner(engineDouble);

    const value = await answerOf(run, "readMcpServers", {
      agentId: "agent-b",
      generation: GENERATION,
    });

    expect(value).toEqual({
      ok: false,
      failure: { phase: "read", detail: "This settings page is not bound to that agent." },
    });
    expect(engineDouble.calls).toHaveLength(0);
  });

  it("refuses a stale generation before any command", async () => {
    const engineDouble = engine();
    const run = runner(engineDouble);

    const value = await answerOf(run, "saveMcpServers", {
      agentId: SCOPE.agentId,
      generation: GENERATION - 1,
      servers: [stdioServer()],
    });

    expect(value).toEqual({
      ok: false,
      failure: {
        phase: "save",
        detail: "The connection changed; reload the settings and try again.",
      },
    });
    expect(engineDouble.calls).toHaveLength(0);
  });
});

describe("the hook configuration verbs", () => {
  it("reads and writes one named layer, never a path", async () => {
    const engineDouble = engine();
    const run = runner(engineDouble);

    const read = await answerOf(run, "readHooksConfig", {
      layer: "project",
      generation: GENERATION,
    });

    expect(read).toEqual({ ok: true, value: hookLayer() });
    expect(engineDouble.calls[0]?.capability).toBe(HOOKS_CONFIG_CAPABILITIES.read);
    expect(engineDouble.calls[0]?.body).toEqual({ scope: "project" });
    expect(engineDouble.calls[0]?.runtime).toBeUndefined();

    const written = { PreToolUse: [{ matcher: "Bash", hooks: [] }] };
    const save = await answerOf(run, "saveHooksConfig", {
      layer: "project",
      generation: GENERATION,
      hooks: written,
    });

    expect(engineDouble.calls[1]?.capability).toBe(HOOKS_CONFIG_CAPABILITIES.write);
    expect(engineDouble.calls[1]?.body).toEqual({ scope: "project", hooks: written });
    expect(save).toEqual({ ok: true, value: written });
  });

  it("classifies an unwritable layer and leaves the stored one alone", async () => {
    const engineDouble = engine({
      refuseHooks: "hooks_config_unwritable: /home/agent/settings.json is read-only (read-only)",
    });
    const run = runner(engineDouble);

    const refused = await answerOf(run, "saveHooksConfig", {
      layer: "user",
      generation: GENERATION,
      hooks: { PreToolUse: [] },
    });

    // The engine's sentence can quote the layer's path, so the shared action
    // classifies it and answers its own fixed sentence instead.
    expect(refused).toEqual({
      ok: false,
      failure: { phase: "save", detail: "the hooks layer is not writable (read-only)" },
    });

    const reread = await answerOf(run, "readHooksConfig", {
      layer: "user",
      generation: GENERATION,
    });

    expect(reread).toEqual({ ok: true, value: hookLayer() });
  });

  it("refuses a layer outside the three scopes, before any command", async () => {
    const engineDouble = engine();
    const run = runner(engineDouble);

    const value = await answerOf(run, "readHooksConfig", {
      layer: "global",
      generation: GENERATION,
    });

    expect(value["ok"]).toBe(false);
    expect(engineDouble.calls).toHaveLength(0);
  });

  it("refuses a stale generation before any command", async () => {
    const engineDouble = engine();
    const run = runner(engineDouble);

    const value = await answerOf(run, "saveHooksConfig", {
      layer: "user",
      generation: GENERATION + 1,
      hooks: {},
    });

    expect(value["ok"]).toBe(false);
    expect(engineDouble.calls).toHaveLength(0);
  });
});

describe("the settings host's registration of the family", () => {
  it("answers a family action through the child's command port", async () => {
    const engineDouble = engine();
    const replies: unknown[] = [];

    const host = createCoreSettingsHost({
      invoke: engineDouble.invoke,
      changes: { subscribe: () => () => undefined },
      generation: () => GENERATION,
      scope: () => SCOPE,
      reply: (message) => replies.push(message),
    });

    host.handle(
      JSON.stringify({
        kind: "settings.action",
        requestId: "req-1",
        action: "readMcpServers",
        params: { agentId: SCOPE.agentId, generation: GENERATION },
      }),
    );

    for (let attempt = 0; attempt < 200 && replies.length === 0; attempt += 1) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 1);
      });
    }

    expect(replies[0]).toMatchObject({
      kind: "settings.action.result",
      value: { ok: true, value: [stdioServer()] },
    });

    host.dispose();
  });

  it("does not own a name outside the family, even when the runner is called directly", async () => {
    const engineDouble = engine();
    const deps: McpHooksSettingsRunnerDeps = {
      invoke: engineDouble.invoke,
      generation: () => GENERATION,
      scope: () => SCOPE,
    };

    expect(await runMcpHooksSettingsAction(deps, "readProviders", {})).toBeUndefined();
    expect(engineDouble.calls).toHaveLength(0);
  });
});
