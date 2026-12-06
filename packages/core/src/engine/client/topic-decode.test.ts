/**
 * Decoding the topic family's wire replies.
 *
 * These cases pin the untrusted-data half:
 *
 * - markers are numbered by array position (write order), never by block index;
 * - an unknown marker author stays distinct from the three known words;
 * - a refusal keeps the engine's sentence, including the hidden-conversation
 *   read-only one, and a write this layer cannot name is unreadable rather than
 *   a success;
 * - a required member that cannot be read refuses the whole reply, while the
 *   optional ornaments decode to a default;
 * - the payload a shell actually hands over has had its verdict stripped by the
 *   frame reader, so an absent `success` is the ordinary success shape.
 */

import { describe, expect, it } from "vitest";

import { createFrameReader } from "./frame-reader.js";
import { decodeTopicList, decodeTopicMark } from "./topic.js";
import {
  CONVERSATION,
  TOPIC_LIST_REPLY,
  TOPIC_MARK_REPLY,
  blockPayload,
  listReply,
  markReply,
  markerPayload,
} from "./topic-test-support.js";

describe("decoding the topic list", () => {
  it("numbers markers in write order and keeps the block series separate", () => {
    const decoded = decodeTopicList(
      listReply({
        markers: [
          markerPayload(2, { id: "marker-2", anchor_index: 0 }),
          markerPayload(1, { id: "marker-1", anchor_index: 5 }),
        ],
        blocks: [
          blockPayload({
            index: 1,
            sparse: true,
            compaction: true,
            tagged_at: "2026-12-01T11:00:00.000Z",
          }),
          blockPayload({ index: 2, title: null, marker_id: null, message_count: 4 }),
        ],
        context_message_count: 7,
      }),
    );

    if (!decoded.ok) throw new Error(`decode failed: ${JSON.stringify(decoded)}`);

    expect(decoded.list.markers.map((marker) => marker.number)).toEqual([1, 2]);
    expect(decoded.list.markers[0]?.id).toBe("marker-2");
    expect(decoded.list.markers[1]?.id).toBe("marker-1");
    expect(decoded.list.blocks.map((block) => block.index)).toEqual([1, 2]);
    expect(decoded.list.blocks[0]).toMatchObject({
      sparse: true,
      compaction: true,
      taggedAt: "2026-12-01T11:00:00.000Z",
      absorbedTitles: ["older name"],
    });
    expect(decoded.list.blocks[1]?.title).toBeNull();
    expect(decoded.list.contextMessageCount).toBe(7);
  });

  it("decodes an unknown author distinctly and tolerates an absent ornament", () => {
    const decoded = decodeTopicList(
      listReply({ markers: [markerPayload(1, { created_by: "moderator", summary: "why" })] }),
    );
    if (!decoded.ok) throw new Error("decode failed");
    expect(decoded.list.markers[0]).toMatchObject({ createdBy: "unknown", summary: "why" });
    expect(decoded.list.blocks).toEqual([]);
  });

  it("keeps the engine's refusal sentence instead of reading it as broken", () => {
    const decoded = decodeTopicList({
      type: TOPIC_LIST_REPLY,
      success: false,
      conversation_id: CONVERSATION,
      markers: [],
      blocks: [],
      context_message_count: 0,
      error: "not_found: no conversation with that id exists; nothing was read or written",
    });
    expect(decoded.ok).toBe(false);
    if (decoded.ok) return;
    expect(decoded.kind).toBe("refusal");
    if (decoded.kind !== "refusal") return;
    expect(decoded.message).toContain("not_found");
  });

  it("refuses a payload that omits the blocks array, whichever mode asked for it", () => {
    // The list decoder needs both arrays even for the markers-only shape: the mode
    // is chosen from the decoded payload, so a payload without `blocks` has no
    // readable list at all -- the host reports "could not be read" rather than an
    // empty marker list.
    const decoded = decodeTopicList(listReply({ blocks: undefined }));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.kind === "problem" && decoded.problem).toBe("blocks");
  });

  it("refuses a reply whose required member is unreadable", () => {
    const noMarkers = decodeTopicList(listReply({ markers: "none" }));
    expect(noMarkers.ok).toBe(false);
    if (!noMarkers.ok) expect(noMarkers.kind === "problem" && noMarkers.problem).toBe("markers");

    const noContext = decodeTopicList(listReply({ context_message_count: undefined }));
    expect(noContext.ok).toBe(false);
    if (!noContext.ok) expect(noContext.kind === "problem" && noContext.problem).toBe("context");

    const backwards = decodeTopicList(
      listReply({ blocks: [blockPayload({ start_index: 4, end_index: 1 })] }),
    );
    expect(backwards.ok).toBe(false);
    if (!backwards.ok) expect(backwards.kind === "problem" && backwards.problem).toBe("blocks");
  });
});

describe("decoding the mark receipt", () => {
  it("reads the first marker's null previous turn", () => {
    const decoded = decodeTopicMark(markReply());
    if (!decoded.ok) throw new Error("decode failed");
    expect(decoded.receipt).toEqual({
      markerId: "marker-9",
      anchorMessageId: "ui-msg-9",
      contextMessageCount: 12,
      turnsSincePrevious: null,
      conversationId: CONVERSATION,
    });
  });

  it("reads a subsequent marker's turn count", () => {
    const decoded = decodeTopicMark(markReply({ turns_since_previous: 3 }));
    if (!decoded.ok) throw new Error("decode failed");
    expect(decoded.receipt.turnsSincePrevious).toBe(3);
  });

  it("keeps a hidden-conversation write refusal as a refusal", () => {
    const decoded = decodeTopicMark({
      type: TOPIC_MARK_REPLY,
      success: false,
      conversation_id: CONVERSATION,
      marker_id: null,
      anchor_message_id: null,
      context_message_count: 0,
      turns_since_previous: null,
      error: "Hidden conversations are read-only.",
    });
    expect(decoded.ok).toBe(false);
    if (decoded.ok) return;
    expect(decoded.kind).toBe("refusal");
    if (decoded.kind !== "refusal") return;
    expect(decoded.message).toBe("Hidden conversations are read-only.");
  });

  it("refuses a success that names no marker as unreadable", () => {
    const decoded = decodeTopicMark(markReply({ marker_id: null }));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.kind === "problem" && decoded.problem).toBe("receipt");
  });
});

/**
 * The payload a shell actually hands a decoder.
 *
 * The frame reader answers an unsuccessful frame as a classified failure and
 * forwards only the payload of a successful correlated answer, so `success`
 * never reaches a decoder in the running product. These cases go through the
 * real reader rather than assuming that, and pin the three arms a bare payload
 * can still be in: an answer, a refusal with a sentence, and a reply whose
 * members do not add up.
 */
describe("the payload the frame reader forwards", () => {
  /** The payload one fixture frame survives the real reader as. */
  function forwarded(frame: Record<string, unknown>): unknown {
    const response = createFrameReader().responseOf(frame);
    expect(response?.ok).toBe(true);
    return response?.ok === true ? response.data : undefined;
  }

  it("decodes the list answer with the verdict already stripped", () => {
    const payload = forwarded(
      listReply({
        markers: [markerPayload(1)],
        blocks: [blockPayload()],
        context_message_count: 2,
      }),
    );

    expect(Object.keys(payload as object)).not.toContain("success");

    const decoded = decodeTopicList(payload);
    if (!decoded.ok) throw new Error(`decode failed: ${JSON.stringify(decoded)}`);
    expect(decoded.list.markers.map((marker) => marker.number)).toEqual([1]);
    expect(decoded.list.blocks.map((block) => block.index)).toEqual([1]);
    expect(decoded.list.contextMessageCount).toBe(2);
  });

  it("decodes the mark receipt with the verdict already stripped", () => {
    const payload = forwarded(markReply({ turns_since_previous: 4 }));

    expect(Object.keys(payload as object)).not.toContain("success");

    const decoded = decodeTopicMark(payload);
    if (!decoded.ok) throw new Error(`decode failed: ${JSON.stringify(decoded)}`);
    expect(decoded.receipt).toMatchObject({
      markerId: "marker-9",
      conversationId: CONVERSATION,
      turnsSincePrevious: 4,
    });
  });

  it("reads an empty markers array as a list and a missing one as unreadable", () => {
    const empty = decodeTopicList({
      conversation_id: CONVERSATION,
      markers: [],
      blocks: [],
      context_message_count: 0,
    });
    expect(empty.ok).toBe(true);
    if (empty.ok) expect(empty.list.markers).toEqual([]);

    const missing = decodeTopicList({
      conversation_id: CONVERSATION,
      blocks: [],
      context_message_count: 0,
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.kind === "problem" && missing.problem).toBe("markers");
  });

  it("treats an error sentence with no verdict as a refusal, and an empty object as unreadable", () => {
    const refusedList = decodeTopicList({
      conversation_id: CONVERSATION,
      markers: [],
      blocks: [],
      context_message_count: 0,
      error: "the topic index file could not be opened",
    });
    expect(refusedList.ok).toBe(false);
    if (!refusedList.ok) {
      expect(refusedList.kind).toBe("refusal");
      if (refusedList.kind === "refusal") {
        expect(refusedList.message).toBe("the topic index file could not be opened");
      }
    }

    const refusedMark = decodeTopicMark({ error: "Hidden conversations are read-only." });
    expect(refusedMark.ok).toBe(false);
    if (!refusedMark.ok && refusedMark.kind === "refusal") {
      expect(refusedMark.message).toBe("Hidden conversations are read-only.");
    }

    const emptyObjectList = decodeTopicList({});
    expect(emptyObjectList.ok).toBe(false);
    if (!emptyObjectList.ok) {
      expect(emptyObjectList.kind === "problem" && emptyObjectList.problem).toBe("payload");
    }

    const emptyObjectMark = decodeTopicMark({});
    expect(emptyObjectMark.ok).toBe(false);
    if (!emptyObjectMark.ok) {
      expect(emptyObjectMark.kind === "problem" && emptyObjectMark.problem).toBe("receipt");
    }
  });

  it("treats a sentence-less false as a refusal and a non-boolean verdict as unreadable", () => {
    const listRefusal = decodeTopicList({ success: false });
    expect(listRefusal.ok).toBe(false);
    if (!listRefusal.ok) expect(listRefusal.kind).toBe("refusal");

    const markRefusal = decodeTopicMark({ success: false });
    expect(markRefusal.ok).toBe(false);
    if (!markRefusal.ok) expect(markRefusal.kind).toBe("refusal");

    for (const verdict of ["true", 1, null]) {
      const list = decodeTopicList({ success: verdict });
      expect(list.ok).toBe(false);
      if (!list.ok) expect(list.kind === "problem" && list.problem).toBe("payload");

      const mark = decodeTopicMark({ success: verdict });
      expect(mark.ok).toBe(false);
      if (!mark.ok) expect(mark.kind === "problem" && mark.problem).toBe("payload");
    }
  });

  it("refuses a write receipt that names no marker even with no verdict", () => {
    const decoded = decodeTopicMark({
      conversation_id: CONVERSATION,
      anchor_message_id: "ui-msg-1",
      context_message_count: 1,
      turns_since_previous: null,
    });
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.kind === "problem" && decoded.problem).toBe("receipt");
  });
});
