// @vitest-environment jsdom
/**
 * The tool call, branch by branch.
 *
 * The card has two axes to keep apart -- the execution state and the outcome --
 * so each `describe` below is one of the five drawings the rules name, and each
 * asserts the DOM facts that separate it from its neighbours: which treatment
 * attribute the root carries, whether a toggle exists at all, and whether the
 * body is in the document.
 *
 * What jsdom cannot answer is height. The one-line fold is a CSS property, so
 * these tests assert the *decision* (a terminal call renders its row and no
 * body; the folded variant is selected) and the stylesheet text asserts the
 * rules that make the row one line. A pixel reading needs a real browser and is
 * not claimed here.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { toolCallBlock } from "./test-fixtures.js";
import { ToolCallBlockView } from "./tool-call.js";
import { ALL_TOKEN_SLOTS } from "../../tokens/index.js";
import { TOOL_CSS, TOOL_STYLE_ELEMENT_ID, ensureToolStyles } from "./tool-styles.js";

/**
 * Read one rule's declarations out of a stylesheet.
 *
 * The sheet wraps its selector lists across lines, so the text is flattened
 * before matching: a rule is a rule whether the formatter put its two selector
 * halves on one line or two, and a test that depended on the line break would go
 * red on a reformat rather than on a behaviour change.
 *
 * @param css the stylesheet text
 * @param selector the rule's selector, matched exactly apart from whitespace
 * @returns the declarations between the rule's braces
 */
function ruleOf(css: string, selector: string): string {
  const flattened = css.replace(/\s+/g, " ");
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(flattened);

  if (match === null) throw new Error(`the stylesheet has no ${selector} rule`);

  return (match[1] ?? "").replace(/\s+/g, " ").trim();
}

/** The token names a stylesheet references. */
function referencedTokens(css: string): Set<string> {
  const names = new Set<string>();

  for (const match of css.matchAll(/var\(\s*(--ui-[A-Za-z0-9-]+)/g)) {
    const name = match[1];

    if (name !== undefined) names.add(name);
  }

  return names;
}

/** The root element the card draws for one block. */
function cardOf(container: HTMLElement): HTMLElement {
  const card = container.querySelector<HTMLElement>('[data-testid="message-block-tool_call"]');

  if (card === null) throw new Error("the card did not render");

  return card;
}

describe("a successful call", () => {
  it("folds: the row is drawn, the body is not, and nothing offers to hide it by default", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({ name: "ReadFile", result: "read 12 lines", status: "success" })}
      />,
    );
    const card = cardOf(container);

    expect(card.getAttribute("data-outcome")).toBe("ok");
    expect(card.getAttribute("data-collapsible")).toBe("true");
    expect(card.querySelector(".hz-tool-call__body")).toBeNull();

    const toggle = screen.getByRole("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    // The folded line is the name and a bounded summary of the arguments.
    expect(card.querySelector(".hz-tool-call__name")?.textContent).toBe("ReadFile");
    expect(card.querySelector(".hz-tool-call__summary")?.textContent).toBe('{"path":"src/a.ts"}');
  });

  it("still opens on request, showing the raw arguments and the result text", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({ name: "ReadFile", result: "read 12 lines", status: "success" })}
      />,
    );
    const card = cardOf(container);
    const toggle = screen.getByRole("button");

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(card.querySelector(".hz-tool-call__args")?.textContent).toContain('{"path":"src/a.ts"}');
    expect(card.querySelector(".hz-tool-call__output")?.textContent).toBe("read 12 lines");
  });

  it("says so when the block carried no arguments instead of drawing an empty row", () => {
    const { container } = render(
      <ToolCallBlockView block={toolCallBlock({ argumentsText: "", status: "success" })} />,
    );

    expect(cardOf(container).querySelector(".hz-tool-call__summary")?.textContent).toBe(
      "No arguments",
    );
  });
});

describe("a call that completed non-zero", () => {
  it("keeps the exit code and the first line after it, in the warning treatment", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({
          name: "Bash",
          result: "npm ERR! missing script: build\nExit code: 2",
          status: "error",
        })}
      />,
    );
    const card = cardOf(container);

    expect(card.getAttribute("data-outcome")).toBe("non-zero");
    expect(card.querySelector(".hz-tool-call__exit")?.textContent).toBe("Exit code 2");

    // The content line, not the `Exit code:` line that is already the code.
    expect(card.querySelector(".hz-tool-call__content")?.textContent).toBe(
      "npm ERR! missing script: build",
    );

    // Still folded: a non-zero exit is not an expansion reason.
    expect(card.querySelector(".hz-tool-call__body")).toBeNull();
    expect(card.getAttribute("data-collapsible")).toBe("true");
  });

  it("does not fold a non-zero call away silently: it opens on request", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({ name: "Bash", result: "boom\nExit code: 1", status: "error" })}
      />,
    );

    fireEvent.click(screen.getByRole("button"));

    expect(cardOf(container).querySelector(".hz-tool-call__output")?.textContent).toContain("boom");
  });
});

describe("a call whose content reported a problem", () => {
  it("warns with the tool's own sentence, path included, in the warning treatment", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({
          name: "EditFile",
          result: "string to replace not found in file: src/a.ts",
          status: "success",
        })}
      />,
    );
    const card = cardOf(container);

    expect(card.getAttribute("data-outcome")).toBe("content-error");
    // The payload's own line, not a verdict, and not a shortened one: the path is
    // the part of the sentence a reader acts on.
    expect(card.querySelector(".hz-tool-call__content")?.textContent).toBe(
      "string to replace not found in file: src/a.ts",
    );
    expect(card.querySelector(".hz-tool-call__body")).toBeNull();
    expect(card.getAttribute("data-collapsible")).toBe("true");
  });

  it("shows no exit code, because a write conflict states none", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({
          name: "EditFile",
          result: "string to replace not found in file: src/a.ts",
          status: "success",
        })}
      />,
    );

    expect(cardOf(container).querySelector(".hz-tool-call__exit")).toBeNull();
  });
});

describe("a real failure", () => {
  it("expands by itself and keeps the original error text", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({
          name: "Bash",
          result: "the engine rejected this command",
          status: "error",
        })}
      />,
    );
    const card = cardOf(container);

    expect(card.getAttribute("data-outcome")).toBe("failed");
    expect(card.querySelector(".hz-tool-call__body")).not.toBeNull();
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("true");

    expect(card.querySelector(".hz-tool-call__output")?.textContent).toBe(
      "the engine rejected this command",
    );
  });

  it("expands an interrupted call and keeps the interrupt sentence visible", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({ name: "Bash", result: "interrupted by user", status: "error" })}
      />,
    );
    const card = cardOf(container);

    expect(card.getAttribute("data-outcome")).toBe("failed");
    expect(card.querySelector(".hz-tool-call__output")?.textContent).toBe("interrupted by user");
    expect(card.querySelector(".hz-tool-call__content")?.textContent).toBe("interrupted by user");
  });

  it("expands a refused call rather than folding the refusal away", () => {
    const denied = "Bash is denied by permission rules";
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({ name: "Bash", result: denied, status: "error" })}
      />,
    );
    const card = cardOf(container);

    expect(card.getAttribute("data-outcome")).toBe("failed");
    expect(card.querySelector(".hz-tool-call__output")?.textContent).toBe(denied);
  });

  it("can still be folded by the reader after it opens", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({ name: "Bash", result: "boom", status: "error" })}
      />,
    );
    const card = cardOf(container);

    fireEvent.click(screen.getByRole("button"));

    expect(card.querySelector(".hz-tool-call__body")).toBeNull();
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("a pending call", () => {
  it("names the running state and lets the reader open it", () => {
    // A running call is the one case where the reader cannot see what is
    // happening: the row says "Running" and nothing else. A command that hangs
    // would leave them with a label and no way to learn what was asked for, so the
    // arguments -- which are on the block from the start -- are behind a toggle.
    const { container } = render(
      <ToolCallBlockView block={toolCallBlock({ name: "Bash", status: "running" })} />,
    );
    const card = cardOf(container);

    expect(card.getAttribute("data-state")).toBe("running");
    expect(card.getAttribute("data-collapsible")).toBe("true");
    expect(card.querySelector(".hz-tool-call__state")?.textContent).toBe("Running");

    const toggle = card.querySelector("button");

    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");

    // Folded by default: the row stays one line until the reader asks.
    expect(card.querySelector(".hz-tool-call__args")).toBeNull();
  });

  it("shows a running call's arguments when opened, and never a result", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({
          name: "Bash",
          status: "running",
          argumentsText: '{"command":"npm run build"}',
        })}
      />,
    );
    const card = cardOf(container);

    fireEvent.click(card.querySelector("button") as HTMLButtonElement);

    expect(card.querySelector(".hz-tool-call__args")?.textContent).toContain("npm run build");
    // There is no result yet, and the card must not draw an empty one as if there
    // were: a reader would read that as "the tool produced nothing".
    expect(card.querySelector(".hz-tool-call__output")).toBeNull();
  });

  it("still offers no toggle while waiting for an answer", () => {
    // The distinction the previous rule collapsed. A request that has produced
    // nothing has nothing to reveal, and its arguments are already drawn in the
    // approval bar above the composer.
    const { container } = render(
      <ToolCallBlockView block={toolCallBlock({ name: "Bash", status: "awaiting_approval" })} />,
    );
    const card = cardOf(container);

    expect(card.getAttribute("data-collapsible")).toBe("false");
    expect(card.querySelector("button")).toBeNull();
    expect(card.querySelector("[aria-expanded]")).toBeNull();
  });

  it("distinguishes waiting for approval from running, and still offers no toggle", () => {
    const { container } = render(
      <ToolCallBlockView block={toolCallBlock({ name: "Bash", status: "awaiting_approval" })} />,
    );
    const card = cardOf(container);

    expect(card.getAttribute("data-state")).toBe("awaiting_approval");
    expect(card.querySelector(".hz-tool-call__state")?.textContent).toBe("Waiting for approval");
    expect(card.querySelector("button")).toBeNull();
    expect(card.querySelector("[aria-expanded]")).toBeNull();
  });

  it("starts folded once it succeeds, instead of keeping the pending row's state", () => {
    const { container, rerender } = render(
      <ToolCallBlockView block={toolCallBlock({ name: "Bash", status: "running" })} />,
    );

    rerender(
      <ToolCallBlockView
        block={toolCallBlock({ name: "Bash", status: "success", result: "done" })}
      />,
    );

    const card = cardOf(container);
    expect(card.getAttribute("data-outcome")).toBe("ok");
    expect(card.querySelector(".hz-tool-call__body")).toBeNull();
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("the duration", () => {
  it("renders nothing when the wire carried none, rather than zero", () => {
    const { container } = render(
      <ToolCallBlockView
        block={toolCallBlock({ name: "Bash", result: "done", status: "success" })}
      />,
    );
    const card = cardOf(container);

    expect(card.querySelector(".hz-tool-call__duration")).toBeNull();
    // No fabricated measurement anywhere in the row: not "0 ms", not "ms".
    expect(card.textContent).not.toMatch(/\bms\b/);
    expect(card.textContent).not.toMatch(/\b0\s*ms/);
  });
});

describe("the stylesheet", () => {
  it("references only declared slots and never a var() fallback", () => {
    const known = new Set(ALL_TOKEN_SLOTS);

    for (const name of referencedTokens(TOOL_CSS)) {
      expect(known.has(name), name).toBe(true);
    }

    expect(TOOL_CSS).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);
  });

  it("names no raw colour; every colour goes through a token", () => {
    expect(TOOL_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/);
  });

  it("keeps the folded row on one line with the existing type and space steps", () => {
    const row = ruleOf(TOOL_CSS, ".hz-tool-call__toggle, .hz-tool-call__line");

    expect(row).toContain("white-space: nowrap");
    expect(row).toContain("font-size: var(--ui-font-size-2)");
    // One padding step, not a fixed height: the row's height is the type's, so a
    // host that changes the text size does not clip it. `line-height` is exempt --
    // it is the type's own metric, not a box measurement.
    expect(row).not.toMatch(/(?<!line-)height:/);
    expect(ruleOf(TOOL_CSS, ".hz-tool-call__summary, .hz-tool-call__content")).toContain(
      "text-overflow: ellipsis",
    );
    expect(ruleOf(TOOL_CSS, ".hz-tool-call__name")).toContain("text-overflow: ellipsis");
  });

  it("marks each treatment with a state selector rather than a second class", () => {
    expect(ruleOf(TOOL_CSS, '.hz-tool-call[data-outcome="failed"]')).toContain(
      "border-color: var(--ui-color-danger-1)",
    );

    const warning = ruleOf(
      TOOL_CSS,
      '.hz-tool-call[data-outcome="non-zero"], .hz-tool-call[data-outcome="content-error"]',
    );

    expect(warning).toContain("border-color: var(--ui-color-warning-1)");
    expect(warning).toContain("background-color: var(--ui-color-warning-2)");
  });

  it("leaves a keyboard user a visible focus ring on the only control", () => {
    const focus = ruleOf(TOOL_CSS, ".hz-tool-call__toggle:focus-visible");

    expect(focus).toContain("outline: 2px solid var(--ui-color-accent-1)");
    expect(focus).toContain("outline-offset");
  });

  it("injects one sheet behind a stable id, beside the tokens it depends on", () => {
    document.getElementById(TOOL_STYLE_ELEMENT_ID)?.remove();

    const first = ensureToolStyles(document);
    const second = ensureToolStyles(document);

    expect(first.id).toBe(TOOL_STYLE_ELEMENT_ID);
    expect(second).toBe(first);
    expect(document.querySelectorAll(`#${TOOL_STYLE_ELEMENT_ID}`)).toHaveLength(1);
    expect(first.textContent).toBe(TOOL_CSS);
    expect(document.querySelectorAll("style").length).toBeGreaterThan(0);
  });
});
