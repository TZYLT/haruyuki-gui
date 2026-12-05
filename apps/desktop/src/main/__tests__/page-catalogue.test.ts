/**
 * The page catalogue is spelled in the renderer's page layer and in the main
 * process, and the two must agree.
 *
 * The main process needs the ids before a renderer exists: it has to tell
 * "unknown page" from "invalid document" while validating a layout document.
 * Importing the page layer there would drag a renderer package into the main
 * bundle, so the list is a copy by design -- and a copy with no comparison is a
 * list that drifts silently. A page known to the renderer but not to the main
 * process opens fine and then disappears on the next launch, because validation
 * drops the tab.
 *
 * The comparison reads the two sources as text rather than importing them,
 * which keeps this test from pulling React (page layer) or Electron (main) into
 * a Node test process.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/** The renderer's frozen catalogue, relative to this test file. */
const PAGE_CATALOGUE = path.join(
  "..",
  "..",
  "..",
  "..",
  "..",
  "packages",
  "ui",
  "src",
  "page",
  "contract.ts",
);

/** The main process's copy. */
const SHELL_CATALOGUE = path.join(import.meta.dirname, "..", "layout", "catalog.ts");

/**
 * Read the quoted ids out of one source file.
 *
 * Both files spell the ids as adjacent string literals inside one declaration;
 * the markers around them are what this reads, so a comment that happens to
 * contain an id cannot contribute.
 *
 * @param file absolute or app-relative path
 * @param start the text that opens the declaration
 * @param end the text that closes it
 * @returns the ids, in source order
 */
function idsIn(file: string, start: string, end: string): string[] {
  const text = readFileSync(file, "utf8");
  const from = text.indexOf(start);

  expect(from, `${file} has no ${start}`).toBeGreaterThanOrEqual(0);

  const rest = text.slice(from + start.length);
  const to = rest.indexOf(end);

  expect(to, `${file} never closes ${start}`).toBeGreaterThanOrEqual(0);

  return [...rest.slice(0, to).matchAll(/"([a-z][a-z0-9-]*)"/g)].map((match) => match[1] as string);
}

describe("page catalogue", () => {
  it("spells the same ids in the renderer and in the main process", () => {
    const renderer = idsIn(
      path.join(import.meta.dirname, PAGE_CATALOGUE),
      "export const PAGE_IDS",
      "as const",
    );
    const main = idsIn(SHELL_CATALOGUE, "export const PAGE_IDS", "]);");

    expect(renderer.length).toBeGreaterThan(0);
    expect(main).toEqual(renderer);
  });

  it("keeps every id unique in both copies", () => {
    const renderer = idsIn(
      path.join(import.meta.dirname, PAGE_CATALOGUE),
      "export const PAGE_IDS",
      "as const",
    );
    const main = idsIn(SHELL_CATALOGUE, "export const PAGE_IDS", "]);");

    expect(new Set(renderer).size).toBe(renderer.length);
    expect(new Set(main).size).toBe(main.length);
  });

  it("appends the later pages to both copies without dropping an earlier id", () => {
    // The list is append-only because a document is read back by the next build:
    // renaming or removing an id would make a saved tab resolve differently. The
    // thirteen ids before the additions are the ones earlier builds already wrote.
    const renderer = idsIn(
      path.join(import.meta.dirname, PAGE_CATALOGUE),
      "export const PAGE_IDS",
      "as const",
    );
    const main = idsIn(SHELL_CATALOGUE, "export const PAGE_IDS", "]);");

    expect(renderer).toEqual([
      "nav",
      "conversation",
      "patterns",
      "memory",
      "tree",
      "viewer",
      "context",
      "concurrency",
      "terminal",
      "settings",
      "topics",
      "search",
      "schedule",
      "dream",
    ]);
    expect(main).toEqual(renderer);
  });
});
