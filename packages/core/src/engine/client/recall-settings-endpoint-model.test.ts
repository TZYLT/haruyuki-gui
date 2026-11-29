/**
 * The endpoint model the status read surfaces.
 *
 * The engine reports its builtin default in the top-level `settings.model` even
 * when the backend is an endpoint; the endpoint's own model lives in the nested
 * endpoint block. These cases pin the narrow decode: only the endpoint's model id
 * is taken, builtin semantics stay unchanged, and the URL never reaches the view.
 *
 * Split from `recall-settings.test.ts` because the decoder's shared cases fill
 * that file to the size limit; the responsibility here is one field's source.
 */

import { describe, expect, it } from "vitest";

import { decodeRecallStatus } from "./recall-settings.js";
import type { RecallIndexStatus } from "./recall-settings.js";

/** One endpoint block, with a URL that must not leak into the decoded view. */
function endpointBlock(model: string): Record<string, unknown> {
  return {
    kind: "openai",
    base_url: "http://127.0.0.1:4399",
    model,
    dimensions: 8,
  };
}

/** The settings object the engine sends for an endpoint backend. */
function settings(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    backend: "endpoint",
    model: "bge-small-zh-v1.5",
    endpoint: endpointBlock("mock-embedding-v1"),
    weight: 0.5,
    candidate_depth: 20,
    chunk_target: 200,
    chunk_max: 256,
    chunk_overlap: 20,
    max_chunks_per_message: 64,
    threads: 0,
    gpu: "auto",
    quantization: "float32",
    keep_spaces: 2,
    ...overrides,
  };
}

/**
 * Decode a status carrying `raw`, with no space or build.
 *
 * @param raw the raw `settings` object
 * @returns the decoded status
 */
function decodedStatus(raw: Record<string, unknown>): RecallIndexStatus {
  const result = decodeRecallStatus({
    status: {
      enabled: true,
      ready: true,
      settings: raw,
      space: null,
      calibration: null,
      build: null,
      egress: false,
      failure: null,
    },
  });

  if (!result.ok) {
    throw new Error(`the status did not decode: ${result.problem}`);
  }

  return result.value;
}

describe("endpoint model", () => {
  it("uses the endpoint block's model when the top-level field is the builtin default", () => {
    const value = decodedStatus(settings());

    expect(value.backend).toBe("endpoint");
    expect(value.model).toBe("mock-embedding-v1");
    // The endpoint block is decoded for one field only: no URL, provider kind or
    // credential-shaped key reaches the view.
    expect(JSON.stringify(value)).not.toContain("127.0.0.1");
    expect(Object.keys(value)).not.toContain("endpoint");
  });

  it("keeps the builtin model semantics", () => {
    const value = decodedStatus(
      settings({ backend: "builtin", model: "bge-small-zh-v1.5", endpoint: null }),
    );

    expect(value.model).toBe("bge-small-zh-v1.5");
  });

  it("falls back to the configured field when the endpoint model is empty", () => {
    const value = decodedStatus(settings({ endpoint: endpointBlock("") }));

    expect(value.model).toBe("bge-small-zh-v1.5");
  });

  it("falls back to the configured field when the endpoint model is over the bound", () => {
    const value = decodedStatus(settings({ endpoint: endpointBlock("m".repeat(257)) }));

    expect(value.model).toBe("bge-small-zh-v1.5");
  });

  it("falls back to the configured field when the endpoint block is not an object", () => {
    const value = decodedStatus(settings({ endpoint: "mock-embedding-v1" }));

    expect(value.model).toBe("bge-small-zh-v1.5");
  });
});
