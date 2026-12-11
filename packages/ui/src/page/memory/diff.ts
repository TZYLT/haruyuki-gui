/**
 * The unified-diff text a memory commit answer carries, read as files, hunks and
 * lines, plus the two drawings the page offers for it.
 *
 * ## Why this module parses instead of drawing the text
 *
 * A unified diff is one string, and drawing it unchanged already works: the
 * page's content renderer highlights it with the diff grammar it already
 * registers. What a single string cannot do is answer "did this commit touch the
 * file I am reading", so the text is read into the structure git already wrote.
 * That structure is also what makes a side-by-side drawing possible without
 * inventing a second diff format: the two columns are the same lines, aligned on
 * the change blocks.
 *
 * ## What it refuses to guess
 *
 * A path is taken from the file's own `---`/`+++` headers, with the `a/`/`b/`
 * prefix removed; `/dev/null` (an added or deleted file) is `null` rather than
 * the string `/dev/null`. A section with no `diff --git` header is still a file
 * when its `---`/`+++` pair looks like one, and a section carrying neither keeps
 * its raw text with no path, so the page can draw the text and say it cannot tell
 * which file it belongs to. Nothing is decoded: a quoted path is unquoted, not
 * unescaped, because git only quotes paths the page has no other reading for.
 *
 * The `\ No newline at end of file` marker is dropped from the structured lines
 * while it stays in the raw text. It annotates the line before it rather than
 * being a line of either version, and a side-by-side column that carried it would
 * count it as a row.
 */

/** One line of one hunk, with its marker removed. */
export interface MemoryDiffLine {
  /** Which side of the change the line belongs to. */
  readonly kind: "context" | "added" | "removed";
  /** The line's text, without the leading `+`, `-` or space. */
  readonly text: string;
  /** The line's number before the commit, or `null` for an addition. */
  readonly oldLine: number | null;
  /** The line's number after the commit, or `null` for a removal. */
  readonly newLine: number | null;
}

/** One `@@` hunk. */
export interface MemoryDiffHunk {
  /** The raw `@@ -a,b +c,d @@` header. */
  readonly header: string;
  /** First line number on the side before the commit. */
  readonly oldStart: number;
  /** How many lines the hunk covers before the commit. */
  readonly oldCount: number;
  /** First line number on the side after the commit. */
  readonly newStart: number;
  /** How many lines the hunk covers after the commit. */
  readonly newCount: number;
  /** The hunk's lines, in the order the diff wrote them. */
  readonly lines: readonly MemoryDiffLine[];
}

/** One file section of a commit's diff. */
export interface MemoryDiffFile {
  /** The path the commit changed: the new path, or the old one when deleted. */
  readonly path: string;
  /** The path before the commit, or `null` for a file this commit created. */
  readonly oldPath: string | null;
  /** The path after the commit, or `null` for a file this commit removed. */
  readonly newPath: string | null;
  /** The section's header lines (`diff --git`, mode changes, index, `---`, `+++`). */
  readonly header: readonly string[];
  /** The hunks the section carries. A binary change has none. */
  readonly hunks: readonly MemoryDiffHunk[];
  /** The section's source text, unchanged, so the unified drawing loses nothing. */
  readonly raw: string;
}

/** Two aligned columns of one file's diff, as the side-by-side drawing takes them. */
export interface MemoryDiffSplit {
  /** The before column: context lines, removals, and blanks opposite additions. */
  readonly before: readonly string[];
  /** The after column: context lines, additions, and blanks opposite removals. */
  readonly after: readonly string[];
}

/** `@@ -oldStart,oldCount +newStart,newCount @@`, with an omitted count meaning one. */
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/** The prefix git writes in front of a path in a `---`/`+++` header. */
const OLD_PREFIX = "a/";
/** The prefix git writes in front of a path in a `+++` header. */
const NEW_PREFIX = "b/";
/** What git writes instead of a path when one side of the change has no file. */
const NO_FILE = "/dev/null";

/**
 * Whether a line begins a file section.
 *
 * `diff --git` is the canonical start. A `---` line followed by `+++` is
 * accepted too, because a diff produced without the extended header still names
 * both sides and is otherwise a `diff --git` section with one line missing.
 *
 * @param lines every line of the answer
 * @param index the line to read
 * @returns whether a section starts at this line
 */
function isFileStart(lines: readonly string[], index: number): boolean {
  const line = lines[index];

  if (line === undefined) return false;
  if (line.startsWith("diff --git ")) return true;

  const next = lines[index + 1];

  return line.startsWith("--- ") && next !== undefined && next.startsWith("+++ ");
}

/**
 * Read the new path out of a `diff --git a/… b/…` line.
 *
 * This is the fallback for a section that has no `---`/`+++` pair, which is what
 * a binary change looks like. A quoted path is unquoted but not unescaped, the
 * same trade the header reader makes.
 *
 * @param line the `diff --git` line
 * @returns the new-side path, or `null` when the line names none
 */
function pathOfGitLine(line: string): string | null {
  const match = / b\/(.+)$/u.exec(line);
  const value = match?.[1] ?? "";

  if (value === "") return null;

  const unquoted =
    value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;

  return unquoted === "" ? null : unquoted;
}

/**
 * Read one path out of a `---`/`+++` header.
 *
 * @param line the header line
 * @param prefix the prefix git wrote in front of the path
 * @returns the path without its prefix, or `null` when the side has no file
 */
function pathOfHeader(line: string, prefix: string): string | null {
  let value = line.slice(4).trim();
  const stamp = value.indexOf("\t");

  if (stamp >= 0) value = value.slice(0, stamp);
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1);
  }
  if (value === NO_FILE || value === "") return null;

  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

/**
 * Read one hunk, starting at its `@@` header.
 *
 * @param lines every line of the answer
 * @param start the header's index
 * @returns the hunk and the index after its last line
 */
function readHunk(
  lines: readonly string[],
  start: number,
): { readonly hunk: MemoryDiffHunk; readonly next: number } {
  const header = lines[start] ?? "";
  const match = HUNK_HEADER.exec(header);
  const oldStart = Number(match?.[1] ?? 0);
  const oldCount = match?.[2] === undefined ? 1 : Number(match[2]);
  const newStart = Number(match?.[3] ?? 0);
  const newCount = match?.[4] === undefined ? 1 : Number(match[4]);

  let oldLine = oldStart;
  let newLine = newStart;
  let index = start + 1;
  const body: MemoryDiffLine[] = [];

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const marker = line.charAt(0);

    if (HUNK_HEADER.test(line) || line.startsWith("diff --git ")) break;

    if (marker === "+") {
      body.push({ kind: "added", text: line.slice(1), oldLine: null, newLine });
      newLine += 1;
    } else if (marker === "-") {
      body.push({ kind: "removed", text: line.slice(1), oldLine, newLine: null });
      oldLine += 1;
    } else if (marker === " ") {
      body.push({ kind: "context", text: line.slice(1), oldLine, newLine });
      oldLine += 1;
      newLine += 1;
    } else if (line.startsWith("\\")) {
      // The no-newline marker annotates the line before it; it is not a line.
    } else {
      // A blank separator, or text this reader cannot place: the hunk ends here
      // and the caller decides whether a new section starts.
      break;
    }

    index += 1;
  }

  return {
    hunk: { header, oldStart, oldCount, newStart, newCount, lines: body },
    next: index,
  };
}

/**
 * Read a commit's unified diff as files.
 *
 * @param text the diff text `memory.commitDiff` returned
 * @returns one entry per file section, in the order the diff wrote them
 */
export function parseMemoryDiff(text: string): readonly MemoryDiffFile[] {
  if (text.trim() === "") return [];

  const lines = text.split("\n");

  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const files: MemoryDiffFile[] = [];
  let index = 0;

  while (index < lines.length) {
    if (!isFileStart(lines, index)) {
      index += 1;
      continue;
    }

    const start = index;
    const header: string[] = [];

    while (index < lines.length && !HUNK_HEADER.test(lines[index] ?? "")) {
      const line = lines[index] ?? "";

      // A section's own `---`/`+++` lines look exactly like the start of a
      // header-less section, so only `diff --git` ends the header being read.
      if (index > start && line.startsWith("diff --git ")) break;
      header.push(line);
      index += 1;
    }

    const hunks: MemoryDiffHunk[] = [];

    while (index < lines.length && HUNK_HEADER.test(lines[index] ?? "")) {
      const read = readHunk(lines, index);

      hunks.push(read.hunk);
      index = read.next;
    }

    const oldHeader = header.find((line) => line.startsWith("--- "));
    const newHeader = header.find((line) => line.startsWith("+++ "));
    const gitHeader = header.find((line) => line.startsWith("diff --git "));
    const oldPath = oldHeader === undefined ? null : pathOfHeader(oldHeader, OLD_PREFIX);
    const newPath = newHeader === undefined ? null : pathOfHeader(newHeader, NEW_PREFIX);
    const fallback =
      newPath ?? oldPath ?? (gitHeader === undefined ? null : pathOfGitLine(gitHeader)) ?? "";
    const raw = lines.slice(start, index).join("\n");

    files.push({
      path: fallback,
      oldPath,
      newPath,
      header,
      hunks,
      raw,
    });
  }

  return files;
}

/**
 * Narrow a commit's diff to the file the page is reading.
 *
 * `null` keeps every file: the "whole commit" drawing says what the commit
 * touched, not only what it touched here.
 *
 * @param files the parsed sections
 * @param path the selected file's path, or `null` for the whole commit
 * @returns the sections the drawing includes
 */
export function memoryDiffFilesFor(
  files: readonly MemoryDiffFile[],
  path: string | null,
): readonly MemoryDiffFile[] {
  if (path === null) return files;

  return files.filter((file) => file.oldPath === path || file.newPath === path);
}

/**
 * The source text of some sections, in the order they were parsed.
 *
 * Feeding the rendering piece text rather than elements is the point: the diff
 * grammar then colours the same markers it colours in a message, and this module
 * owns no second diff vocabulary.
 *
 * @param files the sections to join
 * @returns their raw text, or `""` when there is none
 */
export function memoryDiffTextOf(files: readonly MemoryDiffFile[]): string {
  return files
    .map((file) => file.raw)
    .filter((raw) => raw !== "")
    .join("\n");
}

/**
 * Align one file's hunks into two side-by-side columns.
 *
 * Changes are paired in the order git writes them: a block of removals followed
 * by a block of additions, matched line by line and padded with a blank when one
 * side has fewer lines. Every row therefore has the same height on both sides,
 * which is what makes the columns readable without a second alignment pass.
 *
 * Each column keeps its markers (`+`, `-`, space) so the existing diff
 * highlighter colours it. Hunk headers are written into both columns, so the two
 * sides stay aligned across hunks and the reader keeps the line positions.
 *
 * @param file the file section to align
 * @returns the two columns
 */
export function memoryDiffSplitOf(file: MemoryDiffFile): MemoryDiffSplit {
  const before: string[] = [];
  const after: string[] = [];

  for (const hunk of file.hunks) {
    before.push(hunk.header);
    after.push(hunk.header);

    let index = 0;

    while (index < hunk.lines.length) {
      const line = hunk.lines[index];

      if (line === undefined) break;

      if (line.kind === "context") {
        before.push(` ${line.text}`);
        after.push(` ${line.text}`);
        index += 1;
        continue;
      }

      const removed: string[] = [];
      const added: string[] = [];

      while (index < hunk.lines.length && hunk.lines[index]?.kind === "removed") {
        removed.push(hunk.lines[index]?.text ?? "");
        index += 1;
      }

      while (index < hunk.lines.length && hunk.lines[index]?.kind === "added") {
        added.push(hunk.lines[index]?.text ?? "");
        index += 1;
      }

      const rows = Math.max(removed.length, added.length);

      for (let row = 0; row < rows; row += 1) {
        const left = removed[row];
        const right = added[row];

        before.push(left === undefined ? "" : `-${left}`);
        after.push(right === undefined ? "" : `+${right}`);
      }
    }
  }

  return { before, after };
}
