// @vitest-environment jsdom
/**
 * The session-facts seam: what a page reads, and what it must not read.
 *
 * The load-bearing rule is that an unanswered field is **absent**, not empty.
 * `exactOptionalPropertyTypes` catches a key holding `undefined`, but it cannot
 * catch a host writing `[]` as a placeholder, which is a real answer that says
 * the conversation has no subagent runs. These tests pin the omission itself.
 */

import type { SubagentEntity } from "@haruyuki/protocol";
import { render, renderHook } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import {
  FrameSessionFactsProvider,
  sessionFactsOf,
  useFrameSessionFacts,
  type FrameSessionFacts,
} from "./session-facts.js";

/** One subagent run, with every field the entity publishes. */
function run(overrides: Partial<SubagentEntity> = {}): SubagentEntity {
  return {
    subagentId: "subagent-1",
    parentAgentId: "agent-main",
    conversationId: "conversation-child-1",
    type: "General-purpose",
    description: "Check the build log",
    status: "running",
    totalTokens: 0,
    durationMs: 0,
    error: null,
    ...overrides,
  };
}

/**
 * Read the seam from inside a tree that provides one.
 *
 * A rendered probe rather than `renderHook`'s `wrapper` option: this rig's
 * version of that option types the wrapper as a component *type*, not as a
 * function returning an element, and a probe reads the same thing without
 * fighting the types.
 *
 * @param value the seam to provide
 * @returns the seam the hook saw, once rendered
 */
function read(value: FrameSessionFacts): FrameSessionFacts | null {
  let seen: FrameSessionFacts | null = null;

  function Probe(): ReactElement {
    seen = useFrameSessionFacts();

    return createElement("span");
  }

  render(
    createElement(FrameSessionFactsProvider, {
      value,
      children: createElement(Probe),
    }),
  );

  return seen;
}

describe("sessionFactsOf", () => {
  it("keeps only the fields the host knows", () => {
    const facts = sessionFactsOf({ queuedCount: 2 });

    expect(Object.keys(facts)).toEqual(["queuedCount"]);
  });

  it("omits a field rather than passing an empty list for it", () => {
    // The distinction the whole module exists for: `subagents: []` is the engine
    // saying there are none, and a host that has not been answered has no right
    // to say it. An omitted key and an empty one are different claims.
    const unknown = sessionFactsOf({});
    const known = sessionFactsOf({ subagents: [] });

    expect("subagents" in unknown).toBe(false);
    expect("subagents" in known).toBe(true);
  });

  it("keeps a zero, because zero is an answer", () => {
    const facts = sessionFactsOf({ queuedCount: 0 });

    expect(facts.queuedCount).toBe(0);
    expect("queuedCount" in facts).toBe(true);
  });

  it("carries the four newly wired fields when they are known", () => {
    const onOpen = (): void => undefined;
    const facts = sessionFactsOf({
      subagents: [run()],
      topicBoundaries: [{ boundaryMessageId: "m-5", title: "Probe topic" }],
      onOpenTranscript: onOpen,
      transcript: "panel",
    });

    expect(facts.subagents).toHaveLength(1);
    expect(facts.topicBoundaries?.[0]?.title).toBe("Probe topic");
    expect(facts.onOpenTranscript).toBe(onOpen);
    expect(facts.transcript).toBe("panel");
  });

  it("omits the transcript pair together when the host has neither", () => {
    const facts = sessionFactsOf({ subagents: [run()] });

    // A `transcript` with no way to open it is a panel that cannot be reached; an
    // `onOpenTranscript` with nothing to show is a press that goes nowhere.
    expect("transcript" in facts).toBe(false);
    expect("onOpenTranscript" in facts).toBe(false);
  });
});

describe("useFrameSessionFacts", () => {
  it("returns null outside a provider, so a bare tree degrades instead of throwing", () => {
    const { result } = renderHook(() => useFrameSessionFacts());

    expect(result.current).toBeNull();
  });

  it("reads the value the tree provided", () => {
    const facts = read(sessionFactsOf({ queuedCount: 3 }));

    expect(facts?.queuedCount).toBe(3);
  });

  it("does not turn an absent field into an empty one on the way out", () => {
    const facts = read(sessionFactsOf({ queuedCount: 0 }));

    expect(facts === null ? [] : Object.keys(facts)).toEqual(["queuedCount"]);
  });
});
