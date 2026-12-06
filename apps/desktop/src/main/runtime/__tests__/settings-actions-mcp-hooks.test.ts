/**
 * The desktop's MCP-server and hooks-configuration verbs.
 *
 * The cases here prove the four things a page cannot check for itself:
 *
 * - **The seam.** Each verb reaches the engine through the shared action's own
 *   capability, with the runtime the agent-scoped wire needs.
 * - **The fence.** Another pair, another connection or a claim that did not
 *   verify is refused before any command is sent; the recorded port is the
 *   evidence, because a refusal that still sent would be the bug.
 * - **The read-back.** A save answers the list or layer the engine reported
 *   afterwards, and a refusal answers the one still stored beside the engine's
 *   own sentence.
 * - **The secret rule.** A list crosses unchanged in both directions, so a
 *   reader's edit of one row writes back a stored secret it never saw, and the
 *   reveal is answered from the list this connection read rather than a second
 *   engine call.
 */

import { describe, expect, it } from "vitest";

import {
  HOOKS_CONFIG_CAPABILITIES,
  MCP_SERVERS_CAPABILITIES,
  type CommandReply,
  type CommandRequest,
  type CommandResult,
} from "@haruyuki/core";

import { createMcpHooksVerbs } from "../settings-actions-mcp-hooks.js";
import { actionsFor } from "./settings-actions-fixtures.js";

const SCOPE = { agentId: "agent-1", conversationId: "default" } as const;

/** One recorded command port. */
function portOf(reply: (request: CommandRequest) => CommandResult) {
  const calls: CommandRequest[] = [];

  return {
    calls,
    send: async (request: CommandRequest): Promise<CommandResult> => {
      calls.push(request);

      return reply(request);
    },
  };
}

/**
 * An answered command.
 *
 * `data` is the payload a decoder receives: the command layer has already
 * answered an unsuccessful frame as a failure and removed the verdict from a
 * successful one, so the member named `success` is never on it.
 */
function answer(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** The verbs over one port, with a generation the caller can move. */
function verbsFor(
  send: (request: CommandRequest) => Promise<CommandResult>,
  generation = 7,
): ReturnType<typeof createMcpHooksVerbs> & { readonly generation: { value: number } } {
  const serving = { value: generation };
  const verbs = createMcpHooksVerbs({
    send,
    generation: () => serving.value,
    currentScope: () => SCOPE,
  });

  return Object.assign(verbs, { generation: serving });
}

/** One stored stdio server carrying a secret nobody edited. */
function stdioServer() {
  return {
    name: "local-tools",
    transport: "stdio" as const,
    command: "node",
    args: ["--message", "hello world"],
    env: { API_TOKEN: "token-plain-value" },
  };
}

/** One stored remote server carrying a header. */
function remoteServer() {
  return {
    name: "remote-tools",
    transport: "http" as const,
    url: "http://127.0.0.1:4400/mcp",
    headers: { Authorization: "Bearer header-plain-value" },
  };
}

/** One stored hooks layer. */
function storedLayer() {
  return {
    PreToolUse: [{ matcher: "*", hooks: [{ type: "command" as const, command: "echo old" }] }],
  };
}

describe("the MCP server verbs", () => {
  it("reads one agent's list and carries env and headers verbatim", async () => {
    const list = [stdioServer(), remoteServer()];
    const rig = portOf(() => answer({ servers: list }));
    const verbs = verbsFor(rig.send);

    const result = await verbs.mcpServers.readServers(SCOPE, 7);

    expect(result).toEqual({ ok: true, value: list });
    expect(rig.calls).toHaveLength(1);
    expect(rig.calls[0]?.capability).toBe(MCP_SERVERS_CAPABILITIES.read);
    expect(rig.calls[0]?.runtime?.agent_id).toBe("agent-1");
    // The list is the engine's answer, not a projection: the secret is here and
    // masking is the surface's display rule.
    expect(result.ok && (result.value[0] as { env?: Record<string, string> }).env).toEqual({
      API_TOKEN: "token-plain-value",
    });
  });

  it("answers a save with the list the engine reported it holds", async () => {
    const saved = [{ ...stdioServer(), name: "renamed-tools" }, remoteServer()];
    const rig = portOf(() => answer({ servers: saved }));
    const verbs = verbsFor(rig.send);

    const result = await verbs.mcpServers.saveServers(
      SCOPE,
      [{ ...stdioServer(), name: "renamed-tools" }, remoteServer()],
      7,
    );

    expect(result).toEqual({ ok: true, value: saved });
    expect(rig.calls[0]?.capability).toBe(MCP_SERVERS_CAPABILITIES.write);
    expect(rig.calls[0]?.body).toMatchObject({
      servers: [
        { name: "renamed-tools", env: { API_TOKEN: "token-plain-value" } },
        { name: "remote-tools", headers: { Authorization: "Bearer header-plain-value" } },
      ],
    });
  });

  it("keeps the stored list and the engine's sentence when the store refuses a save", async () => {
    const list = [stdioServer(), remoteServer()];
    let next: CommandResult = answer({ servers: list });
    const rig = portOf(() => next);
    const verbs = verbsFor(rig.send);

    await verbs.mcpServers.readServers(SCOPE, 7);

    next = answer({
      success: false,
      servers: list,
      error: "the engine refused the write: duplicate name",
    });

    const refused = await verbs.mcpServers.saveServers(SCOPE, [stdioServer(), remoteServer()], 7);

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.failure).toEqual({
      phase: "save",
      detail: "the engine refused the write: duplicate name",
    });
    expect(refused.stored).toEqual(list);

    // The refusal did not replace what the engine holds, so a later reveal still
    // shows the stored secret rather than the draft that was refused.
    const before = rig.calls.length;
    const revealed = await verbs.mcpServers.revealSecrets(SCOPE, "local-tools", 7);

    expect(rig.calls).toHaveLength(before);
    expect(revealed).toEqual({
      ok: true,
      value: [{ key: "API_TOKEN", value: "token-plain-value" }],
    });
  });

  it("reveals the values the read carried without a second engine call", async () => {
    const rig = portOf(() => answer({ servers: [stdioServer(), remoteServer()] }));
    const verbs = verbsFor(rig.send);

    await verbs.mcpServers.readServers(SCOPE, 7);
    const sent = rig.calls.length;

    const local = await verbs.mcpServers.revealSecrets(SCOPE, "local-tools", 7);
    const remote = await verbs.mcpServers.revealSecrets(SCOPE, "remote-tools", 7);

    expect(rig.calls).toHaveLength(sent);
    expect(local).toEqual({ ok: true, value: [{ key: "API_TOKEN", value: "token-plain-value" }] });
    expect(remote).toEqual({
      ok: true,
      value: [{ key: "Authorization", value: "Bearer header-plain-value" }],
    });
  });

  it("refuses a reveal before the list was read on this connection", async () => {
    const rig = portOf(() => answer({ servers: [] }));
    const verbs = verbsFor(rig.send);

    const refused = await verbs.mcpServers.revealSecrets(SCOPE, "local-tools", 7);

    expect(refused.ok).toBe(false);
    expect(rig.calls).toHaveLength(0);
  });

  it("refuses another pair, another generation and an unverified claim before sending", async () => {
    const rig = portOf(() => answer({ servers: [] }));
    const verbs = verbsFor(rig.send);

    const otherPair = await verbs.mcpServers.readServers(
      { agentId: "agent-2", conversationId: "default" },
      7,
    );
    const otherConnection = await verbs.mcpServers.readServers(SCOPE, 6);
    const refusedClaim = await verbs.mcpServers.readServers(SCOPE, 7, null);

    expect(otherPair.ok).toBe(false);
    expect(otherConnection.ok).toBe(false);
    expect(refusedClaim.ok).toBe(false);
    expect(rig.calls).toHaveLength(0);

    // The save path is fenced by the same rule, so a stale page cannot write.
    const staleSave = await verbs.mcpServers.saveServers(SCOPE, [stdioServer()], 6);

    expect(staleSave.ok).toBe(false);
    expect(rig.calls).toHaveLength(0);
  });

  it("accepts a claim that resolved to the pair this window shows", async () => {
    const rig = portOf(() => answer({ servers: [] }));
    const verbs = verbsFor(rig.send);

    const result = await verbs.mcpServers.readServers(SCOPE, 7, SCOPE);

    expect(result).toEqual({ ok: true, value: [] });
    expect(rig.calls).toHaveLength(1);
  });
});

describe("the hooks configuration verbs", () => {
  it("reads one layer and answers the layer the engine reported", async () => {
    const layer = storedLayer();
    const rig = portOf(() => answer({ scope: "user", hooks: layer }));
    const verbs = verbsFor(rig.send);

    const result = await verbs.hooks.readConfig(SCOPE, "user", 7);

    expect(result).toEqual({ ok: true, value: layer });
    expect(rig.calls[0]?.capability).toBe(HOOKS_CONFIG_CAPABILITIES.read);
    expect(rig.calls[0]?.body).toEqual({ scope: "user" });
  });

  it("names the layer and never a path, and answers the layer read back", async () => {
    const written = { Stop: [{ hooks: [{ type: "prompt" as const, prompt: "summarize" }] }] };
    const rig = portOf(() => answer({ scope: "project-local", hooks: written }));
    const verbs = verbsFor(rig.send);

    const result = await verbs.hooks.saveConfig(SCOPE, "project-local", written, 7);

    expect(result).toEqual({ ok: true, value: written });
    expect(rig.calls[0]?.capability).toBe(HOOKS_CONFIG_CAPABILITIES.write);
    expect(rig.calls[0]?.body).toEqual({ scope: "project-local", hooks: written });
    expect(rig.calls[0]?.body).not.toHaveProperty("path");
  });

  it("keeps the stored layer and a path-free sentence when the engine refuses a write", async () => {
    const stored = storedLayer();
    const rig = portOf(() =>
      answer({
        success: false,
        scope: "user",
        hooks: stored,
        error: "invalid_hooks_config: /home/someone/.haruyuki/settings.json",
      }),
    );
    const verbs = verbsFor(rig.send);

    const refused = await verbs.hooks.saveConfig(SCOPE, "user", {}, 7);

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.stored).toEqual(stored);
    expect(refused.failure.phase).toBe("save");
    // The engine's sentence can quote the resolved file, so it is classified and
    // dropped rather than repeated on this surface.
    expect(refused.failure.detail).not.toContain("/home/someone");
    expect(refused.failure.detail).toBe("the engine refused this hooks layer as invalid");
  });

  it("refuses a stale connection before any engine call", async () => {
    const rig = portOf(() => answer({ scope: "user", hooks: {} }));
    const verbs = verbsFor(rig.send);

    const stale = await verbs.hooks.readConfig(SCOPE, "user", 6);

    expect(stale.ok).toBe(false);
    expect(rig.calls).toHaveLength(0);
  });
});

describe("the composed settings action set", () => {
  it("hands the MCP and hooks verbs the same command path as every other verb", async () => {
    const { rig, actions } = actionsFor((call): CommandReply => {
      if (call.capability === MCP_SERVERS_CAPABILITIES.read) {
        return {
          ok: true,
          completion: "answered",
          data: { servers: [stdioServer()] },
        };
      }

      if (call.capability === HOOKS_CONFIG_CAPABILITIES.read) {
        return {
          ok: true,
          completion: "answered",
          data: { scope: "user", hooks: storedLayer() },
        };
      }

      return { ok: false, code: "REJECTED", detail: "unexpected capability" };
    });

    const mcp = await actions.mcpServers.readServers(SCOPE, 7, SCOPE);
    const hooks = await actions.hooks.readConfig(SCOPE, "user", 7, SCOPE);

    expect(mcp).toEqual({ ok: true, value: [stdioServer()] });
    expect(hooks).toEqual({ ok: true, value: storedLayer() });
    expect(rig.calls.map((call) => call.capability)).toEqual([
      MCP_SERVERS_CAPABILITIES.read,
      HOOKS_CONFIG_CAPABILITIES.read,
    ]);
    // The agent-scoped wire receives the agent the request named, carried on the
    // runtime this command port builds.
    expect(rig.calls[0]?.runtime?.agent_id).toBe(SCOPE.agentId);
  });
});
