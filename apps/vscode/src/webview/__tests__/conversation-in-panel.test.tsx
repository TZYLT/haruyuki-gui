/** @vitest-environment jsdom */
/**
 * The conversation page, mounted the way the panel mounts it.
 *
 * The page reads `useConversationFeed()`, and the shell has to supply the
 * provider behind it: without one the page draws its "history is unavailable"
 * state, which is the state this change exists to remove from the panel. This
 * case therefore mounts the real entry, publishes the identity the host would
 * publish, fails the first page, retries, receives blocks and then fails an
 * older page -- so what it proves is the chain from a window message to the
 * page's own rendering, not a store tested in isolation.
 *
 * The first-run document opens the conversation page, so the layout the entry
 * reads is the default one; it is written out here rather than imported so the
 * case cannot be broken by a later default that stops opening this tab.
 */

import { fireEvent, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { createTranslator } from "@haruyuki/ui";
import type { Block, LayoutDoc } from "@haruyuki/protocol";

import { resetWebviewApi } from "../bridge.js";
import { applyLayoutChange } from "../layout.js";

/** A no-op observer: jsdom never resizes anything, so nothing has to fire. */
class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Everything the panel posted through its page handle, in order. */
const posted: Record<string, unknown>[] = [];

/**
 * Install the page handle the entry acquires on its first send.
 *
 * @returns the recorder the handle appends to
 */
function installPageHandle(): Record<string, unknown>[] {
  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage(message: unknown): void {
      posted.push(message as Record<string, unknown>);
    },
  }));
  resetWebviewApi();

  return posted;
}

/**
 * A document whose main area is the conversation page.
 *
 * @returns the layout the shell should show
 */
function conversationDocument(): LayoutDoc {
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
          tabs: [{ tabId: "conversation", pageId: "conversation" }],
          activeTabId: "conversation",
        },
      ],
    },
  };
}

/** The one prose block the host parses out of a page. */
const BLOCK: Block = {
  id: "block-1",
  messageId: "m-1",
  runId: null,
  role: "assistant",
  type: "text",
  text: "the engine says hello",
  flavor: "markdown",
  status: "complete",
};

/**
 * Deliver one host message to the panel.
 *
 * @param data the message body
 */
function deliver(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

/**
 * The history requests the panel posted, in order.
 *
 * @returns those messages
 */
function requests(): Record<string, unknown>[] {
  return posted.filter((message) => message["kind"] === "conversation.history.request");
}

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

describe("the conversation page in the panel", () => {
  it("carries an identity to blocks, an engine error to the error state, and a cursor onward", async () => {
    const container = document.createElement("div");

    container.id = "root";
    document.body.append(container);

    installPageHandle();
    applyLayoutChange(conversationDocument());

    // The module mounts on import, which is the behaviour under test.
    await import("../main.js");

    const lang = document.documentElement.lang;
    const t = createTranslator(lang === "" ? "en" : lang);

    // The dock mounts asynchronously, so the page is waited for rather than
    // assumed: before anything is published it is waiting, not unavailable --
    // skeletons are the honest drawing of a host that has not reported yet.
    await waitFor(() => {
      expect(
        container.querySelector(`section[aria-label="${t("page.conversation.title")}"]`),
      ).not.toBeNull();
    });

    deliver({
      kind: "conversation.identity",
      agentId: "a-first",
      conversationId: "default",
    });

    await waitFor(() => {
      expect(requests()).toHaveLength(1);
    });

    const first = requests()[0];

    // The newest page names no cursor.
    expect(first?.["before"]).toBeUndefined();

    // The engine refuses the first page. The page draws its error state with the
    // engine's own sentence, which is the only text that can say why.
    deliver({
      kind: "conversation.history",
      requestId: first?.["requestId"],
      blocks: [],
      hasMore: false,
      cursor: null,
      error: "the engine gave up",
    });

    await waitFor(() => {
      expect(container.textContent).toContain("the engine gave up");
    });

    // The error state's retry is the same verb as "load older": with no cursor it
    // asks for the newest page again.
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === t("page.error.retry"),
    );

    expect(retry).toBeDefined();

    fireEvent.click(retry as HTMLButtonElement);

    await waitFor(() => {
      expect(requests()).toHaveLength(2);
    });

    expect(requests()[1]?.["before"]).toBeUndefined();

    deliver({
      kind: "conversation.history",
      requestId: requests()[1]?.["requestId"],
      blocks: [BLOCK],
      hasMore: true,
      cursor: "m-1",
      error: null,
    });

    await waitFor(() => {
      expect(container.textContent).toContain("the engine says hello");
    });

    // The load-older control is drawn from `hasMore`, not inferred from the
    // blocks: a page that reasoned from the block list would offer it on the last
    // page and hide it on a full one.
    const older = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === t("page.conversation.loadOlder"),
    );

    expect(older).toBeDefined();

    fireEvent.click(older as HTMLButtonElement);

    await waitFor(() => {
      expect(requests()).toHaveLength(3);
    });

    // The next request asks for what precedes the cursor the previous page
    // returned, which is the whole of the paging contract.
    expect(requests()[2]?.["before"]).toBe("m-1");

    deliver({
      kind: "conversation.history",
      requestId: requests()[2]?.["requestId"],
      blocks: [],
      hasMore: false,
      cursor: null,
      error: "the older page failed",
    });

    // A failure while loading older messages keeps what the reader has and puts
    // the engine's own sentence beside the control that caused it.
    await waitFor(() => {
      expect(container.textContent).toContain("the older page failed");
    });

    expect(container.textContent).toContain("the engine says hello");
  });
});
