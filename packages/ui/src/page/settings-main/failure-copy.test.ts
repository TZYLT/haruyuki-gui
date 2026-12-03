/**
 * The reason line's one rule: quote the host, or say nothing.
 *
 * `failureSentence` picks the sentence a reader acts on and is covered through
 * the bodies that draw it. What is tested here is the other half, which has no
 * copy of its own: whether a failure carries a reason at all, and whether the
 * reason survives untouched apart from the surrounding whitespace. The failure
 * that motivated it carried a git report with a newline in it, so a version that
 * normalised the text would have hidden the line that named the failing command.
 */

import { describe, expect, it } from "vitest";

import { failureDetailOf } from "./failure-copy.js";

describe("failureDetailOf", () => {
  it("returns the reason verbatim, newlines included", () => {
    // Red when: the helper collapses or truncates the report. An engine refusal
    // is often a command plus its stderr, and both lines matter.
    const detail = "Command failed: git commit\nerror: a hook failed";

    expect(failureDetailOf({ phase: "save", detail })).toBe(detail);
  });

  it("trims the surrounding whitespace only", () => {
    // Red when: the reason is drawn with the padding a reply happened to carry,
    // which shows up as an indented line under the phase sentence.
    expect(failureDetailOf({ phase: "read", detail: "  refused  " })).toBe("refused");
  });

  it("is null when the host sent no reason", () => {
    // Red when: an absent reason becomes "" and the surfaces draw an empty row.
    expect(failureDetailOf({ phase: "save", detail: null })).toBeNull();
  });

  it("is null when the reason is only whitespace", () => {
    // Red when: a reply that sent spaces draws a blank quotation, which reads as
    // a detail the reader failed to see rather than as no detail at all.
    expect(failureDetailOf({ phase: "effect", detail: " \n\t " })).toBeNull();
  });
});
