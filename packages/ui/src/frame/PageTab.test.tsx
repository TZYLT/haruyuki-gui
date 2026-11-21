// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../i18n/index.js";
import { registerSamplePages } from "../page/index.js";

import { createBadgeStore } from "./badge.js";
import { FrameHostProvider, type FrameHost } from "./host-context.js";
import { PageTab } from "./PageTab.js";
import { createDockPageRegistry } from "./registry.js";

/** @returns a dock registry with the two sample pages this file needs */
function registry() {
  const result = createDockPageRegistry();

  registerSamplePages(result);

  return result;
}

/** @param overrides tab api overrides @returns the rendered tab */
function view(overrides: Record<string, unknown> = {}) {
  const badges = createBadgeStore();

  badges.set("tab-a", 3);

  const close = vi.fn();
  const setActive = vi.fn();
  const other = { id: "tab-b", api: { setActive: vi.fn() } };
  const api = {
    id: "tab-a",
    title: "Conversation",
    isActive: false,
    close,
    setActive,
    group: { panels: [{ id: "tab-a", api: { setActive } }, other] },
    ...overrides,
  };
  const host: FrameHost = {
    registry: registry(),
    badges,
    openPage: () => "tab-a",
    closeTab: close,
    hideTab: vi.fn(),
  };

  render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={host}>
        <PageTab
          {...({ api, params: { pageId: "conversation" } } as unknown as Parameters<
            typeof PageTab
          >[0])}
        />
      </FrameHostProvider>
    </LocaleProvider>,
  );

  return { close, setActive, other };
}

describe("PageTab", () => {
  it("labels the one badge for a screen reader", () => {
    view();

    expect(screen.getByLabelText("3 items need attention")).toBeTruthy();
  });

  it("draws no badge when the page published none", () => {
    const badges = createBadgeStore();
    const close = vi.fn();

    render(
      <LocaleProvider locale="en">
        <FrameHostProvider
          value={{
            registry: registry(),
            badges,
            openPage: () => "tab-a",
            closeTab: close,
            hideTab: vi.fn(),
          }}
        >
          <PageTab
            {...({
              api: {
                id: "tab-a",
                title: "Conversation",
                isActive: true,
                close,
                setActive: vi.fn(),
                group: { panels: [{ id: "tab-a", api: { setActive: vi.fn() } }] },
              },
              params: { pageId: "conversation" },
            } as unknown as Parameters<typeof PageTab>[0])}
          />
        </FrameHostProvider>
      </LocaleProvider>,
    );

    expect(document.querySelector(".hz-tab__badge")).toBeNull();
  });

  it("activates on Enter and closes on Delete", async () => {
    const { close, setActive } = view();
    const tab = screen.getByRole("tab");

    await userEvent.type(tab, "{Enter}");
    expect(setActive).toHaveBeenCalled();

    await userEvent.type(tab, "{Delete}");
    expect(close).toHaveBeenCalled();
  });
});
