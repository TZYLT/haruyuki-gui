/**
 * The tool-outcome classifier, branch by branch.
 *
 * The classifier exists so that a card can say "the command exited 2" without
 * ever saying "it exited 0" when the engine said nothing. Most of these tests
 * are therefore about the *absence* arm of a measurement, not the happy path:
 * an absent exit code must stay `null` and must name its reason.
 *
 * Each `describe` maps to one branch of `classifyToolCall`, and the comments say
 * which one, so a future branch that nothing reaches shows up as a gap here.
 */

import type { ToolCallBlock } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { toolCallBlock } from "./test-fixtures.js";
import { classifyToolCall, parseExitCode } from "./tool-outcome.js";

/**
 * Build a tool call whose result is raw text, the shape the fold keeps when the
 * engine sends `tool_return` as a string.
 *
 * @param overrides fields to replace
 * @returns the block
 */
function textBlock(overrides: Partial<ToolCallBlock> = {}): ToolCallBlock {
  return toolCallBlock(overrides);
}

describe("pending states", () => {
  // Branch 1: `awaiting_approval` returns before any result is read.
  it("does not make an awaiting-approval call collapsible", () => {
    const outcome = classifyToolCall(textBlock({ status: "awaiting_approval" }));

    expect(outcome.kind).toBe("pending");
    expect(outcome.collapsible).toBe(false);
    expect(outcome.executionState).toBe("awaiting_approval");
  });

  // Branch 2: `running` is pending too, and distinguishable from approval.
  it("does not make a running call collapsible, and names it running", () => {
    const outcome = classifyToolCall(textBlock({ status: "running" }));

    expect(outcome.kind).toBe("pending");
    expect(outcome.collapsible).toBe(false);
    expect(outcome.executionState).toBe("running");

    if (outcome.kind === "pending") {
      expect(outcome.state).toBe("running");
      expect(outcome.exitCode).toEqual({ present: false, value: null, reason: "not-terminal" });
    }
  });

  it("reads a running call's exit code as not-terminal rather than zero", () => {
    const outcome = classifyToolCall(textBlock({ status: "running", result: "Exit code: 0" }));

    expect(outcome.kind).toBe("pending");
    expect(outcome.exitCode.present).toBe(false);
    expect(outcome.exitCode.value).toBeNull();
  });
});

describe("ok", () => {
  // Branch 3: a successful call with no failure signal anywhere.
  it("classifies a clean success as ok with an absent exit code", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "success", result: "a3-tool-ok", name: "Bash" }),
    );

    expect(outcome.kind).toBe("ok");
    expect(outcome.collapsible).toBe(true);
    expect(outcome.exitCode).toEqual({ present: false, value: null, reason: "absent" });
  });

  it("treats a stated exit code of 0 as ok, not as non-zero", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "success", result: "built\nExit code: 0" }),
    );

    expect(outcome.kind).toBe("ok");
    expect(outcome.exitCode).toEqual({ present: true, value: 0 });
  });

  it("classifies a null result as ok rather than throwing", () => {
    const outcome = classifyToolCall(textBlock({ status: "success", result: null }));

    expect(outcome.kind).toBe("ok");
    expect(outcome.exitCode.present).toBe(false);
  });
});

describe("non-zero", () => {
  // Branch 4: a non-zero code is stated, and it outranks the engine's status.
  it("classifies 'Exit code: N' as non-zero even when the status is success", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "success", result: "boom\nExit code: 2", name: "Bash" }),
    );

    expect(outcome.kind).toBe("non-zero");
    expect(outcome.exitCode).toEqual({ present: true, value: 2 });
  });

  it("classifies a failing command as non-zero, not as a tool failure", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "error", result: "Exit code: 1\nnpm ERR! missing script" }),
    );

    expect(outcome.kind).toBe("non-zero");

    if (outcome.kind === "non-zero") {
      expect(outcome.exitCode.value).toBe(1);
      expect(outcome.summary).toContain("exit 1");
    }
  });

  it("parses the bracketed form the background writer appends", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "error", result: "some output\n[exit code: 3]" }),
    );

    expect(outcome.kind).toBe("non-zero");
    expect(outcome.exitCode).toEqual({ present: true, value: 3 });
  });

  it("takes the last stated code when the text states more than one", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "error", result: "Exit code: 0\nrerun\nExit code: 4" }),
    );

    expect(outcome.exitCode).toEqual({ present: true, value: 4 });
  });

  it("handles a negative code", () => {
    const outcome = classifyToolCall(textBlock({ status: "error", result: "[exit code: -9]" }));

    expect(outcome.exitCode).toEqual({ present: true, value: -9 });
  });
});

describe("content-error", () => {
  // Branch 5: success, no non-zero code, but the content reports a problem.
  it("classifies a missing replacement string as a content error", () => {
    const outcome = classifyToolCall(
      textBlock({
        status: "success",
        result: "String to replace not found in file.\nString: const a = 1;",
        name: "Edit",
      }),
    );

    expect(outcome.kind).toBe("content-error");

    if (outcome.kind === "content-error") {
      expect(outcome.signal).toBe("string to replace not found in file");
    }
  });

  it("classifies a missing path as a content error", () => {
    const outcome = classifyToolCall(
      textBlock({
        status: "success",
        result: "File does not exist. Attempted path: /tmp/nope.ts",
      }),
    );

    expect(outcome.kind).toBe("content-error");
  });

  it("does not mistake a plain mention of the word error for a content error", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "success", result: "0 errors, 12 files checked" }),
    );

    expect(outcome.kind).toBe("ok");
  });
});

describe("failed", () => {
  // Branch 6: an interrupt sentence means the tool never produced a result.
  it("classifies an interruption as failed/interrupted", () => {
    const outcome = classifyToolCall(textBlock({ status: "error", result: "Interrupted by user" }));

    expect(outcome.kind).toBe("failed");

    if (outcome.kind === "failed") {
      expect(outcome.reason).toBe("interrupted");
    }
  });

  // Branch 7: a refusal is a failure, and is named separately from an interrupt.
  it("classifies a permission refusal as failed/refused", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "error", result: "Bash is denied by permission rules" }),
    );

    expect(outcome.kind).toBe("failed");

    if (outcome.kind === "failed") {
      expect(outcome.reason).toBe("refused");
    }
  });

  // Branch 8: a turn that ended while the call was open.
  it("classifies an incomplete call as failed/incomplete", () => {
    const outcome = classifyToolCall(textBlock({ status: "incomplete" }));

    expect(outcome.kind).toBe("failed");

    if (outcome.kind === "failed") {
      expect(outcome.reason).toBe("incomplete");
      expect(outcome.collapsible).toBe(true);
    }
  });

  // Branch 9: the tool's own code errored, with no exit code and no signal.
  it("classifies a bare error status as failed/tool-error", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "error", result: "TypeError: undefined is not a function" }),
    );

    expect(outcome.kind).toBe("failed");

    if (outcome.kind === "failed") {
      expect(outcome.reason).toBe("tool-error");
    }
  });

  it("prefers an interrupt over a stated exit code", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "error", result: "Exit code: 1\nInterrupted by user" }),
    );

    expect(outcome.kind).toBe("failed");

    if (outcome.kind === "failed") {
      expect(outcome.reason).toBe("interrupted");
      expect(outcome.exitCode).toEqual({ present: true, value: 1 });
    }
  });
});

describe("result shapes", () => {
  it("reads text out of an array of content parts", () => {
    const outcome = classifyToolCall(
      textBlock({
        status: "error",
        result: [
          { type: "text", text: "line one" },
          { type: "text", text: "Exit code: 5" },
        ],
      }),
    );

    expect(outcome.kind).toBe("non-zero");
    expect(outcome.exitCode).toEqual({ present: true, value: 5 });
  });

  it("reads a diagnostic record by its payload keys", () => {
    const outcome = classifyToolCall(
      textBlock({
        status: "error",
        result: { tool_call_id: "call-1", stderr: "fatal: not a git repository", stdout: "" },
      }),
    );

    expect(outcome.kind).toBe("failed");
  });

  it("ignores a non-text part instead of guessing at it", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "success", result: [{ type: "image", data: "AAAA" }] }),
    );

    expect(outcome.kind).toBe("ok");
    expect(outcome.exitCode.present).toBe(false);
  });

  it("does not read an exit code out of a sentence quoting one", () => {
    const outcome = classifyToolCall(
      textBlock({
        status: "success",
        result: "The previous failure reported Exit code: 1 in its log.",
      }),
    );

    expect(outcome.exitCode.present).toBe(false);
    expect(outcome.kind).toBe("ok");
  });
});

describe("summary", () => {
  it("bounds a huge output to one short line", () => {
    const dump = Array.from({ length: 400 }, (_, index) => `line ${String(index)}`).join("\n");
    const outcome = classifyToolCall(
      textBlock({ status: "error", result: `Exit code: 1\n${dump}`, name: "Bash" }),
    );

    expect(outcome.summary.length).toBeLessThanOrEqual(96);
    expect(outcome.summary).not.toContain("\n");
    expect(outcome.summary).not.toContain("line 399");
    expect(outcome.summary).toContain("Bash");
  });

  it("starts with the tool name so a collapsed row is scannable", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "success", result: "ok", name: "ReadFile" }),
    );

    expect(outcome.summary.startsWith("ReadFile")).toBe(true);
  });

  it("truncates a summary whose label alone overflows the bound", () => {
    const longName = "T".repeat(200);
    const outcome = classifyToolCall(
      textBlock({ status: "success", result: "ok", name: longName }),
    );

    expect(outcome.summary.length).toBeLessThanOrEqual(96);
    expect(outcome.summary.endsWith("\u2026")).toBe(true);
    expect(outcome.summary).not.toContain(longName);
  });

  it("degrades an unnamed tool to a generic label without throwing", () => {
    const outcome = classifyToolCall(textBlock({ status: "success", result: null, name: null }));

    expect(outcome.toolName).toBeNull();
    expect(outcome.summary).toBe("tool \u00b7 ok");
  });

  it("treats an empty tool name as unnamed", () => {
    const outcome = classifyToolCall(textBlock({ status: "success", result: null, name: "" }));

    expect(outcome.toolName).toBeNull();
    expect(outcome.summary.startsWith("tool")).toBe(true);
  });

  it("never throws for a tool name it has never seen", () => {
    const outcome = classifyToolCall(
      textBlock({ status: "success", result: "done", name: "SomeFutureTool" }),
    );

    expect(outcome.kind).toBe("ok");
    expect(outcome.summary).toContain("SomeFutureTool");
  });
});

describe("duration", () => {
  it("reports duration as not reported, never as zero", () => {
    const outcome = classifyToolCall(textBlock({ status: "success", result: "ok" }));

    expect(outcome.duration).toEqual({
      present: false,
      value: null,
      reason: "not-reported",
    });
    expect(outcome.duration.value).not.toBe(0);
  });

  it("keeps duration absent on a terminal failure too", () => {
    const outcome = classifyToolCall(textBlock({ status: "error", result: "Exit code: 1" }));

    expect(outcome.duration.present).toBe(false);
    expect(outcome.duration.value).toBeNull();
  });
});

describe("parseExitCode", () => {
  it("returns an absent measurement for empty text", () => {
    expect(parseExitCode("")).toEqual({ present: false, value: null, reason: "absent" });
  });

  it("returns an absent measurement for text with no code", () => {
    expect(parseExitCode("all good")).toEqual({
      present: false,
      value: null,
      reason: "absent",
    });
  });

  it("accepts surrounding whitespace on the code line", () => {
    expect(parseExitCode("  Exit code: 7  ")).toEqual({ present: true, value: 7 });
  });

  it("does not accept a code line embedded mid-sentence", () => {
    expect(parseExitCode("see Exit code: 7 for details").present).toBe(false);
  });
});
