/**
 * The panel's `/dream config` dispatcher: what it sends over the live command
 * route, what it prints and what it refuses.
 *
 * The dispatcher is driven through the real core validator and the real snapshot
 * decoder over a fake runtime slice, so every case proves the path this shell
 * takes: the typed line is read by the shared word module, the patch is judged by
 * the validator the engine's own route uses, and the receipt is drawn from the
 * answer the engine's shape really has. A fake that answered the wrong
 * capability, a write with no read-back, or a receipt that printed the request
 * instead of the reading would be red.
 *
 * Every value here is synthetic; nothing reaches a real engine or a real home.
 */

import { describe, expect, it } from "vitest";

import { DREAM_SETTINGS_CAPABILITIES } from "@haruyuki/core/dream";
import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  DREAM_CONFIG_COMMAND_OWNER,
  createDreamConfigCommandDispatch,
  createDreamConfigCommandOwner,
} from "../dream-config-command.js";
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

/** The canonical path the panel's action table carries. */
const PATH = "dream config";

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

/** One answered command. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One settings answer: the envelope the two capabilities answer with. */
function settingsAnswer(overrides: Record<string, unknown> = {}): CommandReply {
  return answered({ success: true, settings: snapshot(overrides) });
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

/** @param reply one panel answer @returns its output text */
function outputOf(reply: CommandReply): string {
  if (!reply.ok || reply.completion !== "answered") return "";

  return (reply.data as { readonly output?: string }).output ?? "";
}

/* ------------------------------------------------------------------------- */
/* The dispatcher                                                            */
/* ------------------------------------------------------------------------- */

describe("the panel dream-config dispatcher", () => {
  it("carries the one path and refuses anything else", async () => {
    const { source } = sourceOf();
    const dispatch = createDreamConfigCommandDispatch({ source });

    expect(dispatch.handles(PATH)).toBe(true);
    expect(dispatch.handles("dream status")).toBe(false);
    expect(await dispatch.run(SCOPE, "dream status", "")).toMatchObject({ ok: false });
  });

  it("registers under the owner id its row declares", () => {
    const { source } = sourceOf();

    expect(createDreamConfigCommandOwner({ source }).owner).toBe(DREAM_CONFIG_COMMAND_OWNER);
  });

  it("sends nothing when the engine is not connected", async () => {
    const { calls, source } = sourceOf();
    const offline: AgentCommandSource = {
      connection: () => ({ home: "", generation: 0, phase: "idle" }),
      invoke: source.invoke,
    };

    const reply = await createDreamConfigCommandDispatch({ source: offline }).run(SCOPE, PATH, "");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(calls).toHaveLength(0);
  });

  it("sends nothing when either half of the verified pair is empty", async () => {
    for (const scope of [
      { agentId: "", conversationId: "conversation-fixture" },
      { agentId: "agent-fixture", conversationId: "   " },
    ]) {
      const { calls, source } = sourceOf();
      const reply = await createDreamConfigCommandDispatch({ source }).run(scope, PATH, "");

      expect(reply, JSON.stringify(scope)).toMatchObject({ ok: false, code: "REJECTED" });
      expect(calls).toHaveLength(0);
    }
  });
});

/* ------------------------------------------------------------------------- */
/* The read                                                                  */
/* ------------------------------------------------------------------------- */

describe("reading the record", () => {
  it("reads over the live home and the verified pair, and prints every knob", async () => {
    const { calls, source } = sourceOf(settingsAnswer());

    const reply = await createDreamConfigCommandDispatch({ source }).run(SCOPE, PATH, "");
    const output = outputOf(reply);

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
      home: HOME,
      capability: DREAM_SETTINGS_CAPABILITIES.read,
      body: {},
      runtime: { agent_id: "agent-fixture", conversation_id: "conversation-fixture" },
    });
  });

  it("keeps the engine's own sentence when the engine declines the read", async () => {
    const { source } = sourceOf(
      answered({ success: false, settings: null, error: "dream settings are unavailable" }),
    );

    expect(await createDreamConfigCommandDispatch({ source }).run(SCOPE, PATH, "")).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "dream settings are unavailable",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The write                                                                 */
/* ------------------------------------------------------------------------- */

describe("writing one knob", () => {
  it("writes the agent-scoped patch, then prints the value the read-back holds", async () => {
    const { calls, source } = sourceOf(
      settingsAnswer({ maxPerRun: 50_000 }),
      settingsAnswer({ maxPerRun: 50_000 }),
    );

    const reply = await createDreamConfigCommandDispatch({ source }).run(
      SCOPE,
      PATH,
      "maxPerRun 50000",
    );
    const output = outputOf(reply);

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
    const { calls, source } = sourceOf(
      settingsAnswer({ tiers: { tidy: true, think: false, task: true, wander: true } }),
      settingsAnswer({ tiers: { tidy: true, think: false, task: true, wander: true } }),
    );

    const reply = await createDreamConfigCommandDispatch({ source }).run(
      SCOPE,
      PATH,
      "tiers think off",
    );

    expect(outputOf(reply)).toContain("tiers: the engine now holds think=off");
    expect(calls[0]?.body).toEqual({ settings: { tiers: { think: false } }, scope: "agent" });
  });

  it("reports a read-back that disagrees with what was written", async () => {
    const { calls, source } = sourceOf(
      settingsAnswer({ maxPerRun: 100_000 }),
      settingsAnswer({ maxPerRun: 100_000 }),
    );

    const output = outputOf(
      await createDreamConfigCommandDispatch({ source }).run(SCOPE, PATH, "maxPerRun 50000"),
    );

    expect(output).toContain(
      "maxPerRun: the engine now holds 100000, which is not the 50000 that was written",
    );
    expect(calls).toHaveLength(2);
  });

  it("says 'written, not read back' when the read after the write fails", async () => {
    const { source } = sourceOf(settingsAnswer({ maxPerRun: 50_000 }), {
      ok: false,
      code: "TIMEOUT",
      detail: "timeout after 10000 ms waiting for the read",
    });

    const output = outputOf(
      await createDreamConfigCommandDispatch({ source }).run(SCOPE, PATH, "maxPerRun 50000"),
    );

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
    const { calls, source } = sourceOf();

    expect(await createDreamConfigCommandDispatch({ source }).run(SCOPE, PATH, "volume 3")).toEqual(
      {
        ok: false,
        code: "REJECTED",
        detail: 'Unknown dream settings knob "volume"; nothing was saved.',
      },
    );
    expect(calls).toHaveLength(0);
  });

  it("refuses an empty patch with the validator's own sentence, sending nothing", async () => {
    const { calls, source } = sourceOf();

    expect(await createDreamConfigCommandDispatch({ source }).run(SCOPE, PATH, "enabled")).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "The dream settings patch is empty; there is nothing to save.",
    });
    expect(calls).toHaveLength(0);
  });

  it("refuses an out-of-bounds value with the validator's own sentence", async () => {
    const { calls, source } = sourceOf();

    expect(
      await createDreamConfigCommandDispatch({ source }).run(SCOPE, PATH, "silenceMinutes 9999"),
    ).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "The silence requirement must be a whole number of minutes from 0 to 1440.",
    });
    expect(calls).toHaveLength(0);
  });

  it("keeps the engine's own sentence when the engine declines the write", async () => {
    const { source } = sourceOf(
      answered({ success: false, settings: null, error: "invalid_dream_settings_patch: bad tier" }),
    );

    expect(
      await createDreamConfigCommandDispatch({ source }).run(SCOPE, PATH, "tiers think off"),
    ).toEqual({ ok: false, code: "REJECTED", detail: "invalid_dream_settings_patch: bad tier" });
  });

  it("reports a write whose answer may have been lost as unanswered, never as refused", async () => {
    const { source } = sourceOf({
      ok: false,
      code: "TIMEOUT",
      detail: "timeout after 10000 ms waiting for the write",
    });

    expect(
      await createDreamConfigCommandDispatch({ source }).run(SCOPE, PATH, "maxPerRun 50000"),
    ).toEqual({
      ok: false,
      code: "TIMEOUT",
      detail: "the command port threw instead of answering.",
    });
  });

  it("refuses before sending when the line names the knob but not its value", async () => {
    const { calls, source } = sourceOf();

    expect(
      await createDreamConfigCommandDispatch({ source }).run(SCOPE, PATH, "tiers think"),
    ).toMatchObject({ ok: false, code: "REJECTED" });
    expect(calls).toHaveLength(0);
  });
});
