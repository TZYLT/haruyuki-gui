/**
 * The shared recall index actions.
 *
 * The rules these cases pin, one group each:
 *
 * - **Explicit scope.** Every request carries both ids (the engine drops a
 *   scoped frame without one), and another agent's scope is refused unsent.
 * - **An unbuilt index is not a failed read.** A successful reply whose space is
 *   `null` decodes as a value; no status at all is `runtime-unavailable`, never
 *   "the user has not configured recall".
 * - **State and counts are not a success verdict.** A `completed` build with
 *   zero chunks keeps `none-processed` evidence and `perUnitFailures: "not-reported"`.
 * - **A receipt is not an outcome.** Enable, disable, build and cancel answers
 *   keep only what the request said and every one asks for `rereadRequired`.
 *
 * The fixtures are synthetic: an agent id, one conversation id and a status
 * snapshot shaped like the isolated engine run. No real session content is here.
 */

import type { CapabilityOutput } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import type { CapabilityName } from "./capability-names.js";
import { replyWireOf } from "./capability-names.js";
import type { EngineClientErrorCode } from "./errors.js";
import { createFrameReader } from "./frame-reader.js";
import type { CommandRequest, CommandResult } from "./types.js";
import {
  RECALL_NO_RUNTIME_PORT,
  RECALL_SCOPE_ID_MAX_LENGTH,
  createRecallSettingsActions,
  recallCountEvidenceOf,
} from "./recall-settings.js";
import type {
  RecallCommandPort,
  RecallScope,
  RecallSettingsFailure,
  RecallSettingsResult,
} from "./recall-settings.js";

/* ------------------------------------------------------------------------- */
/* Synthetic fixtures                                                        */
/* ------------------------------------------------------------------------- */

/** The scope every case uses unless it is testing scope validation. */
const SCOPE: RecallScope = { agentId: "agent-a", conversationId: "conversation-1" };

type StatusReply = CapabilityOutput<"settings.getRecallStatus">;
type StatusSnapshot = NonNullable<StatusReply["status"]>;
type BuildReply = CapabilityOutput<"settings.buildRecall">;
type CancelReply = CapabilityOutput<"settings.cancelRecall">;
type EnableReply = CapabilityOutput<"settings.enableRecall">;
type DisableReply = CapabilityOutput<"settings.disableRecall">;

/** A finished space, as the isolated engine run reported it. */
const FINISHED_SPACE: NonNullable<StatusSnapshot["space"]> = {
  space_id: "space-mock",
  model: "mock-embedding-v1",
  dimensions: 8,
  quantization: "int8",
  coverage: 1,
  conversations: 2,
  chunks: 10,
  bytes: 4096,
  built_at: "2026-11-29T05:47:39.740Z",
};

/** A completed build over the same space. */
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
    space: FINISHED_SPACE,
    calibration: null,
    build: FINISHED_BUILD,
    egress: false,
    failure: null,
  };
}

/** A successful status snapshot for an agent with no space yet. */
function unbuiltStatus(): StatusSnapshot {
  return {
    enabled: false,
    ready: false,
    settings: { ...settingsSnapshot(), enabled: false },
    space: null,
    calibration: null,
    build: null,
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
  readonly sent: CommandRequest[];
  /** Queue the next answer. */
  reply(result: CommandResult): void;
}

/** Build a recording port bound to one agent. */
function createHarness(agentId: string = SCOPE.agentId): PortHarness {
  const sent: CommandRequest[] = [];
  let next: CommandResult = { ok: true, data: {}, raw: {} };
  const port: RecallCommandPort = {
    agentId,
    send(request) {
      sent.push(request);
      return Promise.resolve(next);
    },
  };
  return {
    port,
    sent,
    reply(result) {
      next = result;
    },
  };
}

/** A successful command answer carrying `data`. */
function okReply(data: unknown): CommandResult {
  return { ok: true, data, raw: { type: "fixture", data } };
}

/** A failed command answer, as the channel classifies it. */
function failedReply(code: EngineClientErrorCode, detail: string): CommandResult {
  return { ok: false, error: { code, detail } };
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
/* Public surface                                                            */
/* ------------------------------------------------------------------------- */

describe("the client's public surface", () => {
  it("exports the recall action factory under its own name", async () => {
    const client = await import("./index.js");

    expect(client.createRecallSettingsActions).toBe(createRecallSettingsActions);
    expect(typeof client.createProviderSettingsActions).toBe("function");
    expect(client.CLIENT_MODULE_NAME).toBe("@haruyuki/core/engine/client");
  });
});

/* ------------------------------------------------------------------------- */
/* Scope, validation and binding                                             */
/* ------------------------------------------------------------------------- */

describe("scope validation and explicit binding", () => {
  it("refuses an empty agent id without sending anything", async () => {
    const harness = createHarness();
    const actions = createRecallSettingsActions(harness.port);

    const result = await actions.readStatus({ agentId: "   ", conversationId: "conversation-1" });

    expect(expectError(result).reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses an empty conversation id, because the engine drops an unscoped frame", async () => {
    const harness = createHarness();
    const actions = createRecallSettingsActions(harness.port);

    const result = await actions.readStatus({ agentId: "agent-a", conversationId: "" });

    expect(expectError(result).reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses an id longer than the bound", async () => {
    const harness = createHarness();
    const actions = createRecallSettingsActions(harness.port);

    const result = await actions.readStatus({
      agentId: "a".repeat(RECALL_SCOPE_ID_MAX_LENGTH + 1),
      conversationId: "conversation-1",
    });

    expect(expectError(result).reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses an id carrying a control character", async () => {
    const harness = createHarness();
    const actions = createRecallSettingsActions(harness.port);

    const result = await actions.readStatus({
      agentId: "agent-a",
      conversationId: "conversation\u0000-1",
    });

    expect(expectError(result).reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses a scope naming another agent than the channel is bound to", async () => {
    const harness = createHarness("agent-a");
    const actions = createRecallSettingsActions(harness.port);

    const result = await actions.readStatus({
      agentId: "agent-b",
      conversationId: "conversation-1",
    });

    expect(expectError(result).reason).toBe("scope-mismatch");
    expect(harness.sent).toHaveLength(0);
  });

  it("trims both ids and sends them as the request runtime", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: true, status: builtStatus() }));
    const actions = createRecallSettingsActions(harness.port);

    await actions.readStatus({ agentId: "  agent-a  ", conversationId: "  conversation-1  " });

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]?.runtime).toEqual({
      agent_id: "agent-a",
      conversation_id: "conversation-1",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Status read                                                               */
/* ------------------------------------------------------------------------- */

describe("readStatus", () => {
  it("sends settings.getRecallStatus with an empty body and decodes the snapshot", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: true, status: builtStatus() }));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.readStatus(SCOPE));

    expect(harness.sent[0]?.capability).toBe("settings.getRecallStatus");
    expect(harness.sent[0]?.body).toEqual({});
    expect(value.enabled).toBe(true);
    expect(value.ready).toBe(true);
    expect(value.backend).toBe("endpoint");
    expect(value.model).toBe("mock-embedding-v1");
    expect(value.egress).toBe(false);
    expect(value.failure).toBeNull();
    expect(value.space).toEqual({
      spaceId: "space-mock",
      model: "mock-embedding-v1",
      dimensions: 8,
      quantization: "int8",
      coverage: 1,
      conversations: 2,
      chunks: 10,
      bytes: 4096,
      builtAt: "2026-11-29T05:47:39.740Z",
      memoryFiles: null,
    });
    expect(value.build?.counts).toBe("all-counted");
    expect(value.build?.perUnitFailures).toBe("not-reported");
  });

  it("treats a successful read with no space as a value, not as a failure", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: true, status: unbuiltStatus() }));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.readStatus(SCOPE));

    expect(value.enabled).toBe(false);
    expect(value.ready).toBe(false);
    expect(value.space).toBeNull();
    expect(value.build).toBeNull();
  });

  it("reports a reply with no status as runtime-unavailable, not as an unconfigured user", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: false, status: null, error: RECALL_NO_RUNTIME_PORT }));
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(await actions.readStatus(SCOPE));

    expect(failure.reason).toBe("runtime-unavailable");
    expect(failure.engineText).toBe(RECALL_NO_RUNTIME_PORT);
    expect(failure.message).toContain("not an unconfigured user");
  });

  it("refuses success without a status object as malformed", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: true, status: null }));
    const actions = createRecallSettingsActions(harness.port);

    expect(expectError(await actions.readStatus(SCOPE)).reason).toBe("malformed-reply");
  });

  it("refuses a failed reply that still carries a status object", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: false, status: builtStatus(), error: "boom" }));
    const actions = createRecallSettingsActions(harness.port);

    expect(expectError(await actions.readStatus(SCOPE)).reason).toBe("malformed-reply");
  });

  it("refuses a status whose enabled flag is not a boolean", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: true, status: { ...builtStatus(), enabled: "yes" } }));
    const actions = createRecallSettingsActions(harness.port);

    expect(expectError(await actions.readStatus(SCOPE)).reason).toBe("malformed-reply");
  });

  it("keeps a completed build with zero chunks as completed with none-processed evidence", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({
        success: true,
        status: {
          ...builtStatus(),
          space: null,
          build: {
            ...FINISHED_BUILD,
            progress: 0,
            processed_chunks: 0,
            total_chunks: 10,
          },
        },
      }),
    );
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.readStatus(SCOPE));

    expect(value.build?.state).toBe("completed");
    expect(value.build?.counts).toBe("none-processed");
    expect(value.build?.perUnitFailures).toBe("not-reported");
    expect(value.space).toBeNull();
  });

  it("marks a snapshot whose processed count exceeds its total as over-counted", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({
        success: true,
        status: {
          ...builtStatus(),
          build: { ...FINISHED_BUILD, processed_chunks: 12, total_chunks: 10 },
        },
      }),
    );
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.readStatus(SCOPE));

    expect(value.build?.counts).toBe("over-counted");
  });

  it("refuses a negative chunk count as malformed instead of drawing it", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({
        success: true,
        status: {
          ...builtStatus(),
          build: { ...FINISHED_BUILD, processed_chunks: -1 },
        },
      }),
    );
    const actions = createRecallSettingsActions(harness.port);

    expect(expectError(await actions.readStatus(SCOPE)).reason).toBe("malformed-reply");
  });

  it("refuses a progress value outside 0..1", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({
        success: true,
        status: { ...builtStatus(), build: { ...FINISHED_BUILD, progress: 1.5 } },
      }),
    );
    const actions = createRecallSettingsActions(harness.port);

    expect(expectError(await actions.readStatus(SCOPE)).reason).toBe("malformed-reply");
  });

  it("refuses an unknown build state instead of guessing a phase", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({
        success: true,
        status: { ...builtStatus(), build: { ...FINISHED_BUILD, state: "exploded" } },
      }),
    );
    const actions = createRecallSettingsActions(harness.port);

    expect(expectError(await actions.readStatus(SCOPE)).reason).toBe("malformed-reply");
  });

  it("classifies a channel refusal with its client code", async () => {
    const harness = createHarness();
    harness.reply(failedReply("TIMEOUT", "timeout after 10000 ms waiting for the status"));
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(await actions.readStatus(SCOPE));

    expect(failure.reason).toBe("command-failed");
    expect(failure.clientCode).toBe("TIMEOUT");
  });

  it("keeps a throwing port contained", async () => {
    const port: RecallCommandPort = {
      agentId: SCOPE.agentId,
      send() {
        return Promise.reject(new Error("adapter bug"));
      },
    };
    const actions = createRecallSettingsActions(port);

    const failure = expectError(await actions.readStatus(SCOPE));

    expect(failure.reason).toBe("command-failed");
    expect(failure.message).not.toContain("adapter bug");
  });
});

/* ------------------------------------------------------------------------- */
/* Enable and disable                                                        */
/* ------------------------------------------------------------------------- */

describe("setEnabled", () => {
  it("enables through settings.enableRecall and keeps the first-build fact", async () => {
    const harness = createHarness();
    const reply: EnableReply = { success: true, enabled: true, build_started: true };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.setEnabled(SCOPE, true));

    expect(harness.sent[0]?.capability).toBe("settings.enableRecall");
    expect(harness.sent[0]?.body).toEqual({});
    expect(value.enabled).toBe(true);
    expect(value.buildStarted).toBe(true);
    expect(value.reason).toBeNull();
    expect(value.rereadRequired).toBe(true);
  });

  it("refuses a non-boolean switch value before sending", async () => {
    const harness = createHarness();
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(await actions.setEnabled(SCOPE, "false" as unknown as boolean));

    expect(failure.reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("preserves the engine's reason when enabling declined the first build", async () => {
    const harness = createHarness();
    const reply: EnableReply = {
      success: true,
      enabled: true,
      build_started: false,
      reason: "Built-in embedding is not ready: missing model and runtime.",
    };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.setEnabled(SCOPE, true));

    expect(value.buildStarted).toBe(false);
    expect(value.reason).toBe("Built-in embedding is not ready: missing model and runtime.");
  });

  it("disables through settings.disableRecall and reports no first-build fact", async () => {
    const harness = createHarness();
    const reply: DisableReply = { success: true, enabled: false };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.setEnabled(SCOPE, false));

    expect(harness.sent[0]?.capability).toBe("settings.disableRecall");
    expect(value.enabled).toBe(false);
    expect(value.buildStarted).toBeNull();
    expect(value.reason).toBeNull();
    expect(value.rereadRequired).toBe(true);
  });

  it("reports a missing runtime port as runtime-unavailable", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: false, enabled: false, error: RECALL_NO_RUNTIME_PORT }));
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(await actions.setEnabled(SCOPE, true));

    expect(failure.reason).toBe("runtime-unavailable");
    expect(failure.engineText).toBe(RECALL_NO_RUNTIME_PORT);
  });

  it("reports another engine refusal with the engine's own sentence", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({ success: false, enabled: true, error: "the settings store is read-only" }),
    );
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(await actions.setEnabled(SCOPE, false));

    expect(failure.reason).toBe("refused");
    expect(failure.message).toBe("the settings store is read-only");
  });

  it("refuses an enable reply without its build-started fact", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: true, enabled: true }));
    const actions = createRecallSettingsActions(harness.port);

    expect(expectError(await actions.setEnabled(SCOPE, true)).reason).toBe("malformed-reply");
  });
});

/* ------------------------------------------------------------------------- */
/* Build                                                                     */
/* ------------------------------------------------------------------------- */

describe("build", () => {
  it("asks for an incremental build by default", async () => {
    const harness = createHarness();
    const reply: BuildReply = { success: true, started: true, build_id: "build-1" };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.build(SCOPE));

    expect(harness.sent[0]?.capability).toBe("settings.buildRecall");
    expect(harness.sent[0]?.body).toEqual({ mode: "incremental" });
    expect(value.started).toBe(true);
    expect(value.buildId).toBe("build-1");
    expect(value.rereadRequired).toBe(true);
  });

  it("asks for a full rebuild when requested", async () => {
    const harness = createHarness();
    const reply: BuildReply = { success: true, started: true, build_id: "build-2" };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    await actions.build(SCOPE, { full: true });

    expect(harness.sent[0]?.body).toEqual({ mode: "full" });
  });

  it("keeps a declined launch as an accepted request with the engine's reason", async () => {
    const harness = createHarness();
    const reply: BuildReply = {
      success: true,
      started: false,
      reason: "An embedding build is already running in this process.",
    };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.build(SCOPE));

    expect(value.started).toBe(false);
    expect(value.buildId).toBeNull();
    expect(value.reason).toBe("An embedding build is already running in this process.");
  });

  it("normalises an empty build id to null", async () => {
    const harness = createHarness();
    const reply: BuildReply = { success: true, started: true, build_id: "" };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.build(SCOPE));

    expect(value.buildId).toBeNull();
  });

  it("refuses an engine refusal instead of drawing it as started", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({ success: false, started: false, error: "lock is held by another process" }),
    );
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(await actions.build(SCOPE));

    expect(failure.reason).toBe("refused");
    expect(failure.message).toBe("lock is held by another process");
  });

  it("refuses a build reply without its started fact", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: true }));
    const actions = createRecallSettingsActions(harness.port);

    expect(expectError(await actions.build(SCOPE)).reason).toBe("malformed-reply");
  });
});

/* ------------------------------------------------------------------------- */
/* Cancel                                                                    */
/* ------------------------------------------------------------------------- */

describe("cancel", () => {
  it("omits the build id when none was given", async () => {
    const harness = createHarness();
    const reply: CancelReply = { success: true, cancelled: true };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.cancel(SCOPE));

    expect(harness.sent[0]?.capability).toBe("settings.cancelRecall");
    expect(harness.sent[0]?.body).toEqual({});
    expect(value.cancelled).toBe(true);
    expect(value.rereadRequired).toBe(true);
  });

  it("sends an explicit build id so the request cannot match another build", async () => {
    const harness = createHarness();
    const reply: CancelReply = { success: true, cancelled: true };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    await actions.cancel(SCOPE, { buildId: "build-1" });

    expect(harness.sent[0]?.body).toEqual({ build_id: "build-1" });
  });

  it("keeps a refused cancel as a receipt, because the re-read decides", async () => {
    const harness = createHarness();
    const reply: CancelReply = { success: true, cancelled: false };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.cancel(SCOPE));

    expect(value.cancelled).toBe(false);
    expect(value.rereadRequired).toBe(true);
  });

  it("treats an empty build id as the engine's no-id sentinel and sends no id", async () => {
    const harness = createHarness();
    const reply: CancelReply = { success: true, cancelled: true };
    harness.reply(okReply(reply));
    const actions = createRecallSettingsActions(harness.port);

    await actions.cancel(SCOPE, { buildId: "   " });

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]?.body).toEqual({});
  });

  it("refuses a build id over the bound before sending", async () => {
    const harness = createHarness();
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(
      await actions.cancel(SCOPE, { buildId: "b".repeat(RECALL_SCOPE_ID_MAX_LENGTH + 1) }),
    );

    expect(failure.reason).toBe("invalid-input");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses a cancel reply without its cancelled fact", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: true }));
    const actions = createRecallSettingsActions(harness.port);

    expect(expectError(await actions.cancel(SCOPE)).reason).toBe("malformed-reply");
  });
});

/* ------------------------------------------------------------------------- */
/* Capability coverage                                                       */
/* ------------------------------------------------------------------------- */

describe("capability coverage", () => {
  it("covers all five registered recall capabilities", async () => {
    const harness = createHarness();
    const actions = createRecallSettingsActions(harness.port);

    harness.reply(okReply({ success: true, status: unbuiltStatus() }));
    await actions.readStatus(SCOPE);
    harness.reply(
      okReply({ success: true, enabled: true, build_started: false } satisfies EnableReply),
    );
    await actions.setEnabled(SCOPE, true);
    harness.reply(okReply({ success: true, enabled: false } satisfies DisableReply));
    await actions.setEnabled(SCOPE, false);
    harness.reply(
      okReply({ success: true, started: true, build_id: "build-1" } satisfies BuildReply),
    );
    await actions.build(SCOPE);
    harness.reply(okReply({ success: true, cancelled: true } satisfies CancelReply));
    await actions.cancel(SCOPE);

    expect(harness.sent.map((request) => request.capability).sort()).toEqual([
      "settings.buildRecall",
      "settings.cancelRecall",
      "settings.disableRecall",
      "settings.enableRecall",
      "settings.getRecallStatus",
    ]);
    for (const request of harness.sent) {
      expect(request.runtime).toEqual({
        agent_id: SCOPE.agentId,
        conversation_id: SCOPE.conversationId,
      });
    }
  });
});

/* ------------------------------------------------------------------------- */
/* The production frame contract                                             */
/* ------------------------------------------------------------------------- */

const reader = createFrameReader();

/** The status snapshot the pinned engine answered an isolated empty home with. */
function probeStatus(): StatusSnapshot {
  return {
    enabled: false,
    ready: false,
    settings: {
      enabled: false,
      backend: "builtin",
      model: "bge-small-zh-v1.5",
      endpoint: null,
      weight: 0.5,
      candidate_depth: 50,
      chunk_target: 200,
      chunk_max: 256,
      chunk_overlap: 32,
      max_chunks_per_message: 1024,
      threads: 0,
      gpu: "auto",
      quantization: "float32",
      keep_spaces: 2,
    },
    space: null,
    calibration: null,
    build: null,
    egress: false,
    failure: null,
  };
}

/**
 * Build a reply the way the engine writes one: the verdict sits on the frame
 * beside the payload.
 *
 * The frame type is assembled from the capability table, never spelled here, so
 * this file stays inside the client's no-wire-literal rule.
 */
function wireReply(capability: CapabilityName, payload: Record<string, unknown>): unknown {
  const frameType = replyWireOf(capability);
  if (frameType === undefined) {
    throw new Error(`${capability} has no reply frame`);
  }
  return { type: frameType, request_id: "wire-request-1", success: true, ...payload };
}

/** A port that hands a frame through the production reader, as the channel does. */
interface WireHarness {
  readonly port: RecallCommandPort;
  /** Queue the next reply frame. */
  replyFrame(frame: unknown): void;
}

/**
 * A port standing in for the channel, not for the engine.
 *
 * It runs each frame through {@link createFrameReader} exactly as the real send
 * path does: the reader consumes the correlation id, the type and the verdict,
 * and settles the command with whatever payload remains. Decoding the whole
 * engine output instead would hide the very mismatch these cases pin.
 */
function createWireHarness(): WireHarness {
  let next: unknown;
  return {
    port: {
      agentId: SCOPE.agentId,
      send() {
        const decoded = reader.responseOf(next);
        if (decoded === undefined) {
          throw new Error("the fixture frame is not a reply");
        }
        if (decoded.ok) {
          return Promise.resolve({ ok: true as const, data: decoded.data, raw: next });
        }
        return Promise.resolve({ ok: false as const, error: decoded.error });
      },
    },
    replyFrame(frame) {
      next = frame;
    },
  };
}

describe("replies as the production frame reader delivers them", () => {
  it("decodes an unconfigured status frame whose success flag the reader consumed", async () => {
    // Red when: readStatus requires `success` inside the payload. The reader
    // strips it by contract, so every real read became "could not be read
    // (status)" while a synthetic port that echoed the whole output passed.
    const harness = createWireHarness();
    harness.replyFrame(wireReply("settings.getRecallStatus", { status: probeStatus() }));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.readStatus(SCOPE));

    expect(value.enabled).toBe(false);
    expect(value.ready).toBe(false);
    expect(value.backend).toBe("builtin");
    expect(value.model).toBe("bge-small-zh-v1.5");
    expect(value.egress).toBe(false);
    expect(value.failure).toBeNull();
    expect(value.space).toBeNull();
  });

  it("decodes a disable receipt whose frame carried only the switch", async () => {
    // Red when: the mutation decoder treats the stripped verdict as a refusal.
    // The measured reply is {success, enabled}; the payload is {enabled}.
    const harness = createWireHarness();
    harness.replyFrame(wireReply("settings.disableRecall", { enabled: false }));
    const actions = createRecallSettingsActions(harness.port);

    const value = expectOk(await actions.setEnabled(SCOPE, false));

    expect(value.enabled).toBe(false);
    expect(value.buildStarted).toBeNull();
    expect(value.rereadRequired).toBe(true);
  });

  it("decodes every mutation receipt through the reader", async () => {
    const harness = createWireHarness();
    const actions = createRecallSettingsActions(harness.port);

    harness.replyFrame(wireReply("settings.enableRecall", { enabled: true, build_started: true }));
    expect(expectOk(await actions.setEnabled(SCOPE, true)).buildStarted).toBe(true);

    harness.replyFrame(wireReply("settings.buildRecall", { started: true, build_id: "build-1" }));
    expect(expectOk(await actions.build(SCOPE)).buildId).toBe("build-1");

    harness.replyFrame(wireReply("settings.cancelRecall", { cancelled: true }));
    expect(expectOk(await actions.cancel(SCOPE)).cancelled).toBe(true);
  });

  it("classifies the engine's exact no-port token as runtime-unavailable", async () => {
    // The engine writes a refusal as success:false plus its typed error token;
    // the channel wraps that token into one sentence. Only an exact match of
    // the whole text may be promoted, so this is the production path for a
    // listener with no runtime port.
    const harness = createWireHarness();
    harness.replyFrame({
      type: replyWireOf("settings.getRecallStatus"),
      request_id: "req-7-status",
      success: false,
      error: RECALL_NO_RUNTIME_PORT,
    });
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(await actions.readStatus(SCOPE));

    expect(failure.reason).toBe("runtime-unavailable");
    expect(failure.clientCode).toBe("REJECTED");
    expect(failure.engineText).toBe(RECALL_NO_RUNTIME_PORT);
    expect(failure.message).toContain("not an unconfigured user");
  });

  it("classifies the same token on a mutation with the command wording", async () => {
    const harness = createWireHarness();
    harness.replyFrame({
      type: replyWireOf("settings.buildRecall"),
      request_id: "req-8-build",
      success: false,
      error: RECALL_NO_RUNTIME_PORT,
    });
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(await actions.build(SCOPE));

    expect(failure.reason).toBe("runtime-unavailable");
    expect(failure.message).toContain("failed command");
  });

  it("keeps a token that merely contains the no-port word generic", async () => {
    // Red when: the sentence is matched by substring. `not_configured_extra`
    // is the engine naming a different fact, so it stays a generic failure.
    const harness = createWireHarness();
    harness.replyFrame({
      type: replyWireOf("settings.getRecallStatus"),
      request_id: "req-9-near",
      success: false,
      error: `${RECALL_NO_RUNTIME_PORT}_extra`,
    });
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(await actions.readStatus(SCOPE));

    expect(failure.reason).toBe("command-failed");
    expect(failure.clientCode).toBe("REJECTED");
  });

  it("classifies a refused frame as a failed command, not as a receipt", async () => {
    // The reader settles a success:false frame before any decoder runs; the
    // decoder must not turn that failure into an accepted acknowledgement.
    const harness = createWireHarness();
    harness.replyFrame({
      type: replyWireOf("settings.enableRecall"),
      request_id: "wire-request-2",
      success: false,
      error: "the settings store is read-only",
    });
    const actions = createRecallSettingsActions(harness.port);

    const failure = expectError(await actions.setEnabled(SCOPE, true));

    expect(failure.reason).toBe("command-failed");
    expect(failure.clientCode).toBe("REJECTED");
    expect(failure.message).toContain("the settings store is read-only");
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
