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

import { describe, expect, it, vi } from "vitest";

import type { WorkspaceConversationPair } from "../workspace-agent-layout.js";
import {
  recallScroll,
  rememberScroll,
  restoreScroll,
  scrollMemoryKey,
  type ScrollMemoryTarget,
} from "../workspace-scroll-memory.js";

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

  it("waits until scrollHeight exceeds clientHeight before restoring zero offset and calls onSettled", () => {
    const callbacks: FrameRequestCallback[] = [];
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      callbacks.push(cb);
      return callbacks.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = vi.fn();

    try {
      const target: { scrollTop: number; scrollHeight: number; clientHeight: number } = {
        scrollTop: 0,
        scrollHeight: 400,
        clientHeight: 400,
      };
      const onSettled = vi.fn();
      const cancel = restoreScroll(() => target as ScrollMemoryTarget, 0, { onSettled });

      // Frame 1: content still unloaded (reachable === 0) -> should NOT settle yet
      callbacks.shift()?.(0);
      expect(onSettled).not.toHaveBeenCalled();

      // Frame 2: content loaded (scrollHeight > clientHeight) -> settles at 0
      target.scrollHeight = 1200;
      target.scrollTop = 500;
      callbacks.shift()?.(16);
      expect(target.scrollTop).toBe(0);
      expect(onSettled).toHaveBeenCalledTimes(1);

      cancel();
    } finally {
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCancel;
    }
  });
});
