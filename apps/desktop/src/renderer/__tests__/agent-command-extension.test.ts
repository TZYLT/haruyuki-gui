/**
 * The agent extension paths behind the window's bridge, without a host.
 *
 * The bridge is a fake that answers the two channels this wiring uses: the
 * claim-attributed command route and the native question route. What is proved
 * here is what the page would draw -- the confirmation gate, the read-back line
 * built from the engine's flags, the requires-recompile notice, the projection
 * for subagent runs, and that an unsettled write is reported as unknown without
 * being sent twice.
 */

import { describe, expect, it } from "vitest";
import type { SubagentEntity } from "@haruyuki/protocol";

import {
  buildWindowAgentCommandTransport,
  AGENT_COMMAND_ASK_CHANNEL,
  AGENT_COMMAND_CHANNEL,
  type AgentCommandBridge,
} from "../agent-command-transport-wiring.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 2;
const AGENT = "agent-ada";
const CONVERSATION = "conversation-1";
const CLAIM = "claim-1";

const DIRECTORY = {
  agents: [{ id: AGENT, name: "Ada", description: null }],
  pinnedIds: [AGENT],
  droppedIds: [],
} as const;

/** One recorded bridge call. */
interface Posted {
  readonly channel: string;
  readonly payload: unknown;
}

/** A bridge that answers from a handler and records every call. */
interface FakeBridge {
  readonly posted: Posted[];
  readonly bridge: AgentCommandBridge;
}

/**
 * @param answer what the fake bridge answers
 * @returns the bridge and its log
 */
function bridgeOf(
  answer: (channel: string, payload: Record<string, unknown>) => unknown | Promise<unknown>,
): FakeBridge {
  const posted: Posted[] = [];

  return {
    posted,
    bridge: {
      async invoke(channel: string, payload?: unknown) {
        posted.push({ channel, payload });

        return answer(channel, (payload ?? {}) as Record<string, unknown>);
      },
    },
  };
}

/** The question route answers one confirmation or one choice. */
function questionAnswer(value: boolean | string | null) {
  return (channel: string): unknown =>
    channel === AGENT_COMMAND_ASK_CHANNEL ? { ok: true, value } : null;
}

/** The one agent-transport input these cases share. */
function inputOf(
  bridge: AgentCommandBridge,
  overrides: {
    readonly subagents?: (conversationId: string) => readonly SubagentEntity[] | null;
    readonly focusToolset?: () => void;
  } = {},
) {
  return {
    bridge,
    claim: () => CLAIM,
    currentAgentId: () => AGENT,
    agentId: AGENT,
    home: HOME,
    generation: GENERATION,
    conversationId: CONVERSATION,
    ...(overrides.subagents === undefined ? {} : { subagents: overrides.subagents }),
    ...(overrides.focusToolset === undefined ? {} : { focusToolset: overrides.focusToolset }),
  };
}

/** @param command the request body @returns the answer for one command call */
function commandAnswer(
  answer: (body: Record<string, unknown>) => unknown,
): (channel: string, payload: Record<string, unknown>) => unknown {
  return (channel, payload) => (channel === AGENT_COMMAND_CHANNEL ? answer(payload) : null);
}

describe("the personality command", () => {
  it("asks for a preset, confirms, and shows flags the engine stated", async () => {
    let asked = 0;
    const fake = bridgeOf((channel, payload) => {
      if (channel === AGENT_COMMAND_ASK_CHANNEL) {
        asked += 1;

        return { ok: true, value: asked === 1 ? "memo" : true };
      }

      return {
        ok: true,
        value: { agentId: AGENT, changed: true, applied: false, requiresRecompile: true },
        directory: DIRECTORY,
      };
    });
    const transport = buildWindowAgentCommandTransport(inputOf(fake.bridge));

    const result = await transport.run("agent personality", "");

    expect(result).toEqual({
      kind: "completed",
      output: 'Personality "memo" for "Ada": changed, not applied, a recompile is required.',
    });
    expect(fake.posted.map((entry) => entry.channel)).toEqual([
      AGENT_COMMAND_ASK_CHANNEL,
      AGENT_COMMAND_ASK_CHANNEL,
      AGENT_COMMAND_CHANNEL,
    ]);
    expect(fake.posted[2]?.payload).toEqual({
      verb: "personality",
      preset: "memo",
      target: { agentId: AGENT, home: HOME, generation: GENERATION },
      claim: CLAIM,
    });
  });

  it("performs no write when the reader cancels the confirmation", async () => {
    let asked = 0;
    const fake = bridgeOf((channel) => {
      if (channel === AGENT_COMMAND_ASK_CHANNEL) {
        asked += 1;

        return { ok: true, value: asked === 1 ? "memo" : false };
      }

      throw new Error("the command route must not be reached");
    });
    const transport = buildWindowAgentCommandTransport(inputOf(fake.bridge));

    expect(await transport.run("agent personality", "")).toEqual({ kind: "refused", reason: null });
    expect(fake.posted.some((entry) => entry.channel === AGENT_COMMAND_CHANNEL)).toBe(false);
  });

  it("reports a write whose effect nobody proved as unknown, without a retry", async () => {
    let asked = 0;
    let commands = 0;
    const fake = bridgeOf((channel) => {
      if (channel === AGENT_COMMAND_ASK_CHANNEL) {
        asked += 1;

        return { ok: true, value: asked === 1 ? "memo" : true };
      }

      commands += 1;
      throw new Error("the bridge closed after the request may have left");
    });
    const transport = buildWindowAgentCommandTransport(inputOf(fake.bridge));

    expect(await transport.run("agent personality", "")).toEqual({ kind: "unknown" });
    expect(commands).toBe(1);
  });
});

describe("the system command", () => {
  it("sends the prompt exactly as typed and reports the read-back", async () => {
    const fake = bridgeOf(
      commandAnswer(() => ({
        ok: true,
        value: {
          agentId: AGENT,
          system: "  keep my spacing  ",
          requiresRecompile: true,
          confirmation: "answered",
        },
        directory: DIRECTORY,
      })),
    );
    const transport = buildWindowAgentCommandTransport(inputOf(fake.bridge));

    const result = await transport.run("agent system", "  keep my spacing  ");

    expect(result).toEqual({
      kind: "completed",
      output:
        'System prompt for "Ada" read back: "  keep my spacing  "; it takes effect after a recompile.',
    });
    expect(fake.posted[0]?.payload).toEqual({
      verb: "system",
      prompt: "  keep my spacing  ",
      target: { agentId: AGENT, home: HOME, generation: GENERATION },
      claim: CLAIM,
    });
  });

  it("refuses a blank prompt before the command route is called", async () => {
    const fake = bridgeOf(commandAnswer(() => ({ ok: true })));
    const transport = buildWindowAgentCommandTransport(inputOf(fake.bridge));

    expect(await transport.run("agent system", "   ")).toEqual({
      kind: "refused",
      reason: "a system prompt needs text.",
    });
    expect(fake.posted).toEqual([]);
  });
});

describe("the toolset command", () => {
  it("names the settings control for a bare line and writes nothing", async () => {
    const fake = bridgeOf(commandAnswer(() => ({ ok: true })));
    const transport = buildWindowAgentCommandTransport(inputOf(fake.bridge));

    expect(await transport.run("agent toolset", "")).toEqual({
      kind: "completed",
      output: "The toolset is changed in Settings > Execution.",
    });
    expect(fake.posted).toEqual([]);
  });

  it("opens the settings control for a bare line when the window can navigate", async () => {
    const fake = bridgeOf(commandAnswer(() => ({ ok: true })));
    let opened = 0;
    const transport = buildWindowAgentCommandTransport(
      inputOf(fake.bridge, {
        focusToolset: () => {
          opened += 1;
        },
      }),
    );

    expect(await transport.run("agent toolset", "")).toEqual({ kind: "completed", output: null });
    expect(opened).toBe(1);
    expect(fake.posted).toEqual([]);
  });

  it("sends a named preference with the conversation and shows the settled reading", async () => {
    const fake = bridgeOf(
      commandAnswer(() => ({
        ok: true,
        value: {
          agentId: AGENT,
          conversationId: CONVERSATION,
          preference: "memo",
          toolsets: { state: "absent" },
        },
        directory: DIRECTORY,
      })),
    );
    const transport = buildWindowAgentCommandTransport(inputOf(fake.bridge));

    const result = await transport.run("agent toolset", "memo");

    expect(result).toEqual({
      kind: "completed",
      output: 'Toolset for "conversation-1" is "memo".',
    });
    expect(fake.posted[0]?.payload).toEqual({
      verb: "toolset",
      preference: "memo",
      conversationId: CONVERSATION,
      target: { agentId: AGENT, home: HOME, generation: GENERATION },
      claim: CLAIM,
    });
  });

  it("reports an engine refusal with its own sentence", async () => {
    const fake = bridgeOf(
      commandAnswer(() => ({
        ok: false,
        code: "TOOLSET_REFUSED",
        detail: "no such toolset",
        sent: true,
      })),
    );
    const transport = buildWindowAgentCommandTransport(inputOf(fake.bridge));

    expect(await transport.run("agent toolset", "missing")).toEqual({
      kind: "refused",
      reason: "no such toolset",
    });
  });
});

describe("the subagents command", () => {
  const running: SubagentEntity = {
    subagentId: "sub-1",
    parentAgentId: AGENT,
    conversationId: CONVERSATION,
    type: "General-purpose",
    description: null,
    status: "running",
    totalTokens: null,
    durationMs: null,
    error: null,
  };
  const completed: SubagentEntity = { ...running, subagentId: "sub-2", status: "completed" };

  it("counts the runtime's published runs instead of drawing a list", async () => {
    const fake = bridgeOf(commandAnswer(() => ({ ok: true })));
    const transport = buildWindowAgentCommandTransport(
      inputOf(fake.bridge, { subagents: () => [running, completed] }),
    );

    expect(await transport.run("agent subagents", "")).toEqual({
      kind: "completed",
      output: "2 subagent runs (1 running, 1 completed).",
    });
    expect(fake.posted).toEqual([]);
  });

  it("keeps an empty published table apart from an unpublished one", async () => {
    const fake = bridgeOf(commandAnswer(() => ({ ok: true })));
    const empty = buildWindowAgentCommandTransport(inputOf(fake.bridge, { subagents: () => [] }));
    const unpublished = buildWindowAgentCommandTransport(
      inputOf(fake.bridge, { subagents: () => null }),
    );

    expect(await empty.run("agent subagents", "")).toEqual({
      kind: "completed",
      output: "No subagent runs for this conversation.",
    });
    expect(await unpublished.run("agent subagents", "")).toEqual({
      kind: "refused",
      reason: "the runtime has not published subagent runs for this conversation.",
    });
  });

  it("is not offered when the window has no subagent projection", () => {
    const fake = bridgeOf(commandAnswer(() => ({ ok: true })));
    const transport = buildWindowAgentCommandTransport(inputOf(fake.bridge));

    expect(transport.supports("agent subagents")).toBe(false);
  });
});

describe("the extension paths' availability", () => {
  it("offers the three engine verbs for a complete binding", () => {
    const fake = bridgeOf(commandAnswer(() => ({ ok: true })));
    const transport = buildWindowAgentCommandTransport(inputOf(fake.bridge));

    expect(transport.supports("agent personality")).toBe(true);
    expect(transport.supports("agent system")).toBe(true);
    expect(transport.supports("agent toolset")).toBe(true);
  });

  it("offers nothing when the pane names no home or activation", () => {
    const fake = bridgeOf(commandAnswer(() => ({ ok: true })));
    const transport = buildWindowAgentCommandTransport({
      ...inputOf(fake.bridge),
      home: null,
      generation: null,
    });

    expect(transport.supports("agent personality")).toBe(false);
    expect(transport.supports("agent toolset")).toBe(false);
  });
});
