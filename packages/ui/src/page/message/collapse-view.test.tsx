// @vitest-environment jsdom
/**
 * The folded long answer, through the renderer that draws it.
 *
 * The rule itself is pinned in `collapse.test.ts`; these cases are about the
 * seam between that rule and the page. Three things can only fail here:
 *
 * - the stub is actually drawn, with a control that opens the rest of the text;
 * - the state is per pane, so one list's choice does not open another's answer;
 * - a block list rendered without a shared set -- the subagent transcript --
 *   draws every answer whole, exactly as it did before this control existed.
 *
 * The boundary cases are written against `COLLAPSE_LINE_THRESHOLD` rather than
 * a literal, because the module's own rule is "more than the threshold": an
 * answer of exactly that many lines is still drawn open, which is the half of
 * the rule a hard-coded number in a test would eventually stop checking.
 */

import type { Block, TextBlock } from "@haruyuki/protocol";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { COLLAPSE_LINE_THRESHOLD, withExpanded, type ExpandedMessageIds } from "./collapse.js";
import { MessageBlockList } from "./dispatcher.js";
import { textBlock } from "./test-fixtures.js";

/**
 * Build an answer of `lineCount` numbered lines.
 *
 * Numbered so a case can name one line that must and one that must not be in
 * the DOM; the labels are distinct strings rather than a bare number, so a
 * substring match cannot confuse "line 4" with "line 41".
 *
 * @param lineCount how many source lines to write
 * @returns the answer text
 */
function answerOfLines(lineCount: number): string {
  return Array.from({ length: lineCount }, (_, index) => `Answer line ${index + 1}`).join("\n");
}

/** The label of the first line a folded answer hides. */
const FIRST_HIDDEN_LINE = `Answer line ${COLLAPSE_LINE_THRESHOLD + 1}`;

/**
 * Build one prose block whose answer has `lineCount` lines.
 *
 * @param lineCount how many source lines the answer has
 * @param overrides fields to replace
 * @returns the text block
 */
function answerBlock(lineCount: number, overrides: Partial<TextBlock> = {}): TextBlock {
  return textBlock({ text: answerOfLines(lineCount), ...overrides });
}

/**
 * A block list with the expansion state a page instance owns.
 *
 * The page's own `useState` is what makes two panes independent; this harness is
 * that shape in miniature, so the renderer cases can drive it without mounting
 * the whole page.
 *
 * @param props the blocks to draw
 * @returns the list
 */
function Pane({ blocks }: { readonly blocks: readonly Block[] }): ReactElement {
  const [expanded, setExpanded] = useState<ExpandedMessageIds>(() => new Set());

  return (
    <MessageBlockList
      blocks={blocks}
      expandedMessageIds={expanded}
      onToggleExpanded={(messageId, next) => {
        setExpanded((current) => withExpanded(current, messageId, next));
      }}
    />
  );
}

/**
 * Read the one button in a subtree, failing rather than returning undefined.
 *
 * @param scope the container to search
 * @param name accessible-name pattern
 * @returns the button
 */
function button(scope: HTMLElement, name: string | RegExp): HTMLElement {
  return within(scope).getByRole("button", { name });
}

describe("the collapsed long answer", () => {
  it("folds the first line past the threshold and opens the rest from the toggle", () => {
    const total = COLLAPSE_LINE_THRESHOLD + 1;
    render(<Pane blocks={[answerBlock(total)]} />);

    const stub = screen.getByTestId("message-block-text");
    expect(stub.textContent).toContain(`Answer line ${COLLAPSE_LINE_THRESHOLD}`);
    expect(stub.textContent).not.toContain(FIRST_HIDDEN_LINE);

    const toggle = screen.getByRole("button", { name: /Show the rest/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // The count beside the verb reports the one hidden line, which is the whole
    // reason the control says anything more than "open".
    expect(toggle.textContent).toContain("1 line hidden");

    fireEvent.click(toggle);

    expect(screen.getByTestId("message-block-text").textContent).toContain(FIRST_HIDDEN_LINE);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
  });

  it("draws an answer of exactly the threshold whole, with no control", () => {
    const total = COLLAPSE_LINE_THRESHOLD;
    render(<Pane blocks={[answerBlock(total)]} />);

    expect(screen.getByTestId("message-block-text").textContent).toContain(
      `Answer line ${COLLAPSE_LINE_THRESHOLD}`,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps a second long answer folded when the first is opened", () => {
    const total = COLLAPSE_LINE_THRESHOLD + 1;
    const blocks = [
      answerBlock(total, { id: "block-first", messageId: "message-first" }),
      answerBlock(total, { id: "block-second", messageId: "message-second" }),
    ];

    render(<Pane blocks={blocks} />);

    const [firstToggle] = screen.getAllByRole("button", { name: /Show the rest/ });
    if (firstToggle === undefined) throw new Error("expected a stub per long answer");

    fireEvent.click(firstToggle);

    const bodies = screen.getAllByTestId("message-block-text");
    expect(bodies[0]?.textContent).toContain(FIRST_HIDDEN_LINE);
    expect(bodies[1]?.textContent).not.toContain(FIRST_HIDDEN_LINE);
    expect(screen.getAllByRole("button", { name: /Show the rest/ })).toHaveLength(1);
  });

  it("does not share expansion between two independently mounted lists", () => {
    const total = COLLAPSE_LINE_THRESHOLD + 1;
    const block = answerBlock(total);

    render(
      <>
        <div data-testid="pane-a">
          <Pane blocks={[block]} />
        </div>
        <div data-testid="pane-b">
          <Pane blocks={[block]} />
        </div>
      </>,
    );

    const paneA = screen.getByTestId("pane-a");
    const paneB = screen.getByTestId("pane-b");

    fireEvent.click(button(paneA, /Show the rest/));

    expect(button(paneA, "Show less")).toBeDefined();
    expect(button(paneB, /Show the rest/)).toBeDefined();
    expect(within(paneB).getByTestId("message-block-text").textContent).not.toContain(
      FIRST_HIDDEN_LINE,
    );
  });

  it("keeps an opened answer open when more of it streams in", () => {
    const first = COLLAPSE_LINE_THRESHOLD + 1;
    const grown = COLLAPSE_LINE_THRESHOLD + 5;
    const { rerender } = render(<Pane blocks={[answerBlock(first)]} />);

    fireEvent.click(screen.getByRole("button", { name: /Show the rest/ }));
    rerender(<Pane blocks={[answerBlock(grown)]} />);

    // The reader took control of this message; the next frame arriving must not
    // fold it back under them.
    expect(screen.getByTestId("message-block-text").textContent).toContain(`Answer line ${grown}`);
    expect(screen.queryByRole("button", { name: /Show the rest/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Show less" })).toBeDefined();
  });

  it("draws a long answer whole when the list has no shared expansion state", () => {
    // The subagent transcript composes its own list and passes neither prop. It
    // must keep drawing what it drew before the control existed: the answer in
    // full, with nothing folded and no button added to its DOM.
    const total = COLLAPSE_LINE_THRESHOLD + 1;
    render(<MessageBlockList blocks={[answerBlock(total)]} />);

    expect(screen.getByTestId("message-block-text").textContent).toContain(FIRST_HIDDEN_LINE);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders the collapsed preview as Markdown for markdown blocks, including unclosed fences", () => {
    const padding = Array.from({ length: COLLAPSE_LINE_THRESHOLD - 4 }, (_, i) => `Line ${i + 1}`);
    const content = [
      "## Summary heading",
      "",
      "Here is **bold** text and an unclosed fence:",
      "```ts",
      ...padding,
      "const hiddenLine = 42;",
      "```",
    ].join("\n");

    render(<Pane blocks={[textBlock({ text: content, flavor: "markdown" })]} />);

    const stub = screen.getByTestId("message-block-text");
    expect(stub.querySelector("h2")?.textContent).toBe("Summary heading");
    expect(stub.querySelector("strong")?.textContent).toBe("bold");
    expect(stub.querySelector("pre code")).not.toBeNull();
    expect(stub.textContent).not.toContain("hiddenLine");
  });

  it("keeps non-markdown collapsed previews as literal prose", () => {
    const padding = Array.from({ length: COLLAPSE_LINE_THRESHOLD }, (_, i) => `Line ${i + 1}`);
    const content = ["## Not a heading", ...padding].join("\n");

    render(
      <Pane
        blocks={[
          textBlock({
            text: content,
            flavor: "plain" as unknown as TextBlock["flavor"],
          }),
        ]}
      />,
    );

    const stub = screen.getByTestId("message-block-text");
    expect(stub.querySelector("h2")).toBeNull();
    expect(stub.textContent).toContain("## Not a heading");
  });
});
