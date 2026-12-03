/** @vitest-environment jsdom */
/**
 * `/context-pending` in the panel's real composer.
 *
 * The command is a chain: the line the reader types, the shared command table,
 * the transport the extension host injected, and the receipt the page draws. This
 * case drives the whole chain through the panel's real entry, so what it proves is
 * that the composer reaches the host at all -- the difference this change removes
 * was that VS Code injected nothing and the page said it had no route.
 *
 * The two answers are the two ends of the contract: a report the engine produced
 * becomes the existing "changes are waiting" copy, and an engine refusal becomes
 * the existing refusal copy with the engine's own sentence. Neither is a new
 * sentence invented for the panel.
 */

import { waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import {
  CONTEXT_PENDING_REQUEST_KIND,
  CONTEXT_PENDING_RESULT_KIND,
} from "../../shared/context-pending-messages.js";

import { mountPanel, StubResizeObserver } from "./support/panel-document.js";

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

describe("the panel's composer /context-pending", () => {
  it("asks the host and draws the receipt the answer deserves", async () => {
    const panel = await mountPanel();

    await panel.open("agent-alpha", "conv-alpha");

    panel.type("/context-pending");
    panel.submit();

    await waitFor(() => {
      if (panel.sent(CONTEXT_PENDING_REQUEST_KIND).length === 0) {
        throw new Error("the composer posted no pending request");
      }
    });

    const ask = panel.sent(CONTEXT_PENDING_REQUEST_KIND)[0];

    // The page states the conversation it believes it draws; the pair the host
    // acts on is the host's binding, so no agent id may travel from here.
    expect(ask?.["conversationId"]).toBe("conv-alpha");
    expect(ask?.["agentId"]).toBeUndefined();
    expect(typeof ask?.["requestId"]).toBe("string");

    // The engine says a change is registered but not applied.
    panel.deliver({
      kind: CONTEXT_PENDING_RESULT_KIND,
      requestId: ask?.["requestId"],
      answer: {
        kind: "report",
        report: {
          hasSnapshot: true,
          hasPending: true,
          dirty: false,
          memoryReachable: true,
          tools: { changed: false, added: [], removed: [] },
        },
      },
    });

    await waitFor(() => {
      expect(panel.receipt()).toBe(panel.t("page.composer.slashContextPendingFound"));
    });

    // A second ask of the same document, answered by a refusal: the existing copy
    // quotes the engine's own sentence, and nothing about it claims a clean prefix.
    panel.type("/context-pending");
    panel.submit();

    await waitFor(() => {
      if (panel.sent(CONTEXT_PENDING_REQUEST_KIND).length < 2) {
        throw new Error("the composer posted no second pending request");
      }
    });

    const second = panel.sent(CONTEXT_PENDING_REQUEST_KIND)[1];

    panel.deliver({
      kind: CONTEXT_PENDING_RESULT_KIND,
      requestId: second?.["requestId"],
      answer: {
        kind: "refused",
        reason: "this backend keeps no frozen prefix",
        unsupported: false,
      },
    });

    await waitFor(() => {
      expect(panel.receipt()).toBe(
        panel.t("page.composer.slashContextPendingRefused", {
          reason: "this backend keeps no frozen prefix",
        }),
      );
    });
  });
});
