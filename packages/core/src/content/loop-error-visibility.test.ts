/**
 * A terminal `loop_error` is the turn's ending, and a non-terminal one is not.
 *
 * Splitting these out of the facade suite keeps one responsibility per file: the
 * facade test pins dispatch, and this one pins the visibility rule that a failed
 * turn with a local fault depends on. The engine sends that fault as a terminal
 * `loop_error` and nothing else, so if this rule is wrong the reader sees a turn
 * that stopped for no stated reason.
 */

import type { Block } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import type { MergerChange } from "../merge/types.js";
import { createContentModel, TERMINAL_LOOP_ERROR_SOURCE } from "./model.js";

type Final = Extract<MergerChange, { kind: "message.final" }>;

/** One whole message handed to the model, as the merger emits it. */
function final(messageId: string, messageType: string, body: unknown): Final {
  return {
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    conversationId: "c-ada",
    at: 1,
    kind: "message.final",
    messageId,
    runId: "run-1",
    messageType,
    body,
  };
}

/** The blocks one ingest emitted. */
function blocksOf(updates: readonly { readonly upserts: readonly Block[] }[]): readonly Block[] {
  return updates.flatMap((update) => update.upserts);
}

/** The single block one ingest emitted. */
function onlyBlock(updates: readonly { readonly upserts: readonly Block[] }[]): Block {
  const blocks = blocksOf(updates);
  expect(blocks).toHaveLength(1);

  return blocks[0] as Block;
}

/** One block narrowed to the error arm. */
function errorBlockOf(block: Block): Extract<Block, { type: "error" }> {
  if (block.type !== "error") {
    throw new Error(`expected an error block, got ${block.type}`);
  }

  return block;
}

describe("loop error visibility", () => {
  it("keeps a non-terminal loop error out of the transcript", () => {
    const model = createContentModel();

    // A recoverable loop notice is the engine saying it is still trying. It
    // must not become a card: the reader would see a failure that was already
    // recovered from, and a retried turn would stack them.
    expect(
      model.ingest(
        final("m-loop", "loop_error", {
          message_type: "loop_error",
          message: "Provider is not configured: deepseek",
          stop_reason: "llm_api_error",
          is_terminal: false,
        }),
      ),
    ).toEqual([]);
    expect(model.stats().unknownBlocks).toBe(0);
    expect(model.stats().blocksEmitted).toBe(0);
  });

  it("draws a terminal loop error as the engine's own sentence", () => {
    const model = createContentModel();
    const message = "env: failed to run command '.git/hooks/pre-commit': Permission denied";

    // The turn ended and this frame is the only carrier of why. Nothing else
    // reaches the reader for a local environment fault, so dropping it leaves a
    // failed turn with no visible reason at all.
    const block = errorBlockOf(
      onlyBlock(
        model.ingest(
          final("m-loop", "loop_error", {
            message_type: "loop_error",
            message,
            stop_reason: "error",
            is_terminal: true,
          }),
        ),
      ),
    );

    // Verbatim, and the engine's stop reason as the type: a sentence rewritten
    // here could not be matched against a log or a report.
    expect(block.message).toBe(message);
    expect(block.errorType).toBe("error");
    expect(block.id).toBe("m-loop:error:0");
    // The marker, not the stop reason: a surface uses this to tell a terminal
    // loop error from an ordinary error that happens to say "error" too. It has
    // to survive `sanitizeBlock`, which rebuilds an error block field by field,
    // because the page only ever receives the sanitised block.
    expect(block.source).toBe(TERMINAL_LOOP_ERROR_SOURCE);
    expect(TERMINAL_LOOP_ERROR_SOURCE).toBe("terminal-loop-error");
    expect(model.stats().unknownBlocks).toBe(0);
  });

  it("leaves an ordinary error unmarked", () => {
    const model = createContentModel();

    // The field is provenance, not a general error flag: an error message is not
    // a terminal loop error, so it must come out with no source at all rather
    // than a null one a reader could mistake for an answer.
    const block = errorBlockOf(
      onlyBlock(
        model.ingest(
          final("m-err", "error_message", {
            message_type: "error_message",
            message: "the provider rejected the request",
            error_type: "llm_error",
            run_id: "run-1",
          }),
        ),
      ),
    );

    expect(block.message).toBe("the provider rejected the request");
    expect(block.errorType).toBe("llm_error");
    expect("source" in block).toBe(false);
  });
});
