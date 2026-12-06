/**
 * The topic readers, and the paged body a show builds over them.
 *
 * Two kinds of proof live here, and they are deliberately separate:
 *
 * - the reader's own contract: which cursor pages the transcript, in which
 *   order rows arrive, what a readable row is, and how a refused or broken
 *   answer is classified;
 * - the data depth of one show: the page boundaries the engine answered, the
 *   cursor sequence this build asked for, and the two ends -- the topic's and
 *   the session's -- stated as different facts.
 *
 * The export bytes are proved beside the host that writes them, not here: a
 * reader test that also asserted file content would let one failing assertion
 * explain either behaviour.
 */

import { describe, expect, it } from "vitest";

import { createFrameReader } from "./frame-reader.js";
import { showTopic } from "./topic-locate.js";
import { createTopicTitleIndexReader, createTopicTranscriptReader } from "./topic-readers.js";
import {
  TOPIC_INDEX_MAX_PAGES,
  TOPIC_INDEX_PAGE_LIMIT,
  TOPIC_TRANSCRIPT_PAGE_LIMIT,
} from "./topic-types.js";
import type {
  TopicSettled,
  TopicShowReading,
  TopicTitleIndexRead,
  TopicTranscriptPageRequest,
} from "./topic-types.js";
import {
  AGENT,
  CONVERSATION,
  answered,
  failed,
  listReply,
  markerPayload,
} from "./topic-test-support.js";
import type { CommandRequest, CommandResult } from "./types.js";

/** One message entry in the engine's own shape; ids are the anchors. */
function message(
  id: string,
  messageType: "user_message" | "assistant_message" | "tool_call_message",
  text: string,
): Record<string, unknown> {
  return {
    id,
    message_type: messageType,
    role: messageType.split("_")[0],
    content: [{ type: "text", text }],
  };
}

/** One `message.list` answer for the given newest-first slice. */
function pageAnswer(
  rows: readonly Record<string, unknown>[],
  hasMore: boolean,
  nextBefore: string | null,
): Record<string, unknown> {
  return { messages: rows, has_more: hasMore, next_before: nextBefore };
}

/** A transcript of `count` alternating messages, ids `msg-1`..`msg-N`. */
function transcript(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_unused, index) =>
    message(
      `msg-${index + 1}`,
      index % 2 === 0 ? "user_message" : "assistant_message",
      `text ${index + 1}`,
    ),
  );
}

/**
 * Dispatch one command: `topic.list` answers markers, `message.list` pages.
 *
 * `newestFirst` is the engine's own order; each answer is a slice from the
 * cursor, and `next_before` is the last row it answered.
 */
function dispatcher(
  markers: readonly Record<string, unknown>[],
  newestFirst: readonly Record<string, unknown>[],
  pageSize: number,
): (request: CommandRequest) => Promise<CommandResult> {
  return async (request) => {
    if (request.capability === "topic.list") {
      return answered(listReply({ conversation_id: CONVERSATION, markers }));
    }

    const body = request.body as { query?: { before?: string; limit?: number } } | null;
    const before = body?.query?.before;
    const start = before === undefined ? 0 : newestFirst.findIndex((row) => row.id === before) + 1;
    const slice = newestFirst.slice(start, start + pageSize);
    const next = slice[slice.length - 1]?.["id"];

    return answered(
      pageAnswer(
        slice,
        start + slice.length < newestFirst.length,
        typeof next === "string" ? next : null,
      ),
    );
  };
}

/** The reading of a settled show, or a test failure naming the sentence. */
function shown(settled: TopicSettled<TopicShowReading>): TopicShowReading {
  if (!settled.ok) throw new Error(settled.failure.message);

  return settled.value;
}

describe("the transcript reader", () => {
  it("asks for the newest page with before, and maps only person-visible text", async () => {
    const requests: TopicTranscriptPageRequest[] = [];
    const send = async (request: CommandRequest): Promise<CommandResult> => {
      const body = request.body as { conversation_id: string; query: Record<string, unknown> };

      expect(request.capability).toBe("message.list");
      expect(body.conversation_id).toBe(CONVERSATION);
      expect(body.query["order"]).toBe("desc");
      expect(body.query["limit"]).toBe(TOPIC_TRANSCRIPT_PAGE_LIMIT);

      return answered(
        pageAnswer(
          [
            message("msg-3", "assistant_message", "third"),
            message("msg-2", "tool_call_message", ""),
            message("msg-1", "user_message", "first"),
          ],
          false,
          null,
        ),
      );
    };
    const read = createTopicTranscriptReader(send);
    requests.push({
      agentId: AGENT,
      conversationId: CONVERSATION,
      limit: TOPIC_TRANSCRIPT_PAGE_LIMIT,
    });

    const page = await read(requests[0] as TopicTranscriptPageRequest);

    expect(page.ok).toBe(true);
    if (!page.ok) return;

    expect(page.page.rows).toEqual([
      { id: "msg-3", role: "assistant", text: "third" },
      { id: "msg-2", role: "other", text: "" },
      { id: "msg-1", role: "user", text: "first" },
    ]);
    expect(page.page.nextBefore).toBeNull();
    expect(page.page.hasMore).toBe(false);
  });

  it("sends the previous answer's next_before as the next page's before", async () => {
    const bodies: Array<Record<string, unknown> | undefined> = [];
    const send = async (request: CommandRequest): Promise<CommandResult> => {
      bodies.push((request.body as { query?: Record<string, unknown> }).query);

      return bodies.length === 1
        ? answered(pageAnswer([message("msg-3", "user_message", "third")], true, "msg-3"))
        : answered(pageAnswer([message("msg-2", "user_message", "second")], false, null));
    };
    const read = createTopicTranscriptReader(send);

    const first = await read({ agentId: AGENT, conversationId: CONVERSATION, limit: 2 });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.page.hasMore).toBe(true);

    const secondRequest: TopicTranscriptPageRequest = {
      agentId: AGENT,
      conversationId: CONVERSATION,
      limit: 2,
      ...(first.page.nextBefore === null ? {} : { before: first.page.nextBefore }),
    };

    await read(secondRequest);

    expect(bodies).toEqual([
      { limit: 2, order: "desc" },
      { limit: 2, order: "desc", before: "msg-3" },
    ]);
  });

  it("classifies a broken page, an engine failure and an oversized page", async () => {
    const broken = createTopicTranscriptReader(async () => answered({ messages: "no" }));
    const refused = createTopicTranscriptReader(async () => failed("NOT_CONNECTED"));
    const oversized = createTopicTranscriptReader(async () =>
      answered(
        pageAnswer(
          [message("msg-1", "user_message", "a"), message("msg-2", "user_message", "b")],
          false,
          null,
        ),
      ),
    );

    const brokenPage = await broken({ agentId: AGENT, conversationId: CONVERSATION, limit: 1 });
    const refusedPage = await refused({ agentId: AGENT, conversationId: CONVERSATION, limit: 1 });
    const oversizedPage = await oversized({
      agentId: AGENT,
      conversationId: CONVERSATION,
      limit: 1,
    });

    expect(brokenPage.ok).toBe(false);
    expect(refusedPage.ok).toBe(false);
    expect(oversizedPage.ok).toBe(false);
    if (brokenPage.ok || refusedPage.ok || oversizedPage.ok) return;
    expect(brokenPage.error.code).toBe("MALFORMED_RESPONSE");
    expect(refusedPage.error.code).toBe("NOT_CONNECTED");
    expect(oversizedPage.error.code).toBe("MALFORMED_RESPONSE");
  });
});

describe("the title index reader", () => {
  it("walks the index cursor and maps every entry", async () => {
    const cursors: Array<string | undefined> = [];
    const send = async (request: CommandRequest): Promise<CommandResult> => {
      const body = request.body as { agent_id: string; limit: number; cursor?: string };

      expect(request.capability).toBe("topic.index");
      expect(body.agent_id).toBe(AGENT);
      expect(body.limit).toBe(TOPIC_INDEX_PAGE_LIMIT);
      cursors.push(body.cursor);

      const entry = {
        conversation_id: CONVERSATION,
        topic_id: cursors.length === 1 ? "marker-1" : "marker-2",
        title: cursors.length === 1 ? "Second topic" : "First topic",
        created_by: "user",
        created_at: "2026-12-01T10:00:00.000Z",
        anchor_message_id: "msg-9",
        evicted: false,
      };

      return answered(
        cursors.length === 1
          ? {
              success: true,
              agent_id: AGENT,
              entries: [entry],
              total: 2,
              has_more: true,
              next_cursor: "cursor-2",
              hidden_conversations: 0,
              hidden_markers: 0,
            }
          : {
              success: true,
              agent_id: AGENT,
              entries: [entry],
              total: 2,
              has_more: false,
              next_cursor: null,
              hidden_conversations: 0,
              hidden_markers: 0,
            },
      );
    };

    const read = createTopicTitleIndexReader(send);
    const index = await read(AGENT);

    expect(index.ok).toBe(true);
    if (!index.ok) return;
    expect(cursors).toEqual([undefined, "cursor-2"]);
    expect(index.entries).toEqual([
      {
        title: "Second topic",
        conversationId: CONVERSATION,
        markerId: "marker-1",
        createdAt: "2026-12-01T10:00:00.000Z",
        createdBy: "user",
      },
      {
        title: "First topic",
        conversationId: CONVERSATION,
        markerId: "marker-2",
        createdAt: "2026-12-01T10:00:00.000Z",
        createdBy: "user",
      },
    ]);
  });

  it("refuses another agent's answer, a refusal and a cursor that does not advance", async () => {
    const otherAgent = createTopicTitleIndexReader(async () =>
      answered({
        success: true,
        agent_id: "agent-b",
        entries: [],
        has_more: false,
        next_cursor: null,
      }),
    );
    const refusedPage = createTopicTitleIndexReader(async () =>
      answered({ success: false, error: "index is locked", entries: [], has_more: false }),
    );
    const stuck = createTopicTitleIndexReader(async () =>
      answered({
        success: true,
        agent_id: AGENT,
        entries: [],
        has_more: true,
        next_cursor: "same",
      }),
    );

    const other = await otherAgent(AGENT);
    const refusedAnswer = await refusedPage(AGENT);
    const stuckAnswer = await stuck(AGENT);

    expect(other.ok).toBe(false);
    expect(refusedAnswer.ok).toBe(false);
    expect(stuckAnswer.ok).toBe(false);
    if (other.ok || refusedAnswer.ok || stuckAnswer.ok) return;
    expect(other.error.code).toBe("REJECTED");
    expect(refusedAnswer.error.code).toBe("REJECTED");
    expect(refusedAnswer.error.engineText).toBe("index is locked");
    expect(stuckAnswer.error.code).toBe("MALFORMED_RESPONSE");
  });

  it("refuses an index larger than the bounded read rather than shortening it", async () => {
    let pages = 0;
    const send = async (): Promise<CommandResult> => {
      pages += 1;

      return answered({
        success: true,
        agent_id: AGENT,
        entries: [],
        has_more: true,
        next_cursor: `cursor-${pages}`,
      });
    };

    const index = await createTopicTitleIndexReader(send)(AGENT);

    expect(index.ok).toBe(false);
    expect(pages).toBe(TOPIC_INDEX_MAX_PAGES);
  });
});

/**
 * The index answer a shell actually hands this reader.
 *
 * The frame reader strips the verdict before a payload reaches the reader, so an
 * answer with no `success` member is the ordinary success shape. These cases go
 * through the real reader rather than assuming that, and pin the refusal arms a
 * bare payload can still be in.
 */
describe("the index answer the frame reader forwards", () => {
  /** One index entry the engine derives for a marker it wrote. */
  function entry(markerId: string): Record<string, unknown> {
    return {
      conversation_id: CONVERSATION,
      topic_id: markerId,
      title: `Topic ${markerId}`,
      created_by: "user",
      created_at: "2026-12-01T10:00:00.000Z",
      anchor_message_id: "msg-1",
      evicted: false,
    };
  }

  /** The payload one index frame survives the real reader as. */
  function forwarded(body: Record<string, unknown>): unknown {
    const response = createFrameReader().responseOf({
      request_id: "r-index",
      success: true,
      ...body,
    });
    expect(response?.ok).toBe(true);
    return response?.ok === true ? response.data : undefined;
  }

  /** The reading one payload settles to. */
  function readingOf(payload: unknown): Promise<TopicTitleIndexRead> {
    return createTopicTitleIndexReader(async () => answered(payload))(AGENT);
  }

  it("reads the index page with the verdict already stripped", async () => {
    const payload = forwarded({
      agent_id: AGENT,
      entries: [entry("marker-1")],
      total: 1,
      has_more: false,
      next_cursor: null,
    });

    expect(Object.keys(payload as object)).not.toContain("success");

    const index = await readingOf(payload);

    expect(index.ok).toBe(true);
    if (!index.ok) return;
    expect(index.entries).toEqual([
      {
        title: "Topic marker-1",
        conversationId: CONVERSATION,
        markerId: "marker-1",
        createdAt: "2026-12-01T10:00:00.000Z",
        createdBy: "user",
      },
    ]);
  });

  it("keeps an empty entries array as a reading and a missing one as unreadable", async () => {
    const empty = await readingOf({
      agent_id: AGENT,
      entries: [],
      has_more: false,
      next_cursor: null,
    });

    expect(empty.ok).toBe(true);
    if (empty.ok) expect(empty.entries).toEqual([]);

    const missing = await readingOf({ agent_id: AGENT, has_more: false, next_cursor: null });

    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("MALFORMED_RESPONSE");
  });

  it("treats an error sentence with no verdict as a refusal, and an empty answer as unreadable", async () => {
    const refusedPayload = await readingOf({ error: "index is locked" });

    expect(refusedPayload.ok).toBe(false);
    if (!refusedPayload.ok) {
      expect(refusedPayload.error.code).toBe("REJECTED");
      expect(refusedPayload.error.engineText).toBe("index is locked");
    }

    const emptyObject = await readingOf({});

    expect(emptyObject.ok).toBe(false);
    if (!emptyObject.ok) expect(emptyObject.error.code).toBe("MALFORMED_RESPONSE");
  });

  it("treats a sentence-less false as a refusal and a non-boolean verdict as unreadable", async () => {
    const refusedPayload = await readingOf({ success: false });

    expect(refusedPayload.ok).toBe(false);
    if (!refusedPayload.ok) {
      expect(refusedPayload.error.code).toBe("REJECTED");
      expect(refusedPayload.error.engineText).toBeUndefined();
    }

    for (const verdict of ["true", 1, null]) {
      const broken = await readingOf({
        success: verdict,
        agent_id: AGENT,
        entries: [],
        has_more: false,
        next_cursor: null,
      });

      expect(broken.ok).toBe(false);
      if (!broken.ok) expect(broken.error.code).toBe("MALFORMED_RESPONSE");
    }
  });
});

describe("the paged body a show reads", () => {
  const markers = [
    markerPayload(1, { id: "marker-1", anchor_message_id: "msg-4" }),
    markerPayload(2, { id: "marker-2", anchor_message_id: "msg-9" }),
  ];

  it("rebuilds the span from the pages it asked for, and states both ends", async () => {
    const requestedBefore: Array<string | undefined> = [];
    const route = dispatcher(markers, [...transcript(12)].reverse(), 3);
    const send = async (request: CommandRequest): Promise<CommandResult> => {
      if (request.capability === "message.list") {
        requestedBefore.push((request.body as { query?: { before?: string } }).query?.before);
      }

      return route(request);
    };

    const reading = shown(
      await showTopic(
        {
          send,
          mark: async () => ({ ok: true, data: {} }),
          listConversations: async () => ({ ok: true, ids: [CONVERSATION], complete: true }),
          readTranscriptPage: createTopicTranscriptReader(send),
          readTitleIndex: createTopicTitleIndexReader(send),
        },
        { agentId: AGENT, conversationId: CONVERSATION, selector: "#2" },
      ),
    );

    // The span is between the two boundaries: msg-5..msg-9.
    expect(reading.messageCount).toBe(5);
    expect(reading.body).toContain("text 5");
    expect(reading.body).toContain("text 9");
    expect(reading.body).not.toContain("text 4");
    expect(reading.body).not.toContain("text 10");

    // Page boundaries and cursors: newest page first, then the page holding the
    // older boundary, which is where paging stops.
    expect(requestedBefore).toEqual([undefined, "msg-10", "msg-7"]);

    // Two ends, two facts: the topic ends at msg-9, the session at msg-12.
    expect(reading.topicEndMessageId).toBe("msg-9");
    expect(reading.conversationEndMessageId).toBe("msg-12");
    expect(reading.newerMessageCount).toBe(3);
    expect(reading.endsConversation).toBe(false);
    expect(reading.startsConversation).toBe(false);
    expect(reading.olderAnchorMissing).toBe(false);
    expect(reading.header).toContain("3 messages before the newest message of the session");
  });

  it("states that the topic ends the session when nothing follows it", async () => {
    const send = dispatcher(
      [markerPayload(1, { id: "marker-1", anchor_message_id: "msg-4" })],
      [...transcript(4)].reverse(),
      100,
    );

    const reading = shown(
      await showTopic(
        {
          send,
          mark: async () => ({ ok: true, data: {} }),
          listConversations: async () => ({ ok: true, ids: [CONVERSATION], complete: true }),
          readTranscriptPage: createTopicTranscriptReader(send),
          readTitleIndex: createTopicTitleIndexReader(send),
        },
        { agentId: AGENT, conversationId: CONVERSATION, selector: "1" },
      ),
    );

    expect(reading.newerMessageCount).toBe(0);
    expect(reading.endsConversation).toBe(true);
    expect(reading.startsConversation).toBe(true);
    expect(reading.topicEndMessageId).toBe("msg-4");
    expect(reading.conversationEndMessageId).toBe("msg-4");
    expect(reading.header).toContain("The topic ends at the newest message of the session.");
    expect(reading.header).toContain("The topic starts at the oldest message of the session.");
  });

  it("locates a topic by title through the index, then reads its pages", async () => {
    const send = async (request: CommandRequest): Promise<CommandResult> => {
      if (request.capability === "topic.index") {
        return answered({
          success: true,
          agent_id: AGENT,
          entries: [
            {
              conversation_id: CONVERSATION,
              topic_id: "marker-1",
              title: "Deploy check",
              created_by: "user",
              created_at: "2026-12-01T10:00:00.000Z",
              anchor_message_id: "msg-3",
              evicted: false,
            },
          ],
          total: 1,
          has_more: false,
          next_cursor: null,
        });
      }

      return dispatcher(
        [markerPayload(1, { id: "marker-1", anchor_message_id: "msg-3" })],
        [...transcript(5)].reverse(),
        100,
      )(request);
    };

    const reading = shown(
      await showTopic(
        {
          send,
          mark: async () => ({ ok: true, data: {} }),
          listConversations: async () => ({ ok: true, ids: [CONVERSATION], complete: true }),
          readTranscriptPage: createTopicTranscriptReader(send),
          readTitleIndex: createTopicTitleIndexReader(send),
        },
        { agentId: AGENT, conversationId: CONVERSATION, selector: "deploy" },
      ),
    );

    expect(reading.target.markerId).toBe("marker-1");
    expect(reading.target.markerNumber).toBe(1);
    expect(reading.messageCount).toBe(3);
    expect(reading.newerMessageCount).toBe(2);
    expect(reading.conversationEndMessageId).toBe("msg-5");
  });
});
