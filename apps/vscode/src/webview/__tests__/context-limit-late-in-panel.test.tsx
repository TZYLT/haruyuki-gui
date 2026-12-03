/** @vitest-environment jsdom */
/**
 * A context-window answer that arrives after the panel rebound.
 *
 * The race this case pins is the one a user creates by switching tabs while the
 * engine is still writing: the write belongs to the conversation that was on
 * screen when the command ran, and spending the new conversation's line on it --
 * or painting its receipt there -- would report a change the reader cannot see.
 *
 * The strongest form of the rule is asserted: the late answer must not clear the
 * line the reader has typed into the new binding, and the new binding's own write
 * must still be the one that settles and clears it.
 */

import { waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import {
  CONTEXT_LIMIT_REQUEST_KIND,
  CONTEXT_LIMIT_RESULT_KIND,
} from "../../shared/context-limit-messages.js";

import { mountPanel, StubResizeObserver } from "./support/panel-document.js";

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

describe("a window answer for a conversation the panel left", () => {
  it("does not settle or spend the binding the panel shows now", async () => {
    const panel = await mountPanel();

    await panel.open("agent-alpha", "conv-alpha");

    panel.type("/context-limit 200k");
    panel.submit();

    await waitFor(() => {
      if (panel.sent(CONTEXT_LIMIT_REQUEST_KIND).length === 0) {
        throw new Error("the first binding posted no window request");
      }
    });

    const first = panel.sent(CONTEXT_LIMIT_REQUEST_KIND)[0];

    // The reader switches tab while the engine is still writing the first
    // conversation. The new binding draws its own draft, and the first write is
    // no longer this document's.
    await panel.open("agent-beta", "conv-beta");

    expect(panel.receipt()).toBe("");

    // A line typed into the new binding, before the late answer arrives.
    panel.type("/context-limit 300k");

    // The first binding's applied answer arrives now. It names a request the
    // second binding's transport never minted, so it must be dropped: the line
    // stays, and no receipt is drawn.
    panel.deliver({
      kind: CONTEXT_LIMIT_RESULT_KIND,
      requestId: first?.["requestId"],
      outcome: { kind: "applied" },
    });

    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });

    expect(panel.receipt()).toBe("");
    expect(panel.input().value).toBe("/context-limit 300k");

    // The new binding's own write still settles, and its answer is the one drawn.
    panel.submit();

    await waitFor(() => {
      if (panel.sent(CONTEXT_LIMIT_REQUEST_KIND).length < 2) {
        throw new Error("the new binding posted no window request");
      }
    });

    const second = panel.sent(CONTEXT_LIMIT_REQUEST_KIND)[1];

    expect(second?.["conversationId"]).toBe("conv-beta");
    expect(second?.["tokens"]).toBe(300_000);

    panel.deliver({
      kind: CONTEXT_LIMIT_RESULT_KIND,
      requestId: second?.["requestId"],
      outcome: { kind: "applied" },
    });

    await waitFor(() => {
      expect(panel.receipt()).toBe(
        panel.t("page.composer.slashContextLimitApplied", { limit: 300_000 }),
      );
    });

    await waitFor(() => {
      expect(panel.input().value).toBe("");
    });
  });
});
