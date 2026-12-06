/**
 * The core child's vector-index settings actions.
 *
 * The cases pin the three things the child adds over the shared actions:
 *
 * - **A write is read back before it is reported.** One write sends its request
 *   and then the ordinary read verb; the value the page receives is the
 *   read-back, never the receipt.
 * - **The child's fence runs before any command leaves.** A request for another
 *   pair, or one stamped with a connection this child does not serve, is refused
 *   with the page's own failure shape.
 * - **A malformed or refused answer stays an answer.** A successful read this
 *   build cannot decode becomes `malformed-reply` rather than an empty config,
 *   and an engine refusal keeps its own classification.
 *
 * The engine payloads are synthetic and follow the registered contract spellings;
 * no real session content is here.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createCoreSettingsHost, type CoreSettingsReply } from "../settings-actions.js";
import { EMBEDDING_SETTINGS_ACTION_NAMES } from "../settings-embedding-actions.js";

/** The pair and generation the page is drawing. */
const SCOPE = { agentId: "agent-a", conversationId: "conversation-a" } as const;
const GENERATION = 3;

/** One answered command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One resolved config block, in the contract's spelling. */
function config(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
    threads: 4,
    gpu: "auto",
    quantization: "int8",
    keep_spaces: 2,
    ...overrides,
  };
}

/** One config read reply. */
function configReply(overrides: Record<string, unknown> = {}) {
  return answered({
    success: true,
    keys: [{ key: "weight", value: 0.5 }],
    settings: config(overrides),
  });
}

/** One profile row, in the contract's spelling. */
function profileRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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

/**
 * Build one host whose command port the test decides.
 *
 * @param respond the reply per capability
 * @returns the host, the calls it made and the replies it posted
 */
function harness(respond: (call: CommandCall) => Promise<CommandReply>): {
  readonly calls: CommandCall[];
  readonly replies: CoreSettingsReply[];
  readonly handle: (action: string, params: unknown) => void;
} {
  const calls: CommandCall[] = [];
  const replies: CoreSettingsReply[] = [];

  const host = createCoreSettingsHost({
    invoke: async (call) => {
      calls.push(call);

      return await respond(call);
    },
    changes: {
      subscribe: () => () => undefined,
    },
    generation: () => GENERATION,
    scope: () => SCOPE,
    reply: (message) => replies.push(message),
  });

  return {
    calls,
    replies,
    handle: (action, params) => {
      host.handle(JSON.stringify({ kind: "settings.action", requestId: "req-1", action, params }));
    },
  };
}

/** Wait for the host's promise chain to post one answer. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/** The value of the single answer the host posted. */
function valueOf(replies: readonly CoreSettingsReply[]): unknown {
  expect(replies).toHaveLength(1);

  const answer = replies[0];

  expect(answer?.kind).toBe("settings.action.result");

  return answer?.kind === "settings.action.result" ? answer.value : null;
}

describe("the child's vector-index action table", () => {
  it("accepts the names the page sends", async () => {
    expect(EMBEDDING_SETTINGS_ACTION_NAMES).toHaveLength(10);

    for (const name of EMBEDDING_SETTINGS_ACTION_NAMES) {
      const test = harness(async () => answered({ success: true, profiles: [] }));

      test.handle(name, { scope: SCOPE, generation: GENERATION });
      await until(() => test.replies.length > 0);

      // A name outside the table is answered with the host's fixed failure; a
      // name inside it is run, even when its own parameters are refused.
      expect(test.replies[0]?.kind).toBe("settings.action.result");
    }
  });
});

describe("a vector-index write", () => {
  it("reports the read-back, not the receipt", async () => {
    const test = harness(async (call) => {
      switch (call.capability) {
        case "settings.setRecallConfig":
          return answered({ success: true, requires_rebuild: true });

        case "settings.getRecallConfig":
          return configReply({ weight: 0.25 });

        default:
          throw new Error(`unexpected capability ${call.capability}`);
      }
    });

    test.handle("embeddingWriteConfig", {
      scope: SCOPE,
      generation: GENERATION,
      key: "weight",
      value: 0.25,
    });

    await until(() => test.replies.length === 1);

    // Two commands in order: the write, then the read that decides the answer.
    expect(test.calls.map(({ capability }) => capability)).toEqual([
      "settings.setRecallConfig",
      "settings.getRecallConfig",
    ]);

    expect(valueOf(test.replies)).toEqual({
      ok: true,
      value: {
        config: expect.objectContaining({ weight: 0.25 }),
        keys: [{ key: "weight", value: 0.5 }],
        requiresRebuild: true,
      },
    });
  });

  it("refuses a write whose read-back did not arrive, as an unknown effect", async () => {
    let configReads = 0;

    const test = harness(async (call) => {
      switch (call.capability) {
        case "settings.setRecallConfig":
          return answered({ success: true, requires_rebuild: false });

        case "settings.getRecallConfig": {
          configReads += 1;

          return { ok: false, code: "TIMEOUT", detail: "no answer" };
        }

        default:
          throw new Error(`unexpected capability ${call.capability}`);
      }
    });

    test.handle("embeddingWriteConfig", {
      scope: SCOPE,
      generation: GENERATION,
      key: "threads",
      value: 4,
    });

    await until(() => test.replies.length === 1);

    expect(configReads).toBe(1);
    expect(valueOf(test.replies)).toMatchObject({
      ok: false,
      error: { code: "readback-unconfirmed" },
    });
  });
});

describe("a malformed or refused engine answer", () => {
  it("refuses a successful read this build cannot decode instead of drawing defaults", async () => {
    const test = harness(async () => answered({ success: true, keys: [], settings: null }));

    test.handle("embeddingReadConfig", { scope: SCOPE, generation: GENERATION });

    await until(() => test.replies.length === 1);

    expect(valueOf(test.replies)).toMatchObject({
      ok: false,
      error: { code: "malformed-reply" },
    });
  });

  it("keeps the engine's refusal classification", async () => {
    const test = harness(async () =>
      answered({ success: false, error: "the engine refused to read the config" }),
    );

    test.handle("embeddingReadDevice", { scope: SCOPE, generation: GENERATION });

    await until(() => test.replies.length === 1);

    expect(valueOf(test.replies)).toMatchObject({
      ok: false,
      error: { code: "refused", message: "the engine refused to read the config" },
    });
  });
});

describe("the child's fence", () => {
  it("refuses another pair before any command leaves", async () => {
    const test = harness(async () => answered({ success: true, keys: [], settings: config() }));

    test.handle("embeddingReadConfig", {
      scope: { agentId: "agent-b", conversationId: SCOPE.conversationId },
      generation: GENERATION,
    });

    await until(() => test.replies.length === 1);

    expect(test.calls).toHaveLength(0);
    expect(valueOf(test.replies)).toMatchObject({
      ok: false,
      error: { code: "invalid-scope" },
    });
  });

  it("refuses a request stamped with another connection", async () => {
    const test = harness(async () => answered({ success: true, profiles: [] }));

    test.handle("embeddingListProfiles", { scope: SCOPE, generation: GENERATION - 1 });

    await until(() => test.replies.length === 1);

    expect(test.calls).toHaveLength(0);
    expect(valueOf(test.replies)).toMatchObject({
      ok: false,
      error: { code: "invalid-scope" },
    });
  });
});

describe("a profile verb", () => {
  it("reads the list again after a pin instead of trusting the receipt", async () => {
    let listed = 0;

    const test = harness(async (call) => {
      switch (call.capability) {
        case "settings.pinRecallProfile":
          return answered({ success: true, profiles: [profileRow({ pinned: true })] });

        case "settings.listRecallProfiles": {
          listed += 1;

          return answered({ success: true, profiles: [profileRow({ pinned: true })] });
        }

        default:
          throw new Error(`unexpected capability ${call.capability}`);
      }
    });

    test.handle("embeddingPinProfile", {
      scope: SCOPE,
      generation: GENERATION,
      index: 1,
      pinned: true,
    });

    await until(() => test.replies.length === 1);

    expect(test.calls.map(({ capability }) => capability)).toEqual([
      "settings.pinRecallProfile",
      "settings.listRecallProfiles",
    ]);
    expect(listed).toBe(1);
    expect(valueOf(test.replies)).toMatchObject({
      ok: true,
      value: [{ index: 1, spaceId: "space-mock", pinned: true }],
    });
  });
});

describe("a device test", () => {
  it("projects the measured pass onto the page's row names", async () => {
    const test = harness(async () =>
      answered({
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
      }),
    );

    test.handle("embeddingTestDevice", { scope: SCOPE, generation: GENERATION });

    await until(() => test.replies.length === 1);

    expect(valueOf(test.replies)).toEqual({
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
});

describe("an action outside the family", () => {
  it("still reaches the rest of the switch", async () => {
    const test = harness(async () =>
      answered({
        entries: [{ handle: "deepseek/deepseek-flash", label: "Flash" }],
      }),
    );

    test.handle("readModels", {});

    await until(() => test.replies.length === 1);

    expect(test.calls.map(({ capability }) => capability)).toEqual(["model.list"]);
    expect(valueOf(test.replies)).toMatchObject({ ok: true });
  });
});

describe("the space reset", () => {
  /** One reset reply, in the contract's spelling. */
  function resetReply(overrides: Record<string, unknown> = {}) {
    return answered({
      success: true,
      matched: [{ space_id: "space-a", model: "mock-embedding-v1" }],
      removed_spaces: 0,
      failed_spaces: 0,
      failed_space_ids: [],
      nothing_deleted: true,
      remaining_spaces: 1,
      current_space_exists: true,
      requires_rebuild: false,
      requires_confirmation: true,
      preview: "1 stored space would be removed.",
      ...overrides,
    });
  }

  it("sends a preview with no confirmation and no ids", async () => {
    const test = harness(async () => resetReply());

    test.handle("embeddingResetSpace", {
      scope: SCOPE,
      generation: GENERATION,
      target: "current",
    });
    await until(() => test.replies.length > 0);

    expect(test.calls).toHaveLength(1);
    expect(test.calls[0]?.capability).toBe("settings.resetRecallSpace");
    expect(test.calls[0]?.body).toEqual({ target: "current" });
    expect(valueOf(test.replies)).toEqual({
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

  it("sends exactly the ids the page captured for a confirm", async () => {
    const test = harness(async () =>
      resetReply({
        removed_spaces: 1,
        nothing_deleted: false,
        remaining_spaces: 0,
        current_space_exists: false,
        requires_rebuild: true,
      }),
    );

    test.handle("embeddingResetSpace", {
      scope: SCOPE,
      generation: GENERATION,
      target: "all",
      confirm: true,
      expectedSpaces: ["space-b", "space-a"],
    });
    await until(() => test.replies.length > 0);

    expect(test.calls[0]?.body).toEqual({
      target: "all",
      confirm: true,
      expected_spaces: ["space-b", "space-a"],
    });
  });

  it("keeps the changed-target ids in their own arm", async () => {
    const test = harness(async () =>
      resetReply({
        success: false,
        error: "embedding_space_reset_target_changed",
        matched: [],
        removed_spaces: 0,
        expected_spaces: ["space-a"],
        current_spaces: ["space-a", "space-b"],
      }),
    );

    test.handle("embeddingResetSpace", {
      scope: SCOPE,
      generation: GENERATION,
      target: "all",
      confirm: true,
      expectedSpaces: ["space-a"],
    });
    await until(() => test.replies.length > 0);

    expect(valueOf(test.replies)).toEqual({
      ok: false,
      kind: "target-changed",
      expectedSpaces: ["space-a"],
      currentSpaces: ["space-a", "space-b"],
      message:
        "the target changed between the preview and the confirm; nothing was deleted, so preview it again",
    });
  });

  it("refuses a confirm whose ids are not strings, before any command", async () => {
    const test = harness(async () => resetReply());

    test.handle("embeddingResetSpace", {
      scope: SCOPE,
      generation: GENERATION,
      target: "all",
      confirm: true,
      expectedSpaces: [7],
    });
    await until(() => test.replies.length > 0);

    expect(test.calls).toHaveLength(0);
    expect(valueOf(test.replies)).toMatchObject({ ok: false, error: { code: "invalid-request" } });
  });

  it("refuses another pair before any command", async () => {
    const test = harness(async () => resetReply());

    test.handle("embeddingResetSpace", {
      scope: { agentId: "agent-b", conversationId: "conversation-a" },
      generation: GENERATION,
      target: "all",
    });
    await until(() => test.replies.length > 0);

    expect(test.calls).toHaveLength(0);
    expect(valueOf(test.replies)).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
  });
});
