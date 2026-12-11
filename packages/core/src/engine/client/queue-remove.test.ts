/**
 * The queue-removal receipt decoder.
 *
 * A removal is the one queue command whose answer is a receipt: the id the
 * engine actually dropped. These cases pin that the decoder distinguishes "the
 * engine removed this row", "the engine said no" and "the engine answered in a
 * shape this build cannot read" - three facts a caller must not see collapsed.
 *
 * The payload shapes are the two a caller can hold: the decoded payload the frame
 * reader hands back (`{ item_id }`), and the whole reply frame as a host reading
 * the socket sees it (`{ success, item_id }`).
 */

import { describe, expect, it } from "vitest";

import { wireIdOf } from "./capability-names";
import {
  QUEUE_REMOVE_CAPABILITY,
  QUEUE_REMOVE_MAX_ID_CHARS,
  decodeQueueRemoveReply,
  type QueueRemoveDecoded,
} from "./queue-remove";

/** The service word the capability table resolves this name to. */
const WIRE = wireIdOf(QUEUE_REMOVE_CAPABILITY);

/** The problem a decode reported, failing the test when it produced a receipt. */
function problemOf(decoded: QueueRemoveDecoded): string {
  expect(decoded.ok).toBe(false);

  if (decoded.ok) {
    throw new Error("the fixture decoded into a receipt where a problem was expected");
  }

  return decoded.problem;
}

describe("the capability the action issues", () => {
  it("resolves through the capability table", () => {
    // Red when: the name is misspelled or the table loses the row. A shell would
    // then send nothing, and the receipt cases below would pass on a command the
    // engine never receives.
    expect(WIRE).toBeTypeOf("string");
  });
});

describe("a receipt", () => {
  it("reads the id the engine echoed", () => {
    // Red when: the decoder looks for a different field, or the frame reader's
    // payload (`{ item_id }`) is not accepted as a reply.
    const decoded = decodeQueueRemoveReply({ item_id: "q-1" });

    expect(decoded).toEqual({ ok: true, value: { itemId: "q-1" } });
  });

  it("accepts the whole frame a host reads", () => {
    // Red when: `success: true` is treated as an unreadable payload. A host that
    // holds the frame itself passes both members.
    const decoded = decodeQueueRemoveReply({ success: true, item_id: "q-2" });

    expect(decoded).toEqual({ ok: true, value: { itemId: "q-2" } });
  });

  it("takes the contract's id field rather than a loosely named one", () => {
    // Red when: the decoder accepts `id` (or another near miss) and reports a
    // receipt for a member the contract does not declare.
    expect(problemOf(decodeQueueRemoveReply({ id: "q-3" }))).toBe("item_id");
  });
});

describe("a refusal is not a receipt", () => {
  it("reports refused when the engine said no", () => {
    // Red when: the verdict is ignored and a refusal carrying an id decodes into
    // a removal, which would withdraw a row that is still queued.
    expect(problemOf(decodeQueueRemoveReply({ success: false, item_id: "q-1" }))).toBe("refused");
  });

  it("reports refused rather than a missing id when the refusal carries none", () => {
    // Red when: the two facts collapse. "The engine said no" and "the engine said
    // yes in an unreadable shape" are different; a page draws different things.
    expect(problemOf(decodeQueueRemoveReply({ success: false }))).toBe("refused");
  });
});

describe("a reply that is not a receipt", () => {
  it.each([
    ["null", null],
    ["a string", "removed"],
    ["a list", []],
  ])("refuses %s as no payload", (_label, value) => {
    expect(problemOf(decodeQueueRemoveReply(value))).toBe("payload");
  });

  it.each([
    ["an absent id", {}],
    ["an empty id", { item_id: "" }],
    ["a numeric id", { item_id: 7 }],
    ["an over-long id", { item_id: "x".repeat(QUEUE_REMOVE_MAX_ID_CHARS + 1) }],
  ])("refuses %s as no usable id", (_label, value) => {
    expect(problemOf(decodeQueueRemoveReply(value))).toBe("item_id");
  });

  it("refuses a payload whose property access throws", () => {
    // Red when: the read is unguarded, so a hostile frame costs the caller's
    // whole handler instead of one decode.
    const hostile = {
      get item_id(): unknown {
        throw new Error("a socket payload is not trusted");
      },
    };

    expect(problemOf(decodeQueueRemoveReply(hostile))).toBe("payload");
  });
});
