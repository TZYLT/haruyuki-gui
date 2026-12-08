/**
 * Grouping a page by message, and pairing each named topic with the group it
 * ends at.
 *
 * The block shapes below are the ones measured on the wire: two blocks for one
 * marker, where the first block's title names the region that starts at its own
 * boundary.
 */

import type { Block } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { compactionCutsFor, dividersFor, groupByMessage, type TopicBoundary } from "./grouping.js";

/** One text block from one message, enough for grouping. */
function blockAt(id: string, messageId: string): Block {
  return {
    id,
    messageId,
    runId: null,
    role: "assistant",
    type: "text",
    text: id,
    flavor: "markdown",
    status: "complete",
  };
}

/** One engine block, narrowed to the fields grouping reads. */
function topicBlock(boundaryMessageId: string, title: string | null): TopicBoundary {
  return { boundaryMessageId, title };
}

describe("groupByMessage", () => {
  it("keeps one group per message, in the order the messages appear", () => {
    const groups = groupByMessage([
      blockAt("b1", "m-1"),
      blockAt("b2", "m-1"),
      blockAt("b3", "m-2"),
    ]);

    expect(groups.map((group) => group.messageId)).toEqual(["m-1", "m-2"]);
    expect(groups[0]?.blocks).toHaveLength(2);
    expect(groups[1]?.blocks).toHaveLength(1);
  });

  it("does not reorder a message that reappears later", () => {
    // A streamed message can add a block after another message's block already
    // exists; the group keeps its first position so the page never shuffles
    // under a reading eye.
    const groups = groupByMessage([
      blockAt("b1", "m-1"),
      blockAt("b2", "m-2"),
      blockAt("b3", "m-1"),
    ]);

    expect(groups.map((group) => group.messageId)).toEqual(["m-1", "m-2"]);
    expect(groups[0]?.blocks.map((block) => block.id)).toEqual(["b1", "b3"]);
  });

  it("returns nothing for an empty page", () => {
    expect(groupByMessage([])).toEqual([]);
  });
});

describe("dividersFor", () => {
  it("puts the title above the next block's first message, not its own", () => {
    const groups = groupByMessage([blockAt("b1", "m-1"), blockAt("b2", "m-5")]);
    const dividers = dividersFor(
      [topicBlock("m-1", "Probe topic"), topicBlock("m-5", null)],
      groups,
    );

    expect(dividers).toEqual([{ beforeMessageId: "m-5", title: "Probe topic" }]);
  });

  it("draws nothing when the only block is the trailing open topic", () => {
    const groups = groupByMessage([blockAt("b1", "m-1")]);
    const dividers = dividersFor([topicBlock("m-1", null)], groups);

    expect(dividers).toEqual([]);
  });

  it("draws nothing for a named block that the page has not reached yet", () => {
    // The engine names a topic whose end is off this page. Clamping it to an
    // edge would be a position the engine never named.
    const groups = groupByMessage([blockAt("b1", "m-1")]);
    const dividers = dividersFor(
      [topicBlock("m-1", "Old topic"), topicBlock("m-90", null)],
      groups,
    );

    expect(dividers).toEqual([]);
  });

  it("pairs two named blocks with the two groups they end at, in order", () => {
    const groups = groupByMessage([
      blockAt("b1", "m-1"),
      blockAt("b2", "m-5"),
      blockAt("b3", "m-9"),
    ]);
    const dividers = dividersFor(
      [topicBlock("m-1", "First"), topicBlock("m-5", "Second"), topicBlock("m-9", null)],
      groups,
    );

    expect(dividers.map((divider) => divider.beforeMessageId)).toEqual(["m-5", "m-9"]);
    expect(dividers.map((divider) => divider.title)).toEqual(["First", "Second"]);
  });

  it("skips a blank title instead of drawing an empty divider", () => {
    const groups = groupByMessage([blockAt("b1", "m-1"), blockAt("b2", "m-5")]);
    const dividers = dividersFor([topicBlock("m-1", "   "), topicBlock("m-5", null)], groups);

    expect(dividers).toEqual([]);
  });

  it("keeps one divider when two topics end at the same message", () => {
    const groups = groupByMessage([blockAt("b1", "m-1"), blockAt("b2", "m-5")]);
    const dividers = dividersFor(
      [topicBlock("m-1", "First"), topicBlock("m-5", "Second"), topicBlock("m-5", null)],
      groups,
    );

    expect(dividers).toEqual([{ beforeMessageId: "m-5", title: "First" }]);
  });

  it("never draws a divider above the first group", () => {
    // The first block's boundary is the page's first message, which is where the
    // context starts -- not where a topic starts. Every grouping below begins
    // with that message, and no divider may precede it.
    const groups = groupByMessage([blockAt("b1", "m-1"), blockAt("b2", "m-5")]);
    const dividers = dividersFor([topicBlock("m-1", "Anything"), topicBlock("m-5", null)], groups);

    expect(dividers.every((divider) => divider.beforeMessageId !== groups[0]?.messageId)).toBe(
      true,
    );
  });
});

describe("where a divider sits, given a marker's anchor", () => {
  it("draws right after the block's own anchor, not at the rewound cut", () => {
    // `block.anchorMessageId` is where the reader tagged the end of the topic;
    // `next.boundaryMessageId` is the context cut rewound a couple of user turns.
    // The divider sits after the anchor (i.e. before the group that follows it).
    const groups = groupByMessage([
      blockAt("b1", "m-1"),
      blockAt("b2", "m-3"),
      blockAt("b3", "m-5"),
      blockAt("b4", "m-7"),
    ]);

    const dividers = dividersFor(
      [{ ...topicBlock("m-1", "Probe topic"), anchorMessageId: "m-5" }, topicBlock("m-3", null)],
      groups,
    );

    expect(dividers).toEqual([{ beforeMessageId: "m-7", title: "Probe topic" }]);
  });

  it("places the divider after the last group when the anchor is the newest message", () => {
    const groups = groupByMessage([
      blockAt("b1", "m-1"),
      blockAt("b2", "m-3"),
      blockAt("b3", "m-7"),
    ]);

    const dividers = dividersFor(
      [{ ...topicBlock("m-1", "Probe topic"), anchorMessageId: "m-7" }, topicBlock("m-3", null)],
      groups,
    );

    expect(dividers).toEqual([{ beforeMessageId: "m-7", after: true, title: "Probe topic" }]);
  });

  it("falls back to the cut when the anchor is not on this page", () => {
    // A marker placed before the page's first message has no row on this page.
    // The next block's cut is still a position the engine named, so the divider is
    // drawn above it rather than dropped.
    const groups = groupByMessage([blockAt("b1", "m-1"), blockAt("b2", "m-5")]);

    const dividers = dividersFor(
      [{ ...topicBlock("m-1", "Probe topic"), anchorMessageId: "m-0" }, topicBlock("m-5", null)],
      groups,
    );

    expect(dividers).toEqual([{ beforeMessageId: "m-5", title: "Probe topic" }]);
  });

  it("treats a null anchor as the cut, which is what a summariser marker carries", () => {
    // A marker the engine created itself names no anchor: it was never a click.
    const groups = groupByMessage([blockAt("b1", "m-1"), blockAt("b2", "m-5")]);

    const dividers = dividersFor(
      [{ ...topicBlock("m-1", "Probe topic"), anchorMessageId: null }, topicBlock("m-5", null)],
      groups,
    );

    expect(dividers).toEqual([{ beforeMessageId: "m-5", title: "Probe topic" }]);
  });

  it("uses each block's own anchor across multiple topics", () => {
    const groups = groupByMessage([
      blockAt("b1", "m-1"),
      blockAt("b2", "m-2"),
      blockAt("b3", "m-3"),
      blockAt("b4", "m-4"),
      blockAt("b5", "m-5"),
      blockAt("b6", "m-6"),
    ]);

    const dividers = dividersFor(
      [
        { ...topicBlock("m-1", "First topic"), anchorMessageId: "m-2" },
        { ...topicBlock("m-1", "Second topic"), anchorMessageId: "m-5" },
        topicBlock("m-3", null),
      ],
      groups,
    );

    expect(dividers).toEqual([
      { beforeMessageId: "m-3", title: "First topic" },
      { beforeMessageId: "m-6", title: "Second topic" },
    ]);
  });
});

/** One compaction summary, as the content model now maps it. */
function summaryAt(id: string, messageId: string, summary: string): Block {
  return {
    id,
    messageId,
    runId: null,
    role: "system",
    type: "summary",
    summary,
    raw: { id: messageId, message_type: "summary_message", summary },
  };
}

/** One system message that is not a compaction summary. */
function otherUnknownAt(id: string, messageId: string): Block {
  return {
    id,
    messageId,
    runId: null,
    role: "system",
    type: "unknown",
    rawType: "system_message",
    raw: { id: messageId, message_type: "system_message" },
  };
}

describe("compactionCutsFor", () => {
  it("marks the summary itself, not the message after it", () => {
    // The summary is written where the removed history began, so the mark belongs
    // above it: from the summary down is what was kept.
    const cuts = compactionCutsFor([
      blockAt("b1", "m-1"),
      summaryAt("s1", "m-2", "What came before"),
      blockAt("b2", "m-3"),
    ]);

    expect(cuts).toEqual([{ beforeMessageId: "m-2" }]);
  });

  it("draws one mark per compaction when there are several", () => {
    // A conversation can be compacted more than once. Each fold is its own fact
    // and each keeps the content below it, so all of them are drawn.
    const cuts = compactionCutsFor([
      summaryAt("s1", "m-1", "First fold"),
      blockAt("b1", "m-2"),
      summaryAt("s2", "m-3", "Second fold"),
      blockAt("b2", "m-4"),
    ]);

    expect(cuts).toEqual([{ beforeMessageId: "m-1" }, { beforeMessageId: "m-3" }]);
  });

  it("draws nothing when the page holds no summary", () => {
    // The ordinary case: a conversation nobody compacted.
    expect(compactionCutsFor([blockAt("b1", "m-1"), blockAt("b2", "m-2")])).toEqual([]);
  });

  it("does not mistake another unknown type for a compaction", () => {
    // A type this version does not model also degrades to an unknown block. The
    // mark is drawn from the summary's own type, so an unsupported type cannot
    // put a fold mark on a conversation that was never folded.
    expect(compactionCutsFor([otherUnknownAt("u1", "m-1"), blockAt("b1", "m-2")])).toEqual([]);
  });

  it("draws nothing when the summary is not on the loaded window", () => {
    // The reader scrolled into later messages: this page holds only the tail, so
    // there is no fold point in it. Clamping the mark to the first row would put
    // it above messages that were kept, which is a claim about a position the
    // page cannot see.
    const cuts = compactionCutsFor([blockAt("b1", "m-7"), blockAt("b2", "m-8")]);

    expect(cuts).toEqual([]);
  });

  it("marks a summary once even when its message spans several blocks", () => {
    const cuts = compactionCutsFor([
      summaryAt("s1", "m-1", "Fold"),
      summaryAt("s2", "m-1", "Fold"),
      blockAt("b1", "m-2"),
    ]);

    expect(cuts).toEqual([{ beforeMessageId: "m-1" }]);
  });
});

describe("a full topic index, and the shape that dropped and shifted", () => {
  /**
   * One engine index as a host hands it over: three blocks, each carrying its own
   * title, the last one closing the conversation.
   *
   * This is the shape the engine sends and the shape every host is meant to pass
   * on unchanged, so it is the only projection asserted here. That the editor's
   * real projection agrees with it is a cross-process claim, and it is made end to
   * end where both sides exist: `apps/vscode/src/host/__tests__/topic-channel.test.ts`.
   */
  const ENGINE = [
    { boundaryMessageId: "m-1", title: "First" },
    { boundaryMessageId: "m-5", title: "Second" },
    { boundaryMessageId: "m-9", title: null },
  ];

  /** The page's groups for that conversation. */
  const GROUPS = groupByMessage([
    blockAt("b-1", "m-1"),
    blockAt("b-2", "m-5"),
    blockAt("b-3", "m-9"),
  ]);

  /**
   * The editor host's projection as it was: first block dropped, titles shifted.
   *
   * Kept here, not in the editor's own test, so the reason it was wrong stays
   * stated beside the rule it broke rather than only in a commit message. It is
   * data, not a second implementation: nothing in this package builds it.
   */
  const EDITOR_AS_IT_WAS = [
    { boundaryMessageId: "m-5", title: "First" },
    { boundaryMessageId: "m-9", title: "Second" },
  ];

  it("draws one divider per named topic from a full index", () => {
    // Two named blocks, each followed by another block: two dividers, each sitting
    // above the block that follows its title.
    expect(dividersFor(ENGINE, GROUPS)).toEqual([
      { beforeMessageId: "m-5", title: "First" },
      { beforeMessageId: "m-9", title: "Second" },
    ]);
  });

  it("draws a different set of turns from the shape that dropped and shifted", () => {
    // Grouping already pairs each block's title with the boundary that follows
    // it, so a host that paired as well paired twice: the first topic's line
    // landed a turn late and the last title had no boundary left to sit above.
    //
    // Both sides are computed, so this fails if either the rule or the shape it
    // is compared against stops differing -- including if the old shape is ever
    // quietly made to look like the fixed one.
    const asItWas = dividersFor(EDITOR_AS_IT_WAS, GROUPS);
    const asSent = dividersFor(ENGINE, GROUPS);

    expect(asItWas).not.toEqual(asSent);
    expect(asItWas).toEqual([{ beforeMessageId: "m-9", title: "First" }]);
    expect(asSent).toEqual([
      { beforeMessageId: "m-5", title: "First" },
      { beforeMessageId: "m-9", title: "Second" },
    ]);
  });

  it("leaves the conversation's first message unmarked", () => {
    // The first block gets no divider because grouping places a divider above the
    // block that follows a named one, and nothing precedes the first message.
    // That is the page's rule, so the host has no reason to drop the block.
    const dividers = dividersFor(ENGINE, GROUPS);

    expect(dividers.map((divider) => divider.beforeMessageId)).not.toContain("m-1");
  });

  it("draws nothing for a named block with no following boundary", () => {
    // A single block names a topic that ends at the edge of the loaded page: no
    // group follows it, so there is no row for a divider to sit above.
    expect(dividersFor([{ boundaryMessageId: "m-1", title: "Only" }], GROUPS)).toEqual([]);
  });
});
