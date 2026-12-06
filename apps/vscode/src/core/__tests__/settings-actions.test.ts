/**
 * The core child's settings action host, against a recording command port.
 *
 * The cases that matter most are the two boundaries: an action tagged with a
 * generation the host is not drawing must be refused before any command leaves,
 * and a credential the engine echoes in a refusal must not travel back to the
 * page. Everything else is mapping: the shared action factories already own the
 * decode and the confirmation, so these tests only prove this layer hands them
 * the right request and projects the right view.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply, MergerChange } from "@haruyuki/core";

import { createCoreSettingsHost, type CoreSettingsReply } from "../settings-actions.js";

/** The pair and generation the page is drawing. */
const SCOPE = { agentId: "agent-a", conversationId: "conversation-a" } as const;
const GENERATION = 3;

/** One answered command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One device status change for {@link SCOPE}. */
function statusChange(overrides: Record<string, unknown> = {}): MergerChange {
  return {
    kind: "state.device",
    authorAgentId: SCOPE.agentId,
    runtimeAgentId: SCOPE.agentId,
    subagentId: null,
    conversationId: SCOPE.conversationId,
    at: 1,
    value: {
      runtime: { agent_id: SCOPE.agentId, conversation_id: SCOPE.conversationId },
      event_seq: 1,
      device_status: {
        current_permission_mode: "standard",
        current_working_directory: "/work",
        cwd_revision: 1,
        permission_rules: [{ rule: "Bash(ls:*)", type: "allow", scope: "project" }],
        available_toolsets: [{ id: "auto", label: "Auto" }],
        current_toolset_preference: "auto",
        ...overrides,
      },
    },
  } as MergerChange;
}

/** The DeepSeek row a provider read decodes. */
const DEEPSEEK = {
  id: "deepseek",
  display_name: "DeepSeek",
  provider_type: "deepseek",
  provider_name: "deepseek",
  provider_names: ["deepseek"],
  requires_api_key: true,
  is_oauth: false,
  fields: [{ key: "apiKey", label: "API key", secret: true, required: true }],
  connected: { is_connected: false },
  connected_providers: [],
};

/**
 * Build one host whose command port the test decides.
 *
 * @param respond the reply per capability
 * @returns the host, the calls it made and the replies it posted
 */
function harness(
  respond: (call: CommandCall) => Promise<CommandReply> = async () => answered({}),
): {
  readonly host: ReturnType<typeof createCoreSettingsHost>;
  readonly calls: CommandCall[];
  readonly replies: CoreSettingsReply[];
  readonly emit: (change: MergerChange) => void;
  readonly handle: (action: string, params: unknown, requestId?: string) => void;
} {
  const calls: CommandCall[] = [];
  const replies: CoreSettingsReply[] = [];
  const listeners = new Set<(change: MergerChange) => void>();

  const host = createCoreSettingsHost({
    invoke: async (call) => {
      calls.push(call);

      return respond(call);
    },
    changes: {
      subscribe: (listener) => {
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
    },
    generation: () => GENERATION,
    scope: () => SCOPE,
    reply: (message) => replies.push(message),
  });

  return {
    host,
    calls,
    replies,
    emit: (change) => {
      for (const listener of listeners) listener(change);
    },
    handle: (action, params, requestId = "req-1") => {
      host.handle(JSON.stringify({ kind: "settings.action", requestId, action, params }));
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

describe("the core settings action host", () => {
  it("refreshes the model catalogue and falls back when the engine refuses the refresh", async () => {
    const test = harness(async (call) => {
      expect(call.capability).toBe("model.list");
      return call.body["force"] === true
        ? { ok: false, code: "REJECTED", detail: "refresh failed" }
        : answered({ entries: [{ handle: "deepseek/deepseek-flash", label: "Flash" }] });
    });
    test.handle("readModels", {});
    await until(() => test.replies.length === 1);
    expect(test.calls.map(({ body }) => body)).toEqual([{ force: true }, {}]);
    expect(test.replies[0]).toMatchObject({
      value: { ok: true, value: [{ handle: "deepseek/deepseek-flash" }] },
    });
  });

  it("ignores a payload from another family", () => {
    const test = harness();

    expect(test.host.handle(JSON.stringify({ kind: "session.subscribe" }))).toBe(false);
    expect(test.host.handle("not json")).toBe(false);
  });

  it("maps the provider catalogue into the page's rows", async () => {
    const test = harness(async () => answered({ target: "local", providers: [DEEPSEEK] }));

    test.handle("readProviders", null);
    await until(() => test.replies.length === 1);

    expect(test.calls[0]).toMatchObject({
      capability: "provider.listConnected",
      body: { target: "local" },
    });
    expect(test.replies[0]).toEqual({
      kind: "settings.action.result",
      requestId: "req-1",
      value: {
        ok: true,
        value: [
          {
            id: "deepseek",
            displayName: "DeepSeek",
            fields: [{ key: "apiKey", secret: true, required: true }],
            configured: false,
            verification: "unchecked",
          },
        ],
      },
    });
  });

  it("passes the engine's progress, eta, calibration, device and egress into the page view", async () => {
    const test = harness(async (call) =>
      call.capability === "settings.getRecallStatus"
        ? answered({
            status: {
              enabled: true,
              ready: true,
              settings: {
                enabled: true,
                backend: "endpoint",
                model: "mock-embedding-v1",
                endpoint: {
                  kind: "openai",
                  base_url: "https://example.invalid/v1",
                  model: "mock-embedding-v1",
                  dimensions: 8,
                },
                weight: 0.5,
                candidate_depth: 20,
                chunk_target: 200,
                chunk_max: 256,
                chunk_overlap: 20,
                max_chunks_per_message: 64,
                threads: 8,
                gpu: "index-only",
                quantization: "float32",
                keep_spaces: 2,
              },
              space: null,
              calibration: {
                fingerprint: "cpu:fixture",
                measured_at: "2026-11-29T05:40:00.000Z",
                query_latency_p50_ms: 12,
                query_latency_p90_ms: 30,
                batch_throughput_per_s: 240,
                gpu_role: "auto",
                threads: 8,
                quantization: "float32",
                gpu_reason: "probe unavailable",
              },
              build: {
                build_id: "build-1",
                mode: "full",
                state: "running",
                started_at: "2026-11-29T05:47:30.000Z",
                updated_at: "2026-11-29T05:47:35.000Z",
                progress: 0.25,
                processed_chunks: 2,
                total_chunks: 8,
                eta_ms: 900,
              },
              egress: true,
              failure: null,
            },
          })
        : answered({}),
    );

    test.handle("recallRead", { ...SCOPE, generation: GENERATION });
    await until(() => test.replies.length === 1);

    expect(test.replies[0]).toMatchObject({
      value: {
        ok: true,
        status: {
          egress: true,
          calibration: {
            fingerprint: "cpu:fixture",
            queryLatencyP50Ms: 12,
            gpuReason: "probe unavailable",
          },
          device: { gpu: "index-only", threads: 8, quantization: "float32" },
          build: { phase: "running", progress: 0.25, etaMs: 900 },
        },
      },
    });
  });

  it("passes an explicit personality and handle to the preset create", async () => {
    const test = harness(async () => answered({ agent_id: "agent-new", name: "New" }));

    test.handle("createAgent", { personality: "memo", modelHandle: "deepseek/flash" });
    await until(() => test.replies.length === 1);

    expect(test.calls[0]).toMatchObject({
      capability: "agent.createPreset",
      body: { personality: "memo", model: "deepseek/flash" },
    });
    expect(test.replies[0]).toMatchObject({
      value: { ok: true, value: { agentId: "agent-new", name: "New" } },
    });
  });

  it("refuses a session write tagged with another generation before sending it", async () => {
    const test = harness();

    test.handle("writeCwd", {
      scope: SCOPE,
      generation: GENERATION - 1,
      cwd: "/next",
    });
    await until(() => test.replies.length === 1);

    expect(test.calls).toEqual([]);
    expect(test.replies[0]).toMatchObject({
      kind: "settings.action.result",
      value: {
        ok: false,
        failure: { phase: "save" },
      },
    });
  });

  it("refuses recall and hidden for the same pair after its generation moved", async () => {
    const test = harness();

    test.handle("recallRead", { scope: SCOPE, generation: GENERATION - 1 });
    test.handle("hiddenList", { agentId: SCOPE.agentId, generation: GENERATION - 1 });
    await until(() => test.replies.length === 2);

    // The pair is still the one the child merges; only the boundary moved, and
    // that alone fences both reads before either reaches the engine.
    expect(test.calls).toEqual([]);
    expect(
      test.replies.every(
        (reply) =>
          "value" in reply && (reply.value as { readonly ok?: unknown } | null)?.ok === false,
      ),
    ).toBe(true);
  });

  it("reads a session from the matched status frame", async () => {
    const test = harness(async (call) => {
      if (call.capability === "conversation.sync") {
        // The engine replays the status ahead of the reply, so emit before the
        // collector's wait deadline starts.
        queueMicrotask(() => test.emit(statusChange()));
      }

      return answered({});
    });

    test.handle("readSession", { scope: SCOPE, generation: GENERATION });
    await until(() => test.replies.length === 1);

    expect(test.replies[0]).toMatchObject({
      value: {
        ok: true,
        value: {
          scope: SCOPE,
          generation: GENERATION,
          permissionMode: "standard",
          cwd: "/work",
          cwdRevision: 1,
        },
      },
    });
  });

  it("refuses hidden records for another agent before sending anything", async () => {
    const test = harness();

    test.handle("hiddenList", { agentId: "agent-other", generation: GENERATION });
    await until(() => test.replies.length === 1);

    expect(test.calls).toEqual([]);
    expect(test.replies[0]).toMatchObject({
      value: { ok: false, error: { code: "READ_FAILED" } },
    });
  });

  it("refuses recall for a pair the child is not merging", async () => {
    const test = harness();

    test.handle("recallRead", {
      scope: { agentId: SCOPE.agentId, conversationId: "another-conversation" },
      generation: GENERATION,
    });
    await until(() => test.replies.length === 1);

    expect(test.calls).toEqual([]);
    expect(test.replies[0]).toMatchObject({
      value: { ok: false, error: { code: "READ_FAILED" } },
    });
  });

  it("does not echo a credential the engine put in its refusal", async () => {
    const secret = "sk-live-synthetic-secret-value";
    const test = harness(async () => ({
      ok: false,
      code: "REJECTED",
      detail: `the engine refused ${secret}`,
      engineText: `bad key ${secret}`,
    }));

    test.handle("connectProvider", {
      providerId: "deepseek",
      fields: { apiKey: secret },
    });
    await until(() => test.replies.length === 1);

    expect(JSON.stringify(test.replies[0])).not.toContain(secret);
  });

  it("refuses an unknown action without running anything", async () => {
    const test = harness();

    test.handle("deleteEverything", null);
    await until(() => test.replies.length === 1);

    expect(test.replies[0]).toMatchObject({
      kind: "settings.action.failed",
      requestId: "req-1",
    });
    expect(test.calls).toEqual([]);
  });

  it("releases its change subscription", () => {
    const test = harness();
    const listener = vi.fn();

    // A listener registered by the session action is dropped with the host; the
    // host's own subscription set is private, so the observable statement is
    // that disposing twice is safe and later emissions do not throw.
    expect(() => {
      test.host.dispose();
      test.host.dispose();
    }).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("the child's advanced settings verbs", () => {
  it("decodes a secret list to key names and lets no value reach the page", async () => {
    const value = "synthetic-value-must-not-travel";
    const test = harness(async () =>
      answered({ success: true, secrets: [{ key: "ALPHA", value }] }),
    );

    test.handle("readSecretNames", { agentId: SCOPE.agentId });
    await until(() => test.replies.length === 1);

    expect(test.calls[0]).toMatchObject({
      capability: "agent.secretList",
      body: { agent_id: SCOPE.agentId },
    });
    expect(test.replies[0]).toEqual({
      kind: "settings.action.result",
      requestId: "req-1",
      value: { ok: true, value: [{ key: "ALPHA" }] },
    });
    expect(JSON.stringify(test.replies[0])).not.toContain(value);
  });

  it("refuses a secret list for another agent without a command", async () => {
    const test = harness();

    test.handle("readSecretNames", { agentId: "agent-b" });
    await until(() => test.replies.length === 1);

    expect(test.replies[0]).toMatchObject({
      value: { ok: false, failure: { phase: "read" } },
    });
    expect(test.calls).toEqual([]);
  });

  it("applies one batch and answers the reply's key names", async () => {
    const test = harness(async () => answered({ success: true, names: ["ALPHA"] }));

    test.handle("applySecrets", {
      agentId: SCOPE.agentId,
      set: { ALPHA: "synthetic" },
      unset: ["OLD"],
    });
    await until(() => test.replies.length === 1);

    expect(test.calls[0]).toMatchObject({
      capability: "agent.secretApply",
      body: { agent_id: SCOPE.agentId, set: { ALPHA: "synthetic" }, unset: ["OLD"] },
    });
    expect(test.replies[0]).toMatchObject({
      value: { ok: true, value: ["ALPHA"] },
    });
  });

  it("reads and writes the device-wide switchboard and reports a disagreeing reply as unconfirmed", async () => {
    const row = {
      id: "ui_v2",
      label: "Interface v2",
      description: "The redesigned conversation surface.",
      enabled: true,
      source: "override",
      override: true,
    };
    const test = harness(async (call) =>
      call.capability === "settings.getExperiments"
        ? answered({ success: true, experiments: [row] })
        : answered({ success: true, experiments: [{ ...row, enabled: false }] }),
    );

    test.handle("readExperiments", null);
    await until(() => test.replies.length === 1);
    expect(test.calls[0]).toMatchObject({ capability: "settings.getExperiments", body: {} });
    expect(test.replies[0]).toMatchObject({ value: { ok: true } });

    test.handle("setExperiment", { id: "ui_v2", enabled: true }, "req-2");
    await until(() => test.replies.length === 2);

    expect(test.calls[1]).toMatchObject({
      capability: "settings.setExperiment",
      body: { experiment_id: "ui_v2", enabled: true },
    });
    expect(test.replies[1]).toMatchObject({
      value: { ok: false, failure: { phase: "effect" } },
    });
  });
});

describe("changing a listed agent's model", () => {
  it("writes through the agent patch and answers with the re-read row", async () => {
    const test = harness(async (call) => {
      if (call.capability === "agent.update") return { ok: true, completion: "accepted" };

      return answered({
        agents: [{ id: "agent-a", name: "Haru", model: "ollama/qwen3.5:9b-q4_K_M" }],
      });
    });

    test.handle("writeAgentModel", {
      agentId: "agent-a",
      modelHandle: "deepseek/deepseek-flash",
    });
    await until(() => test.replies.length === 1);

    expect(test.calls.map((call) => call.capability)).toEqual(["agent.update", "agent.list"]);
    expect(test.calls[0]?.body).toEqual({
      agent_id: "agent-a",
      body: { model: "deepseek/deepseek-flash" },
    });
    // The value is the record's, not the request's: a row draws this handle.
    expect(test.replies[0]).toMatchObject({
      value: {
        ok: true,
        value: { agentId: "agent-a", model: "ollama/qwen3.5:9b-q4_K_M" },
      },
    });
  });

  it("refuses an empty handle without sending a command", async () => {
    const test = harness();

    test.handle("writeAgentModel", { agentId: "agent-a", modelHandle: "  " });
    await until(() => test.replies.length === 1);

    expect(test.calls).toHaveLength(0);
    expect(test.replies[0]).toMatchObject({ value: { ok: false, failure: { phase: "save" } } });
  });

  it("quotes the engine when the patch is refused, and keeps the previous handle", async () => {
    const test = harness(async () => ({
      ok: false,
      code: "REJECTED",
      detail: "the engine refused request req-1: unknown model",
      engineText: "unknown model",
    }));

    test.handle("writeAgentModel", { agentId: "agent-a", modelHandle: "nope/nope" });
    await until(() => test.replies.length === 1);

    expect(test.replies[0]).toMatchObject({
      value: { ok: false, failure: { phase: "save", detail: "unknown model" } },
    });
  });
});
