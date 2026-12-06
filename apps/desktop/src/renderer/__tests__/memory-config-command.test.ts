/**
 * The desktop pane's `/memory config` section: what it sends, what it prints and
 * what it refuses.
 *
 * The section is driven through the real command client over a fake preload
 * bridge, so every case proves the whole path this shell takes: the typed line is
 * read here, the shared client builds the request, and the receipt is drawn from
 * the answer the engine's shape really has. A fake bridge that answers the wrong
 * capability, or a receipt that printed the request instead of the read-back,
 * would be red.
 *
 * Every value here is synthetic; nothing reaches a real engine or a real window.
 */

import { describe, expect, it } from "vitest";

import { REFLECTION_SETTINGS_CAPABILITIES } from "@haruyuki/core/reflection";

import { MEMORY_CONFIG_PATH, buildMemoryConfigCommandSection } from "../memory-config-command.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The binding every case hands the section. */
const BINDING = { agentId: "agent-fixture", conversationId: "conversation-fixture" };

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

/** One command answer, as the renderer's client narrows it. */
function answered(data: unknown): unknown {
  return { ok: true, completion: "answered", data };
}

/** One call the fake bridge received. */
interface BridgeCall {
  readonly channel: string;
  readonly capability: string;
  readonly body: unknown;
  readonly runtime: unknown;
}

/**
 * A bridge that answers a scripted sequence and records every call.
 *
 * @param answers one reply per call, in order
 * @returns the bridge and the call log
 */
function bridgeOf(...answers: readonly unknown[]): {
  readonly calls: BridgeCall[];
  readonly bridge: { invoke: (channel: string, payload?: unknown) => Promise<unknown> };
} {
  const calls: BridgeCall[] = [];
  let next = 0;

  return {
    calls,
    bridge: {
      invoke: (channel, payload) => {
        const call = (payload ?? {}) as {
          readonly capability?: unknown;
          readonly body?: unknown;
          readonly runtime?: unknown;
        };

        calls.push({
          channel,
          capability: typeof call.capability === "string" ? call.capability : "",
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

/** The section over one scripted bridge, with a confirmed binding. */
function sectionOf(...answers: readonly unknown[]): {
  readonly calls: BridgeCall[];
  readonly section: { run: (path: string, args: string) => Promise<unknown> };
} {
  const { calls, bridge } = bridgeOf(...answers);
  const section = buildMemoryConfigCommandSection({ bridge, binding: BINDING });

  if (section === undefined || section.run === undefined) {
    throw new Error("the section did not advertise a runner");
  }

  return {
    calls,
    section: { run: (path, args) => section.run?.(path, args) ?? Promise.resolve(null) },
  };
}

/* ------------------------------------------------------------------------- */
/* The section's shape                                                       */
/* ------------------------------------------------------------------------- */

describe("the memory-config section", () => {
  it("is absent when the pane has no bridge or no confirmed pair", () => {
    expect(buildMemoryConfigCommandSection({ bridge: null, binding: BINDING })).toBeUndefined();
    expect(
      buildMemoryConfigCommandSection({
        bridge: bridgeOf().bridge,
        binding: null,
      }),
    ).toBeUndefined();
  });

  it("advertises exactly the one path and answers nothing else", async () => {
    const { section } = sectionOf(answered({ reflection_settings: record() }));

    expect(await section.run("memory init", "")).toEqual({ kind: "refused", reason: null });
  });

  it("answers a bare word by reading, and prints what the engine holds", async () => {
    const { calls, section } = sectionOf(
      answered({ success: true, reflection_settings: record() }),
    );

    const receipt = await section.run(MEMORY_CONFIG_PATH, "");

    expect(receipt).toMatchObject({ kind: "completed" });
    const output = (receipt as { output: string }).output;

    expect(output).toContain("trigger: compaction-event");
    expect(output).toContain("steps: 25");
    expect(output).toContain("after a compaction: yes");
    expect(output).toContain("every user messages: 0");
    expect(output).toContain("delete the session on success: yes");
    expect(output).toContain("timeout: 3 minutes");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      capability: REFLECTION_SETTINGS_CAPABILITIES.read,
      body: {},
      runtime: { agent_id: "agent-fixture", conversation_id: "conversation-fixture" },
    });
  });

  it("says 'not reported' for a member the engine omitted, never a zero", async () => {
    const sparse = record({
      onCompaction: undefined,
      everyUserMessages: undefined,
      deleteSessionOnSuccess: undefined,
      timeoutMinutes: undefined,
    });

    const { section } = sectionOf(answered({ reflection_settings: sparse }));
    const receipt = (await section.run(MEMORY_CONFIG_PATH, "")) as { output: string };

    expect(receipt.output).toContain("after a compaction: not reported");
    expect(receipt.output).toContain("every user messages: not reported");
    expect(receipt.output).toContain("delete the session on success: not reported");
    expect(receipt.output).toContain("timeout: not reported");
    expect(receipt.output).not.toContain("timeout: 0");
  });

  it("writes one named key, then prints the read-back rather than the request", async () => {
    const { calls, section } = sectionOf(
      // The read before the patch: the baseline the patch must restate.
      answered({ reflection_settings: record() }),
      // The patch's own answer.
      answered({ success: true, scope: "both", reflection_settings: record({ step_count: 40 }) }),
      // The read after the patch, which disagrees with the patch answer on purpose.
      answered({ reflection_settings: record({ step_count: 44, timeoutMinutes: undefined }) }),
    );

    const receipt = (await section.run(MEMORY_CONFIG_PATH, "steps 44")) as { output: string };

    expect(receipt.output).toContain("wrote steps = 44");
    expect(receipt.output).toContain("steps: 44");
    expect(receipt.output).not.toContain("steps: 40");
    expect(receipt.output).not.toContain("written, not read back");

    expect(calls.map((call) => call.capability)).toEqual([
      REFLECTION_SETTINGS_CAPABILITIES.read,
      REFLECTION_SETTINGS_CAPABILITIES.write,
      REFLECTION_SETTINGS_CAPABILITIES.read,
    ]);
    expect(calls[1]?.body).toEqual({ settings: { trigger: "step-count", step_count: 44 } });
  });

  it("says the state was written but not read back when the read after it fails", async () => {
    const { section } = sectionOf(
      answered({ reflection_settings: record() }),
      answered({ success: true, scope: "both", reflection_settings: record({ step_count: 40 }) }),
      { ok: false, code: "TIMEOUT", detail: "timeout after 10000 ms waiting for the read" },
    );

    const receipt = (await section.run(MEMORY_CONFIG_PATH, "steps 40")) as { output: string };

    expect(receipt.output).toContain("written, not read back");
    expect(receipt.output).toContain("steps: 40");
    expect(receipt.output).not.toContain("applied");
  });

  it("keeps the engine's own sentence on a refusal", async () => {
    const { section } = sectionOf(
      answered({ reflection_settings: record() }),
      answered({
        success: false,
        error: "invalid_reflection_settings_patch: step_count must be positive",
        reflection_settings: record(),
      }),
    );

    const refusal = await section.run(MEMORY_CONFIG_PATH, "steps 0");

    expect(refusal).toEqual({
      kind: "refused",
      reason: "invalid_reflection_settings_patch: step_count must be positive",
    });
  });

  it("refuses a malformed line before anything is sent", async () => {
    const { calls, section } = sectionOf();

    for (const line of ["steps", "steps -1", "trigger always", "compaction maybe", "volume 3"]) {
      const refusal = await section.run(MEMORY_CONFIG_PATH, line);
      expect(refusal, line).toMatchObject({ kind: "refused" });
    }

    expect(calls).toHaveLength(0);
  });

  it("refuses a write when the engine reported no baseline to restate", async () => {
    const { calls, section } = sectionOf(answered({ reflection_settings: null }));

    const refusal = await section.run(MEMORY_CONFIG_PATH, "timeout 5");

    expect(refusal).toMatchObject({ kind: "refused" });
    // Only the read that told this section there is no baseline was sent.
    expect(calls).toHaveLength(1);
  });
});
