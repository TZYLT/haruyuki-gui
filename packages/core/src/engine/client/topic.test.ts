/**
 * The topic data plane's actions: list shapes, the write and the service.
 *
 * These cases pin:
 *
 * - the default list is blocks, and the `--context` rows are in context order
 *   while their `#n` stays in write order;
 * - `--all` is a per-conversation fan-out marked degraded, keeps a failed
 *   conversation in that degradation, and refuses a fully unreadable sweep;
 * - an invalid write sends nothing, and a refusal — including the
 *   hidden-conversation read-only sentence — is an answer rather than success;
 * - the service mounts all four actions over the same ports.
 */

import { describe, expect, it } from "vitest";

import { createTopicService, listTopics, markTopic, validateTopicMarkRequest } from "./topic.js";
import {
  AGENT,
  CONVERSATION,
  answered,
  blockPayload,
  failed,
  harness,
  listReply,
  markReply,
  markerPayload,
  pagedTranscript,
  transcriptOf,
} from "./topic-test-support.js";

/* ------------------------------------------------------------------------- */
/* List shapes                                                               */
/* ------------------------------------------------------------------------- */

describe("the three list shapes", () => {
  it("defaults to blocks and never presents them as marker numbers", async () => {
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [markerPayload(1)],
            blocks: [blockPayload({ index: 1 }), blockPayload({ index: 2, title: null })],
            context_message_count: 5,
          }),
        ),
    });
    const settled = await listTopics(ports, { agentId: AGENT, conversationId: CONVERSATION });
    if (!settled.ok) throw new Error("list failed");
    expect(settled.value.mode).toBe("blocks");
    if (settled.value.mode !== "blocks") return;
    expect(settled.value.blocks.map((block) => block.index)).toEqual([1, 2]);
    expect(settled.value.contextMessageCount).toBe(5);
  });

  it("orders --context rows by context position but keeps #n in write order", async () => {
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [
              markerPayload(1, { id: "marker-1", anchor_index: null }),
              markerPayload(2, { id: "marker-2", anchor_index: 2 }),
              markerPayload(3, { id: "marker-3", anchor_index: 0 }),
              markerPayload(4, { id: "marker-4", anchor_index: 1 }),
            ],
            context_message_count: 4,
          }),
        ),
    });
    const settled = await listTopics(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      mode: "context",
    });
    if (!settled.ok) throw new Error("list failed");
    if (settled.value.mode !== "context") throw new Error("wrong mode");
    expect(settled.value.markers.map((marker) => marker.number)).toEqual([1, 3, 4, 2]);
    expect(settled.value.markers.map((marker) => marker.id)).toEqual([
      "marker-1",
      "marker-3",
      "marker-4",
      "marker-2",
    ]);
  });

  it("fans --all out per conversation, newest first, and marks the compromise", async () => {
    const { ports, sent } = harness({
      listConversations: () => ({ ok: true, ids: ["conv-a", "conv-b"], complete: true }),
      send: (request) => {
        const conversationId = (request.body as { conversation_id: string }).conversation_id;
        return answered(
          listReply({
            conversation_id: conversationId,
            markers:
              conversationId === "conv-a"
                ? [markerPayload(1, { created_at: "2026-12-01T10:00:00.000Z" })]
                : [markerPayload(1, { created_at: "2026-12-02T10:00:00.000Z" })],
          }),
        );
      },
    });
    const settled = await listTopics(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      mode: "all",
    });
    if (!settled.ok) throw new Error("list failed");
    if (settled.value.mode !== "all") throw new Error("wrong mode");
    expect(settled.value.markers.map((marker) => marker.conversationId)).toEqual([
      "conv-b",
      "conv-a",
    ]);
    expect(settled.value.markers.map((marker) => marker.number)).toEqual([1, 1]);
    expect(settled.value.degradation.reasons).toContain("no-agent-wide-wire");
    expect(settled.value.degradation.reasons).toContain("per-conversation-reads");
    expect(settled.value.degradation.reasons).toContain("visibility-decided-by-host");
    expect(settled.value.degradation.capped).toBe(false);
    expect(settled.value.degradation.unreadableConversations).toEqual([]);
    expect(sent).toHaveLength(2);
    expect(
      sent.map((request) => (request.body as { conversation_id: string }).conversation_id),
    ).toEqual(["conv-a", "conv-b"]);
  });

  it("keeps a conversation it could not read in the degradation", async () => {
    const { ports } = harness({
      listConversations: () => ({ ok: true, ids: ["conv-a", "conv-b"], complete: true }),
      send: (request) =>
        (request.body as { conversation_id: string }).conversation_id === "conv-a"
          ? failed("REJECTED", "not_found: no conversation with that id exists")
          : answered(
              listReply({
                conversation_id: "conv-b",
                markers: [markerPayload(1, { id: "marker-b" })],
              }),
            ),
    });
    const settled = await listTopics(ports, { agentId: AGENT, mode: "all" });
    if (!settled.ok) throw new Error("list failed");
    if (settled.value.mode !== "all") throw new Error("wrong mode");
    expect(settled.value.markers.map((marker) => marker.id)).toEqual(["marker-b"]);
    expect(settled.value.degradation.unreadableConversations).toEqual([
      { conversationId: "conv-a", message: "not_found: no conversation with that id exists" },
    ]);
  });

  it("refuses an agent-wide reading when every conversation failed", async () => {
    const { ports } = harness({
      listConversations: () => ({ ok: true, ids: ["conv-a", "conv-b"], complete: true }),
      send: () => failed("TIMEOUT"),
    });
    const settled = await listTopics(ports, { agentId: AGENT, mode: "all" });
    expect(settled.ok).toBe(false);
    if (!settled.ok) expect(settled.failure.code).toBe("unavailable");
  });

  it("passes an enumerator failure through and records an enumeration cap", async () => {
    const unreachable = harness({
      listConversations: () => ({ ok: false, error: { code: "NOT_CONNECTED", detail: "gone" } }),
    });
    const lost = await listTopics(unreachable.ports, { agentId: AGENT, mode: "all" });
    expect(lost.ok).toBe(false);
    if (!lost.ok) expect(lost.failure.code).toBe("NOT_CONNECTED");

    const capped = harness({
      listConversations: () => ({ ok: true, ids: ["conv-a", "conv-b", "conv-c"], complete: true }),
      send: (request) =>
        answered(
          listReply({
            conversation_id: (request.body as { conversation_id: string }).conversation_id,
            markers: [],
          }),
        ),
    });
    const settled = await listTopics(capped.ports, {
      agentId: AGENT,
      mode: "all",
      maxConversations: 2,
    });
    if (!settled.ok) throw new Error("list failed");
    if (settled.value.mode !== "all") throw new Error("wrong mode");
    expect(settled.value.degradation.capped).toBe(true);
    expect(settled.value.degradation.reasons).toContain("enumeration-truncated");
  });

  it("refuses a list without a conversation and an unknown mode", async () => {
    const { ports } = harness();
    const noConversation = await listTopics(ports, { agentId: AGENT });
    expect(noConversation.ok).toBe(false);
    if (!noConversation.ok) expect(noConversation.failure.code).toBe("invalid-request");

    const unknownMode = await listTopics(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      mode: "everything" as never,
    });
    expect(unknownMode.ok).toBe(false);
    if (!unknownMode.ok) expect(unknownMode.failure.code).toBe("invalid-request");
  });
});

/* ------------------------------------------------------------------------- */
/* The write                                                                 */
/* ------------------------------------------------------------------------- */

describe("writing a marker", () => {
  it("normalises the title and summary and returns the receipt", async () => {
    const { ports, marks } = harness({
      mark: () => ({ ok: true, data: markReply({ turns_since_previous: 2 }) }),
    });
    const settled = await markTopic(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      title: "  Auth   token refresh ",
      summary: "  the   bug ",
    });
    if (!settled.ok) throw new Error("mark failed");
    expect(marks).toEqual([
      {
        conversation_id: CONVERSATION,
        agent_id: AGENT,
        title: "Auth token refresh",
        summary: "the bug",
      },
    ]);
    expect(settled.value).toMatchObject({
      markerId: "marker-9",
      turnsSincePrevious: 2,
      anchorMessageId: "ui-msg-9",
    });
  });

  it("omits an empty summary from the body", async () => {
    const { ports, marks } = harness();
    await markTopic(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      title: "A topic",
      summary: "   ",
    });
    expect(marks[0]).not.toHaveProperty("summary");
  });

  it("keeps a hidden-conversation refusal and the engine's own sentence", async () => {
    const payload = {
      success: false,
      conversation_id: CONVERSATION,
      marker_id: null,
      anchor_message_id: null,
      context_message_count: 0,
      turns_since_previous: null,
      error: "Hidden conversations are read-only.",
    };
    const { ports } = harness({ mark: () => ({ ok: true, data: payload }) });
    const settled = await markTopic(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      title: "A topic",
    });
    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.failure.code).toBe("refused");
    expect(settled.failure.message).toBe("Hidden conversations are read-only.");
  });

  it("passes a classified engine failure through with its engine text", async () => {
    const { ports } = harness({
      mark: () => ({
        ok: false,
        error: {
          code: "REJECTED",
          detail: "the engine refused request r9",
          engineText: "Hidden conversations are read-only.",
        },
      }),
    });
    const settled = await markTopic(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      title: "A topic",
    });
    expect(settled.ok).toBe(false);
    if (!settled.ok) {
      expect(settled.failure.code).toBe("REJECTED");
      expect(settled.failure.message).toBe("Hidden conversations are read-only.");
    }
  });

  it("refuses an over-long title or summary before writing anything", async () => {
    const { ports, marks } = harness();
    const longTitle = await markTopic(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      title: "t".repeat(61),
    });
    expect(longTitle.ok).toBe(false);
    if (!longTitle.ok) expect(longTitle.failure.code).toBe("invalid-request");

    const longSummary = await markTopic(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      title: "ok",
      summary: "s".repeat(601),
    });
    expect(longSummary.ok).toBe(false);
    if (!longSummary.ok) expect(longSummary.failure.code).toBe("invalid-request");

    const empty = await markTopic(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      title: "   ",
    });
    expect(empty.ok).toBe(false);
    expect(marks).toHaveLength(0);
  });

  it("validates a request purely and reports why", () => {
    expect(
      validateTopicMarkRequest({ agentId: AGENT, conversationId: CONVERSATION, title: "  ok  " }),
    ).toEqual({
      ok: true,
      input: { agentId: AGENT, conversationId: CONVERSATION, title: "ok" },
    });
    expect(validateTopicMarkRequest({ agentId: AGENT, title: "ok" })).toMatchObject({ ok: false });
  });

  it("discards a receipt that names another conversation", async () => {
    const { ports } = harness({
      mark: () => ({ ok: true, data: markReply({ conversation_id: "someone-else" }) }),
    });
    const settled = await markTopic(ports, {
      agentId: AGENT,
      conversationId: CONVERSATION,
      title: "A topic",
    });
    expect(settled.ok).toBe(false);
    if (!settled.ok) expect(settled.failure.code).toBe("unreadable-answer");
  });
});

/* ------------------------------------------------------------------------- */
/* The service                                                               */
/* ------------------------------------------------------------------------- */

describe("the service", () => {
  it("wires all four actions over the same ports", async () => {
    const { ports } = harness({
      send: () =>
        answered(
          listReply({
            markers: [markerPayload(1, { anchor_message_id: "ui-msg-1" })],
            blocks: [blockPayload()],
          }),
        ),
      readTranscriptPage: pagedTranscript(
        transcriptOf(3, (position) => `text ${position}`),
        10,
      ),
    });
    const service = createTopicService(ports);

    expect((await service.list({ agentId: AGENT, conversationId: CONVERSATION })).ok).toBe(true);
    expect(
      (
        await service.resolve({
          agentId: AGENT,
          conversationId: CONVERSATION,
          selector: "#1",
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await service.show({
          agentId: AGENT,
          conversationId: CONVERSATION,
          selector: "#1",
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await service.mark({
          agentId: AGENT,
          conversationId: CONVERSATION,
          title: "A topic",
        })
      ).ok,
    ).toBe(true);
  });
});
