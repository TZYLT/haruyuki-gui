// @vitest-environment jsdom
/**
 * The desktop topic page container.
 *
 * The tests pin the mapping and the guards, not a rendering: the shared page
 * body is not reachable from the shell's package entry yet, so what this module
 * owes its wiring is the props it returns. Three kinds of fact are checked here.
 *
 * - **The mapping**: each of the three list shapes reaches the page's view
 *   shapes with its own ordering intact; a block gets a `#n` only when the answer
 *   names the marker it carries; the agent-wide degradation is forwarded so the
 *   page can draw its notice; a preview keeps its byte budget and truncation.
 * - **The classification**: a refusal keeps the engine's sentence, while a
 *   timeout, a lost link and a moved pane keep the channel's, because the page
 *   has one failure arm and the sentences are what keep the four facts apart.
 * - **The guards**: no read without a readable scope, no write from a read-only
 *   pane, no export without a save sink, and no answer painted after the pane or
 *   the shape moved. The transport is a fake, so no Electron and no engine are
 *   involved.
 */

import { act, renderHook, waitFor } from "@testing-library/react";

// The jump control's open path reaches the shell's boot module, which reads the
// renderer document at import time. This file tests the container's props, not a
// window, so the boot surface is replaced the way the domain-page suites do.
vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: null,
}));

import { describe, expect, it, vi } from "vitest";

import {
  canReadTopics,
  checkTopicPageMarkTitle,
  topicPageFailureOf,
  topicPageMarkReceiptOf,
  topicPageReadingOf,
  topicPageScopeKey,
  topicPageShowOf,
  useTopicPageContainer,
  type TopicPageContainerOptions,
  type TopicPageListReading,
  type TopicPageListState,
  type TopicPageMarkState,
  type TopicPageScope,
  type TopicPageShowState,
  type TopicExportTransportReply,
  type TopicShowTransport,
  type TopicShowTransportReply,
} from "../topic-page-container.js";
import type {
  TopicListMode,
  TopicListTransportReply,
  TopicListTransportRequest,
  TopicMarkTransportReply,
  TopicTransport,
} from "../topic-transport.js";

/** The pane the page draws for. */
const SCOPE: TopicPageScope = { agentId: "agent-a", conversationId: "conv-1", generation: 1 };

/** The pair the reader moves to. */
const OTHER_SCOPE: TopicPageScope = {
  agentId: "agent-a",
  conversationId: "conv-2",
  generation: 1,
};

/** The default blocks answer: markers and blocks together, as the payload has them. */
const BLOCKS_READING = {
  mode: "blocks",
  conversationId: "conv-1",
  contextMessageCount: 12,
  markers: [
    {
      number: 1,
      id: "marker-a",
      title: "Planning",
      createdBy: "agent",
      createdAt: "2026-12-01T10:00:00.000Z",
      anchorMessageId: "message-1",
      anchorIndex: 1,
    },
    {
      number: 3,
      id: "marker-c",
      title: "Release",
      createdBy: "user",
      createdAt: "2026-12-01T11:00:00.000Z",
      anchorMessageId: null,
      anchorIndex: null,
    },
  ],
  blocks: [
    {
      index: 1,
      title: "Planning",
      markerId: "marker-a",
      anchorMessageId: "message-1",
      boundaryMessageId: "boundary-1",
      messageCount: 4,
      tokens: 400,
      absorbedTitles: [],
      sparse: false,
    },
    {
      index: 2,
      title: null,
      markerId: "marker-c",
      anchorMessageId: null,
      boundaryMessageId: "boundary-2",
      messageCount: 6,
      tokens: 800,
      absorbedTitles: ["Setup"],
      sparse: true,
    },
    {
      index: 3,
      title: "Naming",
      markerId: "marker-z",
      anchorMessageId: null,
      boundaryMessageId: "boundary-3",
      messageCount: 2,
      tokens: 120,
      absorbedTitles: [],
      sparse: false,
    },
    {
      index: 4,
      title: "Untitled",
      markerId: null,
      anchorMessageId: null,
      boundaryMessageId: "boundary-4",
      messageCount: 1,
      tokens: 50,
      absorbedTitles: [],
      sparse: false,
    },
  ],
};

/** A blocks answer whose action did not forward the markers beside the blocks. */
const BLOCKS_READING_WITHOUT_MARKERS = {
  mode: "blocks",
  conversationId: "conv-1",
  contextMessageCount: 12,
  blocks: BLOCKS_READING.blocks,
};

/** A context answer whose rows are in context order, not write order. */
const CONTEXT_READING = {
  mode: "context",
  conversationId: "conv-1",
  contextMessageCount: 9,
  markers: [
    {
      number: 3,
      id: "marker-c",
      title: "Release",
      createdBy: "agent",
      createdAt: "2026-12-01T11:00:00.000Z",
      anchorMessageId: null,
      anchorIndex: null,
    },
    {
      number: 1,
      id: "marker-a",
      title: "Planning",
      createdBy: "user",
      createdAt: "2026-12-01T10:00:00.000Z",
      anchorMessageId: "message-1",
      anchorIndex: 1,
    },
    {
      number: 2,
      id: "marker-b",
      title: "Drafting",
      createdBy: "summarizer",
      createdAt: "2026-12-01T10:30:00.000Z",
      anchorMessageId: "message-2",
      anchorIndex: 2,
    },
  ],
};

/** An agent-wide answer with every caveat the page must draw. */
const ALL_READING = {
  mode: "all",
  agentId: "agent-a",
  markers: [
    {
      conversationId: "conv-2",
      number: 4,
      id: "marker-d",
      title: "Later",
      createdBy: "summarizer",
      createdAt: "2026-12-02T10:00:00.000Z",
      anchorMessageId: null,
      anchorIndex: null,
    },
    {
      conversationId: "conv-1",
      number: 2,
      id: "marker-b",
      title: "Earlier",
      createdBy: "user",
      createdAt: "2026-12-01T10:30:00.000Z",
      anchorMessageId: "message-2",
      anchorIndex: 2,
    },
  ],
  degradation: {
    reasons: ["no-agent-wide-wire", "per-conversation-reads", "enumeration-truncated"],
    unreadableConversations: [
      { conversationId: "conv-9", message: "The engine refused this conversation." },
    ],
    capped: true,
  },
};

/** A truncated preview answer, with the byte budget the page prints. */
const SHOW_READING = {
  target: {
    conversationId: "conv-1",
    markerId: "marker-a",
    markerNumber: 1,
    title: "Planning",
    createdBy: "agent",
    createdAt: "2026-12-01T10:00:00.000Z",
    anchorMessageId: "message-1",
    evicted: true,
    previousAnchorMessageId: null,
    previousCreatedBy: null,
  },
  header: "Topic #1: Planning",
  body: "the first part",
  text: "short preview",
  completeText: "the complete topic text",
  messageCount: 6,
  shownMessageCount: 2,
  omittedMessageCount: 4,
  chars: 13,
  bytes: 13,
  completeChars: 24,
  completeBytes: 24,
  budgetBytes: 4096,
  truncated: true,
};

/** A successful write receipt. */
const MARK_RECEIPT = {
  markerId: "marker-9",
  anchorMessageId: "message-9",
  contextMessageCount: 30,
  turnsSincePrevious: 2,
  conversationId: "conv-1",
};

/** What one fake port call can settle to. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

/**
 * A promise a test resolves when it decides the answer arrives.
 *
 * @returns the promise and its resolve handle
 */
function deferredOf<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** The two ports the container drives, plus the spies a test asserts on. */
interface Harness {
  readonly transport: TopicTransport;
  readonly list: ReturnType<typeof vi.fn>;
  readonly mark: ReturnType<typeof vi.fn>;
}

/**
 * Build a transport over two answers a test controls.
 *
 * @param listAnswer what the list call settles to
 * @param markAnswer what the mark call settles to
 * @returns the transport and its spies
 */
function harnessOf(
  listAnswer: (
    request: TopicListTransportRequest,
  ) => Promise<TopicListTransportReply> = async () => ({
    ok: true,
    reading: BLOCKS_READING,
  }),
  markAnswer: () => Promise<TopicMarkTransportReply> = async () => ({
    ok: true,
    receipt: MARK_RECEIPT,
  }),
): Harness {
  const list = vi.fn(listAnswer);
  const mark = vi.fn(markAnswer);

  return { transport: { list, mark, show: vi.fn() }, list, mark };
}

/** The optional facts one case injects; every other one keeps its default. */
interface OptionOverrides {
  readonly transport: TopicTransport;
  readonly scope?: TopicPageScope;
  readonly show?: TopicShowTransport;
  readonly save?: (completeText: string) => void;
  readonly readOnly?: boolean;
  readonly readOnlyReason?: string;
  readonly maxConversations?: number;
  readonly initialMode?: TopicListMode;
}

/**
 * Build the hook's options without handing an explicit `undefined` to an
 * optional member (the repository compiles with `exactOptionalPropertyTypes`).
 *
 * @param overrides what this case changes
 * @returns the options
 */
function optionsOf(overrides: OptionOverrides): TopicPageContainerOptions {
  return {
    transport: overrides.transport,
    scope: overrides.scope ?? SCOPE,
    ...(overrides.show === undefined ? {} : { show: overrides.show }),
    ...(overrides.save === undefined ? {} : { save: overrides.save }),
    ...(overrides.readOnly === undefined ? {} : { readOnly: overrides.readOnly }),
    ...(overrides.readOnlyReason === undefined ? {} : { readOnlyReason: overrides.readOnlyReason }),
    ...(overrides.maxConversations === undefined
      ? {}
      : { maxConversations: overrides.maxConversations }),
    ...(overrides.initialMode === undefined ? {} : { initialMode: overrides.initialMode }),
  };
}

/**
 * Mount the container.
 *
 * @param overrides what this case changes
 * @returns the render result
 */
function renderContainer(overrides: OptionOverrides) {
  return renderHook((props: TopicPageContainerOptions) => useTopicPageContainer(props), {
    initialProps: optionsOf(overrides),
  });
}

/** Let every settled promise and a macrotask run inside React's act. */
async function flushPending(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

/**
 * Narrow a ready list state.
 *
 * @param state the state to read
 * @returns the reading
 */
function readingOf(state: TopicPageListState): TopicPageListReading {
  if (state.kind !== "ready") throw new Error(`the list was ${state.kind}`);

  return state.reading;
}

/**
 * Narrow a ready preview state.
 *
 * @param state the state to read
 * @returns the preview view
 */
function previewOf(state: TopicPageShowState | undefined) {
  if (state === undefined || state.kind !== "ready") {
    throw new Error(`the preview was ${state?.kind ?? "absent"}`);
  }

  return state.reading;
}

/**
 * Narrow a write state.
 *
 * @param state the state to read
 * @returns the state
 */
function writeStateOf(state: TopicPageMarkState | undefined): TopicPageMarkState {
  if (state === undefined) throw new Error("the page had no write controls");

  return state;
}

describe("topicPageReadingOf", () => {
  it("maps the blocks shape and resolves a block's markerId to its #n", () => {
    const reading = topicPageReadingOf("blocks", BLOCKS_READING);

    if (reading === null || reading.mode !== "blocks")
      throw new Error("the blocks answer was not read");

    expect(reading.conversationId).toBe("conv-1");
    expect(reading.contextMessageCount).toBe(12);
    expect(reading.blocks.map((block) => block.markerNumber)).toEqual([1, 3, null, null]);
    expect(reading.blocks[1]?.title).toBeNull();
    expect(reading.blocks[1]?.absorbedTitles).toEqual(["Setup"]);
    expect(reading.blocks[1]?.sparse).toBe(true);
  });

  it("leaves every block number null when the answer carries no markers", () => {
    // The shared action's blocks reading carries only blocks today, so this is
    // the honest arm for that answer: no number is invented from the block index.
    const reading = topicPageReadingOf("blocks", BLOCKS_READING_WITHOUT_MARKERS);

    if (reading === null || reading.mode !== "blocks")
      throw new Error("the blocks answer was not read");

    expect(reading.blocks.map((block) => block.markerNumber)).toEqual([null, null, null, null]);
  });

  it("never resolves a marker id the answer does not name", () => {
    const reading = topicPageReadingOf("blocks", {
      ...BLOCKS_READING,
      markers: [{ number: 1, id: "marker-a" }],
    });

    if (reading === null || reading.mode !== "blocks")
      throw new Error("the blocks answer was not read");

    // "marker-c" is named by a block but absent from the marker list.
    expect(reading.blocks[1]?.markerNumber).toBeNull();
    expect(reading.blocks[2]?.markerNumber).toBeNull();
    expect(reading.blocks[3]?.markerNumber).toBeNull();
  });

  it("maps the context shape in the order the answer gave, not by marker number", () => {
    const reading = topicPageReadingOf("context", CONTEXT_READING);

    if (reading === null || reading.mode !== "context") {
      throw new Error("the context answer was not read");
    }

    expect(reading.markers.map((marker) => marker.number)).toEqual([3, 1, 2]);
    expect(reading.markers.map((marker) => marker.author)).toEqual(["agent", "user", "summarizer"]);
  });

  it("forwards the agent-wide degradation with its rows", () => {
    const reading = topicPageReadingOf("all", ALL_READING);

    if (reading === null || reading.mode !== "all") throw new Error("the all answer was not read");

    expect(reading.markers.map((marker) => marker.conversationId)).toEqual(["conv-2", "conv-1"]);
    expect(reading.degradation.reasons).toEqual([
      "no-agent-wide-wire",
      "per-conversation-reads",
      "enumeration-truncated",
    ]);
    expect(reading.degradation.unreadableConversations).toEqual([
      { conversationId: "conv-9", message: "The engine refused this conversation." },
    ]);
    expect(reading.degradation.capped).toBe(true);
  });

  it("refuses an answer whose mode is not the one that was asked for", () => {
    expect(topicPageReadingOf("blocks", CONTEXT_READING)).toBeNull();
  });
});

describe("topicPageShowOf", () => {
  it("maps the preview text, its byte budget and its truncation", () => {
    const reading = topicPageShowOf(SHOW_READING);

    if (reading === null) throw new Error("the preview answer was not read");

    expect(reading.text).toBe("short preview");
    expect(reading.completeText).toBe("the complete topic text");
    expect(reading.bytes).toBe(13);
    expect(reading.budgetBytes).toBe(4096);
    expect(reading.completeBytes).toBe(24);
    expect(reading.truncated).toBe(true);
    expect(reading.shownMessageCount).toBe(2);
    expect(reading.omittedMessageCount).toBe(4);
    expect(reading.target.number).toBe(1);
    expect(reading.target.evicted).toBe(true);
  });

  it("refuses a preview missing a number the page prints", () => {
    expect(topicPageShowOf({ ...SHOW_READING, budgetBytes: undefined })).toBeNull();
  });
});

describe("topicPageMarkReceiptOf", () => {
  it("reads the marker id and the turn gap", () => {
    expect(topicPageMarkReceiptOf(MARK_RECEIPT)).toEqual({
      markerId: "marker-9",
      turnsSincePrevious: 2,
    });
  });

  it("keeps a stated null gap and refuses a missing one", () => {
    expect(topicPageMarkReceiptOf({ markerId: "marker-1", turnsSincePrevious: null })).toEqual({
      markerId: "marker-1",
      turnsSincePrevious: null,
    });
    expect(topicPageMarkReceiptOf({ markerId: "marker-1" })).toBeNull();
  });
});

describe("topicPageFailureOf", () => {
  it("labels a refusal as the engine's and keeps its own sentence", () => {
    expect(
      topicPageFailureOf({
        ok: false,
        code: "refused",
        detail: "the topic request was refused",
        engineText: "This conversation is hidden.",
      }),
    ).toEqual({ kind: "refused", message: "This conversation is hidden." });
  });

  it("keeps a timeout's and a disconnected link's sentences in the generic arm", () => {
    expect(
      topicPageFailureOf({
        ok: false,
        code: "timeout",
        detail: "the engine did not answer in time",
        engineText: null,
      }),
    ).toEqual({ kind: "failed", message: "the engine did not answer in time" });

    expect(
      topicPageFailureOf({
        ok: false,
        code: "disconnected",
        detail: "there was no live link",
        engineText: null,
      }),
    ).toEqual({ kind: "failed", message: "there was no live link" });
  });
});

describe("checkTopicPageMarkTitle", () => {
  it("collapses whitespace and accepts a title at the limit", () => {
    expect(checkTopicPageMarkTitle("  Planning   the next topic  ")).toEqual({
      ok: true,
      title: "Planning the next topic",
    });
    expect(checkTopicPageMarkTitle("x".repeat(60))).toEqual({ ok: true, title: "x".repeat(60) });
  });

  it("refuses an empty title and one over sixty characters", () => {
    expect(checkTopicPageMarkTitle("   ").ok).toBe(false);

    const refused = checkTopicPageMarkTitle("x".repeat(61));

    expect(refused.ok).toBe(false);

    if (refused.ok) return;

    expect(refused.message).toContain("61");
  });
});

describe("the scope's readability", () => {
  it("needs a conversation for the conversation shapes and an agent for the agent-wide one", () => {
    const noConversation: TopicPageScope = {
      agentId: "agent-a",
      conversationId: null,
      generation: 1,
    };
    const noAgent: TopicPageScope = { agentId: null, conversationId: "conv-1", generation: 1 };

    expect(canReadTopics(noConversation, "blocks")).toBe(false);
    expect(canReadTopics(noConversation, "context")).toBe(false);
    expect(canReadTopics(noConversation, "all")).toBe(true);
    expect(canReadTopics(noAgent, "blocks")).toBe(true);
    expect(canReadTopics(noAgent, "all")).toBe(false);
  });

  it("tells two generations apart under one pair", () => {
    expect(topicPageScopeKey({ ...SCOPE, generation: 2 })).not.toBe(topicPageScopeKey(SCOPE));
  });
});

describe("useTopicPageContainer", () => {
  it("reads the pane's blocks shape and maps the answer into the page's props", async () => {
    const harness = harnessOf();
    const { result } = renderContainer({ transport: harness.transport });

    expect(harness.list).toHaveBeenCalledWith({ mode: "blocks" });

    await waitFor(() => {
      expect(result.current.list.kind).toBe("ready");
    });

    const reading = readingOf(result.current.list);

    if (reading.mode !== "blocks") throw new Error("the reading was not the blocks shape");

    expect(reading.blocks.map((block) => block.markerNumber)).toEqual([1, 3, null, null]);
    expect(result.current.mode).toBe("blocks");
  });

  it("starts no read and stays idle when no conversation is open", () => {
    const harness = harnessOf();
    const { result } = renderContainer({
      transport: harness.transport,
      scope: { agentId: "agent-a", conversationId: null, generation: 1 },
    });

    expect(harness.list).not.toHaveBeenCalled();
    expect(result.current.list).toEqual({ kind: "idle" });
    expect(result.current.mark).toBeUndefined();
  });

  it("forwards the fan-out bound for the agent-wide shape only", async () => {
    const withBound = harnessOf(async () => ({ ok: true, reading: ALL_READING }));
    const { result } = renderContainer({
      transport: withBound.transport,
      scope: { agentId: "agent-a", conversationId: null, generation: 1 },
      initialMode: "all",
      maxConversations: 3,
    });

    expect(withBound.list).toHaveBeenCalledWith({ mode: "all", maxConversations: 3 });

    await waitFor(() => {
      expect(result.current.list.kind).toBe("ready");
    });

    const withoutBound = harnessOf();
    renderContainer({ transport: withoutBound.transport, maxConversations: 3 });

    expect(withoutBound.list).toHaveBeenCalledWith({ mode: "blocks" });
  });

  it("reads the shape the reader selects", async () => {
    const harness = harnessOf(async (request) => ({
      ok: true,
      reading: request.mode === "context" ? CONTEXT_READING : BLOCKS_READING,
    }));
    const { result } = renderContainer({ transport: harness.transport });

    await waitFor(() => {
      expect(result.current.list.kind).toBe("ready");
    });

    act(() => {
      result.current.onSelectMode("context");
    });

    expect(result.current.mode).toBe("context");
    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith({ mode: "context" });
    });

    await waitFor(() => {
      expect(readingOf(result.current.list).mode).toBe("context");
    });
  });

  it("keeps the engine's refusal sentence and its own label", async () => {
    const harness = harnessOf(async () => ({
      ok: false,
      code: "refused",
      detail: "the topic request was refused",
      engineText: "This conversation is hidden.",
    }));
    const { result } = renderContainer({ transport: harness.transport });

    await waitFor(() => {
      expect(result.current.list.kind).toBe("failure");
    });

    if (result.current.list.kind !== "failure") return;

    expect(result.current.list.failure).toEqual({
      kind: "refused",
      message: "This conversation is hidden.",
    });
  });

  it("passes a timeout and a lost link through as their own sentences", async () => {
    const timedOut = harnessOf(async () => ({
      ok: false,
      code: "timeout",
      detail: "the engine did not answer in time",
      engineText: null,
    }));
    const first = renderContainer({ transport: timedOut.transport });

    await waitFor(() => {
      expect(first.result.current.list.kind).toBe("failure");
    });

    if (first.result.current.list.kind !== "failure") return;

    expect(first.result.current.list.failure).toEqual({
      kind: "failed",
      message: "the engine did not answer in time",
    });

    const disconnected = harnessOf(async () => ({
      ok: false,
      code: "disconnected",
      detail: "there was no live link to send the request on",
      engineText: null,
    }));
    const second = renderContainer({ transport: disconnected.transport });

    await waitFor(() => {
      expect(second.result.current.list.kind).toBe("failure");
    });

    if (second.result.current.list.kind !== "failure") return;

    expect(second.result.current.list.failure).toEqual({
      kind: "failed",
      message: "there was no live link to send the request on",
    });
  });

  it("discards an answer that arrives after the pane moved", async () => {
    const first = deferredOf<TopicListTransportReply>();
    const second = deferredOf<TopicListTransportReply>();
    const answers = [first.promise, second.promise];
    let calls = 0;
    const list = vi.fn(() => {
      const answer = answers[calls];
      calls += 1;

      return answer ?? new Promise<TopicListTransportReply>(() => undefined);
    });
    const { result, rerender } = renderContainer({
      transport: { list, mark: vi.fn(), show: vi.fn() },
    });

    expect(list).toHaveBeenCalledTimes(1);

    rerender(optionsOf({ transport: { list, mark: vi.fn(), show: vi.fn() }, scope: OTHER_SCOPE }));

    expect(list).toHaveBeenCalledTimes(2);
    expect(result.current.list).toEqual({ kind: "loading" });

    await act(async () => {
      second.resolve({
        ok: true,
        reading: { ...BLOCKS_READING, conversationId: "conv-2" },
      });
    });
    await waitFor(() => {
      expect(result.current.list.kind).toBe("ready");
    });
    expect(readingOf(result.current.list)).toMatchObject({ conversationId: "conv-2" });

    // The first answer is the pane the reader left: it must not overwrite.
    await act(async () => {
      first.resolve({ ok: true, reading: BLOCKS_READING });
    });
    await flushPending();

    expect(readingOf(result.current.list)).toMatchObject({ conversationId: "conv-2" });
  });

  it("clears the previous reading the moment the scope moves", async () => {
    const harness = harnessOf();
    const { result, rerender } = renderContainer({ transport: harness.transport });

    await waitFor(() => {
      expect(result.current.list.kind).toBe("ready");
    });

    rerender(
      optionsOf({
        transport: harness.transport,
        scope: { agentId: "agent-a", conversationId: "conv-2", generation: 2 },
      }),
    );

    expect(result.current.list).toEqual({ kind: "loading" });
  });

  it("sends a page-validated title and draws the receipt", async () => {
    const harness = harnessOf();
    const { result } = renderContainer({ transport: harness.transport });

    act(() => {
      result.current.mark?.submit({ title: "  Planning   the next topic  " });
    });

    await waitFor(() => {
      expect(harness.mark).toHaveBeenCalledTimes(1);
    });
    expect(harness.mark).toHaveBeenCalledWith({ title: "Planning the next topic" });

    await waitFor(() => {
      expect(writeStateOf(result.current.mark?.state).kind).toBe("written");
    });
    expect(writeStateOf(result.current.mark?.state)).toEqual({
      kind: "written",
      markerId: "marker-9",
      turnsSincePrevious: 2,
    });
  });

  it("refuses a title over sixty characters without asking the transport", () => {
    const harness = harnessOf();
    const { result } = renderContainer({ transport: harness.transport });

    act(() => {
      result.current.mark?.submit({ title: "x".repeat(61) });
    });

    expect(harness.mark).not.toHaveBeenCalled();

    const state = writeStateOf(result.current.mark?.state);

    expect(state.kind).toBe("failed");

    if (state.kind !== "failed") return;

    expect(state.message).toContain("61");
  });

  it("keeps the engine's own sentence for a refused write", async () => {
    const harness = harnessOf(undefined, async () => ({
      ok: false,
      code: "refused",
      detail: "the marker write was refused",
      engineText: "This conversation is hidden; no marker was written.",
    }));
    const { result } = renderContainer({ transport: harness.transport });

    act(() => {
      result.current.mark?.submit({ title: "A topic" });
    });

    await waitFor(() => {
      expect(writeStateOf(result.current.mark?.state).kind).toBe("refused");
    });

    const state = writeStateOf(result.current.mark?.state);

    if (state.kind !== "refused") return;

    expect(state.message).toBe("This conversation is hidden; no marker was written.");
  });

  it("passes the host's read-only fact through and writes nothing", () => {
    const harness = harnessOf();
    const { result } = renderContainer({
      transport: harness.transport,
      readOnly: true,
      readOnlyReason: "This conversation is hidden.",
    });

    expect(result.current.readOnly).toBe(true);
    expect(result.current.readOnlyReason).toBe("This conversation is hidden.");

    act(() => {
      result.current.mark?.submit({ title: "A topic" });
    });

    expect(harness.mark).not.toHaveBeenCalled();
    expect(writeStateOf(result.current.mark?.state).kind).toBe("idle");
  });

  it("does not turn a conversation into a read-only fact by itself", () => {
    // A hidden conversation is the host's fact; nothing in the drawn scope says
    // which one it is, so the page must not decide on its own.
    const harness = harnessOf();
    const { result } = renderContainer({
      transport: harness.transport,
      scope: { agentId: "agent-a", conversationId: "default", generation: 1 },
    });

    expect(result.current.readOnly).toBe(false);
    expect(result.current.mark).toBeDefined();
  });

  it("maps a truncated preview and hands the complete text to the save sink", async () => {
    const save = vi.fn();
    const showPort: TopicShowTransport = {
      show: vi.fn(async (): Promise<TopicShowTransportReply> => ({
        ok: true,
        reading: SHOW_READING,
      })),
    };
    const harness = harnessOf();
    const { result } = renderContainer({
      transport: harness.transport,
      show: showPort,
      save,
    });

    act(() => {
      result.current.show?.open({ conversationId: "conv-1", selector: "#1" });
    });

    expect(showPort.show).toHaveBeenCalledWith({ conversationId: "conv-1", selector: "#1" });

    await waitFor(() => {
      expect(result.current.show?.state.kind).toBe("ready");
    });

    const preview = previewOf(result.current.show?.state);

    expect(preview.truncated).toBe(true);
    expect(preview.bytes).toBe(13);
    expect(preview.budgetBytes).toBe(4096);
    expect(preview.completeText).toBe("the complete topic text");

    act(() => {
      result.current.show?.exportText?.(preview.completeText);
    });

    expect(save).toHaveBeenCalledWith("the complete topic text");
  });

  it("has no export exit without a save sink", async () => {
    const showPort: TopicShowTransport = {
      show: vi.fn(async (): Promise<TopicShowTransportReply> => ({
        ok: true,
        reading: SHOW_READING,
      })),
    };
    const harness = harnessOf();
    const { result } = renderContainer({ transport: harness.transport, show: showPort });

    act(() => {
      result.current.show?.open({ conversationId: "conv-1", selector: "#1" });
    });

    await waitFor(() => {
      expect(result.current.show?.state.kind).toBe("ready");
    });

    expect(result.current.show?.exportText).toBeUndefined();
  });

  it("draws no preview plumbing when the host injected no preview port", () => {
    const harness = harnessOf();
    const { result } = renderContainer({ transport: harness.transport });

    expect(result.current.show).toBeUndefined();
  });

  it("discards a preview answer after the scope moved", async () => {
    const preview = deferredOf<Awaited<ReturnType<TopicShowTransport["show"]>>>();
    const showPort: TopicShowTransport = { show: vi.fn(() => preview.promise) };
    const harness = harnessOf();
    const { result, rerender } = renderContainer({ transport: harness.transport, show: showPort });

    act(() => {
      result.current.show?.open({ conversationId: "conv-1", selector: "#1" });
    });

    rerender(
      optionsOf({
        transport: harness.transport,
        show: showPort,
        scope: { agentId: "agent-a", conversationId: "conv-2", generation: 2 },
      }),
    );

    expect(result.current.show?.state).toEqual({ kind: "idle" });

    await act(async () => {
      preview.resolve({ ok: true, reading: SHOW_READING });
    });
    await flushPending();

    expect(result.current.show?.state).toEqual({ kind: "idle" });
  });
});
