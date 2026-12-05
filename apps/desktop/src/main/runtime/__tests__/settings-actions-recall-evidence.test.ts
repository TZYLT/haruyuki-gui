/**
 * The desktop projection of the recall status's evidence fields.
 *
 * The shared recall action already decodes the engine's status; these cases
 * prove this process passes every measurement into the page view instead of
 * dropping it, and that an absent measurement stays `null` rather than becoming
 * a zero. The status reads are synthetic replies over the shared recording port.
 */

import { describe, expect, it } from "vitest";

import { actionsFor, answered, PROVIDERS } from "./settings-actions-fixtures.js";

describe("recall evidence projection", () => {
  it("passes the engine's progress, eta, calibration, device and egress into the page view", async () => {
    const { actions } = actionsFor((call) =>
      call.capability === "settings.getRecallStatus"
        ? answered({
            status: {
              enabled: true,
              ready: true,
              settings: {
                enabled: true,
                backend: "builtin",
                model: "mock-embedding-v1",
                endpoint: null,
                weight: 0.5,
                candidate_depth: 20,
                chunk_target: 200,
                chunk_max: 256,
                chunk_overlap: 20,
                max_chunks_per_message: 64,
                threads: 8,
                gpu: "auto",
                quantization: "int8",
                keep_spaces: 2,
              },
              space: null,
              calibration: {
                fingerprint: "cpu:fixture",
                measured_at: "2026-11-29T05:40:00.000Z",
                query_latency_p50_ms: 12,
                query_latency_p90_ms: 30,
                batch_throughput_per_s: 240,
                gpu_role: "index-only",
                threads: 8,
                quantization: "int8",
              },
              build: {
                build_id: "build-1",
                mode: "incremental",
                state: "running",
                started_at: "2026-11-29T05:47:30.000Z",
                updated_at: "2026-11-29T05:47:35.000Z",
                progress: 0.4,
                processed_chunks: 4,
                total_chunks: 10,
                eta_ms: 1200,
              },
              egress: false,
              failure: null,
            },
          })
        : PROVIDERS,
    );

    const result = await actions.recallRead({ agentId: "agent-1", conversationId: "default" }, 7);

    expect(result).toMatchObject({
      ok: true,
      status: {
        egress: false,
        calibration: { fingerprint: "cpu:fixture", queryLatencyP50Ms: 12, gpuRole: "index-only" },
        device: { gpu: "auto", threads: 8, quantization: "int8" },
        build: { phase: "running", progress: 0.4, etaMs: 1200 },
      },
    });
  });

  it("keeps absent evidence null in the page view rather than inventing it", async () => {
    const { actions } = actionsFor((call) =>
      call.capability === "settings.getRecallStatus"
        ? answered({
            status: {
              enabled: false,
              ready: false,
              settings: { enabled: false, backend: "builtin", model: "mock-embedding-v1" },
              space: null,
              calibration: null,
              build: null,
              egress: false,
              failure: null,
            },
          })
        : PROVIDERS,
    );

    const result = await actions.recallRead({ agentId: "agent-1", conversationId: "default" }, 7);

    expect(result).toMatchObject({
      ok: true,
      status: {
        calibration: null,
        device: { gpu: null, threads: null, quantization: null },
        build: null,
      },
    });
  });
});
