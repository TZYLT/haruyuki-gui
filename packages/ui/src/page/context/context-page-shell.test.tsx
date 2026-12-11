/**
 * The page's shell: outline, coexistence, keyboard reach, injection boundary,
 * stylesheet and definition.
 *
 * None of these is about a figure. They pin what a second instance may share, how
 * a reader reaches the page's controls from the keyboard, that a missing host fails
 * loudly instead of drawing zeros, that the component sheet styles every class the
 * page renders, and that the definition is the one the catalogue names.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { en } from "../../i18n/locales/en.js";
import type { PageProps } from "../types.js";

import { ContextPage, CONTEXT_PAGE_ID, contextPage } from "./page.js";
import { ContextPageProvider } from "./provider.js";
import type { ContextPageInjection, ContextPageView } from "./contract.js";
import {
  CONTEXT_PAGE_CSS,
  CONTEXT_PAGE_STYLE_ELEMENT_ID,
  ensureContextPageStyles,
} from "./styles.js";

/** The page props the frame would pass; `params` is replaced per test. */
const PAGE_PROPS: PageProps = {
  instanceId: "context-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => {},
  setBadge: () => {},
  openPage: () => "id",
  close: () => {},
};

/**
 * A full view, as the engine reports one.
 *
 * Every figure here is deliberately one the others do not agree with. The parts
 * sum to 23,163 while the total says 30,000, which is what a real report looks
 * like and what makes the "parts are never the strip's denominator" rule
 * falsifiable. The view's own `percentage` says 90 while `tokens / limit` is 3,
 * so the page can only print 3% by dividing the two figures it prints.
 *
 * A fixture whose three readings agreed would pass under all three
 * implementations -- divide, sum the estimate, trust the field -- and would prove
 * nothing about any of them.
 *
 * @param overrides fields to replace
 * @returns the view
 */
function view(overrides: Partial<ContextPageView> = {}): ContextPageView {
  return {
    tokens: 30000,
    limit: 1000000,
    source: "agent-config",
    percentage: 90,
    parts: { system: 703, tools: 22400, messages: 60 },
    estimated: true,
    ...overrides,
  };
}

/**
 * Render the page inside its injection boundary.
 *
 * @param injection what the host supplies
 * @param params the params the frame read back from the tab
 * @returns the render result
 */
function renderPage(injection: ContextPageInjection, params: PageProps["params"] = {}) {
  return render(
    <LocaleProvider locale="en">
      <ContextPageProvider value={injection}>
        <ContextPage {...PAGE_PROPS} params={params} />
      </ContextPageProvider>
    </LocaleProvider>,
  );
}

/**
 * A ready injection with no compaction entry and no usage section.
 *
 * @param overrides fields to replace
 * @returns the injection
 */
function ready(overrides: Partial<ContextPageInjection> = {}): ContextPageInjection {
  return {
    reading: { status: "ready", view: view() },
    usage: { status: "hidden" },
    compaction: null,
    ...overrides,
  };
}

describe("the context page's outline", () => {
  it("gives its sections h2 headings and draws no page title", () => {
    renderPage(ready({ compaction: { open: vi.fn() } }));

    // The body draws no title: the native tab that holds it already names the
    // page, and a heading here would say the same words twice.
    expect(screen.queryAllByRole("heading", { level: 1 })).toHaveLength(0);

    const level2 = screen.getAllByRole("heading", { level: 2 }).map((node) => node.textContent);

    expect(level2).toEqual([
      en["page.context.ratio.heading"],
      en["page.context.parts.heading"],
      en["page.context.compaction.heading"],
    ]);
  });
});

describe("two context pages side by side", () => {
  it("does not repeat a heading id", () => {
    // The page may exist more than once -- two conversations in two panes -- so a
    // fixed id would collide, and `aria-labelledby` would resolve to the first
    // page's heading for the second one.
    render(
      <LocaleProvider locale="en">
        <ContextPageProvider value={ready()}>
          <ContextPage {...PAGE_PROPS} instanceId="left" />
          <ContextPage {...PAGE_PROPS} instanceId="right" />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    const ids = screen
      .getAllByRole("heading", { level: 2 })
      .map((node) => node.id)
      .filter((id) => id !== "");

    expect(ids.length).toBe(4);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("the context page's keyboard reach", () => {
  it("reaches the compaction entry with Tab and runs it with Enter", async () => {
    const open = vi.fn();
    const user = userEvent.setup();

    renderPage(ready({ compaction: { open } }));

    // Nothing else on the page is focusable, so the first Tab lands on the entry.
    await user.tab();

    const button = screen.getByRole("button", { name: en["page.context.compaction.open"] });

    expect(document.activeElement).toBe(button);

    await user.keyboard("{Enter}");

    expect(open).toHaveBeenCalledTimes(1);
  });

  it("reaches the retry control with Tab", async () => {
    const user = userEvent.setup();

    renderPage(ready({ reading: { status: "error", detail: "boom" }, retry: vi.fn() }));

    await user.tab();

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: en["page.error.retry"] }),
    );
  });
});

describe("the context page's injection boundary", () => {
  it("fails loudly when no host supplied a reading", () => {
    // A page drawn from defaults would show a zeroed strip and three zeroed
    // components as if the engine had answered.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() =>
      render(
        <LocaleProvider locale="en">
          <ContextPage {...PAGE_PROPS} />
        </LocaleProvider>,
      ),
    ).toThrow(/injection is not available/);

    consoleError.mockRestore();
  });

  it("prints no subtraction of the ceiling", () => {
    renderPage(ready());

    // "Remaining room" would be arithmetic the host never supplied, on a figure
    // the engine may revise.
    expect(screen.queryByText(/remaining/i)).toBeNull();
    expect(screen.queryByText(/剩余/)).toBeNull();
  });
});

describe("the context page's stylesheet", () => {
  it("names no colour literal and no fallback", () => {
    expect(CONTEXT_PAGE_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(CONTEXT_PAGE_CSS).not.toMatch(/var\(--ui-[a-zA-Z0-9-]+,/);
  });

  it("styles every class it renders", () => {
    // The class-coverage gate reads the component sheet, so a page class with no
    // rule is the quiet kind of unstyled element: it keeps the browser's default
    // box and looks almost right.
    const { container } = renderPage(
      ready({
        reading: {
          status: "ready",
          view: view({ tokens: null, percentage: null, parts: { system: 1 } }),
        },
        usage: { status: "ready", total: 1, includesPerRun: true },
        compaction: { open: vi.fn() },
      }),
    );

    const rendered = new Set(
      [...container.querySelectorAll<HTMLElement>("[class*='hz-context']")].flatMap((node) =>
        [...node.classList].filter((name) => name.startsWith("hz-context")),
      ),
    );

    expect(rendered.size).toBeGreaterThan(0);

    for (const className of rendered) {
      expect(CONTEXT_PAGE_CSS).toContain(`.${className}`);
    }
  });

  it("never removes the focus ring", () => {
    expect(CONTEXT_PAGE_CSS).not.toMatch(/outline:\s*none/);
  });

  it("draws a ring for the section a request can land on", () => {
    // A landing that moved the reader's focus with no visible ring would leave
    // them unable to see where their keyboard went.
    expect(CONTEXT_PAGE_CSS).toContain(".hz-context__section:focus");
    expect(CONTEXT_PAGE_CSS).toMatch(
      /\.hz-context__section:focus \{[^}]*outline: 2px solid var\(--ui-color-accent-1\)/,
    );
  });

  it("injects once", () => {
    ensureContextPageStyles(document);
    ensureContextPageStyles(document);

    expect(document.querySelectorAll(`#${CONTEXT_PAGE_STYLE_ELEMENT_ID}`).length).toBe(1);
  });
});

describe("the context page definition", () => {
  it("registers under the frozen catalogue's id", () => {
    expect(contextPage.id).toBe(CONTEXT_PAGE_ID);
    expect(contextPage.id).toBe("context");
  });

  it("uses a catalogue title and a registered icon", () => {
    expect(typeof en[contextPage.titleKey]).toBe("string");
    expect(contextPage.icon).toBe("info");
  });

  it("may exist more than once, because two conversations can be side by side", () => {
    expect(contextPage.allowMultiple).toBe(true);
  });

  it("names the conversation it reads", () => {
    expect(contextPage.instanceKey?.({ conversationId: "conv-1" })).toBe("conv-1");
  });

  it("never returns a null instance key", () => {
    // The contract pairs a null key with `allowMultiple: false`; this page
    // cannot declare that, so a tab with no conversation follows the window.
    expect(contextPage.instanceKey?.({})).toBe("\u0000window#context");
    expect(contextPage.instanceKey?.({ conversationId: "" })).toBe("\u0000window#context");
  });

  it("draws the page component the definition names", () => {
    expect(contextPage.component).toBe(ContextPage);
  });
});
