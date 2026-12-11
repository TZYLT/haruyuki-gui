/**
 * What one search reply carries for a hit's visible text.
 *
 * The action answers whole messages; the route projects each one into the text a
 * result row may draw, because the renderer cannot import the projection. These
 * cases pin the two things a row relies on: the projected text is present with
 * its cut verdict, and a withheld message is stated as withheld rather than as a
 * match with nothing to show.
 */

import { describe, expect, it } from "vitest";

import { mapOutcome, wireSnippetOf, withWireSnippets } from "../message-search-reply.js";

/** One transport hit as the action answers it: a triple, a time and the raw element. */
function hitOf(raw: Record<string, unknown>): Record<string, unknown> {
  return {
    triple: { agentId: "agent-a", conversationId: "conv-1", messageId: "message-1" },
    createdAt: "2026-01-02T03:04:05.000Z",
    messageType: typeof raw["message_type"] === "string" ? raw["message_type"] : null,
    raw,
  };
}

/** One successful outcome with the given hits. */
function outcomeOf(hits: readonly unknown[]): {
  readonly ok: true;
  readonly reading: {
    readonly hits: readonly unknown[];
    readonly empty: boolean;
    readonly hidden: number;
    readonly unattributed: number;
  };
} {
  return {
    ok: true,
    reading: { hits, empty: hits.length === 0, hidden: 0, unattributed: 0 },
  };
}

describe("withWireSnippets", () => {
  it("replaces a hit's raw message with the text a row may draw", () => {
    const reading = withWireSnippets({
      hits: [
        hitOf({ message_type: "user_message", content: "the matching passage" }),
        hitOf({ message_type: "assistant_message", content: "the answer" }),
      ],
      empty: false,
      hidden: 0,
      unattributed: 0,
    });

    expect(reading.hits).toEqual([
      expect.objectContaining({
        raw: { text: "the matching passage", truncated: false, reason: null },
      }),
      expect.objectContaining({ raw: { text: "the answer", truncated: false, reason: null } }),
    ]);

    // The hit keeps the identity the page addresses it by.
    expect(reading.hits[0]).toMatchObject({
      triple: { agentId: "agent-a", conversationId: "conv-1", messageId: "message-1" },
      createdAt: "2026-01-02T03:04:05.000Z",
    });
  });

  it("states a message kind the reader may not see as withheld, not as empty content", () => {
    const reading = withWireSnippets({
      hits: [hitOf({ message_type: "system_message", content: "you must obey" })],
      empty: false,
      hidden: 0,
      unattributed: 0,
    });

    expect(reading.hits[0]).toMatchObject({
      raw: { text: "", truncated: false, reason: "withheld-message" },
    });
  });

  it("states the length ceiling as truncated text", () => {
    const snippet = wireSnippetOf({
      message_type: "user_message",
      content: "x".repeat(300),
    });

    expect(snippet.truncated).toBe(true);
    expect(snippet.text).toHaveLength(200);
    expect(snippet.reason).toBeNull();
  });

  it("keeps the reading's counts unchanged: a withheld text is not a dropped hit", () => {
    const reading = withWireSnippets({
      hits: [hitOf({ message_type: "tool_call_message", content: "{}" })],
      empty: false,
      hidden: 2,
      unattributed: 1,
    });

    expect(reading.hits).toHaveLength(1);
    expect(reading.empty).toBe(false);
    expect(reading.hidden).toBe(2);
    expect(reading.unattributed).toBe(1);
  });
});

describe("mapOutcome", () => {
  it("projects the reading it forwards on a successful answer", () => {
    const reply = mapOutcome(outcomeOf([hitOf({ message_type: "user_message", content: "hi" })]));

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    expect(reply.reading.hits[0]).toMatchObject({
      raw: { text: "hi", truncated: false, reason: null },
    });
  });

  it("leaves a refused answer as the route's classified failure", () => {
    const reply = mapOutcome({ ok: false, failure: { code: "refused", message: "no" } });

    expect(reply.ok).toBe(false);
    if (reply.ok) return;

    expect(reply.code).toBe("refused");
  });
});
