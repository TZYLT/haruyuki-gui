/**
 * The panel's `/config mcp` and `/config hooks` words.
 *
 * The cases pin what this dispatcher can get wrong on its own:
 *
 * - the paths it advertises and the words it refuses with a truthful reason;
 * - the settings requests it builds: the page's action family, this panel's
 *   agent and the generation the live connection states at press time;
 * - the order of a write: read the engine's list or layer, then replace it whole,
 *   and print the engine's own read-back;
 * - the hooks consent: the host's native question runs before a save, and a
 *   declined answer sends nothing at all;
 * - secrets: the list read carries them verbatim and an untouched row is written
 *   back unchanged, while the receipt prints counts and never a value.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandReply } from "@haruyuki/core";
import type { Settled } from "@haruyuki/ui";

import type { AgentCommandConnectionSource } from "../agent-command-wire.js";
import type { SettingsCommandCaller } from "../settings-command-client.js";
import type { SettingsHooksConfirmation } from "../settings-hooks-confirm.js";
import {
  SETTINGS_MCP_HOOKS_COMMAND_ACTION_PATHS,
  SETTINGS_MCP_HOOKS_COMMAND_PATHS,
  createSettingsMcpHooksCommandOwner,
} from "../settings-mcp-hooks-command.js";

const SCOPE = { agentId: "agent-ada", conversationId: "conv-1" } as const;
const SCOPE_TEXT = `${SCOPE.agentId}/${SCOPE.conversationId}`;
const HOME = "home-a";
const GENERATION = 2;

/** One stdio server, with an environment value the receipt must not print. */
const FILESYSTEM = {
  name: "filesystem",
  transport: "stdio" as const,
  command: "npx",
  args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
  env: { FILESYSTEM_TOKEN: "env-s3cret" },
};

/** One remote server, with a header value the receipt must not print. */
const NOTION = {
  name: "notion",
  transport: "http" as const,
  url: "https://mcp.notion.com/mcp",
  headers: { Authorization: "Bearer s3cret-value" },
};

/** One stored hooks layer. */
const HOOKS_BASELINE = {
  PreToolUse: [
    {
      matcher: "Bash",
      hooks: [{ type: "command" as const, command: "echo before" }],
    },
  ],
};

/** A stored layer a save answers with, one entry wider than the request. */
const HOOKS_READBACK = {
  ...HOOKS_BASELINE,
  Stop: [{ hooks: [{ type: "prompt" as const, prompt: "summarise the turn" }] }],
};

/** One recorded settings request. */
interface RecordedCall {
  readonly action: string;
  readonly params: unknown;
  readonly phase: string;
}

/**
 * Build a dispatcher over a fake settings caller.
 *
 * @param answers the settled shapes the caller answers, keyed by action
 * @param options the confirmation's answer and the connection's phase
 * @returns the dispatch, the recorded calls and the confirm spy
 */
function dispatchOf(
  answers: Readonly<Record<string, readonly Settled<unknown>[]>>,
  options: { readonly approved?: boolean; readonly phase?: string } = {},
) {
  const queues = new Map<string, Settled<unknown>[]>(
    Object.entries(answers).map(([action, values]) => [action, [...values]]),
  );
  const calls: RecordedCall[] = [];

  const call = <T>(
    action: string,
    params: unknown,
    phase: "read" | "save",
  ): Promise<Settled<T>> => {
    calls.push({ action, params, phase });

    const queue = queues.get(action);
    const answer = queue?.shift();

    if (answer === undefined) throw new Error(`unexpected request: ${action}`);

    return Promise.resolve(answer as Settled<T>);
  };

  const connection = { home: HOME, generation: GENERATION, phase: options.phase ?? "connected" };
  const source: AgentCommandConnectionSource = { connection: () => connection };
  const confirm = vi.fn(async (_request: SettingsHooksConfirmation) => options.approved !== false);

  const owner = createSettingsMcpHooksCommandOwner({
    source,
    call: call as SettingsCommandCaller,
    confirm,
  });
  const dispatch = owner.current();

  return { owner, dispatch, calls, confirm };
}

/** @param action one action name @returns the calls that carried it */
function callsFor(calls: readonly RecordedCall[], action: string): readonly RecordedCall[] {
  return calls.filter((entry) => entry.action === action);
}

/** Assert one reply is a refusal carrying a sentence. */
function refusedWith(reply: CommandReply): string {
  if (reply.ok) throw new Error("expected the reply to be a refusal");

  expect(reply.code).toBe("REJECTED");

  return reply.engineText ?? reply.detail ?? "";
}

describe("the advertised words", () => {
  it("carries exactly the two canonical paths the tree declares", () => {
    const { dispatch } = dispatchOf({});

    for (const path of Object.values(SETTINGS_MCP_HOOKS_COMMAND_PATHS)) {
      expect(dispatch.handles(path), path).toBe(true);
    }

    for (const path of ["config", "config mcp add", "config secret", "mcp", "hooks"]) {
      expect(dispatch.handles(path), path).toBe(false);
    }

    expect(SETTINGS_MCP_HOOKS_COMMAND_ACTION_PATHS).toEqual(["config mcp", "config hooks"]);
  });

  it("refuses a path it does not carry", async () => {
    const { dispatch, calls } = dispatchOf({});
    const reply = await dispatch.run(SCOPE, "config mcp list", "");

    expect(refusedWith(reply)).toContain("does not carry");
    expect(calls).toHaveLength(0);
  });
});

describe("the MCP word", () => {
  it("lists the stored servers and never prints a secret value", async () => {
    const { dispatch, calls } = dispatchOf({
      readMcpServers: [{ ok: true, value: [NOTION, FILESYSTEM] }],
    });
    const reply = await dispatch.run(SCOPE, "config mcp", "");

    expect(reply.ok).toBe(true);

    const output =
      reply.ok && reply.completion === "answered" ? (reply.data as { output: string }).output : "";

    expect(output).toContain(`MCP servers for ${SCOPE_TEXT}: 2 stored`);
    expect(output).toContain("1. notion (http) https://mcp.notion.com/mcp");
    expect(output).toContain("2. filesystem (stdio) npx");
    expect(output).toContain("values not printed");
    expect(output).not.toContain("s3cret-value");
    expect(output).not.toContain("env-s3cret");

    expect(calls).toEqual([
      {
        action: "readMcpServers",
        params: { agentId: SCOPE.agentId, generation: GENERATION },
        phase: "read",
      },
    ]);
  });

  it("adds one server through the page's whole-list save and prints the read-back", async () => {
    const { dispatch, calls } = dispatchOf({
      readMcpServers: [{ ok: true, value: [FILESYSTEM] }],
      saveMcpServers: [{ ok: true, value: [FILESYSTEM, NOTION] }],
    });

    const reply = await dispatch.run(
      SCOPE,
      "config mcp",
      'add --transport http notion https://mcp.notion.com/mcp --header "Authorization: Bearer s3cret-value"',
    );

    expect(reply.ok).toBe(true);

    const output =
      reply.ok && reply.completion === "answered" ? (reply.data as { output: string }).output : "";

    expect(output).toContain('added MCP server "notion" (http)');
    expect(output).toContain("read back from the engine:");
    expect(output).toContain("the engine now reads 2 servers");
    expect(output).not.toContain("s3cret-value");

    expect(calls.map((entry) => entry.action)).toEqual(["readMcpServers", "saveMcpServers"]);
    expect(callsFor(calls, "saveMcpServers")[0]?.params).toEqual({
      agentId: SCOPE.agentId,
      generation: GENERATION,
      servers: [FILESYSTEM, NOTION],
    });
  });

  it("writes an untouched row back with its secret unchanged", async () => {
    const added = NOTION;
    const { dispatch, calls } = dispatchOf({
      readMcpServers: [{ ok: true, value: [FILESYSTEM] }],
      saveMcpServers: [{ ok: true, value: [FILESYSTEM, added] }],
    });

    await dispatch.run(
      SCOPE,
      "config mcp",
      "add --transport http notion https://mcp.notion.com/mcp",
    );

    const saved = callsFor(calls, "saveMcpServers")[0]?.params as
      { readonly servers: readonly Record<string, unknown>[] } | undefined;

    expect(saved?.servers[0]).toEqual(FILESYSTEM);
    expect((saved?.servers[0]?.["env"] as Record<string, string>)["FILESYSTEM_TOKEN"]).toBe(
      "env-s3cret",
    );
  });

  it("removes one server with the same whole-list save", async () => {
    const { dispatch, calls } = dispatchOf({
      readMcpServers: [{ ok: true, value: [NOTION, FILESYSTEM] }],
      saveMcpServers: [{ ok: true, value: [FILESYSTEM] }],
    });

    const reply = await dispatch.run(SCOPE, "config mcp", "remove notion");

    expect(reply.ok).toBe(true);
    expect(callsFor(calls, "saveMcpServers")[0]?.params).toMatchObject({ servers: [FILESYSTEM] });
  });

  it("ends a refused save as refused with the engine's sentence", async () => {
    const { dispatch, calls } = dispatchOf({
      readMcpServers: [{ ok: true, value: [FILESYSTEM] }],
      saveMcpServers: [
        {
          ok: false,
          failure: { phase: "save", detail: "the engine rejected the server list" },
        },
      ],
    });

    const reply = await dispatch.run(SCOPE, "config mcp", "add --transport stdio extra npx -y pkg");

    expect(refusedWith(reply)).toBe("the engine rejected the server list");
    expect(calls.map((entry) => entry.action)).toEqual(["readMcpServers", "saveMcpServers"]);
  });

  it("refuses a duplicate add and an unknown remove without writing", async () => {
    const duplicate = dispatchOf({ readMcpServers: [{ ok: true, value: [FILESYSTEM] }] });
    const duplicateReply = await duplicate.dispatch.run(
      SCOPE,
      "config mcp",
      "add --transport stdio filesystem ls",
    );

    expect(refusedWith(duplicateReply)).toContain("already has a server named");
    expect(callsFor(duplicate.calls, "saveMcpServers")).toHaveLength(0);

    const missing = dispatchOf({ readMcpServers: [{ ok: true, value: [FILESYSTEM] }] });
    const missingReply = await missing.dispatch.run(SCOPE, "config mcp", "remove notion");

    expect(refusedWith(missingReply)).toContain("stored: filesystem");
    expect(callsFor(missing.calls, "saveMcpServers")).toHaveLength(0);
  });

  it("refuses the words no committed settings verb backs, naming the reason", async () => {
    for (const [args, sentence] of [
      ["connect notion", "no committed settings verb connects an MCP server"],
      ["check notion", "no committed settings verb connects an MCP server"],
      ["tools notion", "enabling or disabling one server's tools"],
      ["reveal notion", "never prints a secret"],
    ] as const) {
      const { dispatch, calls } = dispatchOf({});
      const reply = await dispatch.run(SCOPE, "config mcp", args);

      expect(refusedWith(reply), args).toContain(sentence);
      expect(calls, args).toHaveLength(0);
    }
  });

  it("refuses --auth-env and malformed lines without a request", async () => {
    const auth = dispatchOf({});
    const authReply = await auth.dispatch.run(
      SCOPE,
      "config mcp",
      "add --transport http api https://example.test/mcp --auth-env MCP_TOKEN",
    );

    expect(refusedWith(authReply)).toContain("--auth-env is not offered");
    expect(auth.calls).toHaveLength(0);

    for (const line of [
      'add --transport http "unclosed',
      'add --transport stdio filesystem npx --header "A: b"',
      "add --transport http api https://example.test/mcp --env A=b",
    ]) {
      const { dispatch, calls } = dispatchOf({});
      const reply = await dispatch.run(SCOPE, "config mcp", line);

      expect(reply.ok, line).toBe(false);
      expect(calls, line).toHaveLength(0);
    }
  });

  it("reads the generation at press time, not at build time", async () => {
    const answers = {
      readMcpServers: [
        { ok: true, value: [] },
        { ok: true, value: [] },
      ],
    };
    const calls: RecordedCall[] = [];
    const queues = new Map(
      Object.entries(answers).map(([action, values]) => [action, [...values]]),
    );
    let connection = { home: HOME, generation: GENERATION, phase: "connected" };

    const owner = createSettingsMcpHooksCommandOwner({
      source: { connection: () => connection },
      call: (<T>(action: string, params: unknown, phase: "read" | "save") => {
        calls.push({ action, params, phase });

        return Promise.resolve(queues.get(action)?.shift() as Settled<T>);
      }) as SettingsCommandCaller,
      confirm: vi.fn(async () => true),
    });

    await owner.current().run(SCOPE, "config mcp", "");
    connection = { home: "home-b", generation: 3, phase: "connected" };
    await owner.current().run(SCOPE, "config mcp", "");

    expect(calls.map((entry) => (entry.params as { generation: number }).generation)).toEqual([
      GENERATION,
      3,
    ]);
  });

  it("refuses nothing when the engine is not connected", async () => {
    const { dispatch, calls } = dispatchOf({}, { phase: "disconnected" });
    const reply = await dispatch.run(SCOPE, "config mcp", "");

    expect(refusedWith(reply)).toContain("engine is not connected");
    expect(calls).toHaveLength(0);
  });
});

describe("the hooks word", () => {
  it("reads the three layers in selector order", async () => {
    const { dispatch, calls } = dispatchOf({
      readHooksConfig: [
        { ok: true, value: HOOKS_BASELINE },
        { ok: false, failure: { phase: "read", detail: "the project layer is unreadable" } },
        { ok: true, value: {} },
      ],
    });

    const reply = await dispatch.run(SCOPE, "config hooks", "");

    expect(reply.ok).toBe(true);

    const output =
      reply.ok && reply.completion === "answered" ? (reply.data as { output: string }).output : "";

    expect(output).toContain("hooks configuration layers, read from the engine:");
    expect(output).toContain("user: 1 event entry, 1 hook, enabled");
    expect(output).toContain("project: not read: the project layer is unreadable");
    expect(output).toContain("project-local: 0 event entries, 0 hooks, enabled");

    expect(calls.map((entry) => (entry.params as { layer: string }).layer)).toEqual([
      "user",
      "project",
      "project-local",
    ]);
  });

  it("reads one layer and prints the stored object", async () => {
    const { dispatch, calls } = dispatchOf({
      readHooksConfig: [{ ok: true, value: HOOKS_BASELINE }],
    });
    const reply = await dispatch.run(SCOPE, "config hooks", "get user");

    expect(reply.ok).toBe(true);

    const output =
      reply.ok && reply.completion === "answered" ? (reply.data as { output: string }).output : "";

    expect(output).toContain("hooks layer user: 1 event entry, 1 hook, enabled");
    expect(output).toContain('"command": "echo before"');

    expect(calls[0]).toEqual({
      action: "readHooksConfig",
      params: { layer: "user", generation: GENERATION },
      phase: "read",
    });
  });

  it("asks the host's confirmation, then saves and prints the read-back", async () => {
    const { dispatch, calls, confirm } = dispatchOf({
      readHooksConfig: [{ ok: true, value: HOOKS_BASELINE }],
      saveHooksConfig: [{ ok: true, value: HOOKS_READBACK }],
    });

    const reply = await dispatch.run(
      SCOPE,
      "config hooks",
      'save user {"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"echo before"}]}],"Stop":[{"hooks":[{"type":"prompt","prompt":"summarise the turn"}]}]}',
    );

    expect(confirm).toHaveBeenCalledTimes(1);

    const asked = confirm.mock.calls[0]?.[0] as {
      readonly layer: string;
      readonly added: number;
      readonly removed: number;
      readonly disabledChanged: boolean;
    };

    expect(asked).toEqual({
      layer: "user",
      added: 1,
      removed: 0,
      disabledChanged: false,
    });

    expect(reply.ok).toBe(true);

    const output =
      reply.ok && reply.completion === "answered" ? (reply.data as { output: string }).output : "";

    expect(output).toContain("hooks layer user saved: 1 added, 0 removed");
    expect(output).toContain("read back from the engine:");
    expect(output).toContain('"prompt": "summarise the turn"');

    expect(callsFor(calls, "saveHooksConfig")[0]?.params).toMatchObject({
      layer: "user",
      generation: GENERATION,
    });
  });

  it("sends nothing when the confirmation is declined", async () => {
    const { dispatch, calls, confirm } = dispatchOf(
      { readHooksConfig: [{ ok: true, value: HOOKS_BASELINE }] },
      { approved: false },
    );

    const reply = await dispatch.run(SCOPE, "config hooks", 'save user {"Stop":[{"hooks":[]}]}');

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(callsFor(calls, "saveHooksConfig")).toHaveLength(0);

    expect(reply.ok).toBe(true);

    const output =
      reply.ok && reply.completion === "answered" ? (reply.data as { output: string }).output : "";

    expect(output).toContain("nothing was written");
  });

  it("ends a refused save as refused with the engine's sentence", async () => {
    const { dispatch } = dispatchOf({
      readHooksConfig: [{ ok: true, value: HOOKS_BASELINE }],
      saveHooksConfig: [
        { ok: false, failure: { phase: "save", detail: "the engine refused the layer" } },
      ],
    });

    const reply = await dispatch.run(SCOPE, "config hooks", 'save user {"Stop":[{"hooks":[]}]}');

    expect(refusedWith(reply)).toBe("the engine refused the layer");
  });

  it("reports an unconfirmed answer as unknown rather than refused", async () => {
    const { dispatch } = dispatchOf({
      readHooksConfig: [{ ok: true, value: HOOKS_BASELINE }],
      saveHooksConfig: [{ ok: false, failure: { phase: "effect", detail: "the answer was lost" } }],
    });

    const reply = await dispatch.run(SCOPE, "config hooks", 'save user {"Stop":[{"hooks":[]}]}');

    expect(reply.ok).toBe(false);
    expect(reply.ok ? null : reply.code).toBe("TIMEOUT");
  });

  it("refuses a layer that is not one of the engine's three, and malformed bodies", async () => {
    for (const [path, line] of [
      ["config hooks", "get ../../etc/passwd"],
      ["config hooks", "save ../../etc/passwd {}"],
      ["config hooks", "save user [1,2]"],
      ["config hooks", "save user nope"],
      ["config hooks", "save user"],
    ] as const) {
      const { dispatch, calls } = dispatchOf({});
      const reply = await dispatch.run(SCOPE, path, line);

      expect(reply.ok, line).toBe(false);
      expect(calls, line).toHaveLength(0);
    }

    const unknown = dispatchOf({});
    const unknownReply = await unknown.dispatch.run(SCOPE, "config hooks", "add user");

    expect(refusedWith(unknownReply)).toContain("the settings page's hooks editor");
  });
});
