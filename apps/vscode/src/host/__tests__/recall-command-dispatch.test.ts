/**
 * The panel's recall commands in the extension host.
 *
 * These cases pin what this dispatcher decides on its own:
 *
 * - the paths it carries: the four engine-backed words in both spellings the tree
 *   declares, and nothing else;
 * - the calls it composes: the shared recall action's capability, the pane's
 *   scope as the runtime scope, and the live home read at run time;
 * - the order of a write: the request first, then the status read;
 * - the reply it answers with: a receipt the input area draws, a refusal that
 *   proves nothing ran, and a lost answer that is neither.
 *
 * The status payloads are synthetic, shaped like the recorded engine replies; no
 * real session content is here.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  RECALL_COMMAND_ACTION_PATHS,
  RECALL_COMMAND_PATHS,
  createRecallCommandDispatch,
  recallCancelReceipt,
  recallCommandVerbOf,
  recallSwitchReceipt,
} from "../recall-command-dispatch.js";
import type { AgentCommandSource } from "../agent-command-owner.js";
import type { PanelCommandScope } from "../../shared/panel-command-messages.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 3;

const SCOPE: PanelCommandScope = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  origin: { homeId: HOME, connectionGeneration: String(GENERATION) },
};

const SCOPE_TEXT = `${SCOPE.agentId}/${SCOPE.conversationId}`;

/** The resolved settings a status reply carries. */
function settingsSnapshot(): Record<string, unknown> {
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
    threads: 0,
    gpu: "auto",
    quantization: "int8",
    keep_spaces: 2,
  };
}

/** A status snapshot with a built space and a finished build. */
function builtStatus(): Record<string, unknown> {
  return {
    enabled: true,
    ready: true,
    settings: settingsSnapshot(),
    space: {
      space_id: "space-mock",
      model: "mock-embedding-v1",
      dimensions: 8,
      quantization: "int8",
      coverage: 1,
      conversations: 2,
      chunks: 10,
      bytes: 4096,
      built_at: "2026-11-29T05:47:39.740Z",
    },
    calibration: null,
    build: {
      build_id: "build-1",
      mode: "incremental",
      state: "completed",
      started_at: "2026-11-29T05:47:30.000Z",
      updated_at: "2026-11-29T05:47:39.740Z",
      progress: 1,
      processed_chunks: 10,
      total_chunks: 10,
      eta_ms: null,
    },
    egress: false,
    failure: null,
  };
}

/** A successful command answer carrying `data`. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The one status answer every case starts from. */
const STATUS_REPLY = answered({ success: true, status: builtStatus() });

/** One recorded call. */
interface Sent {
  readonly home: string;
  readonly call: CommandCall;
}

/**
 * Build a dispatcher over a fake source with the answers in call order.
 *
 * @param answers the replies the child sends, one per call
 * @param connection the connection the source reports
 * @returns the dispatcher and the recorded calls
 */
function dispatchOf(
  answers: readonly CommandReply[],
  connection: { readonly home: string; readonly generation: number; readonly phase: string } = {
    home: HOME,
    generation: GENERATION,
    phase: "connected",
  },
) {
  const sent: Sent[] = [];
  const source = {
    connection: () => connection,
    invoke: (home: string, call: CommandCall): Promise<CommandReply> => {
      sent.push({ home, call });

      const answer = answers[sent.length - 1];
      if (answer === undefined) throw new Error("the dispatcher sent an unexpected request");

      return Promise.resolve(answer);
    },
  } as AgentCommandSource;

  return { dispatch: createRecallCommandDispatch({ source }), sent };
}

/** The receipt body one answered reply carries, or the failure that stopped it. */
function outputOf(reply: CommandReply): string {
  if (!reply.ok) throw new Error(`the recall command was refused: ${reply.code}`);
  if (reply.completion !== "answered") throw new Error("the reply carried no answer");

  return (reply.data as { readonly output: string }).output;
}

describe("the recall command table", () => {
  it("carries the four words in both spellings", () => {
    const { dispatch } = dispatchOf([]);

    for (const path of Object.values(RECALL_COMMAND_PATHS)) {
      expect(dispatch.handles(path), path).toBe(true);
    }

    for (const path of ["recall", "memory", "memory recall", "recall now", "recall config"]) {
      expect(dispatch.handles(path), path).toBe(false);
    }
  });

  it("names one verb per path and keeps the action table's own list", () => {
    expect(RECALL_COMMAND_ACTION_PATHS).toEqual(Object.values(RECALL_COMMAND_PATHS));
    expect(recallCommandVerbOf("recall status")).toBe("status");
    expect(recallCommandVerbOf("memory recall build")).toBe("build");
    expect(recallCommandVerbOf("recall embedding")).toBeNull();
  });
});

describe("the status command", () => {
  it("reads through the shared action and draws the engine's reading", async () => {
    const { dispatch, sent } = dispatchOf([STATUS_REPLY]);
    const reply = await dispatch.run(SCOPE, "recall status", "");

    expect((reply as { completion?: string }).completion).toBe("answered");
    expect(outputOf(reply)).toBe(
      `recall status for ${SCOPE_TEXT}\n${[
        "vector recall is on; ready for queries; backend builtin, model mock-embedding-v1",
        "index space: mock-embedding-v1, 10 chunks from 2 conversations, coverage 1, built 2026-11-29T05:47:39.740Z",
        "build: completed, 10/10 chunks",
      ].join("\n")}`,
    );

    expect(sent).toHaveLength(1);
    expect(sent[0]?.home).toBe(HOME);
    expect(sent[0]?.call.capability).toBe("settings.getRecallStatus");
    expect(sent[0]?.call.body).toEqual({});
    expect(sent[0]?.call.runtime).toEqual({
      agent_id: SCOPE.agentId,
      conversation_id: SCOPE.conversationId,
    });
  });

  it("refuses an argument list the word does not take", async () => {
    const { dispatch, sent } = dispatchOf([]);
    const reply = await dispatch.run(SCOPE, "recall status", "now");

    expect(reply).toEqual({ ok: false, code: "REJECTED", detail: "usage: /recall status" });
    expect(sent).toHaveLength(0);
  });
});

describe("a write followed by its read", () => {
  it("keeps the reader waiting for the switch receipt until the status is read", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({
        success: true,
        enabled: true,
        build_started: false,
        reason: "no model configured",
      }),
      STATUS_REPLY,
    ]);
    const reply = await dispatch.run(SCOPE, "recall on", "");

    expect(sent.map((entry) => entry.call.capability)).toEqual([
      "settings.enableRecall",
      "settings.getRecallStatus",
    ]);

    const output = outputOf(reply);
    expect(output).toContain(`recall on for ${SCOPE_TEXT}: the engine accepted the switch`);
    expect(output).toContain("no first build started: no model configured");
    // The state sentence is the read's, never the acknowledgement's.
    expect(output).toContain("vector recall is on");
  });

  it("asks for a build and reports only the phase the engine then reports", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: true, started: true, build_id: "build-2" }),
      STATUS_REPLY,
    ]);
    const reply = await dispatch.run(SCOPE, "recall build", "");

    expect(sent.map((entry) => entry.call.capability)).toEqual([
      "settings.buildRecall",
      "settings.getRecallStatus",
    ]);
    expect(sent[0]?.call.body).toEqual({ mode: "incremental" });

    const output = outputOf(reply);
    expect(output).toContain("the engine accepted the request and started a build");
    expect(output).toContain("build: completed, 10/10 chunks");
    expect(output).not.toMatch(/index(ed)?\b.*ready/iu);
  });

  it("stops a build and reads the state the request is not", async () => {
    const running = builtStatus();
    running["build"] = {
      build_id: "build-2",
      mode: "incremental",
      state: "running",
      started_at: "2026-11-29T05:47:30.000Z",
      updated_at: "2026-11-29T05:47:35.000Z",
      progress: 0.3,
      processed_chunks: 3,
      total_chunks: 10,
      eta_ms: 2_000,
    };

    const { dispatch, sent } = dispatchOf([
      answered({ success: true, cancelled: true }),
      answered({ success: true, status: running }),
    ]);
    const reply = await dispatch.run(SCOPE, "memory recall build", "--cancel");

    expect(sent.map((entry) => entry.call.capability)).toEqual([
      "settings.cancelRecall",
      "settings.getRecallStatus",
    ]);

    const output = outputOf(reply);
    expect(output).toContain("the engine accepted the cancel request");
    expect(output).toContain("the build is still running (3/10 chunks)");
  });

  it("refuses a build the engine declined, with the engine's reason", async () => {
    const { dispatch } = dispatchOf([
      answered({ success: true, started: false, reason: "another build is running" }),
    ]);

    expect(await dispatch.run(SCOPE, "recall build", "")).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "another build is running",
    });
  });

  it("takes no other argument than the cancel form", async () => {
    const { dispatch, sent } = dispatchOf([]);

    expect(await dispatch.run(SCOPE, "recall build", "--full")).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "usage: /recall build [--cancel]",
    });
    expect(sent).toHaveLength(0);
  });
});

describe("a failure the request may not have caused", () => {
  it("reports an engine rejection as a refusal and keeps its words", async () => {
    const { dispatch } = dispatchOf([
      {
        ok: false,
        code: "REJECTED",
        detail: "the engine refused request r1: the index is disabled",
        engineText: "the index is disabled",
      },
    ]);
    const reply = await dispatch.run(SCOPE, "recall off", "");

    expect(reply).toMatchObject({
      ok: false,
      code: "REJECTED",
      engineText: "the index is disabled",
    });
  });

  it("reports a timeout as unknown rather than as a refusal", async () => {
    const { dispatch } = dispatchOf([
      { ok: false, code: "TIMEOUT", detail: "the engine did not answer in 30000 ms" },
    ]);

    expect(await dispatch.run(SCOPE, "recall on", "")).toMatchObject({
      ok: false,
      code: "TIMEOUT",
    });
  });

  it("refuses a page stamped under another activation without sending", async () => {
    const { dispatch, sent } = dispatchOf([], {
      home: HOME,
      generation: GENERATION + 1,
      phase: "connected",
    });
    const reply = await dispatch.run(SCOPE, "recall status", "");

    expect(reply.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("refuses a path it does not carry", async () => {
    const { dispatch } = dispatchOf([]);

    expect(await dispatch.run(SCOPE, "agent list", "")).toEqual({
      ok: false,
      code: "COMMAND_UNKNOWN_CAPABILITY",
      detail: "this dispatcher does not carry that path",
    });
  });
});

describe("the receipt builders", () => {
  it("says which facts the engine did not report instead of inventing them", async () => {
    const empty = receiveNothing();

    const status = await empty.dispatch.run(SCOPE, "recall status", "");
    const output = outputOf(status);
    expect(output).toContain("vector recall is off; not ready for queries");
    expect(output).toContain("index space: none reported for this agent");
    expect(output).toContain("build: none reported for this agent");
  });

  it("reports a failed read after a switch instead of claiming the switch", () => {
    const receipt = recallSwitchReceipt(
      "recall on",
      null,
      null,
      {
        ok: false,
        error: {
          reason: "command-failed",
          clientCode: "TIMEOUT",
          message: "no answer",
          engineText: null,
        },
      },
      SCOPE_TEXT,
    );

    expect(receipt).toContain("the engine accepted the switch");
    expect(receipt).toContain("the status could not be read back");
    expect(receipt).not.toContain("vector recall is");
  });

  it("reports a cancel whose read found no build", () => {
    const receipt = recallCancelReceipt(
      {
        ok: true,
        value: {
          enabled: true,
          ready: true,
          backend: "builtin",
          model: "mock-embedding-v1",
          egress: false,
          calibration: null,
          device: { gpu: null, threads: null, quantization: null },
          space: null,
          build: null,
          failure: null,
        },
      },
      SCOPE_TEXT,
    );

    expect(receipt).toContain("no build is reported now");
  });
});

/** A read of an agent with nothing built, for the receipt cases. */
function receiveNothing() {
  const unbuilt = {
    ...builtStatus(),
    enabled: false,
    ready: false,
    settings: { ...settingsSnapshot(), enabled: false },
    space: null,
    build: null,
  };

  return dispatchOf([answered({ success: true, status: unbuilt })]);
}
