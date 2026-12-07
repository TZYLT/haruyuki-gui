// @vitest-environment jsdom
/**
 * Formulas in Markdown prose.
 *
 * The cases fall into three groups, and each group pins one promise.
 *
 * The rendering cases assert on the parts a reader or a screen reader can use:
 * a KaTeX tree exists, its MathML half is in the MathML namespace, and display
 * math sits on its own block. They deliberately do not assert serialised markup;
 * the element names are this renderer's decision, and the contract is "a formula
 * is typeset and stated", not "the HTML string looks like this".
 *
 * The literal cases assert the degradation: prices, escaped dollars, code spans
 * and malformed or over-long formulas all stay the author's own characters. That
 * is the failure contract of `math.ts`, and it is the one a reader notices when
 * it is wrong -- a price list silently becoming mathematics is worse than a
 * formula that did not typeset.
 *
 * The switch and cache cases cover the two things a caller can rely on: turning
 * formulas off is a parser choice rather than a per-token decision, and the same
 * source in the same mode returns the same element object.
 */

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { TextBlock } from "@haruyuki/protocol";

import { RenderMathProvider } from "../../render-math.js";

import { MarkdownBlockView } from "./MarkdownBlock.js";
import { MATH_STYLE_ELEMENT_ID, ensureMathStyles, mathFigure } from "./math.js";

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

/**
 * Draw one source string under a stated render-math preference.
 *
 * @param source the Markdown source
 * @param renderMath whether the page wants formulas typeset
 * @returns the rendered container
 */
function drawWithPreference(source: string, renderMath: boolean): HTMLElement {
  return render(
    <RenderMathProvider
      value={{ render: renderMath, known: true, failure: null, onChange: () => undefined }}
    >
      <MarkdownBlockView block={block(source)} />
    </RenderMathProvider>,
  ).container;
}

describe("math rendering", () => {
  it("typesets an inline formula with MathML beside the glyphs", () => {
    const container = draw("The value $x^2$ is a square.");

    const katex = container.querySelector(".katex");
    const mathml = container.querySelector(".katex-mathml math");

    expect(katex).not.toBeNull();
    expect(mathml).not.toBeNull();
    // The MathML half is only useful if it is really MathML: an HTML element
    // named `math` would look right in a selector and mean nothing to a reader.
    expect(mathml?.namespaceURI).toBe("http://www.w3.org/1998/Math/MathML");
    expect(mathml?.querySelector("msup")).not.toBeNull();
    expect(container.textContent).toContain("The value ");
    expect(container.textContent).toContain(" is a square.");
  });

  it("typesets a formula on its own lines as a display block", () => {
    const container = draw("$$\n\\sum_{i=1}^{n} i\n$$\n");

    const figure = container.querySelector(".hz-message-md__math--block");

    expect(figure).not.toBeNull();
    // A display formula is its own block, not a paragraph containing a block.
    expect(figure?.tagName).toBe("DIV");
    expect(figure?.querySelector(".katex-display")).not.toBeNull();
  });

  it("accepts a one-line display formula", () => {
    const container = draw("$$x^2$$\n");

    expect(container.querySelector(".hz-message-md__math--block")).not.toBeNull();
    expect(container.querySelector(".katex-display")).not.toBeNull();
  });

  it("leaves a pair of prices as prose", () => {
    const container = draw("$5 and $10");

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.querySelector(".hz-message-md__math")).toBeNull();
    expect(container.textContent).toBe("$5 and $10");
  });

  it("keeps an escaped dollar literal and drops the backslash", () => {
    const container = draw("Costs \\$x");

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toBe("Costs $x");
  });

  it("does not parse formulas inside a code span or a fence", () => {
    const container = draw("Use `$x$` here.\n\n```\n$y$\n```\n");

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe("$x$");
    expect(container.querySelector("pre")?.textContent?.trim()).toBe("$y$");
  });

  it("leaves an unclosed display delimiter as text", () => {
    const container = draw("$$\nx^2\n");

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain("$$");
    expect(container.textContent).toContain("x^2");
  });

  it("falls back to the source when the TeX is malformed", () => {
    const container = draw("$\\frac{1}{$");

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain("\\frac");
    expect(container.querySelector(".hz-message-md__math--error")).not.toBeNull();
  });

  it("falls back to the source when the formula is over the length cap", () => {
    const long = "x".repeat(2001);
    const container = draw(`$${long}$`);

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain("x".repeat(50));
  });

  it("draws a glyph whose geometry lives in KaTeX's private path table", () => {
    // `\sqrt` is drawn with SVG path data that has no public accessor. The one
    // DOM-dependent branch of the walk materialises that node, reads its `d`
    // attribute and throws the element away.
    const container = draw("$\\sqrt{x}$");

    const path = container.querySelector("svg path");

    expect(path).not.toBeNull();
    expect((path?.getAttribute("d") ?? "").length).toBeGreaterThan(0);
  });

  it("never turns a formula's href into a link", () => {
    const container = draw("$\\href{javascript:alert(1)}{x}$");

    expect(container.querySelector("a")).toBeNull();

    for (const element of container.querySelectorAll("[href]")) {
      expect(element.getAttribute("href") ?? "").not.toMatch(/^javascript:/i);
    }
  });

  it("renders the same formula as the same element object", () => {
    const first = mathFigure("a_{cached}", false);
    const second = mathFigure("a_{cached}", false);

    expect(first).not.toBeNull();
    expect(second).toBe(first);
  });

  it("keeps two different formulas apart, and the two modes apart", () => {
    const inline = mathFigure("b_{one}", false);
    const other = mathFigure("b_{two}", false);
    const display = mathFigure("b_{one}", true);

    expect(inline).not.toBeNull();
    expect(other).not.toBeNull();
    expect(inline).not.toBe(other);
    expect(display).not.toBe(inline);
  });

  it("draws the source when the page turns formulas off", () => {
    const container = drawWithPreference("The value $x^2$ is a square.", false);

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.querySelector(".hz-message-md__math")).toBeNull();
    expect(container.textContent).toContain("$x^2$");
  });

  it("typesets when the page turns formulas on", () => {
    const container = drawWithPreference("The value $x^2$ is a square.", true);

    expect(container.querySelector(".katex")).not.toBeNull();
  });
});

describe("math stylesheet installation", () => {
  it("installs the formula stylesheet once, however often it is asked", () => {
    document.getElementById(MATH_STYLE_ELEMENT_ID)?.remove();

    const first = ensureMathStyles();
    const second = ensureMathStyles();

    expect(first.id).toBe(MATH_STYLE_ELEMENT_ID);
    expect(second).toBe(first);
    expect(document.querySelectorAll(`#${MATH_STYLE_ELEMENT_ID}`)).toHaveLength(1);
  });
});
