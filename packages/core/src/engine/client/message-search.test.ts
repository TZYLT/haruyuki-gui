/**
 * The message search read.
 *
 * The cases below pin what the module exists for:
 *
 * - **the request is built to the wire, not near it** - the terminal's default
 *   page size, the `fts` default mode, the runtime object, and `all_agents` only
 *   when the caller literally asked for it;
 * - **a malformed request never reaches the transport** - blank queries,
 *   unreadable or reversed date bounds, blank ids, unknown modes and
 *   non-numeric limits are refused locally, because the engine's inbound guard
 *   drops such a frame without answering and the client would only see a
 *   timeout;
 * - **the answer decodes whole** - every result becomes an agent/conversation/
 *   message triple, an empty list is a successful empty answer, an unattributable
 *   result is dropped and counted, and an unreadable element refuses the answer
 *   instead of silently shortening the list;
 * - **the scope refusal stays distinct** - the engine's documented
 *   `invalid_scope` token is its own failure code, every other engine refusal
 *   keeps its own path, and a sender that throws is a transport failure rather
 *   than a search result;
 * - **the widening takes two keys** - an explicit `allAgents: true` and a host
 *   authorization; either one alone sends nothing;
 * - **the read sends one read request** - the transport spy sees exactly the
 *   request shape (no frame type, no request id, no second member), once per
 *   attempt, and never for a request that was refused.
 */

import { describe, expect, it, vi } from "vitest";

import { wireIdOf } from "./capability-names.js";

import {
  MESSAGE_SEARCH_DEFAULT_LIMIT,
  MESSAGE_SEARCH_DEFAULT_MODE,
  MESSAGE_SEARCH_MAX_LIMIT,
  MESSAGE_SEARCH_MIN_LIMIT,
  MESSAGE_SEARCH_MODES,
  buildMessageSearchRequest,
  createMessageSearch,
  decodeMessageSearchResponse,
} from "./message-search.js";
import type {
  MessageSearchAction,
  MessageSearchHit,
  MessageSearchPorts,
  MessageSearchRequest,
  MessageSearchTransportReply,
  MessageSearchWireRequest,
} from "./message-search.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The agent every request is about. */
const AGENT = "agent-a";

/** The conversation every request is made from. */
const CONVERSATION = "conversation-a";

/** One result element, in the shape the engine sends it. */
function resultOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    message_id: "message-1",
    created_at: "2026-12-01T10:00:00.000Z",
    agent_id: AGENT,
    conversation_id: CONVERSATION,
    message_type: "user_message",
    content: "hello",
    ...overrides,
  };
}

/** One successful response body. */
function responseOf(
  results: readonly unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { success: true, results, ...overrides };
}

/** One refused response body. */
function refusalOf(error: string): Record<string, unknown> {
  return { success: false, results: [], error };
}

/** The transport's call signature, so a spy is typed rather than inferred. */
type Send = (request: MessageSearchWireRequest) => Promise<MessageSearchTransportReply>;

type SendSpy = ReturnType<typeof vi.fn<Send>>;

/** Read the one request a spy was handed. */
function wireOf(send: SendSpy): MessageSearchWireRequest {
  const call = send.mock.calls[0];

  if (call === undefined) {
    throw new Error("expected the transport to have been called");
  }

  return call[0];
}

/** Build one action whose transport answers the same reply every time. */
function actionWith(
  reply: MessageSearchTransportReply,
  extra: Omit<Partial<MessageSearchPorts>, "send"> = {},
): { action: MessageSearchAction; send: SendSpy } {
  const send = vi.fn<Send>(async () => reply);

  return { action: createMessageSearch({ send, ...extra }), send };
}

/** A request value that TypeScript accepts but the wire must refuse. */
function asRequest(value: unknown): MessageSearchRequest {
  return value as MessageSearchRequest;
}

/* ------------------------------------------------------------------------- */
/* Building the request                                                      */
/* ------------------------------------------------------------------------- */

describe("buildMessageSearchRequest", () => {
  it("builds the smallest request with the terminal's defaults", () => {
    const built = buildMessageSearchRequest({
      query: "hello",
      runtime: { agentId: AGENT },
    });

    expect(built).toEqual({
      ok: true,
      request: {
        runtime: { agent_id: AGENT },
        query: "hello",
        search_mode: MESSAGE_SEARCH_DEFAULT_MODE,
        limit: MESSAGE_SEARCH_DEFAULT_LIMIT,
      },
    });
    expect(MESSAGE_SEARCH_DEFAULT_MODE).toBe("fts");
    expect(MESSAGE_SEARCH_DEFAULT_LIMIT).toBe(10);
    expect(MESSAGE_SEARCH_MODES).toEqual(["fts", "vector", "hybrid"]);
  });

  it("forwards an explicit mode, page size, bounds and the narrowing filter", () => {
    const built = buildMessageSearchRequest({
      query: "compaction",
      searchMode: "hybrid",
      limit: 25,
      startDate: "2026-11-01T00:00:00.000Z",
      endDate: "2026-11-30T23:59:59.000Z",
      runtime: { agentId: AGENT, conversationId: CONVERSATION },
      conversationId: "conversation-b",
    });

    expect(built).toEqual({
      ok: true,
      request: {
        runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
        query: "compaction",
        search_mode: "hybrid",
        limit: 25,
        start_date: "2026-11-01T00:00:00.000Z",
        end_date: "2026-11-30T23:59:59.000Z",
        conversation_id: "conversation-b",
      },
    });
  });

  it.each([
    [0, 1],
    [-5, 1],
    [12.9, 12],
    [1, 1],
    [100, 100],
    [250, 100],
  ] as const)("clamps a page size of %s to %s", (given, expected) => {
    const built = buildMessageSearchRequest({
      query: "hello",
      limit: given,
      runtime: { agentId: AGENT },
    });

    expect(built.ok && built.request.limit).toBe(expected);
    expect(expected).toBeGreaterThanOrEqual(MESSAGE_SEARCH_MIN_LIMIT);
    expect(expected).toBeLessThanOrEqual(MESSAGE_SEARCH_MAX_LIMIT);
  });

  it("keeps the date bounds verbatim instead of rewriting them", () => {
    const built = buildMessageSearchRequest({
      query: "hello",
      startDate: "2026-11-01",
      endDate: "2026-11-30T23:59:59+08:00",
      runtime: { agentId: AGENT },
    });

    expect(built.ok && built.request.start_date).toBe("2026-11-01");
    expect(built.ok && built.request.end_date).toBe("2026-11-30T23:59:59+08:00");
  });

  it.each(["", "   ", 42])("refuses the blank or unreadable query %j", (query) => {
    expect(buildMessageSearchRequest(asRequest({ query }))).toEqual({
      ok: false,
      reason: "query",
    });
  });

  it("refuses a query longer than the transport bound", () => {
    expect(
      buildMessageSearchRequest({
        query: "x".repeat(4097),
        runtime: { agentId: AGENT },
      }),
    ).toEqual({ ok: false, reason: "query" });
  });

  it("refuses a mode outside the wire vocabulary", () => {
    expect(
      buildMessageSearchRequest(
        asRequest({ query: "hello", searchMode: "bm25", runtime: { agentId: AGENT } }),
      ),
    ).toEqual({ ok: false, reason: "mode" });
  });

  it.each([["10"], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    "refuses the non-numeric limit %j",
    (limit) => {
      expect(
        buildMessageSearchRequest(
          asRequest({ query: "hello", limit, runtime: { agentId: AGENT } }),
        ),
      ).toEqual({ ok: false, reason: "limit" });
    },
  );

  it("refuses a date bound the engine would silently ignore", () => {
    expect(
      buildMessageSearchRequest({
        query: "hello",
        startDate: "last tuesday",
        runtime: { agentId: AGENT },
      }),
    ).toEqual({ ok: false, reason: "date" });
  });

  it("refuses a reversed date pair but accepts an equal pair", () => {
    expect(
      buildMessageSearchRequest({
        query: "hello",
        startDate: "2026-12-02T00:00:00.000Z",
        endDate: "2026-12-01T00:00:00.000Z",
        runtime: { agentId: AGENT },
      }),
    ).toEqual({ ok: false, reason: "date-order" });

    const equal = buildMessageSearchRequest({
      query: "hello",
      startDate: "2026-12-01T00:00:00.000Z",
      endDate: "2026-12-01T00:00:00.000Z",
      runtime: { agentId: AGENT },
    });

    expect(equal.ok).toBe(true);
  });

  it("never infers all agents from a missing agent", () => {
    expect(buildMessageSearchRequest({ query: "hello" })).toEqual({
      ok: false,
      reason: "scope",
    });
    expect(
      buildMessageSearchRequest({
        query: "hello",
        runtime: { conversationId: CONVERSATION },
      }),
    ).toEqual({ ok: false, reason: "scope" });
    expect(buildMessageSearchRequest({ query: "hello", allAgents: false, runtime: {} })).toEqual({
      ok: false,
      reason: "scope",
    });
  });

  it("sends all_agents only for a literal true", () => {
    const bare = buildMessageSearchRequest({ query: "hello", allAgents: true });

    expect(bare).toEqual({
      ok: true,
      request: {
        runtime: {},
        query: "hello",
        search_mode: "fts",
        limit: 10,
        all_agents: true,
      },
    });

    const withAgent = buildMessageSearchRequest({
      query: "hello",
      allAgents: true,
      runtime: { agentId: AGENT },
    });

    expect(withAgent.ok && withAgent.request.runtime).toEqual({ agent_id: AGENT });
    expect(withAgent.ok && withAgent.request.all_agents).toBe(true);
  });

  it("refuses an all_agents value that is not a boolean", () => {
    expect(
      buildMessageSearchRequest(
        asRequest({ query: "hello", allAgents: "true", runtime: { agentId: AGENT } }),
      ),
    ).toEqual({ ok: false, reason: "all-agents" });
  });

  it("refuses a blank id rather than sending an unsearchable scope", () => {
    expect(buildMessageSearchRequest({ query: "hello", runtime: { agentId: "" } })).toEqual({
      ok: false,
      reason: "agent",
    });
    expect(
      buildMessageSearchRequest({
        query: "hello",
        runtime: { agentId: AGENT, conversationId: " " },
      }),
    ).toEqual({ ok: false, reason: "conversation" });
    expect(
      buildMessageSearchRequest({
        query: "hello",
        runtime: { agentId: AGENT },
        conversationId: "",
      }),
    ).toEqual({ ok: false, reason: "conversation" });
  });

  it("refuses a runtime that is not an object", () => {
    expect(buildMessageSearchRequest(asRequest({ query: "hello", runtime: "agent-a" }))).toEqual({
      ok: false,
      reason: "runtime",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Decoding the response                                                     */
/* ------------------------------------------------------------------------- */

describe("decodeMessageSearchResponse", () => {
  it("decodes whole results into triples and keeps the engine order", () => {
    const first = resultOf({ message_id: "message-1" });
    const second = resultOf({
      message_id: "message-2",
      message_type: "assistant_message",
      agent_id: "agent-b",
      conversation_id: "conversation-b",
    });

    const decoded = decodeMessageSearchResponse(responseOf([first, second]));

    expect(decoded.kind).toBe("results");

    if (decoded.kind !== "results") {
      throw new Error("expected a decoded result list");
    }

    expect(decoded.unattributed).toBe(0);
    expect(decoded.hits.map((hit) => hit.triple)).toEqual([
      { agentId: AGENT, conversationId: CONVERSATION, messageId: "message-1" },
      {
        agentId: "agent-b",
        conversationId: "conversation-b",
        messageId: "message-2",
      },
    ]);
    expect(decoded.hits[0]).toEqual({
      triple: { agentId: AGENT, conversationId: CONVERSATION, messageId: "message-1" },
      createdAt: "2026-12-01T10:00:00.000Z",
      messageType: "user_message",
      raw: first,
    });
    expect(decoded.hits[1]?.messageType).toBe("assistant_message");
  });

  it("reads an empty result set as a successful empty answer", () => {
    expect(decodeMessageSearchResponse(responseOf([]))).toEqual({
      kind: "results",
      hits: [],
      unattributed: 0,
    });
  });

  it("drops a result without a scope id and counts it", () => {
    const decoded = decodeMessageSearchResponse(
      responseOf([
        resultOf({ agent_id: null }),
        resultOf({ conversation_id: null }),
        resultOf({ message_id: "message-3" }),
      ]),
    );

    expect(decoded.kind).toBe("results");

    if (decoded.kind !== "results") {
      throw new Error("expected a decoded result list");
    }

    expect(decoded.unattributed).toBe(2);
    expect(decoded.hits.map((hit) => hit.triple.messageId)).toEqual(["message-3"]);
  });

  it.each([[null], [[]], ["text"], [{}], [{ success: "true", results: [] }]])(
    "reads the unreadable payload %j as unreadable",
    (response) => {
      expect(decodeMessageSearchResponse(response)).toEqual({
        kind: "unreadable",
        problem: "payload",
      });
    },
  );

  it("reads an answer whose results are not a list as unreadable", () => {
    expect(decodeMessageSearchResponse({ success: true, results: {} })).toEqual({
      kind: "unreadable",
      problem: "results",
    });
  });

  it.each([
    [["text"]],
    [[resultOf({ message_id: undefined })]],
    [[resultOf({ created_at: undefined })]],
  ])("refuses an answer with an unreadable element %j", (results) => {
    expect(decodeMessageSearchResponse(responseOf(results))).toEqual({
      kind: "unreadable",
      problem: "element",
    });
  });

  it("reads the documented scope refusal as its own code", () => {
    const refusal = `invalid_scope: ${wireIdOf("message.search")} requires runtime.agent_id, or all_agents: true`;

    expect(decodeMessageSearchResponse(refusalOf(refusal))).toEqual({
      kind: "refused",
      refusal: { code: "invalid-scope", message: refusal },
    });
  });

  it("keeps every other engine refusal distinct from the scope one", () => {
    const refusal = 'Unsupported search mode "hybrid". Use "fts".';

    expect(decodeMessageSearchResponse(refusalOf(refusal))).toEqual({
      kind: "refused",
      refusal: { code: "refused", message: refusal },
    });
  });

  it("answers an error-less refusal with a fallback sentence", () => {
    const decoded = decodeMessageSearchResponse({ success: false, results: [] });

    expect(decoded.kind).toBe("refused");

    if (decoded.kind !== "refused") {
      throw new Error("expected a refusal");
    }

    expect(decoded.refusal.code).toBe("refused");
    expect(decoded.refusal.message.length).toBeGreaterThan(0);
  });

  it("does not treat an error beside success true as a refusal", () => {
    expect(
      decodeMessageSearchResponse({ success: true, results: [], error: "stale text" }),
    ).toEqual({ kind: "results", hits: [], unattributed: 0 });
  });
});

/* ------------------------------------------------------------------------- */
/* The action                                                                */
/* ------------------------------------------------------------------------- */

describe("createMessageSearch", () => {
  /** The request every action test uses unless it is about refusals. */
  const REQUEST = {
    query: "hello",
    runtime: { agentId: AGENT, conversationId: CONVERSATION },
  } satisfies MessageSearchRequest;

  it("sends exactly one read request and answers with the hits", async () => {
    const result = resultOf();
    const { action, send } = actionWith({ ok: true, response: responseOf([result]) });

    const settled = await action.search(REQUEST);

    expect(settled.ok).toBe(true);

    if (!settled.ok) {
      throw new Error("expected a successful search");
    }

    expect(settled.reading).toEqual({
      hits: [
        {
          triple: { agentId: AGENT, conversationId: CONVERSATION, messageId: "message-1" },
          createdAt: "2026-12-01T10:00:00.000Z",
          messageType: "user_message",
          raw: result,
        },
      ],
      empty: false,
      hidden: 0,
      unattributed: 0,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(wireOf(send)).toEqual({
      runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
      query: "hello",
      search_mode: "fts",
      limit: 10,
    });
    expect(Object.keys(wireOf(send)).sort()).toEqual(["limit", "query", "runtime", "search_mode"]);
    expect("type" in wireOf(send)).toBe(false);
    expect("request_id" in wireOf(send)).toBe(false);
  });

  it("reports an empty answer as a successful empty reading", async () => {
    const { action } = actionWith({ ok: true, response: responseOf([]) });

    await expect(action.search(REQUEST)).resolves.toEqual({
      ok: true,
      reading: { hits: [], empty: true, hidden: 0, unattributed: 0 },
    });
  });

  it("forwards the date bounds the caller stated, unchanged", async () => {
    const { action, send } = actionWith({ ok: true, response: responseOf([]) });

    await action.search({
      ...REQUEST,
      startDate: "2026-11-01T00:00:00.000Z",
      endDate: "2026-11-30T23:59:59.999Z",
    });

    expect(wireOf(send)).toEqual({
      runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
      query: "hello",
      search_mode: "fts",
      limit: 10,
      start_date: "2026-11-01T00:00:00.000Z",
      end_date: "2026-11-30T23:59:59.999Z",
    });
  });

  it("sends no date bound when the caller stated none", async () => {
    const { action, send } = actionWith({ ok: true, response: responseOf([]) });

    await action.search(REQUEST);

    expect("start_date" in wireOf(send)).toBe(false);
    expect("end_date" in wireOf(send)).toBe(false);
  });

  it("maps the engine's scope refusal to its own failure code", async () => {
    const refusal = `invalid_scope: ${wireIdOf("message.search")} requires runtime.agent_id, or all_agents: true`;
    const { action, send } = actionWith({ ok: true, response: refusalOf(refusal) });

    await expect(action.search(REQUEST)).resolves.toEqual({
      ok: false,
      failure: { code: "invalid-scope", message: refusal },
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("passes a classified transport failure through unchanged", async () => {
    const { action } = actionWith({
      ok: false,
      error: { code: "TIMEOUT", detail: "timeout after 10000 ms waiting for message.search" },
    });

    await expect(action.search(REQUEST)).resolves.toEqual({
      ok: false,
      failure: {
        code: "TIMEOUT",
        message: "timeout after 10000 ms waiting for message.search",
      },
    });
  });

  it("treats a sender that throws as a transport failure", async () => {
    const send = vi.fn<Send>(async () => {
      throw new Error("socket closed");
    });
    const action = createMessageSearch({ send });

    await expect(action.search(REQUEST)).resolves.toEqual({
      ok: false,
      failure: { code: "transport-failed", message: "The search request could not be sent." },
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("treats an answer that is not a reply as a transport failure", async () => {
    const send = vi.fn<Send>(async () => undefined as unknown as MessageSearchTransportReply);
    const action = createMessageSearch({ send });

    await expect(action.search(REQUEST)).resolves.toMatchObject({
      ok: false,
      failure: { code: "transport-failed" },
    });
  });

  it("reports an unreadable answer as its own failure", async () => {
    const { action } = actionWith({
      ok: true,
      response: { success: true, results: "not a list" },
    });

    await expect(action.search(REQUEST)).resolves.toEqual({
      ok: false,
      failure: {
        code: "unreadable-answer",
        message: "The engine's search answer could not be read.",
      },
    });
  });

  it("refuses a widening the host did not authorize and sends nothing", async () => {
    const { action, send } = actionWith({ ok: true, response: responseOf([]) });

    await expect(action.search({ query: "hello", allAgents: true, runtime: {} })).resolves.toEqual({
      ok: false,
      failure: {
        code: "all-agents-not-authorized",
        message: "Searching every agent is not authorized on this surface.",
      },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a widening the host declined, and one whose check throws", async () => {
    const declined = actionWith(
      { ok: true, response: responseOf([]) },
      {
        allAgentsAllowed: () => false,
      },
    );
    const thrown = actionWith(
      { ok: true, response: responseOf([]) },
      {
        allAgentsAllowed: () => {
          throw new Error("policy unavailable");
        },
      },
    );

    await expect(
      declined.action.search({ query: "hello", allAgents: true, runtime: {} }),
    ).resolves.toMatchObject({ ok: false, failure: { code: "all-agents-not-authorized" } });
    await expect(
      thrown.action.search({ query: "hello", allAgents: true, runtime: {} }),
    ).resolves.toMatchObject({ ok: false, failure: { code: "all-agents-not-authorized" } });
    expect(declined.send).not.toHaveBeenCalled();
    expect(thrown.send).not.toHaveBeenCalled();
  });

  it("sends an authorized widening with the literal all_agents member", async () => {
    const { action, send } = actionWith(
      { ok: true, response: responseOf([]) },
      {
        allAgentsAllowed: () => true,
      },
    );

    await action.search({ query: "hello", allAgents: true, runtime: {} });

    expect(wireOf(send)).toEqual({
      runtime: {},
      query: "hello",
      search_mode: "fts",
      limit: 10,
      all_agents: true,
    });
  });

  it("refuses an invalid request without sending", async () => {
    const { action, send } = actionWith({ ok: true, response: responseOf([]) });

    await expect(action.search({ query: "   ", runtime: { agentId: AGENT } })).resolves.toEqual({
      ok: false,
      failure: {
        code: "invalid-request",
        message:
          "The search needs a query, a readable limit and dates, and either an agent scope or an explicit all-agents request.",
      },
    });
    await expect(action.search({ query: "hello" })).resolves.toMatchObject({
      ok: false,
      failure: { code: "invalid-request" },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("re-checks visibility and drops what the hook refuses", async () => {
    const first = resultOf({ message_id: "message-1", agent_id: AGENT });
    const hidden = resultOf({ message_id: "message-2", agent_id: "agent-b" });
    const { action, send } = actionWith(
      { ok: true, response: responseOf([first, hidden]) },
      {
        canSee: (hit: MessageSearchHit) => hit.triple.agentId === AGENT,
      },
    );

    const settled = await action.search(REQUEST);

    expect(settled.ok).toBe(true);

    if (!settled.ok) {
      throw new Error("expected a successful search");
    }

    expect(settled.reading.hits.map((hit) => hit.triple.messageId)).toEqual(["message-1"]);
    expect(settled.reading.hidden).toBe(1);
    expect(settled.reading.empty).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("hides the hits a throwing hook cannot vouch for", async () => {
    const { action } = actionWith(
      { ok: true, response: responseOf([resultOf()]) },
      {
        canSee: () => {
          throw new Error("visibility unavailable");
        },
      },
    );

    await expect(action.search(REQUEST)).resolves.toEqual({
      ok: true,
      reading: { hits: [], empty: true, hidden: 1, unattributed: 0 },
    });
  });

  it("keeps every hit when no visibility hook is wired", async () => {
    const { action } = actionWith({
      ok: true,
      response: responseOf([
        resultOf({ message_id: "message-1" }),
        resultOf({ message_id: "message-2" }),
      ]),
    });

    const settled = await action.search(REQUEST);

    expect(settled.ok && settled.reading.hits.length).toBe(2);
    expect(settled.ok && settled.reading.hidden).toBe(0);
  });

  it("sends nothing for any refused request and one read request otherwise", async () => {
    const { action, send } = actionWith({ ok: true, response: responseOf([]) });

    const refused = [
      asRequest({ query: "" }),
      asRequest({ query: "hello", limit: "10", runtime: { agentId: AGENT } }),
      asRequest({ query: "hello", searchMode: "bm25", runtime: { agentId: AGENT } }),
      asRequest({ query: "hello", startDate: "tomorrow", runtime: { agentId: AGENT } }),
      asRequest({
        query: "hello",
        startDate: "2026-12-02T00:00:00.000Z",
        endDate: "2026-12-01T00:00:00.000Z",
        runtime: { agentId: AGENT },
      }),
      asRequest({ query: "hello", allAgents: true }),
    ];

    for (const request of refused) {
      await action.search(request);
    }

    expect(send).not.toHaveBeenCalled();

    await action.search(REQUEST);

    expect(send).toHaveBeenCalledTimes(1);
  });
});
