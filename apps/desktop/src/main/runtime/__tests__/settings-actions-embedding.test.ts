/**
 * The desktop's vector-index settings verbs.
 *
 * The two things this file proves are the ones a page cannot check for itself:
 *
 * - **The fence.** A request for another pair, or one stamped with a connection
 *   this process is not serving, is refused before the shared action runs; the
 *   spy on the shared action is the evidence, because a refusal that still sent
 *   the command would be the bug.
 * - **The projection.** The shared decoded values are handed to the page in the
 *   page's own spelling, and a write's value is the read-back the shared action
 *   already performed rather than the receipt.
 */

import { describe, expect, it, vi } from "vitest";

import type { EmbeddingSpaceResetReading, RecallIndexCalibration } from "@haruyuki/core";

import {
  createEmbeddingSettingsVerbs,
  type EmbeddingSharedActions,
} from "../settings-actions-embedding.js";

const SCOPE = { agentId: "agent-1", conversationId: "default" } as const;

/** One resolved config, in the shared decoder's spelling. */
function config() {
  return {
    enabled: true,
    backend: "endpoint" as const,
    model: "mock-embedding-v1",
    endpoint: {
      kind: "openai" as const,
      baseUrl: "http://127.0.0.1:4399/v1",
      model: "mock-embedding-v1",
      dimensions: 8,
      timeoutMs: null,
    },
    weight: 0.5,
    candidateDepth: 20,
    chunkTarget: 200,
    chunkMax: 256,
    chunkOverlap: 20,
    maxChunksPerMessage: 64,
    threads: 4,
    gpu: "auto" as const,
    quantization: "int8" as const,
    keepSpaces: 2,
  };
}

/** One profile row, in the shared decoder's spelling. */
function profile() {
  return {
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
  };
}

/** One calibration pass, in the shared decoder's spelling. */
function calibration(): RecallIndexCalibration {
  return {
    fingerprint: "fp-1",
    measuredAt: "2026-11-29T05:47:39.740Z",
    queryLatencyP50Ms: 12,
    queryLatencyP90Ms: 20,
    batchThroughputPerS: 400,
    gpuRole: "off",
    threads: 4,
    quantization: "int8",
    gpuReason: "no usable GPU provider",
  };
}

/** One reset reading, in the shared decoder's spelling. */
function resetReading(
  overrides: Partial<EmbeddingSpaceResetReading> = {},
): EmbeddingSpaceResetReading {
  return {
    matched: [{ spaceId: "space-a", model: "mock-embedding-v1" }],
    removedSpaces: 0,
    failedSpaces: 0,
    failedSpaceIds: [],
    nothingDeleted: true,
    remainingSpaces: 1,
    currentSpaceExists: true,
    requiresRebuild: false,
    requiresConfirmation: true,
    preview: "1 stored space would be removed.",
    ...overrides,
  };
}

/** The shared actions, with every verb a spy over one default answer. */
function sharedActions(): EmbeddingSharedActions & {
  readonly readConfig: ReturnType<typeof vi.fn>;
  readonly writeConfig: ReturnType<typeof vi.fn>;
  readonly connect: ReturnType<typeof vi.fn>;
  readonly selectProfile: ReturnType<typeof vi.fn>;
} {
  return {
    readConfig: vi.fn(async () => ({
      ok: true as const,
      value: { config: config(), keys: [{ key: "weight", value: 0.5 }] },
    })),
    writeConfig: vi.fn(async () => ({
      ok: true as const,
      value: {
        config: { ...config(), weight: 0.25 },
        keys: [{ key: "weight", value: 0.25 }],
        requiresRebuild: true,
      },
    })),
    readDevice: vi.fn(async () => ({
      ok: true as const,
      value: {
        backend: "builtin" as const,
        requested: ["cpu"],
        initialized: ["cpu"],
        gpu: false,
        degraded: true,
        degradedReason: "no usable GPU provider",
        threads: 4,
        warmupMs: 120,
        measuredAt: "2026-11-29T05:47:39.740Z",
      },
    })),
    testDevice: vi.fn(async () => ({
      ok: true as const,
      value: { calibration: calibration() },
    })),
    connect: vi.fn(async () => ({
      ok: true as const,
      value: {
        config: config(),
        keys: [],
        requiresRebuild: true,
        spaceId: "space-next",
      },
    })),
    listProfiles: vi.fn(async () => ({ ok: true as const, value: [profile()] })),
    selectProfile: vi.fn(async () => ({
      ok: true as const,
      value: { config: config(), keys: [], requiresRebuild: false, reason: null },
    })),
    deleteProfile: vi.fn(async () => ({
      ok: true as const,
      value: {
        profiles: [],
        removedSpaces: 1,
        requiresRebuild: false,
        requiresConfirmation: false,
        preview: null,
      },
    })),
    pinProfile: vi.fn(async () => ({ ok: true as const, value: [profile()] })),
    resetSpace: vi.fn(async () => ({ ok: true as const, value: resetReading() })),
  } as unknown as EmbeddingSharedActions & {
    readonly readConfig: ReturnType<typeof vi.fn>;
    readonly writeConfig: ReturnType<typeof vi.fn>;
    readonly connect: ReturnType<typeof vi.fn>;
    readonly selectProfile: ReturnType<typeof vi.fn>;
    readonly resetSpace: ReturnType<typeof vi.fn>;
  };
}

/** The verbs over one shared action set and one live pair. */
function verbs(
  actions: EmbeddingSharedActions = sharedActions(),
  serving = 3,
  current: { readonly agentId: string; readonly conversationId: string } | null = SCOPE,
) {
  return createEmbeddingSettingsVerbs({
    actionsFor: () => actions,
    generation: () => serving,
    currentScope: () => current,
  });
}

describe("the pair fence", () => {
  it("refuses another pair before the shared action runs", async () => {
    const actions = sharedActions();
    const answer = await verbs(actions).readConfig(
      { agentId: "agent-2", conversationId: "default" },
      3,
    );

    expect(answer).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(actions.readConfig).not.toHaveBeenCalled();
  });

  it("refuses a request stamped with a connection this process no longer serves", async () => {
    const actions = sharedActions();
    const answer = await verbs(actions).listProfiles(SCOPE, 2);

    expect(answer).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(actions.listProfiles).not.toHaveBeenCalled();
  });

  it("refuses every verb while no pair is bound", async () => {
    const actions = sharedActions();
    const unbound = verbs(actions, 3, null);

    expect(await unbound.readDevice(SCOPE, 3)).toMatchObject({ ok: false });
    expect(await unbound.listProfiles(SCOPE, 3)).toMatchObject({ ok: false });
    expect(actions.readDevice).not.toHaveBeenCalled();
    expect(actions.listProfiles).not.toHaveBeenCalled();
  });

  it("uses the pair a claim resolved over the window's own", async () => {
    const actions = sharedActions();
    const claimed = { agentId: "agent-2", conversationId: "conversation-9" };
    const answer = await verbs(actions).readConfig(claimed, 3, claimed);

    expect(answer).toMatchObject({ ok: true });
    expect(actions.readConfig).toHaveBeenCalledWith(claimed);
  });
});

describe("the projection", () => {
  it("hands the page the config in its own spelling", async () => {
    const answer = await verbs().readConfig(SCOPE, 3);

    expect(answer).toEqual({
      ok: true,
      value: {
        config: {
          enabled: true,
          backend: "endpoint",
          model: "mock-embedding-v1",
          endpoint: {
            kind: "openai",
            baseUrl: "http://127.0.0.1:4399/v1",
            model: "mock-embedding-v1",
            dimensions: 8,
            timeoutMs: null,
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
        },
        keys: [{ key: "weight", value: 0.5 }],
      },
    });
  });

  it("renames the calibration measurements the way the page draws them", async () => {
    const answer = await verbs().testDevice(SCOPE, 3);

    expect(answer).toEqual({
      ok: true,
      value: {
        calibration: {
          fingerprint: "fp-1",
          measuredAt: "2026-11-29T05:47:39.740Z",
          latencyP50Ms: 12,
          latencyP90Ms: 20,
          throughputPerSec: 400,
          gpuRole: "off",
          threads: 4,
          quantization: "int8",
          gpuReason: "no usable GPU provider",
        },
      },
    });
  });

  it("keeps a reported device absence as null", async () => {
    const actions = sharedActions();

    vi.mocked(actions.readDevice).mockResolvedValueOnce({ ok: true, value: null });

    expect(await verbs(actions).readDevice(SCOPE, 3)).toEqual({ ok: true, value: null });
  });

  it("keeps the shared refusal's classification", async () => {
    const actions = sharedActions();

    actions.readConfig.mockResolvedValueOnce({
      ok: false,
      error: { reason: "runtime-unavailable", message: "no port" },
    });

    expect(await verbs(actions).readConfig(SCOPE, 3)).toEqual({
      ok: false,
      error: { code: "runtime-unavailable", message: "no port" },
    });
  });
});

describe("the write read-back", () => {
  it("hands the page the value the shared action read back, not the receipt", async () => {
    const actions = sharedActions();
    const answer = await verbs(actions).writeConfig(SCOPE, { key: "weight", value: 0.25 }, 3);

    expect(actions.writeConfig).toHaveBeenCalledExactlyOnceWith(SCOPE, {
      key: "weight",
      value: 0.25,
    });
    expect(answer).toMatchObject({ ok: true, value: { requiresRebuild: true } });
    expect(answer).toMatchObject({ value: { config: { weight: 0.25 } } });
  });

  it("keeps an unconfirmed read-back as its own classification", async () => {
    const actions = sharedActions();

    actions.writeConfig.mockResolvedValueOnce({
      ok: false,
      error: { reason: "readback-unconfirmed", message: "the effect is unknown" },
    });

    expect(await verbs(actions).writeConfig(SCOPE, { key: "weight", value: 0.2 }, 3)).toEqual({
      ok: false,
      error: { code: "readback-unconfirmed", message: "the effect is unknown" },
    });
  });

  it("passes the connect patch through the one reading it accepts", async () => {
    const actions = sharedActions();
    const answer = await verbs(actions).connect(
      SCOPE,
      { backend: "builtin", weight: 0.2, candidateDepth: 24 },
      3,
    );

    expect(actions.connect).toHaveBeenCalledExactlyOnceWith(SCOPE, {
      backend: "builtin",
      weight: 0.2,
      candidateDepth: 24,
    });
    expect(answer).toMatchObject({ ok: true, value: { spaceId: "space-next" } });
  });

  it("maps a stored-space row onto the page's row", async () => {
    const answer = await verbs().listProfiles(SCOPE, 3);

    expect(answer).toEqual({
      ok: true,
      value: [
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
      ],
    });
  });

  it("projects a selection's engine reason", async () => {
    const actions = sharedActions();

    actions.selectProfile.mockResolvedValueOnce({
      ok: true,
      value: {
        config: config(),
        keys: [],
        requiresRebuild: false,
        reason: "the space predates the profile metadata",
      },
    });

    expect(await verbs(actions).selectProfile(SCOPE, { index: 1 }, 3)).toMatchObject({
      ok: true,
      value: { reason: "the space predates the profile metadata" },
    });
  });
});

describe("the reset", () => {
  it("refuses another pair before the shared reset runs", async () => {
    const actions = sharedActions();
    const answer = await verbs(actions).resetSpace(
      { agentId: "agent-2", conversationId: "default" },
      { target: "current" },
      3,
    );

    expect(answer).toEqual({
      ok: false,
      kind: "failed",
      error: { code: "invalid-scope", message: "another session is shown" },
    });
    expect(actions.resetSpace).not.toHaveBeenCalled();
  });

  it("forwards the confirmed ids exactly and projects the reading", async () => {
    const actions = sharedActions();
    const answer = await verbs(actions).resetSpace(
      SCOPE,
      { target: "all", confirm: true, expectedSpaces: ["space-b", "space-a"] },
      3,
    );

    expect(actions.resetSpace).toHaveBeenCalledWith(SCOPE, {
      target: "all",
      confirm: true,
      expectedSpaces: ["space-b", "space-a"],
    });
    expect(answer).toEqual({
      ok: true,
      value: {
        matched: [{ spaceId: "space-a", model: "mock-embedding-v1" }],
        removedSpaces: 0,
        failedSpaces: 0,
        failedSpaceIds: [],
        nothingDeleted: true,
        remainingSpaces: 1,
        currentSpaceExists: true,
        requiresRebuild: false,
        requiresConfirmation: true,
        preview: "1 stored space would be removed.",
      },
    });
  });

  it("keeps the changed-target ids in their own arm", async () => {
    const base = sharedActions();
    const actions: EmbeddingSharedActions = {
      ...base,
      resetSpace: vi.fn(async () => ({
        ok: false as const,
        kind: "target-changed" as const,
        expectedSpaces: ["space-a"],
        currentSpaces: ["space-a", "space-b"],
        message: "the target changed",
        engineText: "embedding_space_reset_target_changed",
      })),
    };

    const answer = await verbs(actions).resetSpace(
      SCOPE,
      { target: "all", confirm: true, expectedSpaces: ["space-a"] },
      3,
    );

    expect(answer).toEqual({
      ok: false,
      kind: "target-changed",
      expectedSpaces: ["space-a"],
      currentSpaces: ["space-a", "space-b"],
      message: "the target changed",
    });
  });
});
