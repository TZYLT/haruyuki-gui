/**
 * Naming a numbered compaction cut point, and finding its row again.
 *
 * The fixtures are the shapes the two surfaces really exchange: a topic index
 * whose first block is the context's own start (the one a page drops when it
 * draws dividers), a preview whose rows are renumbered by the summarizer, and
 * the refusals that stand in for an answer nobody received. Every case here is
 * synthetic data; none of them claims a live engine was read.
 */

import { describe, expect, it } from "vitest";

import type { TopicBlockView } from "../conversation/topics.js";

import type { CompactionBlockView } from "./types.js";
import {
  TOPIC_SELECTION_FAILURE_CODES,
  locateTopicSelectionRow,
  revalidateTopicSelection,
  selectTopicBlock,
  type TopicBlockSelection,
  type TopicIndexReading,
  type TopicRowOutcome,
  type TopicSelectionFailure,
  type TopicSelectionOutcome,
} from "./topic-selection.js";

/** One topic block, as the parser hands it back: oldest first, engine-numbered. */
function topicBlock(
  index: number,
  boundaryMessageId: string,
  title: string | null = null,
): TopicBlockView {
  return {
    index,
    title,
    markerId: null,
    boundaryMessageId,
    anchorMessageId: null,
    startIndex: 0,
    endIndex: 0,
    messageCount: 2,
    tokens: 120,
    startsAt: "2026-02-03T04:05:06.000Z",
  };
}

/** One preview row, carrying the identity the engine named for the block it keeps. */
function previewRow(
  index: number,
  boundaryMessageId?: string,
  title: string | null = null,
): CompactionBlockView {
  return {
    index,
    ...(boundaryMessageId === undefined ? {} : { boundaryMessageId }),
    title,
    createdBy: null,
    messageCount: 2,
    tokens: 120,
    startsAt: "2026-02-03T04:05:06.000Z",
    sparse: false,
  };
}

/** The context's first message: the whole-context block keeps it. */
const CONTEXT_START = topicBlock(1, "m-1");

/** A topic that ends at the second block. */
const INTRO = topicBlock(2, "m-5", "Intro");

/** A topic that ends at the third block. */
const DESIGN = topicBlock(3, "m-9", "Design");

/** The trailing, still-open topic. */
const OPEN = topicBlock(4, "m-14");

const INDEX: readonly TopicBlockView[] = [CONTEXT_START, INTRO, DESIGN, OPEN];

const READ: TopicIndexReading = { kind: "read", blocks: INDEX };

/** The refusal a shell passes on when the topic query itself did not answer. */
const UNREADABLE = "the engine declined to list topics: backend unavailable";

const UNAVAILABLE: TopicIndexReading = { kind: "unavailable", engineText: UNREADABLE };

/** @param outcome any outcome under test @returns its failure, asserting it is a refusal */
function failureOf(outcome: TopicSelectionOutcome | TopicRowOutcome): TopicSelectionFailure {
  if (outcome.kind !== "refused") throw new Error("expected a refusal");

  return outcome.failure;
}

/** @param outcome any outcome under test @returns its selection, asserting it is one */
function selectionOf(outcome: TopicSelectionOutcome): TopicBlockSelection {
  if (outcome.kind !== "selected") throw new Error("expected a selection");

  return outcome.selection;
}

describe("selectTopicBlock", () => {
  it("names the whole-context block for number 1", () => {
    const selection = selectionOf(selectTopicBlock(READ, 1));

    expect(selection).toEqual({ number: 1, boundaryMessageId: "m-1" });
  });

  it("names the block at a middle number, identity included", () => {
    expect(selectionOf(selectTopicBlock(READ, 3))).toEqual({
      number: 3,
      boundaryMessageId: "m-9",
    });
  });

  it("names the trailing open topic at the last number", () => {
    expect(selectionOf(selectTopicBlock(READ, 4)).boundaryMessageId).toBe("m-14");
  });

  it("carries only the two fields a panel selection has", () => {
    const selection = selectionOf(selectTopicBlock(READ, 2));

    expect(Object.keys(selection).sort()).toEqual(["boundaryMessageId", "number"]);
  });

  it("refuses a number below one", () => {
    const failure = failureOf(selectTopicBlock(READ, 0));

    expect(failure.code).toBe("out-of-range");
    expect(failure.number).toBe(0);
    expect(failure.blockCount).toBe(4);
  });

  it("refuses a fractional number", () => {
    expect(failureOf(selectTopicBlock(READ, 1.5)).code).toBe("out-of-range");
  });

  it("refuses a number past the last block, naming the count", () => {
    const failure = failureOf(selectTopicBlock(READ, 5));

    expect(failure.code).toBe("out-of-range");
    expect(failure.blockCount).toBe(4);
  });

  it("refuses any number when the index has no blocks", () => {
    const failure = failureOf(selectTopicBlock({ kind: "read", blocks: [] }, 1));

    expect(failure.code).toBe("out-of-range");
    expect(failure.blockCount).toBe(0);
  });

  it("refuses when the query itself did not answer, quoting the engine", () => {
    const failure = failureOf(selectTopicBlock(UNAVAILABLE, 1));

    expect(failure.code).toBe("topic-list-unavailable");
    expect(failure.engineText).toBe(UNREADABLE);
    expect(failure.blockCount).toBeNull();
  });

  it("keeps an empty index apart from an unanswered query", () => {
    const empty = selectTopicBlock({ kind: "read", blocks: [] }, 1);

    expect(failureOf(empty).code).toBe("out-of-range");
  });

  it("refuses a table whose rows share one identity", () => {
    const duplicated: readonly TopicBlockView[] = [
      CONTEXT_START,
      INTRO,
      { ...DESIGN, boundaryMessageId: "m-5" },
      OPEN,
    ];

    const failure = failureOf(selectTopicBlock({ kind: "read", blocks: duplicated }, 2));

    expect(failure.code).toBe("duplicate-identity");
    expect(failure.boundaryMessageId).toBe("m-5");
    expect(failure.matches).toEqual([2, 3]);
  });

  it("refuses number 1 when the context's first identity cannot be read", () => {
    const unreadable: readonly TopicBlockView[] = [
      { ...CONTEXT_START, boundaryMessageId: "" },
      INTRO,
    ];

    expect(failureOf(selectTopicBlock({ kind: "read", blocks: unreadable }, 1)).code).toBe(
      "first-block",
    );
  });

  it("refuses a later row that carries no identity", () => {
    const unreadable: readonly TopicBlockView[] = [
      CONTEXT_START,
      { ...INTRO, boundaryMessageId: "  " },
    ];

    expect(failureOf(selectTopicBlock({ kind: "read", blocks: unreadable }, 2)).code).toBe(
      "unidentified",
    );
  });

  it("never returns a selection beside a refusal", () => {
    const outcome = selectTopicBlock(READ, 9);

    expect(outcome.kind).toBe("refused");
    expect(outcome).not.toHaveProperty("selection");
  });
});

describe("revalidateTopicSelection", () => {
  const DESIGN_SELECTION: TopicBlockSelection = { number: 3, boundaryMessageId: "m-9" };

  it("accepts a selection the list still states", () => {
    expect(selectionOf(revalidateTopicSelection(READ, DESIGN_SELECTION))).toEqual(DESIGN_SELECTION);
  });

  it("refuses when the identity is gone", () => {
    const fewer: readonly TopicBlockView[] = [CONTEXT_START, INTRO, OPEN];

    const failure = failureOf(
      revalidateTopicSelection({ kind: "read", blocks: fewer }, DESIGN_SELECTION),
    );

    expect(failure.code).toBe("list-changed");
    expect(failure.boundaryMessageId).toBe("m-9");
    expect(failure.blockCount).toBe(3);
  });

  it("refuses when the identity now sits at another number", () => {
    const renumbered: readonly TopicBlockView[] = [
      CONTEXT_START,
      INTRO,
      DESIGN,
      OPEN,
      topicBlock(5, "m-20", "Late"),
    ];
    const shifted: TopicBlockSelection = { number: 2, boundaryMessageId: "m-9" };

    const failure = failureOf(
      revalidateTopicSelection({ kind: "read", blocks: renumbered }, shifted),
    );

    expect(failure.code).toBe("list-changed");
    expect(failure.matches).toEqual([3]);
  });

  it("refuses a selection without an identity", () => {
    const failure = failureOf(
      revalidateTopicSelection(READ, { number: 2, boundaryMessageId: " " }),
    );

    expect(failure.code).toBe("unidentified");
  });

  it("refuses a number that is not 1-based", () => {
    const failure = failureOf(
      revalidateTopicSelection(READ, { number: 0, boundaryMessageId: "m-5" }),
    );

    expect(failure.code).toBe("out-of-range");
    expect(failure.blockCount).toBe(4);
  });

  it("refuses when the re-read query did not answer", () => {
    const failure = failureOf(revalidateTopicSelection(UNAVAILABLE, DESIGN_SELECTION));

    expect(failure.code).toBe("topic-list-unavailable");
    expect(failure.boundaryMessageId).toBe("m-9");
    expect(failure.engineText).toBe(UNREADABLE);
  });

  it("refuses a re-read table that repeats an identity", () => {
    const duplicated: readonly TopicBlockView[] = [
      CONTEXT_START,
      INTRO,
      { ...DESIGN, boundaryMessageId: "m-5" },
    ];

    expect(
      failureOf(revalidateTopicSelection({ kind: "read", blocks: duplicated }, DESIGN_SELECTION))
        .code,
    ).toBe("duplicate-identity");
  });
});

describe("locateTopicSelectionRow", () => {
  const DESIGN_SELECTION: TopicBlockSelection = { number: 3, boundaryMessageId: "m-9" };

  it("finds the row by identity after the preview renumbered the table", () => {
    const preview = [previewRow(2, "m-1"), previewRow(3, "m-5"), previewRow(7, "m-9")];

    const outcome = locateTopicSelectionRow(preview, DESIGN_SELECTION);

    expect(outcome).toEqual({ kind: "row", index: 7 });
  });

  it("finds the whole-context row for number 1", () => {
    const preview = [previewRow(5, "m-1"), previewRow(6, "m-5")];

    expect(locateTopicSelectionRow(preview, { number: 1, boundaryMessageId: "m-1" })).toEqual({
      kind: "row",
      index: 5,
    });
  });

  it("refuses when the named row is no longer in the preview", () => {
    const preview = [previewRow(1, "m-1"), previewRow(2, "m-5")];

    const failure = failureOf(locateTopicSelectionRow(preview, DESIGN_SELECTION));

    expect(failure.code).toBe("list-changed");
    expect(failure.blockCount).toBe(2);
  });

  it("reports the whole-context row missing as that, not as a generic change", () => {
    const preview = [previewRow(1, "m-5"), previewRow(2, "m-9")];

    const failure = failureOf(
      locateTopicSelectionRow(preview, { number: 1, boundaryMessageId: "m-1" }),
    );

    expect(failure.code).toBe("first-block");
  });

  it("refuses a preview that projects no identity at all", () => {
    const preview = [previewRow(1), previewRow(2)];

    expect(failureOf(locateTopicSelectionRow(preview, DESIGN_SELECTION)).code).toBe("unidentified");
  });

  it("refuses a preview whose rows share one identity", () => {
    const preview = [previewRow(1, "m-1"), previewRow(2, "m-9"), previewRow(3, "m-9")];

    const failure = failureOf(locateTopicSelectionRow(preview, DESIGN_SELECTION));

    expect(failure.code).toBe("duplicate-identity");
    expect(failure.matches).toEqual([2, 3]);
  });

  it("refuses an empty preview", () => {
    const failure = failureOf(locateTopicSelectionRow([], DESIGN_SELECTION));

    expect(failure.code).toBe("list-changed");
    expect(failure.blockCount).toBe(0);
  });

  it("refuses a selection whose number is not 1-based", () => {
    const failure = failureOf(
      locateTopicSelectionRow([previewRow(1, "m-1")], { number: -1, boundaryMessageId: "m-1" }),
    );

    expect(failure.code).toBe("out-of-range");
  });

  it("refuses a selection without an identity", () => {
    const failure = failureOf(
      locateTopicSelectionRow([previewRow(1, "m-1")], { number: 1, boundaryMessageId: "" }),
    );

    expect(failure.code).toBe("unidentified");
  });

  it("refuses a matched row whose own number cannot be sent back", () => {
    const preview = [previewRow(0, "m-9")];

    expect(failureOf(locateTopicSelectionRow(preview, DESIGN_SELECTION)).code).toBe("unidentified");
  });

  it("never returns a row beside a refusal", () => {
    const outcome = locateTopicSelectionRow([previewRow(1, "m-1")], DESIGN_SELECTION);

    expect(outcome.kind).toBe("refused");
    expect(outcome).not.toHaveProperty("index");
  });
});

describe("a numbered request from the read index to the answered preview", () => {
  it("keeps one identity across the preview's renumbering", () => {
    const selected = selectionOf(selectTopicBlock(READ, 3));

    expect(selected).toEqual({ number: 3, boundaryMessageId: "m-9" });

    const rechecked = revalidateTopicSelection(READ, selected);

    expect(selectionOf(rechecked)).toEqual(selected);

    const preview = [previewRow(1, "m-1"), previewRow(4, "m-5"), previewRow(9, "m-9")];

    expect(locateTopicSelectionRow(preview, selected)).toEqual({ kind: "row", index: 9 });
  });

  it("does not fall back to the compression rate's suggestion", () => {
    const preview = [previewRow(1, "m-1"), previewRow(2, "m-5")];
    const selected: TopicBlockSelection = { number: 4, boundaryMessageId: "m-14" };

    const outcome = locateTopicSelectionRow(preview, selected);

    expect(outcome.kind).toBe("refused");
    expect(failureOf(outcome).code).toBe("list-changed");
  });
});

describe("the failure set", () => {
  it("is the closed set a caller can switch on", () => {
    expect([...TOPIC_SELECTION_FAILURE_CODES]).toEqual([
      "topic-list-unavailable",
      "out-of-range",
      "first-block",
      "duplicate-identity",
      "list-changed",
      "unidentified",
    ]);
  });
});
