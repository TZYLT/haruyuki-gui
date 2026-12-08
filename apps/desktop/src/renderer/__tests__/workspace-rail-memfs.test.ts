import { describe, expect, it } from "vitest";

import {
  formatExactBytes,
  formatRailCompactTokens,
  formatTurnClock,
  parseUnifiedDiffStats,
  summarizeMemfsCard,
} from "../workspace-rail-stats.js";

describe("workspace rail MemFS helpers", () => {
  it("counts added and deleted lines while ignoring unified diff headers", () => {
    const diff = [
      "diff --git a/MEMORY.md b/MEMORY.md",
      "index 1111111..2222222 100644",
      "--- a/MEMORY.md",
      "+++ b/MEMORY.md",
      "@@ -1,2 +1,3 @@",
      " unchanged",
      "-removed line",
      "+added one",
      "+added two",
    ].join("\n");

    expect(parseUnifiedDiffStats(diff)).toEqual({ added: 2, deleted: 1 });
  });

  it("formats exact byte counts with comma separators", () => {
    expect(formatExactBytes(0)).toBe("0 B");
    expect(formatExactBytes(1176320)).toBe("1,176,320 B");
  });

  it("summarises latest commit, 7-day commits, and UTF-8 corpus bytes", () => {
    const now = Date.parse("2026-12-08T12:00:00.000Z");
    const entries = [
      { kind: "markdown", content: "你好", size: 2 }, // 6 UTF-8 bytes
      { kind: "image", content: "", size: 120 },
    ];
    const commits = [
      { sha: "aaa1111", message: "Update user notes", timestamp: "2026-12-08T10:00:00.000Z" },
      { sha: "bbb2222", message: "Older in window", timestamp: "2026-12-02T12:00:00.000Z" },
      { sha: "ccc3333", message: "Too old", timestamp: "2026-11-30T11:59:59.000Z" },
    ];

    expect(
      summarizeMemfsCard({
        entries,
        commits,
        latestDiff: "+++ b/a.md\n--- a/a.md\n+new line\n+second line\n-dropped\n",
        nowMs: now,
      }),
    ).toEqual({
      latestCommit: {
        sha: "aaa1111",
        message: "Update user notes",
        timestamp: "2026-12-08T10:00:00.000Z",
        added: 2,
        deleted: 1,
      },
      commits7d: 2,
      totalBytes: 126,
    });
  });

  it("formats rail token counts and turn elapsed clock", () => {
    expect(formatRailCompactTokens(0)).toBe("0");
    expect(formatRailCompactTokens(950)).toBe("950");
    expect(formatRailCompactTokens(1500)).toBe("1.5k");
    expect(formatRailCompactTokens(45000)).toBe("45k");
    expect(formatRailCompactTokens(1000000)).toBe("1M");

    expect(formatTurnClock(0)).toBe("00:00");
    expect(formatTurnClock(65_000)).toBe("01:05");
  });
});
