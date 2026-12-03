/**
 * The shell's reading of a `view.context` value, narrowed before a page sees it.
 *
 * The page's own cases grade what it draws; this file grades what reaches it. A
 * value that crossed a process boundary is not the shape the protocol declares
 * just because the sender said so, and every case here is a wrong shape that must
 * become the page's "unavailable" arm rather than a figure:
 *
 * - a ceiling read as zero would draw a full bar for a conversation nobody
 *   measured;
 * - a negative count would print a number no engine produced;
 * - a percentage is carried through untouched and is never derived here, because
 *   the page divides the two figures and a second calculation would be a second
 *   answer;
 * - an absent component stays absent, because the page names it rather than
 *   zeroing it;
 * - a failed run is `error` (or `unavailable` for a link that is gone), never
 *   `empty`: "we could not ask" is a different fact from "the engine said
 *   nothing".
 */

import { SESSION_UNAVAILABLE } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import {
  CONTEXT_EMPTY,
  CONTEXT_UNAVAILABLE,
  isContextAnswerOf,
  readContextReading,
  readContextView,
} from "../context-reading.js";

/** One complete value, as the core publishes it. */
const VIEW = {
  tokens: 120,
  limit: 400,
  source: "agent-config",
  percentage: 30,
  parts: { system: 40, tools: 10, messages: 60 },
  estimated: false,
} as const;

describe("reading a context value", () => {
  it("keeps the page's figures and carries the wire's percentage as it arrived", () => {
    expect(readContextView(VIEW)).toEqual(VIEW);
  });

  it("carries a percentage that contradicts its own figures, deriving nothing", () => {
    // 120 of 400 is 30%. The value claims 90, and the shell must not correct it:
    // the page is the one place the share is decided.
    expect(readContextView({ ...VIEW, percentage: 90 })).toMatchObject({ percentage: 90 });
  });

  it("reads an absent ceiling as absent rather than as a denominator", () => {
    expect(readContextView({ ...VIEW, limit: null, percentage: null })).toMatchObject({
      limit: null,
    });

    // A zero ceiling is not a ceiling to divide by, and the page refuses the ratio
    // either way.
    expect(readContextView({ ...VIEW, limit: 0 })).toMatchObject({ limit: null });
  });

  it("reads an unusable count as absent rather than as a measurement", () => {
    expect(readContextView({ ...VIEW, tokens: -1 })).toMatchObject({ tokens: null });
    expect(readContextView({ ...VIEW, tokens: Number.NaN })).toMatchObject({ tokens: null });
  });

  it("keeps a partial breakdown partial", () => {
    // A report can carry one component and no others; the page names the missing
    // ones rather than zeroing them.
    expect(readContextView({ ...VIEW, parts: { system: 40 } })).toMatchObject({
      parts: { system: 40 },
    });

    expect(readContextView({ ...VIEW, parts: null })).toMatchObject({ parts: null });

    // No usable component at all is "no breakdown", not an empty object.
    expect(readContextView({ ...VIEW, parts: { system: -1 } })).toMatchObject({ parts: null });
  });

  it("refuses a value that is not the protocol's shape", () => {
    for (const value of [
      null,
      "a string",
      [],
      { ...VIEW, source: "somewhere-else" },
      { ...VIEW, estimated: "no" },
      { ...VIEW, tokens: "120" },
      { ...VIEW, parts: "none" },
    ]) {
      expect(readContextView(value)).toBeNull();
    }
  });
});

describe("reading a whole answer", () => {
  it("draws a ready reading for a readable value", () => {
    expect(readContextReading({ value: VIEW })).toEqual({ status: "ready", view: VIEW });
  });

  it("reads an answered null as the engine reporting nothing", () => {
    expect(readContextReading({ value: null })).toBe(CONTEXT_EMPTY);
  });

  it("reads a failed run as an error carrying the core's code", () => {
    expect(readContextReading({ code: "SESSION_LIMIT_EXCEEDED" })).toEqual({
      status: "error",
      detail: "SESSION_LIMIT_EXCEEDED",
    });
  });

  it("reads a link that is gone as unavailable, not as an error or as nothing", () => {
    expect(readContextReading({ code: SESSION_UNAVAILABLE })).toBe(CONTEXT_UNAVAILABLE);
  });

  it("reads a body with no value at all as unavailable", () => {
    expect(readContextReading({})).toBe(CONTEXT_UNAVAILABLE);
    expect(readContextReading({ value: "not a view" })).toBe(CONTEXT_UNAVAILABLE);
  });
});

describe("scoping an answer to a conversation", () => {
  it("accepts the conversation it names", () => {
    expect(isContextAnswerOf({ conversationId: "conv-1" }, "conv-1")).toBe(true);
  });

  it("refuses one that names another", () => {
    expect(isContextAnswerOf({ conversationId: "conv-2" }, "conv-1")).toBe(false);
  });

  it("leaves an answer with no readable scope to the value check", () => {
    expect(isContextAnswerOf(undefined, "conv-1")).toBe(true);
    expect(isContextAnswerOf({}, "conv-1")).toBe(true);
    expect(isContextAnswerOf({ conversationId: "" }, "conv-1")).toBe(true);
  });
});

describe("scoping an answer to the pair a panel shows", () => {
  it("accepts the agent and conversation it names", () => {
    expect(
      isContextAnswerOf({ conversationId: "default", agentId: "agent-1" }, "default", "agent-1"),
    ).toBe(true);
  });

  it("refuses another agent's conversation under the same id", () => {
    // Every agent calls its primary conversation `default`; the id alone cannot
    // prove whose reading this is, and the owner half is what does.
    expect(
      isContextAnswerOf({ conversationId: "default", agentId: "agent-2" }, "default", "agent-1"),
    ).toBe(false);
  });

  it("refuses an answer that names no agent when the panel asked with one", () => {
    expect(isContextAnswerOf({ conversationId: "default" }, "default", "agent-1")).toBe(false);
    expect(isContextAnswerOf(undefined, "default", "agent-1")).toBe(false);
  });

  it("keeps the id-only rule when the panel names no agent", () => {
    expect(isContextAnswerOf({ conversationId: "default" }, "default", null)).toBe(true);
    expect(
      isContextAnswerOf({ conversationId: "default", agentId: "agent-2" }, "default", null),
    ).toBe(true);
  });
});
