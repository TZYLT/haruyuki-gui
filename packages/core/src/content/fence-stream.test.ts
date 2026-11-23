import { describe, expect, it } from "vitest";

import { createFenceState, feedFence, finishFence, scanFence } from "./fence.js";

/**
 * The segments of a feed, with adjacent prose merged.
 *
 * The scanner may report one line of prose in more than one piece; what a caller
 * draws is the concatenation, so that is what has to be stable.
 */
function merged(
  segments: readonly { readonly kind: string; readonly text?: string }[],
): readonly { readonly kind: string; readonly text?: string }[] {
  const out: { kind: string; text?: string }[] = [];

  for (const segment of segments) {
    const previous = out.at(-1);

    if (segment.kind === "text" && previous !== undefined && previous.kind === "text") {
      previous.text = `${previous.text ?? ""}${segment.text ?? ""}`;
      continue;
    }

    out.push({ ...segment });
  }

  return out;
}

/** Feed one string a chunk at a time, then flush. */
function feedChunks(chunks: readonly string[]) {
  const state = createFenceState();
  const segments: { kind: string; text?: string }[] = [];

  for (const chunk of chunks) {
    segments.push(...feedFence(state, chunk));
  }

  segments.push(...finishFence(state));

  return merged(segments);
}

describe("streaming a paragraph with no line break", () => {
  it("reports the prose before the line ends", () => {
    const state = createFenceState();

    // "h" is not a fence character, so this line can never open a fence.
    expect(feedFence(state, "h")).toEqual([{ kind: "text", text: "h" }]);
    // What follows is the same line of prose, reported as it arrives.
    expect(feedFence(state, "el")).toEqual([{ kind: "text", text: "el" }]);
    expect(feedFence(state, "lo")).toEqual([{ kind: "text", text: "lo" }]);
  });

  it("still holds a line whose first character could open a fence", () => {
    const state = createFenceState();

    expect(feedFence(state, "```ts")).toEqual([]);
    expect(feedFence(state, "\nconst a = 1;\n")).toEqual([
      { kind: "code-open", info: "ts" },
      { kind: "code-text", text: "const a = 1;\n" },
    ]);
  });

  it("holds prose that is only leading spaces so far", () => {
    const state = createFenceState();

    // The line could still become "   ```"; nothing decisive has arrived.
    expect(feedFence(state, "   ")).toEqual([]);
    expect(feedFence(state, "text")).toEqual([{ kind: "text", text: "   text" }]);
  });

  it("draws the same text whether fed whole or in pieces", () => {
    const input = "intro\n   ```ts\nconst a = `x`;\n\n```   \nafter\n~~~\nbody\n~~~\ntail";

    const whole = merged(scanFence(input).map((s) => ({ ...s })));
    const byChars = feedChunks(input.split(""));
    const byWords = feedChunks(input.split(/(?=\s)/));

    expect(byChars).toEqual(whole);
    expect(byWords).toEqual(whole);
  });

  it("draws a whole sentence if it never gets a newline", () => {
    const state = createFenceState();

    const first = feedFence(state, "**【消息 1】** 文件建好");
    expect(first).toEqual([{ kind: "text", text: "**【消息 1】** 文件建好" }]);
    // No newline ever arrives; the tail is what is still owed.
    expect(feedFence(state, "。第二步。")).toEqual([{ kind: "text", text: "。第二步。" }]);
  });
});
