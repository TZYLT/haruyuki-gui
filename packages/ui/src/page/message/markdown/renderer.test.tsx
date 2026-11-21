// @vitest-environment jsdom
/**
 * What Markdown source becomes on the page.
 *
 * One case per construct the block contract promises to render, each asserting
 * the element a reader would point at rather than the exact serialised markup:
 * the tag names are a decision of this renderer, but "a heading is a heading, a
 * table is a table" is the promise a reader and the acceptance criteria share.
 *
 * The code cases are here rather than beside the code renderer because a fence in
 * prose is the same object as a split-out code block, and the thing worth pinning
 * is that both arrive at the same drawing.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { TextBlock } from "@haruyuki/protocol";

import { LocaleProvider } from "../../../i18n/index.js";
import { TextBlockView } from "../text.js";

import { MarkdownBlockView } from "./MarkdownBlock.js";
import { fenceLanguage, highlightCode } from "./highlight.js";

/**
 * Build a Markdown prose block.
 *
 * @param text the Markdown source
 * @returns the block
 */
function block(text: string): TextBlock {
  return {
    id: "block-markdown",
    messageId: "message-1",
    runId: null,
    role: "assistant",
    type: "text",
    text,
    flavor: "markdown",
    status: "complete",
  };
}

/**
 * Draw one source string.
 *
 * @param source the Markdown source
 * @returns the rendered container
 */
function draw(source: string): HTMLElement {
  return render(<MarkdownBlockView block={block(source)} />).container;
}

describe("Markdown rendering", () => {
  it("draws a heading as a heading that stays below the page title", () => {
    const container = draw("# Title\n\nBody");

    const heading = container.querySelector("h1, h2, h3");

    expect(heading).not.toBeNull();
    // A message is not a document: level one shifts down so no turn can take on
    // the size of the page's own title.
    expect(heading?.tagName).not.toBe("H1");
    expect(heading?.textContent).toBe("Title");
  });

  it("draws an unordered and an ordered list with one item per line", () => {
    const unordered = draw("- one\n- two\n");
    expect([...unordered.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "one",
      "two",
    ]);
    // A tight list item is a list item, not a paragraph inside one: a paragraph
    // there would put block margins between two consecutive bullets.
    expect(unordered.querySelectorAll("li > p")).toHaveLength(0);

    const ordered = draw("1. first\n2. second\n");
    expect(ordered.querySelector("ol")).not.toBeNull();
    expect([...ordered.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "first",
      "second",
    ]);
  });

  it("keeps a loose list item's paragraph, because the author asked for one", () => {
    const container = draw("- one\n\n- two\n");

    expect(container.querySelectorAll("li > p")).toHaveLength(2);
  });

  it("draws a table with its header row and body cells", () => {
    const container = draw("| a | b |\n| - | - |\n| 1 | 2 |\n");

    const table = container.querySelector("table");

    expect(table).not.toBeNull();
    expect([...(table?.querySelectorAll("th") ?? [])].map((cell) => cell.textContent)).toEqual([
      "a",
      "b",
    ]);
    expect([...(table?.querySelectorAll("td") ?? [])].map((cell) => cell.textContent)).toEqual([
      "1",
      "2",
    ]);
  });

  it("draws a blockquote as a quote containing its paragraph", () => {
    const container = draw("> quoted text\n");

    const quote = container.querySelector("blockquote");

    expect(quote).not.toBeNull();
    expect(quote?.querySelector("p")?.textContent).toBe("quoted text");
  });

  it("draws inline code as a code element and leaves the characters untouched", () => {
    const container = draw("Call `answer()` now");

    const code = container.querySelector("code");

    expect(code?.textContent).toBe("answer()");
    // Markdown's own escaping rule: a backslash before punctuation is not part of
    // the text, which is why this asserts the rendered characters and not the
    // source substring.
    expect(container.textContent).toContain("Call ");
  });

  it("draws a fenced block through the code renderer with its grammar applied", () => {
    const container = draw("```ts\nconst answer = 42;\n```\n");

    const figure = container.querySelector("figure.hz-message-code");
    const code = figure?.querySelector("pre code");

    expect(figure).not.toBeNull();
    expect(figure?.getAttribute("data-language")).toBe("ts");
    // Highlighting wraps tokens in spans, so the text is asserted rather than the
    // markup: the characters are the contract, the spans are the implementation.
    expect(code?.textContent).toBe("const answer = 42;");
    expect(code?.querySelector("span[class^='hljs-']")).not.toBeNull();
  });

  it("draws a fence whose language it does not know as plain monospace", () => {
    const container = draw("```not-a-language\nplain words\n```\n");

    const figure = container.querySelector("figure.hz-message-code");
    const code = figure?.querySelector("pre code");

    expect(figure?.getAttribute("data-language")).toBeNull();
    expect(code?.textContent).toBe("plain words");
    expect(code?.querySelector("span[class^='hljs-']")).toBeNull();
  });

  it("keeps the plain-text test id and role on the Markdown path", () => {
    const container = draw("**bold**");

    const turn = screen.getByTestId("message-block-text");

    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(turn.getAttribute("data-role")).toBe("assistant");
    expect(turn.textContent).toBe("bold");
  });

  it("draws an image as a labelled line of text instead of a picture", () => {
    // No remote image is loaded by this build, so the author's description is
    // what the reader gets. The address stands in when there is no description,
    // because it is at least something a reader can act on.
    const described = draw("![A diagram](https://example.test/a.png)\n");

    expect(described.querySelector("img")).toBeNull();
    expect(described.querySelector(".hz-message-md__image")?.textContent).toBe("Image: A diagram");

    const undescribed = draw("![](https://example.test/b.png)\n");

    expect(undescribed.querySelector("img")).toBeNull();
    expect(undescribed.querySelector(".hz-message-md__image")?.textContent).toBe(
      "Image: https://example.test/b.png",
    );
  });

  it("draws the image placeholder in the page's locale", () => {
    // The placeholder is user-facing copy, so it has to follow the provider like
    // every other string this layer draws. Rendering without a provider falls back
    // to English, which is the case above; this one pins the translated path so a
    // locale switch cannot leave one sentence in the other language.
    const { container } = render(
      <LocaleProvider locale="zh-CN">
        <MarkdownBlockView block={block("![架构图](https://example.test/c.png)\n")} />
      </LocaleProvider>,
    );

    expect(container.querySelector(".hz-message-md__image")?.textContent).toBe("图片：架构图");
  });

  it("interprets the same source for a markdown flavour and draws it literally otherwise", () => {
    // One source, two flavours, side by side: this is the one place that states
    // which flavour gets which rendering, so a reader does not have to infer the
    // routing from two files that each assert half of it.
    const source = "**bold** and `code`";

    const interpreted = render(<MarkdownBlockView block={block(source)} />).container;
    expect(interpreted.querySelector("strong")?.textContent).toBe("bold");
    expect(interpreted.querySelector("code")?.textContent).toBe("code");

    // A flavour this build has no renderer for keeps the literal path.
    const literal = render(
      <TextBlockView block={{ ...block(source), flavor: undefined } as unknown as TextBlock} />,
    ).container;
    expect(literal.textContent).toBe("**bold** and `code`");
    expect(literal.querySelector("strong")).toBeNull();
    expect(literal.querySelector("code")).toBeNull();
  });
});

describe("fence language selection", () => {
  it("takes the first word of the info string and ignores the rest", () => {
    expect(fenceLanguage("ts title=a.ts")).toBe("ts");
    expect(fenceLanguage("  python linenos  ")).toBe("python");
    expect(fenceLanguage("")).toBe("");
    expect(fenceLanguage("   ")).toBe("");
  });

  it("reports the grammar it applied, and nothing when it applied none", () => {
    expect(highlightCode("const a = 1;", "ts").language).toBe("ts");
    expect(highlightCode("x", "txt").language).toBeNull();
    expect(highlightCode("x", "").language).toBeNull();
  });

  it("still draws the author's characters when a grammar rejects them", () => {
    // A grammar may report an illegal token. The characters are the author's, so
    // they survive either way; only the colouring is dropped. TypeScript handed
    // to the Rust grammar is the case: `const` is not Rust, so the parse is
    // reported as illegal rather than silently accepted.
    const container = draw("```rust\nconst a = 1;\n```\n");
    const code = container.querySelector("figure.hz-message-code pre code");

    expect(code?.textContent).toBe("const a = 1;");
  });
});
