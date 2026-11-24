/**
 * Reading a `topic_list` answer: what the engine said, and what it did not.
 *
 * The fixtures here are the shapes measured on the wire against a real 0.7.0
 * engine, including the two-block case where the first block's title names the
 * region that *starts* at its own boundary.
 */

import { describe, expect, it } from "vitest";

import { parseTopicIndex } from "./topics.js";

/** One answer as the engine sent it, for a conversation with one marker. */
function measuredAnswer(): Record<string, unknown> {
  return {
    success: true,
    conversation_id: "default",
    markers: [
      {
        id: "99ef023d",
        title: "Probe topic",
        created_by: "user",
        anchor_message_id: "ui-msg-9",
        anchor_index: 8,
        created_at: "2026-11-24T11:00:14.159Z",
      },
    ],
    blocks: [
      {
        index: 1,
        title: "Probe topic",
        marker_id: "99ef023d",
        created_by: "user",
        anchor_message_id: "ui-msg-9",
        absorbed_titles: [],
        boundary_message_id: "ui-msg-1",
        start_index: 0,
        end_index: 4,
        rewind_turns: 2,
        start_marker_anchor_message_id: null,
        message_count: 4,
        tokens: 100,
        starts_at: "2026-11-24T10:50:58.043Z",
        sparse: false,
      },
      {
        index: 2,
        title: null,
        marker_id: null,
        created_by: null,
        anchor_message_id: null,
        absorbed_titles: [],
        boundary_message_id: "ui-msg-5",
        start_index: 4,
        end_index: 9,
        rewind_turns: 0,
        start_marker_anchor_message_id: "ui-msg-9",
        message_count: 5,
        tokens: 120,
        starts_at: "2026-11-24T10:54:16.608Z",
        sparse: false,
      },
    ],
    context_message_count: 9,
  };
}

describe("parseTopicIndex", () => {
  it("reads the two blocks a single marker produces, with their own boundaries", () => {
    const parsed = parseTopicIndex(measuredAnswer());

    expect(parsed.blocks).toHaveLength(2);
    expect(parsed.blocks[0]?.boundaryMessageId).toBe("ui-msg-1");
    expect(parsed.blocks[0]?.title).toBe("Probe topic");
    expect(parsed.blocks[1]?.boundaryMessageId).toBe("ui-msg-5");
    expect(parsed.blocks[1]?.title).toBeNull();
    expect(parsed.contextMessageCount).toBe(9);
  });

  it("keeps a marker's own anchor, which is not the block boundary", () => {
    const parsed = parseTopicIndex(measuredAnswer());

    expect(parsed.markers).toHaveLength(1);
    expect(parsed.markers[0]?.anchorMessageId).toBe("ui-msg-9");
    // The marker names where the topic ended being written; the block boundary
    // names where the block starts. Reading one as the other would put a divider
    // eight messages away from where the engine decided it.
    expect(parsed.markers[0]?.anchorMessageId).not.toBe(parsed.blocks[0]?.boundaryMessageId);
  });

  it("accepts the bare payload the command layer hands back", () => {
    const frame = measuredAnswer();
    const payload = { blocks: frame["blocks"], markers: frame["markers"] };

    const parsed = parseTopicIndex(payload);

    expect(parsed.blocks).toHaveLength(2);
    expect(parsed.contextMessageCount).toBe(0);
  });

  it("reports an empty index for a conversation with no markers", () => {
    const parsed = parseTopicIndex({
      success: true,
      markers: [],
      blocks: [
        {
          index: 1,
          title: null,
          marker_id: null,
          boundary_message_id: "ui-msg-1",
          start_index: 0,
          end_index: 2,
        },
      ],
    });

    expect(parsed.markers).toHaveLength(0);
    expect(parsed.blocks).toHaveLength(1);
    expect(parsed.blocks[0]?.title).toBeNull();
  });

  it("raises the engine's own sentence when it declined", () => {
    expect(() =>
      parseTopicIndex({
        success: false,
        error: "topic_list requires the local backend",
      }),
    ).toThrow(/topic_list requires the local backend/);
  });

  it("refuses an answer with no blocks array rather than reading it as empty", () => {
    // An unreadable answer and an empty index are different facts; answering
    // "no topics" for a shape this side cannot read hides a working feature.
    expect(() => parseTopicIndex({ success: true, markers: [] })).toThrow(/blocks array/);
  });

  it("refuses a block that names no boundary", () => {
    expect(() =>
      parseTopicIndex({
        success: true,
        markers: [],
        blocks: [{ index: 1, title: "A" }],
      }),
    ).toThrow(/boundary_message_id/);
  });

  it("skips a marker with no id instead of publishing a nameless row", () => {
    const parsed = parseTopicIndex({
      success: true,
      markers: [{ title: "no id here" }],
      blocks: [],
    });

    expect(parsed.markers).toHaveLength(0);
  });

  it("substitutes zero for a numeric field the engine omitted", () => {
    const parsed = parseTopicIndex({
      success: true,
      markers: [],
      blocks: [{ boundary_message_id: "m-1" }],
    });

    expect(parsed.blocks[0]?.messageCount).toBe(0);
    expect(parsed.blocks[0]?.tokens).toBe(0);
    expect(parsed.blocks[0]?.index).toBe(1);
  });
});
