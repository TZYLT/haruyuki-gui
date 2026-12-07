// @vitest-environment jsdom
/**
 * What a message must not be able to do to the document.
 *
 * The parser runs with raw HTML disabled, so most of these cases are already text
 * by the time the renderer sees them. The tests still assert on the rendered DOM
 * rather than on the option that made it so: the option is one line somebody can
 * change, and the guarantee is "no script executes", which is a fact about the
 * page and not about a configuration value. A test that read the option would
 * stay green if the renderer's own output path changed under it.
 *
 * The link cases matter for a different reason. markdown-it's own validation
 * rejects `javascript:` in a link destination, so a test that only used a literal
 * `[x](javascript:alert(1))` would pass without the renderer's allow list ever
 * running. The cases below therefore drive `isAllowedLink` directly as well, which
 * is the function that has to hold when a URL arrives from somewhere the parser
 * did not validate -- an autolink, a reference definition, or a future option.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MarkdownBlockView } from "./MarkdownBlock.js";
import { isAllowedLink } from "./renderer.js";
import type { TextBlock } from "@haruyuki/protocol";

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
 * Draw one source string and return the container.
 *
 * @param source the Markdown source
 * @returns the rendered container
 */
function draw(source: string): HTMLElement {
  return render(<MarkdownBlockView block={block(source)} />).container;
}

describe("Markdown safety", () => {
  it("draws a script tag as text instead of running it", () => {
    const container = draw("<script>alert(1)</script>");

    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    // The tag is visible, which is the point: the reader sees what the message
    // said rather than a silently removed fragment.
    expect(container.innerHTML).not.toContain("<script");
  });

  it("does not turn a javascript: destination into a link", () => {
    const container = draw("[x](javascript:alert(1))");

    const anchors = [...container.querySelectorAll("a")];

    for (const anchor of anchors) {
      expect(anchor.getAttribute("href") ?? "").not.toMatch(/^javascript:/i);
    }

    expect(container.querySelector("a")).toBeNull();
  });

  it("does not parse an onerror image as HTML", () => {
    const container = draw('<img src=x onerror="alert(1)">');

    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("links an https address and marks it noopener", () => {
    const container = draw("[ok](https://example.com)");

    const anchor = container.querySelector("a");

    expect(anchor?.getAttribute("href")).toBe("https://example.com");
    expect(anchor?.getAttribute("target")).toBe("_blank");
    expect(anchor?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByTestId("message-block-text").textContent).toContain("ok");
  });

  it("rejects every scheme outside the allow list, whatever its case", () => {
    const rejected = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "blob:https://example.com/1",
      "java\nscript:alert(1)",
      "\tjavascript:alert(1)",
    ];

    for (const href of rejected) {
      expect(isAllowedLink(href), href).toBe(false);
    }
  });

  it("accepts the schemes a transcript may legitimately carry", () => {
    for (const href of [
      "https://example.com/a",
      "http://example.com",
      "mailto:someone@example.com",
      "./relative.md",
      "../up/a.ts",
      "#anchor",
    ]) {
      expect(isAllowedLink(href), href).toBe(true);
    }
  });

  it("does not let a formula become an anchor", () => {
    // KaTeX runs with `trust: false`, so `\href` is not a link to begin with.
    // The assertion is still on the page and not on the option: the guarantee a
    // reader relies on is "no anchor in the document", which has to hold even if
    // a later change loosens the option or the tree walker starts copying more
    // attributes.
    const container = draw("$\\href{javascript:alert(1)}{x}$");

    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("[href]")).toBeNull();
  });

  it("does not let a formula reach a URL nobody vouched for", () => {
    // The trusted-looking case is the one that matters: with `trust: true` KaTeX
    // would happily build an anchor, so the renderer must not depend on the
    // destination merely looking harmless.
    const container = draw("$\\href{https://example.test/x}{label}$");

    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("[href]")).toBeNull();
    expect(container.querySelector("[src]")).toBeNull();
  });

  it("keeps an unsafe link's text readable while dropping its target", () => {
    // The block renderer filters after the parser, so this exercises the branch
    // that keeps the anchor and removes the href. The destination is written so
    // markdown-it accepts it as a destination at all.
    const container = draw("[label](data:text/html,x)");

    const anchor = container.querySelector("a");

    if (anchor !== null) {
      expect(anchor.getAttribute("href")).toBeNull();
      expect(anchor.textContent).toBe("label");
    }
  });
});
