/**
 * Reading compaction replies: what the engine said, and what it did not.
 *
 * The fixtures are the shapes measured on the wire against a real engine: a
 * four-row preview whose counted total is one, a trailing topic with no title,
 * a commit that reports the same message count before and after, and the
 * engine's own refusal sentences, copied verbatim.
 */

import { describe, expect, it } from "vitest";

import type { CommandReply } from "../command/types.js";

import {
  parseCompactionCancelReply,
  parseCompactionCommitReply,
  parseCompactionPrepareReply,
} from "./parse.js";
import type { CompactionPhase } from "./types.js";
import { COMPACTION_FAILURE_KINDS } from "./types.js";

/** The engine's sentence for a handle that is no longer pending, verbatim. */
const EXPIRED =
  "prepare_expired: this compaction preview is no longer pending (it expired, was cancelled, or was already committed). Run compaction_prepare again to get a fresh preview.";

/** The engine's sentence for a commit that named a missing row, verbatim. */
const OUT_OF_RANGE =
  "block_index 999 is out of range: this preview has 4 blocks. Pick an index from topic_report.blocks, or omit block_index to compress by the rate.";

/** The engine's refusal when the process has no local backend behind it, verbatim. */
const NOT_SUPPORTED = "not_supported: compaction_prepare/commit/cancel require the local backend";

/** The local backend's refusal when its compaction hook is not implemented, verbatim. */
const BACKEND_WITHOUT_COMPACTION = "Compaction is not supported by this backend yet";

/** The engine's sentence for a conversation that already has a run in flight, verbatim. */
const BUSY =
  "A compaction is already running for this conversation. Wait for it to finish, then try again.";

/** One answered reply, as the command layer hands it back. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One engine refusal, with its sentence where the command layer folds it. */
function refused(engineText: string): CommandReply {
  return {
    ok: false,
    code: "REJECTED",
    detail: `the engine refused request p-1a2b3c: ${engineText}`,
  };
}

/** One preview row with every field the engine sends. */
function block(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    index: 1,
    title: "Session start and greeting",
    summary: "An environment handshake.",
    created_by: "summarizer",
    boundary_message_id: "ui-msg-1",
    message_count: 2,
    tokens: 456,
    starts_at: "2026-11-25T10:44:54.290Z",
    ...overrides,
  };
}

/** One successful preview body with every field the engine sends. */
function report(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: "deepseek/deepseek-flash",
    overview: "## Open threads",
    blocks: [block()],
    suggestion_index: 1,
    numbered_blocks: 1,
    degraded: false,
    degraded_kind: null,
    usage: {
      prompt_tokens: 1329,
      cached_input_tokens: 25472,
      completion_tokens: 882,
      wall_ms: 6234,
    },
    ...overrides,
  };
}

/** One successful prepare answer. */
function prepared(topicReport: unknown, prepareId = "prep-0f3a"): CommandReply {
  return answered({ prepare_id: prepareId, topic_report: topicReport });
}

/** Narrow one phase to the preview arm, failing the test when it is not one. */
function previewOf(phase: CompactionPhase) {
  if (phase.kind !== "preview") {
    throw new Error(`expected a preview, got ${phase.kind}`);
  }

  return phase.preview;
}

/** Narrow one phase to the receipt arm, failing the test when it is not one. */
function receiptOf(phase: CompactionPhase) {
  if (phase.kind !== "receipt") {
    throw new Error(`expected a receipt, got ${phase.kind}`);
  }

  return phase.receipt;
}

/** Narrow one phase to the failed arm, failing the test when it is not one. */
function failureOf(phase: CompactionPhase) {
  if (phase.kind !== "failed") {
    throw new Error(`expected a failure, got ${phase.kind}`);
  }

  return phase.failure;
}

describe("compaction preview", () => {
  it("keeps the stable boundary identity and reads older previews without it", () => {
    const withIdentity = previewOf(parseCompactionPrepareReply(prepared(report())));
    const withoutIdentity = previewOf(
      parseCompactionPrepareReply(
        prepared(report({ blocks: [block({ boundary_message_id: "" })] })),
      ),
    );

    expect(withIdentity.blocks[0]?.boundaryMessageId).toBe("ui-msg-1");
    expect(withoutIdentity.blocks[0]).not.toHaveProperty("boundaryMessageId");
  });

  it("reports an empty row table as nothing to compact even though the engine succeeded", () => {
    const phase = parseCompactionPrepareReply(
      prepared(report({ blocks: [], numbered_blocks: 0, overview: "" })),
    );
    const failure = failureOf(phase);

    expect(failure.kind).toBe("nothing-to-compact");
    expect(failure.commandCode).toBeNull();
    expect(failure.engineText).toBeNull();
  });

  it("keeps the handle a zero-row success leaves pending, so it can be released", () => {
    const phase = parseCompactionPrepareReply(
      prepared(report({ blocks: [], numbered_blocks: 0, overview: "" }), "prep-zero"),
    );
    const failure = failureOf(phase);

    // The kind is still the outcome the panel draws: one state, not an empty
    // picker. The handle travels beside it because the engine is holding it.
    expect(failure.kind).toBe("nothing-to-compact");
    expect(failure.pendingPrepareId).toBe("prep-zero");
  });

  it("names no pending handle when the engine refused with nothing to trim", () => {
    const failure = failureOf(
      parseCompactionPrepareReply(
        refused("Nothing to trim: this conversation is too short to summarize."),
      ),
    );

    // The refusal spelling never carried a handle, so there is nothing to release.
    expect(failure.kind).toBe("nothing-to-compact");
    expect(failure.pendingPrepareId).toBeUndefined();
  });

  it("refuses a row whose own number is not a whole number at or above one", () => {
    for (const index of [0, -1, 1.5]) {
      const phase = parseCompactionPrepareReply(
        prepared(report({ blocks: [block({ index })], suggestion_index: index })),
      );

      expect(failureOf(phase).kind, `index ${String(index)}`).toBe("unknown");
    }
  });

  it("refuses a table that numbers two rows the same", () => {
    const phase = parseCompactionPrepareReply(
      prepared(
        report({
          blocks: [block({ index: 1 }), block({ index: 1, title: "Another row" })],
          suggestion_index: 1,
        }),
      ),
    );

    // A commit names a row by its number, so a repeated number makes the request
    // ambiguous; the whole reply is unreadable rather than a table with a pick
    // that cannot be sent.
    expect(failureOf(phase).kind).toBe("unknown");
  });

  it("refuses counts that are not whole numbers at or above zero", () => {
    const unreadable = [
      { message_count: 2.5 },
      { message_count: -1 },
      { tokens: 456.5 },
      { tokens: -1 },
    ];

    for (const overrides of unreadable) {
      const phase = parseCompactionPrepareReply(prepared(report({ blocks: [block(overrides)] })));

      expect(failureOf(phase).kind, JSON.stringify(overrides)).toBe("unknown");
    }
  });

  it("still reads a well-formed table, including its lowest legal counts", () => {
    const preview = previewOf(
      parseCompactionPrepareReply(
        prepared(
          report({
            blocks: [
              block({ index: 1, title: "Session start and greeting", message_count: 0, tokens: 0 }),
              block({ index: 2, title: "Double bass background", message_count: 5, tokens: 900 }),
            ],
            suggestion_index: 2,
          }),
        ),
      ),
    );

    expect(preview.blocks.map((row) => row.index)).toEqual([1, 2]);
    expect(preview.blocks[0]?.messageCount).toBe(0);
    expect(preview.blocks[0]?.tokens).toBe(0);
    expect(preview.suggestionIndex).toBe(2);
  });

  it("reports both of the engine's nothing-to-trim sentences as the same outcome", () => {
    const tooShort =
      "Nothing to trim: this conversation is too short to summarize. Nothing was written.";
    const alreadyWhole = "Nothing to trim: the newest messages are already the whole context.";

    const shortFailure = failureOf(parseCompactionPrepareReply(refused(tooShort)));
    const wholeFailure = failureOf(parseCompactionPrepareReply(refused(alreadyWhole)));

    expect(shortFailure.kind).toBe("nothing-to-compact");
    expect(wholeFailure.kind).toBe("nothing-to-compact");
    expect(shortFailure.engineText).toBe(tooShort);
    expect(wholeFailure.engineText).toBe(alreadyWhole);
  });

  it("reports a cancelled run as an outcome rather than an unknown failure", () => {
    const sentence = "Cancelled: the context is unchanged.";
    const failure = failureOf(parseCompactionPrepareReply(refused(sentence)));

    expect(failure.kind).toBe("cancelled");
    expect(failure.engineText).toBe(sentence);
  });

  it("numbers the rows by their own index, not by the counted total", () => {
    const blocks = [
      block({ index: 1, title: "Session start and greeting" }),
      block({ index: 2, title: "Double bass background" }),
      block({ index: 3, title: "Kyoto garden trip planning" }),
      block({ index: 4, title: "Database administrator work" }),
    ];
    const preview = previewOf(
      parseCompactionPrepareReply(
        prepared(report({ blocks, numbered_blocks: 1, suggestion_index: 1 })),
      ),
    );

    expect(preview.blocks.map((row) => row.index)).toEqual([1, 2, 3, 4]);
    expect(preview.blocks).toHaveLength(4);
  });

  it("keeps a null title and creator instead of an empty string", () => {
    const preview = previewOf(
      parseCompactionPrepareReply(
        prepared(
          report({
            blocks: [
              block({
                index: 2,
                title: null,
                created_by: null,
                message_count: 6,
              }),
            ],
          }),
        ),
      ),
    );

    expect(preview.blocks[0]?.title).toBeNull();
    expect(preview.blocks[0]?.createdBy).toBeNull();
  });

  it("marks only a row with at most one message as sparse", () => {
    const preview = previewOf(
      parseCompactionPrepareReply(
        prepared(
          report({
            blocks: [
              block({ index: 1, message_count: 0 }),
              block({ index: 2, message_count: 1 }),
              block({ index: 3, message_count: 2 }),
            ],
          }),
        ),
      ),
    );

    expect(preview.blocks.map((row) => row.sparse)).toEqual([true, true, false]);
  });

  it("offers the engine's default pick only when the table has that row", () => {
    const blocks = [block({ index: 1 }), block({ index: 2 }), block({ index: 3 })];

    const outside = previewOf(
      parseCompactionPrepareReply(prepared(report({ blocks, suggestion_index: 99 }))),
    );
    const inside = previewOf(
      parseCompactionPrepareReply(prepared(report({ blocks, suggestion_index: 2 }))),
    );

    expect(outside.suggestionIndex).toBeNull();
    expect(inside.suggestionIndex).toBe(2);
  });

  it("keeps an unreadable answer as an unknown failure instead of throwing", () => {
    expect(failureOf(parseCompactionPrepareReply(answered(undefined))).kind).toBe("unknown");
    expect(failureOf(parseCompactionPrepareReply(answered({}))).kind).toBe("unknown");
  });
});

describe("compaction receipt", () => {
  /** The applied block the engine sent for a commit that kept the picked row. */
  const applied = {
    executed: true,
    kept_topic: "Double bass background",
    folded_topics: ["Session start and greeting"],
    messages_before: 8,
    messages_after: 7,
  };

  /** A commit answer whose table still holds both rows. */
  function committed(appliedBlock: Record<string, unknown>): CommandReply {
    return answered({
      topic_report: report({
        blocks: [
          block({ index: 1, title: "Session start and greeting" }),
          block({ index: 2, title: "Double bass background" }),
        ],
        applied: appliedBlock,
      }),
    });
  }

  it("reports exactly the five receipt facts and nothing else", () => {
    const receipt = receiptOf(parseCompactionCommitReply(committed(applied), 2));

    expect(Object.keys(receipt).sort()).toEqual([
      "executed",
      "foldedTopics",
      "messagesAfter",
      "messagesBefore",
      "requestedTitle",
    ]);
    expect(receipt.executed).toBe(true);
    expect(receipt.requestedTitle).toBe("Double bass background");
    expect(receipt.foldedTopics).toEqual(["Session start and greeting"]);
    expect(receipt.messagesBefore).toBe(8);
    expect(receipt.messagesAfter).toBe(7);
  });

  it("expresses an unexecuted commit as a receipt, with its stated zeros kept", () => {
    const receipt = receiptOf(
      parseCompactionCommitReply(
        committed({
          executed: false,
          kept_topic: null,
          folded_topics: [],
          messages_before: 0,
          messages_after: 0,
        }),
        null,
      ),
    );

    expect(receipt.executed).toBe(false);
    expect(receipt.foldedTopics).toEqual([]);
    expect(receipt.messagesBefore).toBe(0);
    expect(receipt.messagesAfter).toBe(0);
    expect(receipt.requestedTitle).toBeNull();
  });

  it("never presents the engine's kept topic as where retained content starts", () => {
    // The measured case: the kept topic is also the only folded topic, so
    // treating it as a retained start would contradict the folded list.
    const receipt = receiptOf(
      parseCompactionCommitReply(
        committed({
          executed: true,
          kept_topic: "Session start and greeting",
          folded_topics: ["Session start and greeting"],
          messages_before: 8,
          messages_after: 8,
        }),
        null,
      ),
    );

    expect(receipt.requestedTitle).toBeNull();
    expect(receipt).not.toHaveProperty("keptTopic");
    expect(Object.values(receipt)).not.toContain("kept_topic");
  });

  it("leaves facts the answer omitted as null rather than filling them in", () => {
    const receipt = receiptOf(
      parseCompactionCommitReply(
        answered({
          topic_report: report({
            blocks: [],
            applied: { executed: true },
          }),
        }),
        null,
      ),
    );

    expect(receipt.executed).toBe(true);
    expect(receipt.foldedTopics).toBeNull();
    expect(receipt.messagesBefore).toBeNull();
    expect(receipt.messagesAfter).toBeNull();
    expect(receipt.requestedTitle).toBeNull();
  });

  it("treats an answer without an executed fact as an unknown failure", () => {
    const phase = parseCompactionCommitReply(
      answered({ topic_report: report({ applied: { folded_topics: [] } }) }),
      null,
    );

    expect(failureOf(phase).kind).toBe("unknown");
  });
});

describe("compaction failure classification", () => {
  it("classifies an expired handle and keeps the engine's sentence verbatim", () => {
    const failure = failureOf(parseCompactionCommitReply(refused(EXPIRED), 1));

    expect(failure.kind).toBe("prepare-expired");
    expect(failure.commandCode).toBe("REJECTED");
    expect(failure.engineText).toBe(EXPIRED);
  });

  it("classifies a commit that named a row outside the table", () => {
    const failure = failureOf(parseCompactionCommitReply(refused(OUT_OF_RANGE), 999));

    expect(failure.kind).toBe("block-index-out-of-range");
    expect(failure.engineText).toBe(OUT_OF_RANGE);
  });

  it("classifies a runtime that cannot compact", () => {
    const missing = failureOf(parseCompactionPrepareReply(refused(NOT_SUPPORTED)));
    const unimplemented = failureOf(
      parseCompactionPrepareReply(refused(BACKEND_WITHOUT_COMPACTION)),
    );

    expect(missing.kind).toBe("backend-unsupported");
    expect(unimplemented.kind).toBe("backend-unsupported");
    expect(missing.engineText).toBe(NOT_SUPPORTED);
    expect(unimplemented.engineText).toBe(BACKEND_WITHOUT_COMPACTION);
  });

  it("classifies a conversation that already has a run in flight", () => {
    const failure = failureOf(parseCompactionPrepareReply(refused(BUSY)));

    expect(failure.kind).toBe("busy");
    expect(failure.engineText).toBe(BUSY);
  });

  it("leaves an unrecognised refusal unknown and still quotes it", () => {
    const sentence = "the summarizer provider refused the call: rate limited";
    const failure = failureOf(parseCompactionPrepareReply(refused(sentence)));

    expect(failure.kind).toBe("unknown");
    expect(failure.engineText).toBe(sentence);
  });

  it("prefers the engine sentence the reply carries directly over the folded detail", () => {
    const failure = failureOf(
      parseCompactionPrepareReply({
        ok: false,
        code: "REJECTED",
        detail: "the engine refused request p-1a2b3c: something else entirely",
        engineText: EXPIRED,
      }),
    );

    expect(failure.kind).toBe("prepare-expired");
    expect(failure.engineText).toBe(EXPIRED);
  });

  it("keeps a failure that carries no engine sentence free of invented text", () => {
    const failure = failureOf(
      parseCompactionPrepareReply({ ok: false, code: "TIMEOUT", detail: "timed out" }),
    );

    expect(failure.kind).toBe("unknown");
    expect(failure.engineText).toBeNull();
    expect(failure.commandCode).toBe("TIMEOUT");
  });

  it("never classifies an engine sentence as the client's own refusal", () => {
    // `no-row-chosen` names a call this side declined to send, so no engine
    // sentence can ever produce it. Every sentence the classifier knows, plus an
    // unrecognised one, must land somewhere else.
    const sentences = [
      EXPIRED,
      OUT_OF_RANGE,
      NOT_SUPPORTED,
      BACKEND_WITHOUT_COMPACTION,
      BUSY,
      "Nothing to trim: the conversation is too short to summarize. Nothing was written.",
      "Cancelled: the context is unchanged.",
      "the summarizer provider refused the call: rate limited",
    ];

    for (const sentence of sentences) {
      expect(failureOf(parseCompactionPrepareReply(refused(sentence))).kind, sentence).not.toBe(
        "no-row-chosen",
      );
    }

    expect(COMPACTION_FAILURE_KINDS).toContain("no-row-chosen");
  });
});

describe("compaction cancel", () => {
  it("returns to idle when the preview was dropped", () => {
    expect(parseCompactionCancelReply(answered({ cancelled: true }))).toEqual({ kind: "idle" });
  });

  it("reads a cancelled:false answer as an expired handle", () => {
    const failure = failureOf(parseCompactionCancelReply(answered({ cancelled: false })));

    expect(failure.kind).toBe("prepare-expired");
    expect(failure.commandCode).toBeNull();
    expect(failure.engineText).toBeNull();
  });

  it("classifies a refused cancel with the same vocabulary", () => {
    const failure = failureOf(parseCompactionCancelReply(refused(EXPIRED)));

    expect(failure.kind).toBe("prepare-expired");
    expect(failure.engineText).toBe(EXPIRED);
  });
});
