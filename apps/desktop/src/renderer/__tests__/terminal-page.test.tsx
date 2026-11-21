// @vitest-environment jsdom
/**
 * The terminal page inside the page surface.
 *
 * The terminal is the page that most obviously owns its own scrolling: it is a
 * fixed character grid that fits itself and scrolls its own buffer. What this
 * file pins is the seam that migration could break -- the page asks the surface
 * for `scroll="page"` (so the surface does not wrap the grid in a second
 * scroller), and the section around the panel still has a bounded height for the
 * terminal to measure itself against.
 *
 * The panel itself is stubbed. Its own tests already cover mounting xterm and the
 * keyboard path, and a second copy here would both duplicate that suite and need
 * a real xterm stylesheet, which this package cannot read under vitest. What is
 * under test is the page's shell, not the terminal.
 *
 * Each case imports the page module fresh so the module-scope wiring it uses is
 * back to "no shell has wired this yet"; the provider comes from the same fresh
 * import generation so React sees one context object, not two.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { PageProps } from "@haruyuki/ui";

vi.mock("@haruyuki/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@haruyuki/ui")>();

  return {
    ...actual,
    TerminalPanel: () => <div data-testid="terminal-panel" />,
  };
});

/** The props a page instance receives; the wired case overrides only the id. */
const PAGE_PROPS: PageProps = {
  instanceId: "terminal-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/**
 * The page source, as text.
 *
 * Read through `?raw` rather than a Node builtin: the renderer's import rules
 * forbid `node:fs`, and a raw import reads the same file the bundler ships.
 */
const PAGE_SOURCE: string = (
  import.meta as ImportMeta & {
    glob: (
      pattern: string[],
      options: { query: string; import: string; eager: true },
    ) => Record<string, string>;
  }
).glob(["../terminal-page.tsx"], { query: "?raw", import: "default", eager: true })[
  "../terminal-page.tsx"
] ?? "";

/**
 * Import the page and the provider from one fresh module generation.
 *
 * Resetting the registry also clears the page's module-scope wiring, which is
 * how each case starts from the unwired state rather than inheriting the
 * previous case's transport.
 *
 * @returns the UI module and the terminal page module
 */
async function loadFresh(): Promise<{
  ui: typeof import("@haruyuki/ui");
  page: typeof import("../terminal-page.js");
}> {
  vi.resetModules();

  const ui = await import("@haruyuki/ui");
  const page = await import("../terminal-page.js");

  return { ui, page };
}

/**
 * Render the page definition under a locale provider.
 *
 * @param ui the provider module from the same generation as the page
 * @param page the terminal page module
 * @returns the render result
 */
function renderTerminal(
  ui: typeof import("@haruyuki/ui"),
  page: typeof import("../terminal-page.js"),
) {
  const Component = page.terminalPage.component;

  return render(
    <ui.LocaleProvider locale="en">
      <Component {...PAGE_PROPS} />
    </ui.LocaleProvider>,
  );
}

/**
 * Read the surface body out of a render result.
 *
 * @param container the render container
 * @returns the body element
 */
function bodyOf(container: HTMLElement): HTMLElement {
  const body = container.querySelector<HTMLElement>(".hz-surface__body");

  if (body === null) throw new Error("the terminal page rendered no surface body");

  return body;
}

describe("terminal page on the surface", () => {
  it("asks the surface for the page scroll policy and adds no second scroller", async () => {
    const { ui, page } = await loadFresh();
    const { container } = renderTerminal(ui, page);
    const surface = container.querySelector<HTMLElement>(".hz-surface");
    const body = bodyOf(container);

    expect(surface?.getAttribute("data-scroll")).toBe("page");
    expect(body.classList.contains("hz-surface__body--scroll")).toBe(false);
    expect(body.style.overflowY).toBe("");
    expect(screen.getByRole("heading", { level: 1, name: "Terminal" })).toBeDefined();
  });

  it("explains a missing bridge instead of mounting a terminal", async () => {
    const { ui, page } = await loadFresh();
    const { container } = renderTerminal(ui, page);

    expect(
      screen.getByText("The terminal is unavailable because the shell bridge is not connected."),
    ).toBeDefined();
    expect(container.querySelector(".hz-terminal-page--unwired")).not.toBeNull();
    expect(screen.queryByTestId("terminal-panel")).toBeNull();
  });

  it("gives the wired terminal a bounded box inside the page body", async () => {
    const { ui, page } = await loadFresh();

    page.wireTerminalPage({
      send: async () => ({ ok: true }),
      router: null,
      subscribe: () => () => undefined,
      isReady: () => true,
      subscribeReady: () => () => undefined,
    });

    const { container } = renderTerminal(ui, page);
    const wrapper = container.querySelector<HTMLElement>(".hz-terminal-page");

    expect(screen.getByTestId("terminal-panel")).toBeDefined();
    expect(wrapper).not.toBeNull();
    expect(wrapper?.classList.contains("hz-terminal-page--unwired")).toBe(false);
    // The surface body is bounded but is not itself the terminal's box; without
    // this the section shrinks to its content, which a canvas-only terminal is.
    expect(wrapper?.style.height).toBe("100%");
    expect(wrapper?.querySelector("[data-testid='terminal-panel']")).not.toBeNull();
  });

  it("names no host container and sets no scroll rule of its own", () => {
    // Comments may explain the contract; only statements are scanned, so the
    // note about the same page running in another shell cannot fail the rule.
    const code = PAGE_SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

    expect(code).not.toBe("");
    expect(code).not.toMatch(/\bdockview\b/i);
    expect(code).not.toMatch(/\bvscode\b/i);
    expect(code).not.toMatch(/\boverflow(?:-[xy])?\s*:/);
  });
});
