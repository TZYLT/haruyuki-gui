/**
 * The topic family's reachability: the one word this build runs, and the words
 * beside it that stay barred.
 *
 * The cases read the tree rather than a second hand-written list, so a barrier
 * that moves, a child that disappears or an export word that reappears turns this
 * file red with the path name in the assertion message. The submit-path assertions
 * are the ones a command section would see: the path, the words after it, and the
 * line they came from.
 */

import { describe, expect, it } from "vitest";

import {
  listConversationCommands,
  readConversationCommand,
  type ConversationCommandReading,
} from "./conversation-command-tree.js";

/** A runtime with nothing to say about any path. */
const NOTHING = (): string | undefined => undefined;

/** One reading, as the submit path produces it. */
function reading(line: string): ConversationCommandReading {
  return readConversationCommand(line, NOTHING);
}

describe("the topic family", () => {
  it("runs the show word and leaves its selector and flags to the action", () => {
    expect(reading("/topic show #3")).toEqual({
      kind: "command",
      path: "topic show",
      args: ["#3"],
      rawArgs: "#3",
    });

    // A title is free text, so a flag-shaped word stays the reader's text: the
    // action decides what `--full` and `--out` mean, and the tree only refuses a
    // flag it did not declare as an option of its own.
    expect(reading("/topic show Release notes --full")).toEqual({
      kind: "command",
      path: "topic show",
      args: ["Release", "notes", "--full"],
      rawArgs: "Release notes --full",
    });

    expect(reading("/topic show #3 --out /tmp/topic.md")).toEqual({
      kind: "command",
      path: "topic show",
      args: ["#3", "--out", "/tmp/topic.md"],
      rawArgs: "#3 --out /tmp/topic.md",
    });
  });

  it("no longer declares an export word beside it", () => {
    // The export is the show word's `--out` flag, not a second canonical path, so
    // the hub treats the word as its own free text and the menu never offers it.
    expect(listConversationCommands().some((row) => row.path === "topic export")).toBe(false);

    expect(reading("/topic export --out /tmp/topic.md")).toEqual({
      kind: "command",
      path: "topic",
      args: ["export", "--out", "/tmp/topic.md"],
      rawArgs: "export --out /tmp/topic.md",
    });
  });

  it("leaves the missing selector to the action's own refusal", () => {
    // The tree reads a declared window's required positionals in the argument
    // reader, not on the submit path: a bare word reaches the action, which is the
    // layer that knows the selector is required and why.
    expect(reading("/topic show")).toEqual({
      kind: "command",
      path: "topic show",
      args: [],
      rawArgs: "",
    });
  });

  it("hands the signed title form to the hub, which owns the title/summary split", () => {
    // The signed spelling is `/topic <title> [summary]`. The tree has no rule that
    // separates a title from a summary, so it forwards the whole line to the hub
    // action as free text; the assertion stops at that boundary on purpose, so a
    // build that starts marking must state its own split rather than inherit one
    // invented here.
    expect(reading("/topic Release notes")).toEqual({
      kind: "command",
      path: "topic",
      args: ["Release", "notes"],
      rawArgs: "Release notes",
    });

    expect(reading("/topic Release notes a summary of it")).toEqual({
      kind: "command",
      path: "topic",
      args: ["Release", "notes", "a", "summary", "of", "it"],
      rawArgs: "Release notes a summary of it",
    });
  });

  it("bars the words this build cannot run, with their own reason", () => {
    for (const line of ["/topic list", "/topic search release", "/topic mark Release notes"]) {
      expect(reading(line), line).toMatchObject({ kind: "unavailable", reason: "not-wired" });
    }

    expect(reading("/topic")).toEqual({ kind: "command", path: "topic", args: [], rawArgs: "" });
  });
});
