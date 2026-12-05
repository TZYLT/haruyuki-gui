/**
 * The evidence fields of one recall status read.
 *
 * The control facts live in `recall-settings.test.ts`; this file pins the
 * measurements the page draws beside them: the build's progress and ETA, the
 * calibration pass, the resolved device settings, and the egress flag. The
 * shared rule under test is three-state decoding -- a reported value, an absent
 * value that stays `null`, and a malformed value that is refused -- so a page
 * can never draw an invented zero.
 *
 * The fixtures are synthetic and shaped like the isolated engine run.
 */

import type { CapabilityOutput } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import type { CommandResult } from "./types.js";
import { createRecallSettingsActions, recallCountEvidenceOf } from "./recall-settings.js";
import type {
  RecallCommandPort,
  RecallScope,
  RecallSettingsFailure,
  RecallSettingsResult,
} from "./recall-settings.js";

/* ------------------------------------------------------------------------- */
/* Synthetic fixtures                                                        */
/* ------------------------------------------------------------------------- */

/** The scope every case uses. */
const SCOPE: RecallScope = { agentId: "agent-a", conversationId: "conversation-1" };

type StatusReply = CapabilityOutput<"settings.getRecallStatus">;
type StatusSnapshot = NonNullable<StatusReply["status"]>;

/** A completed build; cases override the phase and counts they need. */
const FINISHED_BUILD: NonNullable<StatusSnapshot["build"]> = {
  build_id: "build-1",
  mode: "incremental",
  state: "completed",
  started_at: "2026-11-29T05:47:30.000Z",
  updated_at: "2026-11-29T05:47:39.740Z",
  progress: 1,
  processed_chunks: 10,
  total_chunks: 10,
  eta_ms: null,
};

/** The resolved settings the status reply carries. */
function settingsSnapshot(): StatusSnapshot["settings"] {
  return {
    enabled: true,
    backend: "endpoint",
    model: "mock-embedding-v1",
    endpoint: {
      kind: "openai",
      base_url: "http://127.0.0.1:4399/v1",
      model: "mock-embedding-v1",
      dimensions: 8,
    },
    weight: 0.5,
    candidate_depth: 20,
    chunk_target: 200,
    chunk_max: 256,
    chunk_overlap: 20,
    max_chunks_per_message: 64,
    threads: 0,
    gpu: "auto",
    quantization: "int8",
    keep_spaces: 2,
  };
}

/** A successful status snapshot with a built, ready space. */
function builtStatus(): StatusSnapshot {
  return {
    enabled: true,
    ready: true,
    settings: settingsSnapshot(),
    space: null,
    calibration: null,
    build: FINISHED_BUILD,
    egress: false,
    failure: null,
  };
}

/* ------------------------------------------------------------------------- */
/* Harness                                                                   */
/* ------------------------------------------------------------------------- */

/** A port that records every request and answers with the queued result. */
interface PortHarness {
  readonly port: RecallCommandPort;
  reply(result: CommandResult): void;
}

/** Build a recording port bound to one agent. */
function createHarness(): PortHarness {
  let next: CommandResult = { ok: true, data: {}, raw: {} };
  const port: RecallCommandPort = {
    agentId: SCOPE.agentId,
    send() {
      return Promise.resolve(next);
    },
  };
  return {
    port,
    reply(result) {
      next = result;
    },
  };
}

/** A successful command answer carrying `data`. */
function okReply(data: unknown): CommandResult {
  return { ok: true, data, raw: { type: "fixture", data } };
}

/** Unwrap an ok answer or fail the test with the reason it carried. */
function expectOk<T>(result: RecallSettingsResult<T>): T {
  if (!result.ok) {
    throw new Error(`expected an ok answer, got ${result.error.reason}: ${result.error.message}`);
  }
  return result.value;
}

/** Unwrap a failure answer or fail the test. */
function expectError<T>(result: RecallSettingsResult<T>): RecallSettingsFailure {
  if (result.ok) {
    throw new Error("expected a failure answer, got a value");
  }
  return result.error;
}

/* ------------------------------------------------------------------------- */
/* Evidence                                                                  */
/* ------------------------------------------------------------------------- */

describe("reported evidence", () => {
  /** One build in the middle of a run, with the engine's own rate. */
  const RUNNING_BUILD: NonNullable<StatusSnapshot["build"]> = {
    ...FINISHED_BUILD,
    state: "running",
    progress: 0.4,
    processed_chunks: 4,
    total_chunks: 10,
    eta_ms: 1200,
  };

  it("decodes build progress, eta and egress as reported", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({ success: true, status: { ...builtStatus(), build: RUNNING_BUILD, egress: true } }),
    );
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.readStatus(SCOPE));

    expect(value.build?.progress).toBe(0.4);
    expect(value.build?.etaMs).toBe(1200);
    expect(value.egress).toBe(true);
  });

  it("decodes the calibration pass member by member", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({
        success: true,
        status: {
          ...builtStatus(),
          calibration: {
            fingerprint: "cpu:fixture",
            measured_at: "2026-11-29T05:40:00.000Z",
            query_latency_p50_ms: 12,
            query_latency_p90_ms: 30,
            batch_throughput_per_s: 240,
            gpu_role: "index-only",
            threads: 8,
            quantization: "int8",
            gpu_reason: "no device",
          },
        },
      }),
    );
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.readStatus(SCOPE));

    expect(value.calibration).toEqual({
      fingerprint: "cpu:fixture",
      measuredAt: "2026-11-29T05:40:00.000Z",
      queryLatencyP50Ms: 12,
      queryLatencyP90Ms: 30,
      batchThroughputPerS: 240,
      gpuRole: "index-only",
      threads: 8,
      quantization: "int8",
      gpuReason: "no device",
    });
  });

  it("keeps a calibration member the engine omitted as null, not as zero", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({
        success: true,
        status: {
          ...builtStatus(),
          // A reported object with no usable measurements. A zero here would be
          // a measurement the engine never made.
          calibration: {} as NonNullable<StatusSnapshot["calibration"]>,
        },
      }),
    );
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.readStatus(SCOPE));

    expect(value.calibration).toEqual({
      fingerprint: null,
      measuredAt: null,
      queryLatencyP50Ms: null,
      queryLatencyP90Ms: null,
      batchThroughputPerS: null,
      gpuRole: null,
      threads: null,
      quantization: null,
      gpuReason: null,
    });
  });

  it("keeps an absent calibration and absent device members as null", async () => {
    const settings = { ...settingsSnapshot() } as Record<string, unknown>;
    delete settings["threads"];
    delete settings["gpu"];
    delete settings["quantization"];
    const harness = createHarness();
    harness.reply(
      okReply({
        success: true,
        status: {
          ...builtStatus(),
          settings: settings as unknown as StatusSnapshot["settings"],
          calibration: null,
        },
      }),
    );
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.readStatus(SCOPE));

    expect(value.calibration).toBeNull();
    expect(value.device).toEqual({ gpu: null, threads: null, quantization: null });
  });

  it("refuses a calibration value that is neither null nor an object", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({
        success: true,
        status: {
          ...builtStatus(),
          calibration: "measured" as unknown as StatusSnapshot["calibration"],
        },
      }),
    );
    const actions = createRecallSettingsActions(harness.port);

    expect(expectError(await actions.readStatus(SCOPE)).reason).toBe("malformed-reply");
  });

  it("drops an out-of-contract device value instead of drawing it", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({
        success: true,
        status: {
          ...builtStatus(),
          settings: {
            ...settingsSnapshot(),
            gpu: "quantum",
            threads: -1,
            quantization: "float16",
          } as unknown as StatusSnapshot["settings"],
        },
      }),
    );
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.readStatus(SCOPE));

    expect(value.device).toEqual({ gpu: null, threads: null, quantization: null });
  });
});

/* ------------------------------------------------------------------------- */
/* Count evidence                                                            */
/* ------------------------------------------------------------------------- */

describe("recallCountEvidenceOf", () => {
  it("distinguishes an empty scope, no progress, partial and full counts", () => {
    expect(recallCountEvidenceOf(0, 0)).toBe("no-units");
    expect(recallCountEvidenceOf(0, 10)).toBe("none-processed");
    expect(recallCountEvidenceOf(4, 10)).toBe("partial");
    expect(recallCountEvidenceOf(10, 10)).toBe("all-counted");
    expect(recallCountEvidenceOf(12, 10)).toBe("over-counted");
    expect(recallCountEvidenceOf(1, 0)).toBe("over-counted");
  });
});
