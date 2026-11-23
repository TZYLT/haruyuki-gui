import { describe, expect, it } from "vitest";

import { createContentModel } from "./model.js";

/**
 * The case a reader reported: a step whose whole sentence arrives in pieces,
 * with no line break anywhere in it.
 *
 * The text below is the one from the run that reproduced the defect, so the test
 * fails if the scanner starts holding whole sentences again.
 */
const STEP_TEXT = "**【消息 1】** 文件建好，26 字节。第二步：追加并回读。";

/** One delta frame as the engine sends them. */
function frame(runSeq: number, text: string) {
  return {
    kind: "message.delta" as const,
    conversationId: "conv-1",
    messageId: "ui-msg-114",
    runId: "run-1",
    runSeq,
    text,
    parts: [{ type: "text", text }],
    first: runSeq === 1,
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    at: runSeq,
  };
}

describe("a step with no line break in it", () => {
  it("draws its text while the step is still streaming", () => {
    const model = createContentModel();
    let drawn = 0;

    for (let index = 0, seq = 1; index < STEP_TEXT.length; index += 4, seq += 1) {
      const out = model.ingest(frame(seq, STEP_TEXT.slice(index, index + 4)));
      drawn += out.reduce((total, update) => total + update.upserts.length, 0);
    }

    // Before the fix this was zero for the whole step: every piece stayed in the
    // scanner's tail until the message closed.
    expect(drawn).toBeGreaterThan(0);
  });

  it("still shows the whole sentence once the step is over", () => {
    const model = createContentModel();

    for (let index = 0, seq = 1; index < STEP_TEXT.length; index += 4, seq += 1) {
      model.ingest(frame(seq, STEP_TEXT.slice(index, index + 4)));
    }

    const closed = model.ingest({
      kind: "message.complete",
      conversationId: "conv-1",
      messageId: "ui-msg-114",
      runId: "run-1",
      textLength: STEP_TEXT.length,
      incomplete: false,
      authorAgentId: "agent-1",
      runtimeAgentId: "agent-1",
      subagentId: null,
      at: 99,
    });

    const texts = closed
      .flatMap((update) => update.upserts)
      .filter((block) => block.type === "text")
      .map((block) => block.text);

    expect(texts.join("")).toContain(STEP_TEXT.slice(0, 10));
  });
});
