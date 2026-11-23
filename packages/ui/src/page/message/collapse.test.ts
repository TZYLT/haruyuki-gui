/**
 * The collapse decision, driven without a component.
 *
 * Two contracts live here and each has a mutation that turns a test red:
 *
 * - **The threshold is about lines, and only lines.** An answer just under the
 *   limit is drawn whole with no control in the DOM; an answer just over it is
 *   drawn as a stub that reports how much it hid. A one-line wall of text is not
 *   collapsed, because a character count is a different rule.
 * - **The round trip is lossless.** Expanded content is the input string itself,
 *   not a re-join of pieces, so expanding then collapsing then expanding returns
 *   the identical text even with blank lines, trailing whitespace, a fenced code
 *   block and a single very long line in the body.
 *
 * The threshold is imported rather than written out. A test that spelled the
 * number would pass after somebody changed the product rule and the code to a new
 * number together; this file would then be asserting an old decision while
 * looking like it asserted the current one. Every boundary below is expressed as
 * `COLLAPSE_LINE_THRESHOLD` or an offset from it, so changing the constant once
 * moves the whole suite with it.
 */

import { describe, expect, it } from "vitest";

import {
  COLLAPSE_LINE_THRESHOLD,
  countContentLines,
  decideCollapse,
  withExpanded,
  type CollapseDecision,
  type ExpandedMessageIds,
} from "./collapse.js";

/** No message has been expanded by the reader. */
const NOTHING_EXPANDED: ExpandedMessageIds = new Set<string>();

/**
 * Build content of exactly `lineCount` non-blank lines.
 *
 * @param lineCount how many lines to produce
 * @returns newline-joined content, with no trailing terminator
 */
function bodyOf(lineCount: number): string {
  return Array.from({ length: lineCount }, (_, index) => `line ${index + 1}`).join("\n");
}

/**
 * The decision for one message, with no explicit expansion.
 *
 * @param content the block's content
 * @param messageId the message it belongs to
 * @returns what the renderer would draw
 */
function decideOpen(content: string, messageId = "message-1"): CollapseDecision {
  return decideCollapse({ content, messageId, expandedMessageIds: NOTHING_EXPANDED });
}

describe("countContentLines", () => {
  it("counts source lines, not wrapped ones", () => {
    expect(countContentLines("")).toBe(0);
    expect(countContentLines("one")).toBe(1);
    expect(countContentLines("one\ntwo")).toBe(2);
    expect(countContentLines("one\r\ntwo")).toBe(2);
  });

  it("does not count the segment after a final line terminator", () => {
    // "a\n" terminates the only line the author wrote. Counting the empty tail
    // would collapse a body exactly at the limit one line early.
    expect(countContentLines("one\n")).toBe(1);
    expect(countContentLines("one\n\n")).toBe(2);
    expect(countContentLines("one\r\n")).toBe(1);
  });

  it("counts a blank line in the middle, because the reader sees it", () => {
    expect(countContentLines("one\n\ntwo")).toBe(3);
  });
});

describe("decideCollapse at the threshold", () => {
  it("draws a body at the limit whole, with nothing extra", () => {
    const decision = decideOpen(bodyOf(COLLAPSE_LINE_THRESHOLD));

    expect(decision.kind).toBe("inline");
    expect(decision.totalLines).toBe(COLLAPSE_LINE_THRESHOLD);
  });

  it("collapses the first body over the limit and reports the hidden count", () => {
    const decision = decideOpen(bodyOf(COLLAPSE_LINE_THRESHOLD + 1));

    expect(decision.kind).toBe("collapsed");

    if (decision.kind !== "collapsed") throw new Error("expected a collapsed decision");

    expect(decision.totalLines).toBe(COLLAPSE_LINE_THRESHOLD + 1);
    expect(decision.hiddenLines).toBe(1);
    expect(countContentLines(decision.previewText)).toBe(COLLAPSE_LINE_THRESHOLD);
  });

  it("never reports a hidden count below one when it collapses", () => {
    for (const extra of [1, 2, 17]) {
      const decision = decideOpen(bodyOf(COLLAPSE_LINE_THRESHOLD + extra));

      if (decision.kind !== "collapsed") throw new Error("expected a collapsed decision");

      expect(decision.hiddenLines).toBe(extra);
    }
  });

  it("does not collapse one enormous paragraph", () => {
    // Long by any character measure and one line by this module's definition, so
    // it stays open on purpose. A character threshold would be a second product
    // rule wearing this one's name; see the module comment.
    const wall = "word ".repeat(4000).trim();
    const decision = decideOpen(wall);

    expect(countContentLines(wall)).toBe(1);
    expect(decision.kind).toBe("inline");
  });

  it("does not collapse a body of exactly the limit lines that ends with a newline", () => {
    const decision = decideOpen(`${bodyOf(COLLAPSE_LINE_THRESHOLD)}\n`);

    expect(decision.kind).toBe("inline");
  });
});

describe("decideCollapse at the sizes the product cares about", () => {
  /*
   * The boundary tests above deliberately move with the constant, so they cannot
   * notice a threshold that was changed to a number the product rule never meant.
   * These two are the other half of the pair: they are stated at realistic answer
   * sizes, not at offsets from the constant, so they pin the rule itself.
   *
   * Together they are the mutation check. Raise the constant to an implausible
   * value and the long answer stops collapsing -- a loaded answer that a reader
   * has to scroll through, which is the defect this module exists to prevent --
   * and this pair goes red while the boundary tests stay green.
   */

  it("collapses a long answer of realistic length", () => {
    // Well past any working limit and far short of a degenerate one: an answer a
    // reader would have to scroll through, which is the case the rule is for.
    const decision = decideOpen(bodyOf(120));

    expect(decision.kind).toBe("collapsed");
  });

  it("leaves a short answer alone", () => {
    expect(decideOpen(bodyOf(5)).kind).toBe("inline");
    expect(decideOpen("A single sentence answer.").kind).toBe("inline");
  });
});

describe("decideCollapse is lossless", () => {
  /**
   * A body that exercises every shape a naive slice would damage.
   *
   * The blank line and the whitespace-only line are newlines the reader sees; the
   * trailing spaces are content; the fence is a run of lines that must not be
   * split inside; and the long line is longer than any preview width, so a
   * character-based truncation would cut it in the middle.
   */
  const EDGE_CASE_BODY = [
    "Intro paragraph.",
    "",
    "   ",
    "Trailing spaces here   ",
    "```ts",
    "const answer = 42;",
    "```",
    "x".repeat(4000),
    ...Array.from({ length: COLLAPSE_LINE_THRESHOLD }, (_, index) => `line ${index + 1}`),
    "",
  ].join("\n");

  it("expands to the identical string, not a re-joined copy", () => {
    const expanded = decideCollapse({
      content: EDGE_CASE_BODY,
      messageId: "message-1",
      expandedMessageIds: withExpanded(NOTHING_EXPANDED, "message-1", true),
    });

    expect(expanded.kind).toBe("expanded");

    if (expanded.kind !== "expanded") throw new Error("expected an expanded decision");

    // Identity, not deep equality: no normalisation may happen on the way out.
    expect(expanded.text).toBe(EDGE_CASE_BODY);
  });

  it("returns the identical text after expanding, collapsing and expanding again", () => {
    const messageId = "message-1";
    const collapsedFirst = decideCollapse({
      content: EDGE_CASE_BODY,
      messageId,
      expandedMessageIds: NOTHING_EXPANDED,
    });

    if (collapsedFirst.kind !== "collapsed") throw new Error("expected a collapsed decision");

    const opened = decideCollapse({
      content: EDGE_CASE_BODY,
      messageId,
      expandedMessageIds: withExpanded(NOTHING_EXPANDED, messageId, true),
    });
    const collapsedAgain = decideCollapse({
      content: EDGE_CASE_BODY,
      messageId,
      expandedMessageIds: withExpanded(
        withExpanded(NOTHING_EXPANDED, messageId, true),
        messageId,
        false,
      ),
    });
    const openedAgain = decideCollapse({
      content: EDGE_CASE_BODY,
      messageId,
      expandedMessageIds: withExpanded(NOTHING_EXPANDED, messageId, true),
    });

    if (opened.kind !== "expanded") throw new Error("expected an expanded decision");
    if (collapsedAgain.kind !== "collapsed") throw new Error("expected a collapsed decision");
    if (openedAgain.kind !== "expanded") throw new Error("expected an expanded decision");

    // Both open views are the original string, and the stub is the same slice
    // both times: nothing accumulates state between the calls.
    expect(opened.text).toBe(EDGE_CASE_BODY);
    expect(openedAgain.text).toBe(EDGE_CASE_BODY);
    expect(collapsedAgain.previewText).toBe(collapsedFirst.previewText);
    expect(collapsedAgain.hiddenLines).toBe(collapsedFirst.hiddenLines);
  });

  it("cuts the stub on a line boundary and never mid-character", () => {
    const decision = decideOpen(EDGE_CASE_BODY);

    if (decision.kind !== "collapsed") throw new Error("expected a collapsed decision");

    expect(EDGE_CASE_BODY.startsWith(decision.previewText)).toBe(true);
    expect(countContentLines(decision.previewText)).toBe(COLLAPSE_LINE_THRESHOLD);
    expect(decision.previewText.endsWith("\n")).toBe(false);
    // The long line is inside the preview, so it kept its bytes and its spaces.
    expect(decision.previewText).toContain("x".repeat(4000));
    expect(decision.previewText).toContain("Trailing spaces here   ");
    // The fenced block starts before the cut, so the fence opening survived.
    expect(decision.previewText).toContain("```ts");
  });

  it("preserves CRLF content in the expanded view while slicing it on line boundaries", () => {
    const crlf = bodyOf(COLLAPSE_LINE_THRESHOLD + 3).replace(/\n/g, "\r\n");
    const expanded = decideCollapse({
      content: crlf,
      messageId: "message-1",
      expandedMessageIds: withExpanded(NOTHING_EXPANDED, "message-1", true),
    });
    const collapsed = decideOpen(crlf);

    if (expanded.kind !== "expanded") throw new Error("expected an expanded decision");
    if (collapsed.kind !== "collapsed") throw new Error("expected a collapsed decision");

    expect(expanded.text).toBe(crlf);
    expect(crlf.startsWith(collapsed.previewText)).toBe(true);
    expect(collapsed.previewText).not.toMatch(/\r?\n$/);
  });
});

describe("the expansion choice is explicit, per message and one-way", () => {
  it("keeps two consecutive long messages independent", () => {
    const first = bodyOf(COLLAPSE_LINE_THRESHOLD + 5);
    const second = bodyOf(COLLAPSE_LINE_THRESHOLD + 9);
    const expanded = withExpanded(NOTHING_EXPANDED, "message-1", true);

    expect(
      decideCollapse({ content: first, messageId: "message-1", expandedMessageIds: expanded }).kind,
    ).toBe("expanded");
    expect(
      decideCollapse({ content: second, messageId: "message-2", expandedMessageIds: expanded })
        .kind,
    ).toBe("collapsed");
  });

  it("does not mutate the set it was given", () => {
    const before = new Set<string>();
    const after = withExpanded(before, "message-1", true);

    expect(before.size).toBe(0);
    expect(after.has("message-1")).toBe(true);
    expect(after).not.toBe(before);
  });

  it("stays expanded while the content keeps arriving", () => {
    const messageId = "message-1";
    const expanded = withExpanded(NOTHING_EXPANDED, messageId, true);

    for (const extra of [1, 2, 17]) {
      const grown = bodyOf(COLLAPSE_LINE_THRESHOLD + extra);
      const decision = decideCollapse({ content: grown, messageId, expandedMessageIds: expanded });

      expect(decision.kind).toBe("expanded");
    }
  });

  it("draws a body that shrank back under the limit inline, with no control to press", () => {
    const messageId = "message-1";
    const expanded = withExpanded(NOTHING_EXPANDED, messageId, true);
    const decision = decideCollapse({ content: "short", messageId, expandedMessageIds: expanded });

    expect(decision.kind).toBe("inline");
  });
});

describe("streaming", () => {
  it("collapses at the frame where the body crosses the limit", () => {
    const messageId = "message-1";
    const lines: string[] = [];
    const transitions: Array<{ readonly lines: number; readonly kind: CollapseDecision["kind"] }> =
      [];

    for (let index = 0; index < COLLAPSE_LINE_THRESHOLD + 4; index += 1) {
      lines.push(`line ${index + 1}`);
      const decision = decideCollapse({
        content: lines.join("\n"),
        messageId,
        expandedMessageIds: NOTHING_EXPANDED,
      });

      transitions.push({ lines: index + 1, kind: decision.kind });
    }

    const firstCollapsed = transitions.find((entry) => entry.kind === "collapsed");

    // Collapsed from the first frame over the limit, and open on every frame at
    // or under it: the decision is a function of the content alone.
    expect(firstCollapsed?.lines).toBe(COLLAPSE_LINE_THRESHOLD + 1);
    expect(
      transitions
        .filter((entry) => entry.lines <= COLLAPSE_LINE_THRESHOLD)
        .every((entry) => entry.kind === "inline"),
    ).toBe(true);
    expect(
      transitions
        .filter((entry) => entry.lines > COLLAPSE_LINE_THRESHOLD)
        .every((entry) => entry.kind === "collapsed"),
    ).toBe(true);
  });

  it("stays expanded across the frames that follow the reader's click", () => {
    const messageId = "message-1";
    const expanded = withExpanded(NOTHING_EXPANDED, messageId, true);
    const lines = Array.from(
      { length: COLLAPSE_LINE_THRESHOLD + 1 },
      (_, index) => `line ${index + 1}`,
    );

    const atClick = decideCollapse({
      content: lines.join("\n"),
      messageId,
      expandedMessageIds: expanded,
    });

    lines.push("arrived after the click");

    const afterMore = decideCollapse({
      content: lines.join("\n"),
      messageId,
      expandedMessageIds: expanded,
    });

    expect(atClick.kind).toBe("expanded");
    expect(afterMore.kind).toBe("expanded");
  });

  it("is pure: the same query twice answers the same and touches nothing", () => {
    const content = bodyOf(COLLAPSE_LINE_THRESHOLD + 2);
    const expandedMessageIds = new Set<string>();
    const query = { content, messageId: "message-1", expandedMessageIds } as const;

    const first = decideCollapse(query);
    const second = decideCollapse(query);

    expect(second).toEqual(first);
    expect(expandedMessageIds.size).toBe(0);
  });
});
