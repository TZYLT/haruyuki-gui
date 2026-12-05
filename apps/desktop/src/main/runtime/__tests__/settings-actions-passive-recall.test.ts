/**
 * The desktop's passive-recall verbs at the action seam.
 *
 * The cases pin what this module adds to the shared actions and nothing else:
 *
 * - the lexical values come from the passive-recall read, and every answer is
 *   that readback (never the request);
 * - the vector index's `weight` and `depth` are read through the index's own
 *   config verb and reported beside the lexical values — a failed vector read
 *   degrades those two rows, it does not fail the lexical answer;
 * - a write hands the caller the readback the shared action returned, and a
 *   malformed value is refused before a capability is named.
 */

import { describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult, RecallCommandPort } from "@haruyuki/core";

import { createPassiveRecallVerbs } from "../settings-actions-passive-recall.js";

const SCOPE = { agentId: "agent-ada", conversationId: "conv-1" } as const;

/** The ten lexical values the engine resolves. */
function lexical(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    timeoutMs: 1500,
    dedupTurns: 10,
    limit: 3,
    excerptCharacters: 400,
    totalCharacters: 1600,
    minScoreRatio: 0.3,
    diversity: "none",
    excerptLines: 2,
    display: "summary",
    ...overrides,
  };
}

/** The vector index's resolved config, as its config verb answers it. */
function vector(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: false,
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
    ...overrides,
  };
}

/** A successful command answer. */
function okReply(data: unknown): CommandResult {
  return { ok: true, data, raw: { type: "fixture", data } };
}

/** A port that records the capability it was asked for and answers from a map. */
function portOf(answers: Readonly<Record<string, unknown>>) {
  const calls: string[] = [];
  const port: RecallCommandPort = {
    agentId: SCOPE.agentId,
    send(request: CommandRequest): Promise<CommandResult> {
      calls.push(request.capability);
      const answer = answers[request.capability];
      if (answer === undefined) throw new Error(`unexpected capability ${request.capability}`);
      return Promise.resolve(okReply(answer));
    },
  };

  return { port, calls };
}

describe("createPassiveRecallVerbs", () => {
  it("reads the lexical values and the index's two knobs in one answer", async () => {
    const { port, calls } = portOf({
      "settings.getRecallSettings": { success: true, settings: lexical() },
      "settings.getRecallConfig": { success: true, settings: vector(), keys: [] },
    });

    const answer = await createPassiveRecallVerbs(port).read(SCOPE);

    expect(calls).toEqual(["settings.getRecallSettings", "settings.getRecallConfig"]);
    if (!answer.ok) throw new Error(`the read failed: ${answer.error.message}`);

    expect(answer.snapshot.limit).toBe(3);
    expect(answer.vector).toEqual({ enabled: false, weight: 0.5, candidateDepth: 20 });
    expect(answer.vectorUnavailable).toBeNull();
  });

  it("still answers with the lexical values when the vector read fails", async () => {
    const { port } = portOf({
      "settings.getRecallSettings": { success: true, settings: lexical() },
      "settings.getRecallConfig": { success: false, settings: null, error: "no port" },
    });

    const answer = await createPassiveRecallVerbs(port).read(SCOPE);

    if (!answer.ok) throw new Error(`the read failed: ${answer.error.message}`);

    // The two vector rows are absent and the reason is stated; the ten lexical
    // values are exactly what the engine returned.
    expect(answer.vector).toBeNull();
    expect(answer.vectorUnavailable).toContain("weight and depth are not shown");
    expect(answer.snapshot.display).toBe("summary");
  });

  it("keeps the caller's words when the engine refuses the patch", async () => {
    const { port, calls } = portOf({
      "settings.setRecallSettings": {
        success: false,
        settings: null,
        error: "invalid_recall_settings_patch: limit",
      },
    });

    const answer = await createPassiveRecallVerbs(port).write(SCOPE, { limit: 4 });

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.error.code).toBe("refused");
    expect(calls).toEqual(["settings.setRecallSettings"]);
  });

  it("reports the readback after a write, not the requested patch", async () => {
    const { port, calls } = portOf({
      "settings.setRecallSettings": { success: true, settings: lexical({ limit: 7 }) },
      "settings.getRecallSettings": { success: true, settings: lexical({ limit: 7 }) },
      "settings.getRecallConfig": { success: true, settings: vector(), keys: [] },
    });

    const answer = await createPassiveRecallVerbs(port).write(SCOPE, { limit: 7 });

    if (!answer.ok) throw new Error(`the write failed: ${answer.error.message}`);

    expect(calls).toEqual([
      "settings.setRecallSettings",
      "settings.getRecallSettings",
      "settings.getRecallConfig",
    ]);
    expect(answer.requested).toEqual({ limit: 7 });
    expect(answer.snapshot.limit).toBe(7);
    expect(answer.vector?.weight).toBe(0.5);
  });

  it("refuses a vector-owned knob before naming a capability", async () => {
    const { port, calls } = portOf({});

    const answer = await createPassiveRecallVerbs(port).write(SCOPE, { weight: 0.5 });

    expect(answer.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("passes the query to the dry run and reports its verdict", async () => {
    const { port } = portOf({
      "settings.recallNow": {
        success: true,
        status: "no-match",
        passages: [],
        timedOut: false,
      },
    });

    const answer = await createPassiveRecallVerbs(port).now(SCOPE, "borrow checker");

    if (!answer.ok) throw new Error(`the dry run failed: ${answer.error.message}`);

    expect(answer.reading.status).toBe("no-match");
    expect(answer.reading.passages).toEqual([]);
  });

  it("refuses a blank query without sending it", async () => {
    const { port, calls } = portOf({});

    const answer = await createPassiveRecallVerbs(port).now(SCOPE, "   ");

    expect(answer.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});
