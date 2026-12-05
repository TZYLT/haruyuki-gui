// @vitest-environment jsdom
/**
 * The domain pages, registered and rendered with this build's not-wired ports.
 *
 * Two claims are worth a test. First, every definition registers into the shared
 * registry and names an id the frozen catalogue already carries, so a persisted
 * document that names one resolves instead of falling into the unknown-page path
 * and a saved tab survives the next start. Second, each page draws the catalogue's
 * own "not wired in this build" sentence rather than an empty box: a surface with
 * no statement would read as a rendering bug, and a page that invented data would
 * be worse than one that says what it cannot do.
 *
 * The sentence is asserted through `createTranslator` in both locales, for the
 * page in the same locale. That is what proves the wording comes from the shared
 * catalogue instead of from a string typed into a component.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { createTranslator, LocaleProvider } from "../../i18n/index.js";
import { PAGE_IDS, unknownPageDefinitions } from "../contract.js";
import { createPageRegistry } from "../registry.js";
import type { PageDefinition, PageProps } from "../types.js";

import { dreamPage, memoryPage, schedulePage, searchPage, topicsPage } from "./domain-pages.js";

/** The props every page needs; none of these cases drives a host verb. */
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

/** One domain page, the catalogue key of its not-wired sentence. */
interface Case {
  readonly name: string;
  readonly page: PageDefinition;
  readonly notWiredKey:
    | "page.search.unavailable"
    | "page.schedule.unavailable"
    | "page.memory.notWired"
    | "page.topic.notWired"
    | "page.dream.notWired";
}

const CASES: readonly Case[] = [
  { name: "search", page: searchPage, notWiredKey: "page.search.unavailable" },
  { name: "schedule", page: schedulePage, notWiredKey: "page.schedule.unavailable" },
  { name: "memory", page: memoryPage, notWiredKey: "page.memory.notWired" },
  { name: "topics", page: topicsPage, notWiredKey: "page.topic.notWired" },
  { name: "dream", page: dreamPage, notWiredKey: "page.dream.notWired" },
];

/**
 * Render one page under the locale it reads its sentences from.
 *
 * @param page the page definition to mount
 * @param locale the catalogue locale to render in
 * @returns the render result
 */
function renderPage(page: PageDefinition, locale: string) {
  const Component = page.component;

  return render(
    <LocaleProvider locale={locale}>
      <Component {...PAGE_PROPS} />
    </LocaleProvider>,
  );
}

describe("the domain pages", () => {
  it("registers every page into a fresh registry inside the frozen catalogue", () => {
    const registry = createPageRegistry();

    for (const { page } of CASES) {
      registry.register(page);
    }

    expect(registry.list().map((page) => page.id)).toEqual([
      "search",
      "schedule",
      "memory",
      "topics",
      "dream",
    ]);
    expect(unknownPageDefinitions(registry)).toEqual([]);

    for (const { page } of CASES) {
      expect(PAGE_IDS, page.id).toContain(page.id);
    }
  });

  it("declares no host placement, so either shell may place it", () => {
    for (const { page } of CASES) {
      expect(page).not.toHaveProperty("zone");
      expect(page).not.toHaveProperty("defaultSide");
      expect(page).not.toHaveProperty("minWidth");
      expect(page).not.toHaveProperty("pinned");
    }
  });

  it("keeps one instance per page, because these pages read no scope yet", () => {
    for (const { page } of CASES) {
      expect(page.allowMultiple, page.id).toBe(false);
    }
  });

  for (const locale of ["en", "zh-CN"]) {
    for (const { name, page, notWiredKey } of CASES) {
      it(`draws ${name} with the catalogue's not-wired sentence (${locale})`, async () => {
        const { container } = renderPage(page, locale);
        const t = createTranslator(locale);

        // The page is a page, not a blank region: the shared surface is what the
        // frame mounts and what the scroll policy belongs to.
        expect(container.querySelector(".hz-surface"), name).not.toBeNull();

        const sentence = t(notWiredKey);

        expect(sentence, `${name} ${locale}`).not.toBe("");
        // One sentence per section can repeat (dream draws three error arms), so
        // the assertion is "the reader sees it", not "it appears exactly once".
        expect((await screen.findAllByText(sentence)).length, name).toBeGreaterThan(0);
      });
    }
  }

  it("draws every not-wired sentence from the catalogue, distinct per page", () => {
    const t = createTranslator("en");
    const sentences = CASES.map(({ notWiredKey }) => t(notWiredKey));

    expect(new Set(sentences).size).toBe(CASES.length);
    for (const sentence of sentences) {
      expect(sentence).not.toBe("");
    }
  });

  it("draws the page chrome from the catalogue in the host locale", async () => {
    const t = createTranslator("zh-CN");

    // Search and memory take the shared translator directly; dream and topics go
    // through the mapping in `domain-copy.ts`. One assertion per route proves the
    // chrome is not stuck in the page packages' English defaults.
    const search = renderPage(searchPage, "zh-CN");
    expect(await screen.findAllByText(t("page.search.errorTitle"))).not.toHaveLength(0);
    search.unmount();

    const memory = renderPage(memoryPage, "zh-CN");
    expect(await screen.findAllByText(t("page.memory.disconnectedTitle"))).not.toHaveLength(0);
    memory.unmount();

    const dream = renderPage(dreamPage, "zh-CN");
    expect((await screen.findAllByText(t("page.dream.status.heading"))).length).toBeGreaterThan(0);
    dream.unmount();

    renderPage(topicsPage, "zh-CN");
    expect(screen.getByRole("group", { name: t("page.topic.modeLabel") })).toBeDefined();
  });
});
