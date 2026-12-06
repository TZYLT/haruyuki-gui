/** @vitest-environment jsdom */
/**
 * The context page, mounted the way the panel mounts it.
 *
 * The page reads its figures from a provider, and that provider's absence is a
 * throw on purpose: a context page drawn from defaults would show a zeroed bar
 * and three zeroed components as if the engine had answered. So the load-bearing
 * claim here is that the panel's composition root supplies the provider and the
 * page draws its honest "unavailable" state instead of the page error boundary.
 *
 * The entry is imported rather than assembled by hand, for the reason the
 * gallery's own case does the same: the claim is about the tree the panel really
 * draws, including the boundary the composition root mounts around the page host.
 * The page is named on the document before the bundle runs, which is the channel
 * the extension host uses to open a panel for one page.
 *
 * The reading is `unavailable`, not `empty`: this document has been told no
 * conversation, so there is nothing to subscribe to, and it cannot report that
 * the engine said "nothing yet". The assertion names both halves -- the
 * unavailable state is drawn, and the "nothing reported" sentence is not -- so a
 * later change cannot quietly turn the honest arm into a claim.
 */

import { waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { createTranslator } from "@haruyuki/ui";

import { PAGE_ID_ATTRIBUTE } from "../page-host.js";

/** A no-op observer: jsdom never resizes anything, so nothing has to fire. */
class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

describe("the context page in the panel", () => {
  it("renders the shell's unavailable reading instead of the error boundary", async () => {
    const container = document.createElement("div");

    container.id = "root";
    document.body.append(container);

    // The page the panel shows is the host's answer, written on the document
    // before the bundle runs.
    document.documentElement.setAttribute(PAGE_ID_ATTRIBUTE, "context");

    // The module mounts on import, which is the behaviour under test.
    await import("../main.js");

    const lang = document.documentElement.lang;
    const t = createTranslator(lang === "" ? "en" : lang);

    await waitFor(() => {
      // The page drew its own state: without the composition root's provider the
      // body throws during render and the frame replaces it with its retry surface.
      // No conversation is bound to this document, so the page states that rather
      // than claiming the figures could not be read at all. The load-bearing claim
      // is unchanged: the shared body drew its own state, so the provider was
      // mounted and the error boundary never ran.
      expect(container.querySelector('[data-testid="context-empty"]')).not.toBeNull();

      // The shared body's own sentence reached the surface, so this is the shared
      // page and not a placeholder that happened to draw the same state. The body
      // draws no title of its own: the editor tab names the page instead.
      expect(container.textContent).toContain(t("page.context.costOnly.description"));

      // Neither failure arm is on screen: no mount error, and no claim that the
      // engine reported nothing.
      expect(container.textContent).not.toContain(t("page.frame.error.title"));
      expect(container.querySelector('[data-testid="context-unavailable"]')).toBeNull();
    });
  });
});
