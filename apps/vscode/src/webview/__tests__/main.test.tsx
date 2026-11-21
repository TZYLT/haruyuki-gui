/** @vitest-environment jsdom */
/**
 * The webview entry, mounted in a DOM.
 *
 * These tests load the real entry module rather than reimplementing what it
 * does, because the entry's whole job is the mount: importing it has to leave a
 * rendered tree in `#root`, and the only way to know that is to let it run.
 *
 * The panel draws one page in one editor tab, so what is asserted is that one
 * page body is present and that the box around it carries the height the page
 * measures against. A shell that still drew a frame would show a rail, a tab
 * strip and a dock area; none of those are page bodies, and none of them are here.
 */

import { waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

/** A no-op observer: jsdom never resizes anything, so nothing has to fire. */
class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

/**
 * Put a `#root` in the document, the way the HTML template does.
 *
 * @returns the container
 */
function createRootContainer(): HTMLElement {
  const container = document.createElement("div");

  container.id = "root";
  document.body.append(container);

  return container;
}

describe("webview entry", () => {
  it("renders one page body into #root", async () => {
    const container = createRootContainer();

    // The module mounts on import, which is the behaviour under test.
    await import("../main.js");

    // Every claim is a condition to wait for, not an assumption to assert after
    // one. The page mounts asynchronously, and a wait on "something rendered"
    // would resolve on a tree that has not drawn the page yet; waiting on the
    // last thing that appears is waiting on the mount.
    await waitFor(() => {
      // The page's own surface, inside the box the panel gives it. The session
      // has no identity yet, so the conversation page draws its waiting state --
      // which is still the page, and still its surface.
      expect(container.querySelector(".hz-panel-page > .hz-surface")).not.toBeNull();
      expect(container.querySelector(".hz-surface__body")).not.toBeNull();
    });

    // One page and no shell around it: the editor's tab strip is the tab strip,
    // so the document must not carry a second frame or a rail.
    expect(container.querySelector(".hz-frame")).toBeNull();
    expect(container.querySelector(".hz-tab")).toBeNull();
  });

  it("mountWebview mounts into any container and unmounts cleanly", async () => {
    const { mountWebview } = await import("../main.js");
    const container = document.createElement("div");

    document.body.append(container);

    const unmount = mountWebview(container, { pageId: "conversation" });

    await waitFor(() => {
      expect(container.querySelector(".hz-surface")).not.toBeNull();
    });

    unmount();
    expect(container.childElementCount).toBe(0);
  });

  it("draws the page the document names", async () => {
    // A panel is opened for one page, and the host writes which one onto the
    // document before the bundle runs. A mount that ignored it would show the
    // conversation and then swap, which reads as a panel that lost its place.
    const { mountWebview } = await import("../main.js");
    const container = document.createElement("div");

    document.body.append(container);
    document.documentElement.setAttribute("data-page-id", "patterns");

    const unmount = mountWebview(container);

    await waitFor(() => {
      expect(container.querySelector('[data-testid="patterns-section-components"]')).not.toBeNull();
    });

    unmount();
    document.documentElement.removeAttribute("data-page-id");
  });

  it("draws the placeholder for a page this build does not have", async () => {
    const { mountWebview } = await import("../main.js");
    const container = document.createElement("div");

    document.body.append(container);

    const unmount = mountWebview(container, { pageId: "terminal" });

    // An unknown id is a state, not a crash: a panel opened from a newer build
    // or a stale link still has to open and say so.
    await waitFor(() => {
      expect(container.textContent).toContain("terminal");
    });

    unmount();
  });
});
