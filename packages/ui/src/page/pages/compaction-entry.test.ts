/**
 * The one composer input that is a command.
 *
 * The table is the contract: only the exact literal is the command, and every
 * near miss stays on the message path. Each case is written so it fails if the
 * rule is loosened -- a prefix match breaks the "x" and "is a sentence" rows, a
 * case-insensitive match breaks the uppercase rows, and a "starts with a slash"
 * match breaks `/help`.
 */

import { describe, expect, it } from "vitest";

import { parseCompactionEntry } from "./compaction-entry.js";

describe("parseCompactionEntry", () => {
  it("reads the exact literal as the one command", () => {
    expect(parseCompactionEntry("/compact")).toBe("prepare");
  });

  it("trims the edges the composer already trims", () => {
    expect(parseCompactionEntry("  /compact  ")).toBe("prepare");
    expect(parseCompactionEntry("/compact\n")).toBe("prepare");
    expect(parseCompactionEntry("\t/compact ")).toBe("prepare");
  });

  it("keeps every near miss on the message path", () => {
    for (const text of [
      "/compact 3",
      "/compact --force",
      "/compact\t3",
      "/COMPACT",
      "/Compact",
      "/compactx",
      "/compact/",
      "/compact?",
      "/compact is a sentence",
      "/help",
      "/",
      "//compact",
      "hello /compact",
    ]) {
      expect(parseCompactionEntry(text), text).toBeNull();
    }
  });

  it("keeps empty and blank input on the message path", () => {
    expect(parseCompactionEntry("")).toBeNull();
    expect(parseCompactionEntry("   ")).toBeNull();
    expect(parseCompactionEntry("\n\t ")).toBeNull();
  });
});
