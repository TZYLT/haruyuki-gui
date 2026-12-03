/** @vitest-environment jsdom */
/**
 * A pending answer that arrives after the panel rebound.
 *
 * The race this case pins is the one a user creates by switching tabs while the
 * engine is still reading: the report belongs to the conversation that was on
 * screen when the command ran, and painting it after the reader moved would show
 * one conversation's prefix as another's. The receipt may only come from an
 * answer to a request the document minted for the binding it shows now.
 *
 * The case drives the real composer twice, on two bindings, and the second
 * binding's own answer is asserted too: a late answer that is merely ignored
 * must not have swallowed the new request's slot.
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

/** One report, as the host would narrow an engine answer. */
function foundReport(): Record<string, unknown> {
  return {
    kind: "report",
    report: {
      hasSnapshot: true,
      hasPending: true,
      dirty: false,
      memoryReachable: true,
      tools: { changed: false, added: [], removed: [] },
    },
  };
}

describe("a pending answer for a conversation the panel left", () => {
  it("settles nothing on the binding the panel shows now", async () => {
    const panel = await mountPanel();

    await panel.open("agent-alpha", "conv-alpha");

    panel.type("/context-pending");
    panel.submit();

    await waitFor(() => {
      if (panel.sent(CONTEXT_PENDING_REQUEST_KIND).length === 0) {
        throw new Error("the first binding posted no pending request");
      }
    });

    const first = panel.sent(CONTEXT_PENDING_REQUEST_KIND)[0];

    // The reader switches tab while the engine is still reading the first
    // conversation. The panel rebinds, and its own reads are answered.
    await panel.open("agent-beta", "conv-beta");

    expect(panel.receipt()).toBe("");

    // The first binding's answer arrives now. It names a request the second
    // binding's transport never minted, so it is dropped.
    panel.deliver({
      kind: CONTEXT_PENDING_RESULT_KIND,
      requestId: first?.["requestId"],
      answer: foundReport(),
    });

    // Give the listener the same window a real late message would have.
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });

    expect(panel.receipt()).toBe("");

    // The second binding's own ask still works, and its answer is the one drawn:
    // a dropped late answer may not have consumed the slot it belonged to.
    panel.type("/context-pending");
    panel.submit();

    await waitFor(() => {
      if (panel.sent(CONTEXT_PENDING_REQUEST_KIND).length < 2) {
        throw new Error("the new binding posted no pending request");
      }
    });

    const second = panel.sent(CONTEXT_PENDING_REQUEST_KIND)[1];

    expect(second?.["conversationId"]).toBe("conv-beta");

    panel.deliver({
      kind: CONTEXT_PENDING_RESULT_KIND,
      requestId: second?.["requestId"],
      answer: {
        kind: "report",
        report: {
          hasSnapshot: true,
          hasPending: false,
          dirty: false,
          memoryReachable: true,
          tools: { changed: false, added: [], removed: [] },
        },
      },
    });

    await waitFor(() => {
      expect(panel.receipt()).toBe(panel.t("page.composer.slashContextPendingNone"));
    });
  });
});
