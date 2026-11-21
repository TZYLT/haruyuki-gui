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

import type { CodeBlock, TextBlock } from "@haruyuki/protocol";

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

  it("draws a block whose flavour is not markdown as literal text", () => {
    // `flavor` is fixed to "markdown" by the protocol, so no block the engine
    // produces reaches this path today. The case is about the layer below that:
    // a thin block may omit the field, and an engine newer than this build may
    // name a flavour this build has no renderer for. Drawing the characters as
    // written is the degradation that stays truthful -- nothing is invented from
    // text nobody claimed was Markdown.
    const block = { ...textBlock({ text: "**not bold** and `not code`" }), flavor: undefined };
    const { container } = render(<TextBlockView block={block as unknown as TextBlock} />);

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

  it("records whether the source fence was closed, without guessing when it is absent", () => {
    // `closed` describes the source, not the drawing: an unterminated fence is
    // still a complete block once the message is complete. It is surfaced as an
    // attribute rather than as a visual warning, because the parser already
    // decided what the block means and this layer is not the place to overrule it.
    const { container } = render(<CodeBlockView block={codeBlock()} />);
    expect(container.querySelector("figure")?.getAttribute("data-closed")).toBe("true");

    const open = render(<CodeBlockView block={codeBlock({ closed: false })} />).container;
    expect(open.querySelector("figure")?.getAttribute("data-closed")).toBe("false");

    // A thin block omits the field. Reporting it as either value would claim the
    // source was bounded or unbounded when this layer simply does not know.
    const thin = render(
      <CodeBlockView block={{ ...codeBlock(), closed: undefined } as unknown as CodeBlock} />,
    ).container;
    expect(thin.querySelector("figure")?.hasAttribute("data-closed")).toBe(false);
  });

  it("applies the grammar the fence named and leaves an unknown one plain", () => {
    const known = render(<CodeBlockView block={codeBlock({ info: "ts" })} />).container;
    expect(known.querySelector("figure")?.getAttribute("data-language")).toBe("ts");
    expect(known.querySelector("pre code span[class^='hljs-']")).not.toBeNull();

    const unknown = render(
      <CodeBlockView block={codeBlock({ info: "definitely-not-a-language" })} />,
    ).container;
    expect(unknown.querySelector("figure")?.hasAttribute("data-language")).toBe(false);
    expect(unknown.querySelector("pre code span[class^='hljs-']")).toBeNull();
    expect(unknown.querySelector("pre code")?.textContent).toBe(
      "const answer = 42;\nconsole.log(answer);",
    );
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
