// @vitest-environment jsdom
/**
 * The two workspace pages this shell registers, and the rail's concurrent-work
 * card.
 *
 * The cases pin the parts a layout document depends on: each page's id is one the
 * frozen catalogue already names, each carries its own placement, and the card
 * draws a placeholder rather than a zero before either figure is read.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider, PAGE_IDS, type PageProps } from "@haruyuki/ui";

vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: undefined,
}));

import { desktopConcurrencyPage } from "../concurrency-page-host.js";
import { desktopViewerPage, viewerPathOf } from "../viewer-page-host.js";
import { concurrencyRailCard, WorkspaceConcurrencyCard } from "../workspace-rail-concurrency.js";

describe("the workspace page definitions", () => {
  it("place the viewer and the concurrent-work page in the main area", () => {
    for (const page of [desktopViewerPage, desktopConcurrencyPage]) {
      expect(page.zone).toBe("main");
      expect(page.minWidth).toBe(480);
      expect(PAGE_IDS).toContain(page.id);
    }
  });

  it("reads the file a viewer tab opens with", () => {
    expect(viewerPathOf({ path: "D:/work/a.md" })).toBe("D:/work/a.md");
    expect(viewerPathOf({})).toBeNull();
    expect(viewerPathOf({ path: "" })).toBeNull();
  });

  it("mounts the concurrent-work body inside an injection boundary", () => {
    // The page throws without a provider, so this is what proves the container
    // supplies one; the injection's two readings start as "loading", which the
    // sections draw as their own reading state.
    const props = {
      instanceId: "concurrency-1",
      params: {},
      openPage: () => "",
      visible: true,
    } as unknown as PageProps;
    const Body = desktopConcurrencyPage.component;

    render(
      <LocaleProvider locale="en">
        <Body {...props} />
      </LocaleProvider>,
    );

    expect(screen.getByText("Subagent runs")).toBeTruthy();
    expect(screen.getByText("Queued turns")).toBeTruthy();
  });
});

describe("the concurrent-work rail card", () => {
  it("draws a placeholder, not a zero, before either figure is read", () => {
    render(
      <LocaleProvider locale="en">
        <WorkspaceConcurrencyCard conversationId={null} />
      </LocaleProvider>,
    );

    expect(screen.getByTestId("rail-concurrency-queue").textContent).toContain("—");
    expect(screen.getByTestId("rail-concurrency-subagents").textContent).toContain("—");
  });

  it("promotes to the concurrent-work page under its own card id", () => {
    const card = concurrencyRailCard({ title: "Concurrent work", conversationId: null });

    expect(card.id).toBe("concurrency");
    expect(card.pageId).toBe("concurrency");
    expect(card.title).toBe("Concurrent work");
  });
});
