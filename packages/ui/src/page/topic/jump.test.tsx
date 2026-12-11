// @vitest-environment jsdom
/**
 * The jump action: which message a row offers, and what the page says afterwards.
 *
 * The cases are written around one rule the page may not break: the fallback is
 * the engine's `boundary_message_id`, copied verbatim. A fixture whose boundary id
 * looks nothing like its anchor is what catches an implementation that derived a
 * cut from an index instead.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  sameTopicJump,
  topicJumpCandidates,
  topicJumpRequestOfBlock,
  topicJumpRequestOfMarker,
} from "./jump.js";
import { TopicPageBody } from "./page.js";
import { allReading, blocksReading, contextReading, showReading } from "./test-fixtures.js";
import type {
  TopicJumpControls,
  TopicJumpRequestView,
  TopicJumpState,
  TopicListState,
  TopicShowState,
} from "./types.js";

/** A jump control whose state a test names; the action is a recorder. */
function jumpControls(
  state: TopicJumpState,
  jump: (target: TopicJumpRequestView) => void = vi.fn(),
): TopicJumpControls {
  return { state, jump };
}

/** The default request the block fixture makes. */
const BLOCK_REQUEST: TopicJumpRequestView = {
  conversationId: "conv-1",
  anchorMessageId: "msg-1",
  boundaryMessageId: "cut-1",
};

describe("the jump ladder", () => {
  it("offers the user's anchor first and the engine's boundary second", () => {
    expect(topicJumpCandidates(BLOCK_REQUEST)).toEqual(["msg-1", "cut-1"]);
  });

  it("offers the boundary alone when the reading no longer holds the anchor", () => {
    const request = topicJumpRequestOfMarker("conv-1", {
      number: 1,
      title: "Scope",
      author: "user",
      createdAt: "2026-01-02T03:04:05.000Z",
      anchorMessageId: "msg-1",
      anchorInContext: false,
      boundaryMessageId: "engine-cut-9",
    });

    expect(request).not.toBeNull();
    expect(topicJumpCandidates(request!)).toEqual(["engine-cut-9"]);
  });

  it("carries the engine's boundary verbatim, never a message derived from it", () => {
    const request = topicJumpRequestOfBlock("conv-1", {
      index: 3,
      title: "Planning",
      markerNumber: 3,
      anchorMessageId: "msg-42",
      boundaryMessageId: "engine-cut-abc",
      messageCount: 5,
      tokens: 80,
      absorbedTitles: [],
      sparse: false,
    });

    expect(request?.boundaryMessageId).toBe("engine-cut-abc");
    expect(request?.anchorMessageId).toBe("msg-42");
  });

  it("offers no request for a marker no block names", () => {
    expect(
      topicJumpRequestOfMarker("conv-1", {
        number: 2,
        title: "Absorbed",
        author: "agent",
        createdAt: "2026-01-02T03:04:05.000Z",
        anchorMessageId: "msg-2",
        anchorInContext: false,
        boundaryMessageId: null,
      }),
    ).toBeNull();
  });

  it("compares requests by ids, not by object identity", () => {
    expect(sameTopicJump(BLOCK_REQUEST, { ...BLOCK_REQUEST })).toBe(true);
    expect(
      sameTopicJump(BLOCK_REQUEST, { ...BLOCK_REQUEST, boundaryMessageId: "engine-cut-2" }),
    ).toBe(false);
  });
});

describe("the jump action on the page", () => {
  it("sends the block row's request when the row's own button is pressed", async () => {
    const user = userEvent.setup();
    const jump = vi.fn();

    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
        jump={jumpControls({ kind: "idle" }, jump)}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Open Block 1 in the conversation" }));

    expect(jump).toHaveBeenCalledExactlyOnceWith(BLOCK_REQUEST);
  });

  it("sends an agent-wide row's own conversation, not the page's", async () => {
    const user = userEvent.setup();
    const jump = vi.fn();

    render(
      <TopicPageBody
        mode="all"
        onSelectMode={vi.fn()}
        list={{
          kind: "ready",
          reading: allReading({
            markers: [
              {
                number: 2,
                title: "Elsewhere",
                author: "user",
                createdAt: "2026-01-02T03:04:05.000Z",
                anchorMessageId: "msg-7",
                anchorInContext: true,
                boundaryMessageId: "engine-cut-7",
                conversationId: "conv-9",
              },
            ],
          }),
        }}
        jump={jumpControls({ kind: "idle" }, jump)}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Open #2 in the conversation" }));

    expect(jump).toHaveBeenCalledExactlyOnceWith({
      conversationId: "conv-9",
      anchorMessageId: "msg-7",
      boundaryMessageId: "engine-cut-7",
    });
  });

  it("draws no jump control when the host supplied none", () => {
    render(
      <TopicPageBody
        mode="context"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: contextReading() }}
      />,
    );

    expect(screen.queryByRole("button", { name: /in the conversation/u })).toBeNull();
  });

  it("keeps the drawn shape and the preview when a jump is asked for", async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    const jump = vi.fn();
    const show: TopicShowState = { kind: "ready", reading: showReading() };
    const list: TopicListState = { kind: "ready", reading: contextReading() };
    const page = (
      <TopicPageBody
        mode="context"
        onSelectMode={select}
        list={list}
        show={{ state: show, open: vi.fn() }}
        jump={jumpControls({ kind: "idle" }, jump)}
      />
    );

    const { rerender } = render(page);

    expect(screen.getByTestId("topic-show-preview")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Open #1 in the conversation" }));
    expect(jump).toHaveBeenCalledTimes(1);

    // Coming back to this page is a re-render with the host's own state: the shape
    // and the preview on screen are still the ones the reader left behind.
    rerender(page);

    expect(select).not.toHaveBeenCalled();
    expect(screen.getByTestId("topic-mode-context").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("topic-show-preview")).toBeTruthy();
  });
});

describe("what the page says after a jump", () => {
  it("marks the row that was jumped from", () => {
    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
        jump={jumpControls({
          kind: "landed",
          target: BLOCK_REQUEST,
          messageId: "msg-1",
          landing: "anchor",
        })}
      />,
    );

    expect(screen.getByTestId("topic-block-row").getAttribute("data-topic-jump-landed")).toBe(
      "true",
    );
  });

  it("states that the boundary was used when the anchor was not available", () => {
    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
        jump={jumpControls({
          kind: "landed",
          target: BLOCK_REQUEST,
          messageId: "cut-1",
          landing: "boundary",
        })}
      />,
    );

    expect(screen.getByTestId("topic-jump-notice").textContent).toBe(
      "The marker's anchor is not on this page, so the topic boundary was used.",
    );
  });

  it("prints the host's reason for a target the conversation no longer holds", () => {
    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
        jump={jumpControls({
          kind: "unavailable",
          target: BLOCK_REQUEST,
          reason: "The message this topic points at was deleted.",
        })}
      />,
    );

    const notice = screen.getByTestId("topic-jump-notice");

    expect(notice.textContent).toContain("This topic can no longer be opened");
    expect(notice.textContent).toContain("The message this topic points at was deleted.");
  });
});
