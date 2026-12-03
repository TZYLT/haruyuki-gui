/**
 * The reading position a conversation pane keeps across an agent switch.
 *
 * What this pins
 *   The memory is keyed by the canonical home, the agent and the conversation, so
 *   the same-looking pair in two homes keeps two positions -- and switching away
 *   and back restores the offset the reader left, rather than the bottom of the
 *   page. The key is the scroll layer's half of the same pair key the layout and
 *   the rail preferences use.
 *
 * Why the key and not a mounted scroller
 *   The capture and restore around a real pane belong to the conversation page
 *   host; the rule about *which* pane a position belongs to lives here, and it is
 *   the part an agent switch can get wrong. The host's own scroll listener has no
 *   branch of its own beyond calling these two functions.
 */

import { describe, expect, it } from "vitest";

import type { WorkspaceConversationPair } from "../workspace-agent-layout.js";
import { recallScroll, rememberScroll, scrollMemoryKey } from "../workspace-scroll-memory.js";

/** One conversation, named the same way in two homes. */
const PAIR: WorkspaceConversationPair = {
  agentId: "shared",
  conversationId: "conversation-1",
};

describe("the conversation scroll memory", () => {
  it("keeps the same agent and conversation in two homes on two positions", () => {
    const inHomeA = scrollMemoryKey("home-a", PAIR);
    const inHomeB = scrollMemoryKey("home-b", PAIR);

    expect(inHomeA).not.toBe(inHomeB);

    rememberScroll(inHomeA, 120);
    rememberScroll(inHomeB, 480);

    // Switching A -> B -> A reads A's own position back: the home half of the
    // key is what keeps the second home's pane from inheriting it.
    expect(recallScroll(inHomeA)).toBe(120);
    expect(recallScroll(inHomeB)).toBe(480);
    expect(recallScroll(scrollMemoryKey("home-a", PAIR))).toBe(120);
  });

  it("keeps a position recorded before a home was active away from a keyed one", () => {
    const unkeyed = scrollMemoryKey(null, PAIR);
    const keyed = scrollMemoryKey("home-a", { ...PAIR, conversationId: "conversation-2" });

    rememberScroll(unkeyed, 64);

    expect(recallScroll(unkeyed)).toBe(64);
    expect(recallScroll(keyed)).toBeNull();
  });

  it("reports no position for a pane this session never recorded", () => {
    expect(
      recallScroll(scrollMemoryKey("home-a", { ...PAIR, conversationId: "never-opened" })),
    ).toBeNull();
  });

  it("ignores a non-finite offset instead of remembering it", () => {
    const key = scrollMemoryKey("home-a", { ...PAIR, conversationId: "conversation-3" });

    rememberScroll(key, Number.NaN);
    expect(recallScroll(key)).toBeNull();

    rememberScroll(key, Number.POSITIVE_INFINITY);
    expect(recallScroll(key)).toBeNull();
  });

  it("clamps a negative offset to the top of the pane", () => {
    const key = scrollMemoryKey("home-a", { ...PAIR, conversationId: "conversation-4" });

    rememberScroll(key, -40);

    expect(recallScroll(key)).toBe(0);
  });

  it("drops the oldest position once the cap is reached", () => {
    const first = scrollMemoryKey("home-evict", { agentId: "agent", conversationId: "first" });

    rememberScroll(first, 10);

    for (let index = 0; index < 256; index += 1) {
      rememberScroll(
        scrollMemoryKey("home-evict", {
          agentId: "agent",
          conversationId: `conversation-${String(index)}`,
        }),
        index,
      );
    }

    expect(recallScroll(first)).toBeNull();
  });
});
