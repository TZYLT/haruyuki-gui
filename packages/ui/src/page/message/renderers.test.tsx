// @vitest-environment jsdom
/**
 * The block renderers on their own.
 *
 * Each test draws one block through the renderer that owns it, so a failure
 * names the family instead of "the page is blank". The collapsed states are
 * asserted as DOM facts (the content is absent, `aria-expanded` is false) rather
 * than as computed heights: jsdom applies no stylesheet, and the one-line height
 * of a tool call is pinned in `styles.test.ts` where the rule can be read.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CodeBlockView } from "./code.js";
import { ErrorBlockView } from "./error.js";
import { NoticeBlockView } from "./notice.js";
import { ReasoningBlockView } from "./reasoning.js";
import {
  codeBlock,
  errorBlock,
  noticeBlock,
  reasoningBlock,
  textBlock,
  toolCallBlock,
  unknownBlock,
} from "./test-fixtures.js";
import { TextBlockView } from "./text.js";
import { ToolCallBlockView } from "./tool-call.js";
import { UnknownBlockView } from "./unknown.js";

describe("message block renderers", () => {
  it("draws a user turn and an agent turn with distinct roles", () => {
    const { container } = render(
      <>
        <TextBlockView block={textBlock({ role: "user", text: "Show me the open tasks." })} />
        <TextBlockView
          block={textBlock({ id: "block-text-2", text: "Three tasks are still open." })}
        />
      </>,
    );
    const turns = container.querySelectorAll<HTMLElement>('[data-testid="message-block-text"]');

    expect(turns).toHaveLength(2);
    expect(turns[0]?.getAttribute("data-role")).toBe("user");
    expect(turns[1]?.getAttribute("data-role")).toBe("assistant");
    expect(turns[0]?.textContent).toBe("Show me the open tasks.");
    expect(turns[1]?.textContent).toBe("Three tasks are still open.");
  });

  it("shows inline markup literally instead of interpreting it", () => {
    // No Markdown dependency in this increment: the text is drawn as it was
    // written, so a `**bold**` run stays four characters and cannot smuggle
    // HTML into the page through a block that was never sanitised.
    const { container } = render(
      <TextBlockView block={textBlock({ text: "**not bold** and `not code`" })} />,
    );

    expect(screen.getByTestId("message-block-text").textContent).toBe(
      "**not bold** and `not code`",
    );
    expect(container.querySelector("strong")).toBeNull();
    expect(container.querySelector("code")).toBeNull();
  });

  it("draws a fenced code block with its own info label", () => {
    render(<CodeBlockView block={codeBlock()} />);

    const block = screen.getByTestId("message-block-code");
    const code = block.querySelector("pre code");

    expect(block.textContent).toContain("ts");
    expect(code?.textContent).toBe("const answer = 42;\nconsole.log(answer);");
  });

  it("falls back to a label when a fenced block has no info", () => {
    render(<CodeBlockView block={codeBlock({ info: "" })} />);

    expect(screen.getByText("Code")).toBeDefined();
  });

  it("draws a system notice as dense metadata, not as a turn", () => {
    const { container, rerender } = render(
      <NoticeBlockView block={noticeBlock({ text: "Context compacted" })} />,
    );

    expect(container.querySelector('[data-testid="message-block-notice"]')?.textContent).toContain(
      "System notice",
    );
    expect(container.textContent).toContain("Context compacted");

    rerender(
      <NoticeBlockView
        block={noticeBlock({
          category: "task-notification",
          title: "Agent finished",
          text: "all good",
        })}
      />,
    );

    expect(container.querySelector('[data-testid="message-block-notice"]')?.textContent).toContain(
      "Agent finished",
    );
    expect(container.textContent).not.toContain("System notice");
  });

  it("collapses a tool call to one line and expands it to the raw arguments", () => {
    const { container } = render(<ToolCallBlockView block={toolCallBlock()} />);
    const block = screen.getByTestId("message-block-tool_call");
    const toggle = screen.getByRole("button");

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(block.querySelector(".hz-message-tool__body")).toBeNull();
    expect(container.textContent).toContain("ReadFile");
    // The collapsed row is the name and a single-line summary, nothing else.
    expect(block.querySelector(".hz-message-tool__name")?.textContent).toBe("ReadFile");
    expect(block.querySelector(".hz-message-tool__summary")?.textContent).toBe(
      '{"path":"src/a.ts"}',
    );

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const args = block.querySelector(".hz-message-tool__args");
    expect(args?.textContent).toContain('{"path":"src/a.ts"}');
  });

  it("keeps reasoning collapsed until it is expanded", () => {
    const reasoningText = "The task list is the shortest source of the answer.";
    render(<ReasoningBlockView block={reasoningBlock()} />);

    const toggle = screen.getByRole("button", { name: "Reasoning" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(reasoningText)).toBeNull();

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(reasoningText)).toBeDefined();
  });

  it("shows an error's original text instead of a friendly rewrite", () => {
    render(<ErrorBlockView block={errorBlock()} />);

    expect(screen.getByTestId("message-block-error")).toBeDefined();
    expect(screen.getByText("Engine refused the request")).toBeDefined();
    expect(screen.getByText("Type: rate_limit")).toBeDefined();
    expect(screen.getByText("HTTP 429")).toBeDefined();
  });

  it("renders an unknown block as a labelled placeholder that keeps the payload", () => {
    render(<UnknownBlockView block={unknownBlock()} />);

    const block = screen.getByTestId("message-block-unknown");
    expect(block.textContent).toContain("Unrecognised block type: hologram");
    expect(block.querySelector(".hz-message-unknown__payload")?.textContent).toContain(
      '"shape": "cube"',
    );
  });
});
