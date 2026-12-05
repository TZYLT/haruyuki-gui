/**
 * The recall data plane.
 *
 * These cases pin what the module exists for:
 *
 * - **the status decodes whole** - a live build exposes `enabled`, `building`,
 *   `buildId` and `progress`; a terminal or absent build does not count as
 *   live; a missing required field refuses the whole read instead of producing
 *   a half-read status;
 * - **a refusal is not a success** - `started: false` with the engine's reason
 *   is a refusal, `success: false` is a different one, and neither becomes a
 *   receipt;
 * - **a receipt is not the state** - enable and disable always re-read, and the
 *   settlement carries the re-read rather than the receipt's word; cancel
 *   always re-reads and derives its outcome from that read only;
 * - **the state machine sends nothing it refuses** - a build from a disabled
 *   index and a cancel with no live build are refused locally, zero sends;
 *   `cancelled: false` is a legal receipt and not an error;
 * - **the transport is the only exit** - every action sends one typed command
 *   through the injected transport, never a second member, and a classified
 *   timeout or disconnect passes through unchanged.
 */

import { describe, expect, it, vi } from "vitest";

import {
  RECALL_BUILD_MODES,
  RECALL_BUILD_STATES,
  RECALL_MAX_BUILD_ID_CHARS,
  decodeRecallStatus,
} from "./recall.js";
import type {
  RecallCommand,
  RecallFailure,
  RecallResult,
  RecallStatus,
  RecallTransportReply,
} from "./recall.js";
import { createRecall } from "./recall-actions.js";
import type { RecallActions, RecallBuildRequest, RecallCancelRequest } from "./recall-actions.js";
import { recallActionAvailability, recallStateOf } from "./recall-state.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** One build row in the shape the engine sends it. */
function buildOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    build_id: "build-1",
    mode: "incremental",
    state: "running",
    started_at: "2026-12-05T10:00:00.000Z",
    updated_at: "2026-12-05T10:00:05.000Z",
    progress: 0.25,
    processed_chunks: 25,
    total_chunks: 100,
    eta_ms: 12_000,
    ...overrides,
  };
}

/** One status object in the shape the engine sends it. */
function statusOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    ready: true,
    settings: {},
    space: null,
    calibration: null,
    build: null,
    egress: false,
    failure: null,
    ...overrides,
  };
}

/** One successful status reply body. */
function statusReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, status: statusOf(overrides) };
}

/** Decode one fixture status, failing loudly when the fixture itself is bad. */
function decodedStatus(overrides: Record<string, unknown> = {}): RecallStatus {
  const decoded = decodeRecallStatus(statusReply(overrides));
  if (!decoded.ok) {
    throw new Error("the fixture status did not decode");
  }
  return decoded.value;
}

/** One successful build reply body. */
function buildReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, started: true, build_id: "build-1", ...overrides };
}

/** One successful enable reply body. */
function enableReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, enabled: true, build_started: true, ...overrides };
}

/** One successful disable reply body. */
function disableReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, enabled: false, ...overrides };
}

/** One successful cancel reply body. */
function cancelReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, cancelled: true, ...overrides };
}

/** A successful transport reply. */
function replyOf(response: unknown): RecallTransportReply {
  return { ok: true, response };
}

/** A classified transport failure. */
function errorReply(
  code: "TIMEOUT" | "NOT_CONNECTED" | "AUTH_FAILED" | "SEND_FAILED",
  detail = "the test transport failed",
): RecallTransportReply {
  return { ok: false, error: { code, detail } };
}

/** The transport's call signature, so the spy is typed rather than inferred. */
type Send = (command: RecallCommand) => Promise<RecallTransportReply>;

type SendSpy = ReturnType<typeof vi.fn<Send>>;

/** Build one action whose transport answers the queued replies in order. */
function actionWith(replies: readonly RecallTransportReply[]): {
  action: RecallActions;
  send: SendSpy;
} {
  const queue = [...replies];
  const send = vi.fn<Send>(async () => {
    const next = queue.shift();
    if (next === undefined) {
      throw new Error("the test queued no further reply");
    }
    return next;
  });

  return { action: createRecall({ send }), send };
}

/** Read every command a spy was handed, in order. */
function commands(send: SendSpy): RecallCommand[] {
  return send.mock.calls.map((call) => call[0]);
}

/** Read the one command a spy was handed. */
function commandOf(send: SendSpy): RecallCommand {
  const command = commands(send)[0];
  if (command === undefined) {
    throw new Error("expected the transport to have been called");
  }
  return command;
}

/** Pull the failure out of a failed result. */
function failureOf<T>(result: RecallResult<T>): RecallFailure {
  if (result.ok) {
    throw new Error("expected the action to fail");
  }
  return result.failure;
}

/** A request value TypeScript accepts but the module must refuse. */
function asBuildRequest(value: unknown): RecallBuildRequest {
  return value as RecallBuildRequest;
}

/** A cancel request value TypeScript accepts but the module must refuse. */
function asCancelRequest(value: unknown): RecallCancelRequest {
  return value as RecallCancelRequest;
}

/* ------------------------------------------------------------------------- */
/* Decoding the status                                                       */
/* ------------------------------------------------------------------------- */

describe("decodeRecallStatus", () => {
  it("decodes enabled, readiness and a live build", () => {
    const decoded = decodeRecallStatus(statusReply({ build: buildOf() }));

    expect(decoded).toEqual({
      ok: true,
      value: {
        enabled: true,
        ready: true,
        building: true,
        build: {
          buildId: "build-1",
          mode: "incremental",
          state: "running",
          progress: 0.25,
          processedChunks: 25,
          totalChunks: 100,
          etaMs: 12_000,
          startedAt: "2026-12-05T10:00:00.000Z",
          updatedAt: "2026-12-05T10:00:05.000Z",
          error: null,
        },
        egress: false,
        failure: null,
      },
    });
  });

  it("decodes an unconfigured index as off with no build", () => {
    const decoded = decodeRecallStatus(
      statusReply({ enabled: false, ready: false, build: null, failure: "no space" }),
    );

    expect(decoded).toEqual({
      ok: true,
      value: {
        enabled: false,
        ready: false,
        building: false,
        build: null,
        egress: false,
        failure: "no space",
      },
    });
  });

  it("counts a cancelling build as live", () => {
    const status = decodedStatus({ build: buildOf({ state: "cancelling", progress: 0.5 }) });

    expect(status.building).toBe(true);
    expect(status.build?.state).toBe("cancelling");
  });

  it.each(["completed", "cancelled", "failed", "idle"] as const)(
    "does not count a %s build as live",
    (state) => {
      const status = decodedStatus({ build: buildOf({ state, progress: 1, eta_ms: null }) });

      expect(status.building).toBe(false);
      expect(status.build?.state).toBe(state);
      expect(recallStateOf(status)).toBe("idle");
    },
  );

  it("keeps a null eta and an empty build id as nulls", () => {
    const status = decodedStatus({
      build: buildOf({ build_id: "", eta_ms: null, progress: 0 }),
    });

    expect(status.build?.buildId).toBeNull();
    expect(status.build?.etaMs).toBeNull();
    expect(status.build?.progress).toBe(0);
  });

  it("refuses a reply that is not an object", () => {
    expect(failureOf(decodeRecallStatus("nope")).code).toBe("unreadable-answer");
    expect(failureOf(decodeRecallStatus(null)).code).toBe("unreadable-answer");
  });

  it("refuses a reply with no success flag", () => {
    expect(failureOf(decodeRecallStatus({ status: statusOf() })).code).toBe("unreadable-answer");
  });

  it("treats a successful reply without a status as the missing runtime port", () => {
    const failure = failureOf(decodeRecallStatus({ success: true, status: null }));

    expect(failure.code).toBe("runtime-unavailable");
    expect(failure.engineText).toBeNull();
  });

  it("keeps the engine text of a refused status read", () => {
    const failure = failureOf(
      decodeRecallStatus({ success: false, status: null, error: "not_configured" }),
    );

    expect(failure.code).toBe("runtime-unavailable");
    expect(failure.engineText).toBe("not_configured");
  });

  it("refuses a refused reply that still carries a snapshot", () => {
    const failure = failureOf(decodeRecallStatus({ success: false, status: statusOf() }));

    expect(failure.code).toBe("unreadable-answer");
  });

  it.each<[string, Record<string, unknown>]>([
    ["a missing enabled flag", { enabled: undefined }],
    ["a non-boolean ready flag", { ready: "yes" }],
    ["an unknown build state", { build: buildOf({ state: "paused" }) }],
    ["an unknown build mode", { build: buildOf({ mode: "repair" }) }],
    ["an out-of-range progress", { build: buildOf({ progress: 1.5 }) }],
    ["a negative chunk count", { build: buildOf({ processed_chunks: -1 }) }],
    ["a negative eta", { build: buildOf({ eta_ms: -5 }) }],
    ["an empty timestamp", { build: buildOf({ started_at: "" }) }],
    ["a non-string build id", { build: buildOf({ build_id: 7 }) }],
    ["a non-object build", { build: "build-1" }],
  ])("refuses %s", (_label, overrides) => {
    expect(failureOf(decodeRecallStatus(statusReply(overrides))).code).toBe("unreadable-answer");
  });

  it("exposes the contract's build vocabulary", () => {
    expect(RECALL_BUILD_MODES).toEqual(["incremental", "full"]);
    expect(RECALL_BUILD_STATES).toEqual([
      "idle",
      "running",
      "cancelling",
      "completed",
      "cancelled",
      "failed",
    ]);
    expect(RECALL_MAX_BUILD_ID_CHARS).toBe(256);
  });
});

/* ------------------------------------------------------------------------- */
/* The state machine                                                         */
/* ------------------------------------------------------------------------- */

describe("recallStateOf and recallActionAvailability", () => {
  it("reports a live build ahead of the switch", () => {
    expect(recallStateOf(decodedStatus())).toBe("idle");
    expect(recallStateOf(decodedStatus({ enabled: false }))).toBe("off");
    expect(recallStateOf(decodedStatus({ build: buildOf() }))).toBe("building");
    expect(recallStateOf(decodedStatus({ enabled: false, build: buildOf() }))).toBe("building");
  });

  it("offers enable and build on an idle index, but no cancel", () => {
    expect(recallActionAvailability(decodedStatus())).toEqual({
      enable: { allowed: false, reason: "already-enabled" },
      disable: { allowed: true, reason: null },
      build: { allowed: true, reason: null },
      cancel: { allowed: false, reason: "no-live-build" },
    });
  });

  it("offers build and cancel while a build is live", () => {
    expect(recallActionAvailability(decodedStatus({ build: buildOf() }))).toEqual({
      enable: { allowed: false, reason: "already-enabled" },
      disable: { allowed: true, reason: null },
      build: { allowed: true, reason: null },
      cancel: { allowed: true, reason: null },
    });
  });

  it("offers enable but no build on a disabled index", () => {
    expect(recallActionAvailability(decodedStatus({ enabled: false }))).toEqual({
      enable: { allowed: true, reason: null },
      disable: { allowed: false, reason: "already-disabled" },
      build: { allowed: false, reason: "index-disabled" },
      cancel: { allowed: false, reason: "no-live-build" },
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Reading the status                                                        */
/* ------------------------------------------------------------------------- */

describe("readStatus", () => {
  it("sends exactly one status command and decodes the answer", async () => {
    const { action, send } = actionWith([replyOf(statusReply({ build: buildOf() }))]);

    const result = await action.readStatus();

    expect(result.ok).toBe(true);
    expect(commands(send)).toEqual([{ capability: "settings.getRecallStatus", body: {} }]);
    if (result.ok) {
      expect(result.value.building).toBe(true);
      expect(result.value.build?.progress).toBe(0.25);
    }
  });

  it.each(["TIMEOUT", "NOT_CONNECTED", "AUTH_FAILED", "SEND_FAILED"] as const)(
    "passes the classified %s failure through unchanged",
    async (code) => {
      const { action, send } = actionWith([errorReply(code)]);

      const failure = failureOf(await action.readStatus());

      expect(failure.code).toBe(code);
      expect(commands(send)).toHaveLength(1);
    },
  );

  it("classifies a throwing sender as a transport failure", async () => {
    const send = vi.fn<Send>(async () => {
      throw new Error("socket is gone");
    });
    const action = createRecall({ send });

    const failure = failureOf(await action.readStatus());

    expect(failure.code).toBe("transport-failed");
    expect(failure.engineText).toBeNull();
  });

  it("classifies an unshaped transport reply as a transport failure", async () => {
    const send = vi.fn<Send>(async () => undefined as unknown as RecallTransportReply);
    const action = createRecall({ send });

    expect(failureOf(await action.readStatus()).code).toBe("transport-failed");
  });

  it("keeps the missing-runtime-port read distinct from an unconfigured index", async () => {
    const { action } = actionWith([
      replyOf({ success: false, status: null, error: "not_configured" }),
    ]);

    const failure = failureOf(await action.readStatus());

    expect(failure.code).toBe("runtime-unavailable");
    expect(failure.engineText).toBe("not_configured");
  });
});

/* ------------------------------------------------------------------------- */
/* Switching recall on and off                                               */
/* ------------------------------------------------------------------------- */

describe("enable and disable", () => {
  it("reads the status after enabling and reports the re-read, not the receipt", async () => {
    const reread = statusReply({
      enabled: false,
      build: buildOf({ state: "completed", progress: 1 }),
    });
    const { action, send } = actionWith([replyOf(enableReply()), replyOf(reread)]);

    const result = await action.enable();

    expect(commands(send)).toEqual([
      { capability: "settings.enableRecall", body: {} },
      { capability: "settings.getRecallStatus", body: {} },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.receipt).toEqual({
      enabled: true,
      buildStarted: true,
      reason: null,
      rereadRequired: true,
    });
    expect(result.value.reread.ok).toBe(true);
    if (result.value.reread.ok) {
      expect(result.value.reread.value.enabled).toBe(false);
      expect(result.value.reread.value.building).toBe(false);
    }
  });

  it("keeps the engine's reason when enabling did not start a first build", async () => {
    const { action } = actionWith([
      replyOf(enableReply({ build_started: false, reason: "the index space is locked" })),
      replyOf(statusReply()),
    ]);

    const result = await action.enable();

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.receipt.buildStarted).toBe(false);
      expect(result.value.receipt.reason).toBe("the index space is locked");
    }
  });

  it("reads the status after disabling and reports a null build start", async () => {
    const { action, send } = actionWith([
      replyOf(disableReply()),
      replyOf(statusReply({ enabled: false })),
    ]);

    const result = await action.disable();

    expect(commands(send)).toEqual([
      { capability: "settings.disableRecall", body: {} },
      { capability: "settings.getRecallStatus", body: {} },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.receipt.buildStarted).toBeNull();
      expect(result.value.receipt.reason).toBeNull();
      expect(result.value.reread.ok && result.value.reread.value.enabled).toBe(false);
    }
  });

  it("reports a refused switch change without re-reading", async () => {
    const { action, send } = actionWith([
      replyOf({ success: false, error: "recall is locked by policy" }),
    ]);

    const failure = failureOf(await action.enable());

    expect(failure.code).toBe("refused");
    expect(failure.engineText).toBe("recall is locked by policy");
    expect(commands(send)).toHaveLength(1);
  });

  it("refuses a receipt without the switch value and does not re-read", async () => {
    const { action, send } = actionWith([replyOf({ success: true })]);

    const failure = failureOf(await action.disable());

    expect(failure.code).toBe("unreadable-answer");
    expect(commands(send)).toHaveLength(1);
  });

  it("keeps the receipt when the re-read fails", async () => {
    const { action } = actionWith([
      replyOf(enableReply()),
      errorReply("TIMEOUT", "timeout after 10000 ms waiting for the status"),
    ]);

    const result = await action.enable();

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.receipt.enabled).toBe(true);
      expect(result.value.reread.ok).toBe(false);
      if (!result.value.reread.ok) {
        expect(result.value.reread.failure.code).toBe("TIMEOUT");
      }
    }
  });
});

/* ------------------------------------------------------------------------- */
/* Building                                                                  */
/* ------------------------------------------------------------------------- */

describe("build", () => {
  it("sends the default incremental mode and returns the receipt", async () => {
    const { action, send } = actionWith([replyOf(buildReply())]);

    const result = await action.build(decodedStatus());

    expect(commandOf(send)).toEqual({
      capability: "settings.buildRecall",
      body: { mode: "incremental" },
    });
    expect(result).toEqual({ ok: true, value: { started: true, buildId: "build-1" } });
  });

  it("states an explicit full rebuild", async () => {
    const { action, send } = actionWith([replyOf(buildReply())]);

    await action.build(decodedStatus(), { mode: "full" });

    expect(commandOf(send)).toEqual({
      capability: "settings.buildRecall",
      body: { mode: "full" },
    });
  });

  it("turns started:false and its reason into a refusal", async () => {
    const reason = "An embedding build is already running in this process.";
    const { action, send } = actionWith([replyOf(buildReply({ started: false, reason }))]);

    const failure = failureOf(await action.build(decodedStatus({ build: buildOf() })));

    expect(failure.code).toBe("refused");
    expect(failure.message).toBe(reason);
    expect(failure.engineText).toBe(reason);
    expect(commands(send)).toHaveLength(1);
  });

  it("uses its own sentence when started:false carries no reason", async () => {
    const { action } = actionWith([replyOf(buildReply({ started: false }))]);

    const failure = failureOf(await action.build(decodedStatus()));

    expect(failure.code).toBe("refused");
    expect(failure.message).toBe("the engine declined to start the recall build");
    expect(failure.engineText).toBeNull();
  });

  it("keeps the engine's error text of a failed command", async () => {
    const { action } = actionWith([replyOf({ success: false, error: "no model configured" })]);

    const failure = failureOf(await action.build(decodedStatus()));

    expect(failure.code).toBe("refused");
    expect(failure.engineText).toBe("no model configured");
  });

  it("refuses locally when the index is disabled", async () => {
    const { action, send } = actionWith([]);

    const failure = failureOf(await action.build(decodedStatus({ enabled: false })));

    expect(failure.code).toBe("state-not-ready");
    expect(failure.message).toBe("the vector index is off; enable it before starting a build");
    expect(commands(send)).toHaveLength(0);
  });

  it("refuses an unknown mode before sending", async () => {
    const { action, send } = actionWith([]);

    const failure = failureOf(
      await action.build(decodedStatus(), asBuildRequest({ mode: "repair" })),
    );

    expect(failure.code).toBe("invalid-input");
    expect(commands(send)).toHaveLength(0);
  });

  it("refuses a request that is not an object before sending", async () => {
    const { action, send } = actionWith([]);

    const failure = failureOf(await action.build(decodedStatus(), asBuildRequest("full")));

    expect(failure.code).toBe("invalid-input");
    expect(commands(send)).toHaveLength(0);
  });

  it("refuses an action without the status it is gated by", async () => {
    const { action, send } = actionWith([]);

    const failure = failureOf(await action.build(undefined as unknown as RecallStatus));

    expect(failure.code).toBe("invalid-input");
    expect(commands(send)).toHaveLength(0);
  });

  it("passes a classified disconnect through unchanged", async () => {
    const { action } = actionWith([errorReply("NOT_CONNECTED")]);

    expect(failureOf(await action.build(decodedStatus())).code).toBe("NOT_CONNECTED");
  });

  it("refuses a build answer with no started flag", async () => {
    const { action } = actionWith([replyOf({ success: true })]);

    expect(failureOf(await action.build(decodedStatus())).code).toBe("unreadable-answer");
  });

  it("refuses an over-long build id in the answer", async () => {
    const { action } = actionWith([
      replyOf(buildReply({ build_id: "x".repeat(RECALL_MAX_BUILD_ID_CHARS + 1) })),
    ]);

    expect(failureOf(await action.build(decodedStatus())).code).toBe("unreadable-answer");
  });
});

/* ------------------------------------------------------------------------- */
/* Cancelling                                                                */
/* ------------------------------------------------------------------------- */

describe("cancel", () => {
  it("re-reads the status after a cancel and derives the outcome from it", async () => {
    const { action, send } = actionWith([
      replyOf(cancelReply()),
      replyOf(statusReply({ build: buildOf({ state: "cancelled" }) })),
    ]);

    const result = await action.cancel(decodedStatus({ build: buildOf() }));

    expect(commands(send)).toEqual([
      { capability: "settings.cancelRecall", body: {} },
      { capability: "settings.getRecallStatus", body: {} },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.receipt).toEqual({ cancelled: true, rereadRequired: true });
      expect(result.value.outcome).toBe("stopped");
      expect(result.value.reread.ok).toBe(true);
      if (result.value.reread.ok) {
        expect(result.value.reread.value.building).toBe(false);
      }
    }
  });

  it("sends the build id it was given", async () => {
    const { action, send } = actionWith([
      replyOf(cancelReply()),
      replyOf(statusReply({ build: null })),
    ]);

    await action.cancel(decodedStatus({ build: buildOf() }), { buildId: "build-1" });

    expect(commandOf(send)).toEqual({
      capability: "settings.cancelRecall",
      body: { build_id: "build-1" },
    });
  });

  it.each([
    ["whitespace-only", "   "],
    ["empty", ""],
  ])("omits build_id for a %s sentinel", async (_label, buildId) => {
    const { action, send } = actionWith([
      replyOf(cancelReply()),
      replyOf(statusReply({ build: null })),
    ]);

    await action.cancel(decodedStatus({ build: buildOf() }), { buildId });

    expect(commandOf(send)).toEqual({ capability: "settings.cancelRecall", body: {} });
  });

  it("omits build_id when no id is given", async () => {
    const { action, send } = actionWith([
      replyOf(cancelReply()),
      replyOf(statusReply({ build: null })),
    ]);

    await action.cancel(decodedStatus({ build: buildOf() }));

    expect(commandOf(send)).toEqual({ capability: "settings.cancelRecall", body: {} });
  });

  it("treats cancelled:false as a receipt and reports that nothing was running", async () => {
    const { action } = actionWith([
      replyOf(cancelReply({ cancelled: false })),
      replyOf(statusReply({ build: null })),
    ]);

    const result = await action.cancel(decodedStatus({ build: buildOf() }));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.receipt.cancelled).toBe(false);
      expect(result.value.outcome).toBe("not-running");
    }
  });

  it("reports still-running when the re-read still shows a live build", async () => {
    const { action } = actionWith([
      replyOf(cancelReply()),
      replyOf(statusReply({ build: buildOf({ state: "cancelling" }) })),
    ]);

    const result = await action.cancel(decodedStatus({ build: buildOf() }));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.outcome).toBe("still-running");
    }
  });

  it("reports unknown when the re-read fails", async () => {
    const { action } = actionWith([replyOf(cancelReply()), errorReply("TIMEOUT")]);

    const result = await action.cancel(decodedStatus({ build: buildOf() }));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.outcome).toBe("unknown");
      expect(result.value.receipt.cancelled).toBe(true);
      expect(result.value.reread.ok).toBe(false);
    }
  });

  it("refuses locally with no live build to stop", async () => {
    const { action, send } = actionWith([]);

    const failure = failureOf(await action.cancel(decodedStatus()));

    expect(failure.code).toBe("state-not-ready");
    expect(commands(send)).toHaveLength(0);
  });

  it("still offers cancel when the switch is off but a build is live", async () => {
    const { action, send } = actionWith([
      replyOf(cancelReply()),
      replyOf(statusReply({ enabled: false, build: null })),
    ]);

    const result = await action.cancel(decodedStatus({ enabled: false, build: buildOf() }));

    expect(result.ok).toBe(true);
    expect(commandOf(send).capability).toBe("settings.cancelRecall");
  });

  it.each<[string, RecallCancelRequest]>([
    ["a non-string id", asCancelRequest({ buildId: 42 })],
    ["an over-long id", asCancelRequest({ buildId: "x".repeat(RECALL_MAX_BUILD_ID_CHARS + 1) })],
    ["an id with a control character", asCancelRequest({ buildId: "build\u0001" })],
  ])("refuses %s before sending", async (_label, request) => {
    const { action, send } = actionWith([]);

    const failure = failureOf(await action.cancel(decodedStatus({ build: buildOf() }), request));

    expect(failure.code).toBe("invalid-input");
    expect(commands(send)).toHaveLength(0);
  });

  it("reports a refused cancel without re-reading", async () => {
    const { action, send } = actionWith([
      replyOf({ success: false, error: "the cancel request was refused" }),
    ]);

    const failure = failureOf(await action.cancel(decodedStatus({ build: buildOf() })));

    expect(failure.code).toBe("refused");
    expect(failure.engineText).toBe("the cancel request was refused");
    expect(commands(send)).toHaveLength(1);
  });

  it("refuses a cancel answer without the cancelled flag and does not re-read", async () => {
    const { action, send } = actionWith([replyOf({ success: true })]);

    const failure = failureOf(await action.cancel(decodedStatus({ build: buildOf() })));

    expect(failure.code).toBe("unreadable-answer");
    expect(commands(send)).toHaveLength(1);
  });
});
