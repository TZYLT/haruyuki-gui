/**
 * The transcript-index build action.
 *
 * The rules these cases pin, one group each:
 *
 * - **The capability, not the vector index's.** Every request names
 *   `settings.buildRecallCorpus` and carries both scope ids; the vector index's
 *   `settings.buildRecall` is a different rebuild and this action never sends it.
 * - **The summary is the answer.** The counts, the per-conversation failures,
 *   the elapsed time and `timedOut` come back as the engine reported them; a
 *   partial pass stays partial instead of collapsing into "failed".
 * - **A refusal keeps the engine's sentence.** `success: false` is not an
 *   unreadable reply, and dropping its `error` text would lose the only thing
 *   the engine said.
 * - **An unreadable summary is `malformed-reply`.** No count, failure row or
 *   boolean is assumed when any required field is missing or malformed.
 * - **Caller values are checked before the send.** A malformed budget or a
 *   foreign scope costs no round trip.
 *
 * The fixtures are synthetic: one agent, one conversation and a summary shaped
 * like the engine's own reply. No real transcript content is here.
 */

import { describe, expect, it } from "vitest";

import type { EngineClientErrorCode } from "./errors.js";
import type { CommandRequest, CommandResult } from "./types.js";
import {
  RECALL_NO_RUNTIME_PORT,
  type RecallCommandPort,
  type RecallScope,
  type RecallSettingsFailure,
  type RecallSettingsResult,
} from "./recall-settings.js";
import {
  createRecallCorpus,
  decodeRecallCorpusBuildReply,
  type RecallCorpusSummary,
} from "./recall-corpus.js";

/* ------------------------------------------------------------------------- */
/* Synthetic fixtures                                                        */
/* ------------------------------------------------------------------------- */

/** The scope every case uses unless it is testing scope validation. */
const SCOPE: RecallScope = { agentId: "agent-a", conversationId: "conversation-1" };

/** One whole pass, as the engine reported it. */
function summary(overrides: Partial<RecallCorpusSummary> = {}): RecallCorpusSummary {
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

/** The answer body for a successful pass. */
function buildReply(value: RecallCorpusSummary = summary()): Record<string, unknown> {
  return {
    success: true,
    summary: { ...value, failures: value.failures.map((row) => ({ ...row })) },
  };
}

/* ------------------------------------------------------------------------- */
/* Harness                                                                   */
/* ------------------------------------------------------------------------- */

/** A recording port bound to one agent, with a queued answer. */
interface PortHarness {
  readonly port: RecallCommandPort;
  readonly sent: CommandRequest[];
  reply(result: CommandResult): void;
}

/**
 * Build a recording port bound to one agent.
 *
 * @param agentId the agent the port belongs to
 * @returns the port, its recorded requests and the answer queue
 */
function createHarness(agentId: string = SCOPE.agentId): PortHarness {
  const sent: CommandRequest[] = [];
  let next: CommandResult = { ok: true, data: buildReply(), raw: {} };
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
/* The request                                                               */
/* ------------------------------------------------------------------------- */

describe("the transcript-index build request", () => {
  it("names the transcript capability and carries both scope ids", async () => {
    const harness = createHarness();

    expectOk(await createRecallCorpus(harness.port).build(SCOPE));

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]?.capability).toBe("settings.buildRecallCorpus");
    expect(harness.sent[0]?.runtime).toEqual({
      agent_id: SCOPE.agentId,
      conversation_id: SCOPE.conversationId,
    });
    // No budget asked for means no budget field, not the engine's default
    // spelled out on this side.
    expect(harness.sent[0]?.body).toEqual({});
  });

  it("never sends the vector index's build for the transcript word", async () => {
    const harness = createHarness();

    await createRecallCorpus(harness.port).build(SCOPE);

    expect(harness.sent.map((request) => request.capability)).not.toContain("settings.buildRecall");
  });

  it("forwards the caller's budget", async () => {
    const harness = createHarness();

    await createRecallCorpus(harness.port).build(SCOPE, { timeoutMs: 0 });

    expect(harness.sent[0]?.body).toEqual({ timeout_ms: 0 });
  });

  it("refuses a malformed budget before sending", async () => {
    for (const timeoutMs of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const harness = createHarness();

      const failure = expectError(
        await createRecallCorpus(harness.port).build(SCOPE, { timeoutMs }),
      );

      expect(failure.reason, String(timeoutMs)).toBe("invalid-input");
      expect(harness.sent).toHaveLength(0);
    }
  });

  it("refuses a scope that names another agent before sending", async () => {
    const harness = createHarness("agent-b");

    const failure = expectError(await createRecallCorpus(harness.port).build(SCOPE));

    expect(failure.reason).toBe("scope-mismatch");
    expect(harness.sent).toHaveLength(0);
  });

  it("keeps a throwing port contained as a classified failure", async () => {
    const port: RecallCommandPort = {
      agentId: SCOPE.agentId,
      send() {
        throw new Error("the socket closed");
      },
    };

    const failure = expectError(await createRecallCorpus(port).build(SCOPE));

    expect(failure.reason).toBe("command-failed");
  });
});

/* ------------------------------------------------------------------------- */
/* The summary                                                               */
/* ------------------------------------------------------------------------- */

describe("the transcript-index build summary", () => {
  it("answers every count the engine reported", async () => {
    const harness = createHarness();
    harness.reply(okReply(buildReply()));

    const value = expectOk(await createRecallCorpus(harness.port).build(SCOPE));

    expect(value).toEqual(summary());
  });

  it("states a timed-out pass as a fact, not a failure", async () => {
    const harness = createHarness();
    harness.reply(okReply(buildReply(summary({ timedOut: true, indexed: 1 }))));

    const value = expectOk(await createRecallCorpus(harness.port).build(SCOPE));

    expect(value.timedOut).toBe(true);
    expect(value.indexed).toBe(1);
  });

  it("keeps partial failures as rows instead of collapsing the pass", async () => {
    const failures = [
      { conversationKey: "agent-a/conversation-2", reason: "the sidecar could not be written" },
      {
        conversationKey: "agent-a/conversation-3",
        reason: "conversation.json could not be parsed",
      },
    ];
    const harness = createHarness();
    harness.reply(okReply(buildReply(summary({ failures }))));

    const value = expectOk(await createRecallCorpus(harness.port).build(SCOPE));

    expect(value.failures).toEqual(failures);
  });

  it("keeps the engine's refusal sentence", async () => {
    const harness = createHarness();
    harness.reply(
      okReply({
        success: false,
        summary: null,
        error: "not_supported: the transcript index needs the local backend",
      }),
    );

    const failure = expectError(await createRecallCorpus(harness.port).build(SCOPE));

    expect(failure.reason).toBe("refused");
    expect(failure.message).toBe("not_supported: the transcript index needs the local backend");
    expect(failure.engineText).toBe("not_supported: the transcript index needs the local backend");
  });

  it("reports a no-runtime-port refusal as a runtime fact", async () => {
    const harness = createHarness();
    harness.reply(okReply({ success: false, summary: null, error: RECALL_NO_RUNTIME_PORT }));

    const failure = expectError(await createRecallCorpus(harness.port).build(SCOPE));

    expect(failure.reason).toBe("runtime-unavailable");
  });

  it("calls an unreadable summary malformed-reply, never zero counts", () => {
    const cases: unknown[] = [
      { success: true, summary: null },
      { success: true },
      { success: true, summary: { ...summary(), conversations: -1 } },
      { success: true, summary: { ...summary(), indexed: "2" } },
      { success: true, summary: { ...summary(), skipped: 1.5 } },
      { success: true, summary: { ...summary(), elapsedMs: -10 } },
      { success: true, summary: { ...summary(), timedOut: "no" } },
      { success: true, summary: { ...summary(), failures: null } },
      { success: true, summary: { ...summary(), failures: [{ reason: "lost" }] } },
    ];

    for (const reply of cases) {
      const failure = expectError(decodeRecallCorpusBuildReply(reply));
      expect(failure.reason, JSON.stringify(reply)).toBe("malformed-reply");
    }
  });

  it("calls an answer that is not an envelope malformed-reply", () => {
    for (const reply of [null, undefined, [], "built", { summary: summary() }]) {
      expect(expectError(decodeRecallCorpusBuildReply(reply)).reason).toBe("malformed-reply");
    }
  });

  it("passes the channel's classification through", async () => {
    const harness = createHarness();
    harness.reply(failedReply("TIMEOUT", "no answer within 30000ms"));

    const failure = expectError(await createRecallCorpus(harness.port).build(SCOPE));

    expect(failure.reason).toBe("command-failed");
    expect(failure.clientCode).toBe("TIMEOUT");
  });
});
