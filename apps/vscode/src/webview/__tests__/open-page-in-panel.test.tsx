/** @vitest-environment jsdom */
/**
 * A page's request for another page, from the command to the host.
 *
 * The panel draws one page in one editor tab, so `/context` and `/usage` are
 * commands that ask for a second tab rather than a second view: the page's own
 * verb is `openPage`, and the shell's job is to get that request to the extension
 * side, which is the only side that can create a tab.
 *
 * These cases drive the real entry, the real composer and the real command table,
 * because "the request left" is a property of what the shell did with a keystroke
 * rather than of a callback that was wired. The params are asserted too: a request
 * that arrived without its section would open the page and land the reader at the
 * top of it, which is the one thing the command exists to avoid.
 */

import { act, fireEvent, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { resetWebviewApi } from "../bridge.js";
import { PAGE_ID_ATTRIBUTE } from "../page-host.js";
import { PAGE_OPEN_KIND } from "../../shared/page-messages.js";

/** A no-op observer: jsdom never resizes anything, so nothing has to fire. */
class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Everything the panel posted through its page handle, in order. */
let posted: Record<string, unknown>[] = [];

/**
 * Install the page handle the entry acquires on its first send.
 *
 * @returns the recorder the handle appends to
 */
function installPageHandle(): Record<string, unknown>[] {
  posted = [];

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
 * The page requests the panel posted, in order.
 *
 * @returns those messages
 */
function requests(): Record<string, unknown>[] {
  return posted.filter((message) => message["kind"] === PAGE_OPEN_KIND);
}

/**
 * Mount the entry with the conversation page on the document.
 *
 * The module mounts on import, so every case mounts it again from a fresh module
 * registry: the entry's own state is module state, and a case that reused the
 * previous mount would be asserting on a tree the previous case built.
 *
 * @param conversationId the conversation the host says this tab shows
 * @returns the container the page was drawn into
 */
async function mountConversation(conversationId: string): Promise<HTMLElement> {
  const container = document.createElement("div");

  container.id = "root";
  document.body.append(container);

  installPageHandle();
  document.documentElement.setAttribute(PAGE_ID_ATTRIBUTE, "conversation");

  // The module mounts on import, which is the behaviour under test.
  await import("../main.js");

  // The import only schedules the mount. Wait for the mount's passive effects to
  // flush before anything is delivered: the listener that answers a host message
  // is installed in an effect, so a message sent in between is dropped rather
  // than deferred, and the draft it carried never reaches the composer.
  await act(async () => {});

  // The box also has to exist before anything can be delivered to it. This poll
  // only proves the render committed; a box in the DOM is not the same as the
  // effect listener being installed, so the flush above has to come first.
  await waitFor(() => {
    expect(container.querySelector('[data-testid="composer-input"]')).not.toBeNull();
  });

  deliver({ kind: "conversation.identity", agentId: "agent-1", conversationId });

  return container;
}

/**
 * Put one line in the composer and send it, the way the reader does.
 *
 * The draft arrives from the host, which is where a panel's box gets its text
 * from: the snapshot is the message a reopened panel is handed its unsent line
 * with, so this is the same path a real editor takes.
 *
 * @param conversationId the conversation the draft belongs to
 * @param text the line to send
 * @param revision the draft revision, which the panel only accepts forwards
 */
async function send(conversationId: string, text: string, revision: number): Promise<void> {
  deliver({ kind: "draft.snapshot", conversationId, revision, text });

  await waitFor(() => {
    const input = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]');

    expect(input?.value).toBe(text);
  });

  fireEvent.click(document.querySelector('[data-testid="composer-send"]') as HTMLElement);
}

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

beforeEach(() => {
  document.body.innerHTML = "";
  document.documentElement.removeAttribute(PAGE_ID_ATTRIBUTE);
  // A fresh registry per case, so the entry mounts again rather than answering
  // from the previous case's module state.
  vi.resetModules();
});

describe("a page asking for another page", () => {
  it("posts the context page with the section /usage named", async () => {
    await mountConversation("conv-1");

    await send("conv-1", "/usage", 1);

    await waitFor(() => {
      expect(requests()).toEqual([
        {
          kind: PAGE_OPEN_KIND,
          pageId: "context",
          params: { conversationId: "conv-1", agentId: "agent-1", section: "usage" },
        },
      ]);
    });

    // A reading command is not a message: the engine is never asked for anything,
    // so the only thing that left the document is the page request.
    expect(posted.filter((message) => message["kind"] === "conversation.send")).toEqual([]);
  });

  it("posts the context page with no section for /context", async () => {
    await mountConversation("conv-1");

    await send("conv-1", "/context", 1);

    await waitFor(() => {
      // The conversation binds the tab; the section is absent because `/context`
      // asks for the page's ordinary first view rather than for a place in it.
      expect(requests()).toEqual([
        {
          kind: PAGE_OPEN_KIND,
          pageId: "context",
          params: { conversationId: "conv-1", agentId: "agent-1" },
        },
      ]);
    });
  });

  it("opens the provider section for /config connect with a fresh request", async () => {
    await mountConversation("conv-1");

    await send("conv-1", "/config connect", 1);
    await waitFor(() => {
      expect(requests()).toEqual([
        {
          kind: PAGE_OPEN_KIND,
          pageId: "settings",
          params: { section: "providers", request: expect.any(String) },
        },
      ]);
    });

    await send("conv-1", "/config connect", 2);
    await waitFor(() => expect(requests()).toHaveLength(2));
    expect(requests()[1]).not.toEqual(requests()[0]);
    expect(posted.filter((message) => message["kind"] === "conversation.send")).toEqual([]);
  });
});
