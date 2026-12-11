/**
 * The raw-entry projection the concurrent-work page draws from.
 *
 * The two identities a queue record carries are the point of this file: the
 * engine's `id` is what `queue.remove` accepts as `item_id`, while
 * `client_message_id` is what the departure list names. Every case below keeps the
 * two different, so a projection that read the wrong one fails here rather than
 * sending a command the engine answers with "already gone".
 */

import { describe, expect, it } from "vitest";

import { queueItemIdOf, queuedTurnOf, queuedTurnsOf } from "./queue-model.js";

/** One raw queue entry, with the two identities deliberately different. */
function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "q-1",
    client_message_id: "cm-q-1",
    kind: "message",
    content: "run the checks again",
    enqueued_at: "2026-11-14T12:59:09.214Z",
    ...overrides,
  };
}

describe("the removable id is the record's own id", () => {
  it("reads `id`, not the departure list's client message id", () => {
    expect(queueItemIdOf(item())).toBe("q-1");
  });

  it("answers null when the record names no usable id", () => {
    expect(queueItemIdOf(item({ id: undefined }))).toBeNull();
    expect(queueItemIdOf(item({ id: "" }))).toBeNull();
    expect(queueItemIdOf(item({ id: 7 }))).toBeNull();
    // A record that carries only the departure identity is still unremovable.
    expect(queueItemIdOf(item({ id: undefined, client_message_id: "cm-q-1" }))).toBeNull();
  });
});

describe("a row keeps the engine's own fields", () => {
  it("draws the content verbatim, including line breaks and markup", () => {
    const content = "<task-notification>\n<status>completed</status>\n</task-notification>";

    expect(queuedTurnOf(item({ content }))).toEqual({
      itemId: "q-1",
      text: content,
      paused: false,
    });
  });

  it("uses the empty string when the record carries no text", () => {
    expect(queuedTurnOf(item({ content: undefined })).text).toBe("");
    expect(queuedTurnOf(item({ content: 42 })).text).toBe("");
  });

  it("treats only the boolean true as paused", () => {
    expect(queuedTurnOf(item({ paused: true })).paused).toBe(true);
    expect(queuedTurnOf(item({ paused: "true" })).paused).toBe(false);
    expect(queuedTurnOf(item({ paused: 1 })).paused).toBe(false);
  });
});

describe("a queue entity projects in engine order", () => {
  it("keeps every entry, including one with no removable id", () => {
    const turns = queuedTurnsOf({
      items: [item({ id: "q-1" }), item({ id: undefined, content: "no id" }), item({ id: "q-3" })],
    });

    expect(turns.map((turn) => turn.itemId)).toEqual(["q-1", null, "q-3"]);
    expect(turns.map((turn) => turn.text)).toEqual([
      "run the checks again",
      "no id",
      "run the checks again",
    ]);
  });

  it("answers an empty list for an empty queue and freezes what it answers", () => {
    expect(queuedTurnsOf({ items: [] })).toEqual([]);

    const turns = queuedTurnsOf({ items: [item()] });

    expect(Object.isFrozen(turns)).toBe(true);
    expect(Object.isFrozen(turns[0])).toBe(true);
  });
});
