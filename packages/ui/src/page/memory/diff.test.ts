/**
 * The unified-diff reader the version panel draws from.
 *
 * The parser is asserted against the text git writes rather than against its
 * own structure: a file's path comes from its `---`/`+++` headers, a deleted
 * file has one path, an added file has the other, and the lines of a hunk keep
 * their numbers on both sides. The side-by-side drawing is asserted on the one
 * property that makes it readable -- both columns have the same number of rows,
 * with a blank opposite a line the other side does not have.
 */

import { describe, expect, it } from "vitest";

import {
  memoryDiffFilesFor,
  memoryDiffSplitOf,
  memoryDiffTextOf,
  parseMemoryDiff,
} from "./diff.js";

/** One commit that changed two files, one of them twice. */
const TWO_FILES = [
  "diff --git a/notes/today.md b/notes/today.md",
  "index 1111111..2222222 100644",
  "--- a/notes/today.md",
  "+++ b/notes/today.md",
  "@@ -1,3 +1,3 @@",
  " # Today",
  "-A note kept by the agent.",
  "+A note kept at this commit.",
  " ## Later",
  "@@ -9,2 +9,3 @@ section",
  " Bought milk",
  "+Wrote it down",
  "diff --git a/notes/plan.md b/notes/plan.md",
  "--- a/notes/plan.md",
  "+++ b/notes/plan.md",
  "@@ -1 +1 @@",
  "-old plan",
  "+new plan",
].join("\n");

describe("memory diff reader", () => {
  it("reads one entry per file section, with the git prefix removed", () => {
    const files = parseMemoryDiff(TWO_FILES);

    expect(files).toHaveLength(2);
    expect(files[0]?.path).toBe("notes/today.md");
    expect(files[0]?.oldPath).toBe("notes/today.md");
    expect(files[0]?.newPath).toBe("notes/today.md");
    expect(files[0]?.hunks).toHaveLength(2);
    expect(files[1]?.path).toBe("notes/plan.md");
    expect(files[1]?.hunks).toHaveLength(1);
  });

  it("numbers each line on the side it belongs to", () => {
    const hunk = parseMemoryDiff(TWO_FILES)[0]?.hunks[0];

    expect(hunk?.lines.map((line) => line.kind)).toEqual([
      "context",
      "removed",
      "added",
      "context",
    ]);
    expect(hunk?.lines[0]).toMatchObject({ text: "# Today", oldLine: 1, newLine: 1 });
    expect(hunk?.lines[1]).toMatchObject({ text: "A note kept by the agent.", oldLine: 2 });
    expect(hunk?.lines[1]?.newLine).toBeNull();
    expect(hunk?.lines[2]).toMatchObject({ text: "A note kept at this commit.", newLine: 2 });
    expect(hunk?.lines[2]?.oldLine).toBeNull();
    expect(hunk?.lines[3]).toMatchObject({ oldLine: 3, newLine: 3 });
  });

  it("reads the second hunk's own line numbers rather than continuing the first", () => {
    const hunk = parseMemoryDiff(TWO_FILES)[0]?.hunks[1];

    expect(hunk?.oldStart).toBe(9);
    expect(hunk?.newStart).toBe(9);
    expect(hunk?.lines[0]).toMatchObject({ text: "Bought milk", oldLine: 9, newLine: 9 });
    expect(hunk?.lines[1]).toMatchObject({ text: "Wrote it down", newLine: 10 });
  });

  it("keeps an added or deleted file's missing side as null", () => {
    const added = parseMemoryDiff(
      [
        "diff --git a/notes/new.md b/notes/new.md",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/notes/new.md",
        "@@ -0,0 +1 @@",
        "+first line",
      ].join("\n"),
    )[0];

    expect(added?.oldPath).toBeNull();
    expect(added?.newPath).toBe("notes/new.md");
    expect(added?.path).toBe("notes/new.md");
  });

  it("keeps a section with no hunk as a file, because a binary change has none", () => {
    const binary = parseMemoryDiff(
      [
        "diff --git a/assets/logo.png b/assets/logo.png",
        "index 1111111..2222222 100644",
        "Binary files a/assets/logo.png and b/assets/logo.png differ",
      ].join("\n"),
    );

    expect(binary).toHaveLength(1);
    expect(binary[0]?.path).toBe("assets/logo.png");
    expect(binary[0]?.hunks).toHaveLength(0);
    expect(binary[0]?.raw).toContain("Binary files");
  });

  it("answers no section for an empty diff", () => {
    expect(parseMemoryDiff("")).toEqual([]);
    expect(parseMemoryDiff("  \n")).toEqual([]);
  });

  it("narrows a commit's diff to one path, and keeps every file for the whole commit", () => {
    const files = parseMemoryDiff(TWO_FILES);

    expect(memoryDiffFilesFor(files, "notes/plan.md").map((file) => file.path)).toEqual([
      "notes/plan.md",
    ]);
    expect(memoryDiffFilesFor(files, "notes/gone.md")).toEqual([]);
    expect(memoryDiffFilesFor(files, null)).toHaveLength(2);
  });

  it("rebuilds the drawn text from the sections it kept", () => {
    const files = parseMemoryDiff(TWO_FILES);
    const one = memoryDiffFilesFor(files, "notes/plan.md");
    const text = memoryDiffTextOf(one);

    expect(text).toContain("a/notes/plan.md");
    expect(text).toContain("+new plan");
    expect(text).not.toContain("notes/today.md");
    expect(memoryDiffTextOf([])).toBe("");
  });

  it("aligns both side-by-side columns onto the same rows", () => {
    const file = parseMemoryDiff(TWO_FILES)[0];

    expect(file).toBeDefined();

    const split = memoryDiffSplitOf(file!);

    expect(split.before).toHaveLength(split.after.length);
    // The first hunk's two-line header, then context, a changed pair, context.
    expect(split.before).toEqual([
      "@@ -1,3 +1,3 @@",
      " # Today",
      "-A note kept by the agent.",
      " ## Later",
      "@@ -9,2 +9,3 @@ section",
      " Bought milk",
      "",
    ]);
    expect(split.after).toEqual([
      "@@ -1,3 +1,3 @@",
      " # Today",
      "+A note kept at this commit.",
      " ## Later",
      "@@ -9,2 +9,3 @@ section",
      " Bought milk",
      "+Wrote it down",
    ]);
  });

  it("pads the side that has fewer lines when a change is unbalanced", () => {
    const file = parseMemoryDiff(
      [
        "diff --git a/a.ts b/a.ts",
        "--- a/a.ts",
        "+++ b/a.ts",
        "@@ -1,2 +1,1 @@",
        "-one",
        "-two",
        "+replacement",
      ].join("\n"),
    )[0];

    const split = memoryDiffSplitOf(file!);

    expect(split.before).toEqual(["@@ -1,2 +1,1 @@", "-one", "-two"]);
    expect(split.after).toEqual(["@@ -1,2 +1,1 @@", "+replacement", ""]);
  });
});
