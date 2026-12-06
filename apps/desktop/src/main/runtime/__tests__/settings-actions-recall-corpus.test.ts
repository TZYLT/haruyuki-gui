/**
 * The desktop's transcript-index verb at the action seam.
 *
 * The cases pin what this module adds to the shared action and nothing else:
 *
 * - the engine call goes through the agent-bound command port, with the scope
 *   the caller named and the budget it asked for;
 * - a successful answer is the engine's own pass summary, counts and failure
 *   rows included, never a project-local re-reading;
 * - a classified failure keeps its reason code, so the renderer branches on the
 *   shared action's vocabulary rather than on this shell's phrasing.
 *
 * The fixtures are synthetic: one agent, one conversation and a summary shaped
 * like the engine's reply.
 */

import { describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult, RecallCommandPort } from "@haruyuki/core";

import { createRecallCorpusVerbs } from "../settings-actions-recall-corpus.js";

const SCOPE = { agentId: "agent-ada", conversationId: "conv-1" } as const;

/** One whole pass, as the engine reported it. */
function summary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversations: 3,
    indexed: 2,
    records: 40,
    skipped: 1,
    failures: [],
    elapsedMs: 1250,
    timedOut: false,
    ...overrides,
  };
}

/** A successful command answer. */
function okReply(data: unknown): CommandResult {
  return { ok: true, data, raw: { type: "fixture", data } };
}

/** A port that records the request it was asked for and answers from a queue. */
function portOf(answers: readonly CommandResult[]) {
  const calls: CommandRequest[] = [];
  const port: RecallCommandPort = {
    agentId: SCOPE.agentId,
    send(request: CommandRequest): Promise<CommandResult> {
      calls.push(request);
      const answer = answers[calls.length - 1];
      if (answer === undefined) throw new Error("the verb sent an unexpected request");

      return Promise.resolve(answer);
    },
  };

  return { port, calls };
}

describe("createRecallCorpusVerbs", () => {
  it("runs the transcript build over the agent-bound port", async () => {
    const { port, calls } = portOf([okReply({ success: true, summary: summary() })]);

    const answer = await createRecallCorpusVerbs(port).build(SCOPE);

    expect(calls.map((call) => call.capability)).toEqual(["settings.buildRecallCorpus"]);
    expect(calls[0]?.runtime).toEqual({
      agent_id: SCOPE.agentId,
      conversation_id: SCOPE.conversationId,
    });
    if (!answer.ok) throw new Error(`the build failed: ${answer.error.message}`);

    expect(answer.summary.indexed).toBe(2);
    expect(answer.summary.timedOut).toBe(false);
  });

  it("forwards the caller's budget", async () => {
    const { port, calls } = portOf([okReply({ success: true, summary: summary() })]);

    await createRecallCorpusVerbs(port).build(SCOPE, 2500);

    expect(calls[0]?.body).toEqual({ timeout_ms: 2500 });
  });

  it("keeps the engine's refusal code and sentence", async () => {
    const { port } = portOf([
      okReply({
        success: false,
        summary: null,
        error: "not_supported: recall_build requires the local backend",
      }),
    ]);

    const answer = await createRecallCorpusVerbs(port).build(SCOPE);

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.error.code).toBe("refused");
    expect(answer.error.message).toBe("not_supported: recall_build requires the local backend");
  });

  it("reports a partial pass as a summary with failure rows", async () => {
    const failures = [
      { conversationKey: "agent-ada/conv-2", reason: "conversation.json could not be parsed" },
    ];
    const { port } = portOf([
      okReply({ success: true, summary: summary({ failures, timedOut: true }) }),
    ]);

    const answer = await createRecallCorpusVerbs(port).build(SCOPE);

    if (!answer.ok) throw new Error(`the build failed: ${answer.error.message}`);

    expect(answer.summary.failures).toEqual(failures);
    expect(answer.summary.timedOut).toBe(true);
  });

  it("reports an unreadable summary as malformed-reply", async () => {
    const { port } = portOf([okReply({ success: true, summary: { conversations: 3 } })]);

    const answer = await createRecallCorpusVerbs(port).build(SCOPE);

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.error.code).toBe("malformed-reply");
  });
});
