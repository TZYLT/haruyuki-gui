/**
 * One agent's compaction settings, tested without a transport.
 *
 * The kata here is the write protocol: a patch is not a change, and the only
 * path to `confirmed` is a second read of the same agent that states the
 * requested fields. Every branch below exists because the opposite behaviour
 * would still pass a "save works" test: a patch accepted and dropped, a patch
 * answered for another agent, a read-back that never arrives, a percent the
 * engine stores verbatim, and a stale connection that must refuse before the
 * request leaves.
 *
 * The other half is what a surface may know: a stored prompt and clip length
 * are drawn but never edited, a fraction outside the showable range is not
 * rounded into it, and none of the engine's own text reaches a failure.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "../command/types.js";
import {
  COMPACTION_MODE_VOCABULARY,
  COMPACTION_SETTINGS_ACTIONS_LAYER,
  MIN_COMPACTION_PERCENT,
  MAX_COMPACTION_PERCENT,
  LOCAL_COMPACTION_MODE,
  checkCompactionChange,
  fractionToPercent,
  percentToFraction,
  projectCompactionSettings,
  readCompactionSettings,
  writeCompactionSettings,
  type CompactionSettingsPort,
  type CompactionSettingsTarget,
} from "./compaction-settings-actions.js";

const HOME = "home-one";
const GENERATION = 4;
const AGENT = "agent-ada";

/** A stored settings object with every field the surface reads. */
const STORED = {
  mode: "sliding_window",
  sliding_window_percentage: 0.3,
  prompt: "summarise the tail",
  clip_chars: 4000,
  model: "anthropic/claude-sonnet",
  prompt_acknowledgement: true,
} as const;

/** One agent read carrying a settings object. */
function agentRead(
  settings: Readonly<Record<string, unknown>> | null = STORED,
  id = AGENT,
): CommandReply {
  return {
    ok: true,
    completion: "answered",
    data: { agent: { id, compaction_settings: settings } },
  };
}

/** One answered reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** A reply the engine refused. */
function refused(engineText: string): CommandReply {
  return { ok: false, code: "REJECTED", detail: "the engine refused", engineText };
}

/** What the fake command path answers for one capability. */
interface Handler {
  readonly get?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly update?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
}

/** One fake engine: a call log, the live connection, and the handler. */
function engineOf(handler: Handler): {
  readonly port: CompactionSettingsPort;
  readonly calls: CommandCall[];
  readonly scope: () => { readonly home: string; readonly generation: number };
} {
  const calls: CommandCall[] = [];
  const scope = { home: HOME, generation: GENERATION };

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    if (call.capability === "agent.get") {
      return handler.get === undefined ? refused("no read was set up") : handler.get(call);
    }

    if (call.capability === "agent.update") {
      return handler.update === undefined ? refused("no update was set up") : handler.update(call);
    }

    return refused(`unexpected capability ${call.capability}`);
  };

  return { calls, scope: () => ({ ...scope }), port: { invoke, connection: () => ({ ...scope }) } };
}

/** The target the surface captured. */
function targetOf(
  scope: { readonly home: string; readonly generation: number } = {
    home: HOME,
    generation: GENERATION,
  },
): CompactionSettingsTarget {
  return { agentId: AGENT, scope };
}

/**
 * Build an engine that stores compaction settings like the real one: an update
 * merges the given object into the stored record, and a read answers from it.
 *
 * @param initial the stored object
 * @returns the fake port, the calls and a getter for the store
 */
function storingEngine(initial: Readonly<Record<string, unknown>> | null = STORED): {
  readonly port: CompactionSettingsPort;
  readonly calls: CommandCall[];
  readonly stored: () => Readonly<Record<string, unknown>> | null;
} {
  let store: Readonly<Record<string, unknown>> | null = initial;
  const calls: CommandCall[] = [];
  const scope = { home: HOME, generation: GENERATION };

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    if (call.capability === "agent.get") return agentRead(store);

    if (call.capability === "agent.update") {
      const body = call.body["body"];

      if (typeof body !== "object" || body === null) return refused("the update carried no body");

      const patch = (body as Record<string, unknown>)["compaction_settings"];

      if (typeof patch !== "object" || patch === null)
        return refused("the update carried no settings");

      store = { ...store, ...(patch as Record<string, unknown>) };

      return agentRead(store);
    }

    return refused(`unexpected capability ${call.capability}`);
  };

  return { calls, stored: () => store, port: { invoke, connection: () => ({ ...scope }) } };
}

describe("compaction settings projection", () => {
  it("names the layer and keeps the vocabulary stable", () => {
    expect(COMPACTION_SETTINGS_ACTIONS_LAYER).toBe("core/conversation/compaction-settings-actions");
    expect(COMPACTION_MODE_VOCABULARY).toEqual([
      "all",
      "sliding_window",
      "self_compact_all",
      "self_compact_sliding_window",
    ]);
    expect(LOCAL_COMPACTION_MODE).toBe("sliding_window");
    expect(MIN_COMPACTION_PERCENT).toBe(1);
    expect(MAX_COMPACTION_PERCENT).toBe(100);
  });

  it("shows the stored mode, rate, prompt and clip length", () => {
    expect(projectCompactionSettings(STORED)).toEqual({
      mode: "sliding_window",
      modeSupported: true,
      percent: 30,
      prompt: "summarise the tail",
      clipChars: 4000,
    });
  });

  it("marks a stored mode the local backend does not run", () => {
    expect(projectCompactionSettings({ ...STORED, mode: "all" })).toMatchObject({
      mode: "all",
      modeSupported: false,
    });
  });

  it("reports an absent field as absent instead of inventing a default", () => {
    expect(projectCompactionSettings({})).toEqual({
      mode: null,
      modeSupported: false,
      percent: null,
      prompt: null,
      clipChars: null,
    });
  });

  it("does not round an unshowable stored fraction into range", () => {
    expect(projectCompactionSettings({ sliding_window_percentage: 0.005 }).percent).toBeNull();
    expect(projectCompactionSettings({ sliding_window_percentage: 1.2 }).percent).toBeNull();
    expect(projectCompactionSettings({ sliding_window_percentage: 0 }).percent).toBeNull();
  });

  it("turns a stored fraction into the whole percent a reader sees", () => {
    expect(fractionToPercent(0.01)).toBe(1);
    expect(fractionToPercent(0.29)).toBe(29);
    expect(fractionToPercent(0.3)).toBe(30);
    expect(fractionToPercent(1)).toBe(100);
    expect(fractionToPercent("0.3")).toBeNull();
    expect(percentToFraction(30)).toBe(0.3);
  });
});

describe("compaction change validation", () => {
  it("accepts the one local mode and the whole range", () => {
    expect(checkCompactionChange({ mode: "sliding_window", percent: 1 })).toEqual({
      ok: true,
      mode: "sliding_window",
      percent: 1,
    });
    expect(checkCompactionChange({ percent: 100 })).toEqual({
      ok: true,
      mode: null,
      percent: 100,
    });
  });

  it("refuses a known mode the local backend cannot run", () => {
    expect(checkCompactionChange({ mode: "all" })).toEqual({
      ok: false,
      problem: "unsupported-mode",
    });
  });

  it("refuses a word the wire does not name", () => {
    expect(checkCompactionChange({ mode: "sliding-window" })).toEqual({
      ok: false,
      problem: "unknown-mode",
    });
  });

  it("refuses a rate outside 1..100 and a non-integer", () => {
    expect(checkCompactionChange({ percent: 0 })).toEqual({
      ok: false,
      problem: "percent-out-of-range",
    });
    expect(checkCompactionChange({ percent: 101 })).toEqual({
      ok: false,
      problem: "percent-out-of-range",
    });
    expect(checkCompactionChange({ percent: 30.5 })).toEqual({
      ok: false,
      problem: "percent-not-integer",
    });
    expect(checkCompactionChange({ percent: Number.NaN })).toEqual({
      ok: false,
      problem: "percent-not-integer",
    });
  });

  it("refuses a request that changes nothing", () => {
    expect(checkCompactionChange({})).toEqual({ ok: false, problem: "empty" });
  });
});

describe("compaction settings read", () => {
  it("reads the agent it was asked for and sends nothing else", async () => {
    const engine = engineOf({ get: () => agentRead() });

    const result = await readCompactionSettings(engine.port, targetOf());

    expect(result).toEqual({
      ok: true,
      value: {
        mode: "sliding_window",
        modeSupported: true,
        percent: 30,
        prompt: "summarise the tail",
        clipChars: 4000,
      },
    });
    expect(engine.calls).toEqual([{ capability: "agent.get", body: { agent_id: AGENT } }]);
  });

  it("refuses before sending when the captured connection is no longer live", async () => {
    const engine = engineOf({ get: () => agentRead() });

    const result = await readCompactionSettings(
      engine.port,
      targetOf({ home: HOME, generation: GENERATION + 1 }),
    );

    expect(result).toMatchObject({ ok: false, failure: { code: "STALE_TARGET", phase: "read" } });
    expect(engine.calls).toEqual([]);
  });

  it("does not project a reading that names another agent", async () => {
    const engine = engineOf({ get: () => agentRead(STORED, "agent-bo") });

    const result = await readCompactionSettings(engine.port, targetOf());

    expect(result).toMatchObject({ ok: false, failure: { code: "READ_FAILED", phase: "read" } });
    if (result.ok) throw new Error("expected a failure");
    expect(result.failure.detail).not.toContain("agent-bo");
  });

  it("reports the refusal code and never the engine's own text", async () => {
    const engine = engineOf({ get: () => refused("traceback: secret internals") });

    const result = await readCompactionSettings(engine.port, targetOf());

    expect(result).toMatchObject({
      ok: false,
      failure: { code: "READ_FAILED", phase: "read", transport: "REJECTED" },
    });
    if (result.ok) throw new Error("expected a failure");
    expect(result.failure.detail).not.toContain("traceback");
    expect(JSON.stringify(result)).not.toContain("secret internals");
  });

  it("reports a read that never answered", async () => {
    const engine = engineOf({ get: () => ({ ok: true, completion: "accepted" }) });

    const result = await readCompactionSettings(engine.port, targetOf());

    expect(result).toMatchObject({ ok: false, failure: { code: "READ_FAILED", phase: "read" } });
  });

  it("does not paint a reading whose connection moved while it was in flight", async () => {
    let generation = GENERATION;
    const port: CompactionSettingsPort = {
      invoke: async () => {
        generation += 1;
        return agentRead();
      },
      connection: () => ({ home: HOME, generation }),
    };

    const result = await readCompactionSettings(port, targetOf());

    expect(result).toMatchObject({ ok: false, failure: { code: "STALE_TARGET", phase: "read" } });
    if (result.ok) throw new Error("a moved connection must not be painted");
  });

  it("treats a settings object that is not a record as unreadable", async () => {
    const engine = engineOf({
      get: () => answered({ agent: { id: AGENT, compaction_settings: "sliding_window" } }),
    });

    const result = await readCompactionSettings(engine.port, targetOf());

    expect(result).toMatchObject({ ok: false, failure: { code: "READ_FAILED" } });
  });
});

describe("compaction settings write", () => {
  it("confirms only when the same agent reads back the requested fields", async () => {
    const engine = storingEngine();

    const result = await writeCompactionSettings(engine.port, {
      ...targetOf(),
      mode: "sliding_window",
      percent: 55,
    });

    expect(result).toMatchObject({
      ok: true,
      value: { kind: "confirmed", changed: { mode: "sliding_window", percent: 55 } },
    });
    if (!result.ok || result.value.kind !== "confirmed") throw new Error("expected a confirmation");
    expect(result.value.reading.percent).toBe(55);
    expect(engine.calls.map((call) => call.capability)).toEqual([
      "agent.get",
      "agent.update",
      "agent.get",
    ]);
  });

  it("patches only the fields it was asked to change and carries the rest over", async () => {
    const engine = storingEngine();

    await writeCompactionSettings(engine.port, { ...targetOf(), percent: 42 });

    const update = engine.calls[1];

    if (update === undefined) throw new Error("expected an update call");
    const body = update.body["body"];

    if (typeof body !== "object" || body === null) throw new Error("expected an update body");
    expect(body).toEqual({
      compaction_settings: {
        mode: "sliding_window",
        sliding_window_percentage: 0.42,
        prompt: "summarise the tail",
        clip_chars: 4000,
        model: "anthropic/claude-sonnet",
        prompt_acknowledgement: true,
      },
    });
  });

  it("leaves the stored rate alone when only the mode is picked", async () => {
    const engine = storingEngine();

    await writeCompactionSettings(engine.port, { ...targetOf(), mode: "sliding_window" });

    const update = engine.calls[1];

    if (update === undefined) throw new Error("expected an update call");
    expect(update.body).toEqual({
      agent_id: AGENT,
      body: {
        compaction_settings: {
          mode: "sliding_window",
          sliding_window_percentage: 0.3,
          prompt: "summarise the tail",
          clip_chars: 4000,
          model: "anthropic/claude-sonnet",
          prompt_acknowledgement: true,
        },
      },
    });
  });

  it("refuses an out-of-range or non-integer rate before anything is sent", async () => {
    for (const percent of [0, 101, 30.5]) {
      const engine = storingEngine();

      const result = await writeCompactionSettings(engine.port, { ...targetOf(), percent });

      expect(result).toMatchObject({
        ok: false,
        failure: { code: "INVALID_VALUE", phase: "save", sent: false },
      });
      expect(engine.calls).toEqual([]);
    }
  });

  it("refuses an unsupported or unknown mode before anything is sent", async () => {
    for (const mode of ["all", "sliding-window"]) {
      const engine = storingEngine();

      const result = await writeCompactionSettings(engine.port, { ...targetOf(), mode });

      expect(result).toMatchObject({ ok: false, failure: { code: "INVALID_VALUE" } });
      expect(engine.calls).toEqual([]);
    }
  });

  it("refuses a request that changes nothing", async () => {
    const engine = storingEngine();

    const result = await writeCompactionSettings(engine.port, targetOf());

    expect(result).toMatchObject({ ok: false, failure: { code: "INVALID_VALUE" } });
    expect(engine.calls).toEqual([]);
  });

  it("reports an accepted patch whose read-back still states the old rate", async () => {
    const store: Readonly<Record<string, unknown>> = STORED;
    const engine = engineOf({
      get: () => agentRead(store),
      update: () => answered({ agent: { id: AGENT } }),
    });

    const result = await writeCompactionSettings(engine.port, { ...targetOf(), percent: 55 });

    expect(result).toEqual({
      ok: true,
      value: {
        kind: "unconfirmed",
        reading: {
          mode: "sliding_window",
          modeSupported: true,
          percent: 30,
          prompt: "summarise the tail",
          clipChars: 4000,
        },
        changed: { mode: null, percent: 55 },
        mismatched: ["percent"],
      },
    });
    expect(store).toBe(STORED);
  });

  it("reports an unconfirmed write when the read-back fails", async () => {
    let reads = 0;
    const engine = engineOf({
      get: () => {
        reads += 1;
        return reads === 1 ? agentRead() : refused("the read was refused");
      },
      update: () => answered({ agent: { id: AGENT } }),
    });

    const result = await writeCompactionSettings(engine.port, {
      ...targetOf(),
      mode: "sliding_window",
    });

    expect(result).toMatchObject({
      ok: true,
      value: { kind: "unconfirmed", reading: null, mismatched: [] },
    });
  });

  it("reports a refused patch as a save failure that travelled", async () => {
    const engine = engineOf({
      get: () => agentRead(),
      update: () => refused("nope"),
    });

    const result = await writeCompactionSettings(engine.port, { ...targetOf(), percent: 55 });

    expect(result).toMatchObject({
      ok: false,
      failure: { code: "WRITE_FAILED", phase: "save", transport: "REJECTED", sent: true },
    });
  });

  it("reports a command path that threw as a save failure that was not sent", async () => {
    const engine = engineOf({
      get: () => agentRead(),
      update: () => {
        throw new Error("socket closed: secret internals");
      },
    });

    const result = await writeCompactionSettings(engine.port, { ...targetOf(), percent: 55 });

    expect(result).toMatchObject({
      ok: false,
      failure: { code: "WRITE_FAILED", phase: "save", sent: false },
    });
    expect(JSON.stringify(result)).not.toContain("secret internals");
  });

  it("refuses to write under a connection that moved before the patch", async () => {
    const engine = storingEngine();

    const result = await writeCompactionSettings(engine.port, {
      ...targetOf({ home: HOME, generation: GENERATION + 1 }),
      percent: 55,
    });

    expect(result).toMatchObject({ ok: false, failure: { code: "STALE_TARGET", phase: "read" } });
    expect(engine.calls).toEqual([]);
  });

  it("reports a patch that may have landed after the connection moved", async () => {
    let generation = GENERATION;
    const calls: CommandCall[] = [];
    const port: CompactionSettingsPort = {
      invoke: async (call) => {
        calls.push(call);
        // The engine child restarted after the patch was written: the surface
        // that captured this target is no longer looking at the live record.
        if (call.capability === "agent.update") generation += 1;
        return call.capability === "agent.get" ? agentRead() : answered({ agent: { id: AGENT } });
      },
      connection: () => ({ home: HOME, generation }),
    };

    const result = await writeCompactionSettings(port, {
      ...targetOf(),
      percent: 55,
    });

    expect(result).toMatchObject({
      ok: false,
      failure: { code: "STALE_TARGET", phase: "effect", sent: true },
    });
    expect(calls.map((call) => call.capability)).toEqual(["agent.get", "agent.update"]);
  });

  it("never confirms when the connection moves while the final read is in flight", async () => {
    let generation = GENERATION;
    let reads = 0;
    const port: CompactionSettingsPort = {
      invoke: async (call) => {
        if (call.capability === "agent.update") {
          return answered({ agent: { id: AGENT } });
        }

        reads += 1;

        // The read-back returns the requested value, so only the fence that runs
        // after its await can stop this write from being reported as confirmed.
        const reading =
          reads === 1
            ? agentRead()
            : answered({
                agent: {
                  id: AGENT,
                  compaction_settings: { ...STORED, sliding_window_percentage: 0.55 },
                },
              });

        if (reads === 2) generation += 1;

        return reading;
      },
      connection: () => ({ home: HOME, generation }),
    };

    const result = await writeCompactionSettings(port, { ...targetOf(), percent: 55 });

    expect(result).toMatchObject({
      ok: false,
      failure: { code: "STALE_TARGET", phase: "effect", sent: true },
    });
    if (result.ok) throw new Error("a moved connection must never be confirmed");
  });

  it("refuses to patch when the connection moves while the pre-write read is in flight", async () => {
    let generation = GENERATION;
    const calls: CommandCall[] = [];
    const port: CompactionSettingsPort = {
      invoke: async (call) => {
        calls.push(call);
        generation += 1;
        return agentRead();
      },
      connection: () => ({ home: HOME, generation }),
    };

    const result = await writeCompactionSettings(port, { ...targetOf(), percent: 55 });

    expect(result).toMatchObject({
      ok: false,
      failure: { code: "STALE_TARGET", phase: "save", sent: false },
    });
    expect(calls.map((call) => call.capability)).toEqual(["agent.get"]);
  });

  it("serialises two saves so the second does not write back the first one's old value", async () => {
    let store: Readonly<Record<string, unknown>> = STORED;
    const calls: CommandCall[] = [];
    let releaseFirstUpdate: () => void = () => undefined;
    const firstUpdate = new Promise<void>((resolve) => {
      releaseFirstUpdate = resolve;
    });
    let updates = 0;
    const port: CompactionSettingsPort = {
      invoke: async (call) => {
        calls.push(call);

        if (call.capability === "agent.get") return agentRead(store);

        updates += 1;

        if (updates === 1) await firstUpdate;

        const body = call.body["body"];

        if (typeof body !== "object" || body === null) return refused("no body");
        const patch = (body as Record<string, unknown>)["compaction_settings"];

        if (typeof patch !== "object" || patch === null) return refused("no settings");

        store = { ...store, ...(patch as Record<string, unknown>) };

        return agentRead(store);
      },
      connection: () => ({ home: HOME, generation: GENERATION }),
    };

    const first = writeCompactionSettings(port, { ...targetOf(), percent: 55 });
    const second = writeCompactionSettings(port, { ...targetOf(), mode: "sliding_window" });

    // Wait for the first save to be mid-patch: the second must not have read yet.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.map((call) => call.capability)).toEqual(["agent.get", "agent.update"]);

    releaseFirstUpdate();
    const firstResult = await first;
    const secondResult = await second;

    expect(firstResult).toMatchObject({ ok: true, value: { kind: "confirmed" } });
    expect(secondResult).toMatchObject({ ok: true, value: { kind: "confirmed" } });
    expect(store).toMatchObject({
      mode: "sliding_window",
      sliding_window_percentage: 0.55,
      prompt: "summarise the tail",
      clip_chars: 4000,
    });
  });

  it("releases the write queue after a refused save so the next save still runs", async () => {
    let store: Readonly<Record<string, unknown>> = STORED;
    let updates = 0;
    const port: CompactionSettingsPort = {
      invoke: async (call) => {
        if (call.capability === "agent.get") return agentRead(store);

        updates += 1;

        if (updates === 1) return refused("the first patch was refused");

        const body = call.body["body"];

        if (typeof body !== "object" || body === null) return refused("no body");
        const patch = (body as Record<string, unknown>)["compaction_settings"];

        if (typeof patch !== "object" || patch === null) return refused("no settings");

        store = { ...store, ...(patch as Record<string, unknown>) };

        return agentRead(store);
      },
      connection: () => ({ home: HOME, generation: GENERATION }),
    };

    const refusedWrite = writeCompactionSettings(port, { ...targetOf(), percent: 55 });
    const acceptedWrite = writeCompactionSettings(port, { ...targetOf(), mode: "sliding_window" });

    expect(await refusedWrite).toMatchObject({
      ok: false,
      failure: { code: "WRITE_FAILED", phase: "save", sent: true },
    });
    expect(await acceptedWrite).toMatchObject({ ok: true, value: { kind: "confirmed" } });
    expect(store).toMatchObject({ mode: "sliding_window", sliding_window_percentage: 0.3 });
  });

  it("reads a record with no stored settings as an empty object, not as a failure", async () => {
    const engine = storingEngine(null);

    const result = await readCompactionSettings(engine.port, targetOf());

    expect(result).toEqual({
      ok: true,
      value: { mode: null, modeSupported: false, percent: null, prompt: null, clipChars: null },
    });
  });
});
