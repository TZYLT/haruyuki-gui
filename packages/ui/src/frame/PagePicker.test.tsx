// @vitest-environment jsdom
/**
 * The page picker's zone groups.
 *
 * The picker lists what a build can open. A zone with no page is not a section
 * with an empty list: it disappears, because the picker is also the dock's empty
 * state and a heading over nothing is a promise the build does not keep. When a
 * side page exists the group is unchanged, so the same test locks both shapes.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../i18n/index.js";
import type { PageRegistry } from "../page/index.js";

import { createBadgeStore } from "./badge.js";
import { FrameHostProvider, type FrameHost } from "./host-context.js";
import { PagePicker } from "./PagePicker.js";
import { createDockPageRegistry } from "./registry.js";
import type { DockPlacement } from "./types.js";

/** @param hasSidePage whether the registry also places one side-zone page */
function registry(hasSidePage: boolean): PageRegistry<DockPlacement> {
  const placements = new Map<string, DockPlacement>([
    ["main-demo", { zone: "main", minWidth: 480 }],
    ["side-demo", { zone: "side", defaultSide: "left", minWidth: 240 }],
  ]);
  const result = createDockPageRegistry({ placements });

  result.register({
    id: "main-demo",
    titleKey: "page.nav.title",
    icon: "file",
    component: () => null,
  });

  if (hasSidePage) {
    result.register({
      id: "side-demo",
      titleKey: "page.frame.sideRail.left",
      icon: "file",
      component: () => null,
    });
  }

  return result;
}

/** @param pages the registry the picker reads @returns a host whose verbs are spies */
function hostOf(pages: PageRegistry<DockPlacement>): FrameHost {
  return {
    registry: pages,
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

/** @param host the frame host @param onOpen close callback @returns the mounted picker */
function mount(host: FrameHost, onOpen: () => void = vi.fn()): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={host}>
        <PagePicker onOpen={onOpen} />
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

describe("PagePicker", () => {
  it("renders no side group when the registry has no side page", () => {
    mount(hostOf(registry(false)));

    expect(screen.getByRole("heading", { name: "Main area" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Navigation" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Side rail" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Left rail" })).toBeNull();
  });

  it("keeps the side group when the registry has one", () => {
    const host = hostOf(registry(true));
    const onOpen = vi.fn();
    mount(host, onOpen);

    expect(screen.getByRole("heading", { name: "Main area" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Side rail" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Left rail" }));

    expect(host.openPage).toHaveBeenCalledWith("side-demo");
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
