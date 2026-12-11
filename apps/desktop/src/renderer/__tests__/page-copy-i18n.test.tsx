// @vitest-environment jsdom
/**
 * The new workspace surfaces draw the window's locale, not their English defaults.
 *
 * The page modules declare English fallbacks so a host that injects nothing still
 * renders sentences; the bug this pins is the host injecting nothing. Each case
 * mounts the desktop page inside a Chinese provider and asserts a sentence that
 * only exists in the Chinese catalogue, so a surface that forgot to project the
 * catalogue renders the English default and fails here.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "zh-CN",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: undefined,
}));

import { LocaleProvider, type PageProps } from "@haruyuki/ui";

import { desktopConcurrencyPage } from "../concurrency-page-host.js";
import { desktopFilesPage } from "../files-page-host.js";
import { desktopViewerPage } from "../viewer-page-host.js";

/** The props one mounted page receives, with nothing pinned. */
function propsOf(instanceId: string): PageProps {
  return {
    instanceId,
    params: {},
    openPage: () => "",
    visible: true,
  } as unknown as PageProps;
}

/** @param element the page element @returns the rendered tree, in Chinese */
function drawInChinese(element: React.ReactElement): void {
  render(<LocaleProvider locale="zh-CN">{element}</LocaleProvider>);
}

describe("the workspace pages in a Chinese window", () => {
  it("draws the file tree's copy from the catalogue", () => {
    const Page = desktopFilesPage.component;

    drawInChinese(<Page {...propsOf("files-1")} />);

    expect(screen.getByText("文件夹树")).toBeTruthy();
    expect(screen.getByText("未选择文件")).toBeTruthy();
  });

  it("draws the concurrent-work page's copy from the catalogue", () => {
    const Page = desktopConcurrencyPage.component;

    drawInChinese(<Page {...propsOf("concurrency-1")} />);

    expect(screen.getByText("排队中的回合")).toBeTruthy();
    expect(screen.getByText("子代理运行")).toBeTruthy();
  });

  it("draws the viewer's copy from the catalogue", () => {
    const Page = desktopViewerPage.component;

    drawInChinese(<Page {...propsOf("viewer-1")} />);

    expect(screen.getByText("未打开文件")).toBeTruthy();
    expect(screen.queryByText("No file is open")).toBeNull();
  });
});
