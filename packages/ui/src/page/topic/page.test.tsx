// @vitest-environment jsdom
/**
 * The page body: the surface it sits in, the shape switch, the four list states,
 * the write side, and the preview wiring.
 *
 * Two properties are the reason this file exists rather than only the three
 * component files next door. First, the page is the layer that decides whether a
 * write form or a preview action exists at all: a host with no mark action gets a
 * sentence, not a disabled input, and a read-only conversation gets no form. Second,
 * the page is the layer that owns the scroll policy: the surface scrolls once and
 * this page's stylesheet adds no second axis.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { TopicTranslator } from "./copy.js";
import { TopicPageBody } from "./page.js";
import { TOPIC_PAGE_CSS } from "./page-styles.js";
import { blocksReading, contextReading, showReading, translator } from "./test-fixtures.js";
import type { TopicListState, TopicMarkState } from "./types.js";

describe("the page surface", () => {
  it("scrolls the surface body and nothing inside the page", () => {
    const { container } = render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
      />,
    );

    expect(container.querySelector(".hz-surface")?.getAttribute("data-scroll")).toBe("surface");
    expect(container.querySelectorAll(".hz-surface__body--scroll").length).toBe(1);
    expect((screen.getByTestId("topic-page") as HTMLElement).style.overflow).toBe("");
  });

  it("declares no scroll axis in its own stylesheet", () => {
    expect(TOPIC_PAGE_CSS).not.toMatch(/overflow(-[xy])?\s*:\s*(auto|scroll)/);
  });

  it("draws no page heading, because the host's tab already names the page", () => {
    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
      />,
    );

    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});

describe("the shape switch", () => {
  it("marks the drawn shape and asks for another one", async () => {
    const user = userEvent.setup();
    const select = vi.fn();

    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={select}
        list={{ kind: "ready", reading: blocksReading() }}
      />,
    );

    const group = screen.getByRole("group", { name: "Topic list shape" });
    const blocks = screen.getByTestId("topic-mode-blocks");
    const all = screen.getByTestId("topic-mode-all");

    expect(group).toBeTruthy();
    expect(blocks.getAttribute("aria-pressed")).toBe("true");
    expect(all.getAttribute("aria-pressed")).toBe("false");

    await user.click(all);

    expect(select).toHaveBeenCalledWith("all");
  });

  it("explains the numbering of the drawn shape", () => {
    const { rerender } = render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
      />,
    );

    expect(screen.getByText(/Block numbers come from the compaction series/)).toBeTruthy();

    rerender(
      <TopicPageBody
        mode="all"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
      />,
    );

    expect(screen.getByText(/Agent-wide markers are newest first/)).toBeTruthy();
  });
});

describe("the list states", () => {
  it("says no conversation is open rather than drawing an empty conversation", () => {
    render(<TopicPageBody mode="blocks" onSelectMode={vi.fn()} list={{ kind: "idle" }} />);

    expect(screen.getByTestId("topic-idle")).toBeTruthy();
    expect(screen.getByText("No conversation is open")).toBeTruthy();
  });

  it("draws a skeleton while the first read runs", () => {
    render(<TopicPageBody mode="blocks" onSelectMode={vi.fn()} list={{ kind: "loading" }} />);

    expect(screen.getByTestId("topic-loading")).toBeTruthy();
  });

  it("quotes a failed read and offers a retry only when the host has one", () => {
    const retry = vi.fn();
    const failed: TopicListState = {
      kind: "failure",
      failure: { kind: "failed", message: "The connection closed." },
    };

    const { rerender } = render(
      <TopicPageBody mode="blocks" onSelectMode={vi.fn()} list={failed} />,
    );

    expect(screen.getByTestId("topic-error")).toBeTruthy();
    expect(screen.getByText("The connection closed.")).toBeTruthy();
    expect(screen.queryByTestId("topic-retry")).toBeNull();

    rerender(
      <TopicPageBody mode="blocks" onSelectMode={vi.fn()} list={failed} onRetryList={retry} />,
    );

    expect(screen.getByTestId("topic-retry")).toBeTruthy();
  });

  it("draws a refusal under its own heading with the engine's sentence", () => {
    render(
      <TopicPageBody
        mode="context"
        onSelectMode={vi.fn()}
        list={{
          kind: "failure",
          failure: { kind: "refused", message: "This conversation has no topic index." },
        }}
      />,
    );

    expect(screen.getByText("The engine refused the topic request")).toBeTruthy();
    expect(screen.getByText("This conversation has no topic index.")).toBeTruthy();
  });
});

describe("the write side", () => {
  it("explains that no form exists when the host has no write action", () => {
    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
      />,
    );

    expect(screen.getByTestId("topic-mark-unavailable")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("draws no form at all for a read-only conversation", () => {
    const submit = vi.fn();

    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
        mark={{ state: { kind: "idle" }, submit }}
        readOnly
        readOnlyReason="Hidden conversations do not accept topic markers."
      />,
    );

    expect(screen.getByTestId("topic-mark-readonly")).toBeTruthy();
    expect(screen.getByText("Hidden conversations do not accept topic markers.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("writes through the host's action when one is supplied", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const state: TopicMarkState = { kind: "idle" };

    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
        mark={{ state, submit }}
      />,
    );

    await user.type(screen.getByRole("textbox"), "Scope");
    await user.click(screen.getByRole("button", { name: "Write marker" }));

    expect(submit).toHaveBeenCalledWith({ title: "Scope" });
  });
});

describe("the preview wiring", () => {
  it("asks the host for a preview from a marker row", async () => {
    const user = userEvent.setup();
    const open = vi.fn();

    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
        show={{ state: { kind: "idle" }, open }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Preview #1" }));

    expect(open).toHaveBeenCalledWith({ conversationId: "conv-1", selector: "#1" });
  });

  it("draws the preview panel and hands the complete text to export", async () => {
    const user = userEvent.setup();
    const exportText = vi.fn();

    render(
      <TopicPageBody
        mode="context"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: contextReading() }}
        show={{ state: { kind: "ready", reading: showReading() }, open: vi.fn(), exportText }}
      />,
    );

    expect(screen.getByTestId("topic-show")).toBeTruthy();
    expect(screen.getByTestId("topic-show-preview").textContent).toBe(
      "PREVIEW: the first message of the span",
    );

    await user.click(screen.getByTestId("topic-show-export"));

    expect(exportText).toHaveBeenCalledWith("COMPLETE: the first message of the span and the rest");
  });

  it("offers no preview action when the host has no preview path", () => {
    render(
      <TopicPageBody
        mode="blocks"
        onSelectMode={vi.fn()}
        list={{ kind: "ready", reading: blocksReading() }}
      />,
    );

    expect(screen.queryByRole("button", { name: /Preview/ })).toBeNull();
  });
});

describe("copy injection", () => {
  it("draws every sentence through the supplied translator", () => {
    const fake: TopicTranslator = (key) => `T:${key}`;

    render(<TopicPageBody mode="blocks" onSelectMode={vi.fn()} list={{ kind: "idle" }} t={fake} />);

    expect(screen.getByText("T:page.topic.idleTitle")).toBeTruthy();
    expect(screen.getByText("T:page.topic.mode.blocks")).toBeTruthy();
    expect(screen.getByText("T:page.topic.modeHint.blocks")).toBeTruthy();
  });
});
