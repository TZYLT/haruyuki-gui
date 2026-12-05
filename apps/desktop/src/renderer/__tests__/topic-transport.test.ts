/**
 * The renderer's topic transport.
 *
 * Four facts are pinned at the three calls a page's host makes: the channel and
 * payload each call sends (the caller's request untouched, the pane's claim
 * added, no mode invented); the route's reading, preview or receipt passed back
 * unchanged; the route's classified refusals passed back with the engine's own
 * sentence; and the two failures that only exist on this side of the bridge -- a
 * bridge that cannot carry the call and an answer that cannot be read -- resolved
 * as values rather than exceptions. The bridge is a fake, so no Electron and no
 * preload are involved, and the channel names and failure table are compared
 * with the main-process routes' own declarations so the two cannot drift.
 */

import { describe, expect, it, vi } from "vitest";

import {
  TOPIC_IPC_FAILURE_CODES,
  TOPIC_LIST_IPC_CHANNEL,
  TOPIC_MARK_IPC_CHANNEL,
} from "../../main/runtime/topic-ipc.js";
import { TOPIC_SHOW_IPC_CHANNEL } from "../../main/runtime/topic-show-ipc.js";
import {
  createTopicTransport,
  TOPIC_TRANSPORT_CHANNELS,
  TOPIC_TRANSPORT_FAILURE_CODES,
  type TopicListTransportReply,
  type TopicMarkTransportReply,
  type TopicPaneClaim,
  type TopicShowTransportReply,
} from "../topic-transport.js";

/** What the fake bridge resolves; the transport validates it like any answer. */
type ReplyFixture = unknown;

/** The pane claim the host built the transport with. */
const CLAIM: TopicPaneClaim = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conv-1",
};

/** One blocks reading, as the main process forwards it. */
const READING = {
  mode: "blocks",
  conversationId: "conv-1",
  contextMessageCount: 0,
  blocks: [],
};

/** One write receipt, as the main process forwards it. */
const RECEIPT = { markerId: "marker-1", conversationId: "conv-1" };

/** One preview reading, as the main process forwards it. */
const PREVIEW = {
  target: { markerNumber: 2, conversationId: "conv-1", markerId: "marker-1" },
  text: "the marker text",
  completeText: "the marker text, in full",
  bytes: 16,
  budgetBytes: 8000,
  completeBytes: 21,
  messageCount: 3,
  shownMessageCount: 2,
  truncated: false,
};

/** @param reply the answer the fake bridge resolves @returns the fake + the transport */
function harnessOf(reply: ReplyFixture | Error = { ok: true, reading: READING }) {
  const invoke = vi.fn(async (_channel: string, _payload?: unknown) => {
    if (reply instanceof Error) throw reply;

    return reply;
  });

  return { invoke, transport: createTopicTransport({ bridge: { invoke }, claim: CLAIM }) };
}

/** The refusals the route can answer; each must survive the transport untouched. */
const REFUSALS = [
  {
    code: "refused",
    detail: "the engine refused the topic request",
    engineText: "the conversation is hidden",
  },
  { code: "timeout", detail: "the engine did not answer in time", engineText: null },
  { code: "disconnected", detail: "there is no live link", engineText: null },
  { code: "stale", detail: "the conversation changed while the request was out", engineText: null },
  { code: "invalid-request", detail: "the request is not a topic request", engineText: null },
] as const;

describe("createTopicTransport", () => {
  it("pins its channels and failure table to the main route's own declarations", () => {
    expect(TOPIC_TRANSPORT_CHANNELS.list).toBe(TOPIC_LIST_IPC_CHANNEL);
    expect(TOPIC_TRANSPORT_CHANNELS.mark).toBe(TOPIC_MARK_IPC_CHANNEL);
    expect(TOPIC_TRANSPORT_CHANNELS.show).toBe(TOPIC_SHOW_IPC_CHANNEL);
    expect(TOPIC_TRANSPORT_FAILURE_CODES).toEqual(TOPIC_IPC_FAILURE_CODES);
  });

  it("invokes the list channel with the caller's mode and the pane claim", async () => {
    const { invoke, transport } = harnessOf();

    await transport.list({ mode: "blocks" });

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(TOPIC_TRANSPORT_CHANNELS.list, {
      mode: "blocks",
      claim: CLAIM,
    });
  });

  it("does not turn the context shape into the agent-wide one", async () => {
    const { invoke, transport } = harnessOf();

    await transport.list({ mode: "context" });

    expect(invoke.mock.calls[0]?.[1]).toEqual({ mode: "context", claim: CLAIM });
    expect(invoke.mock.calls[0]?.[1]).not.toHaveProperty("mode", "all");
  });

  it("hands the agent-wide shape and its bound through untouched", async () => {
    const { invoke, transport } = harnessOf();

    await transport.list({ mode: "all", maxConversations: 3 });

    expect(invoke.mock.calls[0]?.[1]).toEqual({
      mode: "all",
      maxConversations: 3,
      claim: CLAIM,
    });
  });

  it("invokes the mark channel with the title and the pane claim", async () => {
    const { invoke, transport } = harnessOf({ ok: true, receipt: RECEIPT });

    await transport.mark({ title: "Release notes" });

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(TOPIC_TRANSPORT_CHANNELS.mark, {
      title: "Release notes",
      claim: CLAIM,
    });
  });

  it("adds a stated summary and omits an absent one", async () => {
    const { invoke, transport } = harnessOf({ ok: true, receipt: RECEIPT });

    await transport.mark({ title: "Release notes", summary: "what shipped" });

    expect(invoke.mock.calls[0]?.[1]).toEqual({
      title: "Release notes",
      summary: "what shipped",
      claim: CLAIM,
    });

    const second = harnessOf({ ok: true, receipt: RECEIPT });

    await second.transport.mark({ title: "Release notes" });

    expect(second.invoke.mock.calls[0]?.[1]).not.toHaveProperty("summary");
  });

  it("invokes the show channel with the conversation, selector and pane claim", async () => {
    const { invoke, transport } = harnessOf({ ok: true, reading: PREVIEW });

    await transport.show({ conversationId: "conv-1", selector: "#2" });

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(TOPIC_TRANSPORT_CHANNELS.show, {
      conversationId: "conv-1",
      selector: "#2",
      claim: CLAIM,
    });
  });

  it("states the wider text tier when the caller asks for it, and omits it otherwise", async () => {
    const wide = harnessOf({ ok: true, reading: PREVIEW });
    const ordinary = harnessOf({ ok: true, reading: PREVIEW });

    await wide.transport.show({ conversationId: "conv-1", selector: "#2", full: true });
    await ordinary.transport.show({ conversationId: "conv-1", selector: "#2" });

    expect(wide.invoke.mock.calls[0]?.[1]).toMatchObject({ full: true });
    expect(ordinary.invoke.mock.calls[0]?.[1]).not.toHaveProperty("full");
  });

  it("passes a reading back unchanged", async () => {
    const { transport } = harnessOf();

    const reply: TopicListTransportReply = await transport.list({ mode: "blocks" });

    expect(reply).toEqual({ ok: true, reading: READING });
  });

  it("passes a preview back unchanged", async () => {
    const { transport } = harnessOf({ ok: true, reading: PREVIEW });

    const reply: TopicShowTransportReply = await transport.show({
      conversationId: "conv-1",
      selector: "the decision",
    });

    expect(reply).toEqual({ ok: true, reading: PREVIEW });
  });

  it("passes a receipt back unchanged", async () => {
    const { transport } = harnessOf({ ok: true, receipt: RECEIPT });

    const reply: TopicMarkTransportReply = await transport.mark({ title: "Release notes" });

    expect(reply).toEqual({ ok: true, receipt: RECEIPT });
  });

  it.each(REFUSALS)("passes the $code refusal through with its engine text", async (refusal) => {
    const { transport } = harnessOf({ ok: false, ...refusal });

    const reply = await transport.list({ mode: "blocks" });

    expect(reply).toEqual({ ok: false, ...refusal });
  });

  it.each(REFUSALS)("passes the $code preview refusal through unchanged", async (refusal) => {
    const { transport } = harnessOf({ ok: false, ...refusal });

    const reply = await transport.show({ conversationId: "conv-1", selector: "#2" });

    // A `stale` answer is the route's late-answer refusal: the transport hands it
    // on rather than waiting for a newer preview, and the page never treats it as
    // a reading it may draw.
    expect(reply).toEqual({ ok: false, ...refusal });
  });

  it("passes a mark refusal through with its engine text", async () => {
    const { transport } = harnessOf({
      ok: false,
      code: "refused",
      detail: "the engine refused the topic request",
      engineText: "the conversation is hidden",
    });

    const reply = await transport.mark({ title: "Release notes" });

    expect(reply).toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the topic request",
      engineText: "the conversation is hidden",
    });
  });

  it("classifies a rejected bridge call as transport-failed", async () => {
    const { transport } = harnessOf(new Error("BRIDGE_CHANNEL_DENIED"));

    const reply = await transport.list({ mode: "blocks" });

    expect(reply.ok ? null : reply.code).toBe("transport-failed");
    expect(reply.ok ? null : reply.engineText).toBeNull();
  });

  it("classifies a missing preload bridge as transport-failed", async () => {
    const transport = createTopicTransport({ bridge: null, claim: CLAIM });

    const reply = await transport.mark({ title: "Release notes" });

    expect(reply.ok ? null : reply.code).toBe("transport-failed");
  });

  it("classifies an answer without its reading as unreadable-answer", async () => {
    const { transport } = harnessOf({ ok: true });

    const reply = await transport.list({ mode: "blocks" });

    expect(reply.ok ? null : reply.code).toBe("unreadable-answer");
  });

  it("classifies a writing answer on the list channel as unreadable-answer", async () => {
    const { transport } = harnessOf({ ok: true, receipt: RECEIPT });

    const reply = await transport.list({ mode: "blocks" });

    expect(reply.ok ? null : reply.code).toBe("unreadable-answer");
  });

  it("classifies a failure code the route never answers as unreadable-answer", async () => {
    const { transport } = harnessOf({
      ok: false,
      code: "SOMETHING_ELSE",
      detail: "x",
      engineText: null,
    });

    const reply = await transport.list({ mode: "blocks" });

    expect(reply.ok ? null : reply.code).toBe("unreadable-answer");
  });

  it("classifies an answer without its preview reading as unreadable-answer", async () => {
    const { transport } = harnessOf({ ok: true });

    const reply = await transport.show({ conversationId: "conv-1", selector: "#2" });

    expect(reply.ok ? null : reply.code).toBe("unreadable-answer");
  });

  it("classifies a missing preload bridge on the show channel as transport-failed", async () => {
    const transport = createTopicTransport({ bridge: null, claim: CLAIM });

    const reply = await transport.show({ conversationId: "conv-1", selector: "#2" });

    expect(reply.ok ? null : reply.code).toBe("transport-failed");
  });

  it("sends the export as the show channel's write operation, naming no text", async () => {
    const { invoke, transport } = harnessOf({
      ok: true,
      receipt: { path: "C:\\tmp\\topic-2.md", bytes: 42, overwritten: true },
    });

    await transport.export?.({ conversationId: "conv-1", selector: "#2" });

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(TOPIC_TRANSPORT_CHANNELS.show, {
      operation: "export",
      conversationId: "conv-1",
      selector: "#2",
      claim: CLAIM,
    });
  });

  it("passes the export receipt back with the bytes measured on the file", async () => {
    const receipt = { path: "C:\\tmp\\topic-2.md", bytes: 42, overwritten: false };
    const { transport } = harnessOf({ ok: true, receipt });

    const reply = await transport.export?.({ conversationId: "conv-1", selector: "#2" });

    expect(reply).toEqual({ ok: true, receipt });
  });

  it("passes a cancelled export back as a value, not as a failure of the page", async () => {
    const { transport } = harnessOf({
      ok: false,
      code: "cancelled",
      detail: "the reader declined the write.",
      engineText: null,
    });

    const reply = await transport.export?.({ conversationId: "conv-1", selector: "#2" });

    expect(reply).toEqual({
      ok: false,
      code: "cancelled",
      detail: "the reader declined the write.",
      engineText: null,
    });
  });

  it("classifies a receipt that cannot state its bytes as unreadable-answer", async () => {
    const { transport } = harnessOf({
      ok: true,
      receipt: { path: "C:\\tmp\\topic-2.md", overwritten: false },
    });

    const reply = await transport.export?.({ conversationId: "conv-1", selector: "#2" });

    expect(reply?.ok ? null : reply?.code).toBe("unreadable-answer");
  });
});
