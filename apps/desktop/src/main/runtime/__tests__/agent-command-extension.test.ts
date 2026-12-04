/**
 * The desktop agent-extension verbs, end to end over the claim route.
 *
 * The engine is synthetic and answers the same wire shapes the shared extension
 * module reads. What is proved here is the host's own chain: a claim-attributed
 * renderer request reaches the owner, the owner calls the shared action over the
 * live connection, and the answer carries the engine's read-back and the
 * requires-recompile flag instead of a claim that something was applied.
 */

import { describe, expect, it } from "vitest";
import type {
  AgentConnection,
  AgentToolsetWriter,
  CommandCall,
  CommandReply,
  SessionSettingsReading,
  SessionToolsetWriteRequest,
} from "@haruyuki/core";

import {
  createDesktopAgentCommandOwner,
  type AgentDirectoryReading,
  type DesktopAgentCommandOwner,
} from "../../agent-command-owner.js";
import { registerAgentCommandIpc, type AgentCommandIpcMain } from "../agent-command-ipc.js";
import type { PaneBinding } from "../conversation.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 2;
const SENDER = { id: 7 };
const CLAIM = "claim-1";
const AGENT = "agent-ada";
const CONVERSATION = "default";

const PANE: PaneBinding = {
  token: CLAIM,
  agentId: AGENT,
  conversationId: CONVERSATION,
  generation: 1,
  tabId: "tab-1",
};

const TARGET = { agentId: AGENT, home: HOME, generation: GENERATION } as const;

/** The directory the owner reads after a write. */
const DIRECTORY: AgentDirectoryReading = {
  agents: [{ id: AGENT, name: "Ada", description: null }],
  pinnedIds: [],
  droppedIds: [],
};

/** One settled toolset reading, as the settings action states it. */
function readingOf(preference: string | null): SessionSettingsReading {
  return {
    scope: { agentId: AGENT, conversationId: CONVERSATION },
    generation: GENERATION,
    permissionMode: null,
    permissionModeLock: "unlocked",
    rules: { state: "none" },
    cwd: null,
    cwdRevision: null,
    toolsets: { state: "absent" },
    toolsetPreference: preference,
  };
}

/** The synthetic engine: a listing, an agent record and two extension answers. */
interface Engine {
  readonly calls: CommandCall[];
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  readonly connection: () => AgentConnection | null;
}

/**
 * @param answer overrides for the two extension capabilities
 * @param connection the live pair, or a getter for one
 * @returns the engine
 */
function engineOf(
  answer: {
    readonly personality?: CommandReply;
    readonly update?: CommandReply;
    readonly get?: CommandReply;
  } = {},
  connection: () => AgentConnection | null = () => ({ home: HOME, generation: GENERATION }),
): Engine {
  const calls: CommandCall[] = [];

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    switch (call.capability) {
      case "agent.list":
        return { ok: true, completion: "answered", data: { agents: DIRECTORY.agents } };
      case "agent.personalityApply":
        return (
          answer.personality ?? {
            ok: true,
            completion: "answered",
            data: { changed: true, applied: false, requires_recompile: true },
          }
        );
      case "agent.update":
        return (
          answer.update ?? {
            ok: true,
            completion: "answered",
            data: { agent: DIRECTORY.agents[0] },
          }
        );
      case "agent.get":
        return (
          answer.get ?? {
            ok: true,
            completion: "answered",
            data: { agent: { id: AGENT, system: "  read me back  " } },
          }
        );
      default:
        return { ok: false, code: "COMMAND_UNKNOWN_CAPABILITY", detail: "not this test" };
    }
  };

  return { calls, invoke, connection };
}

/** The claim route over one owner, with a fake `ipcMain`. */
interface Harness {
  readonly engine: Engine;
  readonly owner: DesktopAgentCommandOwner;
  readonly writer: ReturnType<typeof writerSpy> | null;
  send(request: unknown): Promise<unknown>;
}

/** One toolset writer that records the request and answers a settled reading. */
function writerSpy(
  answer: (
    request: SessionToolsetWriteRequest,
  ) => Awaited<ReturnType<AgentToolsetWriter>> = () => ({
    ok: true,
    value: readingOf("memo"),
  }),
): { readonly calls: SessionToolsetWriteRequest[]; readonly writeToolset: AgentToolsetWriter } {
  const calls: SessionToolsetWriteRequest[] = [];

  return {
    calls,
    writeToolset: async (request) => {
      calls.push(request);

      return answer(request);
    },
  };
}

/**
 * Build the owner and register the route.
 *
 * @param input the engine, an optional writer and optional owner overrides
 * @returns the harness
 */
function harnessOf(
  input: {
    readonly engine?: Engine;
    readonly writer?: ReturnType<typeof writerSpy> | null;
    readonly announce?: (reading: typeof DIRECTORY) => void;
  } = {},
): Harness {
  const engine = input.engine ?? engineOf();
  const writer = input.writer === undefined ? writerSpy() : input.writer;

  const owner = createDesktopAgentCommandOwner({
    invoke: engine.invoke,
    preferences: { get: () => undefined, set: () => undefined, delete: () => undefined },
    connection: engine.connection,
    ...(writer === null ? {} : { writeToolset: writer.writeToolset }),
    ...(input.announce === undefined ? {} : { announce: input.announce }),
  });

  let handler: ((event: unknown, request?: unknown) => unknown) | null = null;
  const ipc: AgentCommandIpcMain = {
    handle(_channel, listener) {
      handler = listener;
    },
    removeHandler() {
      // Nothing to tear down in a fake.
    },
  };

  registerAgentCommandIpc({
    ipc,
    owner,
    bindings: { resolve: (_key, _generation, claim) => (claim === CLAIM ? PANE : null) },
    ledger: { keyOf: () => "win-1", generationOf: () => 1 },
  });

  const listen = handler as ((event: unknown, request?: unknown) => unknown) | null;

  return {
    engine,
    owner,
    writer,
    send: (request) => {
      if (listen === null) throw new Error("the route registered no handler");

      return Promise.resolve(listen({ sender: SENDER }, request));
    },
  };
}

/** @param claim one claim @returns whether the request names the pane's target */
function targetWith(claim: string): Record<string, unknown> {
  return { target: TARGET, claim };
}

describe("the personality verb over the claim route", () => {
  it("reports the engine's own flags and attaches the directory", async () => {
    const harness = harnessOf();
    const answer = (await harness.send({
      verb: "personality",
      preset: "memo",
      ...targetWith(CLAIM),
    })) as { ok: boolean; value: unknown; directory: unknown };

    expect(answer.ok).toBe(true);
    expect(answer.value).toEqual({
      agentId: AGENT,
      changed: true,
      applied: false,
      requiresRecompile: true,
    });
    expect(answer.directory).toEqual(DIRECTORY);
    expect(harness.engine.calls.map((call) => call.capability)).toEqual([
      "agent.personalityApply",
      "agent.list",
    ]);
    expect(harness.engine.calls[0]?.body).toEqual({ agent_id: AGENT, personality: "memo" });
  });

  it("refuses a stale target without calling the engine", async () => {
    const engine = engineOf({}, () => null);
    const harness = harnessOf({ engine });

    const answer = (await harness.send({
      verb: "personality",
      preset: "memo",
      ...targetWith(CLAIM),
    })) as { ok: boolean; code: string; sent: boolean };

    expect(answer).toEqual({
      ok: false,
      code: "STALE_TARGET",
      detail: "the connection this target was captured under is no longer current.",
      sent: false,
    });
    expect(engine.calls).toEqual([]);
  });

  it("refuses a claim the pane does not hold before any port is touched", async () => {
    const harness = harnessOf();

    const answer = (await harness.send({
      verb: "personality",
      preset: "memo",
      ...targetWith("another-claim"),
    })) as { ok: boolean; code: string };

    expect(answer).toMatchObject({ ok: false, code: "AGENT_COMMAND_PANE_REFUSED" });
    expect(harness.engine.calls).toEqual([]);
  });
});

describe("the system verb over the claim route", () => {
  it("writes the prompt exactly as typed and reports the read-back", async () => {
    const harness = harnessOf();
    const answer = (await harness.send({
      verb: "system",
      prompt: "  read me back  ",
      ...targetWith(CLAIM),
    })) as { ok: boolean; value: unknown };

    expect(answer.ok).toBe(true);
    expect(answer.value).toEqual({
      agentId: AGENT,
      system: "  read me back  ",
      requiresRecompile: true,
      confirmation: "answered",
    });
    expect(harness.engine.calls).toEqual([
      {
        capability: "agent.update",
        body: { agent_id: AGENT, body: { system: "  read me back  " } },
      },
      { capability: "agent.get", body: { agent_id: AGENT } },
      { capability: "agent.list", body: {} },
    ]);
  });

  it("reports a read-back mismatch as sent, never as applied", async () => {
    const engine = engineOf({
      get: { ok: true, completion: "answered", data: { agent: { id: AGENT, system: "other" } } },
    });
    const harness = harnessOf({ engine });

    const answer = (await harness.send({
      verb: "system",
      prompt: "the prompt I typed",
      ...targetWith(CLAIM),
    })) as { ok: boolean; code: string; sent: boolean };

    expect(answer).toMatchObject({ ok: false, code: "READ_BACK_MISMATCH", sent: true });
  });

  it("refuses a blank prompt before the engine is reached", async () => {
    const harness = harnessOf();

    const answer = (await harness.send({
      verb: "system",
      prompt: "   ",
      ...targetWith(CLAIM),
    })) as {
      ok: boolean;
      code: string;
    };

    expect(answer).toMatchObject({ ok: false, code: "AGENT_COMMAND_BAD_REQUEST" });
    expect(harness.engine.calls).toEqual([]);
  });
});

describe("the toolset verb over the claim route", () => {
  it("goes through the session-settings writer and reports the settled reading", async () => {
    const harness = harnessOf();
    const answer = (await harness.send({
      verb: "toolset",
      conversationId: CONVERSATION,
      preference: "memo",
      ...targetWith(CLAIM),
    })) as { ok: boolean; value: unknown; directory: unknown };

    expect(answer.ok).toBe(true);
    expect(answer.value).toEqual({
      agentId: AGENT,
      conversationId: CONVERSATION,
      preference: "memo",
      toolsets: { state: "absent" },
    });
    expect(harness.writer?.calls).toEqual([
      {
        scope: { agentId: AGENT, conversationId: CONVERSATION },
        generation: GENERATION,
        preference: "memo",
      },
    ]);
    expect(answer.directory).toEqual(DIRECTORY);
  });

  it("answers capability-unavailable when the process has no writer", async () => {
    const harness = harnessOf({ writer: null });

    const answer = (await harness.send({
      verb: "toolset",
      conversationId: CONVERSATION,
      preference: "memo",
      ...targetWith(CLAIM),
    })) as { ok: boolean; code: string; sent: boolean };

    expect(answer).toEqual({
      ok: false,
      code: "CAPABILITY_UNAVAILABLE",
      detail: "this process has no session-settings toolset writer.",
      sent: false,
    });
  });

  it("reports a preference that did not read back as a mismatch, sent", async () => {
    const harness = harnessOf({
      writer: writerSpy(() => ({ ok: true, value: readingOf("another") })),
    });

    const answer = (await harness.send({
      verb: "toolset",
      conversationId: CONVERSATION,
      preference: "memo",
      ...targetWith(CLAIM),
    })) as { ok: boolean; code: string; sent: boolean };

    expect(answer).toMatchObject({ ok: false, code: "READ_BACK_MISMATCH", sent: true });
  });

  it("passes a refusal from the settings action through as a toolset refusal", async () => {
    const harness = harnessOf({
      writer: writerSpy(() => ({
        ok: false,
        failure: { phase: "save", code: "engine-unreachable", detail: "the child was gone" },
      })),
    });

    const answer = (await harness.send({
      verb: "toolset",
      conversationId: CONVERSATION,
      preference: "memo",
      ...targetWith(CLAIM),
    })) as { ok: boolean; code: string; sent: boolean };

    expect(answer).toMatchObject({ ok: false, code: "TOOLSET_REFUSED", sent: true });
  });
});

describe("the extension verbs and the claim they were attributed to", () => {
  it("reports a write whose claim ended as stale with sent: true", async () => {
    const engine = engineOf();
    const owner = createDesktopAgentCommandOwner({
      invoke: engine.invoke,
      preferences: { get: () => undefined, set: () => undefined, delete: () => undefined },
      connection: engine.connection,
    });

    let handler: ((event: unknown, request?: unknown) => unknown) | null = null;
    const ipc: AgentCommandIpcMain = {
      handle(_channel, listener) {
        handler = listener;
      },
      removeHandler() {},
    };
    let resolves = 0;

    registerAgentCommandIpc({
      ipc,
      owner,
      bindings: {
        resolve: () => {
          resolves += 1;

          return resolves === 1 ? PANE : null;
        },
      },
      ledger: { keyOf: () => "win-1", generationOf: () => 1 },
    });

    const listen = handler as ((event: unknown, request?: unknown) => unknown) | null;

    if (listen === null) throw new Error("the route registered no handler");

    const answer = await listen(
      { sender: SENDER },
      { verb: "personality", preset: "memo", ...targetWith(CLAIM) },
    );

    expect(answer).toEqual({
      ok: false,
      code: "STALE_TARGET",
      detail: "the pane claim ended before the command answered",
      sent: true,
    });
  });

  it("does not treat a refusal that travelled as applied", async () => {
    const engine = engineOf({
      personality: { ok: false, code: "REJECTED", detail: "the engine said no" },
    });
    const harness = harnessOf({ engine });

    const answer = (await harness.send({
      verb: "personality",
      preset: "memo",
      ...targetWith(CLAIM),
    })) as { ok: boolean; code: string; sent: boolean };

    expect(answer).toMatchObject({ ok: false, code: "REFUSED", sent: true });
  });
});
