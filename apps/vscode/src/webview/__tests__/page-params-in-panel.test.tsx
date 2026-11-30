/** @vitest-environment jsdom */
/**
 * The params a page is shown with, from the document to the page body.
 *
 * A panel is one page in one editor tab, and the page is told which instance it
 * is and where inside itself to start before its bundle runs. Both facts travel
 * on the document -- the page id and the params -- because a page that learned
 * them from a later message would draw its ordinary first view and then move the
 * reader's screen under them.
 *
 * The case drives the real entry and the real conversation page, and reads the
 * one observable the page publishes from its params: the tab title it overrides.
 * That is enough to prove the whole chain, because the title is only reachable
 * through `props.params` -- no message, no feed and no default supplies it.
 */

import { waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { PAGE_ID_ATTRIBUTE } from "../page-host.js";
import { PAGE_PARAMS_ATTRIBUTE } from "../../shared/page-messages.js";

/** A no-op observer: jsdom never resizes anything, so nothing has to fire. */
class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

describe("the params a panel document carries", () => {
  it("reaches the page body, not just the host", async () => {
    const container = document.createElement("div");

    container.id = "root";
    document.body.append(container);

    // The two facts the extension host writes before the bundle runs. The
    // conversation id is one the page would otherwise take from the window, so a
    // title built from it can only come from the params.
    document.documentElement.setAttribute(PAGE_ID_ATTRIBUTE, "conversation");
    document.documentElement.setAttribute(
      PAGE_PARAMS_ATTRIBUTE,
      JSON.stringify({ conversationId: "conv-9", title: "Named Tab" }),
    );

    // The module mounts on import, which is the behaviour under test.
    await import("../main.js");

    await waitFor(() => {
      // The page overrides the tab title from its params, and the panel writes
      // that override where a document can see it.
      expect(document.title).toContain("Named Tab");
    });

    document.documentElement.removeAttribute(PAGE_PARAMS_ATTRIBUTE);
    document.documentElement.removeAttribute(PAGE_ID_ATTRIBUTE);
  });
});
