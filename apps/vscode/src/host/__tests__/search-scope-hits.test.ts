/**
 * What a settled search answer must still prove before it is drawn or opened.
 *
 * The cases pin the three questions this re-check answers:
 *
 * 1. **An answer belongs to one activation and one scope.** A reading produced
 *    under another home, another child generation or another applied scope is
 *    refused whole, with the host's sentence, rather than drawn as if it were
 *    about the engine now in force.
 * 2. **A row outside the applied scope is subtracted, never shown.** The row's
 *    agent is not one this search covers, so it is dropped and counted in the
 *    reading's hidden counter; an unreadable row is counted as unattributed.
 * 3. **A row is re-checked before anything opens.** The four questions -- ids,
 *    activation, scope, coverage -- run first, and the committed opener is
 *    called only when all four agree. A stale or out-of-scope row is refused
 *    with a sentence that names it.
 *
 * The dropped-row case is the mutation check for claim 2: deleting the
 * `searchScopeCovers` guard in `filterSearchScopeReading` keeps the foreign row
 * in the reading and turns that case red.
 */

import { describe, expect, it, vi, type Mock } from "vitest";

import type { SearchHitOpenOutcome } from "../search-hit-open.js";
import {
  checkSearchScopeHit,
  filterSearchScopeReading,
  openScopedSearchHit,
  readSearchScopeHit,
  readSearchScopeResultTarget,
  type ScopedHitOpenPorts,
  type SearchScopeAnswerContext,
  type SearchScopeFacts,
  type SearchScopeHitTarget,
  type SearchScopeReading,
} from "../search-scope-hits.js";

/** The home every answer in this file was produced in. */
const HOME = "J:/engine-home";

/** The scope the widened search was asked under. */
const SCOPE = { kind: "restricted", agentIds: ["agent-a", "agent-b"] } as const;

/** The activation and scope the answer belongs to. */
const CONTEXT: SearchScopeAnswerContext = { scope: SCOPE, home: HOME, generation: 4 };

/** The same facts still in force. */
const FACTS: SearchScopeFacts = { scope: SCOPE, home: HOME, generation: 4 };

/**
 * One result row, shaped like the shared action's decoded hit.
 *
 * @param agentId the agent the row names
 * @param messageId the message the row names
 * @returns the row
 */
function hit(agentId: string, messageId = `message-${agentId}`): unknown {
  return {
    triple: { agentId, conversationId: `conversation-${agentId}`, messageId },
    createdAt: "2026-01-01T00:00:00.000Z",
    snippet: `body of ${messageId}`,
  };
}

/**
 * One open frame, shaped like the document posts it: the three ids at the top.
 *
 * @param agentId the agent the row names
 * @param messageId the message the row names
 * @returns the frame
 */
function openFrame(agentId: string, messageId = `message-${agentId}`): unknown {
  return { agentId, conversationId: `conversation-${agentId}`, messageId };
}

/**
 * One reading, with the counters a settled reading carries.
 *
 * @param hits the rows to carry
 * @returns the reading
 */
function readingOf(hits: readonly unknown[]): SearchScopeReading & { readonly empty: boolean } {
  return { hits, hidden: 0, unattributed: 0, empty: hits.length === 0 };
}

describe("reading the row identity", () => {
  it("reads the triple a decoded result row carries", () => {
    expect(readSearchScopeResultTarget(hit("agent-a", "message-1"))).toEqual({
      agentId: "agent-a",
      conversationId: "conversation-agent-a",
      messageId: "message-1",
    });
  });

  it("reads the triple an open frame names at its top level", () => {
    expect(
      readSearchScopeHit({
        agentId: "agent-a",
        conversationId: "conversation-1",
        messageId: "message-1",
      }),
    ).toEqual({ agentId: "agent-a", conversationId: "conversation-1", messageId: "message-1" });
  });

  it("answers null for a row that cannot prove all three ids", () => {
    expect(readSearchScopeResultTarget({ triple: { agentId: "agent-a" } })).toBeNull();
    expect(
      readSearchScopeResultTarget({
        triple: { agentId: "  ", conversationId: "c", messageId: "m" },
      }),
    ).toBeNull();
    expect(
      readSearchScopeHit({ agentId: "agent-a", conversationId: "", messageId: "m" }),
    ).toBeNull();
    expect(readSearchScopeHit(null)).toBeNull();
  });
});

describe("a settled reading", () => {
  it("keeps the rows the applied scope covers and drops the rest", () => {
    const reading = readingOf([hit("agent-a"), hit("agent-c"), hit("agent-b")]);
    const filtered = filterSearchScopeReading(reading, CONTEXT, FACTS);

    if (filtered.status !== "kept") throw new Error("expected a kept reading");

    expect(filtered.reading.hits.map((row) => readSearchScopeResultTarget(row)?.agentId)).toEqual([
      "agent-a",
      "agent-b",
    ]);
    expect(filtered.reading.hidden).toBe(1);
    expect(filtered.reading.unattributed).toBe(0);
    // Extra fields the reading carried are preserved, not rebuilt.
    expect(filtered.reading.empty).toBe(false);
  });

  it("counts a row it cannot attribute without losing the answer", () => {
    const reading = readingOf([hit("agent-a"), { triple: { agentId: "agent-b" } }]);
    const filtered = filterSearchScopeReading(reading, CONTEXT, FACTS);

    if (filtered.status !== "kept") throw new Error("expected a kept reading");

    expect(filtered.reading.hits).toHaveLength(1);
    expect(filtered.reading.unattributed).toBe(1);
  });

  it("keeps every row when the applied scope covers every agent", () => {
    const all: SearchScopeAnswerContext = { scope: { kind: "all" }, home: HOME, generation: 4 };
    const filtered = filterSearchScopeReading(readingOf([hit("agent-z")]), all, {
      scope: { kind: "all" },
      home: HOME,
      generation: 4,
    });

    if (filtered.status !== "kept") throw new Error("expected a kept reading");

    expect(filtered.reading.hits).toHaveLength(1);
    expect(filtered.reading.hidden).toBe(0);
  });

  it("refuses an answer from another home", () => {
    const filtered = filterSearchScopeReading(readingOf([hit("agent-a")]), CONTEXT, {
      ...FACTS,
      home: "J:/another-home",
    });

    expect(filtered).toMatchObject({ status: "refused", reason: "stale" });
  });

  it("refuses an answer from another child generation", () => {
    const filtered = filterSearchScopeReading(readingOf([hit("agent-a")]), CONTEXT, {
      ...FACTS,
      generation: 5,
    });

    expect(filtered).toMatchObject({ status: "refused", reason: "stale" });
  });

  it("refuses an answer whose scope is no longer applied", () => {
    const filtered = filterSearchScopeReading(readingOf([hit("agent-a")]), CONTEXT, {
      scope: { kind: "single", agentId: "agent-a" },
      home: HOME,
      generation: 4,
    });

    expect(filtered).toMatchObject({ status: "refused", reason: "scope-changed" });
  });

  it("refuses an answer when the panel has no scope any more", () => {
    const filtered = filterSearchScopeReading(readingOf([hit("agent-a")]), CONTEXT, {
      scope: null,
      home: HOME,
      generation: 4,
    });

    expect(filtered).toMatchObject({ status: "refused", reason: "scope-changed" });
  });
});

describe("one row before it opens", () => {
  it("hands back the target when every question agrees", () => {
    const verdict = checkSearchScopeHit(openFrame("agent-b"), CONTEXT, FACTS);

    expect(verdict).toMatchObject({
      ok: true,
      target: { agentId: "agent-b", conversationId: "conversation-agent-b" },
    });
  });

  it("refuses a row whose ids cannot be read", () => {
    const verdict = checkSearchScopeHit({ agentId: "agent-a" }, CONTEXT, FACTS);

    expect(verdict).toMatchObject({ ok: false, reason: "unreadable" });

    if (verdict.ok) throw new Error("expected a refusal");

    expect(verdict.message).not.toBe("");
  });

  it("refuses a row from another activation", () => {
    const verdict = checkSearchScopeHit(openFrame("agent-a"), CONTEXT, { ...FACTS, generation: 9 });

    expect(verdict).toMatchObject({ ok: false, reason: "stale" });
  });

  it("refuses a row whose scope was replaced while the row was on screen", () => {
    const verdict = checkSearchScopeHit(openFrame("agent-a"), CONTEXT, {
      ...FACTS,
      scope: { kind: "restricted", agentIds: ["agent-b", "agent-c"] },
    });

    expect(verdict).toMatchObject({ ok: false, reason: "scope-changed" });
  });

  it("refuses a row outside the applied scope and names its agent", () => {
    const verdict = checkSearchScopeHit(openFrame("agent-z"), CONTEXT, FACTS);

    expect(verdict).toMatchObject({ ok: false, reason: "out-of-scope" });

    if (verdict.ok) throw new Error("expected a refusal");

    expect(verdict.message).toContain("agent-z");
    expect(verdict.message).toContain("conversation-agent-z");
    expect(verdict.message).toContain("message-agent-z");
  });
});

describe("the opening gate", () => {
  /** @param outcome the committed opener's answer @returns ports and the open spy */
  function portsOf(
    facts: SearchScopeFacts,
    outcome: SearchHitOpenOutcome = { status: "opened" },
  ): {
    readonly ports: ScopedHitOpenPorts;
    readonly open: Mock<(target: SearchScopeHitTarget) => Promise<SearchHitOpenOutcome>>;
  } {
    const open = vi.fn(
      async (_target: SearchScopeHitTarget): Promise<SearchHitOpenOutcome> => outcome,
    );

    return { ports: { facts: () => facts, open }, open };
  }

  it("opens one covered row once", async () => {
    const { ports, open } = portsOf(FACTS);
    const outcome = await openScopedSearchHit(openFrame("agent-b"), CONTEXT, ports);

    expect(outcome).toEqual({ status: "opened" });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({
      agentId: "agent-b",
      conversationId: "conversation-agent-b",
      messageId: "message-agent-b",
    });
  });

  it("does not open an out-of-scope row and reports the host's sentence", async () => {
    const { ports, open } = portsOf(FACTS);
    const outcome = await openScopedSearchHit(openFrame("agent-z"), CONTEXT, ports);

    expect(outcome.status).toBe("refused");
    expect(open).not.toHaveBeenCalled();

    if (outcome.status !== "refused") throw new Error("expected a refusal");

    expect(outcome.reason).toBe("unverifiable");
    expect(outcome.message).toContain("agent-z");
  });

  it("does not open a row from a stale generation", async () => {
    const { ports, open } = portsOf({ ...FACTS, generation: 12 });
    const outcome = await openScopedSearchHit(openFrame("agent-a"), CONTEXT, ports);

    expect(outcome).toMatchObject({ status: "refused" });
    expect(open).not.toHaveBeenCalled();
  });

  it("does not open a row when the facts cannot be read", async () => {
    const open = vi.fn(async (): Promise<SearchHitOpenOutcome> => ({ status: "opened" }));
    const outcome = await openScopedSearchHit(openFrame("agent-a"), CONTEXT, {
      facts: () => {
        throw new Error("the connection is gone");
      },
      open,
    });

    expect(outcome).toMatchObject({ status: "refused" });
    expect(open).not.toHaveBeenCalled();
  });
});
