// @vitest-environment jsdom
/**
 * The attach control on the panel's ordinary, no-params page.
 *
 * A fresh panel follows the window: its document names no pair, and the pair
 * arrives as a host message when the hosting window adopts one. The page's attach
 * control needs an owner for the conversation it is showing, and the shell is the
 * only place that knows it -- so this drives the real entry (the module mounts the
 * whole webview) with no page params at all, publishes the host's identity, and
 * then exercises the native file input, the send that carries the file, and the
 * two ways that send can end.
 */

import { fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import { resetWebviewApi } from "../bridge.js";
import { PAGE_ID_ATTRIBUTE } from "../page-host.js";
import { PAGE_PARAMS_ATTRIBUTE } from "../../shared/page-messages.js";

/** A no-op observer: jsdom never resizes anything, so nothing has to fire. */
class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Everything the panel posted through its page handle, in order. */
const posted: Record<string, unknown>[] = [];

/** The panel's root container, once the entry mounted into it. */
let root: HTMLElement;

/** Install the page handle the entry acquires on its first send. */
function installPageHandle(): void {
  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage(message: unknown): void {
      posted.push(message as Record<string, unknown>);
    },
    getState: () => ({}),
    setState: () => undefined,
  }));
  resetWebviewApi();
}

/** Deliver one host message to the panel. */
function deliver(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

/** The history requests already answered, by request id. */
const answeredHistory = new Set<unknown>();

/**
 * Answer every unanswered history request with an empty settled page.
 *
 * The composer is disabled while the page is loading; a case that wants to type
 * has to let the host's history answer land first.
 */
function answerHistory(): void {
  for (const message of posted) {
    if (message["kind"] !== "conversation.history.request") continue;

    const requestId = message["requestId"];

    if (answeredHistory.has(requestId)) continue;

    answeredHistory.add(requestId);
    deliver({
      kind: "conversation.history",
      requestId,
      blocks: [],
      hasMore: false,
      cursor: null,
      error: null,
    });
  }
}

/** The sends the panel posted, in order. */
function sends(): Record<string, unknown>[] {
  return posted.filter((message) => message["kind"] === "conversation.send");
}

/** The page's own native file input, once the attach control is drawn. */
function fileInput(): HTMLInputElement | null {
  return root.querySelector('input[type="file"]');
}

/** The composer's box, which the panel draws while it shows a conversation. */
function textarea(): HTMLTextAreaElement | null {
  return root.querySelector("textarea");
}

/** The composer's send button. */
function sendButton(): HTMLButtonElement | null {
  return root.querySelector('button[aria-label="Send"]');
}

/** A PNG header stating a legal size; only the header is read, not the pixels. */
function imageFile(name: string): File {
  const bytes = new Uint8Array(33);
  const view = new DataView(bytes.buffer);

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, 40);
  view.setUint32(20, 30);
  bytes.set([8, 6, 0, 0, 0], 24);

  return new File([bytes], name, { type: "image/png" });
}

beforeAll(async () => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);

  root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  installPageHandle();

  // An ordinary fresh open: the host named the page, and wrote no pair on the
  // document. The pair arrives later, on the host's message.
  document.documentElement.setAttribute(PAGE_ID_ATTRIBUTE, "conversation");
  document.documentElement.removeAttribute(PAGE_PARAMS_ATTRIBUTE);

  await import("../main.js");
});

describe("the attach control on a panel opened without a pair", () => {
  it("draws the native input once the host publishes the trusted pair", async () => {
    await waitFor(() => {
      expect(root.querySelector("section")).not.toBeNull();
    });

    // No owner is known yet, so the control that needs one is not drawn.
    expect(fileInput()).toBeNull();

    deliver({ kind: "conversation.identity", agentId: "agent-trusted", conversationId: "default" });

    await waitFor(() => {
      expect(fileInput()).not.toBeNull();
    });
    expect(fileInput()?.type).toBe("file");

    // The composer is there too: the attach control is drawn beside it, not
    // instead of it. Its box is disabled until the host answers the page's first
    // history request, so that answer is delivered here.
    await waitFor(() => {
      expect(textarea()).not.toBeNull();
    });
    answerHistory();
    await waitFor(() => {
      expect(textarea()?.disabled).toBe(false);
    });
    expect(sendButton()).not.toBeNull();
  });

  it("carries the attachment to the host and clears it only on a stored receipt", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const input = fileInput();

    if (input === null) throw new Error("the attach control was not drawn");

    await user.upload(input, imageFile("shot.png"));
    await waitFor(() => {
      expect(root.textContent).toContain("shot.png");
    });

    answerHistory();
    await waitFor(() => {
      expect(textarea()?.disabled).toBe(false);
    });

    const box = textarea();

    if (box === null) throw new Error("the composer was not drawn");

    fireEvent.change(box, { target: { value: "hello with a picture" } });

    const button = sendButton();

    if (button === null) throw new Error("the send button was not drawn");

    await user.click(button);

    await waitFor(() => {
      expect(sends()).toHaveLength(1);
    });

    const sent = sends()[0];

    if (sent === undefined) throw new Error("the send was not posted");

    expect(sent["text"]).toBe("hello with a picture");
    expect(sent["attachments"]).toEqual([
      expect.objectContaining({ kind: "image", name: "shot.png", mimeType: "image/png" }),
    ]);

    deliver({
      kind: "conversation.send.result",
      callId: sent["callId"],
      outcome: { kind: "accepted" },
      attachmentStored: true,
    });

    // The host owns the stored draft when the page is live, so the clear the
    // reader sees is the host's empty snapshot after the accepted send.
    deliver({ kind: "draft.snapshot", conversationId: "default", revision: 1, text: "" });

    await waitFor(() => {
      expect(textarea()?.value).toBe("");
      expect(root.textContent).not.toContain("shot.png");
    });
  });

  it("keeps the draft and the file when the send fails", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const input = fileInput();

    if (input === null) throw new Error("the attach control was not drawn");

    await user.upload(input, imageFile("kept.png"));
    await waitFor(() => {
      expect(root.textContent).toContain("kept.png");
    });

    answerHistory();
    await waitFor(() => {
      expect(textarea()?.disabled).toBe(false);
    });

    const box = textarea();

    if (box === null) throw new Error("the composer was not drawn");

    fireEvent.change(box, { target: { value: "keep this draft" } });

    const button = sendButton();

    if (button === null) throw new Error("the send button was not drawn");

    await user.click(button);

    await waitFor(() => {
      expect(sends()).toHaveLength(2);
    });

    const sent = sends()[1];

    if (sent === undefined) throw new Error("the send was not posted");

    deliver({
      kind: "conversation.send.result",
      callId: sent["callId"],
      outcome: { kind: "failed", reason: "The engine refused the message." },
    });

    await waitFor(() => {
      expect(textarea()?.value).toBe("keep this draft");
    });
    // The file was not sent, so it is still the reader's to retry with.
    expect(root.textContent).toContain("kept.png");
  });

  it("keeps the control after the pair moves and sends under the new pair", async () => {
    const user = userEvent.setup({ applyAccept: false });

    deliver({ kind: "conversation.identity", agentId: "agent-second", conversationId: "other" });

    await waitFor(() => {
      expect(fileInput()).not.toBeNull();
    });
    answerHistory();

    const input = fileInput();

    if (input === null) throw new Error("the attach control was not drawn");

    await user.upload(input, imageFile("second.png"));
    await waitFor(() => {
      expect(root.textContent).toContain("second.png");
    });

    answerHistory();
    await waitFor(() => {
      expect(textarea()?.disabled).toBe(false);
    });

    const box = textarea();

    if (box === null) throw new Error("the composer was not drawn");

    fireEvent.change(box, { target: { value: "after the move" } });

    const button = sendButton();

    if (button === null) throw new Error("the send button was not drawn");

    await user.click(button);

    await waitFor(() => {
      expect(sends()).toHaveLength(3);
    });

    const sent = sends()[2];

    if (sent === undefined) throw new Error("the send was not posted");

    // The page's owner is the shell's current pair: the send carries the file the
    // page accepted under that pair, and it reaches the host.
    expect(sent["attachments"]).toEqual([
      expect.objectContaining({ kind: "image", name: "second.png" }),
    ]);
  });
});
