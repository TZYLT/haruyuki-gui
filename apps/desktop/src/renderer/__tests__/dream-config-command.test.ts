/**
 * The desktop pane's `/dream config` section: what it sends, what it prints and
 * what it refuses.
 *
 * The section is driven through the real command client over a fake preload
 * bridge, so every case proves the whole path this shell takes: the typed line is
 * read by the shared word module, the core validator judges the patch, and the
 * receipt is drawn from the answer the engine's shape really has. A bridge that
 * answered the wrong capability, a write that never read the record back, or a
 * receipt that printed the request instead of the reading would be red.
 *
 * Every value here is synthetic; nothing reaches a real engine or a real window.
 */

import { describe, expect, it } from "vitest";

import { DREAM_SETTINGS_CAPABILITIES } from "@haruyuki/core/dream";

import { buildDreamConfigCommandSection } from "../dream-config-command.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The binding every case hands the section. */
const BINDING = { agentId: "agent-fixture", conversationId: "conversation-fixture" };

/** One resolved snapshot in the shape the engine answers with. */
function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agent_id: "agent-fixture",
    enabled: false,
    permissionMode: "acceptEdits",
    idleWindows: [{ start: "22:00", end: "07:00" }],
    silenceMinutes: 30,
    pressureThreshold: 75_000,
    budgetFactor: 0.8,
    maxPerRun: 100_000,
    maxPerDay: null,
    timeLimitMinutes: null,
    tiers: { tidy: true, think: true, task: true, wander: true },
    autoTrigger: true,
    overBudgetApprovals: 1,
    ...overrides,
  };
}

/** One command answer, as the renderer's client narrows it. */
function answered(data: unknown): unknown {
  return { ok: true, completion: "answered", data };
}

/** One settings answer: the envelope the two capabilities answer with. */
function settingsAnswer(overrides: Record<string, unknown> = {}): unknown {
  return answered({ success: true, settings: snapshot(overrides) });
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
  const section = buildDreamConfigCommandSection({ bridge, binding: BINDING });

  if (section === undefined || section.run === undefined) {
    throw new Error("the section did not advertise a runner");
  }

  return {
    calls,
    section: { run: (path, args) => section.run?.(path, args) ?? Promise.resolve(null) },
  };
}

/** @param value a receipt @returns its output text */
function outputOf(value: unknown): string {
  return (value as { readonly output?: string }).output ?? "";
}

/* ------------------------------------------------------------------------- */
/* The section's shape                                                       */
/* ------------------------------------------------------------------------- */

describe("the dream-config section", () => {
  it("is absent when the pane has no bridge or no confirmed pair", () => {
    expect(buildDreamConfigCommandSection({ bridge: null, binding: BINDING })).toBeUndefined();
    expect(
      buildDreamConfigCommandSection({ bridge: bridgeOf().bridge, binding: null }),
    ).toBeUndefined();
  });

  it("advertises exactly the one path and answers nothing else", async () => {
    const { calls, section } = sectionOf();

    expect(await section.run("dream status", "")).toMatchObject({ kind: "refused" });
    expect(calls).toHaveLength(0);
  });

  it("sends nothing when either half of the pair is empty", async () => {
    for (const binding of [
      { agentId: "", conversationId: "conversation-fixture" },
      { agentId: "agent-fixture", conversationId: "  " },
    ]) {
      const { calls, bridge } = bridgeOf();
      const section = buildDreamConfigCommandSection({ bridge, binding });

      const receipt = await section?.run?.("dream config", "");

      expect(receipt, JSON.stringify(binding)).toMatchObject({ kind: "refused" });
      expect(calls).toHaveLength(0);
    }
  });
});

/* ------------------------------------------------------------------------- */
/* The read                                                                  */
/* ------------------------------------------------------------------------- */

describe("reading the record", () => {
  it("reads over the confirmed pair and prints every knob", async () => {
    const { calls, section } = sectionOf(settingsAnswer());

    const receipt = await section.run("dream config", "");
    const output = outputOf(receipt);

    expect(output).toContain("dream settings for agent-fixture/conversation-fixture");
    expect(output).toContain("enabled: off");
    expect(output).toContain("permission mode: acceptEdits");
    expect(output).toContain("idle windows: 22:00-07:00");
    expect(output).toContain("silence required: 30 minutes");
    expect(output).toContain("pressure threshold: 75000 tokens");
    expect(output).toContain("budget factor: 0.8");
    expect(output).toContain("tokens per run: 100000");
    expect(output).toContain("tokens per day: none");
    expect(output).toContain("time limit: none");
    expect(output).toContain("tiers: task=on, think=on, tidy=on, wander=on");
    expect(output).toContain("automatic trigger: on");
    expect(output).toContain("over-budget approvals: 1");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      channel: calls[0]?.channel,
      capability: DREAM_SETTINGS_CAPABILITIES.read,
      body: {},
      runtime: { agent_id: "agent-fixture", conversation_id: "conversation-fixture" },
    });
  });

  it("keeps the engine's own sentence when the engine declines the read", async () => {
    const { section } = sectionOf(
      answered({ success: false, settings: null, error: "dream settings are unavailable" }),
    );

    expect(await section.run("dream config", "")).toEqual({
      kind: "refused",
      reason: "dream settings are unavailable",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The write                                                                 */
/* ------------------------------------------------------------------------- */

describe("writing one knob", () => {
  it("writes the patch, then prints the value the read-back holds", async () => {
    const { calls, section } = sectionOf(
      settingsAnswer({ maxPerRun: 50_000 }),
      settingsAnswer({ maxPerRun: 50_000 }),
    );

    const receipt = await section.run("dream config", "maxPerRun 50000");
    const output = outputOf(receipt);

    expect(output).toContain("wrote maxPerRun = 50000 into this agent's dream settings");
    expect(output).toContain("maxPerRun: the engine now holds 50000");
    expect(output).not.toContain("not the 50000 that was written");

    expect(calls.map((call) => call.capability)).toEqual([
      DREAM_SETTINGS_CAPABILITIES.write,
      DREAM_SETTINGS_CAPABILITIES.read,
    ]);
    expect(calls[0]?.body).toEqual({ settings: { maxPerRun: 50_000 }, scope: "agent" });
    expect(calls[1]?.body).toEqual({});
  });

  it("writes one tier switch without restating the others", async () => {
    const { calls, section } = sectionOf(
      settingsAnswer({ tiers: { tidy: true, think: false, task: true, wander: true } }),
      settingsAnswer({ tiers: { tidy: true, think: false, task: true, wander: true } }),
    );

    const receipt = await section.run("dream config", "tiers think off");

    expect(outputOf(receipt)).toContain("tiers: the engine now holds think=off");
    expect(calls[0]?.body).toEqual({ settings: { tiers: { think: false } }, scope: "agent" });
  });

  it("reports a read-back that disagrees with what was written", async () => {
    const { calls, section } = sectionOf(
      settingsAnswer({ maxPerRun: 100_000 }),
      settingsAnswer({ maxPerRun: 100_000 }),
    );

    const output = outputOf(await section.run("dream config", "maxPerRun 50000"));

    expect(output).toContain(
      "maxPerRun: the engine now holds 100000, which is not the 50000 that was written",
    );
    expect(calls).toHaveLength(2);
  });

  it("says 'written, not read back' when the read after the write fails", async () => {
    const { section } = sectionOf(settingsAnswer({ maxPerRun: 50_000 }), {
      ok: false,
      code: "TIMEOUT",
      detail: "timeout after 10000 ms waiting for the read",
    });

    const output = outputOf(await section.run("dream config", "maxPerRun 50000"));

    expect(output).toContain("written, not read back");
    expect(output).toContain("timeout after 10000 ms waiting for the read");
    expect(output).toContain("tokens per run: 50000");
    expect(output).not.toContain("the engine now holds");
  });
});

/* ------------------------------------------------------------------------- */
/* The refusals                                                              */
/* ------------------------------------------------------------------------- */

describe("refusals", () => {
  it("refuses an unknown knob with the validator's own sentence, sending nothing", async () => {
    const { calls, section } = sectionOf();

    expect(await section.run("dream config", "volume 3")).toEqual({
      kind: "refused",
      reason: 'Unknown dream settings knob "volume"; nothing was saved.',
    });
    expect(calls).toHaveLength(0);
  });

  it("refuses an empty patch with the validator's own sentence, sending nothing", async () => {
    const { calls, section } = sectionOf();

    expect(await section.run("dream config", "enabled")).toEqual({
      kind: "refused",
      reason: "The dream settings patch is empty; there is nothing to save.",
    });
    expect(calls).toHaveLength(0);
  });

  it("refuses an out-of-bounds value with the validator's own sentence", async () => {
    const { calls, section } = sectionOf();

    expect(await section.run("dream config", "silenceMinutes 9999")).toEqual({
      kind: "refused",
      reason: "The silence requirement must be a whole number of minutes from 0 to 1440.",
    });
    expect(calls).toHaveLength(0);
  });

  it("keeps the engine's own sentence when the engine declines the write", async () => {
    const { section } = sectionOf(
      answered({ success: false, settings: null, error: "invalid_dream_settings_patch: bad tier" }),
    );

    expect(await section.run("dream config", "tiers think off")).toEqual({
      kind: "refused",
      reason: "invalid_dream_settings_patch: bad tier",
    });
  });

  it("reports a write whose answer may have been lost as unknown, never as refused", async () => {
    const { section } = sectionOf({
      ok: false,
      code: "TIMEOUT",
      detail: "timeout after 10000 ms waiting for the write",
    });

    expect(await section.run("dream config", "maxPerRun 50000")).toEqual({ kind: "unknown" });
  });

  it("refuses before sending when the line names the knob but not its value", async () => {
    const { calls, section } = sectionOf();

    expect(await section.run("dream config", "tiers think")).toMatchObject({ kind: "refused" });
    expect(calls).toHaveLength(0);
  });
});
