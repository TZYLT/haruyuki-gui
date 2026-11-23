/**
 * The shared message-list page mapping.
 *
 * The claims pinned here are the ones both shells depend on and neither can
 * prove on its own: the recorded wire page becomes blocks in reading order, the
 * two paging facts survive the mapping, and an answer that is not a page is
 * refused with a `TypeError` naming the field rather than folded into an empty
 * page.
 *
 * The fixture is the recorder's own output, so the parse is exercised against
 * the engine's snake_case page and not against a shape written to match the
 * parser.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { mapMessageListPage } from "./history.js";

/** `packages/core/src/conversation` up to the repository root, then the fixture. */
const FIXTURE_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "fixtures",
  "content",
  "message-list",
  "message-list-fixture-home.json",
);

/** The recorded `message.list` answer, read as data so the parser sees the wire. */
const FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as { readonly response: unknown };

describe("mapMessageListPage", () => {
  it("parses the recorded fixture into blocks in reading order", () => {
    const page = mapMessageListPage(FIXTURE.response);

    expect(page.hasMore).toBe(false);
    expect(page.cursor).toBe("ui-msg-1");
    expect(page.blocks.length).toBeGreaterThan(0);
    // The fixture is newest first; the first block must be the oldest turn.
    expect(page.blocks[0]).toMatchObject({
      type: "text",
      role: "user",
      text: "Explain how this fixture home stores one conversation, then show the transcript header.",
    });
    // The newest turn is the task notification, so it has to be last.
    expect(page.blocks[page.blocks.length - 1]?.type).toBe("notice");
  });

  it("rejects an answer that carries no page fields", () => {
    expect(() => mapMessageListPage({ messages: [] })).toThrow(TypeError);
    expect(() => mapMessageListPage({ has_more: false })).toThrow(TypeError);
    expect(() => mapMessageListPage({ messages: [], has_more: "no" })).toThrow(TypeError);
  });

  it("rejects an answer that is not an object at all", () => {
    expect(() => mapMessageListPage(null)).toThrow(TypeError);
    expect(() => mapMessageListPage([])).toThrow(TypeError);
    expect(() => mapMessageListPage("messages")).toThrow(TypeError);
  });

  it("rejects a cursor that is neither a string nor null", () => {
    expect(() => mapMessageListPage({ messages: [], has_more: false, next_before: 7 })).toThrow(
      TypeError,
    );
  });

  it("keeps the two paging facts the next request needs", () => {
    const page = mapMessageListPage({
      messages: [],
      has_more: true,
      next_before: "ui-msg-9",
    });

    expect(page).toEqual({ blocks: [], hasMore: true, cursor: "ui-msg-9" });
  });

  it("reads a page whose cursor is null as the first page", () => {
    const page = mapMessageListPage({ messages: [], has_more: false, next_before: null });

    expect(page.cursor).toBeNull();
  });
});
