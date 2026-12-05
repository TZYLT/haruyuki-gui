/**
 * The main process's renderer route over the shell's topic data plane.
 *
 * Three layers are pinned here, each at the seam it owns: an untrusted payload
 * becomes a request or a refusal; a presented claim is re-resolved to the pair
 * the pane was verified for (or refused); and a settled action becomes a reading
 * or a receipt, one classified failure, or `stale` when the answer outlived its
 * pane. The action is a fake, so no Electron process, no engine and no command
 * layer is involved.
 *
 * The pair the action receives is asserted field by field: it is the one fact
 * this route exists to own, and it is the one thing a reader of the code cannot
 * check by eye -- the page states a shape or a title, never a scope.
 */

import { describe, expect, it, vi } from "vitest";

import {
  TOPIC_LIST_IPC_CHANNEL,
  TOPIC_MARK_IPC_CHANNEL,
  createTopicListRoute,
  createTopicMarkRoute,
  readTopicListRequest,
  readTopicMarkRequest,
  registerTopicIpc,
  type TopicAction,
  type TopicIpcDeps,
  type TopicIpcMain,
  type TopicListActionOutcome,
  type TopicListActionRequest,
  type TopicListIpcReply,
  type TopicMarkActionOutcome,
  type TopicMarkActionRequest,
  type TopicMarkIpcReply,
} from "../topic-ipc.js";

/** The pair every claim in this file was verified for. */
const PANE = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** One claim a pane presents. */
const CLAIM = {
  token: "claim-1",
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
} as const;

/** The default list shape: blocks of the conversation's current context. */
const BLOCKS_READING = {
  mode: "blocks",
  conversationId: PANE.conversationId,
  contextMessageCount: 6,
  blocks: [
    {
      index: 1,
      title: "Setup",
      boundaryMessageId: "message-9",
      anchorMessageId: "message-8",
      startIndex: 1,
      endIndex: 4,
      messageCount: 4,
      tokens: 120,
      sparse: false,
      compaction: false,
    },
  ],
} as const;

/** This conversation's markers, in context order with write-order numbers. */
const CONTEXT_READING = {
  mode: "context",
  conversationId: PANE.conversationId,
  contextMessageCount: 6,
  markers: [
    {
      number: 1,
      id: "marker-1",
      title: "Start",
      createdBy: "user",
      anchorMessageId: "message-2",
      anchorIndex: 2,
      createdAt: "2026-11-20T09:00:00.000Z",
    },
  ],
} as const;

/**
 * The agent-wide reading, carrying the caveats a surface must draw with it.
 *
 * The engine has no agent-wide index, so the reasons and the unreadable
 * conversation are part of the answer and must survive the route untouched.
 */
const ALL_READING = {
  mode: "all",
  agentId: PANE.agentId,
  markers: [
    {
      number: 2,
      id: "marker-2",
      title: "Second topic",
      createdBy: "agent",
      anchorMessageId: null,
      anchorIndex: null,
      createdAt: "2026-11-21T10:00:00.000Z",
      conversationId: PANE.conversationId,
    },
  ],
  degradation: {
    reasons: [
      "no-agent-wide-wire",
      "per-conversation-reads",
      "default-conversation-not-listed",
      "visibility-decided-by-host",
    ],
    unreadableConversations: [
      { conversationId: "conv-2", message: "the engine sent no topic index" },
    ],
    capped: false,
  },
} as const;

/** One write receipt for the verified conversation. */
const RECEIPT = {
  markerId: "marker-3",
  anchorMessageId: "message-5",
  contextMessageCount: 7,
  turnsSincePrevious: 2,
  conversationId: PANE.conversationId,
} as const;

/** @param mode the requested shape @returns that shape's fixture reading */
function readingFor(mode: TopicListActionRequest["mode"]): unknown {
  switch (mode) {
    case "context":
      return CONTEXT_READING;
    case "all":
      return ALL_READING;
    default:
      return BLOCKS_READING;
  }
}

/** One page payload for the list route, with the fields a test wants changed. */
function listPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { claim: { ...CLAIM }, ...overrides };
}

/** One page payload for the write route, with the fields a test wants changed. */
function markPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "Setup complete", claim: { ...CLAIM }, ...overrides };
}

/** What one harness holds. */
interface Harness {
  readonly listCalls: readonly TopicListActionRequest[];
  readonly markCalls: readonly TopicMarkActionRequest[];
  readonly list: ReturnType<typeof vi.fn>;
  readonly mark: ReturnType<typeof vi.fn>;
  sendList(body: unknown, event?: unknown): Promise<TopicListIpcReply>;
  sendMark(body: unknown, event?: unknown): Promise<TopicMarkIpcReply>;
}

/**
 * Build both routes over fakes.
 *
 * `binding` is the pair the claim registry answers with; `duringList` and
 * `duringMark` replace it while the fake action is running, which is how a pane
 * move is staged without a timer.
 */
function harnessOf(
  options: {
    readonly binding?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly listOutcome?: TopicListActionOutcome;
    readonly markOutcome?: TopicMarkActionOutcome;
    readonly duringList?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly duringMark?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly senderKey?: string | null;
    readonly throwOnList?: boolean;
    readonly throwOnMark?: boolean;
  } = {},
): Harness {
  const listCalls: TopicListActionRequest[] = [];
  const markCalls: TopicMarkActionRequest[] = [];
  let binding: { readonly agentId: string; readonly conversationId: string } | null =
    options.binding === undefined ? PANE : options.binding;

  const list = vi.fn(async (request: TopicListActionRequest): Promise<TopicListActionOutcome> => {
    listCalls.push(request);

    if (options.duringList !== undefined) binding = options.duringList;

    if (options.throwOnList === true) throw new Error("the action is broken");

    return options.listOutcome ?? { ok: true, value: readingFor(request.mode) };
  });

  const mark = vi.fn(async (request: TopicMarkActionRequest): Promise<TopicMarkActionOutcome> => {
    markCalls.push(request);

    if (options.duringMark !== undefined) binding = options.duringMark;

    if (options.throwOnMark === true) throw new Error("the action is broken");

    return options.markOutcome ?? { ok: true, value: RECEIPT };
  });

  const topic: TopicAction = { list, mark };

  const deps: TopicIpcDeps = {
    ipc: { handle: () => undefined, removeHandler: () => undefined },
    bindings: { resolve: () => binding },
    ledger: {
      keyOf: () => (options.senderKey === undefined ? "win-1" : options.senderKey),
      generationOf: () => 1,
    },
    topic,
  };

  const listRoute = createTopicListRoute(deps);
  const markRoute = createTopicMarkRoute(deps);

  return {
    listCalls,
    markCalls,
    list,
    mark,
    sendList: (body, event = { sender: {} }) => listRoute(event, body),
    sendMark: (body, event = { sender: {} }) => markRoute(event, body),
  };
}

describe("readTopicListRequest", () => {
  it("defaults to the blocks shape and keeps the presented claim", () => {
    expect(readTopicListRequest(listPayload())).toEqual({ mode: "blocks", claim: CLAIM });
  });

  it("accepts each of the three shapes", () => {
    for (const mode of ["blocks", "context", "all"] as const) {
      expect(readTopicListRequest(listPayload({ mode }))).toMatchObject({ mode });
    }
  });

  it("keeps the agent-wide fan-out bound", () => {
    expect(readTopicListRequest(listPayload({ mode: "all", maxConversations: 7 }))).toEqual({
      mode: "all",
      maxConversations: 7,
      claim: CLAIM,
    });
  });

  it("ignores a member it does not read, so a page can grow one", () => {
    const request = readTopicListRequest(
      listPayload({ agentId: "agent-b", conversationId: "conv-9" }),
    );

    expect(request).not.toBeNull();
    expect(request).not.toHaveProperty("agentId");
    expect(request).not.toHaveProperty("conversationId");
  });

  it("refuses a mode outside the three shapes", () => {
    expect(readTopicListRequest(listPayload({ mode: "full" }))).toBeNull();
    expect(readTopicListRequest(listPayload({ mode: 1 }))).toBeNull();
  });

  it("refuses a fan-out bound that is not a finite number", () => {
    expect(readTopicListRequest(listPayload({ maxConversations: "10" }))).toBeNull();
    expect(readTopicListRequest(listPayload({ maxConversations: Number.NaN }))).toBeNull();
  });

  it("refuses a payload with no readable claim", () => {
    expect(readTopicListRequest(listPayload({ claim: undefined }))).toBeNull();
    expect(readTopicListRequest(listPayload({ claim: { ...CLAIM, token: "" } }))).toBeNull();
    expect(readTopicListRequest(listPayload({ claim: { token: "claim-1" } }))).toBeNull();
    expect(readTopicListRequest(null)).toBeNull();
    expect(readTopicListRequest([])).toBeNull();
  });
});

describe("readTopicMarkRequest", () => {
  it("accepts a title and an optional summary", () => {
    expect(readTopicMarkRequest(markPayload({ summary: "The setup is done." }))).toEqual({
      title: "Setup complete",
      summary: "The setup is done.",
      claim: CLAIM,
    });

    expect(readTopicMarkRequest(markPayload())).toEqual({
      title: "Setup complete",
      claim: CLAIM,
    });
  });

  it("forwards the title and summary as sent; the action owns normalisation", () => {
    const request = readTopicMarkRequest(markPayload({ title: "  Setup   complete  " }));

    expect(request?.title).toBe("  Setup   complete  ");
  });

  it("refuses a title that is not usable text", () => {
    expect(readTopicMarkRequest(markPayload({ title: "" }))).toBeNull();
    expect(readTopicMarkRequest(markPayload({ title: "   " }))).toBeNull();
    expect(readTopicMarkRequest(markPayload({ title: 7 }))).toBeNull();
    expect(readTopicMarkRequest(markPayload({ title: "x".repeat(4097) }))).toBeNull();
  });

  it("refuses a summary that is not a bounded string", () => {
    expect(readTopicMarkRequest(markPayload({ summary: 7 }))).toBeNull();
    expect(readTopicMarkRequest(markPayload({ summary: "x".repeat(8193) }))).toBeNull();
  });

  it("requires a readable claim", () => {
    expect(readTopicMarkRequest(markPayload({ claim: undefined }))).toBeNull();
    expect(readTopicMarkRequest(null)).toBeNull();
    expect(readTopicMarkRequest([])).toBeNull();
  });
});

describe("the list route", () => {
  it("answers the default shape with the reading and the claim's pair", async () => {
    const harness = harnessOf();

    const reply = await harness.sendList(listPayload());

    expect(reply).toEqual({ ok: true, reading: BLOCKS_READING });
    expect(harness.list).toHaveBeenCalledTimes(1);

    // The pair is the verified claim, not a field the page stated.
    expect(harness.listCalls[0]).toEqual({
      agentId: PANE.agentId,
      conversationId: PANE.conversationId,
      mode: "blocks",
    });
  });

  it("answers the context shape", async () => {
    const harness = harnessOf();

    const reply = await harness.sendList(listPayload({ mode: "context" }));

    expect(reply).toEqual({ ok: true, reading: CONTEXT_READING });
    expect(harness.listCalls[0]).toEqual({
      agentId: PANE.agentId,
      conversationId: PANE.conversationId,
      mode: "context",
    });
  });

  it("answers the agent-wide shape with its degradation untouched", async () => {
    const harness = harnessOf();

    const reply = await harness.sendList(listPayload({ mode: "all", maxConversations: 7 }));

    expect(reply.ok).toBe(true);

    if (reply.ok) {
      // Identity, not equality: the route forwards the reading rather than
      // rebuilding it, so the reasons cannot be quietly dropped.
      expect(reply.reading).toBe(ALL_READING);
    }

    expect(harness.listCalls[0]).toHaveProperty("maxConversations", 7);
    expect(harness.listCalls[0]).not.toHaveProperty("conversationId");
  });

  it("leaves the fan-out bound to the action when the page did not lower it", async () => {
    const harness = harnessOf();

    await harness.sendList(listPayload({ mode: "all" }));

    expect(harness.listCalls[0]).toEqual({ agentId: PANE.agentId, mode: "all" });
    expect(harness.listCalls[0]).not.toHaveProperty("maxConversations");
  });

  it("keeps the engine's own sentence when it refused the list", async () => {
    const sentence = "conversation conv-1 is hidden and cannot list its topics";
    const harness = harnessOf({
      listOutcome: { ok: false, failure: { code: "refused", message: sentence } },
    });

    await expect(harness.sendList(listPayload())).resolves.toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the topic request",
      engineText: sentence,
    });
  });

  it("classifies the engine client's other refusal code the same way", async () => {
    const harness = harnessOf({
      listOutcome: { ok: false, failure: { code: "REJECTED", message: "the engine said no" } },
    });

    await expect(harness.sendList(listPayload())).resolves.toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the topic request",
      engineText: "the engine said no",
    });
  });

  it("classifies a timeout as its own outcome", async () => {
    const harness = harnessOf({
      listOutcome: {
        ok: false,
        failure: { code: "TIMEOUT", message: "timeout after 10000 ms waiting for topic.list" },
      },
    });

    await expect(harness.sendList(listPayload())).resolves.toEqual({
      ok: false,
      code: "timeout",
      detail: "timeout after 10000 ms waiting for topic.list",
      engineText: null,
    });
  });

  it("classifies a closed link as disconnected", async () => {
    for (const code of ["NOT_CONNECTED", "SEND_FAILED"]) {
      const harness = harnessOf({
        listOutcome: { ok: false, failure: { code, message: "the link is closed" } },
      });

      await expect(harness.sendList(listPayload())).resolves.toEqual({
        ok: false,
        code: "disconnected",
        detail: "the link is closed",
        engineText: null,
      });
    }
  });

  it("turns a request the action rejected into a readable refusal", async () => {
    const harness = harnessOf({
      listOutcome: {
        ok: false,
        failure: { code: "invalid-request", message: "The topic list needs an agent id." },
      },
    });

    await expect(harness.sendList(listPayload())).resolves.toEqual({
      ok: false,
      code: "invalid-request",
      detail: "The topic list needs an agent id.",
      engineText: null,
    });
  });

  it("reports an action that could read nothing as unavailable", async () => {
    const harness = harnessOf({
      listOutcome: {
        ok: false,
        failure: {
          code: "unavailable",
          message: "Not one of the agent's conversations returned a topic list.",
        },
      },
    });

    await expect(harness.sendList(listPayload({ mode: "all" }))).resolves.toEqual({
      ok: false,
      code: "unavailable",
      detail: "Not one of the agent's conversations returned a topic list.",
      engineText: null,
    });
  });

  it("classifies an answer it cannot read as unreadable", async () => {
    const unreadable = harnessOf({
      listOutcome: { ok: true, value: "not a reading" },
    });

    await expect(unreadable.sendList(listPayload())).resolves.toEqual({
      ok: false,
      code: "unreadable-answer",
      detail: "the topic answer is not the list shape that was asked for",
      engineText: null,
    });

    // A reading for another shape would draw the wrong surface.
    const wrongShape = harnessOf({ listOutcome: { ok: true, value: CONTEXT_READING } });

    await expect(wrongShape.sendList(listPayload({ mode: "blocks" }))).resolves.toMatchObject({
      code: "unreadable-answer",
    });
  });

  it("is a transport failure, never a throw, when the action throws", async () => {
    const harness = harnessOf({ throwOnList: true });

    await expect(harness.sendList(listPayload())).resolves.toEqual({
      ok: false,
      code: "transport-failed",
      detail: "the topic list action failed before it could answer",
      engineText: null,
    });
  });

  it("refuses a payload that is not a list request before the action is touched", async () => {
    const harness = harnessOf();

    await expect(harness.sendList({ mode: "blocks" })).resolves.toEqual({
      ok: false,
      code: "invalid-request",
      detail: "the request is not a topic request with a readable claim",
      engineText: null,
    });
    expect(harness.list).not.toHaveBeenCalled();
  });

  it("refuses a claim the ledger does not know", async () => {
    const harness = harnessOf({ binding: null });

    await expect(harness.sendList(listPayload())).resolves.toEqual({
      ok: false,
      code: "not-claimed",
      detail: "the topic request presents no current pane claim",
      engineText: null,
    });
    expect(harness.list).not.toHaveBeenCalled();
  });

  it("refuses a request from a sender this process does not track", async () => {
    const harness = harnessOf({ senderKey: null });

    await expect(harness.sendList(listPayload())).resolves.toMatchObject({ code: "not-claimed" });
    expect(harness.list).not.toHaveBeenCalled();
  });

  it("refuses a claim that resolves to another pair", async () => {
    const harness = harnessOf({ binding: { agentId: "agent-b", conversationId: "conv-1" } });

    await expect(harness.sendList(listPayload())).resolves.toEqual({
      ok: false,
      code: "claim-mismatch",
      detail: "the claim does not name the conversation it was issued for",
      engineText: null,
    });

    const moved = harnessOf({ binding: { agentId: "agent-a", conversationId: "conv-2" } });

    await expect(moved.sendList(listPayload())).resolves.toMatchObject({ code: "claim-mismatch" });
    expect(moved.list).not.toHaveBeenCalled();
  });

  it("does not deliver a reading that arrived after the pane moved", async () => {
    // The action answers, but the claim now names another conversation: the
    // reading belongs to the pane that asked and must not reach the new one.
    const harness = harnessOf({ duringList: { agentId: "agent-a", conversationId: "conv-2" } });

    const reply = await harness.sendList(listPayload());

    expect(reply).toEqual({
      ok: false,
      code: "stale",
      detail: "the conversation changed while the topic request was out",
      engineText: null,
    });
    expect(harness.list).toHaveBeenCalledTimes(1);
  });

  it("is stale when the claim disappeared while the reading was out", async () => {
    const harness = harnessOf({ duringList: null });

    await expect(harness.sendList(listPayload())).resolves.toMatchObject({ code: "stale" });
  });

  it("does not deliver a refusal that arrived after the pane moved", async () => {
    const harness = harnessOf({
      listOutcome: { ok: false, failure: { code: "refused", message: "the engine said no" } },
      duringList: { agentId: "agent-a", conversationId: "conv-2" },
    });

    await expect(harness.sendList(listPayload())).resolves.toMatchObject({ code: "stale" });
  });

  it("logs a refusal code and never the request body", async () => {
    const logged: (readonly [string, Record<string, unknown> | undefined])[] = [];
    const list = vi.fn(async (): Promise<TopicListActionOutcome> => ({
      ok: true,
      value: BLOCKS_READING,
    }));
    const route = createTopicListRoute({
      ipc: { handle: () => undefined, removeHandler: () => undefined },
      bindings: { resolve: () => null },
      ledger: { keyOf: () => "win-1", generationOf: () => 1 },
      topic: { list, mark: vi.fn() },
      log: (code, detail) => logged.push([code, detail]),
    });

    await route({ sender: {} }, listPayload());

    expect(logged).toEqual([["topic.list.claim-refused", undefined]]);
    expect(list).not.toHaveBeenCalled();
  });
});

describe("the write route", () => {
  it("answers a successful write with the receipt and the claim's pair", async () => {
    const harness = harnessOf();

    const reply = await harness.sendMark(markPayload({ summary: "The setup is done." }));

    expect(reply).toEqual({ ok: true, receipt: RECEIPT });
    expect(harness.mark).toHaveBeenCalledTimes(1);
    expect(harness.markCalls[0]).toEqual({
      agentId: PANE.agentId,
      conversationId: PANE.conversationId,
      title: "Setup complete",
      summary: "The setup is done.",
    });
  });

  it("leaves an omitted summary out of the action's request", async () => {
    const harness = harnessOf();

    await harness.sendMark(markPayload());

    expect(harness.markCalls[0]).toEqual({
      agentId: PANE.agentId,
      conversationId: PANE.conversationId,
      title: "Setup complete",
    });
    expect(harness.markCalls[0]).not.toHaveProperty("summary");
  });

  it("keeps a hidden conversation's refusal verbatim", async () => {
    const sentence = "conversation conv-1 is hidden; topic markers cannot be written";
    const harness = harnessOf({
      markOutcome: { ok: false, failure: { code: "refused", message: sentence } },
    });

    await expect(harness.sendMark(markPayload())).resolves.toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the topic request",
      engineText: sentence,
    });
  });

  it("turns the action's own title rule into a readable refusal", async () => {
    const sentence = "Topic title is 61 characters; the maximum is 60.";
    const harness = harnessOf({
      markOutcome: { ok: false, failure: { code: "invalid-request", message: sentence } },
    });

    await expect(harness.sendMark(markPayload())).resolves.toEqual({
      ok: false,
      code: "invalid-request",
      detail: sentence,
      engineText: null,
    });
  });

  it("classifies a timeout and a closed link", async () => {
    const timedOut = harnessOf({
      markOutcome: {
        ok: false,
        failure: { code: "TIMEOUT", message: "timeout after 10000 ms waiting for topic.mark" },
      },
    });

    await expect(timedOut.sendMark(markPayload())).resolves.toMatchObject({ code: "timeout" });

    for (const code of ["NOT_CONNECTED", "SEND_FAILED"]) {
      const closed = harnessOf({
        markOutcome: { ok: false, failure: { code, message: "the link is closed" } },
      });

      await expect(closed.sendMark(markPayload())).resolves.toMatchObject({
        code: "disconnected",
      });
    }
  });

  it("refuses a receipt that names another conversation", async () => {
    const harness = harnessOf({
      markOutcome: { ok: true, value: { ...RECEIPT, conversationId: "conv-9" } },
    });

    await expect(harness.sendMark(markPayload())).resolves.toEqual({
      ok: false,
      code: "unreadable-answer",
      detail: "the topic receipt names another conversation",
      engineText: null,
    });
  });

  it("refuses a receipt that names no marker", async () => {
    const harness = harnessOf({
      markOutcome: { ok: true, value: { ...RECEIPT, markerId: "" } },
    });

    await expect(harness.sendMark(markPayload())).resolves.toMatchObject({
      code: "unreadable-answer",
    });
  });

  it("is a transport failure, never a throw, when the action throws", async () => {
    const harness = harnessOf({ throwOnMark: true });

    await expect(harness.sendMark(markPayload())).resolves.toEqual({
      ok: false,
      code: "transport-failed",
      detail: "the topic write action failed before it could answer",
      engineText: null,
    });
  });

  it("refuses a payload that is not a write request before the action is touched", async () => {
    const harness = harnessOf();

    for (const body of [
      null,
      [],
      markPayload({ title: undefined }),
      markPayload({ title: "   " }),
      markPayload({ summary: 7 }),
      markPayload({ claim: undefined }),
    ]) {
      await expect(harness.sendMark(body)).resolves.toMatchObject({ code: "invalid-request" });
    }

    expect(harness.mark).not.toHaveBeenCalled();
  });

  it("refuses a claim that resolves to another pair", async () => {
    const harness = harnessOf({ binding: { agentId: "agent-b", conversationId: "conv-1" } });

    await expect(harness.sendMark(markPayload())).resolves.toMatchObject({
      code: "claim-mismatch",
    });
    expect(harness.mark).not.toHaveBeenCalled();
  });

  it("does not deliver a receipt that arrived after the pane moved", async () => {
    // The write may have happened; what must not happen is the receipt being
    // painted onto the conversation that is now on screen.
    const harness = harnessOf({ duringMark: { agentId: "agent-a", conversationId: "conv-2" } });

    await expect(harness.sendMark(markPayload())).resolves.toEqual({
      ok: false,
      code: "stale",
      detail: "the conversation changed while the topic request was out",
      engineText: null,
    });
    expect(harness.mark).toHaveBeenCalledTimes(1);
  });

  it("does not deliver a refusal that arrived after the pane moved", async () => {
    const harness = harnessOf({
      markOutcome: { ok: false, failure: { code: "refused", message: "hidden" } },
      duringMark: null,
    });

    await expect(harness.sendMark(markPayload())).resolves.toMatchObject({ code: "stale" });
  });
});

describe("registerTopicIpc", () => {
  it("registers both channels and removes exactly those handlers", async () => {
    const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();
    const ipc: TopicIpcMain = {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    };
    const topic: TopicAction = {
      list: vi.fn(async (): Promise<TopicListActionOutcome> => ({
        ok: true,
        value: BLOCKS_READING,
      })),
      mark: vi.fn(async (): Promise<TopicMarkActionOutcome> => ({ ok: true, value: RECEIPT })),
    };

    const dispose = registerTopicIpc({
      ipc,
      bindings: { resolve: () => PANE },
      ledger: { keyOf: () => "win-1", generationOf: () => 1 },
      topic,
    });

    // The names are the ones the preload allowlist and the renderer must also
    // use; pinning them here is what keeps those three from drifting silently.
    expect(TOPIC_LIST_IPC_CHANNEL).toBe("bridge:control.topic.list");
    expect(TOPIC_MARK_IPC_CHANNEL).toBe("bridge:control.topic.mark");

    const listListener = handlers.get(TOPIC_LIST_IPC_CHANNEL);
    const markListener = handlers.get(TOPIC_MARK_IPC_CHANNEL);

    expect(listListener).toBeDefined();
    expect(markListener).toBeDefined();

    await expect(listListener?.({ sender: {} }, listPayload())).resolves.toEqual({
      ok: true,
      reading: BLOCKS_READING,
    });
    await expect(markListener?.({ sender: {} }, markPayload())).resolves.toEqual({
      ok: true,
      receipt: RECEIPT,
    });

    dispose();
    dispose();

    expect(handlers.has(TOPIC_LIST_IPC_CHANNEL)).toBe(false);
    expect(handlers.has(TOPIC_MARK_IPC_CHANNEL)).toBe(false);
  });
});
