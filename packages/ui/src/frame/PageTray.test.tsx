// @vitest-environment jsdom
/**
 * The page tray.
 *
 * The strip is pure rendering, so these tests assert the contract the frame
 * relies on rather than any behaviour of the dock: three entries in a fixed
 * order, an accessible name for each, the clicked page id as the only outcome,
 * no state of its own, and keyboard reachability.
 *
 * The names are read from the English catalogue rather than copied into the
 * assertions, so rewording a message cannot silently break a test and a renamed
 * id fails here as an unknown key.
 *
 * The focus ring and the token-only colours live in the component's stylesheet,
 * which vitest stubs: a DOM query cannot see either, so those two are checked by
 * reading the file rather than here. What this file can assert is that nothing in
 * the markup overrides the stylesheet -- no inline style, no state attribute.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createTranslator, LocaleProvider } from "../i18n/index.js";

import { PageTray, type PageTrayEntry } from "./PageTray.js";

/** The catalogue the assertions read, in the locale the tests render. */
const t = createTranslator("en");

/** The pages the strip offers, in order. */
const PAGES = ["terminal", "context", "settings"] as const;

/** The ids the strip reads, so a test names a message the way the component does. */
const MESSAGE = {
  label: "page.frame.tray.label",
  terminal: "page.frame.tray.terminal",
  context: "page.frame.tray.context",
  settings: "page.frame.tray.settings",
} as const;

/** @param pageId one of the strip's pages @returns its accessible name */
function labelOf(pageId: (typeof PAGES)[number]): string {
  return t(MESSAGE[pageId]);
}

/** @returns the strip's entry buttons, in document order */
function entries(): HTMLElement[] {
  return within(screen.getByRole("navigation")).getAllByRole("button");
}

describe("PageTray", () => {
  it("lists the three pages in their fixed order", () => {
    render(
      <LocaleProvider locale="en">
        <PageTray onOpen={vi.fn()} />
      </LocaleProvider>,
    );

    const tray = screen.getByRole("navigation", { name: t(MESSAGE.label) });

    expect(
      within(tray)
        .getAllByRole("button")
        .map((entry) => entry.getAttribute("data-page-id")),
    ).toEqual(["terminal", "context", "settings"]);
  });

  it("names every entry from its own message id", () => {
    render(
      <LocaleProvider locale="en">
        <PageTray onOpen={vi.fn()} />
      </LocaleProvider>,
    );

    for (const pageId of PAGES) {
      expect(screen.getByRole("button", { name: labelOf(pageId) }).dataset["pageId"]).toBe(pageId);
      expect(screen.getByRole("button", { name: labelOf(pageId) }).getAttribute("title")).toBe(
        labelOf(pageId),
      );
    }
  });

  it("reports each clicked page id, once per press", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();

    render(
      <LocaleProvider locale="en">
        <PageTray onOpen={onOpen} />
      </LocaleProvider>,
    );

    for (const pageId of PAGES) {
      await user.click(screen.getByRole("button", { name: labelOf(pageId) }));
    }

    // One report per press, in the order pressed: focusing an already-open
    // instance or opening a new one is the frame's decision, and the tray's
    // whole contract is which page it asked for.
    expect(onOpen.mock.calls).toEqual(PAGES.map((pageId) => [pageId]));
  });

  it("carries no open or current state", () => {
    render(
      <LocaleProvider locale="en">
        <PageTray onOpen={vi.fn()} />
      </LocaleProvider>,
    );

    for (const entry of entries()) {
      // The tab strip answers "where am I"; a second answer here would be a
      // second truth. None of these markers may appear, and no inline style may
      // override the stylesheet.
      expect(entry.getAttribute("aria-current")).toBeNull();
      expect(entry.getAttribute("aria-selected")).toBeNull();
      expect(entry.getAttribute("aria-pressed")).toBeNull();
      expect(entry.getAttribute("data-state")).toBeNull();
      expect(entry.getAttribute("style")).toBeNull();
    }
  });

  it("reaches every entry with Tab, in entry order", async () => {
    const user = userEvent.setup();

    render(
      <LocaleProvider locale="en">
        <PageTray onOpen={vi.fn()} />
      </LocaleProvider>,
    );

    const buttons = entries();

    for (const button of buttons) {
      await user.tab();

      expect(document.activeElement).toBe(button);
    }
  });

  it("renders a shell-supplied entry list in order and reports clicked ids", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const customEntries: readonly PageTrayEntry[] = [
      { pageId: "terminal", icon: "refresh", key: "page.frame.tray.terminal" },
      { pageId: "topics", icon: "link", key: "page.topic.title" },
      { pageId: "dream", icon: "clock", key: "page.dream.title" },
    ];

    render(
      <LocaleProvider locale="en">
        <PageTray entries={customEntries} onOpen={onOpen} />
      </LocaleProvider>,
    );

    const buttons = entries();

    expect(buttons.map((entry) => entry.getAttribute("data-page-id"))).toEqual([
      "terminal",
      "topics",
      "dream",
    ]);

    await user.click(screen.getByRole("button", { name: t("page.topic.title") }));
    await user.click(screen.getByRole("button", { name: t("page.dream.title") }));

    expect(onOpen.mock.calls).toEqual([["topics"], ["dream"]]);
  });
});
