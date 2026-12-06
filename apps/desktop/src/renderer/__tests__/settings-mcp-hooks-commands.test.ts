/**
 * The desktop pane's `/config mcp` and `/config hooks` words.
 *
 * The cases pin what this section can get wrong on its own:
 *
 * - the words it advertises, and the words it refuses with a truthful reason;
 * - the route it uses: the settings channel the page's MCP and hooks groups
 *   already mount, with the pane's confirmed scope, generation and claim;
 * - the order of a write: read the engine's list or layer, then replace it whole,
 *   and print the engine's own read-back rather than the request;
 * - the hooks consent: the page's own confirmation runs before a save, and a
 *   declined answer sends nothing at all;
 * - secrets: the list read carries them verbatim and an untouched row is written
 *   back unchanged, while the receipt prints counts and never a value.
 */

import { describe, expect, it, vi } from "vitest";

import { SETTINGS_CHANNELS } from "../../shared/bridge.js";
import {
  DESKTOP_SETTINGS_MCP_HOOKS_CATALOG,
  SETTINGS_MCP_HOOKS_COMMAND_PATHS,
  buildSettingsMcpHooksCommandSection,
} from "../settings-mcp-hooks-commands.js";
import { SETTINGS_MCP_USAGE, mcpListReceipt } from "../settings-mcp-command-line.js";
import {
  SETTINGS_HOOKS_USAGE,
  hooksLayerChanges,
  hooksSaveReceipt,
} from "../settings-hooks-command-line.js";

const BINDING = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  generation: 2,
} as const;

const SCOPE = { agentId: BINDING.agentId, conversationId: BINDING.conversationId } as const;

const SCOPE_TEXT = `${BINDING.agentId}/${BINDING.conversationId}`;

/** One remote server, with a header value the receipt must not print. */
const NOTION = {
  name: "notion",
  transport: "http" as const,
  url: "https://mcp.notion.com/mcp",
  headers: { Authorization: "Bearer s3cret-value" },
};

/** One stdio server, with an environment value the receipt must not print. */
const FILESYSTEM = {
  name: "filesystem",
  transport: "stdio" as const,
  command: "npx",
  args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
  env: { FILESYSTEM_TOKEN: "env-s3cret" },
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

/** A stored layer the save answers with, one entry wider than the request. */
const HOOKS_READBACK = {
  ...HOOKS_BASELINE,
  Stop: [{ hooks: [{ type: "prompt" as const, prompt: "summarise the turn" }] }],
};

/** One recorded settings-channel call. */
interface ChannelCall {
  readonly action: string;
  readonly request: Record<string, unknown>;
  readonly claim: unknown;
}

/** What the fake bridge answers, keyed by action, in call order. */
type Answers = Readonly<Record<string, readonly unknown[]>>;

/**
 * Build a section over a fake bridge with a canned answer per action.
 *
 * @param answers the shapes the channel answers, keyed by action name
 * @param options the claim the pane holds and the confirmation's answer
 * @returns the section, the recorded calls and the fake confirm
 */
function sectionOf(
  answers: Answers,
  options: { readonly claim?: string | null; readonly approved?: boolean } = {},
) {
  const queues = new Map<string, unknown[]>(
    Object.entries(answers).map(([action, values]) => [action, [...values]]),
  );
  const calls: ChannelCall[] = [];
  const invoke = vi.fn((channel: string, payload?: unknown) => {
    expect(channel).toBe(SETTINGS_CHANNELS.invoke);

    const envelope = payload as {
      readonly action: string;
      readonly request: Record<string, unknown>;
      readonly claim?: unknown;
    };

    calls.push({
      action: envelope.action,
      request: envelope.request,
      claim: envelope.claim,
    });

    const queue = queues.get(envelope.action);
    const answer = queue?.shift();

    if (answer === undefined) {
      throw new Error(`the section sent an unexpected request: ${envelope.action}`);
    }

    return Promise.resolve(answer);
  });
  const confirm = vi.fn((message: string) => {
    void message;

    return options.approved !== false;
  });

  const section = buildSettingsMcpHooksCommandSection({
    bridge: { invoke },
    binding: BINDING,
    claim: () => (options.claim === undefined ? "claim-1" : options.claim),
    confirm,
  });

  if (section === undefined) throw new Error("the section was not built");
  if (section.run === undefined || section.supports === undefined) {
    throw new Error("the section cannot run a path");
  }

  return { section, calls, confirm, invoke, run: section.run, supports: section.supports };
}

/** @param action one action name @returns the calls that carried it */
function callsFor(calls: readonly ChannelCall[], action: string): readonly ChannelCall[] {
  return calls.filter((call) => call.action === action);
}

describe("the advertised words", () => {
  it("offers exactly the two canonical paths the tree declares", () => {
    const { supports } = sectionOf({});

    for (const path of Object.values(SETTINGS_MCP_HOOKS_COMMAND_PATHS)) {
      expect(supports(path), path).toBe(true);
    }

    for (const path of [
      "config",
      "config mcp add",
      "config hooks save",
      "config secret",
      "mcp",
      "hooks",
    ]) {
      expect(supports(path), path).toBe(false);
    }

    expect(DESKTOP_SETTINGS_MCP_HOOKS_CATALOG.actions).toHaveLength(2);
  });

  it("contributes nothing without a bridge or a confirmed binding", () => {
    expect(
      buildSettingsMcpHooksCommandSection({
        bridge: null,
        binding: BINDING,
        claim: () => "claim-1",
      }),
    ).toBeUndefined();

    expect(
      buildSettingsMcpHooksCommandSection({
        bridge: { invoke: () => Promise.resolve({}) },
        binding: null,
        claim: () => "claim-1",
      }),
    ).toBeUndefined();
  });

  it("sends no request without a verified claim", async () => {
    const { run, invoke } = sectionOf({}, { claim: null });

    for (const path of ["config mcp", "config hooks", "config hooks get user"]) {
      const result = await run(path, path === "config mcp" ? "" : "user");

      expect(result.kind, path).toBe("refused");
    }

    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the MCP word", () => {
  it("lists the stored servers and never prints a secret value", async () => {
    const { run, calls } = sectionOf({
      mcpReadServers: [{ ok: true, value: [NOTION, FILESYSTEM] }],
    });
    const result = await run("config mcp", "");

    expect(result.kind).toBe("completed");
    const output = result.kind === "completed" ? (result.output ?? "") : "";

    expect(output).toContain(`MCP servers for ${SCOPE_TEXT}: 2 stored`);
    expect(output).toContain("1. notion (http) https://mcp.notion.com/mcp");
    expect(output).toContain("2. filesystem (stdio) npx");
    expect(output).toContain("values not printed");
    expect(output).not.toContain("s3cret-value");
    expect(output).not.toContain("env-s3cret");

    expect(calls).toHaveLength(1);
    expect(calls[0]?.action).toBe("mcpReadServers");
    expect(calls[0]?.request).toEqual({ scope: SCOPE, generation: BINDING.generation });
    expect(calls[0]?.claim).toBe("claim-1");
  });

  it("adds one server through the page's whole-list save and prints the read-back", async () => {
    const added = {
      name: "notion",
      transport: "http" as const,
      url: "https://mcp.notion.com/mcp",
      headers: { Authorization: "Bearer s3cret-value" },
    };
    const { run, calls } = sectionOf({
      mcpReadServers: [{ ok: true, value: [FILESYSTEM] }],
      mcpSaveServers: [{ ok: true, value: [FILESYSTEM, added] }],
    });

    const result = await run(
      "config mcp",
      'add --transport http notion https://mcp.notion.com/mcp --header "Authorization: Bearer s3cret-value"',
    );

    expect(result.kind).toBe("completed");
    const output = result.kind === "completed" ? (result.output ?? "") : "";

    expect(output).toContain('added MCP server "notion" (http)');
    expect(output).toContain("read back from the engine:");
    expect(output).toContain(`the engine now reads 2 servers for ${SCOPE_TEXT}`);
    expect(output).not.toContain("s3cret-value");

    expect(calls.map((call) => call.action)).toEqual(["mcpReadServers", "mcpSaveServers"]);

    const save = callsFor(calls, "mcpSaveServers")[0];

    // The desktop adapter's whole-list body names the pair and the generation;
    // the agent is part of the scope rather than a second field.
    expect(save?.request["scope"]).toEqual(SCOPE);
    expect(save?.request["generation"]).toBe(BINDING.generation);
    expect(save?.request["servers"]).toEqual([FILESYSTEM, added]);
  });

  it("writes an untouched row back with its secret unchanged", async () => {
    const { run, calls } = sectionOf({
      mcpReadServers: [{ ok: true, value: [FILESYSTEM] }],
      mcpSaveServers: [{ ok: true, value: [FILESYSTEM, NOTION] }],
    });

    await run(
      "config mcp",
      'add --transport http notion https://mcp.notion.com/mcp --header "Authorization=Bearer s3cret-value"',
    );

    const save = callsFor(calls, "mcpSaveServers")[0];
    const sent = save?.request["servers"] as readonly Record<string, unknown>[] | undefined;

    // The read's value, not a mask: the whole-list replace would overwrite the
    // stored secret with bullets if this side rewrote it.
    expect(sent?.[0]).toEqual(FILESYSTEM);
    expect((sent?.[0]?.["env"] as Record<string, string>)["FILESYSTEM_TOKEN"]).toBe("env-s3cret");
  });

  it("removes one server with the same whole-list save", async () => {
    const { run, calls } = sectionOf({
      mcpReadServers: [{ ok: true, value: [NOTION, FILESYSTEM] }],
      mcpSaveServers: [{ ok: true, value: [FILESYSTEM] }],
    });

    const result = await run("config mcp", "remove notion");

    expect(result.kind).toBe("completed");

    const output = result.kind === "completed" ? (result.output ?? "") : "";

    expect(output).toContain('removed MCP server "notion"');
    expect(output).toContain("the engine now reads 1 server");

    const save = callsFor(calls, "mcpSaveServers")[0];

    expect(save?.request["servers"]).toEqual([FILESYSTEM]);
  });

  it("ends a refused save as refused with the engine's sentence", async () => {
    const { run, calls } = sectionOf({
      mcpReadServers: [{ ok: true, value: [FILESYSTEM] }],
      mcpSaveServers: [
        {
          ok: false,
          failure: { phase: "save", detail: "the engine rejected the server list" },
        },
      ],
    });

    const result = await run(
      "config mcp",
      "add --transport stdio extra npx -y @modelcontextprotocol/server-everything",
    );

    expect(result).toEqual({ kind: "refused", reason: "the engine rejected the server list" });
    expect(calls.map((call) => call.action)).toEqual(["mcpReadServers", "mcpSaveServers"]);
  });

  it("refuses a duplicate add and an unknown remove without writing", async () => {
    const duplicate = sectionOf({
      mcpReadServers: [{ ok: true, value: [FILESYSTEM] }],
    });

    const duplicateResult = await duplicate.run(
      "config mcp",
      "add --transport stdio filesystem ls",
    );

    expect(duplicateResult.kind).toBe("refused");
    expect(callsFor(duplicate.calls, "mcpSaveServers")).toHaveLength(0);

    const missing = sectionOf({
      mcpReadServers: [{ ok: true, value: [FILESYSTEM] }],
    });

    const missingResult = await missing.run("config mcp", "remove notion");

    expect(missingResult.kind).toBe("refused");
    expect(missingResult.kind === "refused" ? (missingResult.reason ?? "") : "").toContain(
      "stored: filesystem",
    );
    expect(callsFor(missing.calls, "mcpSaveServers")).toHaveLength(0);
  });

  it("refuses the words no committed settings verb backs, naming the reason", async () => {
    const connect = sectionOf({});
    const connectResult = await connect.run("config mcp", "connect notion");

    expect(connectResult.kind).toBe("refused");
    expect(connectResult.kind === "refused" ? (connectResult.reason ?? "") : "").toContain(
      "no committed settings verb connects an MCP server",
    );

    for (const [args, sentence] of [
      ["tools notion", "enabling or disabling one server's tools"],
      ["reveal notion", "never prints a secret"],
      ["check notion", "no committed settings verb connects"],
    ] as const) {
      const refused = await sectionOf({}).run("config mcp", args);

      expect(refused.kind, args).toBe("refused");
      expect(refused.kind === "refused" ? (refused.reason ?? "") : "", args).toContain(sentence);
    }

    expect(connect.invoke).not.toHaveBeenCalled();
  });

  it("refuses --auth-env and malformed lines without sending a request", async () => {
    const auth = sectionOf({});
    const authResult = await auth.run(
      "config mcp",
      "add --transport http api https://example.test/mcp --auth-env MCP_TOKEN",
    );

    expect(authResult.kind).toBe("refused");
    expect(authResult.kind === "refused" ? (authResult.reason ?? "") : "").toContain(
      "--auth-env is not offered",
    );
    expect(auth.invoke).not.toHaveBeenCalled();

    const malformed = await sectionOf({}).run("config mcp", 'add --transport http "unclosed');
    expect(malformed.kind).toBe("refused");

    const headerOnStdio = await sectionOf({}).run(
      "config mcp",
      'add --transport stdio filesystem npx --header "A: b"',
    );
    expect(headerOnStdio.kind).toBe("refused");

    const envOnHttp = await sectionOf({}).run(
      "config mcp",
      "add --transport http api https://example.test/mcp --env A=b",
    );
    expect(envOnHttp.kind).toBe("refused");
  });
});

describe("the hooks word", () => {
  it("reads the three layers in selector order", async () => {
    const { run, calls } = sectionOf({
      hooksReadConfig: [
        { ok: true, value: HOOKS_BASELINE },
        { ok: false, failure: { phase: "read", detail: "the project layer is unreadable" } },
        { ok: true, value: {} },
      ],
    });

    const result = await run("config hooks", "");

    expect(result.kind).toBe("completed");

    const output = result.kind === "completed" ? (result.output ?? "") : "";

    expect(output).toContain("hooks configuration layers, read from the engine:");
    expect(output).toContain("user: 1 event entry, 1 hook, enabled");
    expect(output).toContain("project: not read: the project layer is unreadable");
    expect(output).toContain("project-local: 0 event entries, 0 hooks, enabled");
    expect(output).toContain(SETTINGS_HOOKS_USAGE);

    expect(calls.map((call) => call.action)).toEqual([
      "hooksReadConfig",
      "hooksReadConfig",
      "hooksReadConfig",
    ]);
    expect(calls.map((call) => call.request["layer"])).toEqual([
      "user",
      "project",
      "project-local",
    ]);
  });

  it("reads one layer and prints the stored object", async () => {
    const { run, calls } = sectionOf({ hooksReadConfig: [{ ok: true, value: HOOKS_BASELINE }] });
    const result = await run("config hooks", "get user");

    expect(result.kind).toBe("completed");

    const output = result.kind === "completed" ? (result.output ?? "") : "";

    expect(output).toContain("hooks layer user: 1 event entry, 1 hook, enabled");
    expect(output).toContain('"command": "echo before"');
    expect(calls[0]?.request).toEqual({
      scope: SCOPE,
      generation: BINDING.generation,
      layer: "user",
    });
  });

  it("asks the page's confirmation, then saves and prints the read-back", async () => {
    const { run, calls, confirm } = sectionOf({
      hooksReadConfig: [{ ok: true, value: HOOKS_BASELINE }],
      hooksSaveConfig: [{ ok: true, value: HOOKS_READBACK }],
    });

    const result = await run(
      "config hooks",
      'save user {"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"echo before"}]}],"Stop":[{"hooks":[{"type":"prompt","prompt":"summarise the turn"}]}]}',
    );

    expect(confirm).toHaveBeenCalledTimes(1);

    const request = confirm.mock.calls[0]?.[0] as string;

    expect(request).toContain("Save the user hooks layer?");
    expect(request).toContain("1 added");

    expect(result.kind).toBe("completed");

    const output = result.kind === "completed" ? (result.output ?? "") : "";

    expect(output).toContain("hooks layer user saved: 1 added, 0 removed");
    expect(output).toContain("read back from the engine:");
    // The read-back, not the request: the answer the engine gave carried it.
    expect(output).toContain('"prompt": "summarise the turn"');

    expect(calls.map((call) => call.action)).toEqual(["hooksReadConfig", "hooksSaveConfig"]);

    const save = callsFor(calls, "hooksSaveConfig")[0];

    expect(save?.request["layer"]).toBe("user");
    expect(save?.request["generation"]).toBe(BINDING.generation);
    expect(save?.request["scope"]).toEqual(SCOPE);
  });

  it("sends nothing when the confirmation is declined", async () => {
    const { run, calls, confirm } = sectionOf(
      { hooksReadConfig: [{ ok: true, value: HOOKS_BASELINE }] },
      { approved: false },
    );

    const result = await run("config hooks", 'save user {"Stop":[{"hooks":[]}]}');

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(calls.map((call) => call.action)).toEqual(["hooksReadConfig"]);
    expect(callsFor(calls, "hooksSaveConfig")).toHaveLength(0);

    expect(result.kind).toBe("completed");
    expect(result.kind === "completed" ? (result.output ?? "") : "").toContain(
      "nothing was written",
    );
  });

  it("ends a refused save as refused with the engine's sentence", async () => {
    const { run } = sectionOf({
      hooksReadConfig: [{ ok: true, value: HOOKS_BASELINE }],
      hooksSaveConfig: [
        { ok: false, failure: { phase: "save", detail: "the engine refused the layer" } },
      ],
    });

    const result = await run("config hooks", 'save user {"Stop":[{"hooks":[]}]}');

    expect(result).toEqual({ kind: "refused", reason: "the engine refused the layer" });
  });

  it("refuses a layer that is not one of the engine's three, and malformed bodies", async () => {
    const traversal = sectionOf({});
    const traversalResult = await traversal.run("config hooks", "get ../../etc/passwd");

    expect(traversalResult.kind).toBe("refused");
    expect(traversal.invoke).not.toHaveBeenCalled();

    for (const line of [
      "save ../../etc/passwd {}",
      "save user [1,2]",
      "save user nope",
      "save user",
    ]) {
      const refused = await sectionOf({}).run("config hooks", line);

      expect(refused.kind, line).toBe("refused");
    }

    const unknown = await sectionOf({}).run("config hooks", "add user");
    expect(unknown.kind).toBe("refused");
    expect(unknown.kind === "refused" ? (unknown.reason ?? "") : "").toContain(
      "the settings page's hooks editor",
    );
  });
});

describe("the receipts and the change summary", () => {
  it("counts entries and the layer switch the page's confirmation shows", () => {
    const next = {
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [
            { type: "command" as const, command: "echo before" },
            { type: "command" as const, command: "echo after" },
          ],
        },
      ],
      disabled: true,
    };

    expect(hooksLayerChanges(HOOKS_BASELINE, next)).toEqual({
      added: 1,
      removed: 1,
      disabledChanged: true,
    });

    expect(hooksLayerChanges(HOOKS_BASELINE, { ...HOOKS_BASELINE, disabled: true })).toEqual({
      added: 0,
      removed: 0,
      disabledChanged: true,
    });

    expect(hooksLayerChanges(HOOKS_BASELINE, { Stop: HOOKS_BASELINE.PreToolUse as never })).toEqual(
      {
        added: 1,
        removed: 1,
        disabledChanged: false,
      },
    );
  });

  it("prints a list receipt with a hint and no value", () => {
    const receipt = mcpListReceipt([NOTION, FILESYSTEM], SCOPE_TEXT);

    expect(receipt).toContain("2 stored");
    expect(receipt).toContain("words: /config mcp list | add ... | remove <name> | help");
    expect(receipt).not.toContain("s3cret-value");
  });

  it("prints a save receipt from the read-back layer", () => {
    const receipt = hooksSaveReceipt("project", HOOKS_READBACK, {
      added: 1,
      removed: 0,
      disabledChanged: false,
    });

    expect(receipt).toContain("hooks layer project saved: 1 added, 0 removed");
    expect(receipt).toContain('"prompt": "summarise the turn"');
  });

  it("keeps both usage lines complete", () => {
    expect(SETTINGS_MCP_USAGE).toContain("/config mcp add --transport <stdio|http|sse>");
    expect(SETTINGS_MCP_USAGE).toContain("/config mcp remove <name>");
    expect(SETTINGS_HOOKS_USAGE).toContain("/config hooks save <user|project|project-local>");
  });
});
