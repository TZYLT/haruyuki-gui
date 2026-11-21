/** @vitest-environment jsdom */
/**
 * The pattern gallery, mounted the way the panel mounts it.
 *
 * The gallery reads the display preference from the page layer's context, and
 * that context throws outside a provider on purpose: three switches drawn without
 * one would change nothing and look broken rather than misplaced. The shell has
 * to supply the provider, and this case is the evidence that it does -- the
 * gallery's own toolbar appears and the frame's page boundary stays quiet.
 *
 * The entry is imported rather than assembled by hand, for the reason its own
 * suite does the same: the claim is about the tree the panel really draws,
 * including the order its providers are nested in. The first-run document opens
 * the navigation, conversation and tree pages but not the gallery, so this case
 * hands the shell a document that does -- through the same layout seam the frame
 * produces documents on. A user reaches the same tab from the frame's page menu.
 *
 * The gallery draws `Alert` and `ErrorState` specimens of its own, so the
 * boundary is identified by its title rather than by `role="alert"`: every
 * interrupted surface in the catalogue shares that role.
 */

import { waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { createTranslator } from "@haruyuki/ui";
import type { LayoutDoc } from "@haruyuki/protocol";

import { applyLayoutChange } from "../layout.js";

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
 * A document whose main area is the gallery.
 *
 * @returns the layout the shell should show
 */
function galleryDocument(): LayoutDoc {
  return {
    version: 1,
    activePanelId: "main",
    root: {
      type: "split",
      orientation: "horizontal",
      sizes: [0.25, 0.75],
      children: [
        { type: "panel", id: "nav", tabs: [{ tabId: "nav", pageId: "nav" }], activeTabId: "nav" },
        {
          type: "panel",
          id: "main",
          tabs: [{ tabId: "patterns", pageId: "patterns" }],
          activeTabId: "patterns",
        },
      ],
    },
  };
}

describe("the pattern gallery in the panel", () => {
  it("renders its own controls instead of the page error boundary", async () => {
    const container = document.createElement("div");

    container.id = "root";
    document.body.append(container);

    applyLayoutChange(galleryDocument());

    // The module mounts on import, which is the behaviour under test.
    await import("../main.js");

    // The locale the panel resolved, so the boundary's title is read from the
    // catalogue that drew it rather than spelled out here.
    const lang = document.documentElement.lang;
    const t = createTranslator(lang === "" ? "en" : lang);

    await waitFor(() => {
      // The gallery's axis rows are drawn only when `useDisplayPrefs()` found a
      // provider: without one the page throws during render and the frame
      // replaces it with its retry surface.
      expect(container.querySelector('[data-testid="patterns-axis-theme"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="patterns-axis-font-scale"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="patterns-section-components"]')).not.toBeNull();

      // And the retry surface is what used to be drawn here.
      expect(container.textContent).not.toContain(t("page.frame.error.title"));
    });
  });
});
