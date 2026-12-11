/**
 * Locating one topic and assembling the text it covers.
 *
 * These cases pin:
 *
 * - `#n` is a marker's write order, even when the context order differs, and an
 *   out-of-range number reports how many markers exist;
 * - a title lookup refuses two matches with the candidates listed, and keeps a
 *   miss, an unreadable index and a stale index hit apart;
 * - a span is rebuilt from newest-first pages: the previous marker's end is the
 *   start, a summarizer anchor belongs to the next topic, and tools/injections
 *   never reach the body;
 * - the text respects the ordinary and `--full` byte tiers, keeps the complete
 *   text for `--out`, and never splits a multi-byte character.
 */

import { describe, expect, it } from "vitest";

import {
  TOPIC_SHOW_DISPLAY_MAX_BYTES,
  TOPIC_SHOW_FULL_MAX_BYTES,
  TOPIC_TRANSCRIPT_MAX_PAGES,
  TOPIC_TRANSCRIPT_PAGE_LIMIT,
  orderTopicMarkersByContext,
  resolveTopicTarget,
  showTopic,
} from "./topic.js";
import type {
  TopicShowReading,
  TopicShowRequest,
  TopicSettled,
  TopicTranscriptRow,
} from "./topic.js";
import {
  AGENT,
  CONVERSATION,
  answered,
  harness,
  listReply,
  markerPayload,
  pagedTranscript,
  transcriptOf,
} from "./topic-test-support.js";

/** The success arm of a settled show, or a thrown assertion failure. */
function shown(settled: TopicSettled<TopicShowReading>): TopicShowReading {
  if (!settled.ok) {
    throw new Error(`show failed: ${settled.failure.code}`);
  }
  return settled.value;
}

/* ------------------------------------------------------------------------- */
/* Locating                                                                  */
/* ------------------------------------------------------------------------- */

describe("locating one topic", () => {
  it("selects #n by write order, even when the context order differs", async () => {
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [
              markerPayload(1, { id: "marker-1", anchor_index: 5 }),
              markerPayload(2, { id: "marker-2", anchor_index: 0 }),
              markerPayload(3, { id: "marker-3", anchor_index: 2 }),
            ],
          }),
        ),
    });
    const hash = await resolveTopicTarget(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "#3",
    });
    if (!hash.ok) throw new Error("resolve failed");
    expect(hash.value).toMatchObject({
      markerNumber: 3,
      markerId: "marker-3",
      previousAnchorMessageId: "ui-msg-2",
    });

    const bare = await resolveTopicTarget(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "2",
    });
    if (!bare.ok) throw new Error("resolve failed");
    expect(bare.value.markerId).toBe("marker-2");
  });

  it("orders --context rows by context position but keeps #n in write order", () => {
    const rows = (number: number, anchorIndex: number | null) => ({
      number,
      id: `marker-${number}`,
      title: `Topic ${number}`,
      createdBy: "user" as const,
      anchorMessageId: `ui-msg-${number}`,
      anchorIndex,
      createdAt: "2026-12-01T10:00:00.000Z",
      boundaryMessageId: null,
    });
    const markers = [rows(2, 0), rows(1, null), rows(3, 1)];
    expect(orderTopicMarkersByContext(markers).map((marker) => marker.number)).toEqual([1, 2, 3]);
    expect(markers.map((marker) => marker.number)).toEqual([2, 1, 3]);
  });

  it("reports how many markers exist when the number is out of range", async () => {
    const { ports } = harness({
      send: () => answered(listReply({ markers: [markerPayload(1), markerPayload(2)] })),
    });
    const settled = await resolveTopicTarget(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "#9",
    });
    expect(settled.ok).toBe(false);
    if (!settled.ok) {
      expect(settled.failure.code).toBe("no-such-marker");
      expect(settled.failure.available).toBe(2);
    }

    const empty = harness();
    const none = await resolveTopicTarget(empty.ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "#1",
    });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.failure.available).toBe(0);
  });

  it("locates one title match in the conversation the index names", async () => {
    const { ports, sent } = harness({
      readTitleIndex: () => ({
        ok: true,
        entries: [
          {
            title: "Auth token refresh",
            conversationId: "conv-7",
            markerId: "marker-7",
            createdAt: "2026-12-03T08:00:00.000Z",
            createdBy: "user",
          },
        ],
      }),
      send: () =>
        answered(
          listReply({
            conversation_id: "conv-7",
            markers: [markerPayload(1, { id: "marker-7", title: "Auth token refresh" })],
          }),
        ),
    });
    const settled = await resolveTopicTarget(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "auth token",
    });
    if (!settled.ok) throw new Error("resolve failed");
    expect(settled.value).toMatchObject({
      conversationId: "conv-7",
      markerId: "marker-7",
      markerNumber: 1,
    });
    expect(sent).toHaveLength(1);
  });

  it("refuses to guess when several titles match", async () => {
    const entries = Array.from({ length: 12 }, (_unused, index) => ({
      title: `Release notes ${index + 1}`,
      conversationId: `conv-${index + 1}`,
      markerId: `marker-${index + 1}`,
      createdAt: "2026-12-03T08:00:00.000Z",
      createdBy: "user" as const,
    }));
    const { ports } = harness({ readTitleIndex: () => ({ ok: true, entries }) });
    const settled = await resolveTopicTarget(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "release",
    });
    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.failure.code).toBe("ambiguous");
    expect(settled.failure.candidates).toHaveLength(5);
    expect(settled.failure.message).toContain("and 7 more");
  });

  it("separates a miss, an unreadable index and a stale index hit", async () => {
    const miss = harness({
      readTitleIndex: () => ({
        ok: true,
        entries: [
          {
            title: "Something else",
            conversationId: CONVERSATION,
            markerId: "marker-1",
            createdAt: "2026-12-03T08:00:00.000Z",
            createdBy: "user",
          },
        ],
      }),
    });
    const missed = await resolveTopicTarget(miss.ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "auth",
    });
    expect(missed.ok).toBe(false);
    if (!missed.ok) expect(missed.failure.code).toBe("no-topic-match");

    const unreadable = harness({
      readTitleIndex: () => ({ ok: false, error: { code: "REJECTED", detail: "no index" } }),
    });
    const failedIndex = await resolveTopicTarget(unreadable.ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "auth",
    });
    expect(failedIndex.ok).toBe(false);
    if (!failedIndex.ok) expect(failedIndex.failure.code).toBe("REJECTED");

    const stale = harness({
      readTitleIndex: () => ({
        ok: true,
        entries: [
          {
            title: "Auth token refresh",
            conversationId: "conv-7",
            markerId: "marker-gone",
            createdAt: "2026-12-03T08:00:00.000Z",
            createdBy: "user",
          },
        ],
      }),
      send: () => answered(listReply({ conversation_id: "conv-7", markers: [] })),
    });
    const staleHit = await resolveTopicTarget(stale.ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "auth",
    });
    expect(staleHit.ok).toBe(false);
    if (!staleHit.ok) expect(staleHit.failure.code).toBe("stale-index");
  });

  it("refuses an empty selector without asking the engine", async () => {
    const { ports, sent } = harness();
    const settled = await resolveTopicTarget(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "  ",
    });
    expect(settled.ok).toBe(false);
    if (!settled.ok) expect(settled.failure.code).toBe("invalid-request");
    expect(sent).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------------- */
/* Rebuilding and showing                                                    */
/* ------------------------------------------------------------------------- */

describe("rebuilding a span from pages", () => {
  const six = transcriptOf(6, (position) => `text ${position}`);

  it("starts after the previous anchor and ends at this marker's anchor", async () => {
    const pages: Array<string | undefined> = [];
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [
              markerPayload(1, { id: "marker-1", anchor_message_id: "ui-msg-3" }),
              markerPayload(2, { id: "marker-2", anchor_message_id: "ui-msg-6" }),
            ],
            context_message_count: 6,
          }),
        ),
      readTranscriptPage: (request) => {
        pages.push(request.before);
        expect(request.limit).toBe(TOPIC_TRANSCRIPT_PAGE_LIMIT);
        return pagedTranscript(six, 2)(request);
      },
    });
    const reading = shown(
      await showTopic(ports, {
        agentId: AGENT,
        conversationId: CONVERSATION,
        selector: "#2",
      }),
    );
    expect(reading.messageCount).toBe(3);
    expect(reading.body.split("\n").filter((line) => line.includes("text "))).toEqual([
      "text 4",
      "text 5",
      "text 6",
    ]);
    expect(pages).toEqual([undefined, "ui-msg-5"]);
    expect(reading.truncated).toBe(false);
    expect(reading.header).toContain("3 messages");
    expect(reading.header).toContain("session local-conv-1");
  });

  it("pages to the transcript start for the first marker", async () => {
    const pages: Array<string | undefined> = [];
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [markerPayload(1, { id: "marker-1", anchor_message_id: "ui-msg-3" })],
            context_message_count: 6,
          }),
        ),
      readTranscriptPage: (request) => {
        pages.push(request.before);
        return pagedTranscript(six, 2)(request);
      },
    });
    const reading = shown(
      await showTopic(ports, {
        agentId: AGENT,
        conversationId: CONVERSATION,
        selector: "#1",
      }),
    );
    expect(reading.messageCount).toBe(3);
    expect(pages).toEqual([undefined, "ui-msg-5", "ui-msg-3"]);
  });

  it("treats a summarizer anchor as the next topic's first message", async () => {
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [
              markerPayload(1, {
                id: "marker-1",
                created_by: "user",
                anchor_message_id: "ui-msg-2",
              }),
              markerPayload(2, {
                id: "marker-2",
                created_by: "summarizer",
                anchor_message_id: "ui-msg-4",
              }),
            ],
            context_message_count: 6,
          }),
        ),
      readTranscriptPage: pagedTranscript(six, 6),
    });
    const reading = shown(
      await showTopic(ports, {
        agentId: AGENT,
        conversationId: CONVERSATION,
        selector: "#2",
      }),
    );
    expect(reading.messageCount).toBe(1);
    expect(reading.body).toContain("text 3");
  });

  it("drops tool rows and injected reminder blocks from the body", async () => {
    const transcript: TopicTranscriptRow[] = [
      {
        id: "ui-msg-1",
        role: "user",
        text: "<system-reminder>ignore</system-reminder>asked a question",
      },
      { id: "ui-msg-2", role: "other", text: "tool output" },
      { id: "ui-msg-3", role: "assistant", text: "answered\r\n\r\n\r\nplainly" },
    ];
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [markerPayload(1, { id: "marker-1", anchor_message_id: "ui-msg-3" })],
            context_message_count: 3,
          }),
        ),
      readTranscriptPage: pagedTranscript(transcript, 10),
    });
    const reading = shown(
      await showTopic(ports, {
        agentId: AGENT,
        conversationId: CONVERSATION,
        selector: "#1",
      }),
    );
    expect(reading.messageCount).toBe(2);
    expect(reading.body).toContain("asked a question");
    expect(reading.body).not.toContain("system-reminder");
    expect(reading.body).not.toContain("tool output");
    expect(reading.body).toContain("answered\n\nplainly");
  });

  it("reports an empty span when a later marker landed on the same point", async () => {
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [
              markerPayload(1, { id: "marker-1", anchor_message_id: "ui-msg-3" }),
              markerPayload(2, { id: "marker-2", anchor_message_id: "ui-msg-3" }),
            ],
          }),
        ),
      readTranscriptPage: pagedTranscript(six, 10),
    });
    const reading = shown(
      await showTopic(ports, {
        agentId: AGENT,
        conversationId: CONVERSATION,
        selector: "#2",
      }),
    );
    expect(reading.messageCount).toBe(0);
    expect(reading.body).toContain("no messages fall in this span");
    expect(reading.truncated).toBe(false);
  });

  it("notes an evicted anchor in the header", async () => {
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [
              markerPayload(1, {
                id: "marker-1",
                anchor_message_id: "ui-msg-9",
                anchor_index: null,
              }),
            ],
          }),
        ),
      readTranscriptPage: pagedTranscript(
        transcriptOf(9, (position) => `text ${position}`),
        10,
      ),
    });
    const reading = shown(
      await showTopic(ports, {
        agentId: AGENT,
        conversationId: CONVERSATION,
        selector: "#1",
      }),
    );
    expect(reading.target.evicted).toBe(true);
    expect(reading.header).toContain("no longer in the context");
  });

  it("refuses an unreadable transcript, a cycling cursor and a too-long span", async () => {
    const unreadable = harness({
      send: () => answered(listReply({ markers: [markerPayload(1)] })),
      readTranscriptPage: () => ({
        ok: false,
        error: { code: "MALFORMED_RESPONSE", detail: "bad" },
      }),
    });
    const broken = await showTopic(unreadable.ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "#1",
    });
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.failure.code).toBe("MALFORMED_RESPONSE");

    const cycling = harness({
      send: () => answered(listReply({ markers: [markerPayload(1)] })),
      readTranscriptPage: () => ({
        ok: true,
        page: { rows: [], nextBefore: "ui-msg-x", hasMore: true },
      }),
    });
    const cycle = await showTopic(cycling.ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "#1",
    });
    expect(cycle.ok).toBe(false);
    if (!cycle.ok) expect(cycle.failure.code).toBe("unreadable-transcript");

    let calls = 0;
    const endless = harness({
      send: () => answered(listReply({ markers: [markerPayload(1)] })),
      readTranscriptPage: () => {
        calls += 1;
        return { ok: true, page: { rows: [], nextBefore: `page-${calls}`, hasMore: true } };
      },
    });
    const tooLong = await showTopic(endless.ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "#1",
    });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.failure.code).toBe("transcript-too-long");
    expect(calls).toBe(TOPIC_TRANSCRIPT_MAX_PAGES);
  });
});

describe("assembling the text", () => {
  const listWithMarkers = () =>
    answered(
      listReply({
        markers: [markerPayload(1, { id: "marker-1", anchor_message_id: "ui-msg-120" })],
        context_message_count: 120,
      }),
    );

  it("cuts the ordinary tier but keeps the complete text for --out", async () => {
    const transcript = transcriptOf(120, (position) => `message ${position} ${"x".repeat(180)}`);
    const { ports } = harness({
      send: listWithMarkers,
      readTranscriptPage: pagedTranscript(transcript, 50),
    });
    const reading = shown(
      await showTopic(ports, {
        agentId: AGENT,
        conversationId: CONVERSATION,
        selector: "#1",
      }),
    );
    expect(reading.budgetBytes).toBe(TOPIC_SHOW_DISPLAY_MAX_BYTES);
    expect(reading.truncated).toBe(true);
    expect(reading.bytes).toBeLessThanOrEqual(TOPIC_SHOW_DISPLAY_MAX_BYTES);
    expect(reading.omittedMessageCount).toBeGreaterThan(0);
    expect(reading.completeBytes).toBeGreaterThan(reading.bytes);
    expect(reading.body).toContain("more messages not shown");
    expect(reading.completeText).toContain("message 120");
  });

  it("lets --full reach messages the ordinary tier cut", async () => {
    const transcript = transcriptOf(120, (position) => `message ${position} ${"x".repeat(180)}`);
    const { ports } = harness({
      send: listWithMarkers,
      readTranscriptPage: pagedTranscript(transcript, 50),
    });
    const reading = shown(
      await showTopic(ports, {
        agentId: AGENT,
        conversationId: CONVERSATION,
        selector: "#1",
        full: true,
      }),
    );
    expect(reading.budgetBytes).toBe(TOPIC_SHOW_FULL_MAX_BYTES);
    expect(reading.bytes).toBeLessThanOrEqual(TOPIC_SHOW_FULL_MAX_BYTES);
    expect(reading.completeBytes).toBeGreaterThan(TOPIC_SHOW_DISPLAY_MAX_BYTES);
  });

  it("never splits a multi-byte character while cutting", async () => {
    const transcript = transcriptOf(60, (position) => `第${position}段 ${"汉字".repeat(100)}`);
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [markerPayload(1, { id: "marker-1", anchor_message_id: "ui-msg-60" })],
          }),
        ),
      readTranscriptPage: pagedTranscript(transcript, 100),
    });
    const reading = shown(
      await showTopic(ports, {
        agentId: AGENT,
        conversationId: CONVERSATION,
        selector: "#1",
      }),
    );
    expect(reading.bytes).toBeLessThanOrEqual(TOPIC_SHOW_DISPLAY_MAX_BYTES);
    expect(reading.text).not.toContain("\uFFFD");
    expect(reading.truncated).toBe(true);
  });

  it("starts paging at a caller-supplied cursor", async () => {
    const firstBefore: Array<string | undefined> = [];
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [
              markerPayload(1, { id: "marker-1", anchor_message_id: "ui-msg-2" }),
              markerPayload(2, { id: "marker-2", anchor_message_id: "ui-msg-4" }),
            ],
          }),
        ),
      readTranscriptPage: (request) => {
        firstBefore.push(request.before);
        return pagedTranscript(
          transcriptOf(6, (position) => `text ${position}`),
          2,
        )(request);
      },
    });
    const request: TopicShowRequest = {
      agentId: AGENT,
      conversationId: CONVERSATION,
      selector: "#2",
      transcriptBefore: "ui-msg-6",
    };
    shown(await showTopic(ports, request));
    expect(firstBefore[0]).toBe("ui-msg-6");
  });
});
