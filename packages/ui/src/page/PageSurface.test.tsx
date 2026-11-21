/**
 * PageSurface tests.
 *
 * The behaviours worth locking are the ones a screenshot cannot show: the slot
 * order, the title row disappearing from the accessibility tree when the host
 * already names the page, one scroll policy per mode, and the footer staying a
 * normal flow item after the body. The stylesheet assertions are a smoke check
 * that a token has no fallback and that every class the sheet names is a class
 * the component actually renders.
 */

// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ALL_TOKEN_SLOTS } from "../tokens/index.js";

import { PageSurface } from "./PageSurface.js";
import { ensureSurfaceStyles, SURFACE_CSS, SURFACE_STYLE_ELEMENT_ID } from "./surface-styles.js";

/** The classes the stylesheet is allowed to name. */
const RENDERED_CLASSES = new Set([
  "hz-surface",
  "hz-surface__title",
  "hz-surface__toolbar",
  "hz-surface__body",
  "hz-surface__body--scroll",
  "hz-surface__footer",
]);

/**
 * Read the surface root out of a render result.
 *
 * @param container the render container
 * @returns the surface element
 */
function surfaceOf(container: HTMLElement): HTMLElement {
  const surface = container.querySelector<HTMLElement>(".hz-surface");

  if (surface === null) throw new Error("the surface root is missing");

  return surface;
}

/**
 * Read the injected surface style element, installing it if needed.
 *
 * @returns the style element
 */
function styleElement(): HTMLStyleElement {
  ensureSurfaceStyles(document);

  const style = document.getElementById(SURFACE_STYLE_ELEMENT_ID);

  if (!(style instanceof HTMLStyleElement)) throw new Error("the surface style element is missing");

  return style;
}

/**
 * Read one rule's declarations out of a stylesheet.
 *
 * jsdom applies no CSS, so the sheet is asserted as the text it emits. The
 * whitespace is collapsed so a reformat does not rewrite the expectation.
 *
 * @param css the stylesheet text
 * @param selector the rule's selector, matched exactly
 * @returns the declarations between the rule's braces
 */
function ruleOf(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);

  if (match === null) throw new Error(`the stylesheet has no ${selector} rule`);

  return (match[1] ?? "").replace(/\s+/g, " ").trim();
}

/**
 * The controls a keyboard can reach through, in document order.
 *
 * @param root the subtree to read
 * @returns its focusable controls
 */
function focusablesIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]"));
}

/**
 * The name an assertion can use for a control.
 *
 * @param element a focusable control
 * @returns its accessible label when it has one, otherwise its text
 */
function labelOf(element: HTMLElement): string {
  return element.getAttribute("aria-label") ?? element.textContent ?? "";
}

describe("PageSurface", () => {
  it("renders the body alone when no optional slot is passed", () => {
    const { container } = render(
      <PageSurface scroll="surface">
        <p>Body</p>
      </PageSurface>,
    );
    const surface = surfaceOf(container);

    expect(screen.getByText("Body")).toBeDefined();
    expect(surface.querySelector(".hz-surface__title")).toBeNull();
    expect(surface.querySelector(".hz-surface__toolbar")).toBeNull();
    expect(surface.querySelector(".hz-surface__footer")).toBeNull();
    expect(surface.children).toHaveLength(1);
  });

  it("renders title, toolbar, body and footer in that order", () => {
    const { container } = render(
      <PageSurface
        title="Conversation"
        toolbar={<button type="button">New</button>}
        footer={<p>Composer</p>}
        scroll="surface"
      >
        <p>Body</p>
      </PageSurface>,
    );
    const order = Array.from(surfaceOf(container).children).map((child) => child.className);

    expect(order).toEqual([
      "hz-surface__title",
      "hz-surface__toolbar",
      "hz-surface__body hz-surface__body--scroll",
      "hz-surface__footer",
    ]);
  });

  it("omits the title row entirely when title is undefined", () => {
    const { container } = render(
      <PageSurface toolbar={<button type="button">New</button>} scroll="surface">
        <p>Body</p>
      </PageSurface>,
    );
    const surface = surfaceOf(container);

    expect(surface.querySelector(".hz-surface__title")).toBeNull();
    // The first row is the toolbar, not an empty header the host cannot see.
    expect(surface.children[0]?.className).toBe("hz-surface__toolbar");
  });

  it("distinguishes the two scroll policies in the markup", () => {
    const { container, rerender } = render(
      <PageSurface scroll="surface">
        <p>Body</p>
      </PageSurface>,
    );
    const surface = surfaceOf(container);
    const body = surface.querySelector<HTMLElement>(".hz-surface__body");

    expect(surface.getAttribute("data-scroll")).toBe("surface");
    expect(body?.classList.contains("hz-surface__body--scroll")).toBe(true);

    rerender(
      <PageSurface scroll="page">
        <div data-testid="scroller" style={{ height: "100%", overflowY: "auto" }}>
          <p>Body</p>
        </div>
      </PageSurface>,
    );

    const pageBody = surfaceOf(container).querySelector<HTMLElement>(".hz-surface__body");
    const scroller = screen.getByTestId("scroller");

    expect(surfaceOf(container).getAttribute("data-scroll")).toBe("page");
    // Page mode hands scrolling to the page, so it must not carry the surface's
    // scroll class -- two scroll containers on one screen is the failure.
    expect(pageBody?.classList.contains("hz-surface__body--scroll")).toBe(false);

    // jsdom computes inline styles even though it applies no stylesheet, so the
    // page's own scroller is observable here. The body the surface renders has
    // no overflow from any class or inline style of its own.
    expect(getComputedStyle(scroller).overflowY).toBe("auto");
    expect(getComputedStyle(pageBody as HTMLElement).overflowY).not.toMatch(/auto|scroll/);
  });

  it("keeps the footer after the body in the DOM", () => {
    const { container } = render(
      <PageSurface footer={<p>Composer</p>} scroll="surface">
        <p>Body</p>
      </PageSurface>,
    );
    const surface = surfaceOf(container);
    const bodyIndex = Array.from(surface.children).findIndex((child) =>
      child.classList.contains("hz-surface__body"),
    );
    const footerIndex = Array.from(surface.children).findIndex((child) =>
      child.classList.contains("hz-surface__footer"),
    );

    expect(bodyIndex).toBeGreaterThanOrEqual(0);
    expect(footerIndex).toBeGreaterThan(bodyIndex);
  });

  it("emits one stylesheet with no token fallback and no unknown class", () => {
    const first = styleElement();
    const second = ensureSurfaceStyles(document);

    expect(second).toBe(first);
    expect(first.textContent).toBe(SURFACE_CSS);

    const css = first.textContent ?? "";

    expect(css).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);

    // Every token the sheet reads must be a declared slot; an invented name
    // resolves to nothing and silently drops the declaration.
    for (const match of css.matchAll(/var\(\s*(--ui-[A-Za-z0-9-]+)/g)) {
      expect(ALL_TOKEN_SLOTS).toContain(match[1]);
    }

    for (const match of css.matchAll(/\.(hz-surface[A-Za-z0-9_-]*)/g)) {
      expect(RENDERED_CLASSES.has(match[1] ?? "")).toBe(true);
    }

    // The surface is a flex column, so it needs a bounded parent: a
    // content-sized root would let the body push the footer out of the panel.
    // The body's `min-height: 0` is what lets the flex item shrink below its
    // content, which is the difference between scrolling and stretching.
    expect(ruleOf(css, ".hz-surface")).toContain("height: 100%");
    expect(ruleOf(css, ".hz-surface")).toContain("min-height: 0");
    expect(ruleOf(css, ".hz-surface")).not.toMatch(/\boverflow/);
    expect(ruleOf(css, ".hz-surface__body")).toContain("min-height: 0");
    expect(ruleOf(css, ".hz-surface__body")).not.toMatch(/\boverflow/);
    expect(ruleOf(css, ".hz-surface__body--scroll")).toMatch(/overflow-y:\s*auto/);

    // One scroll axis for the whole surface: the only overflow declaration is
    // the surface-mode body modifier. Page mode must not gain one here.
    expect(css.match(/\boverflow(?:-[xy])?:/g) ?? []).toHaveLength(1);
    expect(css).toMatch(/\.hz-surface__body--scroll\s*\{[^}]*overflow-y:\s*auto/);

    // A focus ring the surface suppressed would make every toolbar control
    // unreachable in practice; the sheet has no outline rule at all.
    expect(css).not.toMatch(/outline\s*:\s*(?:none|0)\b/);
  });

  it("keeps page controls in the tab order and does not make the surface a tab stop", () => {
    const { container } = render(
      <PageSurface
        toolbar={
          <>
            <button type="button">Refresh</button>
            <button type="button">Filter</button>
          </>
        }
        scroll="surface"
      >
        <input aria-label="Query" />
      </PageSurface>,
    );
    const surface = surfaceOf(container);
    const toolbar = surface.querySelector<HTMLElement>(".hz-surface__toolbar");
    const body = surface.querySelector<HTMLElement>(".hz-surface__body");
    const buttons = Array.from(toolbar?.querySelectorAll("button") ?? []);
    const refresh = screen.getByRole("button", { name: "Refresh" });

    expect(buttons.map((button) => button.textContent)).toEqual(["Refresh", "Filter"]);

    // Document order, not a guessed order: the toolbar is drawn before the
    // body, so its controls come first and the page's own follow.
    expect(focusablesIn(surface).map(labelOf)).toEqual(["Refresh", "Filter", "Query"]);

    for (const control of focusablesIn(surface)) {
      control.focus();
      expect(document.activeElement).toBe(control);
    }

    expect(refresh.tagName).toBe("BUTTON");
    expect(refresh.tabIndex).toBe(0);

    // A container that takes focus itself would insert a stop with no action and
    // would sit between the page and its toolbar.
    expect(surface.hasAttribute("tabindex")).toBe(false);
    expect(toolbar?.hasAttribute("tabindex")).toBe(false);
    expect(body?.hasAttribute("tabindex")).toBe(false);
  });

  it("keeps focus in a page-mode body across a re-render", () => {
    let focused = 0;
    let blurred = 0;
    const field = () => (
      <input
        aria-label="Query"
        defaultValue="needle"
        onFocus={() => {
          focused += 1;
        }}
        onBlur={() => {
          blurred += 1;
        }}
      />
    );

    const { container, rerender } = render(
      <PageSurface scroll="page" toolbar={<button type="button">Refresh</button>}>
        {field()}
      </PageSurface>,
    );
    const control = screen.getByRole("textbox", { name: "Query" });

    control.focus();

    expect(document.activeElement).toBe(control);
    expect(focused).toBe(1);

    // Page mode keeps the DOM the page built: the surface contributes no scroll
    // class and no focus handling, so focus survives only because the node is
    // the same one. A remount would drop the caret of a page that scrolls its
    // own content and would make the keyboard path look like it works while
    // losing the position the user had.
    rerender(
      <PageSurface scroll="page" toolbar={<button type="button">Refresh again</button>}>
        {field()}
      </PageSurface>,
    );

    expect(screen.getByRole("button", { name: "Refresh again" })).toBeDefined();
    expect(surfaceOf(container).getAttribute("data-scroll")).toBe("page");
    expect(surfaceOf(container).querySelector(".hz-surface__body--scroll")).toBeNull();
    expect(document.activeElement).toBe(control);
    expect(focused).toBe(1);
    expect(blurred).toBe(0);

    fireEvent.keyDown(control, { key: "a" });
    expect(document.activeElement).toBe(control);
  });
});
