/**
 * Snippet projection tests.
 *
 * Three things are worth locking here and none of them is a rendering detail:
 * what the function refuses to quote (system prompts, reasoning, tool payloads,
 * hidden content), how an unknown shape degrades (empty plus a reason, never a
 * guess), and that truncation is a flag rather than an ellipsis. The code-point
 * case is here because a naive `slice` would split an emoji and the row would
 * show a replacement glyph that looks like a defect in the engine's answer.
 */

import { describe, expect, it } from "vitest";

import {
  extractMessageSearchSnippet,
  MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS,
} from "./message-search-snippet.js";

/**
 * One user or assistant message record, in the SDK's own field names.
 *
 * @param messageType the SDK message type
 * @param content the content member
 * @returns a record shaped like a search result element
 */
function message(messageType: string, content: unknown): Record<string, unknown> {
  return { message_type: messageType, content };
}

describe("visible text", () => {
  it("extracts a user message's string content", () => {
    expect(extractMessageSearchSnippet(message("user_message", "hello there"))).toEqual({
      text: "hello there",
      truncated: false,
      reason: null,
    });
  });

  it("extracts an assistant message's string content", () => {
    expect(extractMessageSearchSnippet(message("assistant_message", "the answer"))).toEqual({
      text: "the answer",
      truncated: false,
      reason: null,
    });
  });

  it("concatenates adjacent text parts exactly, skipping non-text parts", () => {
    const snippet = extractMessageSearchSnippet(
      message("assistant_message", [
        { type: "text", text: "first " },
        { type: "reasoning", text: "not shown" },
        { type: "image", source: {} },
        { type: "text", text: "second" },
      ]),
    );

    expect(snippet.text).toBe("first second");
    expect(snippet.reason).toBeNull();
  });

  it("accepts bare strings inside a content array", () => {
    expect(extractMessageSearchSnippet(message("user_message", ["one", " two"]))).toEqual({
      text: "one two",
      truncated: false,
      reason: null,
    });
  });

  it("accepts one untyped part object as the whole content", () => {
    expect(
      extractMessageSearchSnippet(message("assistant_message", { text: "single part" })),
    ).toEqual({ text: "single part", truncated: false, reason: null });
  });

  it("trims the result", () => {
    expect(extractMessageSearchSnippet(message("user_message", "  padded  ")).text).toBe("padded");
  });

  it("falls back to a string role when the message type is not a string", () => {
    const snippet = extractMessageSearchSnippet({
      message_type: 42,
      role: "user",
      content: "from the role",
    });

    expect(snippet.text).toBe("from the role");
  });
});

describe("withheld kinds", () => {
  it("withholds a system prompt", () => {
    expect(extractMessageSearchSnippet(message("system_message", "you must obey"))).toEqual({
      text: "",
      truncated: false,
      reason: "withheld-message",
    });
  });

  it("withholds a reasoning message", () => {
    const snippet = extractMessageSearchSnippet({
      message_type: "reasoning_message",
      reasoning: "internal thinking",
    });

    expect(snippet).toEqual({ text: "", truncated: false, reason: "withheld-message" });
  });

  it("withholds hidden reasoning", () => {
    const snippet = extractMessageSearchSnippet({
      message_type: "hidden_reasoning_message",
      state: "redacted",
      hidden_reasoning: "redacted text",
    });

    expect(snippet).toEqual({ text: "", truncated: false, reason: "withheld-message" });
  });

  it("withholds a tool call and never leaks its argument JSON", () => {
    const snippet = extractMessageSearchSnippet({
      message_type: "tool_call_message",
      tool_call: { name: "Bash", arguments: '{"command":"rm -rf /"}' },
      content: '{"command":"rm -rf /"}',
    });

    expect(snippet).toEqual({ text: "", truncated: false, reason: "withheld-message" });
    expect(snippet.text).not.toContain("rm -rf");
  });

  it("withholds a tool return", () => {
    expect(
      extractMessageSearchSnippet({
        message_type: "tool_return_message",
        tool_return: "Exit code: 0",
      }),
    ).toEqual({ text: "", truncated: false, reason: "withheld-message" });
  });

  it("withholds a client tool event", () => {
    for (const messageType of ["client_tool_start", "client_tool_end"]) {
      expect(
        extractMessageSearchSnippet({ message_type: messageType, content: "tool payload" }),
      ).toEqual({ text: "", truncated: false, reason: "withheld-message" });
    }
  });

  it("withholds a summary, an event and an error", () => {
    for (const messageType of ["summary_message", "event_message", "error_message"]) {
      expect(extractMessageSearchSnippet({ message_type: messageType, content: "x" })).toEqual({
        text: "",
        truncated: false,
        reason: "withheld-message",
      });
    }
  });
});

describe("unknown shapes", () => {
  it("reports an unknown message type instead of quoting its content", () => {
    expect(
      extractMessageSearchSnippet({ message_type: "brand_new_message", content: "maybe visible" }),
    ).toEqual({ text: "", truncated: false, reason: "unknown-message" });
  });

  it("reports an unknown role", () => {
    expect(extractMessageSearchSnippet({ role: "operator", content: "maybe visible" })).toEqual({
      text: "",
      truncated: false,
      reason: "unknown-message",
    });
  });

  it("reports a record with neither type nor role", () => {
    expect(extractMessageSearchSnippet({ content: "no classification" })).toEqual({
      text: "",
      truncated: false,
      reason: "unknown-message",
    });
  });

  it("reports a non-record element", () => {
    for (const raw of [null, undefined, 42, "text", ["array"]]) {
      expect(extractMessageSearchSnippet(raw)).toEqual({
        text: "",
        truncated: false,
        reason: "not-a-record",
      });
    }
  });

  it("treats non-string content as empty text, not as a crash", () => {
    expect(extractMessageSearchSnippet(message("user_message", 42))).toEqual({
      text: "",
      truncated: false,
      reason: "empty-text",
    });
  });

  it("skips content parts whose text member is not a string", () => {
    expect(
      extractMessageSearchSnippet(
        message("assistant_message", [{ type: "text", text: 7 }, { type: "text" }]),
      ),
    ).toEqual({ text: "", truncated: false, reason: "empty-text" });
  });

  it("treats blank content as empty text", () => {
    expect(extractMessageSearchSnippet(message("user_message", "   "))).toEqual({
      text: "",
      truncated: false,
      reason: "empty-text",
    });
  });
});

describe("length limit", () => {
  it("uses 200 characters by default", () => {
    const long = "x".repeat(MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS + 1);
    const snippet = extractMessageSearchSnippet(message("user_message", long));

    expect(snippet.text).toHaveLength(MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS);
    expect(snippet.truncated).toBe(true);
  });

  it("does not flag text that exactly fits the default", () => {
    const exact = "x".repeat(MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS);

    expect(extractMessageSearchSnippet(message("user_message", exact))).toEqual({
      text: exact,
      truncated: false,
      reason: null,
    });
  });

  it("cuts to the caller's limit and appends no ellipsis", () => {
    const snippet = extractMessageSearchSnippet(message("assistant_message", "y".repeat(250)), {
      maxChars: 20,
    });

    expect(snippet.text).toBe("y".repeat(20));
    expect(snippet.truncated).toBe(true);
    expect(snippet.text).not.toContain("…");
    expect(snippet.text).not.toContain("...");
  });

  it("cuts by code point, never inside a surrogate pair", () => {
    const snippet = extractMessageSearchSnippet(message("user_message", "😀".repeat(5)), {
      maxChars: 2,
    });

    expect(snippet.text).toBe("😀😀");
    expect(Array.from(snippet.text)).toHaveLength(2);
    expect(snippet.text).not.toContain("\uFFFD");
    expect(snippet.truncated).toBe(true);
  });

  it("drops trailing whitespace left by the cut", () => {
    const snippet = extractMessageSearchSnippet(message("user_message", "hello   world"), {
      maxChars: 8,
    });

    expect(snippet.text).toBe("hello");
    expect(snippet.truncated).toBe(true);
  });

  it("returns no text when the caller asks for none, and says it was cut", () => {
    expect(
      extractMessageSearchSnippet(message("user_message", "something"), { maxChars: 0 }),
    ).toEqual({ text: "", truncated: true, reason: null });
  });

  it("clamps a negative limit to zero", () => {
    expect(
      extractMessageSearchSnippet(message("user_message", "something"), { maxChars: -10 }),
    ).toEqual({ text: "", truncated: true, reason: null });
  });

  it("falls back to the default for a value that is not a finite number", () => {
    const long = "x".repeat(MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS + 5);

    expect(
      extractMessageSearchSnippet(message("user_message", long), { maxChars: Number.NaN }).text,
    ).toHaveLength(MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS);
    expect(
      extractMessageSearchSnippet(message("user_message", long), {
        maxChars: Number.POSITIVE_INFINITY,
      }).text,
    ).toHaveLength(MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS);
  });
});

describe("purity", () => {
  it("does not mutate the input record", () => {
    const content = [{ type: "text", text: "unchanged" }];
    const raw = message("user_message", content);
    const snapshot = JSON.parse(JSON.stringify(raw)) as unknown;

    extractMessageSearchSnippet(raw);

    expect(raw).toEqual(snapshot);
    expect(content).toEqual([{ type: "text", text: "unchanged" }]);
  });

  it("returns a new value for the same input", () => {
    const raw = message("user_message", "same");

    expect(extractMessageSearchSnippet(raw)).toEqual(extractMessageSearchSnippet(raw));
    expect(extractMessageSearchSnippet(raw)).not.toBe(extractMessageSearchSnippet(raw));
  });
});
