// @vitest-environment jsdom
/**
 * The round trip from a synthetic frame to the conversation a reader sees.
 *
 * What this file adds
 *   Every conversation test already in the suite starts from a stubbed end: the
 *   live tests hand the page a `LiveFeedValue`, the store tests hand the reducer
 *   a body, the approval tests mount the page with a request already decided.
 *   This one starts where the engine does -- a `content.update` frame on the
 *   stream channel -- and follows it through the store, the page's own
 *   subscription, the rendered conversation and the action that comes back out.
 *
 * What the assertions are for
 *   Each case states a fact a reader can be shown and would notice if it were
 *   wrong: which messages are on screen and in what order, whether a turn can be
 *   stopped, whether a card still says it is waiting, whether a fold mark
 *   survived a restart. They are asserted against the real page and the real
 *   catalogue, so a copy change and a behaviour change both fail here rather
 *   than in a screenshot.
 *
 * Several cases cover an edge the page is supposed to survive -- a delta after
 * the close, a repeated frame, a reconnect replay, a spent compaction handle --
 * because those are the paths a reader cannot describe when they break.
 *
 * One case asserts what a reader sees after they stop a turn: the page must say
 * the turn was interrupted rather than that it is still answering. It reads that
 * sentence from the page and the catalogue, not from the composer's internals.
 */

import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { ContentUpdateBody } from "@haruyuki/protocol";

import { answeredApprovalUpdate } from "../approval-blocks.js";

import {
  answerText,
  approvalRequest,
  compactionExpired,
  compactionPreview,
  compactionReceipt,
  createApprovalGate,
  createCompactionTransport,
  createFeed,
  createFrameLine,
  createRoundtripStore,
  createShellTransport,
  errorBlock,
  give,
  mountWorkspace,
  summaryBlock,
  toolCallBlock,
  userText,
  type FrameLine,
} from "./conversation-workspace-roundtrip-fixture.js";

/** The conversation most cases draw. */
const CONV_A = "conv-a";

/** A second conversation, for the panes that must not mix. */
const CONV_B = "conv-b";

/** The message texts on one pane, in document order. */
function texts(pane: HTMLElement): string[] {
  return within(pane)
    .queryAllByTestId("message-block-text")
    .map((node) => node.textContent ?? "");
}

/** The speaker each drawn message is attributed to. */
function roles(pane: HTMLElement): (string | null)[] {
  return within(pane)
    .queryAllByTestId("message-block-text")
    .map((node) => node.getAttribute("data-role"));
}

/** The tool cards on one pane, in document order. */
function cards(pane: HTMLElement): HTMLElement[] {
  return within(pane).queryAllByTestId("message-block-tool_call");
}

/** The sentence under the composer, or `null` when there is none. */
function hint(pane: HTMLElement): string | null {
  return within(pane).queryByTestId("composer-hint")?.textContent ?? null;
}

/** The rows of a preview table, in document order. */
function previewRows(pane: HTMLElement): HTMLElement[] {
  return within(pane).queryAllByTestId("compaction-preview-row");
}

/** Mount one pane on `CONV_A`, which is what most cases need. */
function mountOnePane(
  overrides: Partial<Parameters<typeof mountWorkspace>[0]> = {},
): ReturnType<typeof mountWorkspace> {
  const store = overrides.store ?? createRoundtripStore();

  return mountWorkspace({
    store,
    feed: overrides.feed ?? createFeed(),
    transport: overrides.transport ?? createShellTransport({ conversationId: CONV_A }),
    approvalGate: overrides.approvalGate,
    panes: overrides.panes ?? [{ instanceId: "pane", conversationId: CONV_A }],
  });
}

describe("a turn driven by content.update frames", () => {
  it("draws the reader's message and a streaming answer, growing one block in place", async () => {
    const line = createFrameLine(CONV_A);
    const workspace = mountOnePane();
    const pane = workspace.pane("pane");

    give(
      workspace.store,
      line.update({
        messageId: "m-user",
        upserts: [userText("u-1", "m-user", "列出待办")],
        complete: true,
      }),
      line.update({ messageId: "m-answer", upserts: [answerText("a-1", "m-answer", "我先看看")] }),
    );

    expect(texts(pane)).toEqual(["列出待办", "我先看看"]);
    // The two speakers are distinguished by the block's own role, not by where
    // the text happens to sit.
    expect(roles(pane)).toEqual(["user", "assistant"]);
    // A block is growing, so this is a turn that can be stopped.
    expect(within(pane).getByTestId("composer-stop")).toBeTruthy();

    give(
      workspace.store,
      line.update({
        messageId: "m-answer",
        upserts: [answerText("a-1", "m-answer", "我先看看，然后回答。")],
      }),
    );

    // One block whose text grew: the delta replaces it in place, it is not a
    // second copy of the sentence.
    expect(texts(pane)).toEqual(["列出待办", "我先看看，然后回答。"]);

    give(
      workspace.store,
      line.update({
        messageId: "m-answer",
        upserts: [answerText("a-1", "m-answer", "我先看看，然后回答。", "complete")],
        complete: true,
      }),
    );

    await waitFor(() => {
      expect(within(pane).queryByTestId("composer-stop")).toBeNull();
    });

    // The turn is over, so the box offers the next message again, and the answer
    // is still drawn exactly once.
    expect(within(pane).getByTestId("composer-send")).toBeTruthy();
    expect(texts(pane)).toEqual(["列出待办", "我先看看，然后回答。"]);
  });

  it("lets a tool card change state after its message reported its close", () => {
    const line = createFrameLine(CONV_A);
    const workspace = mountOnePane();
    const pane = workspace.pane("pane");

    // The engine asks about a call as a *finished* message, then reports the run
    // and the result as further frames for the same message id. A receiver that
    // treated the first close as the end of the message froze the card at
    // whatever state it reached first.
    give(
      workspace.store,
      line.update({
        messageId: "m-tool",
        upserts: [answerText("a-text", "m-tool", "我来跑一下。", "complete")],
        complete: true,
      }),
      line.update({
        messageId: "m-tool",
        upserts: [
          toolCallBlock({
            id: "a-call",
            messageId: "m-tool",
            toolCallId: "call-1",
            name: "Bash",
            status: "awaiting_approval",
            argumentsText: '{"command":"ls"}',
          }),
        ],
        complete: true,
      }),
      line.update({
        messageId: "m-tool",
        upserts: [
          toolCallBlock({
            id: "a-call",
            messageId: "m-tool",
            toolCallId: "call-1",
            name: "Bash",
            status: "running",
            argumentsText: '{"command":"ls"}',
          }),
        ],
        complete: true,
      }),
    );

    expect(cards(pane)).toHaveLength(1);
    // A waiting or running call is a status row, and the status is on the card.
    expect(cards(pane)[0]?.getAttribute("data-state")).toBe("running");
    expect(cards(pane)[0]?.textContent).toContain("Bash");

    const result = give(
      workspace.store,
      line.update({
        messageId: "m-tool",
        upserts: [
          toolCallBlock({
            id: "a-call",
            messageId: "m-tool",
            toolCallId: "call-1",
            name: "Bash",
            status: "success",
            argumentsText: '{"command":"ls"}',
            result: { stdout: "a.txt" },
          }),
        ],
        complete: true,
      }),
    );

    // A status correction, not a late prose delta: it is applied, and the card
    // is replaced rather than duplicated.
    expect(result[0]?.outcome).toBe("applied");
    expect(cards(pane)).toHaveLength(1);
    expect(cards(pane)[0]?.getAttribute("data-state")).toBe("success");

    // A finished call keeps its output behind its own disclosure, which is the
    // reader's step rather than the frame's.
    fireEvent.click(within(cards(pane)[0] as HTMLElement).getByRole("button"));

    expect(cards(pane)[0]?.textContent).toContain("结果");
    expect(cards(pane)[0]?.textContent).toContain("a.txt");
  });

  it("refuses a delta that arrives after the close and leaves the answer as it was", () => {
    const line = createFrameLine(CONV_A);
    const workspace = mountOnePane();
    const pane = workspace.pane("pane");

    give(
      workspace.store,
      line.update({
        messageId: "m-late",
        upserts: [answerText("a-1", "m-late", "答完了", "complete")],
        complete: true,
      }),
    );

    const late = give(
      workspace.store,
      line.update({
        messageId: "m-late",
        upserts: [answerText("a-1", "m-late", "答完了，再多一句")],
      }),
    );

    expect(late[0]?.outcome).toBe("refused");
    // Text under a finished answer is the one thing the guard is for.
    expect(texts(pane)).toEqual(["答完了"]);
    // A support bundle can still say the drop happened.
    expect(workspace.store.getSnapshot(CONV_A).late).toBe(1);
  });

  it("rebuilds a message the engine re-sent from the start, in place and once", () => {
    const line = createFrameLine(CONV_A);
    const workspace = mountOnePane();
    const pane = workspace.pane("pane");

    // A reset arrives while the message is still growing: it is not a close, so
    // the guard has nothing to refuse.
    give(
      workspace.store,
      line.update({ messageId: "m-1", upserts: [answerText("a-1", "m-1", "第一段正在写")] }),
      line.update({ messageId: "m-2", upserts: [answerText("a-2", "m-2", "第二段正在写")] }),
    );

    expect(texts(pane)).toEqual(["第一段正在写", "第二段正在写"]);

    // The engine re-sends the first message from the beginning: the frame removes
    // its block and names it again under the same id.
    give(
      workspace.store,
      line.update({
        messageId: "m-1",
        removes: ["a-1"],
        upserts: [answerText("a-1", "m-1", "重写后的第一段")],
      }),
    );

    // It keeps its place in the reading order and is not drawn twice.
    expect(texts(pane)).toEqual(["重写后的第一段", "第二段正在写"]);

    // A removal with no replacement takes its block off the page and nothing
    // else, because the removed id keeps its (now empty) place in the order.
    give(workspace.store, line.update({ messageId: "m-2", removes: ["a-2"] }));

    expect(texts(pane)).toEqual(["重写后的第一段"]);
  });

  it("draws the error a failed turn reports, and stops offering the stop", async () => {
    const line = createFrameLine(CONV_A);
    const workspace = mountOnePane();
    const pane = workspace.pane("pane");

    give(
      workspace.store,
      line.update({ messageId: "m-err", upserts: [answerText("a-1", "m-err", "说到一半")] }),
    );

    expect(within(pane).getByTestId("composer-stop")).toBeTruthy();

    give(
      workspace.store,
      line.update({
        messageId: "m-err",
        upserts: [
          answerText("a-1", "m-err", "说到一半", "complete"),
          errorBlock({
            id: "e-1",
            messageId: "m-err",
            message: "模型连接中断",
            errorType: "network",
          }),
        ],
        complete: true,
      }),
    );

    await waitFor(() => {
      expect(within(pane).queryByTestId("composer-stop")).toBeNull();
    });

    // The failure is content, not a status line, and the prose that did arrive is
    // still there: a turn that failed after a partial answer does not erase it.
    expect(within(pane).getByTestId("message-block-error").textContent).toContain("模型连接中断");
    expect(texts(pane)).toEqual(["说到一半"]);
  });

  it("keeps following the tail while the answer grows", () => {
    const line = createFrameLine(CONV_A);
    const workspace = mountOnePane();
    const pane = workspace.pane("pane");

    for (const text of ["一", "一二", "一二三"]) {
      give(
        workspace.store,
        line.update({ messageId: "m-tail", upserts: [answerText("a-1", "m-tail", text)] }),
      );
    }

    // Arriving content must not push the reader away from the bottom: the page is
    // still following, so it offers no "back to newest" control.
    expect(within(pane).queryByTestId("jump-layer")).toBeNull();
  });

  it("draws a repeated frame once and publishes the same snapshot", () => {
    const line = createFrameLine(CONV_A);
    const workspace = mountOnePane();
    const pane = workspace.pane("pane");
    const frame = line.update({
      messageId: "m-dup",
      upserts: [answerText("a-1", "m-dup", "半句")],
    });

    give(workspace.store, frame);

    const first = workspace.store.getSnapshot(CONV_A);
    const second = give(workspace.store, frame);

    expect(second[0]?.outcome).toBe("unchanged");
    // Identity is the store's contract: a reader of this conversation is not
    // asked to re-render for a frame that changed nothing.
    expect(workspace.store.getSnapshot(CONV_A)).toBe(first);
    expect(texts(pane)).toEqual(["半句"]);
  });

  it("draws the same conversation when a reconnect replays the same frames into a fresh window", () => {
    /** The frames one turn is made of, so a replay can be the same turn. */
    const turn = (line: FrameLine) => [
      line.update({
        messageId: "m-user",
        upserts: [userText("u-1", "m-user", "帮我看看")],
        complete: true,
      }),
      line.update({
        messageId: "m-answer",
        upserts: [answerText("a-1", "m-answer", "看完了。", "complete")],
        complete: true,
      }),
    ];

    const firstStore = createRoundtripStore();
    const firstLine = createFrameLine(CONV_A);
    const first = mountOnePane({ store: firstStore });

    give(firstStore, ...turn(firstLine));

    const before = texts(first.pane("pane"));

    expect(before).toEqual(["帮我看看", "看完了。"]);

    // A restart: the window goes away, the store forgets, and the engine replays
    // the same turn into a new one.
    first.result.unmount();
    firstStore.reset();

    const replayStore = createRoundtripStore();
    const replayLine = createFrameLine(CONV_A);
    const second = mountOnePane({ store: replayStore });

    give(replayStore, ...turn(replayLine));

    expect(texts(second.pane("pane"))).toEqual(before);
  });
});

describe("the approval round trip", () => {
  /** One call the engine is holding, plus the line that produced it. */
  function awaitingTurn(): { readonly store: ReturnType<typeof createRoundtripStore> } {
    const store = createRoundtripStore();
    const line = createFrameLine(CONV_A);

    give(
      store,
      line.update({
        messageId: "m-gate",
        upserts: [
          toolCallBlock({
            id: "a-call",
            messageId: "m-gate",
            toolCallId: "call-1",
            name: "Bash",
            status: "awaiting_approval",
            argumentsText: '{"command":"rm -rf build"}',
          }),
        ],
        complete: true,
      }),
    );

    return { store };
  }

  it("draws one bar for the request the engine is holding, and says the turn is waiting", async () => {
    const { store } = awaitingTurn();
    const gate = createApprovalGate({ store, conversationId: CONV_A });
    const workspace = mountOnePane({ store, approvalGate: gate });
    const pane = workspace.pane("pane");

    act(() => {
      gate.request(approvalRequest({ requestId: "req-1", toolCallId: "call-1" }));
    });

    await waitFor(() => {
      expect(within(pane).getByTestId("approval-bar")).toBeTruthy();
    });

    expect(within(pane).getAllByTestId("approval-bar")).toHaveLength(1);
    // The bar points at the card above it because that card is on the page.
    expect(within(pane).getByTestId("approval-bar-context").textContent).toBe(
      "此请求对应上方显示的工具调用。",
    );
    // One state, one phrase, whichever layer draws it.
    expect(hint(pane)).toBe("等待批准");
    expect(cards(pane)[0]?.textContent).toContain("等待批准");
  });

  it("moves the card and takes the bar away when the reader answers", async () => {
    const { store } = awaitingTurn();
    const gate = createApprovalGate({ store, conversationId: CONV_A });
    const workspace = mountOnePane({ store, approvalGate: gate });
    const pane = workspace.pane("pane");

    act(() => {
      gate.request(approvalRequest({ requestId: "req-1", toolCallId: "call-1" }));
    });

    await waitFor(() => {
      expect(within(pane).getByTestId("approval-bar")).toBeTruthy();
    });

    fireEvent.click(within(pane).getByTestId("approval-bar-allow-once"));

    await waitFor(() => {
      expect(within(pane).queryByTestId("approval-bar")).toBeNull();
    });

    // The page answered with the engine's own arm, not an invented suggestion id.
    expect(gate.answers).toEqual([{ kind: "allow", requestId: "req-1" }]);
    // The wait is over on screen: the card is running, and nothing says it is
    // still asking.
    expect(cards(pane)[0]?.textContent).toContain("运行中");
    expect(cards(pane)[0]?.textContent).not.toContain("等待批准");
    expect(store.getSnapshot(CONV_A).blocks[0]).toMatchObject({ status: "running" });
  });

  it("lands the answer's correction and still refuses prose for the closed message", () => {
    const { store } = awaitingTurn();
    const correction = answeredApprovalUpdate(
      store.getSnapshot(CONV_A).blocks,
      { toolCallId: "call-1", approved: true },
      CONV_A,
    );

    expect(correction).not.toBeNull();

    // A tool call is a status, and a status changes after the close, so the
    // reducer scopes its refusal to prose and the correction lands. The shells
    // pass the reopen permission anyway -- the desktop as a `correction` flag on
    // the body, the webview as an option -- because their close guard also runs
    // before the model; on this path it is belt and braces rather than the thing
    // that makes the card move.
    expect(store.apply(correction as ContentUpdateBody)).toBe("applied");
    expect(store.getSnapshot(CONV_A).blocks[0]).toMatchObject({ status: "running" });

    // What the refusal is really for: more words under a finished answer.
    const prose: ContentUpdateBody = {
      conversationId: CONV_A,
      messageId: "m-gate",
      upserts: [answerText("a-late", "m-gate", "再补一句")],
      removes: [],
      complete: false,
    };

    expect(store.apply(prose)).toBe("refused");
    expect(store.getSnapshot(CONV_A).late).toBe(1);
  });
});

describe("the stop the reader asks for", () => {
  it("sends the abort, then reports the turn as stopped instead of still answering", async () => {
    const store = createRoundtripStore();
    const line = createFrameLine(CONV_A);
    const transport = createShellTransport({ conversationId: CONV_A });
    const workspace = mountOnePane({ store, transport });
    const pane = workspace.pane("pane");

    give(
      store,
      line.update({ messageId: "m-stop", upserts: [answerText("a-1", "m-stop", "说到一半")] }),
    );

    fireEvent.click(within(pane).getByTestId("composer-stop"));

    // One press, one abort.
    expect(transport.stops).toBe(1);
    // The abort is answered before the turn has finished unwinding, so the box
    // must not claim the turn is over yet -- and must not claim nothing happened.
    expect(hint(pane)).toBe("正在回答…");

    give(
      store,
      line.update({
        messageId: "m-stop",
        upserts: [answerText("a-1", "m-stop", "说到一半", "complete")],
        complete: true,
      }),
    );

    await waitFor(() => {
      expect(within(pane).queryByTestId("composer-stop")).toBeNull();
    });

    // The state machine reached `stopped`, and the sentence above the box says so
    // in the catalogue's own words. Both are read from the page, not from the
    // composer's internals: what a reader has to be able to see is that the turn
    // ended because they stopped it, rather than that it is still answering.
    expect(pane.querySelector(".hz-composer")?.getAttribute("data-state")).toBe("stopped");
    expect(hint(pane)).toBe("已中断这一轮");
  });

  it("does not report an ordinary finished turn as stopped", async () => {
    const store = createRoundtripStore();
    const line = createFrameLine(CONV_A);
    const workspace = mountOnePane({ store });
    const pane = workspace.pane("pane");

    give(
      store,
      line.update({ messageId: "m-run", upserts: [answerText("a-1", "m-run", "整段说完")] }),
    );

    give(
      store,
      line.update({
        messageId: "m-run",
        upserts: [answerText("a-1", "m-run", "整段说完", "complete")],
        complete: true,
      }),
    );

    await waitFor(() => {
      expect(within(pane).queryByTestId("composer-stop")).toBeNull();
    });

    // Nothing was interrupted, so nothing may say it was: the word would send the
    // reader looking for a click they never made.
    expect(within(pane).queryByText("已中断这一轮")).toBeNull();
    expect(hint(pane)).toBeNull();
  });
});

describe("the compaction the host asks for", () => {
  it("draws the engine's preview, commits the row it offered, and reads the history once", async () => {
    const store = createRoundtripStore();
    const compaction = createCompactionTransport({
      prepare: () => compactionPreview({ prepareId: "prep-1" }),
      commit: () => compactionReceipt(),
    });
    const feed = createFeed();
    const transport = createShellTransport({ conversationId: CONV_A, compact: compaction });
    const workspace = mountOnePane({
      store,
      feed,
      transport,
      panes: [{ instanceId: "pane", conversationId: CONV_A, compactionRequest: true }],
    });
    const pane = workspace.pane("pane");

    // The host's request in the page's params is what opens the panel, so this is
    // the same entry the context page's own button uses.
    await waitFor(() => {
      expect(within(pane).getByTestId("compaction-preview-table")).toBeTruthy();
    });

    expect(previewRows(pane)).toHaveLength(2);
    expect(compaction.calls[0]).toEqual({
      step: "prepare",
      target: { conversationId: CONV_A, agentId: "" },
    });

    fireEvent.click(within(pane).getByTestId("compaction-confirm"));

    await waitFor(() => {
      expect(within(pane).getByTestId("compaction-receipt")).toBeTruthy();
    });

    // The row the engine suggested is the row the commit names, and the handle
    // travels back unchanged.
    expect(compaction.calls[1]).toEqual({
      step: "commit",
      target: { conversationId: CONV_A, prepareId: "prep-1", blockIndex: 1 },
    });
    expect(within(pane).getByTestId("compaction-outcome").textContent).toBe("压缩完成");

    // The engine pushes nothing after a fold, so the receipt is the only signal a
    // page has; it reads the history exactly once.
    await waitFor(() => {
      expect(feed.stats.reloads).toBe(1);
    });
  });

  it("turns a spent handle into 'prepare again' rather than an error", async () => {
    const store = createRoundtripStore();
    const compaction = createCompactionTransport({
      prepare: () => compactionPreview({ prepareId: "prep-2" }),
      commit: () => compactionExpired(),
    });
    const workspace = mountOnePane({
      store,
      transport: createShellTransport({ conversationId: CONV_A, compact: compaction }),
      panes: [{ instanceId: "pane", conversationId: CONV_A, compactionRequest: true }],
    });
    const pane = workspace.pane("pane");

    await waitFor(() => {
      expect(within(pane).getByTestId("compaction-preview-table")).toBeTruthy();
    });

    fireEvent.click(within(pane).getByTestId("compaction-confirm"));

    await waitFor(() => {
      expect(within(pane).getByTestId("compaction-outcome").textContent).toBe(
        "预览已过期，需要重新准备",
      );
    });

    // An expired handle is a decision to redo, not a fault: one neutral sentence
    // and the control that asks again.
    expect(within(pane).getByTestId("compaction-reprepare")).toBeTruthy();
    expect(within(pane).queryByTestId("compaction-failed-heading")).toBeNull();
    expect(within(pane).queryByTestId("compaction-engine-text")).toBeNull();
  });

  it("draws the fold mark from the summary frame, with no receipt on the page", () => {
    const store = createRoundtripStore();
    const line = createFrameLine(CONV_A);
    const workspace = mountOnePane({ store });
    const pane = workspace.pane("pane");

    // A fold as the engine leaves it: the folded message is gone, a summary names
    // the message that replaced it, and the messages below it were kept.
    give(
      store,
      line.update({
        messageId: "m-sum",
        upserts: [summaryBlock({ id: "s-1", messageId: "m-sum", summary: "早前对话的摘要" })],
      }),
      line.update({
        messageId: "m-kept",
        upserts: [answerText("a-kept", "m-kept", "保留下来的这一句", "complete")],
        complete: true,
      }),
    );

    // The mark is derived from the summary row, so a window that never saw the
    // commit -- a restart, a second pane -- still draws it.
    expect(within(pane).getByTestId("compaction-boundary").textContent).toBe("此处往后的内容保留");
    expect(within(pane).queryByTestId("compaction-receipt")).toBeNull();
    // The summary is drawn as a summary, not as prose, and its text is behind the
    // disclosure the reader opens. The kept message below it is ordinary prose.
    expect(within(pane).getByTestId("message-block-summary")).toBeTruthy();
    fireEvent.click(within(pane).getByTestId("summary-toggle"));
    expect(within(pane).getByTestId("summary-text").textContent).toBe("早前对话的摘要");
    expect(texts(pane)).toEqual(["保留下来的这一句"]);
  });
});

describe("two panes of one conversation", () => {
  it("draws the same turn in both panes and makes only the focused one writable", () => {
    const store = createRoundtripStore();
    const line = createFrameLine(CONV_A);
    const workspace = mountWorkspace({
      store,
      feed: createFeed(),
      transport: createShellTransport({ conversationId: CONV_A }),
      panes: [
        { instanceId: "left", conversationId: CONV_A, active: true },
        { instanceId: "right", conversationId: CONV_A, active: false, split: true },
      ],
    });

    give(
      store,
      line.update({
        messageId: "m-split",
        upserts: [answerText("a-1", "m-split", "两边都看得到", "complete")],
        complete: true,
      }),
    );

    const left = workspace.pane("left");
    const right = workspace.pane("right");

    expect(texts(left)).toEqual(["两边都看得到"]);
    expect(texts(right)).toEqual(["两边都看得到"]);

    const leftInput = within(left).getByTestId("composer-input") as HTMLTextAreaElement;
    const rightInput = within(right).getByTestId("composer-input") as HTMLTextAreaElement;

    expect(leftInput.readOnly).toBe(false);
    // The unfocused pane is a reader: it mirrors the conversation and the draft
    // without being a second writer racing the focused one.
    expect(rightInput.readOnly).toBe(true);
  });

  it("draws a pane's own conversation and ignores another conversation's frames", () => {
    const store = createRoundtripStore();
    const lineA = createFrameLine(CONV_A);
    const lineB = createFrameLine(CONV_B);
    const workspace = mountWorkspace({
      store,
      feed: createFeed(),
      transport: createShellTransport({ conversationId: CONV_A }),
      panes: [
        { instanceId: "a", conversationId: CONV_A },
        { instanceId: "b", conversationId: CONV_B },
      ],
    });

    give(
      store,
      lineA.update({
        messageId: "m-a",
        upserts: [answerText("a-1", "m-a", "A 的回合", "complete")],
        complete: true,
      }),
    );

    // Each pane reads the bucket its own params name, so a frame is drawn where
    // it says it belongs rather than in whichever pane is in front.
    expect(texts(workspace.pane("a"))).toEqual(["A 的回合"]);
    expect(texts(workspace.pane("b"))).toEqual([]);
    expect(within(workspace.pane("b")).queryByText("还没有对话")).toBeTruthy();

    give(
      store,
      lineB.update({
        messageId: "m-b",
        upserts: [answerText("b-1", "m-b", "B 的回合", "complete")],
        complete: true,
      }),
    );

    expect(texts(workspace.pane("b"))).toEqual(["B 的回合"]);
    expect(texts(workspace.pane("a"))).toEqual(["A 的回合"]);
  });
});
