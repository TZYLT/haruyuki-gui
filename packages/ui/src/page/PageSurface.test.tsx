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
import { render, screen } from "@testing-library/react";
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
        <p>Body</p>
      </PageSurface>,
    );

    const pageBody = surfaceOf(container).querySelector<HTMLElement>(".hz-surface__body");

    expect(surfaceOf(container).getAttribute("data-scroll")).toBe("page");
    // Page mode hands scrolling to the page, so it must not carry the surface's
    // scroll class -- two scroll containers on one screen is the failure.
    expect(pageBody?.classList.contains("hz-surface__body--scroll")).toBe(false);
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

    // One scroll axis for the whole surface: the only overflow declaration is
    // the surface-mode body modifier. Page mode must not gain one here.
    expect(css.match(/\boverflow(?:-[xy])?:/g) ?? []).toHaveLength(1);
    expect(css).toMatch(/\.hz-surface__body--scroll\s*\{[^}]*overflow-y:\s*auto/);

    // A focus ring the surface suppressed would make every toolbar control
    // unreachable in practice; the sheet has no outline rule at all.
    expect(css).not.toMatch(/outline\s*:\s*(?:none|0)\b/);
  });

  it("keeps toolbar controls in the tab order and does not make the surface a tab stop", () => {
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
        <p>Body</p>
      </PageSurface>,
    );
    const toolbar = surfaceOf(container).querySelector<HTMLElement>(".hz-surface__toolbar");
    const buttons = Array.from(toolbar?.querySelectorAll("button") ?? []);
    const refresh = screen.getByRole("button", { name: "Refresh" });

    expect(buttons.map((button) => button.textContent)).toEqual(["Refresh", "Filter"]);
    expect(refresh.tagName).toBe("BUTTON");
    expect(refresh.tabIndex).toBe(0);

    refresh.focus();
    expect(document.activeElement).toBe(refresh);

    // A container that takes focus itself would insert a stop with no action and
    // would sit between the page and its toolbar.
    expect(surfaceOf(container).hasAttribute("tabindex")).toBe(false);
  });
});
