import { describe, expect, it } from "vitest";

import type { SubagentEntity } from "@haruyuki/protocol";

import type { CommandCall, CommandReply } from "../command/types.js";
import { replyWireOf } from "../engine/client/capability-names.js";
import { createFrameReader } from "../engine/client/frame-reader.js";
import type {
  SessionSettingsReading,
  SessionSettingsScope,
} from "../engine/client/session-settings-reading.js";
import type { SessionSettingsSettled } from "../engine/client/conversation-settings.js";
import {
  AGENT_EFFECTIVE_TOOLSET_SOURCE,
  AGENT_EXTENSION_FAILURE_CODES,
  AGENT_PERSONALITY_PRESETS,
  AGENT_PERSONALITY_REFUSAL_REASONS,
  applyAgentPersonality,
  readSubagentRuns,
  writeAgentSystemPrompt,
  writeAgentToolset,
  type AgentExtensionPort,
  type AgentExtensionTarget,
  type AgentSubagentPort,
  type AgentToolsetPort,
} from "./agent-extension-actions.js";

const HOME = "home-one";
const GENERATION = 7;
const CONNECTION = { home: HOME, generation: GENERATION };
const AGENT = "agent-ada";
const CONVERSATION = "conversation-1";

const TARGET: AgentExtensionTarget = { agentId: AGENT, scope: CONNECTION };
const PAIR = { agentId: AGENT, conversationId: CONVERSATION, scope: CONNECTION };

/** An answered reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The engine wrote the request down and never answered it. */
function accepted(): CommandReply {
  return { ok: true, completion: "accepted" };
}

/**
 * One failure reply, with the code spelled where it is used.
 *
 * @param code one of the command layer's or the engine client's codes
 * @param text the engine's own words, when it had any
 * @returns the failing reply
 */
function refuse(
  code:
    | "COMMAND_UNKNOWN_CAPABILITY"
    | "COMMAND_CAPABILITY_UNAVAILABLE"
    | "REJECTED"
    | "TIMEOUT"
    | "NOT_CONNECTED",
  text?: string,
): CommandReply {
  const base = { ok: false, code, detail: "the request was refused" } as const;

  return text === undefined ? base : { ...base, engineText: text };
}

interface Handler {
  readonly answer?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
}

/** A command path that records every call and answers from the handler. */
function portOf(
  handler: Handler,
  connection: () => { home: string; generation: number } = () => CONNECTION,
): { readonly port: AgentExtensionPort; readonly calls: readonly CommandCall[] } {
  const calls: CommandCall[] = [];

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return handler.answer === undefined
      ? refuse("REJECTED", "no answer was set up for this test")
      : handler.answer(call);
  };

  return { port: { invoke, connection }, calls };
}

/** Answer through the production decoder, which consumes the wire verdict. */
function personalityAnswer(fields: Record<string, unknown>): CommandReply {
  const response = createFrameReader().responseOf({
    type: replyWireOf("agent.personalityApply"),
    request_id: "personality-1",
    success: true,
    changed: true,
    applied: false,
    requires_recompile: true,
    ...fields,
  });
  if (response === undefined) throw new Error("personality test frame was not recognized");
  return response.ok
    ? answered(response.data)
    : {
        ok: false,
        code: response.error.code,
        detail: response.error.detail,
      };
}

/** One settled session settings reading for a pair. */
function reading(
  fields: {
    readonly scope?: SessionSettingsScope;
    readonly generation?: number;
    readonly preference?: string | null;
  } = {},
): SessionSettingsReading {
  return {
    scope: fields.scope ?? { agentId: AGENT, conversationId: CONVERSATION },
    generation: fields.generation ?? GENERATION,
    permissionMode: null,
    permissionModeLock: "unlocked",
    rules: { state: "none" },
    cwd: null,
    cwdRevision: null,
    toolsets: { state: "absent" },
    toolsetPreference: "preference" in fields ? (fields.preference ?? null) : "codex",
  };
}

/** One settled answer, success or failure. */
function settledOk(value: SessionSettingsReading): SessionSettingsSettled<SessionSettingsReading> {
  return { ok: true, value };
}

describe("the personality vocabulary this module mirrors", () => {
  it("offers the five presets the contract accepts", () => {
    expect(AGENT_PERSONALITY_PRESETS).toEqual(["blank", "kawaii", "linus", "memo", "tutorial"]);
  });

  it("carries the engine's five refusal reasons", () => {
    expect(AGENT_PERSONALITY_REFUSAL_REASONS).toEqual([
      "apply_failed",
      "busy",
      "dirty_worktree",
      "memfs_disabled",
      "unknown_personality",
    ]);
  });

  it("keeps every failure code spelled once", () => {
    expect(new Set(AGENT_EXTENSION_FAILURE_CODES).size).toBe(AGENT_EXTENSION_FAILURE_CODES.length);
  });
});

describe("applying a personality", () => {
  it("sends the registered capability and reports the engine's own flags", async () => {
    const { port, calls } = portOf({ answer: () => personalityAnswer({}) });

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(calls).toEqual([
      { capability: "agent.personalityApply", body: { agent_id: AGENT, personality: "memo" } },
    ]);
    expect(result).toEqual({
      ok: true,
      value: { agentId: AGENT, changed: true, applied: false, requiresRecompile: true },
    });
  });

  it("reports a no-op switch as an answer, not a failure", async () => {
    const { port } = portOf({
      answer: () => personalityAnswer({ changed: false, applied: true, requires_recompile: false }),
    });

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(result).toEqual({
      ok: true,
      value: { agentId: AGENT, changed: false, applied: true, requiresRecompile: false },
    });
  });

  it("refuses a preset outside the contract without spending a request", async () => {
    const { port, calls } = portOf({ answer: () => personalityAnswer({}) });

    const result = await applyAgentPersonality(port, TARGET, "coding");

    expect(calls).toEqual([]);
    expect(result).toMatchObject({
      ok: false,
      code: "UNKNOWN_PRESET",
      reason: "unknown_personality",
      sent: false,
    });
  });

  it.each([
    ["memfs_disabled", "the memory filesystem is off for this agent"],
    ["dirty_worktree", "the memory repository has uncommitted changes"],
    ["busy", "another switch is still in flight"],
    ["unknown_personality", "the preset is not one the handler accepts"],
    ["apply_failed", "the rewrite threw"],
  ])("carries the engine's %s refusal", async (reason, text) => {
    const { port } = portOf({
      answer: () => personalityAnswer({ success: false, reason, error: text }),
    });

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(result).toMatchObject({ ok: false, code: "REFUSED", sent: true });
    expect(result.ok ? null : result.reason).toBeUndefined();
    expect(result.ok ? null : result.detail).toContain(text);
  });

  it("does not invent a reason the engine did not state", async () => {
    const { port } = portOf({
      answer: () => personalityAnswer({ success: false, error: "something broke" }),
    });

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(result).toMatchObject({ ok: false, code: "REFUSED", sent: true });
    expect(result.ok ? null : result.reason).toBeUndefined();
  });

  it("refuses when the engine did not state its outcome", async () => {
    const { port } = portOf({ answer: () => personalityAnswer({ requires_recompile: undefined }) });

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(result).toMatchObject({ ok: false, code: "UNREADABLE", sent: true });
  });

  it("names a build without the row instead of offering a retry", async () => {
    const { port } = portOf({ answer: () => refuse("COMMAND_UNKNOWN_CAPABILITY") });

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(result).toMatchObject({ ok: false, code: "CAPABILITY_UNAVAILABLE", sent: false });
    expect(result.ok ? "" : result.detail).toContain("registers no personality capability");
  });

  it("names a runtime that does not offer the row", async () => {
    const { port } = portOf({ answer: () => refuse("COMMAND_CAPABILITY_UNAVAILABLE") });

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(result).toMatchObject({ ok: false, code: "CAPABILITY_UNAVAILABLE", sent: false });
    expect(result.ok ? "" : result.detail).toContain("does not offer");
  });

  it("reports a plain engine refusal as sent", async () => {
    const { port } = portOf({ answer: () => refuse("REJECTED", "the agent is gone") });

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(result).toMatchObject({
      ok: false,
      code: "REFUSED",
      sent: true,
      detail: "the agent is gone",
    });
  });

  it("does not send under a connection that already moved", async () => {
    const { port, calls } = portOf({ answer: () => personalityAnswer({}) }, () => ({
      home: HOME,
      generation: GENERATION + 1,
    }));

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(calls).toEqual([]);
    expect(result).toMatchObject({ ok: false, code: "STALE_TARGET", sent: false });
  });

  it("does not attribute a late answer to the page that is drawn now", async () => {
    let live = GENERATION;

    const { port } = portOf(
      {
        answer: () => {
          live = GENERATION + 1;

          return personalityAnswer({});
        },
      },
      () => ({ home: HOME, generation: live }),
    );

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(result).toMatchObject({ ok: false, code: "STALE_TARGET", sent: true });
  });

  it("reports a command path that threw as unreadable", async () => {
    const { port } = portOf({
      answer: () => {
        throw new Error("the socket closed");
      },
    });

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(result).toMatchObject({
      ok: false,
      code: "UNREADABLE",
      sent: true,
      detail: "the socket closed",
    });
  });

  it("refuses to call an accepted write an applied one", async () => {
    const { port } = portOf({ answer: () => accepted() });

    const result = await applyAgentPersonality(port, TARGET, "memo");

    expect(result).toMatchObject({ ok: false, code: "UNCONFIRMED", sent: true });
  });

  it("refuses a target that names no agent", async () => {
    const { port, calls } = portOf({ answer: () => personalityAnswer({}) });

    const result = await applyAgentPersonality(port, { agentId: "", scope: CONNECTION }, "memo");

    expect(calls).toEqual([]);
    expect(result).toMatchObject({ ok: false, code: "INVALID_TARGET" });
  });

  it("refuses a target whose connection cannot be named", async () => {
    const { port } = portOf({ answer: () => personalityAnswer({}) });

    const result = await applyAgentPersonality(
      port,
      { agentId: AGENT, scope: { home: "", generation: GENERATION } },
      "memo",
    );

    expect(result).toMatchObject({ ok: false, code: "INVALID_TARGET" });
  });
});

describe("writing a system prompt", () => {
  it("writes the field, then reads the record back", async () => {
    const { port, calls } = portOf({
      answer: (call) =>
        call.capability === "agent.update"
          ? answered({ agent: { id: AGENT, name: "Ada", system: "be terse" } })
          : answered({ agent: { id: AGENT, name: "Ada", system: "be terse" } }),
    });

    const result = await writeAgentSystemPrompt(port, TARGET, "be terse");

    expect(calls.map((call) => call.capability)).toEqual(["agent.update", "agent.get"]);
    expect(calls[0]?.body).toEqual({ agent_id: AGENT, body: { system: "be terse" } });
    expect(calls[1]?.body).toEqual({ agent_id: AGENT });
    expect(result).toEqual({
      ok: true,
      value: {
        agentId: AGENT,
        system: "be terse",
        requiresRecompile: true,
        confirmation: "answered",
      },
    });
  });

  it("keeps the prompt's own spacing", async () => {
    const { port, calls } = portOf({
      answer: () => answered({ agent: { id: AGENT, system: "  two spaces in  " } }),
    });

    const result = await writeAgentSystemPrompt(port, TARGET, "  two spaces in  ");

    expect(calls[0]?.body).toEqual({ agent_id: AGENT, body: { system: "  two spaces in  " } });
    expect(result.ok ? result.value.system : null).toBe("  two spaces in  ");
  });

  it("accepts a reading alone when the write's own answer was lost", async () => {
    const { port } = portOf({
      answer: (call) =>
        call.capability === "agent.update"
          ? refuse("TIMEOUT")
          : answered({ agent: { id: AGENT, system: "be terse" } }),
    });

    const result = await writeAgentSystemPrompt(port, TARGET, "be terse");

    expect(result.ok ? result.value.confirmation : null).toBe("readback");
  });

  it("reports a record that did not take the value", async () => {
    const { port } = portOf({
      answer: (call) =>
        call.capability === "agent.update"
          ? answered({ agent: { id: AGENT, system: "the old prompt" } })
          : answered({ agent: { id: AGENT, system: "the old prompt" } }),
    });

    const result = await writeAgentSystemPrompt(port, TARGET, "be terse");

    expect(result).toMatchObject({ ok: false, code: "READ_BACK_MISMATCH", sent: true });
  });

  it("refuses a blank prompt without sending", async () => {
    const { port, calls } = portOf({ answer: () => answered({}) });

    const result = await writeAgentSystemPrompt(port, TARGET, "   ");

    expect(calls).toEqual([]);
    expect(result).toMatchObject({ ok: false, code: "EMPTY_SYSTEM_PROMPT", sent: false });
  });

  it("does not mistake another agent's record for this one", async () => {
    const { port } = portOf({
      answer: (call) =>
        call.capability === "agent.update"
          ? answered({})
          : answered({ agent: { id: "agent-bo", system: "be terse" } }),
    });

    const result = await writeAgentSystemPrompt(port, TARGET, "be terse");

    expect(result).toMatchObject({ ok: false, code: "STALE_TARGET", sent: true });
  });

  it("reports an unreadable read-back rather than a mismatch it cannot see", async () => {
    const { port } = portOf({
      answer: (call) =>
        call.capability === "agent.update" ? answered({}) : refuse("NOT_CONNECTED"),
    });

    const result = await writeAgentSystemPrompt(port, TARGET, "be terse");

    expect(result).toMatchObject({ ok: false, code: "REFUSED" });
  });

  it("refuses a blank record with no system field as unreadable", async () => {
    const { port } = portOf({ answer: () => answered({ agent: { id: AGENT } }) });

    const result = await writeAgentSystemPrompt(port, TARGET, "be terse");

    expect(result).toMatchObject({ ok: false, code: "READ_BACK_MISMATCH", sent: true });
  });

  it("does not send under a connection that already moved", async () => {
    const { port, calls } = portOf({ answer: () => answered({}) }, () => ({
      home: HOME,
      generation: GENERATION + 1,
    }));

    const result = await writeAgentSystemPrompt(port, TARGET, "be terse");

    expect(calls).toEqual([]);
    expect(result).toMatchObject({ ok: false, code: "STALE_TARGET", sent: false });
  });

  it("does not send for a target that names no conversation-free agent", async () => {
    const { port, calls } = portOf({ answer: () => answered({}) });

    const result = await writeAgentSystemPrompt(port, { agentId: "", scope: CONNECTION }, "x");

    expect(calls).toEqual([]);
    expect(result).toMatchObject({ ok: false, code: "INVALID_TARGET" });
  });
});

describe("writing the toolset preference", () => {
  it("passes the captured pair and generation, then reports the settled reading", async () => {
    const requests: unknown[] = [];
    const port: AgentToolsetPort = {
      writeToolset: async (request) => {
        requests.push(request);

        return settledOk(reading());
      },
      connection: () => CONNECTION,
    };

    const result = await writeAgentToolset(port, PAIR, "codex");

    expect(requests).toEqual([
      {
        scope: { agentId: AGENT, conversationId: CONVERSATION },
        generation: GENERATION,
        preference: "codex",
      },
    ]);
    expect(result).toEqual({
      ok: true,
      value: {
        agentId: AGENT,
        conversationId: CONVERSATION,
        preference: "codex",
        toolsets: { state: "absent" },
      },
    });
  });

  it("reports the preference the reading states, not the one that was asked for", async () => {
    const port: AgentToolsetPort = {
      writeToolset: async () => settledOk(reading({ preference: "auto" })),
      connection: () => CONNECTION,
    };

    const result = await writeAgentToolset(port, PAIR, "codex");

    expect(result).toMatchObject({ ok: false, code: "READ_BACK_MISMATCH", sent: true });
  });

  it("refuses a reading about another conversation", async () => {
    const port: AgentToolsetPort = {
      writeToolset: async () =>
        settledOk(reading({ scope: { agentId: AGENT, conversationId: "conversation-2" } })),
      connection: () => CONNECTION,
    };

    const result = await writeAgentToolset(port, PAIR, "codex");

    expect(result).toMatchObject({ ok: false, code: "READ_BACK_MISMATCH", sent: true });
  });

  it("refuses a reading stamped with another generation", async () => {
    const port: AgentToolsetPort = {
      writeToolset: async () => settledOk(reading({ generation: GENERATION + 1 })),
      connection: () => CONNECTION,
    };

    const result = await writeAgentToolset(port, PAIR, "codex");

    expect(result).toMatchObject({ ok: false, code: "STALE_TARGET", sent: true });
  });

  it("keeps the settings action's own refusal classification", async () => {
    const port: AgentToolsetPort = {
      writeToolset: async () => ({
        ok: false,
        failure: {
          phase: "save",
          code: "toolset-not-offered",
          detail: "the preference was not offered",
        },
      }),
      connection: () => CONNECTION,
    };

    const result = await writeAgentToolset(port, PAIR, "bogus");

    expect(result).toMatchObject({ ok: false, code: "TOOLSET_REFUSED", sent: true });
    expect(result.ok ? "" : result.detail).toContain("save/toolset-not-offered");
    expect(result.ok ? "" : result.detail).toContain("the preference was not offered");
  });

  it("does not write under a connection that already moved", async () => {
    let called = false;

    const port: AgentToolsetPort = {
      writeToolset: async () => {
        called = true;

        return settledOk(reading());
      },
      connection: () => ({ home: HOME, generation: GENERATION + 1 }),
    };

    const result = await writeAgentToolset(port, PAIR, "codex");

    expect(called).toBe(false);
    expect(result).toMatchObject({ ok: false, code: "STALE_TARGET", sent: false });
  });

  it("names where the effective toolset is projected instead of inventing it", () => {
    expect(AGENT_EFFECTIVE_TOOLSET_SOURCE).toBe("device-status currentToolset");
  });
});

/** One run row, with the fields the transcript draws. */
function runRow(id: string, status: SubagentEntity["status"]): SubagentEntity {
  return {
    subagentId: id,
    parentAgentId: AGENT,
    conversationId: CONVERSATION,
    type: "General-purpose",
    description: null,
    status,
    totalTokens: null,
    durationMs: null,
    error: null,
  };
}

/** A runtime table that records the conversation ids it was asked about. */
function subagentPortOf(
  table: readonly SubagentEntity[] | null,
  connection: () => { home: string; generation: number } = () => CONNECTION,
): { readonly port: AgentSubagentPort; readonly asked: readonly string[] } {
  const asked: string[] = [];

  return {
    port: {
      subagents: (conversationId) => {
        asked.push(conversationId);

        return table;
      },
      connection,
    },
    asked,
  };
}

describe("reading subagent runs", () => {
  const target = { conversationId: CONVERSATION, scope: CONNECTION };

  it("passes the published rows through unchanged", () => {
    const rows = [runRow("run-1", "running"), runRow("run-2", "completed")];
    const { port, asked } = subagentPortOf(rows);

    const result = readSubagentRuns(port, target);

    expect(asked).toEqual([CONVERSATION]);
    expect(result).toEqual({ ok: true, value: { conversationId: CONVERSATION, runs: rows } });
  });

  it("reports an empty table as 'nothing was delegated'", () => {
    const { port } = subagentPortOf([]);

    const result = readSubagentRuns(port, target);

    expect(result).toEqual({ ok: true, value: { conversationId: CONVERSATION, runs: [] } });
  });

  it("keeps an unpublished table apart from an empty one", () => {
    const { port } = subagentPortOf(null);

    const result = readSubagentRuns(port, target);

    expect(result).toMatchObject({ ok: false, code: "SUBAGENTS_UNREADABLE", sent: false });
  });

  it("does not read a table from a connection that already moved", () => {
    const { port, asked } = subagentPortOf([], () => ({
      home: HOME,
      generation: GENERATION + 1,
    }));

    const result = readSubagentRuns(port, target);

    expect(asked).toEqual([]);
    expect(result).toMatchObject({ ok: false, code: "STALE_TARGET" });
  });

  it("drops a table published by the previous connection", () => {
    let reads = 0;

    const port: AgentSubagentPort = {
      subagents: () => [],
      connection: () => {
        reads += 1;

        // The first fence agrees with the page; the second one runs after the
        // read and finds the engine child has restarted under it.
        return reads === 1 ? CONNECTION : { home: HOME, generation: GENERATION + 1 };
      },
    };

    const result = readSubagentRuns(port, target);

    expect(result).toMatchObject({ ok: false, code: "STALE_TARGET" });
  });

  it("refuses a target that names no conversation", () => {
    const { port, asked } = subagentPortOf([]);

    const result = readSubagentRuns(port, { conversationId: "", scope: CONNECTION });

    expect(asked).toEqual([]);
    expect(result).toMatchObject({ ok: false, code: "INVALID_TARGET" });
  });

  it("refuses a target whose connection cannot be read", () => {
    const { port } = subagentPortOf([], () => {
      throw new Error("no host");
    });

    const result = readSubagentRuns(port, target);

    expect(result).toMatchObject({ ok: false, code: "STALE_TARGET" });
  });
});
