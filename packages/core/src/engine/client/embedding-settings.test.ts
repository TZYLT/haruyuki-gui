/**
 * The vector-index settings actions.
 *
 * The rules these cases pin, one group each:
 *
 * - **Explicit scope.** Every request carries both ids, and another agent's
 *   scope is refused before anything is sent.
 * - **A malformed answer is a failure.** A successful config read this build
 *   cannot decode is `malformed-reply`; it never becomes an empty config, and
 *   the page is never handed a default the engine did not state.
 * - **A write is read back before it is reported.** Each write sends its own
 *   request and then the ordinary read verb; the value handed back is the
 *   read-back, and a read-back that does not arrive is `readback-unconfirmed`.
 * - **A device block that is absent is `null`, not a zero.** The engine having no
 *   device record is a different fact from a degraded device.
 * - **A receipt is not an outcome.** Pin and delete read the profile list again
 *   instead of trusting the list the receipt carried.
 *
 * The fixtures are synthetic: one agent, one conversation and payloads shaped
 * like the registered contract. No real session content is here.
 */

import type { CapabilityOutput } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import type { EngineClientErrorCode } from "./errors.js";
import { RECALL_NO_RUNTIME_PORT } from "./recall-settings.js";
import {
  createEmbeddingSettingsActions,
  type EmbeddingCommandPort,
  type EmbeddingFailure,
  type EmbeddingResult,
  type EmbeddingScope,
} from "./embedding-settings.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Synthetic fixtures                                                        */
/* ------------------------------------------------------------------------- */

/** The scope every case uses unless it is testing scope validation. */
const SCOPE: EmbeddingScope = { agentId: "agent-a", conversationId: "conversation-1" };

type ConfigReply = CapabilityOutput<"settings.getRecallConfig">;
type ConfigSnapshot = NonNullable<ConfigReply["settings"]>;
type DeviceReply = CapabilityOutput<"settings.getRecallDevice">;
type DeviceSnapshot = NonNullable<DeviceReply["device"]>;
type ProfilesReply = CapabilityOutput<"settings.listRecallProfiles">;
type ProfileRow = ProfilesReply["profiles"][number];
type ConnectReply = CapabilityOutput<"settings.connectRecall">;
type SetConfigReply = CapabilityOutput<"settings.setRecallConfig">;
type DeleteReply = CapabilityOutput<"settings.deleteRecallProfile">;
type SelectReply = CapabilityOutput<"settings.selectRecallProfile">;
type PinReply = CapabilityOutput<"settings.pinRecallProfile">;
type TestReply = CapabilityOutput<"settings.testRecallDevice">;

/** One resolved settings block, as a recorded engine answered it. */
function configSnapshot(overrides: Partial<ConfigSnapshot> = {}): ConfigSnapshot {
  return {
    enabled: true,
    backend: "endpoint",
    model: "mock-embedding-v1",
    endpoint: {
      kind: "openai",
      base_url: "http://127.0.0.1:4399/v1",
      model: "mock-embedding-v1",
      dimensions: 8,
      timeout_ms: 15_000,
    },
    weight: 0.5,
    candidate_depth: 20,
    chunk_target: 200,
    chunk_max: 256,
    chunk_overlap: 20,
    max_chunks_per_message: 64,
    threads: 4,
    gpu: "auto",
    quantization: "int8",
    keep_spaces: 2,
    ...overrides,
  };
}

/** One config read reply. */
function configReply(settings: ConfigSnapshot = configSnapshot()): ConfigReply {
  return {
    success: true,
    keys: [
      { key: "weight", value: settings.weight },
      { key: "quantization", value: settings.quantization },
    ],
    settings,
  };
}

/** One device block. */
function deviceSnapshot(overrides: Partial<DeviceSnapshot> = {}): DeviceSnapshot {
  return {
    backend: "builtin",
    requested: ["cpu"],
    initialized: ["cpu"],
    gpu: false,
    degraded: true,
    degraded_reason: "no usable GPU provider",
    threads: 4,
    warmup_ms: 120,
    measured_at: "2026-11-29T05:47:39.740Z",
    ...overrides,
  };
}

/** One profile row. */
function profileRow(overrides: Partial<ProfileRow> = {}): ProfileRow {
  return {
    index: 1,
    space_id: "space-mock",
    model: "mock-embedding-v1",
    dimensions: 8,
    quantization: "int8",
    chunks: 10,
    bytes: 4096,
    built_at: "2026-11-29T05:47:39.740Z",
    active: true,
    pinned: false,
    legacy: false,
    ...overrides,
  };
}

/* ------------------------------------------------------------------------- */
/* Harness                                                                   */
/* ------------------------------------------------------------------------- */

/** A port that records every request and answers from a queue. */
interface PortHarness {
  readonly port: EmbeddingCommandPort;
  readonly sent: CommandRequest[];
  /** Queue one answer; the last one is reused when the queue runs dry. */
  queue(result: CommandResult): void;
}

/** Build a recording port bound to one agent. */
function createHarness(agentId: string = SCOPE.agentId): PortHarness {
  const sent: CommandRequest[] = [];
  const answers: CommandResult[] = [];
  const port: EmbeddingCommandPort = {
    agentId,
    send(request) {
      sent.push(request);
      return Promise.resolve(answers.shift() ?? { ok: true, data: {}, raw: {} });
    },
  };
  return { port, sent, queue: (result) => answers.push(result) };
}

/** A successful command answer carrying `data`. */
function okReply(data: unknown): CommandResult {
  return { ok: true, data, raw: { type: "fixture", data } };
}

/** A failed command answer, as the channel classifies it. */
function failedReply(code: EngineClientErrorCode, detail: string): CommandResult {
  return { ok: false, error: { code, detail } };
}

/** Unwrap an ok answer or fail with the reason it carried. */
function expectOk<T>(result: EmbeddingResult<T>): T {
  if (!result.ok) {
    throw new Error(`expected an ok answer, got ${result.error.reason}: ${result.error.message}`);
  }
  return result.value;
}

/** Unwrap a failure answer or fail the test. */
function expectError<T>(result: EmbeddingResult<T>): EmbeddingFailure {
  if (result.ok) throw new Error("expected a failure answer, got a value");

  return result.error;
}

/** The capability names the harness recorded, in order. */
function capabilitiesOf(harness: PortHarness): string[] {
  return harness.sent.map((request) => request.capability);
}

/* ------------------------------------------------------------------------- */
/* Scope and input validation                                                */
/* ------------------------------------------------------------------------- */

describe("scope validation", () => {
  it("refuses an empty agent id without sending anything", async () => {
    const harness = createHarness();

    const result = await createEmbeddingSettingsActions(harness.port).readConfig({
      agentId: "   ",
      conversationId: "conversation-1",
    });

    expect(expectError(result).reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses an empty conversation id, because a scoped frame needs one", async () => {
    const harness = createHarness();

    const result = await createEmbeddingSettingsActions(harness.port).readConfig({
      agentId: "agent-a",
      conversationId: "",
    });

    expect(expectError(result).reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses another agent's scope before anything is written", async () => {
    const harness = createHarness();

    const result = await createEmbeddingSettingsActions(harness.port).connect(
      { agentId: "agent-b", conversationId: "conversation-1" },
      { weight: 0.4 },
    );

    expect(expectError(result).reason).toBe("scope-mismatch");
    expect(harness.sent).toHaveLength(0);
  });

  it("sends the scope as the request's own runtime", async () => {
    const harness = createHarness();
    harness.queue(okReply(configReply()));

    await createEmbeddingSettingsActions(harness.port).readConfig(SCOPE);

    expect(harness.sent[0]?.runtime).toEqual({
      agent_id: "agent-a",
      conversation_id: "conversation-1",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The config read                                                           */
/* ------------------------------------------------------------------------- */

describe("the config read", () => {
  it("decodes every resolved field and the knob rows", async () => {
    const harness = createHarness();
    harness.queue(okReply(configReply()));

    const reading = expectOk(await createEmbeddingSettingsActions(harness.port).readConfig(SCOPE));

    expect(capabilitiesOf(harness)).toEqual(["settings.getRecallConfig"]);
    expect(reading.config).toEqual({
      enabled: true,
      backend: "endpoint",
      model: "mock-embedding-v1",
      endpoint: {
        kind: "openai",
        baseUrl: "http://127.0.0.1:4399/v1",
        model: "mock-embedding-v1",
        dimensions: 8,
        timeoutMs: 15_000,
      },
      weight: 0.5,
      candidateDepth: 20,
      chunkTarget: 200,
      chunkMax: 256,
      chunkOverlap: 20,
      maxChunksPerMessage: 64,
      threads: 4,
      gpu: "auto",
      quantization: "int8",
      keepSpaces: 2,
    });
    expect(reading.keys).toEqual([
      { key: "weight", value: 0.5 },
      { key: "quantization", value: "int8" },
    ]);
  });

  it("treats a successful answer without settings as unreadable, not as an empty config", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: true, keys: [], settings: null }));

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).readConfig(SCOPE),
    );

    expect(failure.reason).toBe("malformed-reply");
    expect(failure.message).toContain("settings");
  });

  it("treats a config block with an unreadable weight as unreadable", async () => {
    const harness = createHarness();
    const broken = { ...configSnapshot(), weight: 2 } as unknown as ConfigSnapshot;
    harness.queue(okReply({ success: true, keys: [], settings: broken }));

    expect(
      expectError(await createEmbeddingSettingsActions(harness.port).readConfig(SCOPE)).reason,
    ).toBe("malformed-reply");
  });

  it("treats a reply that is not a record as unreadable", async () => {
    const harness = createHarness();
    harness.queue(okReply([1, 2, 3]));

    expect(
      expectError(await createEmbeddingSettingsActions(harness.port).readConfig(SCOPE)).reason,
    ).toBe("malformed-reply");
  });

  it("keeps the engine's own sentence for a refusal", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: false, keys: [], settings: null, error: "no such agent" }));

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).readConfig(SCOPE),
    );

    expect(failure.reason).toBe("refused");
    expect(failure.engineText).toBe("no such agent");
  });

  it("classifies the no-port token as a failed read, not an unconfigured user", async () => {
    const harness = createHarness();
    harness.queue(
      failedReply("REJECTED", `the engine refused request r-1: ${RECALL_NO_RUNTIME_PORT}`),
    );

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).readConfig(SCOPE),
    );

    expect(failure.reason).toBe("runtime-unavailable");
    expect(failure.message).toContain("failed read");
  });
});

/* ------------------------------------------------------------------------- */
/* The config write and its read-back                                        */
/* ------------------------------------------------------------------------- */

describe("the config write", () => {
  it("sends the write and then reads the config back", async () => {
    const harness = createHarness();
    harness.queue(
      okReply({
        success: true,
        settings: configSnapshot(),
        requires_rebuild: true,
      } satisfies SetConfigReply),
    );
    harness.queue(okReply(configReply(configSnapshot({ weight: 0.4 }))));

    const reading = expectOk(
      await createEmbeddingSettingsActions(harness.port).writeConfig(SCOPE, {
        key: "weight",
        value: 0.4,
      }),
    );

    expect(capabilitiesOf(harness)).toEqual([
      "settings.setRecallConfig",
      "settings.getRecallConfig",
    ]);
    expect(harness.sent[0]?.body).toEqual({ key: "weight", value: 0.4 });
    // The value handed to the page is the read-back, not the receipt.
    expect(reading.config.weight).toBe(0.4);
    expect(reading.requiresRebuild).toBe(true);
  });

  it("reports an unreadable receipt without reading anything back", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: true, requires_rebuild: "yes" }));

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).writeConfig(SCOPE, {
        key: "weight",
        value: 0.4,
      }),
    );

    expect(failure.reason).toBe("malformed-reply");
    expect(capabilitiesOf(harness)).toEqual(["settings.setRecallConfig"]);
  });

  it("does not read back a refused write", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: false, error: "unknown key" }));

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).writeConfig(SCOPE, {
        key: "weight",
        value: 0.4,
      }),
    );

    expect(failure.reason).toBe("refused");
    expect(capabilitiesOf(harness)).toEqual(["settings.setRecallConfig"]);
  });

  it("says the effect is unknown when the read-back fails", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: true, requires_rebuild: false }));
    harness.queue(failedReply("TIMEOUT", "the request timed out"));

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).writeConfig(SCOPE, {
        key: "weight",
        value: 0.4,
      }),
    );

    expect(failure.reason).toBe("readback-unconfirmed");
    expect(failure.message).toContain("effect is unknown");
  });

  it("refuses an unbounded config key before sending", async () => {
    const harness = createHarness();

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).writeConfig(SCOPE, {
        key: "k".repeat(65),
        value: 1,
      }),
    );

    expect(failure.reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses a non-finite config value before sending", async () => {
    const harness = createHarness();

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).writeConfig(SCOPE, {
        key: "weight",
        value: Number.NaN,
      }),
    );

    expect(failure.reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------------- */
/* Device                                                                    */
/* ------------------------------------------------------------------------- */

describe("the device read", () => {
  it("decodes the recorded block", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: true, device: deviceSnapshot() } satisfies DeviceReply));

    const device = expectOk(await createEmbeddingSettingsActions(harness.port).readDevice(SCOPE));

    expect(device).toEqual({
      backend: "builtin",
      requested: ["cpu"],
      initialized: ["cpu"],
      gpu: false,
      degraded: true,
      degradedReason: "no usable GPU provider",
      threads: 4,
      warmupMs: 120,
      measuredAt: "2026-11-29T05:47:39.740Z",
    });
  });

  it("keeps a reported absence as null rather than inventing a device", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: true, device: null } satisfies DeviceReply));

    expect(await createEmbeddingSettingsActions(harness.port).readDevice(SCOPE)).toEqual({
      ok: true,
      value: null,
    });
  });

  it("treats a device block with no measured timestamp as unreadable", async () => {
    const harness = createHarness();
    const broken = { ...deviceSnapshot(), measured_at: 7 } as unknown as DeviceSnapshot;
    harness.queue(okReply({ success: true, device: broken }));

    expect(
      expectError(await createEmbeddingSettingsActions(harness.port).readDevice(SCOPE)).reason,
    ).toBe("malformed-reply");
  });

  it("refuses the read when the engine has no device route", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: false, device: null, error: RECALL_NO_RUNTIME_PORT }));

    expect(
      expectError(await createEmbeddingSettingsActions(harness.port).readDevice(SCOPE)).reason,
    ).toBe("runtime-unavailable");
  });
});

describe("the device test", () => {
  it("decodes the calibration it measured", async () => {
    const harness = createHarness();
    harness.queue(
      okReply({
        success: true,
        calibration: {
          fingerprint: "fp-1",
          measured_at: "2026-11-29T05:47:39.740Z",
          query_latency_p50_ms: 12,
          query_latency_p90_ms: 20,
          batch_throughput_per_s: 400,
          gpu_role: "off",
          threads: 4,
          quantization: "int8",
          gpu_reason: "no usable GPU provider",
        },
      } satisfies TestReply),
    );

    const reading = expectOk(await createEmbeddingSettingsActions(harness.port).testDevice(SCOPE));

    expect(reading.calibration?.queryLatencyP50Ms).toBe(12);
    expect(reading.calibration?.gpuReason).toBe("no usable GPU provider");
  });

  it("keeps a reported absence as null", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: true, calibration: null } satisfies TestReply));

    expect(await createEmbeddingSettingsActions(harness.port).testDevice(SCOPE)).toEqual({
      ok: true,
      value: { calibration: null },
    });
  });

  it("classifies a refused test as refused and keeps the engine's words", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: false, calibration: null, error: "the device is busy" }));

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).testDevice(SCOPE),
    );

    expect(failure.reason).toBe("refused");
    expect(failure.engineText).toBe("the device is busy");
  });
});

/* ------------------------------------------------------------------------- */
/* Connect                                                                   */
/* ------------------------------------------------------------------------- */

describe("the connect verb", () => {
  it("maps the caller's patch onto the wire body and reads the config back", async () => {
    const harness = createHarness();
    harness.queue(
      okReply({
        success: true,
        settings: configSnapshot(),
        space_id: "space-next",
        requires_rebuild: true,
      } satisfies ConnectReply),
    );
    harness.queue(okReply(configReply()));

    const reading = expectOk(
      await createEmbeddingSettingsActions(harness.port).connect(SCOPE, {
        backend: "builtin",
        chunkTarget: 128,
        gpu: "index-only",
        weight: 0.25,
      }),
    );

    expect(capabilitiesOf(harness)).toEqual(["settings.connectRecall", "settings.getRecallConfig"]);
    expect(harness.sent[0]?.body).toEqual({
      patch: { backend: "builtin", chunk_target: 128, gpu: "index-only", weight: 0.25 },
    });
    expect(reading.spaceId).toBe("space-next");
    expect(reading.requiresRebuild).toBe(true);
    expect(reading.config.backend).toBe("endpoint");
  });

  it("refuses a field the engine does not accept, before sending", async () => {
    const harness = createHarness();

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).connect(SCOPE, {
        nonsense: 1,
      } as never),
    );

    expect(failure.reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses an out-of-range weight before sending", async () => {
    const harness = createHarness();

    expect(
      expectError(
        await createEmbeddingSettingsActions(harness.port).connect(SCOPE, { weight: 1.5 }),
      ).reason,
    ).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("does not send a credential-shaped value in a failure message", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: false, error: "invalid credential" }));

    const failure = expectError(
      await createEmbeddingSettingsActions(harness.port).connect(SCOPE, {
        apiKey: "sk-secret-value",
      }),
    );

    expect(failure.message).not.toContain("sk-secret-value");
    expect(failure.engineText).toBe("invalid credential");
  });

  it("says the effect is unknown when the connect read-back fails", async () => {
    const harness = createHarness();
    harness.queue(
      okReply({
        success: true,
        settings: configSnapshot(),
        space_id: null,
        requires_rebuild: false,
      } satisfies ConnectReply),
    );
    harness.queue(failedReply("NOT_CONNECTED", "the channel closed"));

    expect(
      expectError(
        await createEmbeddingSettingsActions(harness.port).connect(SCOPE, { weight: 0.3 }),
      ).reason,
    ).toBe("readback-unconfirmed");
  });
});

/* ------------------------------------------------------------------------- */
/* Profiles                                                                  */
/* ------------------------------------------------------------------------- */

describe("the profile list", () => {
  it("decodes the rows", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: true, profiles: [profileRow()] } satisfies ProfilesReply));

    const profiles = expectOk(
      await createEmbeddingSettingsActions(harness.port).listProfiles(SCOPE),
    );

    expect(profiles).toEqual([
      {
        index: 1,
        spaceId: "space-mock",
        model: "mock-embedding-v1",
        dimensions: 8,
        quantization: "int8",
        chunks: 10,
        bytes: 4096,
        builtAt: "2026-11-29T05:47:39.740Z",
        active: true,
        pinned: false,
        legacy: false,
      },
    ]);
  });

  it("keeps an empty list as an empty list", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: true, profiles: [] } satisfies ProfilesReply));

    expect(await createEmbeddingSettingsActions(harness.port).listProfiles(SCOPE)).toEqual({
      ok: true,
      value: [],
    });
  });

  it("treats a row without its identity as unreadable", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: true, profiles: [{ index: 1 }] }));

    expect(
      expectError(await createEmbeddingSettingsActions(harness.port).listProfiles(SCOPE)).reason,
    ).toBe("malformed-reply");
  });
});

describe("selecting a stored space", () => {
  it("sends the row number and reads the config back", async () => {
    const harness = createHarness();
    harness.queue(
      okReply({
        success: true,
        settings: configSnapshot(),
        requires_rebuild: false,
      } satisfies SelectReply),
    );
    harness.queue(okReply(configReply()));

    const reading = expectOk(
      await createEmbeddingSettingsActions(harness.port).selectProfile(SCOPE, { index: 1 }),
    );

    expect(capabilitiesOf(harness)).toEqual([
      "settings.selectRecallProfile",
      "settings.getRecallConfig",
    ]);
    expect(harness.sent[0]?.body).toEqual({ index: 1 });
    expect(reading.reason).toBeNull();
  });

  it("keeps the engine's reason for a legacy space it could not select", async () => {
    const harness = createHarness();
    harness.queue(
      okReply({
        success: true,
        settings: configSnapshot(),
        requires_rebuild: false,
        reason: "the space predates the profile metadata",
      } satisfies SelectReply),
    );
    harness.queue(okReply(configReply()));

    const reading = expectOk(
      await createEmbeddingSettingsActions(harness.port).selectProfile(SCOPE, {
        spaceId: "space-legacy",
      }),
    );

    expect(harness.sent[0]?.body).toEqual({ space_id: "space-legacy" });
    expect(reading.reason).toBe("the space predates the profile metadata");
  });

  it("refuses a selection that names nothing, before sending", async () => {
    const harness = createHarness();

    expect(
      expectError(await createEmbeddingSettingsActions(harness.port).selectProfile(SCOPE, {}))
        .reason,
    ).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses a row number below one, before sending", async () => {
    const harness = createHarness();

    expect(
      expectError(
        await createEmbeddingSettingsActions(harness.port).selectProfile(SCOPE, { index: 0 }),
      ).reason,
    ).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });
});

describe("deleting a stored space", () => {
  it("passes the preview through and reads the list again", async () => {
    const harness = createHarness();
    harness.queue(
      okReply({
        success: true,
        removed_spaces: 0,
        requires_rebuild: false,
        requires_confirmation: true,
        preview: "1 space would be removed",
      } satisfies DeleteReply),
    );
    harness.queue(okReply({ success: true, profiles: [profileRow()] } satisfies ProfilesReply));

    const reading = expectOk(
      await createEmbeddingSettingsActions(harness.port).deleteProfile(SCOPE, { index: 1 }),
    );

    expect(capabilitiesOf(harness)).toEqual([
      "settings.deleteRecallProfile",
      "settings.listRecallProfiles",
    ]);
    expect(harness.sent[0]?.body).toEqual({ index: 1 });
    expect(reading.removedSpaces).toBe(0);
    expect(reading.requiresConfirmation).toBe(true);
    expect(reading.preview).toBe("1 space would be removed");
    expect(reading.profiles).toHaveLength(1);
  });

  it("sends the confirmation and the named scope", async () => {
    const harness = createHarness();
    harness.queue(
      okReply({
        success: true,
        removed_spaces: 3,
        requires_rebuild: true,
      } satisfies DeleteReply),
    );
    harness.queue(okReply({ success: true, profiles: [] } satisfies ProfilesReply));

    const reading = expectOk(
      await createEmbeddingSettingsActions(harness.port).deleteProfile(SCOPE, {
        scope: "all",
        confirm: true,
      }),
    );

    expect(harness.sent[0]?.body).toEqual({ scope: "all", confirm: true });
    expect(reading.removedSpaces).toBe(3);
    expect(reading.profiles).toEqual([]);
  });

  it("sends the one-row scope, the row's selector and the confirm flag", async () => {
    const harness = createHarness();
    harness.queue(
      okReply({
        success: true,
        removed_spaces: 1,
        requires_rebuild: false,
      } satisfies DeleteReply),
    );
    harness.queue(okReply({ success: true, profiles: [] } satisfies ProfilesReply));

    const reading = expectOk(
      await createEmbeddingSettingsActions(harness.port).deleteProfile(SCOPE, {
        scope: "model",
        spaceId: "space-mock",
        confirm: true,
      }),
    );

    expect(harness.sent[0]?.body).toEqual({
      scope: "model",
      space_id: "space-mock",
      confirm: true,
    });
    expect(reading.removedSpaces).toBe(1);
  });

  it("refuses a scope the engine does not declare, before sending", async () => {
    const harness = createHarness();

    expect(
      expectError(
        await createEmbeddingSettingsActions(harness.port).deleteProfile(SCOPE, {
          scope: "everything",
        } as never),
      ).reason,
    ).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("requires a selector for the current scope", async () => {
    const harness = createHarness();

    expect(
      expectError(
        await createEmbeddingSettingsActions(harness.port).deleteProfile(SCOPE, {
          scope: "current",
        }),
      ).reason,
    ).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });
});

describe("pinning a stored space", () => {
  it("sends the pin state and reads the list again instead of trusting the receipt", async () => {
    const harness = createHarness();
    const receipt: PinReply = {
      success: true,
      profiles: [profileRow({ pinned: false })],
    };
    harness.queue(okReply(receipt));
    harness.queue(
      okReply({ success: true, profiles: [profileRow({ pinned: true })] } satisfies ProfilesReply),
    );

    const profiles = expectOk(
      await createEmbeddingSettingsActions(harness.port).pinProfile(SCOPE, {
        index: 1,
        pinned: true,
      }),
    );

    expect(capabilitiesOf(harness)).toEqual([
      "settings.pinRecallProfile",
      "settings.listRecallProfiles",
    ]);
    expect(harness.sent[0]?.body).toEqual({ index: 1, pinned: true });
    // The receipt still said unpinned; the re-read is what the page sees.
    expect(profiles[0]?.pinned).toBe(true);
  });

  it("refuses a pin state that is not a boolean, before sending", async () => {
    const harness = createHarness();

    expect(
      expectError(
        await createEmbeddingSettingsActions(harness.port).pinProfile(SCOPE, {
          index: 1,
          pinned: "yes",
        } as never),
      ).reason,
    ).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("says the effect is unknown when the list cannot be read again", async () => {
    const harness = createHarness();
    harness.queue(okReply({ success: true, profiles: [] } satisfies PinReply));
    harness.queue(failedReply("TIMEOUT", "the request timed out"));

    expect(
      expectError(
        await createEmbeddingSettingsActions(harness.port).pinProfile(SCOPE, {
          index: 1,
          pinned: true,
        }),
      ).reason,
    ).toBe("readback-unconfirmed");
  });
});
