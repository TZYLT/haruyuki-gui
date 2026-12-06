/**
 * The workflow execution read: the request it builds, and the reply it accepts.
 *
 * Every test drives fake ports rather than a socket: the module's contract is
 * "one request in, one reading-or-failure out", and a fake port is the only
 * place the two halves can be observed together without an engine.
 */

import { describe, expect, it } from "vitest";

import { replyWireOf } from "./capability-names.js";
import { createFrameReader } from "./frame-reader.js";
import type { CommandRequest, CommandResult } from "./types.js";
import {
  createWorkflowExecutionsReader,
  decodeWorkflowExecutionsReply,
  describeWorkflowExecutionsEmpty,
  workflowRetentionSentence,
  WORKFLOW_EXECUTIONS_MAX_RUNS,
  type WorkflowExecutionsScope,
} from "./workflow-executions.js";

/** The pair every test reads for. */
const SCOPE: WorkflowExecutionsScope = {
  agentId: "agent-a",
  conversationId: "conversation-c",
};

/** One wire agent, as the engine sends it. */
function wireAgent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    call_index: 0,
    label: "reviewer",
    phase: "review",
    status: "done",
    detail: "reviewed two files",
    duration_ms: 1500,
    total_tokens: 640,
    ...overrides,
  };
}

/** One wire phase. */
function wirePhase(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "review", agents: [wireAgent()], ...overrides };
}

/** One wire run, as the engine sends it. */
function wireRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    task_id: "task-1",
    name: "review the change",
    description: "three reviewers over one diff",
    status: "running",
    started_at_ms: 1_700_000_000_000,
    finished_at_ms: null,
    duration_ms: 4200,
    agents_total: 3,
    agents_done: 1,
    agents_failed: 0,
    agents_running: 2,
    total_tokens: 1200,
    execution_dir: "C:/engine/workflow/task-1",
    output_file: "C:/engine/workflow/task-1/output.log",
    error: null,
    phases: [wirePhase()],
    logs: ["started", "reviewer launched"],
    ...overrides,
  };
}

/** One successful reply carrying the runs given. */
function wireReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, runs: [wireRun()], retention_ms: 300_000, ...overrides };
}

/** A reader over a port that answers one fixed payload and records the request. */
function readerAnswering(payload: unknown): {
  readonly read: ReturnType<typeof createWorkflowExecutionsReader>["read"];
  readonly requests: CommandRequest[];
} {
  const requests: CommandRequest[] = [];
  const reader = createWorkflowExecutionsReader({
    send: async (request) => {
      requests.push(request);
      return { ok: true, data: payload, raw: payload };
    },
  });

  return { read: reader.read, requests };
}

/**
 * A reader whose port runs each answer through the production frame reader.
 *
 * This is the seam the shells actually have: the channel's reader settles the
 * verdict and hands the decoder the frame minus its envelope members. Driving
 * only `readerAnswering` would hide the difference between "the engine's whole
 * frame" and "the payload a decoder really receives", which is the difference
 * the case at the end of this file pins.
 */
function readerThroughFrameReader(
  frame: unknown,
): ReturnType<typeof createWorkflowExecutionsReader>["read"] {
  const reader = createFrameReader();
  const port = createWorkflowExecutionsReader({
    send: async () => {
      const decoded = reader.responseOf(frame);

      if (decoded === undefined) {
        throw new Error("the fixture frame is not a reply");
      }

      return decoded.ok
        ? { ok: true as const, data: decoded.data, raw: frame }
        : { ok: false as const, error: decoded.error };
    },
  });

  return port.read;
}

/**
 * One reply frame the way the engine writes one: the verdict sits on the frame
 * beside the payload, and the frame's type comes from the capability table
 * rather than being spelled here.
 */
function wireFrame(payload: Record<string, unknown>): unknown {
  const frameType = replyWireOf("workflow.executionsList");

  if (frameType === undefined) {
    throw new Error("the workflow run list has no reply frame");
  }

  return { type: frameType, request_id: "wire-request-1", success: true, ...payload };
}

describe("the workflow execution read request", () => {
  it("sends the confirmed pair as the runtime scope, with no body fields", async () => {
    const { read, requests } = readerAnswering(wireReply());
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(true);
    expect(requests).toHaveLength(1);

    const request = requests[0];

    expect(request?.capability).toBe("workflow.executionsList");
    expect(request?.runtime).toEqual({
      agent_id: "agent-a",
      conversation_id: "conversation-c",
    });
    expect(request?.body).toEqual({});
    // The family's ceiling is attached by the sender, not inherited from the
    // channel default: a read that waited forever would pin an in-flight entry.
    expect(typeof request?.timeoutMs).toBe("number");
  });

  it("refuses a read that names no usable pair, and sends nothing", async () => {
    const { read, requests } = readerAnswering(wireReply());
    for (const scope of [
      { agentId: "", conversationId: "c" },
      { agentId: "a", conversationId: "   " },
      { agentId: "a" },
      null,
      "pair",
    ]) {
      const settled = await read(scope as unknown as WorkflowExecutionsScope);

      expect(settled.ok).toBe(false);
      if (!settled.ok) expect(settled.failure.code).toBe("invalid-request");
    }

    expect(requests).toHaveLength(0);
  });
});

describe("decoding a successful answer", () => {
  it("decodes every run member into the reading", async () => {
    const { read } = readerAnswering(wireReply());
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(true);
    if (!settled.ok) return;

    expect(settled.value.retentionMs).toBe(300_000);
    expect(settled.value.empty).toBe(false);

    const run = settled.value.runs[0];

    expect(run).toEqual({
      taskId: "task-1",
      name: "review the change",
      description: "three reviewers over one diff",
      status: "running",
      startedAtMs: 1_700_000_000_000,
      finishedAtMs: null,
      durationMs: 4200,
      agentsTotal: 3,
      agentsDone: 1,
      agentsFailed: 0,
      agentsRunning: 2,
      totalTokens: 1200,
      executionDir: "C:/engine/workflow/task-1",
      outputFile: "C:/engine/workflow/task-1/output.log",
      error: null,
      phases: [
        {
          title: "review",
          agents: [
            {
              callIndex: 0,
              label: "reviewer",
              phase: "review",
              status: "done",
              detail: "reviewed two files",
              durationMs: 1500,
              totalTokens: 640,
            },
          ],
        },
      ],
      logs: ["started", "reviewer launched"],
    });
  });

  it("keeps a terminal run's finish time, failure sentence and empty phase list", async () => {
    const reply = wireReply({
      runs: [
        wireRun({
          status: "failed",
          finished_at_ms: 1_700_000_004_200,
          error: "reviewer 2 exited 1",
          phases: [],
          logs: [],
        }),
      ],
    });
    const { read } = readerAnswering(reply);
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(true);
    if (!settled.ok) return;

    const run = settled.value.runs[0];

    expect(run?.status).toBe("failed");
    expect(run?.finishedAtMs).toBe(1_700_000_004_200);
    expect(run?.error).toBe("reviewer 2 exited 1");
    expect(run?.phases).toEqual([]);
    expect(run?.logs).toEqual([]);
  });

  it("ignores unknown members on the reply and inside a run", async () => {
    const reply = wireReply({
      schema_version: 9,
      runs: [wireRun({ unseen: { nested: true }, phases: [wirePhase({ extra: 1 })] })],
    });
    const { read } = readerAnswering(reply);
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(true);
    if (!settled.ok) return;

    expect(settled.value.runs[0]?.taskId).toBe("task-1");
    expect(settled.value.runs[0]?.phases[0]?.title).toBe("review");
  });

  it("reports an empty list as a successful, empty reading with its window", async () => {
    const { read } = readerAnswering(wireReply({ runs: [] }));
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(true);
    if (!settled.ok) return;

    expect(settled.value.runs).toEqual([]);
    expect(settled.value.empty).toBe(true);
    expect(settled.value.retentionMs).toBe(300_000);
  });

  it("reads an empty window from the stripped body the frame reader really sends", async () => {
    // "The engine says nothing ran" is `runs: []` **plus** the window it was told,
    // and it is a reading. It is not the same answer as "this build could not read
    // the reply", which has no window to explain the absence. This case pins the
    // first fact at the payload level, so the two can never collapse.
    const decoded = decodeWorkflowExecutionsReply({ runs: [], retention_ms: 300_000 });

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.empty).toBe(true);
    expect(decoded.value.retentionMs).toBe(300_000);
  });

  it("refuses an answer carrying more runs than one reading may hold", async () => {
    const runs = Array.from({ length: WORKFLOW_EXECUTIONS_MAX_RUNS + 1 }, (_value, index) =>
      wireRun({ task_id: `task-${String(index)}` }),
    );
    const { read } = readerAnswering(wireReply({ runs }));
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.failure.code).toBe("unreadable-answer");
  });
});

describe("a refusal is a refusal, never an empty list", () => {
  it("keeps the engine's own sentence when it refused the read", async () => {
    const reply = {
      success: false,
      runs: [],
      retention_ms: 300_000,
      error: "the workflow registry is unavailable right now",
    };
    const { read } = readerAnswering(reply);
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;

    expect(settled.failure.code).toBe("refused");
    expect(settled.failure.message).toBe("the workflow registry is unavailable right now");
    expect(settled.failure.engineText).toBe("the workflow registry is unavailable right now");
  });

  it("keeps the engine's sentence even when the reply carried no window", async () => {
    // The flag decides the arm, so a refusal is the sentence it wrote. Reading a
    // member a refusal does not need must not turn that sentence into an
    // unreadable answer.
    const { read } = readerAnswering({
      success: false,
      runs: [],
      error: "the workflow registry is unavailable right now",
    });

    const settled = await read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.failure.code).toBe("refused");
    expect(settled.failure.message).toBe("the workflow registry is unavailable right now");
  });

  it("states a refusal that carried no sentence, instead of reading it as empty", async () => {
    const { read } = readerAnswering({ success: false, runs: [], retention_ms: 300_000 });

    const settled = await read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;

    expect(settled.failure.code).toBe("refused");
    expect(settled.failure.message).not.toBe("");
    expect(settled.failure.engineText).toBeNull();
  });

  it("refuses a stripped body that carries an error sentence, even when every reading member is there", async () => {
    // The shape the frame reader produces for a refusal body would be exactly the
    // reading's own members plus the engine's sentence. An answer that says it
    // failed is not read as a list: drawing rows beside the engine's stated error
    // would report the failure as a reading. Red when: the arm is decided by the
    // absent flag alone and `error` is only consulted for `success: false`.
    const decoded = decodeWorkflowExecutionsReply({
      error: "the workflow registry is unavailable right now",
      runs: [wireRun()],
      retention_ms: 300_000,
    });

    expect(decoded.ok).toBe(false);
    if (decoded.ok) return;
    expect("refused" in decoded).toBe(true);
    if (!("refused" in decoded)) return;
    expect(decoded.refused.code).toBe("refused");
    expect(decoded.refused.message).toBe("the workflow registry is unavailable right now");
  });

  it("refuses an empty window that carries an error sentence, as a refusal rather than as nothing ran", async () => {
    // The empty-shape version of the same rule: `runs: []` beside the engine's
    // failure sentence must not become "the engine lists no runs".
    const { read } = readerAnswering({
      error: "the workflow registry is unavailable right now",
      runs: [],
      retention_ms: 300_000,
    });

    const settled = await read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.failure.code).toBe("refused");
    expect(settled.failure.message).toBe("the workflow registry is unavailable right now");
  });
});

describe("an unreadable answer", () => {
  it("refuses a payload that is not a record", () => {
    for (const payload of [null, [], "reply", 7]) {
      const decoded = decodeWorkflowExecutionsReply(payload);

      expect(decoded.ok).toBe(false);
    }
  });

  it("refuses a reply whose success flag is present but not a boolean", () => {
    // A present flag is the engine's verdict and must be a real boolean. An
    // absent flag is not suspicious: the production frame reader settles the
    // verdict and strips it, so the real body a decoder sees carries none.
    for (const success of ["true", 1, null, {}]) {
      const decoded = decodeWorkflowExecutionsReply({ runs: [], retention_ms: 300_000, success });

      expect(decoded.ok).toBe(false);
      if (decoded.ok) continue;
      expect("problem" in decoded && decoded.problem).toBe("success");
    }
  });

  it("refuses a reply with no readable retention window", () => {
    for (const retention of [undefined, -1, "300000", Number.NaN]) {
      const decoded = decodeWorkflowExecutionsReply({
        success: true,
        runs: [],
        retention_ms: retention,
      });

      expect(decoded.ok).toBe(false);
      if (decoded.ok) continue;
      expect("problem" in decoded && decoded.problem).toBe("retention");
    }
  });

  it("tells an unreadable window apart from the engine reporting no runs", () => {
    // Two answers that both carry `runs: []`, and they are not the same fact:
    //   - `retention_ms` present  -> the engine answered successfully with an
    //                               empty window, which is a reading;
    //   - `retention_ms` absent   -> this build cannot explain the absence, and
    //                               the answer is `unreadable-answer`.
    // Red when: a missing window is defaulted, or the empty reading is reached
    // without the window that is its whole explanation.
    const emptyWindow = decodeWorkflowExecutionsReply({ runs: [], retention_ms: 300_000 });

    expect(emptyWindow.ok).toBe(true);

    const unreadable = decodeWorkflowExecutionsReply({ runs: [] });

    expect(unreadable.ok).toBe(false);
    if (unreadable.ok) return;
    expect("problem" in unreadable && unreadable.problem).toBe("retention");
    // A problem is not a refusal: the engine did not say no, this build could not
    // read what it said, and the surfaces draw those as different sentences.
    expect("refused" in unreadable).toBe(false);
  });

  it("answers unreadable-answer, never an empty list, when the window is missing through the action", async () => {
    const { read } = readerAnswering({ runs: [] });
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.failure.code).toBe("unreadable-answer");
    expect(settled.failure.engineText).toBeNull();
  });

  it("refuses a reply whose runs member is missing or not a list", () => {
    for (const runs of [undefined, null, {}, "runs"]) {
      const decoded = decodeWorkflowExecutionsReply({ success: true, runs, retention_ms: 300_000 });

      expect(decoded.ok).toBe(false);
      if (decoded.ok) continue;
      expect("problem" in decoded && decoded.problem).toBe("runs");
    }
  });

  it("refuses the whole list when one run cannot be read", () => {
    const broken = [
      wireRun({ task_id: "" }),
      wireRun({ task_id: 7 }),
      wireRun({ status: "paused" }),
      wireRun({ started_at_ms: "now" }),
      wireRun({ duration_ms: -1 }),
      wireRun({ agents_total: 1.5 }),
      wireRun({ finished_at_ms: "later" }),
      wireRun({ phases: "phases" }),
      wireRun({ phases: [wirePhase({ agents: "agents" })] }),
      wireRun({ phases: [wirePhase({ agents: [wireAgent({ status: "lost" })] })] }),
      wireRun({ phases: [wirePhase({ agents: [wireAgent({ call_index: -1 })] })] }),
      wireRun({ logs: ["fine", 7] }),
      wireRun({ output_file: 7 }),
      wireRun({ error: { text: "failed" } }),
    ];

    for (const run of broken) {
      const decoded = decodeWorkflowExecutionsReply({
        success: true,
        runs: [run],
        retention_ms: 300_000,
      });

      expect(decoded.ok).toBe(false);
      if (decoded.ok) continue;
      expect("problem" in decoded && decoded.problem).toBe("run");
    }
  });

  it("answers unreadable-answer, and never ok, through the action", async () => {
    const { read } = readerAnswering({ success: true, runs: [] });
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.failure.code).toBe("unreadable-answer");
    expect(settled.failure.message).not.toBe("");
  });
});

describe("transport failures", () => {
  it("passes one classified engine error through unchanged", async () => {
    const reader = createWorkflowExecutionsReader({
      send: async () =>
        ({
          ok: false,
          error: {
            code: "TIMEOUT",
            detail: "the read timed out after 10000 ms",
            engineText: "deadline exceeded",
          },
        }) satisfies CommandResult,
    });

    const settled = await reader.read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;

    expect(settled.failure.code).toBe("TIMEOUT");
    expect(settled.failure.message).toBe("deadline exceeded");
    expect(settled.failure.engineText).toBe("deadline exceeded");
  });

  it("turns a port that throws into a stated failure", async () => {
    const reader = createWorkflowExecutionsReader({
      send: async () => {
        throw new Error("the port exploded");
      },
    });

    const settled = await reader.read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.failure.code).toBe("SEND_FAILED");
    expect(settled.failure.message).not.toContain("exploded");
  });

  it("turns a port answer that is not an answer into a stated failure", async () => {
    const reader = createWorkflowExecutionsReader({
      send: async () => undefined as unknown as CommandResult,
    });

    const settled = await reader.read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.failure.code).toBe("MALFORMED_RESPONSE");
  });
});

describe("the retention wording", () => {
  it("states the reported window in the unit it was given in", () => {
    expect(workflowRetentionSentence(300_000)).toBe(
      "finished runs are kept for 5 minutes after they finish",
    );
    expect(workflowRetentionSentence(60_000)).toBe(
      "finished runs are kept for 1 minute after they finish",
    );
    expect(workflowRetentionSentence(90_000)).toBe(
      "finished runs are kept for 90 seconds after they finish",
    );
    expect(workflowRetentionSentence(30_000)).toBe(
      "finished runs are kept for 30 seconds after they finish",
    );
  });

  it("explains an empty window without claiming a run finished", () => {
    const text = describeWorkflowExecutionsEmpty(300_000);

    expect(text).toContain("the engine lists no runs for this conversation");
    expect(text).toContain("finished runs are kept for 5 minutes");
    // The empty window cannot tell a finish from a run that never happened, so
    // the sentence must not claim either.
    expect(text).not.toContain("completed");
    expect(text).not.toContain("failed");
  });
});

/* ------------------------------------------------------------------------- */
/* The production frame contract                                             */
/* ------------------------------------------------------------------------- */

describe("the answer the pinned engine actually sends", () => {
  /**
   * The exact body the 0.7.0 bundle answered an isolated home with, for the one
   * pair it was asked about: the verdict and the correlation id sat on the frame,
   * and the body was `{"runs":[],"retention_ms":300000}`. The frame's own type is
   * assembled from the capability table rather than spelled here, so this file
   * stays inside the client's no-wire-literal rule.
   */
  function engineEmptyAnswer(): unknown {
    return wireFrame({ runs: [], retention_ms: 300_000 });
  }

  it("reads an empty run list as a successful empty reading through the frame reader", async () => {
    // Red when: the decoder requires the `success` member. The production reader
    // settles the verdict and strips it, so the decoder received `{runs: [],
    // retention_ms: 300000}` and declared every real answer unreadable - which is
    // the reported defect: the footer said the list could not be read even when
    // the engine answered a clean, successful empty window.
    const read = readerThroughFrameReader(engineEmptyAnswer());
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(true);
    if (!settled.ok) return;

    expect(settled.value.runs).toEqual([]);
    expect(settled.value.empty).toBe(true);
    expect(settled.value.retentionMs).toBe(300_000);
  });

  it("reads a listed run through the frame reader", async () => {
    const read = readerThroughFrameReader(wireFrame({ runs: [wireRun()], retention_ms: 300_000 }));
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(true);
    if (!settled.ok) return;

    expect(settled.value.empty).toBe(false);
    expect(settled.value.runs[0]?.taskId).toBe("task-1");
  });

  it("keeps the engine's sentence when the frame itself is a refusal", async () => {
    // A frame the engine marks unsuccessful never reaches the decoder: the reader
    // classifies it as an error first. The sentence travels on that error, and
    // the read reports the engine's own words rather than "unreadable".
    const read = readerThroughFrameReader({
      type: replyWireOf("workflow.executionsList"),
      request_id: "wire-request-2",
      success: false,
      runs: [],
      retention_ms: 300_000,
      error: "the workflow registry is unavailable right now",
    });
    const settled = await read(SCOPE);

    expect(settled.ok).toBe(false);
    if (settled.ok) return;

    expect(settled.failure.code).toBe("REJECTED");
    expect(settled.failure.message).toContain("the workflow registry is unavailable right now");
  });

  it("still reads a whole frame a synthetic port forwarded unchanged", () => {
    // The leniency is about where the flag sits, not about trusting it blindly: a
    // caller that hands over the frame decodes too, because a present flag is
    // read. `success: false` stays a refusal either way.
    const listed = decodeWorkflowExecutionsReply({
      success: true,
      runs: [wireRun()],
      retention_ms: 300_000,
    });

    expect(listed.ok).toBe(true);

    const refused = decodeWorkflowExecutionsReply({
      success: false,
      runs: [],
      retention_ms: 300_000,
      error: "nope",
    });

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect("refused" in refused && refused.refused.code).toBe("refused");
  });
});
