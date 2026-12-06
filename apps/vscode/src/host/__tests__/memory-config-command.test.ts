/**
 * The panel's `/memory config` dispatcher: what it sends over the live command
 * route, what it prints and what it refuses.
 *
 * The dispatcher is driven through the real shared client over a fake runtime
 * slice, so every case proves the path this shell takes: the typed line is read
 * here, the client builds the request with the verified binding's runtime, and
 * the receipt is drawn from the engine's own answer shape. A fake that answered
 * the wrong capability, or a receipt that printed the request instead of the
 * read-back, would be red.
 *
 * Every value here is synthetic; nothing reaches a real engine or a real home.
 */

import { describe, expect, it } from "vitest";

import { REFLECTION_SETTINGS_CAPABILITIES } from "@haruyuki/core/reflection";
import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  MEMORY_CONFIG_COMMAND_OWNER,
  MEMORY_CONFIG_PATH,
  createMemoryConfigCommandDispatch,
  createMemoryConfigCommandOwner,
} from "../memory-config-command.js";
import type { AgentCommandSource } from "../agent-command-owner.js";
import type { PanelCommandScope } from "../../shared/panel-command-messages.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The binding the host verified for this panel. */
const SCOPE: PanelCommandScope = {
  agentId: "agent-fixture",
  conversationId: "conversation-fixture",
};

/** The home the fake runtime is serving. */
const HOME = "C:/fixture/home";

/** One record in the shape the engine answered with. */
function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agent_id: "agent-fixture",
    trigger: "compaction-event",
    step_count: 25,
    onCompaction: true,
    everyUserMessages: 0,
    deleteSessionOnSuccess: true,
    timeoutMinutes: 3,
    merge: "auto",
    merge_instructions: "",
    ...overrides,
  };
}

/** One answered command. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One call the fake runtime received. */
interface HostCall {
  readonly home: string;
  readonly capability: string;
  readonly body: unknown;
  readonly runtime: unknown;
}

/**
 * A runtime slice over a scripted answer sequence.
 *
 * @param answers one reply per call, in order
 * @returns the source and the call log
 */
function sourceOf(...answers: readonly CommandReply[]): {
  readonly calls: HostCall[];
  readonly source: AgentCommandSource;
} {
  const calls: HostCall[] = [];
  let next = 0;

  return {
    calls,
    source: {
      connection: () => ({ home: HOME, generation: 7, phase: "connected" }),
      invoke: (home, call: CommandCall) => {
        calls.push({
          home,
          capability: call.capability,
          body: call.body,
          runtime: call.runtime,
        });

        const answer = answers[next];
        next += 1;

        return answer === undefined
          ? Promise.reject(new Error("the fixture ran out of answers"))
          : Promise.resolve(answer);
      },
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The dispatcher                                                            */
/* ------------------------------------------------------------------------- */

describe("the panel memory-config dispatcher", () => {
  it("carries the one path and refuses anything else", async () => {
    const { source } = sourceOf();
    const dispatch = createMemoryConfigCommandDispatch({ source });

    expect(dispatch.handles(MEMORY_CONFIG_PATH)).toBe(true);
    expect(dispatch.handles("memory memfs")).toBe(false);
    expect(await dispatch.run(SCOPE, "memory init", "")).toMatchObject({ ok: false });
  });

  it("registers under the owner id its row declares", () => {
    const { source } = sourceOf();

    expect(createMemoryConfigCommandOwner({ source }).owner).toBe(MEMORY_CONFIG_COMMAND_OWNER);
  });

  it("answers a bare word by reading, over the live home and the verified pair", async () => {
    const { calls, source } = sourceOf(answered({ success: true, reflection_settings: record() }));

    const reply = await createMemoryConfigCommandDispatch({ source }).run(
      SCOPE,
      MEMORY_CONFIG_PATH,
      "",
    );

    expect(reply.ok ? (reply as { data: { output: string } }).data.output : "").toContain(
      "trigger: compaction-event",
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      home: HOME,
      capability: REFLECTION_SETTINGS_CAPABILITIES.read,
      runtime: { agent_id: "agent-fixture", conversation_id: "conversation-fixture" },
    });
  });

  it("writes one named key and prints the read-back, not the request", async () => {
    const { calls, source } = sourceOf(
      answered({ reflection_settings: record() }),
      answered({
        success: true,
        scope: "both",
        reflection_settings: record({ timeoutMinutes: 9 }),
      }),
      answered({ reflection_settings: record({ timeoutMinutes: 12 }) }),
    );

    const reply = await createMemoryConfigCommandDispatch({ source }).run(
      SCOPE,
      MEMORY_CONFIG_PATH,
      "timeout 12",
    );

    const output = reply.ok ? (reply as { data: { output: string } }).data.output : "";

    expect(output).toContain("wrote timeout = 12");
    expect(output).toContain("timeout: 12 minutes");
    expect(output).not.toContain("timeout: 9 minutes");

    expect(calls.map((call) => call.capability)).toEqual([
      REFLECTION_SETTINGS_CAPABILITIES.read,
      REFLECTION_SETTINGS_CAPABILITIES.write,
      REFLECTION_SETTINGS_CAPABILITIES.read,
    ]);
  });

  it("says written-but-not-read-back when the read after the write fails", async () => {
    const { source } = sourceOf(
      answered({ reflection_settings: record() }),
      answered({ success: true, scope: "global", reflection_settings: record({ step_count: 30 }) }),
      { ok: false, code: "NOT_CONNECTED", detail: "no live channel" },
    );

    const reply = await createMemoryConfigCommandDispatch({ source }).run(
      SCOPE,
      MEMORY_CONFIG_PATH,
      "steps 30",
    );

    const output = reply.ok ? (reply as { data: { output: string } }).data.output : "";

    expect(output).toContain("written, not read back");
    expect(output).toContain("steps: 30");
  });

  it("keeps the engine's own sentence on a refusal and sends no read", async () => {
    const { calls, source } = sourceOf(
      answered({ reflection_settings: record() }),
      answered({
        success: false,
        error: "invalid_reflection_settings_patch: trigger",
        reflection_settings: record(),
      }),
    );

    const reply = await createMemoryConfigCommandDispatch({ source }).run(
      SCOPE,
      MEMORY_CONFIG_PATH,
      "trigger compaction-event",
    );

    expect(reply).toMatchObject({
      ok: false,
      detail: "invalid_reflection_settings_patch: trigger",
    });
    expect(calls).toHaveLength(2);
  });

  it("refuses a malformed line before anything is sent", async () => {
    const { calls, source } = sourceOf();
    const dispatch = createMemoryConfigCommandDispatch({ source });

    for (const line of ["steps", "steps -2", "trigger hourly", "delete-session yes"]) {
      expect(await dispatch.run(SCOPE, MEMORY_CONFIG_PATH, line), line).toMatchObject({
        ok: false,
      });
    }

    expect(calls).toHaveLength(0);
  });

  it("refuses without sending when the engine is not connected", async () => {
    const calls: HostCall[] = [];
    const source: AgentCommandSource = {
      connection: () => ({ home: "", generation: 0, phase: "idle" }),
      invoke: () => {
        calls.push({ home: "", capability: "", body: undefined, runtime: undefined });
        return Promise.resolve({ ok: true as const, completion: "answered" as const, data: {} });
      },
    };

    const reply = await createMemoryConfigCommandDispatch({ source }).run(
      SCOPE,
      MEMORY_CONFIG_PATH,
      "",
    );

    expect(reply).toMatchObject({ ok: false });
    expect(reply.ok ? "" : reply.detail).toContain("not connected");
    expect(calls).toHaveLength(0);
  });
});
