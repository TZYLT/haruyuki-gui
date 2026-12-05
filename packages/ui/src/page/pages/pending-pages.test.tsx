// @vitest-environment jsdom
/**
 * The pages this build declares before it can fill them.
 *
 * Two claims are worth a test. First, the shared registry accepts both
 * definitions and both ids are in the frozen catalogue, so a persisted document
 * that names one of them resolves instead of falling into the unknown-page path.
 * Second, each page draws the catalogue's own sentence rather than typing one
 * here: the reason a reader sees is the one the sidebar row and the page command
 * already name, and a page with its own copy would be a second answer to "why is
 * this empty".
 *
 * The scroll policy is asserted for the same reason the sample pages' test does
 * it: a page that grew its own scroller would fight the surface in the other
 * mode, and no definition-level check can see that.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { createTranslator, LocaleProvider } from "../../i18n/index.js";
import { PAGE_IDS, unknownPageDefinitions } from "../contract.js";
import { createPageRegistry } from "../registry.js";
import type { PageProps } from "../types.js";

import { schedulePage, searchPage } from "./pending-pages.js";

/** The props every page needs; no case below drives a host verb. */
const PAGE_PROPS: PageProps = {
  instanceId: "instance-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** One pending page and the catalogue keys it draws. */
interface Case {
  readonly name: string;
  readonly page: typeof searchPage;
  readonly titleKey: "page.search.title" | "page.schedule.title";
  readonly statusKey: "page.search.unavailable" | "page.schedule.unavailable";
}

const CASES: readonly Case[] = [
  {
    name: "search",
    page: searchPage,
    titleKey: "page.search.title",
    statusKey: "page.search.unavailable",
  },
  {
    name: "schedule",
    page: schedulePage,
    titleKey: "page.schedule.title",
    statusKey: "page.schedule.unavailable",
  },
];

describe("the pending pages", () => {
  it("registers both into a fresh registry inside the frozen catalogue", () => {
    const registry = createPageRegistry();

    registry.register(searchPage);
    registry.register(schedulePage);

    expect(registry.list().map((page) => page.id)).toEqual(["search", "schedule"]);
    expect(unknownPageDefinitions(registry)).toEqual([]);
    expect(PAGE_IDS).toContain("search");
    expect(PAGE_IDS).toContain("schedule");
  });

  it("declares no host placement, so either shell may place it", () => {
    for (const page of [searchPage, schedulePage]) {
      expect(page).not.toHaveProperty("zone");
      expect(page).not.toHaveProperty("defaultSide");
      expect(page).not.toHaveProperty("minWidth");
    }
  });

  it("keeps one instance per page, because the statement is the whole page", () => {
    expect(searchPage.allowMultiple).toBe(false);
    expect(schedulePage.allowMultiple).toBe(false);
  });

  for (const { name, page, titleKey, statusKey } of CASES) {
    it(`draws ${name} through the surface, with the catalogue's own reason`, () => {
      const Component = page.component;
      const t = createTranslator("en");
      const { container } = render(
        <LocaleProvider locale="en">
          <Component {...PAGE_PROPS} />
        </LocaleProvider>,
      );
      const surface = container.querySelector<HTMLElement>(".hz-surface");

      expect(surface?.getAttribute("data-scroll")).toBe("surface");
      expect(screen.getByRole("heading", { level: 1, name: t(titleKey) })).toBeDefined();
      expect(screen.getByText(t(statusKey))).toBeDefined();
    });
  }

  it("reads both sentences from every catalogue, so neither page invents copy", () => {
    for (const locale of ["en", "zh-CN"]) {
      const t = createTranslator(locale);

      expect(t("page.search.title")).not.toBe("");
      expect(t("page.search.unavailable")).not.toBe("");
      expect(t("page.schedule.title")).not.toBe("");
      expect(t("page.schedule.unavailable")).not.toBe("");
      expect(t("page.search.unavailable")).not.toBe(t("page.schedule.unavailable"));
    }
  });
});
