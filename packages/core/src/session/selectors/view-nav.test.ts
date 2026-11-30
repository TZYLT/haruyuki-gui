/**
 * The navigation rows the view hands the rail.
 *
 * The order is the navigation builder's, and this suite pins what the view
 * feeds it: the rows in the agent's engine order, the pinned ids as an input,
 * the engine order kept inside each half, and the state a departed conversation
 * keeps instead of disappearing. The badge each row draws is exercised here
 * too, because a row carries the sum and the capped flag as its owner reported
 * them - the page never adds the parts itself.
 */

import { describe, expect, it } from "vitest";

import { createViewSelectors, type SelectorOutcome, type ViewSelectors } from "./view.js";
import { AGENT, FULL, selectorsOver } from "./view-test-support.js";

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

describe("view.nav", () => {
  it("hoists the pinned rows and keeps the engine's order inside each half", () => {
    const selectors = selectorsOver(FULL);
    const view = valueOf(selectors, "view.nav", {
      agentId: AGENT.agentId,
      pinned: ["conv-2"],
      hasMore: false,
    }) as { rows: readonly { conversationId: string; pinned: boolean }[]; hasMore: boolean };

    // Pinned first, then the rest, neither half re-sorted: the engine owns the
    // order and a second sort would disagree with its tie-breaking.
    expect(view.rows.map((row) => row.conversationId)).toEqual(["conv-2", "conv-1", "conv-3"]);
    expect(view.rows.map((row) => row.pinned)).toEqual([true, false, false]);
    expect(view.hasMore).toBe(false);
  });

  it("carries the badge as a sum and lets the row show the capped form", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      badgeOf: () => ({ unread: 120, approvals: 0, badge: 120, badgeCapped: true }),
    });
    const view = valueOf(selectors, "view.nav", {
      agentId: AGENT.agentId,
      pinned: [],
      hasMore: false,
    }) as { rows: readonly { badge: number; badgeCapped: boolean }[] };

    // The page displays this figure; it never adds the two parts itself.
    expect(view.rows[0]?.badge).toBe(120);
    expect(view.rows[0]?.badgeCapped).toBe(true);
  });

  it("marks a conversation that left the list instead of dropping it", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      conversationStateOf: (conversationId) => (conversationId === "conv-2" ? "gone" : "ok"),
    });
    const view = valueOf(selectors, "view.nav", {
      agentId: AGENT.agentId,
      pinned: [],
      hasMore: false,
    }) as { rows: readonly { conversationId: string; problem: string | null }[] };

    expect(view.rows.map((row) => row.conversationId)).toContain("conv-2");
    expect(view.rows.find((row) => row.conversationId === "conv-2")?.problem).toBe(
      "conversation-gone",
    );
  });

  it("answers with an empty list for an agent nobody has heard of", () => {
    const selectors = selectorsOver(FULL);
    const view = valueOf(selectors, "view.nav", {
      agentId: "agent-missing",
      pinned: [],
      hasMore: false,
    }) as { rows: readonly unknown[]; hasMore: boolean };

    expect(view.rows).toEqual([]);
    expect(view.hasMore).toBe(false);
  });
});
