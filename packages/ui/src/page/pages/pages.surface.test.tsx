// @vitest-environment jsdom
/**
 * The sample pages inside the shared surface.
 *
 * The registry test next door owns the definition contract; this file owns the
 * one thing only a render can show: each page is drawn through `PageSurface`,
 * with the scroll policy it chose. That policy is the whole point of the surface
 * -- a page that asked for `surface` must be the one whose body scrolls, and a
 * page that asked for `page` must not get a second scroller wrapped around it.
 *
 * The content assertions are deliberately shallow. The samples exist to prove a
 * page can be mounted and keep its state, not to be a specification of their own
 * placeholder copy; checking the list still renders is enough to catch a page
 * that was emptied while its shell was rewritten.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ComponentType } from "react";

import { LocaleProvider } from "../../i18n/index.js";
import type { PageProps } from "../types.js";

import { conversationPage } from "./conversation.js";
import { navPage } from "./nav.js";
import { treePage } from "./tree.js";

/** The props every page needs; none of these cases drive a host verb. */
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

/** One sample and the policy its page declares. */
interface Case {
  readonly name: string;
  readonly page: { readonly component: ComponentType<PageProps> };
  readonly scroll: "surface" | "page";
  readonly title: string;
}

const CASES: readonly Case[] = [
  { name: "nav", page: navPage, scroll: "surface", title: "Navigation" },
  { name: "conversation", page: conversationPage, scroll: "page", title: "Conversation" },
  { name: "tree", page: treePage, scroll: "surface", title: "Files" },
];

/**
 * Render one page under the locale it reads its sentences from.
 *
 * @param page the page definition to mount
 * @returns the render result
 */
function renderPage(page: Case["page"]) {
  const Component = page.component;

  return render(
    <LocaleProvider locale="en">
      <Component {...PAGE_PROPS} />
    </LocaleProvider>,
  );
}

/**
 * Read the surface root out of a render result.
 *
 * @param container the render container
 * @returns the surface element
 */
function surfaceOf(container: HTMLElement): HTMLElement {
  const surface = container.querySelector<HTMLElement>(".hz-surface");

  if (surface === null) throw new Error("the page rendered no surface");

  return surface;
}

/**
 * Read the surface body out of a render result.
 *
 * @param container the render container
 * @returns the body element
 */
function bodyOf(container: HTMLElement): HTMLElement {
  const body = surfaceOf(container).querySelector<HTMLElement>(".hz-surface__body");

  if (body === null) throw new Error("the surface rendered no body");

  return body;
}

describe("sample pages on the surface", () => {
  for (const { name, page, scroll, title } of CASES) {
    it(`renders ${name} with the ${scroll} scroll policy`, () => {
      const { container } = renderPage(page);
      const surface = surfaceOf(container);

      expect(surface.getAttribute("data-scroll")).toBe(scroll);
      // Every page keeps a level-one heading for the document outline. The
      // conversation page's is visually hidden by the page itself, because a
      // dock or editor tab already names it; this query does not require a
      // visible title row.
      expect(screen.getByRole("heading", { level: 1, name: title })).toBeDefined();
    });
  }

  it("lets the surface scroll the two rails", () => {
    for (const page of [navPage, treePage]) {
      const { container } = renderPage(page);

      expect(bodyOf(container).classList.contains("hz-surface__body--scroll")).toBe(true);
    }
  });

  it("keeps the page in charge of scrolling the conversation", () => {
    const { container } = renderPage(conversationPage);
    const surface = surfaceOf(container);
    const body = bodyOf(container);
    const section = container.querySelector<HTMLElement>('section[aria-label="Conversation"]');

    expect(surface.getAttribute("data-scroll")).toBe("page");
    // No surface scroll modifier and no inline rule of the page's own: the page
    // owns the scroll, and a second container is the failure this pins.
    expect(body.classList.contains("hz-surface__body--scroll")).toBe(false);
    expect(body.style.overflowY).toBe("");
    // The page fills the bounded body so its own bottom row has somewhere to sit;
    // a page-mode section that shrank to its text could not anchor anything.
    expect(section?.style.height).toBe("100%");
  });

  it("still renders the navigation rows", () => {
    const { container } = renderPage(navPage);

    expect(container.querySelectorAll("nav li")).toHaveLength(4);
    expect(screen.getByText("Inbox")).toBeDefined();
    expect(screen.getByText("Settings")).toBeDefined();
  });

  it("still renders the file tree", () => {
    const { container } = renderPage(treePage);

    expect(screen.getByText("architecture.md")).toBeDefined();
    expect(screen.getByText("README.md")).toBeDefined();
    expect(container.querySelectorAll("section ul ul")).toHaveLength(2);
  });

  it("keeps the conversation readable without a feed", () => {
    renderPage(conversationPage);

    // The panel host mounts this page with no engine feed; that is a state the
    // page draws, so a render must not throw or leave an empty section.
    expect(screen.getByText("Conversation history is not available")).toBeDefined();
  });
});
