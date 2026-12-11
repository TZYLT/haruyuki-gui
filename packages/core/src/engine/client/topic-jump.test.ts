/**
 * The engine's boundary join, and the jump ladder built on it.
 *
 * The cases here pin one rule: a client gets a topic's start from the engine's own
 * `boundary_message_id`, and never derives one. So the fixture's boundary id is
 * deliberately unlike the anchor and unrelated to the block's indexes -- a test
 * that could pass by recomputing a cut from `start_index` would not be testing
 * the rule.
 */

import { describe, expect, it } from "vitest";

import { decodeTopicList } from "./topic-decode.js";
import { attachTopicBoundaries, topicBoundaryOfMarker } from "./topic-jump.js";
import type { TopicBlockRow, TopicMarkerRow } from "./topic-types.js";
import { blockPayload, listReply, markerPayload } from "./topic-test-support.js";

/** One decoded marker row, with the boundary field the join owns. */
function markerRow(overrides: Partial<TopicMarkerRow> = {}): TopicMarkerRow {
  return {
    number: 1,
    id: "marker-1",
    title: "Topic 1",
    createdBy: "user",
    anchorMessageId: "ui-msg-1",
    anchorIndex: 1,
    createdAt: "2026-12-01T10:01:00.000Z",
    boundaryMessageId: null,
    ...overrides,
  };
}

/** One decoded block row, carrying only what the join reads. */
function blockRow(overrides: Partial<TopicBlockRow> = {}): TopicBlockRow {
  return {
    index: 1,
    title: "Topic 1",
    markerId: "marker-1",
    createdBy: "user",
    anchorMessageId: "ui-msg-1",
    taggedAt: null,
    absorbedTitles: [],
    boundaryMessageId: "engine-cut-1",
    startIndex: 0,
    endIndex: 2,
    rewindTurns: 0,
    startMarkerAnchorMessageId: null,
    messageCount: 3,
    tokens: 10,
    startsAt: "2026-12-01T09:00:00.000Z",
    sparse: false,
    compaction: false,
    summary: null,
    ...overrides,
  };
}

describe("topicBoundaryOfMarker", () => {
  it("answers the block's own boundary id, not one derived from its indexes", () => {
    const blocks = [blockRow({ boundaryMessageId: "engine-cut-7", startIndex: 5, endIndex: 9 })];

    expect(topicBoundaryOfMarker(blocks, "marker-1")).toBe("engine-cut-7");
  });

  it("keeps an absorbed marker's boundary empty instead of borrowing a neighbour", () => {
    const blocks = [
      blockRow({ index: 1, markerId: "marker-2", boundaryMessageId: "engine-cut-1" }),
      blockRow({ index: 2, markerId: "marker-3", boundaryMessageId: "engine-cut-2" }),
    ];

    expect(topicBoundaryOfMarker(blocks, "marker-1")).toBeNull();
  });

  it("matches by marker id, so two blocks cannot both claim one marker", () => {
    const blocks = [
      blockRow({ index: 1, markerId: "marker-1", boundaryMessageId: "engine-cut-1" }),
      blockRow({ index: 2, markerId: "marker-1", boundaryMessageId: "engine-cut-2" }),
    ];

    expect(topicBoundaryOfMarker(blocks, "marker-1")).toBe("engine-cut-1");
  });
});

describe("attachTopicBoundaries", () => {
  it("copies the rows rather than editing the ones handed in", () => {
    const markers = [markerRow()];
    const attached = attachTopicBoundaries(markers, [blockRow()]);

    expect(attached[0]?.boundaryMessageId).toBe("engine-cut-1");
    expect(markers[0]?.boundaryMessageId).toBeNull();
    expect(attached[0]).not.toBe(markers[0]);
  });

  it("leaves a marker with no block at null, so a surface offers no invented fallback", () => {
    const attached = attachTopicBoundaries([markerRow({ id: "marker-9" })], [blockRow()]);

    expect(attached[0]?.boundaryMessageId).toBeNull();
  });
});

describe("decodeTopicList boundary join", () => {
  it("carries the engine's boundary onto the marker of the same answer", () => {
    const decoded = decodeTopicList(
      listReply({
        markers: [markerPayload(1)],
        blocks: [
          blockPayload({
            index: 1,
            marker_id: "marker-1",
            boundary_message_id: "engine-cut-1",
            // Deliberately not the anchor and not any index-derived message.
            anchor_message_id: "ui-msg-1",
            start_index: 0,
            end_index: 2,
          }),
        ],
      }),
    );

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.list.markers[0]?.boundaryMessageId).toBe("engine-cut-1");
    expect(decoded.list.markers[0]?.anchorMessageId).toBe("ui-msg-1");
  });

  it("keeps the boundary a marker's block reported even across two blocks", () => {
    const decoded = decodeTopicList(
      listReply({
        markers: [markerPayload(1), markerPayload(2)],
        blocks: [
          blockPayload({ index: 1, marker_id: "marker-1", boundary_message_id: "engine-cut-1" }),
          blockPayload({ index: 2, marker_id: "marker-2", boundary_message_id: "engine-cut-2" }),
        ],
      }),
    );

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.list.markers.map((marker) => marker.boundaryMessageId)).toEqual([
      "engine-cut-1",
      "engine-cut-2",
    ]);
  });

  it("leaves a marker without a block at null", () => {
    const decoded = decodeTopicList(listReply({ markers: [markerPayload(1)], blocks: [] }));

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.list.markers[0]?.boundaryMessageId).toBeNull();
  });
});
