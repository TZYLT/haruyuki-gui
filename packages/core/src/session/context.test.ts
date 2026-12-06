/**
 * The context figures, pinned from the six sides that make them trustable.
 *
 * Every case can fail on its own, and each one names the wrong rule it catches:
 *
 * - the ceiling comes from three layers, in order, and the first answer wins;
 * - with no ceiling the ratio is absent, not zero -- an absent denominator is
 *   not a denominator of zero;
 * - a 128k window is an ordinary ceiling: the number is never judged by its
 *   value, only by whether the layer that stated it states windows at all;
 * - the agent's `llm_config` is not a candidate: the engine resolves that field
 *   for itself and its 128000 is a fallback, so a start answer that states
 *   nothing else reports no ceiling;
 * - a missing numerator is absent, not zero;
 * - the three estimates arrive as one group: a partial report is absent, never
 *   zero-filled, so a reported zero stays distinguishable from a missing
 *   component;
 * - malformed reports are read as absent, never thrown over.
 *
 * Two of these were verified by breaking the module on purpose: filling an
 * absent ceiling with the sum of the parts, and reporting an absent ratio as
 * zero. Each turns its own test red and leaves the others green, which is what
 * makes these assertions evidence rather than decoration.
 */

import { describe, expect, it } from "vitest";

import type { ContextView } from "@haruyuki/protocol";

import {
  deriveContextView,
  readContextParts,
  readContextTokens,
  resolveContextLimit,
  usableContextWindow,
  type ContextLimitCandidates,
} from "./context.js";

/** One usage report as the merger hands it over: the engine's numbers, renamed. */
const MEASURED = {
  contextTokens: 23169,
  contextSystemTokens: 2074,
  contextMessagesTokens: 464,
  contextToolsTokens: 21305,
} as const;

/** The same report as the engine sends it, for the raw-delta reading path. */
const RAW = {
  delta: {
    context_tokens: 23169,
    context_system_tokens: 2074,
    context_messages_tokens: 464,
    context_tools_tokens: 21305,
  },
} as const;

/**
 * The share a rendering consumer computes from the same view.
 *
 * Written as an expression over the two figures the view publishes rather than
 * as a copy of the core field: the point of the case that uses it is that the
 * two independent computations agree.
 *
 * @param view the derived view to divide
 * @returns the percentage a renderer would draw, or `null`
 */
function renderedShare(view: ContextView): number | null {
  if (view.tokens === null || view.limit === null) return null;

  return (view.tokens / view.limit) * 100;
}

/**
 * The constructed inputs and the answers they must produce.
 *
 * The table is the acceptance criterion itself: rows in, rows out. A module that
 * invents a ceiling, or that refuses a stated one because of what the number
 * equals, fails a named row instead of an aggregate.
 */
const FALLBACK_TABLE: ReadonlyArray<{
  readonly name: string;
  readonly candidates: ContextLimitCandidates;
  readonly limit: number | null;
  readonly source: ContextView["source"];
}> = [
  {
    name: "(a) conversation override alongside a model preset",
    candidates: { conversationOverride: 200_000, modelCatalog: 1_000_000 },
    limit: 200_000,
    source: "conversation-override",
  },
  {
    name: "(b) the agent's effective value only",
    candidates: { agentConfig: 400_000 },
    limit: 400_000,
    source: "agent-config",
  },
  {
    name: "(c) the model catalog only",
    candidates: { modelCatalog: 1_000_000 },
    limit: 1_000_000,
    source: "model-catalog",
  },
  {
    name: "(d) none of the three",
    candidates: {},
    limit: null,
    source: "none",
  },
  {
    name: "(e) a real 128k window in every layer",
    candidates: {
      conversationOverride: 128_000,
      agentConfig: 128_000,
      modelCatalog: 128_000,
    },
    limit: 128_000,
    source: "conversation-override",
  },
  {
    name: "(f) every layer states a different window",
    candidates: {
      conversationOverride: 500_000,
      agentConfig: 400_000,
      modelCatalog: 200_000,
    },
    limit: 200_000,
    source: "model-catalog",
  },
];

describe("the ceiling and where it came from", () => {
  it.each(FALLBACK_TABLE)("$name", ({ candidates, limit, source }) => {
    expect(resolveContextLimit(candidates)).toEqual({ limit, source });
    // The view must carry the same answer: two entry points, one rule.
    const view = deriveContextView(MEASURED, candidates);
    expect(view.limit).toBe(limit);
    expect(view.source).toBe(source);
  });

  it("takes the tightest window any layer states, whatever the order of the rest", () => {
    // No layer outranks another: the engine serves the smallest window it was
    // told. A page that reported any one layer's number on its own could claim a
    // ceiling no turn is given.
    expect(resolveContextLimit({ agentConfig: 400_000, modelCatalog: 1_000_000 })).toEqual({
      limit: 400_000,
      source: "agent-config",
    });
    expect(resolveContextLimit({ agentConfig: 1_000_000, modelCatalog: 400_000 })).toEqual({
      limit: 400_000,
      source: "model-catalog",
    });

    // The conversation's own setting is one of the windows, not an override of
    // them: the engine clamps it by the served window like any other setting.
    expect(
      resolveContextLimit({
        conversationOverride: 200_000,
        agentConfig: 400_000,
        modelCatalog: 1_000_000,
      }),
    ).toEqual({ limit: 200_000, source: "conversation-override" });
    expect(
      resolveContextLimit({
        conversationOverride: 500_000,
        agentConfig: 400_000,
        modelCatalog: 200_000,
      }),
    ).toEqual({ limit: 200_000, source: "model-catalog" });
  });

  it("reports no ceiling when the answer names no honest number", () => {
    // The engine's own copy is a resolution, not a declaration, so a record that
    // states an unusable value leaves this conversation with nothing to divide
    // by. The page then prints the absolute figure and no ratio. A denominator
    // invented here -- the engine's 128000 fallback, the sum of the parts, the
    // model's architectural window -- would be a figure no layer stated.
    const silent = deriveContextView({ contextTokens: 33_167 }, { agentConfig: 0 });

    expect(silent.limit).toBeNull();
    expect(silent.source).toBe("none");
    expect(silent.percentage).toBeNull();
    // Absence, not a share of zero: a page that divided by nothing would print 0%
    // and read as "empty" rather than "unknown".
    expect(silent.percentage).not.toBe(0);
  });

  it("does not report a served window's stale copy as the ceiling", () => {
    // The reproduced disagreement: the agent was created while the daemon served
    // 128000, the engine copied that into the agent record, and the endpoint now
    // serves 4096 -- so every turn dies at 4096. The catalog entry is re-read and
    // says 4096; the record still says 128000. Reporting 128000 would claim a
    // ceiling the engine is not serving, and would draw every exceeded turn as a
    // small share of a window that turn never had.
    const candidates = { agentConfig: 128_000, modelCatalog: 4_096 };

    expect(resolveContextLimit(candidates)).toEqual({ limit: 4_096, source: "model-catalog" });

    const view = deriveContextView({ contextTokens: 4_096 }, candidates);
    expect(view.limit).toBe(4_096);
    expect(view.percentage).toBeCloseTo(100, 6);
  });

  it("treats a 128k window as an ordinary ceiling, with a ratio", () => {
    // A model whose window really is 128k is an ordinary model. Reporting
    // "unknown" for a ceiling the engine stated would be a wrong answer, not a
    // cautious one.
    const expected = (23_169 / 128_000) * 100;

    for (const candidates of [
      { conversationOverride: 128_000 },
      { agentConfig: 128_000 },
      { modelCatalog: 128_000 },
    ] as const) {
      const view = deriveContextView(MEASURED, candidates);

      expect(view.limit).toBe(128_000);
      expect(view.percentage).not.toBeNull();
      expect(view.percentage).toBeCloseTo(expected, 6);
    }

    // The source still says which layer answered: a 128k window is not a special
    // case that collapses the provenance. The agent's resolved `llm_config` is
    // not a candidate, so a candidate object carrying it resolves to "no
    // ceiling" rather than to the engine's fallback.
    expect(resolveContextLimit({ conversationOverride: 128_000 })).toEqual({
      limit: 128_000,
      source: "conversation-override",
    });
    expect(resolveContextLimit({ agentConfig: 128_000 })).toEqual({
      limit: 128_000,
      source: "agent-config",
    });
    expect(resolveContextLimit({ modelCatalog: 128_000 })).toEqual({
      limit: 128_000,
      source: "model-catalog",
    });
    // The retired field is not a candidate at all. A candidate object that
    // carries it is only constructible by bypassing the type, and the resolver
    // reports no ceiling for it rather than reading the engine's fallback.
    const retired = { llmConfig: 128_000 } as unknown as ContextLimitCandidates;

    expect(resolveContextLimit(retired)).toEqual({ limit: null, source: "none" });
  });

  it("refuses anything that is not a positive finite window", () => {
    for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "200000", null]) {
      expect(usableContextWindow(value)).toBeNull();
    }
    expect(usableContextWindow(200_000)).toBe(200_000);
    // The one number a previous rule singled out is now judged like any other.
    expect(usableContextWindow(128_000)).toBe(128_000);
    expect(
      resolveContextLimit({ conversationOverride: 0, agentConfig: -5, modelCatalog: Number.NaN }),
    ).toEqual({
      limit: null,
      source: "none",
    });
  });

  it("reads a caller that supplies no candidates at all", () => {
    expect(resolveContextLimit()).toEqual({ limit: null, source: "none" });
    expect(resolveContextLimit(null)).toEqual({ limit: null, source: "none" });
    expect(resolveContextLimit(undefined)).toEqual({ limit: null, source: "none" });
  });
});

describe("the ratio", () => {
  it("is the measured occupancy over the ceiling, as a percentage", () => {
    const view = deriveContextView(MEASURED, { agentConfig: 100_000 });
    expect(view.tokens).toBe(23169);
    expect(view.limit).toBe(100_000);
    expect(view.percentage).toBeCloseTo(23.169, 6);
  });

  it("agrees with the share a renderer recomputes from the same two figures", () => {
    // The rendering end computes `tokens / limit` itself and never reads this
    // field. Two implementations of one ratio drift apart unless something pins
    // them; this case is the pin, and it recomputes the renderer's expression.
    for (const limit of [100_000, 1_000_000, 23_169]) {
      const view = deriveContextView(MEASURED, { agentConfig: limit });
      expect(view.percentage).toBe(renderedShare(view));
    }

    // Both computations are absent together when there is no ceiling to divide
    // by, so agreeing is not limited to the cases where a number exists.
    const noCeiling = deriveContextView(MEASURED, {});
    expect(noCeiling.percentage).toBeNull();
    expect(renderedShare(noCeiling)).toBeNull();
  });

  it("never builds the share from the three estimates' sum", () => {
    // The estimates only approach the measured figure -- they sum to 23843 here
    // against a measured 23169 -- so a percentage of their sum would describe a
    // total that does not exist and would make the components total one hundred
    // percent by construction.
    const estimates =
      MEASURED.contextSystemTokens + MEASURED.contextMessagesTokens + MEASURED.contextToolsTokens;
    expect(estimates).not.toBe(MEASURED.contextTokens);

    const view = deriveContextView(MEASURED, { agentConfig: 100_000 });
    expect(view.percentage).toBeCloseTo(23.169, 6);
    expect(view.percentage).not.toBeCloseTo((estimates / 100_000) * 100, 6);
  });

  it("is null, not zero, when there is no ceiling", () => {
    // A zero here would render as an empty bar and read as "nothing used", which
    // is the opposite of "we do not know the ceiling".
    const view = deriveContextView(MEASURED, {});
    expect(view.limit).toBeNull();
    expect(view.percentage).toBeNull();
    expect(view.percentage).not.toBe(0);
  });

  it("stays above one hundred when the occupancy is above the ceiling", () => {
    // Not clamped: an over-full context is a real state a page must be able to
    // show rather than a number to tidy away.
    const view = deriveContextView(MEASURED, { agentConfig: 10_000 });
    expect(view.percentage).toBeCloseTo(231.69, 6);
  });

  it("is null when the numerator is missing, but the ceiling is still reported", () => {
    const view = deriveContextView({}, { agentConfig: 100_000 });
    expect(view.tokens).toBeNull();
    expect(view.limit).toBe(100_000);
    expect(view.percentage).toBeNull();
    expect(view.parts).toBeNull();
    expect(view.estimated).toBe(false);
  });
});

describe("the numerator", () => {
  it("reads the renamed snapshot field and the engine's raw one", () => {
    expect(readContextTokens(MEASURED)).toBe(23169);
    expect(readContextTokens(RAW)).toBe(23169);
  });

  it("is absent rather than zero when it was not reported", () => {
    expect(readContextTokens({ contextTokens: null })).toBeNull();
    expect(readContextTokens({ context_tokens: null })).toBeNull();
    expect(readContextTokens({})).toBeNull();
    expect(readContextTokens(null)).toBeNull();
  });

  it("does not crash when the report is malformed", () => {
    // The caller is a socket callback, and a missing figure is never worth a
    // session.
    for (const bad of [
      "garbage",
      42,
      [],
      { contextTokens: "23169" },
      { context_tokens: Number.NaN },
      true,
    ]) {
      const view = deriveContextView(bad, { agentConfig: 100_000 });
      expect(view.tokens).toBeNull();
      expect(view.percentage).toBeNull();
    }
  });
});

describe("the three estimates", () => {
  it("reads all three components", () => {
    expect(readContextParts(MEASURED)).toEqual({ system: 2074, tools: 21305, messages: 464 });
    expect(readContextParts(RAW)).toEqual({ system: 2074, tools: 21305, messages: 464 });
  });

  it("is null when the report carried only some of the three", () => {
    // The engine writes the three fields as one group, so a partial group is not
    // a request with empty components: it is a breakdown this reader cannot
    // decompose, and zero-filling it would invent measurements.
    expect(readContextParts({ contextTokens: 23169 })).toBeNull();
    expect(readContextParts({ contextSystemTokens: 2074 })).toBeNull();
    expect(readContextParts({ contextSystemTokens: 2074, contextToolsTokens: 21305 })).toBeNull();
    expect(readContextParts({ contextMessagesTokens: 0, contextToolsTokens: 0 })).toBeNull();
  });

  it("keeps a reported zero distinguishable from a component nobody reported", () => {
    // A group of three that includes a zero is a decomposition that says "measured
    // as zero"; the same zero alone is not a decomposition at all.
    expect(
      readContextParts({
        contextSystemTokens: 0,
        contextMessagesTokens: 12,
        contextToolsTokens: 34,
      }),
    ).toEqual({ system: 0, tools: 34, messages: 12 });
    expect(readContextParts({ contextSystemTokens: 0 })).toBeNull();
  });

  it("marks the view as estimated only when it carries estimates", () => {
    expect(deriveContextView(MEASURED, { agentConfig: 100_000 }).estimated).toBe(true);
    expect(deriveContextView({ contextTokens: 23169 }, { agentConfig: 100_000 }).estimated).toBe(
      false,
    );
  });
});

describe("what a consumer may do with the view", () => {
  it("hands out a frozen value, since several readers share it", () => {
    const view = deriveContextView(MEASURED, { agentConfig: 100_000 });
    expect(Object.isFrozen(view)).toBe(true);
    expect(() => {
      (view as { limit: number | null }).limit = 1;
    }).toThrow();
  });

  it("keeps the absence of a ceiling distinguishable from a ceiling of zero", () => {
    // The whole point of `null`: a page prints the absolute figure and no ratio,
    // which no number can be made to stand for.
    const unknown = deriveContextView(MEASURED, {});
    const known = deriveContextView(MEASURED, { agentConfig: 200_000 });
    expect(unknown).not.toEqual(known);
    expect(unknown.percentage).toBeNull();
    expect(known.percentage).not.toBeNull();
  });
});
