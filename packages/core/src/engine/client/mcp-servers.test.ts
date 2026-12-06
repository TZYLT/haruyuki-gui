/**
 * The MCP server list actions: what each verb sends, what proves it, and what
 * this build refuses to send.
 *
 * The cases are written against a small stateful fake engine rather than a list
 * of canned replies, because the two properties that matter most here are not
 * "this call happened": a write must return the list the *reply* stated (never
 * the request echoed back), and a refusal must keep the list the engine still
 * holds beside the reason. A canned reply makes both claims hard to state; a
 * store with a different answer for each verb makes them exact.
 *
 * The validation cases assert two things at once: the failure code, and that the
 * port recorded no request at all. A refusal that still cost a round trip would
 * be a defect this module exists to prevent.
 *
 * Every value here is synthetic; nothing reaches a real engine or a real home.
 */

import { describe, expect, it } from "vitest";

import { MCP_SERVERS_CAPABILITIES, createMcpServers, decodeMcpServers } from "./mcp-servers.js";
import type { McpServerConfig } from "./mcp-servers.js";
import type { CommandRequest, CommandResult } from "./types.js";

/** The agent every fixture belongs to. */
const AGENT = "agent-a";

/** The synthetic secret a stored value carries; it must survive untouched. */
const SECRET = "sk-synthetic-mcp-token";

/* ------------------------------------------------------------------------- */
/* Fake engine                                                               */
/* ------------------------------------------------------------------------- */

/** A command answer carrying `data`. */
function okReply(data: unknown): CommandResult {
  return { ok: true, data, raw: { type: "fixture", data } };
}

/** One stored stdio server, with every optional field filled in. */
function stdioServer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "files",
    transport: "stdio",
    command: "mcp-files",
    args: ["--root", "/synthetic"],
    env: { FILES_TOKEN: SECRET },
    cwd: "/synthetic/work",
    ...overrides,
  };
}

/** The fixture shape as the action's parameter type; the decoder validates it. */
function asServer(entry: Record<string, unknown>): McpServerConfig {
  return entry as unknown as McpServerConfig;
}

/** One stored remote server, with its headers. */
function remoteServer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "search",
    transport: "http",
    url: "https://mcp.invalid/sse",
    headers: { Authorization: `Bearer ${SECRET}` },
    ...overrides,
  };
}

/**
 * A port over one fake engine.
 *
 * `calls` is the request sequence in order, which is how a case says "nothing
 * was sent". `answer` overrides the stateful behaviour for one case; the default
 * read answers the store and the default write replaces it and answers the
 * result, so a round trip is one read plus one write.
 */
interface FakeEngine {
  readonly port: {
    readonly agentId: string;
    readonly send: (request: CommandRequest) => Promise<CommandResult>;
  };
  readonly calls: CommandRequest[];
  stored: readonly unknown[];
  answer: ((request: CommandRequest) => CommandResult) | null;
  throwNext: boolean;
}

/** Build the fake engine over a port bound to {@link AGENT}. */
function createFakeEngine(initial: readonly unknown[] = []): FakeEngine {
  const calls: CommandRequest[] = [];

  const engine: FakeEngine = {
    port: {
      agentId: AGENT,
      send: async (request: CommandRequest): Promise<CommandResult> => {
        calls.push(request);

        if (engine.throwNext) {
          engine.throwNext = false;
          throw new Error("synthetic socket close");
        }

        if (engine.answer !== null) return engine.answer(request);

        if (request.capability === MCP_SERVERS_CAPABILITIES.read) {
          return okReply({ success: true, servers: structuredClone(engine.stored) });
        }

        if (request.capability === MCP_SERVERS_CAPABILITIES.write) {
          const body = request.body as { readonly servers?: readonly unknown[] };
          engine.stored = structuredClone(body.servers ?? []);
          return okReply({ success: true, servers: structuredClone(engine.stored) });
        }

        throw new Error(`synthetic engine: unexpected capability ${request.capability}`);
      },
    },
    calls,
    stored: structuredClone(initial) as unknown[],
    answer: null,
    throwNext: false,
  };

  return engine;
}

/* ------------------------------------------------------------------------- */
/* Read                                                                      */
/* ------------------------------------------------------------------------- */

describe("mcp servers read", () => {
  it("sends the read capability with the agent-only runtime and no body", async () => {
    const engine = createFakeEngine([stdioServer()]);
    const actions = createMcpServers(engine.port);

    const result = await actions.read(AGENT);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual([stdioServer()]);

    expect(engine.calls).toHaveLength(1);
    expect(engine.calls[0]?.capability).toBe(MCP_SERVERS_CAPABILITIES.read);
    expect(engine.calls[0]?.body).toEqual({});
    // The wire is agent-only; the send path writes `agent_id` and drops the
    // second id, so the empty placeholder never leaves this process.
    expect(engine.calls[0]?.runtime).toEqual({ agent_id: AGENT, conversation_id: "" });
  });

  it("keeps args, env, cwd and headers exactly as the reply stated them", async () => {
    const engine = createFakeEngine([stdioServer(), remoteServer()]);
    const actions = createMcpServers(engine.port);

    const result = await actions.read(AGENT);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual([stdioServer(), remoteServer()]);
    expect(JSON.stringify(result.value)).toContain(SECRET);
  });

  it("ignores fields the contract does not declare", async () => {
    const engine = createFakeEngine([stdioServer({ enabled: true, note: "newer engine" })]);
    engine.answer = () =>
      okReply({
        success: true,
        servers: [stdioServer({ enabled: true })],
        note: "a field this build does not know",
      });

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual([stdioServer()]);
  });

  it("reads a list the command layer forwarded, which carries no verdict", async () => {
    // Red when: the decoder requires a boolean `success` member. A shell reaches
    // the engine through the command layer, which forwards only the payload of a
    // successful correlated answer and removes the verdict, so the real answer
    // has `servers` in it and no `success` at all.
    const engine = createFakeEngine();
    engine.answer = () => okReply({ servers: [stdioServer(), remoteServer()] });

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual([stdioServer(), remoteServer()]);
  });

  it("reads a forwarded empty list as measured empty, not as unreadable", async () => {
    // The captured engine answer is `servers: []` with the verdict removed; an
    // empty list is a reading, so the surface must draw "no servers" rather than
    // an error.
    const engine = createFakeEngine();
    engine.answer = () => okReply({ servers: [] });

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual([]);
  });

  it("treats an empty record as unreadable, not as an empty list", async () => {
    // The removed verdict says an answer arrived, nothing more: with no
    // `servers` member there is no reading, and reporting an empty list would
    // claim the engine said so.
    const engine = createFakeEngine();
    engine.answer = () => okReply({});

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.returned).toBeNull();
  });

  it("treats a reply that states an error as a refusal even without the verdict", async () => {
    // A payload carrying the engine's sentence is not a success just because the
    // transport removed the verdict, and the sentence is what the surface shows.
    const sentence = "the agent's settings record could not be read";
    const engine = createFakeEngine();
    engine.answer = () => okReply({ error: sentence });

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("refused");
    expect(result.error.engineText).toBe(sentence);
    expect(result.error.detail).toBe(sentence);
    expect(result.returned).toBeNull();
  });

  it("treats a verdict that is not a boolean as unreadable", async () => {
    const engine = createFakeEngine();
    engine.answer = () => okReply({ success: "yes", servers: [] });

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.returned).toBeNull();
  });

  it.each([
    ["a non-array list", { success: true, servers: "files" }],
    ["an unknown transport", { success: true, servers: [stdioServer({ transport: "ws" })] }],
    [
      "a stdio entry carrying a URL",
      { success: true, servers: [stdioServer({ url: "https://x" })] },
    ],
    [
      "a stdio entry without a command",
      { success: true, servers: [{ name: "x", transport: "stdio" }] },
    ],
    ["a remote entry without a URL", { success: true, servers: [{ name: "x", transport: "sse" }] }],
    [
      "a remote entry carrying a command",
      { success: true, servers: [remoteServer({ command: "x" })] },
    ],
    [
      "an env value that is not a string",
      { success: true, servers: [stdioServer({ env: { K: 1 } })] },
    ],
    [
      "an args entry that is not a string",
      { success: true, servers: [stdioServer({ args: [1] })] },
    ],
    ["a duplicate server name", { success: true, servers: [stdioServer(), stdioServer()] }],
    ["a missing servers member", { success: true }],
    ["a payload that is not an object", ["servers"]],
  ])("treats %s as malformed-reply", async (_label, reply) => {
    const engine = createFakeEngine();
    engine.answer = () => okReply(reply);

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.returned).toBeNull();
  });

  it("keeps the engine's sentence and the list it returned on a refusal", async () => {
    const sentence = "the agent has no MCP configuration";
    const engine = createFakeEngine([stdioServer()]);
    engine.answer = () => okReply({ success: false, servers: [stdioServer()], error: sentence });

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("refused");
    expect(result.error.engineText).toBe(sentence);
    expect(result.error.detail).toBe(sentence);
    // A refusal is not an empty list: the engine still holds this one.
    expect(result.returned).toEqual([stdioServer()]);
  });

  it("answers a refusal that gave no sentence without inventing one", async () => {
    const engine = createFakeEngine();
    engine.answer = () => okReply({ success: false, servers: [] });

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("refused");
    expect(result.error.engineText).toBeNull();
    expect(result.error.detail).not.toBe("");
    expect(result.returned).toEqual([]);
  });
});

/* ------------------------------------------------------------------------- */
/* Write                                                                     */
/* ------------------------------------------------------------------------- */

describe("mcp servers write", () => {
  it("sends the whole list and returns the list the engine read back", async () => {
    const engine = createFakeEngine([stdioServer()]);
    const actions = createMcpServers(engine.port);

    // The engine's store answers a list the request did not state: a write that
    // echoed its own request would report this value and be wrong.
    const stored = [remoteServer({ name: "engine-side" })];
    engine.answer = () => okReply({ success: true, servers: stored });

    const requested: readonly McpServerConfig[] = [asServer(stdioServer())];
    const result = await actions.write(AGENT, requested);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual(stored);
    expect(result.value).not.toEqual(requested);

    expect(engine.calls).toHaveLength(1);
    expect(engine.calls[0]?.capability).toBe(MCP_SERVERS_CAPABILITIES.write);
    expect(engine.calls[0]?.body).toEqual({ servers: requested });
    expect(engine.calls[0]?.runtime).toEqual({ agent_id: AGENT, conversation_id: "" });
  });

  it("round-trips a list with its secrets and never rewrites them", async () => {
    const engine = createFakeEngine([stdioServer(), remoteServer()]);
    const actions = createMcpServers(engine.port);

    const read = await actions.read(AGENT);
    expect(read.ok).toBe(true);
    if (!read.ok) return;

    const written = await actions.write(AGENT, read.value);
    expect(written.ok).toBe(true);
    if (!written.ok) return;

    const body = engine.calls[1]?.body as { readonly servers?: readonly unknown[] };
    expect(body.servers).toEqual([stdioServer(), remoteServer()]);
    // A masked placeholder is the UI's rule; this module never substitutes one.
    expect(JSON.stringify(body)).toContain(SECRET);
    expect(JSON.stringify(body)).not.toContain("••");
  });

  it("replaces an empty list (clearing every server)", async () => {
    const engine = createFakeEngine([stdioServer()]);
    const actions = createMcpServers(engine.port);

    const result = await actions.write(AGENT, []);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual([]);
    expect(engine.stored).toEqual([]);
  });

  it("drops fields of a caller's entry that this build does not declare", async () => {
    const engine = createFakeEngine();
    const actions = createMcpServers(engine.port);

    const result = await actions.write(AGENT, [
      stdioServer({ enabled: true }) as unknown as McpServerConfig,
    ]);

    expect(result.ok).toBe(true);
    const body = engine.calls[0]?.body as { readonly servers?: readonly unknown[] };
    expect(body.servers).toEqual([stdioServer()]);
  });

  it("keeps the list still stored beside a refused write", async () => {
    const sentence = "duplicate server name";
    const engine = createFakeEngine([stdioServer()]);
    engine.answer = () => okReply({ success: false, servers: [stdioServer()], error: sentence });

    const actions = createMcpServers(engine.port);
    const result = await actions.write(AGENT, [asServer(remoteServer())]);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("refused");
    expect(result.error.engineText).toBe(sentence);
    expect(result.returned).toEqual([stdioServer()]);
  });

  it("does not report success when a success reply has no readable list", async () => {
    const engine = createFakeEngine();
    engine.answer = () => okReply({ success: true });
    const actions = createMcpServers(engine.port);
    const result = await actions.write(AGENT, [asServer(stdioServer())]);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.returned).toBeNull();
  });

  it("reads the receipt a forwarded write answers, and still requires the list", async () => {
    // A shell's command layer removes the verdict from a successful receipt, so
    // the real write answer is the stored list on its own. The receipt member is
    // still required: without it there is no proof of what the store now holds.
    const engine = createFakeEngine();
    const stored = [remoteServer({ name: "engine-side" })];
    engine.answer = () => okReply({ servers: stored });

    const actions = createMcpServers(engine.port);
    const result = await actions.write(AGENT, [asServer(stdioServer())]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual(stored);
  });

  it("refuses a forwarded write receipt that carries no list", async () => {
    const engine = createFakeEngine();
    engine.answer = () => okReply({});

    const actions = createMcpServers(engine.port);
    const result = await actions.write(AGENT, [asServer(stdioServer())]);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.returned).toBeNull();
  });

  it.each([
    ["a non-array list", "files"],
    ["an entry that is not an object", ["files"]],
    ["a blank name", [{ name: "  ", transport: "stdio", command: "x" }]],
    ["a name past the bound", [{ name: "n".repeat(257), transport: "stdio", command: "x" }]],
    ["an unknown transport", [{ name: "x", transport: "ws" }]],
    ["a stdio entry without a command", [{ name: "x", transport: "stdio" }]],
    ["a stdio entry carrying a URL", [{ name: "x", transport: "stdio", command: "c", url: "u" }]],
    ["a remote entry without a URL", [{ name: "x", transport: "http" }]],
    [
      "a remote entry carrying a command",
      [{ name: "x", transport: "http", url: "u", command: "c" }],
    ],
    ["duplicate names", [stdioServer(), stdioServer()]],
    ["a non-string env value", [stdioServer({ env: { K: 1 } })]],
    ["a non-array args member", [stdioServer({ args: "a" })]],
  ])("refuses %s before sending anything", async (_label, list) => {
    const engine = createFakeEngine();
    const actions = createMcpServers(engine.port);

    const result = await actions.write(AGENT, list as unknown as readonly McpServerConfig[]);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("invalid-input");
    expect(result.returned).toBeNull();
    expect(engine.calls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------------- */
/* Scope and transport                                                       */
/* ------------------------------------------------------------------------- */

describe("mcp servers scope and transport failures", () => {
  it("refuses an agent id that is not the channel's, without sending", async () => {
    const engine = createFakeEngine();
    const actions = createMcpServers(engine.port);

    const result = await actions.read("agent-b");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("scope-mismatch");
    expect(engine.calls).toHaveLength(0);
  });

  it("refuses a blank agent id, without sending", async () => {
    const engine = createFakeEngine();
    const actions = createMcpServers(engine.port);

    const result = await actions.read("   ");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("invalid-input");
    expect(engine.calls).toHaveLength(0);
  });

  it("passes a transport failure through with its client code", async () => {
    const engine = createFakeEngine();
    engine.answer = () => ({
      ok: false,
      error: { code: "TIMEOUT", detail: "timeout after 2000 ms waiting for the MCP server list" },
    });

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("command-failed");
    expect(result.error.clientCode).toBe("TIMEOUT");
    expect(result.returned).toBeNull();
  });

  it("treats a command-layer rejection as a refusal with the engine's sentence", async () => {
    const engine = createFakeEngine();
    engine.answer = () => ({
      ok: false,
      error: { code: "REJECTED", detail: "the engine refused request r1", engineText: "bad list" },
    });

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("refused");
    expect(result.error.clientCode).toBe("REJECTED");
    expect(result.error.engineText).toBe("bad list");
    expect(result.error.detail).toBe("bad list");
  });

  it("answers a port that throws instead of rejecting the caller", async () => {
    const engine = createFakeEngine();
    engine.throwNext = true;

    const actions = createMcpServers(engine.port);
    const result = await actions.read(AGENT);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("command-failed");
    expect(result.error.clientCode).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* Vocabulary                                                                */
/* ------------------------------------------------------------------------- */

describe("mcp servers vocabulary", () => {
  it("names capabilities, never wire ids", () => {
    expect(MCP_SERVERS_CAPABILITIES).toEqual({
      read: "settings.mcpServersGet",
      write: "settings.mcpServersSet",
    });

    for (const name of Object.values(MCP_SERVERS_CAPABILITIES)) {
      expect(name).toContain(".");
    }
  });

  it("exposes the decoder that both the reply path and the caller path use", () => {
    expect(decodeMcpServers([stdioServer()])).toEqual({
      ok: true,
      value: [stdioServer()],
    });
    expect(decodeMcpServers({})).toEqual({ ok: false, field: "servers" });
  });
});
