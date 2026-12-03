/**
 * The badge arithmetic: one conversation's figure and one agent's total.
 *
 * Two things are pinned here. First, the total is the sum over the agent's
 * conversations, not a count of anything else. Second, the capped form is a
 * flag that follows the sum, so a page never has to know where the cap is.
 * The per-conversation reader's fallback - approvals counted from the snapshot
 * when no counter is wired - is exercised through the rows that report it.
 */

import { describe, expect, it } from "vitest";

import { createViewSelectors, type SelectorOutcome, type ViewSelectors } from "./view.js";
import { AGENT, FULL } from "./view-test-support.js";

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

describe("view.agentBadges", () => {
  it("sums each agent's conversations", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      badgeOf: (_agentId, conversationId) =>
        conversationId === "conv-1" ? { unread: 3, approvals: 2 } : { unread: 0, approvals: 0 },
    });
    const badges = valueOf(selectors, "view.agentBadges") as readonly {
      agentId: string;
      unread: number;
      approvals: number;
      unreadCapped: boolean;
    }[];

    expect(badges).toHaveLength(1);
    expect(badges[0]?.agentId).toBe(AGENT.agentId);
    expect(badges[0]?.unread).toBe(3);
    expect(badges[0]?.approvals).toBe(2);
    expect(badges[0]?.unreadCapped).toBe(false);
  });

  it("flags the capped form above the cap", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      badgeOf: () => ({ unread: 120, approvals: 0 }),
    });
    const badges = valueOf(selectors, "view.agentBadges") as readonly {
      unread: number;
      unreadCapped: boolean;
    }[];

    expect(badges[0]?.unread).toBe(120 * AGENT.conversations.length);
    expect(badges[0]?.unreadCapped).toBe(true);
  });
});
