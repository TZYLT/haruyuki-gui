/**
 * The reflection settings actions: what each verb sends, what proves a write,
 * and what this module refuses to pass on.
 *
 * Three properties shape the cases. First, the decoder's boundary: an answer
 * with no verdict, or with the verdict already stripped by a shell's command
 * layer, is the ordinary shape, while a missing required member is unreadable
 * and an optional member the engine omitted stays `null` rather than becoming a
 * zero this build invented. Second, a write must answer the state a *read* made
 * afterwards reported, never the request echoed back or the patch reply alone;
 * the fake engine therefore answers a re-read that differs from the patch reply,
 * and a mutant that returned the receipt would be red. Third, a refusal keeps
 * the engine's own sentence and sends nothing further.
 *
 * Every value here is synthetic; nothing reaches a real engine or a real home.
 */

import { describe, expect, it } from "vitest";

import {
  REFLECTION_SETTINGS_CAPABILITIES,
  createReflectionSettings,
  decodeReflectionReadReply,
  decodeReflectionSettings,
  decodeReflectionWriteReply,
  readReflectionPatch,
} from "./reflection-settings.js";
import type { ReflectionScope } from "./reflection-settings.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The scope every case sends. */
const SCOPE: ReflectionScope = { agentId: "agent-fixture", conversationId: "conversation-fixture" };

/** The runtime scope the module must build from {@link SCOPE}. */
const RUNTIME = { agent_id: "agent-fixture", conversation_id: "conversation-fixture" };

/**
 * One record in the shape the engine answered with, captured from the wire.
 *
 * The camelCase optional members and the snake_case required ones are the
 * engine's own spelling, not this package's: the decoder must read the reply as
 * it arrived.
 */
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

/** A read answer with the verdict still present. */
function readAnswer(settings: unknown = record()): Record<string, unknown> {
  return { success: true, reflection_settings: settings };
}

/** A command answer carrying `data`. */
function okReply(data: unknown): CommandResult {
  return { ok: true, data, raw: { type: "fixture", data } };
}

/** A fake engine: the scripted answers, and every request in order. */
interface FakeEngine {
  readonly calls: CommandRequest[];
  readonly port: { send: (request: CommandRequest) => Promise<CommandResult> };
}

/**
 * Build a port over one scripted answer sequence.
 *
 * @param answers one reply per request, in order
 * @returns the port plus the request log
 */
function engineOf(...answers: readonly CommandResult[]): FakeEngine {
  const calls: CommandRequest[] = [];
  let next = 0;

  return {
    calls,
    port: {
      send: (request) => {
        calls.push(request);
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
/* The decoder's boundary                                                    */
/* ------------------------------------------------------------------------- */

describe("decoding the reflection record", () => {
  it("reads the record the engine answered with, in its own spelling", () => {
    const decoded = decodeReflectionSettings(record());

    expect(decoded).toEqual({
      ok: true,
      value: {
        agentId: "agent-fixture",
        trigger: "compaction-event",
        stepCount: 25,
        onCompaction: true,
        everyUserMessages: 0,
        deleteSessionOnSuccess: true,
        timeoutMinutes: 3,
        merge: "auto",
        mergeInstructions: "",
      },
    });
  });

  it("keeps an optional member the engine omitted as not reported", () => {
    const sparse = {
      agent_id: "agent-fixture",
      trigger: "off",
      step_count: 0,
      merge: "auto",
      merge_instructions: "",
    };

    const decoded = decodeReflectionSettings(sparse);

    expect(decoded.ok).toBe(true);
    // "not reported" is not "off", "0" or "false": the four stay null.
    expect(decoded.ok ? decoded.value : null).toMatchObject({
      onCompaction: null,
      everyUserMessages: null,
      deleteSessionOnSuccess: null,
      timeoutMinutes: null,
    });
  });

  it("treats an empty instruction string as a reading, not an absent member", () => {
    const decoded = decodeReflectionSettings(record({ merge_instructions: "" }));

    expect(decoded.ok).toBe(true);
    expect(decoded.ok ? decoded.value.mergeInstructions : "unreadable").toBe("");
  });

  it("refuses a record whose required member is missing or malformed", () => {
    for (const overrides of [
      { agent_id: undefined },
      { trigger: undefined },
      { trigger: "always" },
      { step_count: undefined },
      { step_count: -1 },
      { merge: undefined },
      { merge_instructions: undefined },
      { onCompaction: "yes" },
      { everyUserMessages: 1.5 },
      { timeoutMinutes: -3 },
    ]) {
      expect(decodeReflectionSettings(record(overrides)), JSON.stringify(overrides)).toMatchObject({
        ok: false,
      });
    }
  });
});

describe("decoding a reply", () => {
  it("reads an answer that still carries its verdict", () => {
    expect(decodeReflectionReadReply(readAnswer())).toMatchObject({
      ok: true,
      value: { stepCount: 25 },
    });
  });

  it("reads an answer whose verdict a shell already removed", () => {
    // The command layer forwards only the payload of a successful answer, so the
    // ordinary shape through a shell has no `success` member at all.
    expect(decodeReflectionReadReply({ reflection_settings: record() })).toMatchObject({
      ok: true,
      value: { trigger: "compaction-event" },
    });
  });

  it("reads the engine's null as a statement, not a failure", () => {
    expect(decodeReflectionReadReply({ success: true, reflection_settings: null })).toEqual({
      ok: true,
      value: null,
    });
  });

  it("answers a refusal with the engine's own sentence", () => {
    const refused = decodeReflectionReadReply({
      success: false,
      error: "reflection_settings_unavailable: the agent has no runtime",
      reflection_settings: null,
    });

    expect(refused).toMatchObject({ ok: false, error: { reason: "refused" } });
    expect(refused.ok ? null : refused.error.engineText).toBe(
      "reflection_settings_unavailable: the agent has no runtime",
    );
  });

  it("reads a sentence with no verdict as a refusal too", () => {
    expect(
      decodeReflectionReadReply({
        error: "the agent runtime is not loaded",
        reflection_settings: null,
      }),
    ).toMatchObject({ ok: false, error: { reason: "refused" } });
  });

  it("refuses a payload it cannot read instead of assuming a value", () => {
    for (const payload of [
      {},
      null,
      "reflection_settings",
      { success: "true", reflection_settings: record() },
      { success: true },
      { success: true, reflection_settings: 7 },
    ]) {
      expect(decodeReflectionReadReply(payload), JSON.stringify(payload)).toMatchObject({
        ok: false,
        error: { reason: "malformed-reply" },
      });
    }
  });

  it("requires the echoed scope on a write reply", () => {
    expect(
      decodeReflectionWriteReply({ success: true, scope: "both", reflection_settings: record() }),
    ).toMatchObject({ ok: true, value: { scope: "both", settings: { stepCount: 25 } } });

    expect(
      decodeReflectionWriteReply({ success: true, reflection_settings: record() }),
    ).toMatchObject({ ok: false, error: { reason: "malformed-reply" } });
  });
});

/* ------------------------------------------------------------------------- */
/* The read path                                                             */
/* ------------------------------------------------------------------------- */

describe("reading the settings", () => {
  it("sends the read capability with the bound runtime and nothing else", async () => {
    const engine = engineOf(okReply(readAnswer()));
    const actions = createReflectionSettings(engine.port);

    const reading = await actions.read(SCOPE);

    expect(reading).toMatchObject({ ok: true, value: { stepCount: 25 } });
    expect(engine.calls).toHaveLength(1);
    expect(engine.calls[0]).toMatchObject({
      capability: REFLECTION_SETTINGS_CAPABILITIES.read,
      body: {},
      runtime: RUNTIME,
    });
  });

  it("refuses a scope it could not have sent", async () => {
    const engine = engineOf();
    const actions = createReflectionSettings(engine.port);

    expect(await actions.read({ agentId: "", conversationId: "c" })).toMatchObject({
      ok: false,
      error: { reason: "invalid-scope" },
    });
    expect(await actions.read({ agentId: "a", conversationId: " ".repeat(300) })).toMatchObject({
      ok: false,
      error: { reason: "invalid-scope" },
    });
    // Nothing malformed ever reached the port.
    expect(engine.calls).toHaveLength(0);
  });

  it("reports a transport failure as a command failure, keeping the code", async () => {
    const engine = engineOf({
      ok: false,
      error: {
        code: "TIMEOUT",
        detail: "timeout after 10000 ms waiting for settings.getReflection",
      },
    });

    expect(await createReflectionSettings(engine.port).read(SCOPE)).toMatchObject({
      ok: false,
      error: { reason: "command-failed", clientCode: "TIMEOUT" },
    });
  });

  it("contains a port that throws instead of answering", async () => {
    const actions = createReflectionSettings({
      send: () => Promise.reject(new Error("socket closed")),
    });

    expect(await actions.read(SCOPE)).toMatchObject({
      ok: false,
      error: { reason: "command-failed" },
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The write path                                                            */
/* ------------------------------------------------------------------------- */

describe("writing the settings", () => {
  it("sends the patch, then reads the state back and reports the re-read", async () => {
    const engine = engineOf(
      okReply({ success: true, scope: "both", reflection_settings: record() }),
      // The re-read disagrees with the patch reply on purpose: a module that
      // reported the receipt would answer stepCount 25 here.
      okReply(
        readAnswer(record({ step_count: 40, everyUserMessages: 6, timeoutMinutes: undefined })),
      ),
    );

    const written = await createReflectionSettings(engine.port).write(SCOPE, {
      trigger: "step-count",
      stepCount: 40,
      everyUserMessages: 6,
    });

    expect(written).toMatchObject({
      ok: true,
      value: { scope: "both", confirmed: true, settings: { stepCount: 40 } },
    });
    expect(written.ok ? written.value.settings?.timeoutMinutes : "unreadable").toBeNull();

    // Two requests, in this order: the patch, then the read that proves it.
    expect(engine.calls.map((call) => call.capability)).toEqual([
      REFLECTION_SETTINGS_CAPABILITIES.write,
      REFLECTION_SETTINGS_CAPABILITIES.read,
    ]);
    expect(engine.calls[0]?.body).toEqual({
      settings: {
        trigger: "step-count",
        step_count: 40,
        every_user_messages: 6,
      },
    });
  });

  it("says the state is unconfirmed when the read after the write fails", async () => {
    const engine = engineOf(
      okReply({ success: true, scope: "global", reflection_settings: record({ step_count: 30 }) }),
      { ok: false, error: { code: "NOT_CONNECTED", detail: "no live channel" } },
    );

    const written = await createReflectionSettings(engine.port).write(SCOPE, {
      trigger: "step-count",
      stepCount: 30,
    });

    expect(written).toMatchObject({
      ok: true,
      value: { scope: "global", confirmed: false, settings: { stepCount: 30 } },
    });
  });

  it("keeps the engine's sentence on a refusal and sends no read", async () => {
    const engine = engineOf(
      okReply({
        success: false,
        error: "invalid_reflection_settings_patch: step_count must be positive",
        reflection_settings: record(),
      }),
    );

    const written = await createReflectionSettings(engine.port).write(SCOPE, {
      trigger: "step-count",
      stepCount: 0,
    });

    expect(written).toMatchObject({ ok: false, error: { reason: "refused" } });
    expect(written.ok ? null : written.error.engineText).toBe(
      "invalid_reflection_settings_patch: step_count must be positive",
    );
    expect(engine.calls).toHaveLength(1);
  });

  it("refuses a malformed patch before anything is sent", async () => {
    const engine = engineOf();
    const actions = createReflectionSettings(engine.port);

    for (const patch of [
      { stepCount: 4 },
      { trigger: "always", stepCount: 4 },
      { trigger: "off", stepCount: -1 },
      { trigger: "off", stepCount: 4, onCompaction: "yes" },
      { trigger: "off", stepCount: 4, timeoutMinutes: 1.5 },
    ]) {
      expect(await actions.write(SCOPE, patch as never), JSON.stringify(patch)).toMatchObject({
        ok: false,
        error: { reason: "invalid-input" },
      });
    }

    expect(engine.calls).toHaveLength(0);
  });

  it("states only the members the caller supplied", () => {
    expect(readReflectionPatch({ trigger: "off", stepCount: 5 })).toEqual({
      ok: true,
      value: { settings: { trigger: "off", step_count: 5 } },
    });

    expect(
      readReflectionPatch({
        trigger: "compaction-event",
        stepCount: 5,
        onCompaction: false,
        deleteSessionOnSuccess: true,
        everyUserMessages: 0,
        timeoutMinutes: 9,
      }),
    ).toEqual({
      ok: true,
      value: {
        settings: {
          trigger: "compaction-event",
          step_count: 5,
          on_compaction: false,
          delete_session_on_success: true,
          every_user_messages: 0,
          timeout_minutes: 9,
        },
      },
    });
  });
});
