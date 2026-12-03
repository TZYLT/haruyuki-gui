/**
 * The panel's conversation document, mounted the way the extension host mounts it.
 *
 * A composer command is not proved by calling the transport: the line the reader
 * types, the command table that recognises it, the transport the host injected
 * and the receipt the page draws are one chain, and a case that started at the
 * transport would skip the two ends. This harness therefore drives the real
 * entry -- `../main.js`, which mounts the panel the host fills -- and hands the
 * test only the verbs a reader has: type a line, submit it, read the receipt.
 *
 * It is a support module rather than a test file so the three composer cases can
 * each own their document. The entry mounts on import and every panel document
 * owns one message listener, so a second case in one file would find the first
 * case's listener still on the window; a per-file import gives each case a fresh
 * registry, which is the same reason the other panel suites are one document
 * each.
 */

import { fireEvent, waitFor } from "@testing-library/react";

import { createTranslator } from "@haruyuki/ui";

import { resetWebviewApi } from "../../bridge.js";
import { PAGE_ID_ATTRIBUTE } from "../../page-host.js";

/** A no-op observer: jsdom never resizes anything, so nothing has to fire. */
export class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** One mounted panel document and the verbs a reader has in it. */
export interface PanelDocument {
  /** The element the panel renders into. */
  readonly container: HTMLElement;
  /** Every message the document posted towards the extension host, in order. */
  readonly posted: Record<string, unknown>[];
  /** The page's translator, so assertions read the copy the page draws. */
  readonly t: ReturnType<typeof createTranslator>;
  /** Deliver one host message into the document. */
  deliver(data: unknown): void;
  /**
   * Bind the document to a conversation and settle the reads its first paint
   * makes, so the composer is ready for a line.
   *
   * @param agentId the agent the host confirmed
   * @param conversationId the conversation the host confirmed
   */
  open(agentId: string, conversationId: string): Promise<void>;
  /** The composer's textarea. */
  input(): HTMLTextAreaElement;
  /** Type one line into the composer. */
  type(value: string): void;
  /** Submit the line the composer holds, as Enter does. */
  submit(): void;
  /** The receipt the page is drawing, or the empty string when it draws none. */
  receipt(): string;
  /** Every message the document posted of one kind, in order. */
  sent(kind: string): Record<string, unknown>[];
}

/**
 * Install one panel document and mount the real entry into it.
 *
 * @param pageId the page the host wrote on the document before the bundle ran
 * @returns the document and the verbs above
 */
export async function mountPanel(pageId = "conversation"): Promise<PanelDocument> {
  const container = document.createElement("div");

  container.id = "root";
  document.body.append(container);

  const posted: Record<string, unknown>[] = [];

  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage(message: unknown): void {
      posted.push(message as Record<string, unknown>);
    },
    getState: () => ({}),
    setState: () => undefined,
  }));
  resetWebviewApi();

  document.documentElement.setAttribute(PAGE_ID_ATTRIBUTE, pageId);

  // The module mounts on import, which is the behaviour under test. The render
  // is asynchronous, and the transport installs its window listener during it,
  // so a message delivered before the first paint would reach nobody.
  await import("../../main.js");

  await waitFor(() => {
    if (container.children.length === 0) throw new Error("the panel has not rendered");
  });

  const lang = document.documentElement.lang;
  const t = createTranslator(lang === "" ? "en" : lang);

  const delivered = new Set<string>();

  function deliver(data: unknown): void {
    window.dispatchEvent(new MessageEvent("message", { data }));
  }

  /** Answer every draft read the page has asked and not yet heard back about. */
  function answerDrafts(): void {
    for (const message of posted) {
      if (message["kind"] !== "draft.read") continue;

      const requestId = message["requestId"];

      if (typeof requestId !== "string" || delivered.has(requestId)) continue;

      delivered.add(requestId);
      deliver({ kind: "draft.read.result", requestId, text: "" });
    }
  }

  const sent = (kind: string): Record<string, unknown>[] =>
    posted.filter((message) => message["kind"] === kind);

  const panel: PanelDocument = {
    container,
    posted,
    t,
    deliver,
    sent,

    async open(agentId: string, conversationId: string): Promise<void> {
      const before = sent("conversation.history.request").length;

      deliver({ kind: "conversation.identity", agentId, conversationId });

      await waitFor(() => {
        if (sent("conversation.history.request").length <= before) {
          throw new Error("the panel asked for no history after the binding");
        }
      });

      const request = sent("conversation.history.request").at(-1);

      deliver({
        kind: "conversation.history",
        requestId: request?.["requestId"],
        blocks: [],
        hasMore: false,
        cursor: null,
        error: null,
      });

      answerDrafts();

      await waitFor(() => {
        if (panel.input().readOnly) throw new Error("the composer is still read-only");
      });
    },

    input(): HTMLTextAreaElement {
      const input = container.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]');

      if (input === null) throw new Error("the composer did not mount");

      return input;
    },

    type(value: string): void {
      fireEvent.change(panel.input(), { target: { value } });
    },

    submit(): void {
      fireEvent.keyDown(panel.input(), { key: "Enter" });
    },

    receipt(): string {
      return (
        container.querySelector('[data-testid="conversation-context"] [role="status"]')
          ?.textContent ?? ""
      );
    },
  };

  return panel;
}
