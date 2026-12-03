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
 * Which page the panel draws is the host's answer, so this case names the
 * conversation on the document before the entry mounts -- the same channel a
 * panel opened for one page uses, and the reason the case cannot be broken by a
 * later default page.
 */

import { fireEvent, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { createTranslator } from "@haruyuki/ui";
import { CONVERSATION_FIXTURE } from "@haruyuki/ui/testing";

import { resetWebviewApi } from "../bridge.js";
import { PAGE_ID_ATTRIBUTE } from "../page-host.js";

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
    // Which page this panel shows is the host's answer, and it arrives on the
    // document; the field reader is the same one the entry uses.
    document.documentElement.setAttribute(PAGE_ID_ATTRIBUTE, "conversation");

    // The module mounts on import, which is the behaviour under test.
    await import("../main.js");

    const lang = document.documentElement.lang;
    const t = createTranslator(lang === "" ? "en" : lang);

    // The page mounts asynchronously, so it is waited for rather than assumed:
    // before anything is published it is waiting, not unavailable --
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
      blocks: CONVERSATION_FIXTURE.blocks,
      hasMore: true,
      cursor: "message-answer",
      error: null,
    });

    await waitFor(() => {
      expect(container.textContent).toContain(
        "One reading column, shared by the desktop dock and the editor panel.",
      );
    });

    // The panel draws the same body the desktop dock does, with the same fixture
    // blocks: one reading column, the end-aligned question, the start-aligned
    // answer and the folded tool card. A panel that mounted a second drawing
    // would show different DOM for the same conversation.
    const reading = container.querySelector<HTMLElement>('[data-testid="conversation-reading"]');

    expect(reading).not.toBeNull();
    expect(reading?.className).toBe("hz-reading");
    // The editor tab names the page, so the body draws no visible title band; the
    // heading stays in the accessibility tree as the shared page's hidden one.
    expect(container.querySelector(".hz-surface__title")).toBeNull();
    expect(container.querySelector(".hz-surface__toolbar")).toBeNull();
    expect(container.querySelector("h1.hz-conversation__screen-reader-title")?.textContent).toBe(
      t("page.conversation.title"),
    );
    expect(
      container.querySelector('[data-block-id="message-question"]')?.getAttribute("data-align"),
    ).toBe("end");
    expect(
      container.querySelector('[data-block-id="message-answer"]')?.getAttribute("data-align"),
    ).toBe("start");

    const card = container.querySelector<HTMLElement>('[data-testid="message-block-tool_call"]');

    expect(card?.getAttribute("data-collapsible")).toBe("true");
    expect(card?.querySelector("pre")).toBeNull();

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
    expect(requests()[2]?.["before"]).toBe("message-answer");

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

    expect(container.textContent).toContain(
      "One reading column, shared by the desktop dock and the editor panel.",
    );
  });
});
