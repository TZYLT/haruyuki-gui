// @vitest-environment jsdom
/**
 * The attachment send path, from the editor panel's real entry (the module that
 * mounts the whole webview), against the shared attachment and draft fixtures.
 *
 * What this file grades
 *   A fresh panel's document names no pair; the owner arrives as a host message
 *   when the hosting window adopts one. The attach control needs that owner, the
 *   chosen file must cross the posted channel, and the receipt decides whether
 *   the tray and the draft are cleared or kept. The desktop regression drives the
 *   same fixture through its own transport; both compare the same visible name
 *   and the same retained state.
 *
 * Why the real entry rather than a mounted provider
 *   The owner is exactly the fact the shell supplies, so a case that handed the
 *   provider an agent could not tell a shell that wires the owner from one that
 *   does not.
 *
 * The chain every case walks
 *   no page params -> host publishes the trusted pair -> attach control -> a real
 *   `File` -> the posted `conversation.send` payload -> the host's receipt ->
 *   the visible tray and composer. Each case uses its own conversation id, so the
 *   document's attachment memory cannot carry one case's files into the next.
 */

import { fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import { ATTACHMENT_FIXTURE, CONVERSATION_FIXTURE, DRAFT_FIXTURE } from "@haruyuki/ui/testing";

import { resetWebviewApi } from "../bridge.js";
import { PAGE_PARAMS_ATTRIBUTE } from "../../shared/page-messages.js";
import { PAGE_ID_ATTRIBUTE } from "../page-host.js";

/** A no-op observer: jsdom never resizes anything, so nothing has to fire. */
class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Every message this page posted towards the host. */
const posted: Record<string, unknown>[] = [];

/** The panel's root container, once the entry mounted into it. */
let root: HTMLElement;

/** The history and draft requests already answered, by request id. */
const answered = new Set<unknown>();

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

/** Answer every unanswered history request with an empty settled page. */
function answerHistory(): void {
  for (const message of posted) {
    if (message["kind"] !== "conversation.history.request") continue;

    const requestId = message["requestId"];

    if (answered.has(requestId)) continue;

    answered.add(requestId);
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

/** Answer every unanswered draft read with the shared draft. */
function answerDrafts(): void {
  for (const message of posted) {
    if (message["kind"] !== "draft.read") continue;

    const requestId = message["requestId"];

    if (answered.has(requestId)) continue;

    answered.add(requestId);
    deliver({ kind: "draft.read.result", requestId, text: DRAFT_FIXTURE });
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

/** The composer's box. */
function textarea(): HTMLTextAreaElement | null {
  return root.querySelector("textarea");
}

/** The composer's send button. */
function sendButton(): HTMLButtonElement | null {
  return root.querySelector('button[aria-label="Send"]');
}

/** One text file, as the shared fixture spells it. */
function fixtureFile(): File {
  return new File([ATTACHMENT_FIXTURE.text], ATTACHMENT_FIXTURE.name, {
    type: ATTACHMENT_FIXTURE.mimeType,
  });
}

/**
 * Publish the trusted pair and settle the reads the page's first paint makes.
 *
 * @param conversationId the conversation this case's panel shows
 */
async function open(conversationId: string): Promise<void> {
  deliver({
    kind: "conversation.identity",
    agentId: CONVERSATION_FIXTURE.agentId,
    conversationId,
  });

  await waitFor(() => {
    expect(fileInput()).not.toBeNull();
  });
  await waitFor(() => {
    expect(textarea()).not.toBeNull();
  });

  answerHistory();
  answerDrafts();

  await waitFor(() => {
    expect(textarea()?.disabled).toBe(false);
  });
}

/** Choose the shared file through the page's own native control. */
async function chooseFile(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const input = fileInput();

  if (input === null) throw new Error("the attach control was not drawn");

  await user.upload(input, fixtureFile());
  await waitFor(() => {
    expect(root.textContent).toContain(ATTACHMENT_FIXTURE.name);
  });
}

/**
 * Confirm the text attachment's previewed body.
 *
 * The tray's own checkbox, named by its container: the footer now draws a display
 * switch as well, and a bare `input[type="checkbox"]` would confirm that one
 * instead of the tray.
 */
async function confirmFile(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const confirm = root.querySelector<HTMLElement>(".hz-attachment-tray__confirm input");

  if (confirm === null) throw new Error("the attachment confirmation was not drawn");

  await user.click(confirm);
}

beforeAll(async () => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);

  root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  installPageHandle();

  // An ordinary fresh open: the host named the page and wrote no pair on the
  // document. The pair arrives later, as a host message.
  document.documentElement.setAttribute(PAGE_ID_ATTRIBUTE, "conversation");
  document.documentElement.removeAttribute(PAGE_PARAMS_ATTRIBUTE);

  await import("../main.js");

  await waitFor(() => {
    expect(root.querySelector("section")).not.toBeNull();
  });
});

describe("the editor shell's attachment send", () => {
  it("draws the attach control once the host publishes the trusted pair, with no page params", async () => {
    // The document names no pair, so no owner is known yet and the control that
    // needs one is not drawn. This is the ordinary fresh panel.
    expect(document.documentElement.getAttribute(PAGE_PARAMS_ATTRIBUTE)).toBeNull();
    expect(fileInput()).toBeNull();

    await open(`${CONVERSATION_FIXTURE.conversationId}-control`);

    // The host's published pair is the owner the control attaches files to.
    expect(fileInput()?.type).toBe("file");
    expect(sendButton()).not.toBeNull();
  });

  it("carries the shared file to the host and clears the tray on a stored receipt", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const conversationId = `${CONVERSATION_FIXTURE.conversationId}-stored`;

    await open(conversationId);
    await chooseFile(user);
    await confirmFile(user);

    const box = textarea();

    if (box === null) throw new Error("the composer was not drawn");

    fireEvent.change(box, { target: { value: DRAFT_FIXTURE } });

    const button = sendButton();

    if (button === null) throw new Error("the send button was not drawn");

    const before = sends().length;

    await user.click(button);

    await waitFor(() => {
      expect(sends().length).toBe(before + 1);
    });

    const request = sends()[before];

    if (request === undefined) throw new Error("the send was not posted");

    // The payload names the file the reader chose, with the body the preview
    // showed: the host stores what it was sent, not what the page happened to
    // draw.
    expect(request["text"]).toBe(DRAFT_FIXTURE);
    expect(request["attachments"]).toEqual([
      {
        kind: "text",
        name: ATTACHMENT_FIXTURE.name,
        mimeType: ATTACHMENT_FIXTURE.mimeType,
        text: ATTACHMENT_FIXTURE.text,
      },
    ]);

    deliver({
      kind: "conversation.send.result",
      callId: request["callId"],
      outcome: { kind: "accepted" },
      attachmentStored: true,
    });

    // The host owns the stored draft when the page is live, so the clear the
    // reader sees is the host's empty snapshot after the accepted send.
    deliver({ kind: "draft.snapshot", conversationId, revision: 1, text: "" });

    await waitFor(() => {
      expect(textarea()?.value).toBe("");
      expect(root.textContent).not.toContain(ATTACHMENT_FIXTURE.name);
    });
  });

  it("keeps the file and the draft when the send is refused", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const conversationId = `${CONVERSATION_FIXTURE.conversationId}-refused`;
    const reason = "the engine refused the message";

    await open(conversationId);
    await chooseFile(user);
    await confirmFile(user);

    const box = textarea();

    if (box === null) throw new Error("the composer was not drawn");

    fireEvent.change(box, { target: { value: DRAFT_FIXTURE } });

    const button = sendButton();

    if (button === null) throw new Error("the send button was not drawn");

    const before = sends().length;

    await user.click(button);

    await waitFor(() => {
      expect(sends().length).toBe(before + 1);
    });

    const request = sends()[before];

    if (request === undefined) throw new Error("the send was not posted");

    deliver({
      kind: "conversation.send.result",
      callId: request["callId"],
      outcome: { kind: "failed", reason },
    });

    // A refusal is not a send: the file and the text the reader chose are still
    // theirs, and the reason is on screen.
    await waitFor(() => {
      expect(root.textContent).toContain(reason);
    });
    expect(root.textContent).toContain(ATTACHMENT_FIXTURE.name);
    expect(textarea()?.value).toBe(DRAFT_FIXTURE);
  });
});
