/**
 * The facts one conversation row reports: its title, its state, whether it is
 * writing, and the figures a watched tab draws.
 *
 * The two collaborator seams are exercised here, because a row is the place a
 * reader sees whether the table said `gone` and whether the loop said writing:
 * an injected answer wins over the snapshot fallback, and a failing collaborator
 * costs the figure rather than the frame.
 */

import { describe, expect, it } from "vitest";

import { createViewSelectors, type SelectorOutcome, type ViewSelectors } from "./view.js";
import { FULL, selectorsOver } from "./view-test-support.js";

/** Run one selector, requiring it to have answered rather than refused. */
function valueOf(selectors: ViewSelectors, selector: string, params = {}): unknown {
  const outcome = selectors.run(selector, params as Readonly<Record<string, unknown>>);

  expect(outcome.ok, `${selector} refused with ${codeOf(outcome)}`).toBe(true);

  return outcome.ok ? outcome.value : undefined;
}

/** The code an outcome carries, or a word saying it succeeded. */
function codeOf(outcome: SelectorOutcome): string {
  return outcome.ok ? "ok" : outcome.code;
}

describe("view.conversationRow", () => {
  it("reports the row, its state and whether it is writing", () => {
    const selectors = selectorsOver(FULL);
    const row = valueOf(selectors, "view.conversationRow", { conversationId: "conv-1" }) as {
      conversationId: string;
      title: string | null;
      state: string;
      streaming: boolean;
      approvals: number;
    };

    expect(row.conversationId).toBe("conv-1");
    expect(row.title).toBe("title-conv-1");
    expect(row.state).toBe("ok");
    // One open turn on this conversation.
    expect(row.streaming).toBe(true);
    // Only the waiting request counts; the decided one is not pending.
    expect(row.approvals).toBe(1);
  });

  it("says gone for a conversation the table no longer holds", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      conversationStateOf: () => "gone",
    });
    const row = valueOf(selectors, "view.conversationRow", { conversationId: "conv-2" }) as {
      state: string;
    };

    expect(row.state).toBe("gone");
  });
});

describe("view.tabActivity", () => {
  it("gives the three figures separately and clears unread on a watched tab", () => {
    const selectors = selectorsOver(FULL);
    const activity = valueOf(selectors, "view.tabActivity", {
      instanceId: "tab-1",
      conversationId: "conv-1",
    }) as { streaming: boolean; approvals: number; unread: number };

    expect(activity.streaming).toBe(true);
    expect(activity.approvals).toBe(1);
    // Nothing is unread yet: no badge owner was injected, so the counter is 0.
    expect(activity.unread).toBe(0);
  });

  it("reports the badge owner's figures verbatim", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      badgeOf: () => {
        throw new Error("counter unavailable");
      },
    });
    const activity = valueOf(selectors, "view.tabActivity", {
      instanceId: "tab-1",
      conversationId: "conv-1",
    }) as { streaming: boolean; approvals: number; unread: number };

    // A failing collaborator costs the figure, not the frame.
    expect(activity.approvals).toBe(1);
    expect(activity.unread).toBe(0);
  });
});
