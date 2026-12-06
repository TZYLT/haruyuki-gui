/**
 * The vector-space reset action.
 *
 * The rules these cases pin, one group each:
 *
 * - **A preview carries no destructive intent.** The request it sends has no
 *   `confirm` field at all, and the reply is decoded into the matched spaces.
 * - **The confirmed set is exactly the preview's.** The ids the caller passes are
 *   the ids on the wire, in that order, and this module never derives a set from
 *   the target on its own.
 * - **A changed target is a fact.** The engine's `target_changed` refusal answers
 *   two id sets and deleted nothing; the action hands both back instead of
 *   collapsing them into "refused".
 * - **Nothing deleted is stated, and partial failure is stated.** The counts, the
 *   failed ids and the readback members are the engine's own numbers.
 * - **A model target needs a model id**, and nothing is sent when it is missing.
 * - **An unreadable answer is a failure.** A preview that claims a removal, a
 *   reply whose `nothing_deleted` contradicts its counts, and a removal that
 *   exceeds the matched set are all refused rather than drawn.
 *
 * The fixtures are synthetic: one agent, one conversation and payloads shaped
 * like the registered contract. No real session content is here.
 */

import type { CapabilityOutput } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import type { EngineClientErrorCode } from "./errors.js";
import type { EmbeddingCommandPort, EmbeddingScope } from "./embedding-settings.js";
import {
  EMBEDDING_SPACE_RESET_TARGET_CHANGED,
  createEmbeddingSpaceResetActions,
  type EmbeddingSpaceResetAnswer,
  type EmbeddingSpaceResetReading,
} from "./embedding-space-reset.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Synthetic fixtures                                                        */
/* ------------------------------------------------------------------------- */

/** The scope every case uses unless it is testing scope validation. */
const SCOPE: EmbeddingScope = { agentId: "agent-a", conversationId: "conversation-1" };

type ResetReply = CapabilityOutput<"settings.resetRecallSpace">;
type ResetFact = ResetReply["matched"][number];

/** One matched space, as the engine reports it. */
function fact(spaceId: string, model: string | null = "mock-embedding-v1"): ResetFact {
  return { space_id: spaceId, model };
}

/** One successful preview reply. */
function previewReply(overrides: Partial<ResetReply> = {}): ResetReply {
  const matched = [fact("space-a"), fact("space-b", null)];

  return {
    success: true,
    matched,
    removed_spaces: 0,
    failed_spaces: 0,
    failed_space_ids: [],
    nothing_deleted: true,
    remaining_spaces: 2,
    current_space_exists: true,
    requires_rebuild: false,
    requires_confirmation: true,
    preview: "2 stored spaces would be removed.",
    ...overrides,
  };
}

/** One successful confirm reply that removed both matched spaces. */
function confirmReply(overrides: Partial<ResetReply> = {}): ResetReply {
  return {
    success: true,
    matched: [fact("space-a"), fact("space-b", null)],
    removed_spaces: 2,
    failed_spaces: 0,
    failed_space_ids: [],
    nothing_deleted: false,
    remaining_spaces: 0,
    current_space_exists: false,
    requires_rebuild: true,
    ...overrides,
  };
}

/** The engine's changed-target refusal. */
function changedTargetReply(
  expected: readonly string[] = ["space-a", "space-b"],
  current: readonly string[] = ["space-a", "space-c"],
): ResetReply {
  return {
    success: false,
    error: EMBEDDING_SPACE_RESET_TARGET_CHANGED,
    matched: [],
    removed_spaces: 0,
    failed_spaces: 0,
    failed_space_ids: [],
    nothing_deleted: true,
    remaining_spaces: 2,
    current_space_exists: true,
    requires_rebuild: false,
    expected_spaces: [...expected],
    current_spaces: [...current],
  };
}

/* ------------------------------------------------------------------------- */
/* Harness                                                                   */
/* ------------------------------------------------------------------------- */

/** A port that records every request and answers from a queue. */
interface PortHarness {
  readonly port: EmbeddingCommandPort;
  readonly sent: CommandRequest[];
  queue(result: CommandResult): void;
}

/** Build a recording port bound to one agent. */
function createHarness(agentId: string = SCOPE.agentId): PortHarness {
  const sent: CommandRequest[] = [];
  const answers: CommandResult[] = [];
  const port: EmbeddingCommandPort = {
    agentId,
    send(request) {
      sent.push(request);
      return Promise.resolve(answers.shift() ?? { ok: true, data: {}, raw: {} });
    },
  };
  return { port, sent, queue: (result) => answers.push(result) };
}

/** A successful command answer carrying `data`. */
function okReply(data: unknown): CommandResult {
  return { ok: true, data, raw: { type: "fixture", data } };
}

/** A failed command answer, as the channel classifies it. */
function failedReply(code: EngineClientErrorCode, detail: string): CommandResult {
  return { ok: false, error: { code, detail } };
}

/** Unwrap the success arm or fail the test with the arm that answered. */
function expectReading(answer: EmbeddingSpaceResetAnswer): EmbeddingSpaceResetReading {
  if (!answer.ok) throw new Error(`expected a reading, got ${answer.kind}`);

  return answer.value;
}

/** The single request body the harness recorded. */
function bodyOf(harness: PortHarness): Record<string, unknown> {
  const request = harness.sent[0];

  if (request === undefined) throw new Error("expected one request, recorded none");

  return request.body as Record<string, unknown>;
}

/* ------------------------------------------------------------------------- */
/* The preview                                                               */
/* ------------------------------------------------------------------------- */

describe("the preview", () => {
  it("sends no destructive intent and decodes the matched spaces", async () => {
    const harness = createHarness();
    harness.queue(okReply(previewReply()));

    const reading = expectReading(
      await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, { target: "current" }),
    );

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]?.capability).toBe("settings.resetRecallSpace");
    expect(harness.sent[0]?.runtime).toEqual({
      agent_id: "agent-a",
      conversation_id: "conversation-1",
    });

    // The whole body, so a mutation that adds a confirmation flag fails here.
    expect(harness.sent[0]?.body).toEqual({ target: "current" });

    expect(reading.matched).toEqual([
      { spaceId: "space-a", model: "mock-embedding-v1" },
      { spaceId: "space-b", model: null },
    ]);
    expect(reading.removedSpaces).toBe(0);
    expect(reading.nothingDeleted).toBe(true);
    expect(reading.remainingSpaces).toBe(2);
    expect(reading.requiresConfirmation).toBe(true);
    expect(reading.preview).toBe("2 stored spaces would be removed.");
    expect(reading.requiresRebuild).toBe(false);
  });

  it("sends the model id only for the model target", async () => {
    const harness = createHarness();
    harness.queue(okReply(previewReply({ matched: [fact("space-a")], remaining_spaces: 1 })));

    await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "model",
      model: " mock-embedding-v1 ",
    });

    expect(bodyOf(harness)).toEqual({ target: "model", model: "mock-embedding-v1" });
  });

  it("refuses a model target without a model id, before anything is sent", async () => {
    const harness = createHarness();

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "model",
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
    expect(answer.ok ? "" : answer.kind === "failed" ? answer.error.reason : "").toBe(
      "invalid-input",
    );
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses a model id on a target that does not address a model", async () => {
    const harness = createHarness();

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "all",
      model: "mock-embedding-v1",
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses a target the contract does not declare", async () => {
    const harness = createHarness();

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "everything" as "all",
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
    expect(harness.sent).toHaveLength(0);
  });

  it("treats a preview that claims a removal as unreadable", async () => {
    const harness = createHarness();
    harness.queue(
      okReply(
        previewReply({
          removed_spaces: 1,
          nothing_deleted: false,
          current_space_exists: false,
          requires_rebuild: true,
        }),
      ),
    );

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "current",
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
    expect(answer.ok ? "" : answer.kind === "failed" ? answer.error.reason : "").toBe(
      "malformed-reply",
    );
  });
});

/* ------------------------------------------------------------------------- */
/* The confirmed call                                                        */
/* ------------------------------------------------------------------------- */

describe("the confirmed call", () => {
  it("sends exactly the ids the caller passed, in order", async () => {
    const harness = createHarness();
    harness.queue(okReply(confirmReply()));

    const reading = expectReading(
      await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
        target: "all",
        confirm: true,
        expectedSpaces: ["space-b", "space-a"],
      }),
    );

    expect(harness.sent[0]?.body).toEqual({
      target: "all",
      confirm: true,
      expected_spaces: ["space-b", "space-a"],
    });
    expect(reading.removedSpaces).toBe(2);
    expect(reading.nothingDeleted).toBe(false);
    expect(reading.remainingSpaces).toBe(0);
    expect(reading.currentSpaceExists).toBe(false);
    expect(reading.requiresRebuild).toBe(true);
    expect(reading.requiresConfirmation).toBe(false);
    expect(reading.preview).toBeNull();
  });

  it("refuses a confirm without the preview's ids", async () => {
    const harness = createHarness();

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "all",
      confirm: true,
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses more ids than one confirm may name", async () => {
    const harness = createHarness();
    const tooMany = Array.from({ length: 101 }, (_, index) => `space-${String(index)}`);

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "all",
      confirm: true,
      expectedSpaces: tooMany,
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
    expect(harness.sent).toHaveLength(0);
  });

  it("passes the set through rather than deriving one from the target", async () => {
    const harness = createHarness();
    harness.queue(
      okReply(
        confirmReply({
          matched: [fact("space-z")],
          removed_spaces: 1,
          // The reply names a space the caller did not confirm; the request is
          // still the caller's set, because the engine is the authority on what
          // it matched and this build must not invent an id.
        }),
      ),
    );

    await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "current",
      confirm: true,
      expectedSpaces: ["space-z"],
    });

    expect(bodyOf(harness)["expected_spaces"]).toEqual(["space-z"]);
  });
});

/* ------------------------------------------------------------------------- */
/* The changed target                                                        */
/* ------------------------------------------------------------------------- */

describe("the changed-target refusal", () => {
  it("surfaces both id sets and claims no deletion", async () => {
    const harness = createHarness();
    harness.queue(okReply(changedTargetReply()));

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "all",
      confirm: true,
      expectedSpaces: ["space-a", "space-b"],
    });

    expect(answer).toEqual({
      ok: false,
      kind: "target-changed",
      expectedSpaces: ["space-a", "space-b"],
      currentSpaces: ["space-a", "space-c"],
      message:
        "the target changed between the preview and the confirm; nothing was deleted, so preview it again",
      engineText: EMBEDDING_SPACE_RESET_TARGET_CHANGED,
    });
  });

  it("refuses a changed-target answer that also claims a removal", async () => {
    const harness = createHarness();
    harness.queue(okReply({ ...changedTargetReply(), removed_spaces: 1 }));

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "all",
      confirm: true,
      expectedSpaces: ["space-a", "space-b"],
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
  });

  it("refuses a changed-target answer without both id lists", async () => {
    const harness = createHarness();
    const broken = { ...changedTargetReply() } as Record<string, unknown>;

    delete broken["current_spaces"];
    harness.queue(okReply(broken));

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "all",
      confirm: true,
      expectedSpaces: ["space-a", "space-b"],
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
  });
});

/* ------------------------------------------------------------------------- */
/* Nothing deleted, partial failure and refusals                             */
/* ------------------------------------------------------------------------- */

describe("the counts", () => {
  it("states an empty target instead of a successful deletion of nothing", async () => {
    const harness = createHarness();
    harness.queue(
      okReply(
        previewReply({
          matched: [],
          removed_spaces: 0,
          failed_spaces: 0,
          failed_space_ids: [],
          nothing_deleted: true,
          remaining_spaces: 1,
          current_space_exists: true,
          preview: "No stored space matches this target.",
        }),
      ),
    );

    const reading = expectReading(
      await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
        target: "model",
        model: "mock-embedding-v6",
      }),
    );

    expect(reading.matched).toEqual([]);
    expect(reading.nothingDeleted).toBe(true);
    expect(reading.remainingSpaces).toBe(1);
    expect(reading.preview).toBe("No stored space matches this target.");
  });

  it("states a partial failure with the ids the engine could not remove", async () => {
    const harness = createHarness();
    harness.queue(
      okReply(
        confirmReply({
          removed_spaces: 1,
          failed_spaces: 1,
          failed_space_ids: ["space-b"],
          nothing_deleted: false,
          remaining_spaces: 1,
        }),
      ),
    );

    const reading = expectReading(
      await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
        target: "all",
        confirm: true,
        expectedSpaces: ["space-a", "space-b"],
      }),
    );

    expect(reading.removedSpaces).toBe(1);
    expect(reading.failedSpaces).toBe(1);
    expect(reading.failedSpaceIds).toEqual(["space-b"]);
    expect(reading.nothingDeleted).toBe(false);
  });

  it("refuses a reply whose nothing_deleted contradicts its counts", async () => {
    const harness = createHarness();
    harness.queue(okReply(confirmReply({ removed_spaces: 2, nothing_deleted: true })));

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "all",
      confirm: true,
      expectedSpaces: ["space-a", "space-b"],
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
  });

  it("refuses a removal larger than the matched set", async () => {
    const harness = createHarness();
    harness.queue(
      okReply(
        confirmReply({
          matched: [fact("space-a")],
          removed_spaces: 2,
        }),
      ),
    );

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "all",
      confirm: true,
      expectedSpaces: ["space-a"],
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
  });

  it("keeps the engine's own words for an ordinary refusal", async () => {
    const harness = createHarness();
    harness.queue(
      okReply({
        success: false,
        error: "the runtime has no vector index port",
        matched: [],
        removed_spaces: 0,
        failed_spaces: 0,
        failed_space_ids: [],
        nothing_deleted: true,
        remaining_spaces: 0,
        current_space_exists: false,
        requires_rebuild: false,
      }),
    );

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "current",
    });

    expect(answer.ok).toBe(false);

    if (answer.ok || answer.kind !== "failed") throw new Error("expected a refusal");

    expect(answer.error.reason).toBe("refused");
    expect(answer.error.message).toBe("the runtime has no vector index port");
    expect(answer.error.engineText).toBe("the runtime has no vector index port");
  });

  it("classifies a channel rejection instead of claiming a reading", async () => {
    const harness = createHarness();
    harness.queue(failedReply("REJECTED", "the engine refused request 7: no such space"));

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(SCOPE, {
      target: "all",
      confirm: true,
      expectedSpaces: ["space-a"],
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
  });
});

/* ------------------------------------------------------------------------- */
/* Scope                                                                     */
/* ------------------------------------------------------------------------- */

describe("scope", () => {
  it("refuses another agent's scope before anything is sent", async () => {
    const harness = createHarness();

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(
      { agentId: "agent-b", conversationId: "conversation-1" },
      { target: "current" },
    );

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses an empty conversation id, because a scoped frame needs one", async () => {
    const harness = createHarness();

    const answer = await createEmbeddingSpaceResetActions(harness.port).resetSpace(
      { agentId: "agent-a", conversationId: "  " },
      { target: "current" },
    );

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
    expect(harness.sent).toHaveLength(0);
  });

  it("classifies a port that throws instead of rejecting", async () => {
    const port: EmbeddingCommandPort = {
      agentId: "agent-a",
      send() {
        throw new Error("socket closed");
      },
    };

    const answer = await createEmbeddingSpaceResetActions(port).resetSpace(SCOPE, {
      target: "current",
    });

    expect(answer).toMatchObject({ ok: false, kind: "failed" });
  });
});
