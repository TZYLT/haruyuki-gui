import { describe, expect, it } from "vitest";

import { decodeMemoryFile, decodeMemoryListChunk } from "./memory-codec.js";

const PATH = "notes/today.md";

function listEntry() {
  return {
    relative_path: PATH,
    is_system: false,
    description: "today",
    content: "# Today",
    size: 7,
    kind: "markdown",
    mime_type: "text/markdown",
    references: [],
  };
}

describe("memory-codec stripped frame payloads", () => {
  it("decodes a frame-reader-stripped list chunk without an explicit success flag", () => {
    const stripped = {
      entries: [listEntry()],
      done: true,
      total: 1,
      memfs_enabled: true,
      memfs_initialized: true,
    };

    expect(decodeMemoryListChunk(stripped)).toMatchObject({
      kind: "value",
      value: { total: 1, done: true, entries: [{ path: PATH }] },
    });
    expect(decodeMemoryListChunk({ error: "EACCES" })).toEqual({
      kind: "refused",
      message: "EACCES",
    });
    expect(decodeMemoryListChunk({ success: "yes", entries: [], done: true, total: 0 })).toEqual({
      kind: "unreadable",
      problem: "payload",
    });
    expect(decodeMemoryListChunk({})).toEqual({
      kind: "unreadable",
      problem: "payload",
    });
  });

  it("decodes a frame-reader-stripped file reply without an explicit success flag", () => {
    expect(decodeMemoryFile({ path: PATH, encoding: "utf8", content: "# Today" })).toEqual({
      kind: "value",
      value: { path: PATH, encoding: "utf8", content: "# Today" },
    });
  });
});
