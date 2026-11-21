/**
 * The conversation cell's rules.
 *
 * Two writers and one reader, so what is worth testing is the arbitration: an
 * empty id is not a conversation, the newer write wins, and a subscriber is told
 * once per real change rather than once per write.
 */

import { describe, expect, it, vi } from "vitest";

import { createCurrentConversation } from "./current-conversation.js";

describe("createCurrentConversation", () => {
  it("starts with no conversation", () => {
    expect(createCurrentConversation().get()).toBeNull();
  });

  it("keeps the newer of two writes", () => {
    const cell = createCurrentConversation();

    cell.set("first");
    cell.set("second");

    // One page shows one conversation: the newer write is the one the reader
    // asked for last, and the older one is history nobody is looking at.
    expect(cell.get()).toBe("second");
  });

  it("refuses an empty id rather than addressing a frame to nothing", () => {
    const cell = createCurrentConversation();

    cell.set("kept");
    cell.set("");

    expect(cell.get()).toBe("kept");
  });

  it("notifies once per real change", () => {
    const cell = createCurrentConversation();
    const seen = vi.fn();

    cell.subscribe(seen);
    cell.set("same");
    cell.set("same");
    cell.set("other");

    expect(seen).toHaveBeenCalledTimes(2);
    expect(seen).toHaveLastReturnedWith(undefined);
    expect(seen.mock.calls).toEqual([["same"], ["other"]]);
  });

  it("tells a subscriber when the conversation was cleared", () => {
    const cell = createCurrentConversation();
    const seen: Array<string | null> = [];

    cell.subscribe((id) => seen.push(id));
    cell.set("conv-1");
    cell.clear();

    expect(seen).toEqual(["conv-1", null]);
  });

  it("stops notifying after an unsubscribe", () => {
    const cell = createCurrentConversation();
    const seen = vi.fn();
    const off = cell.subscribe(seen);

    off();
    cell.set("ignored");

    expect(seen).not.toHaveBeenCalled();
    // The cell still changed: unsubscribing stops the notification, not the fact.
    expect(cell.get()).toBe("ignored");
  });
});
