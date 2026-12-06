/**
 * The topic family: what the tree lets through, and what the terminal's
 * title/summary rule makes of the line that arrives.
 *
 * The parse cases are transcribed from the terminal's own tests, so a change to
 * the rule shows up here as a failing line rather than as two shells drifting
 * apart. The tree cases read the catalogue rather than a second hand-written
 * list, so a barrier that comes back or a word that disappears turns this file
 * red with the path in the assertion message.
 */

import { describe, expect, it } from "vitest";

import {
  TOPIC_LIST_USAGE,
  TOPIC_MARK_USAGE,
  parseTopicCommandArgs,
  readTopicListArguments,
  readTopicMarkArguments,
  readTopicSearchKeyword,
  topicListReceipt,
  topicMarkReceipt,
  topicSearchReceipt,
} from "./conversation-command-topic.js";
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

describe("the title/summary rule", () => {
  it("joins unquoted words into the title", () => {
    expect(parseTopicCommandArgs(["a", "b", "c"])).toEqual({ title: "a b c" });
    expect(parseTopicCommandArgs(["solo"])).toEqual({ title: "solo" });
    expect(parseTopicCommandArgs([])).toEqual({ title: "" });
  });

  it("splits a quoted title from the summary after it", () => {
    expect(parseTopicCommandArgs(['"T"', "s"])).toEqual({ title: "T", summary: "s" });
    expect(parseTopicCommandArgs(['"T"'])).toEqual({ title: "T" });
    expect(parseTopicCommandArgs(['""', "s"])).toEqual({ title: "", summary: "s" });
    expect(parseTopicCommandArgs(['"T"', "a", "multi", "word", "summary"])).toEqual({
      title: "T",
      summary: "a multi word summary",
    });
  });

  it("falls back to the whole line on an unbalanced quote", () => {
    expect(parseTopicCommandArgs(['"T', "s"])).toEqual({ title: '"T s' });
  });

  it("reads one line the way the tree split it", () => {
    expect(readTopicMarkArguments("Release notes")).toEqual({ title: "Release notes" });
    expect(readTopicMarkArguments('"Release notes" what changed')).toEqual({
      title: "Release notes",
      summary: "what changed",
    });
    expect(readTopicMarkArguments("")).toEqual({ title: "" });
    expect(readTopicMarkArguments("部署 与 发布 说明")).toEqual({ title: "部署 与 发布 说明" });
  });

  it("does not treat --summary as a flag", () => {
    // The signed syntax is `/topic <title> [summary]`, and the summary is the
    // positional text after a quoted title. A `--summary` word is text, exactly
    // as the terminal reads it.
    expect(readTopicMarkArguments("Release notes --summary")).toEqual({
      title: "Release notes --summary",
    });
    expect(readTopicMarkArguments('"Release notes" --summary')).toEqual({
      title: "Release notes",
      summary: "--summary",
    });
  });
});

describe("the list and search lines", () => {
  it("reads the three list shapes and refuses anything else", () => {
    expect(readTopicListArguments("")).toEqual({ ok: true, mode: "blocks" });
    expect(readTopicListArguments("--all")).toEqual({ ok: true, mode: "all" });
    expect(readTopicListArguments("--context")).toEqual({ ok: true, mode: "context" });

    for (const line of ["--bogus", "--all --context", "extra", "--all extra"]) {
      const refused = readTopicListArguments(line);

      expect(refused.ok, line).toBe(false);
      expect(refused.ok ? "" : refused.reason, line).toContain(TOPIC_LIST_USAGE);
    }
  });

  it("keeps the search keyword as one phrase, empty meaning every topic", () => {
    expect(readTopicSearchKeyword("  ")).toBe("");
    expect(readTopicSearchKeyword("deploy")).toBe("deploy");
    expect(readTopicSearchKeyword(" release   notes ")).toBe("release notes");
  });
});

describe("the receipts", () => {
  it("prints the list it was handed and never invents a row", () => {
    const empty = topicListReceipt([], "context", "agent-a/conv-1");

    expect(empty).toContain("no topic marker was reported");
    expect(empty).not.toContain("#");

    const filled = topicListReceipt(
      [{ number: 2, title: "Deploy", createdBy: "user", createdAt: "2026-01-02" }],
      "context",
      "agent-a/conv-1",
    );

    expect(filled).toContain("#2 Deploy by user at 2026-01-02");
  });

  it("names the keyword a search used and counts its matches", () => {
    const one = topicSearchReceipt("deploy", [{ number: 2, title: "Deploy" }], "agent-a/conv-1");

    expect(one).toContain('topics matching "deploy"');
    expect(one).toContain("1 match:");

    expect(topicSearchReceipt("vector", [], "agent-a/conv-1")).toContain(
      'no topic title or first line matches "vector"',
    );
    expect(topicSearchReceipt("", [], "agent-a/conv-1")).toContain("every topic");
  });

  it("states the read-back instead of calling the write recorded", () => {
    const args = { title: "Deploy", summary: "what changed" };
    const receipt = { markerId: "marker-9", anchorMessageId: "message-4", contextMessageCount: 7 };

    expect(
      topicMarkReceipt(args, receipt, "agent-a/conv-1", { kind: "listed", number: 3 }),
    ).toContain("marker #3 is in this conversation's list.");
    expect(topicMarkReceipt(args, receipt, "agent-a/conv-1", { kind: "absent" })).toContain(
      "is NOT in the list",
    );
    expect(
      topicMarkReceipt(args, receipt, "agent-a/conv-1", {
        kind: "unreadable",
        reason: "the engine refused",
      }),
    ).toContain("not confirmed");
  });
});

describe("the topic family in the tree", () => {
  it("runs show, list, search and mark, and nothing is barred", () => {
    expect(reading("/topic list")).toEqual({
      kind: "command",
      path: "topic list",
      args: [],
      rawArgs: "",
    });
    expect(reading("/topic list --context")).toMatchObject({ path: "topic list" });
    expect(reading("/topic search release notes")).toEqual({
      kind: "command",
      path: "topic search",
      args: ["release", "notes"],
      rawArgs: "release notes",
    });
    expect(reading("/topic mark Release notes")).toEqual({
      kind: "command",
      path: "topic mark",
      args: ["Release", "notes"],
      rawArgs: "Release notes",
    });

    for (const line of ["/topic list", "/topic search x", "/topic mark x", "/topic show x"]) {
      expect(reading(line).kind, line).toBe("command");
    }
  });

  it("keeps show working, including its selector and flags", () => {
    expect(reading("/topic show #3")).toEqual({
      kind: "command",
      path: "topic show",
      args: ["#3"],
      rawArgs: "#3",
    });
    expect(reading("/topic show #3 --out /tmp/topic.md")).toEqual({
      kind: "command",
      path: "topic show",
      args: ["#3", "--out", "/tmp/topic.md"],
      rawArgs: "#3 --out /tmp/topic.md",
    });
  });

  it("hands the bare title form to the hub, which owns the split", () => {
    // A first word that is not a declared subcommand is prose: the hub action
    // reads the whole line with the terminal's rule.
    expect(reading("/topic Release notes")).toEqual({
      kind: "command",
      path: "topic",
      args: ["Release", "notes"],
      rawArgs: "Release notes",
    });
    expect(reading("/topic")).toEqual({ kind: "command", path: "topic", args: [], rawArgs: "" });
  });

  it("quotes a title that collides with a reserved word", () => {
    // `list`, `search`, `show` and `mark` are subcommands, so the quoted word is
    // the only way the same word can be a title. The split sees the quotes; the
    // tree only sees that the first word is not a bare subcommand.
    expect(reading('/topic "list" rest')).toMatchObject({
      path: "topic",
      args: ['"list"', "rest"],
    });
    expect(reading('/topic "show" rest')).toMatchObject({ path: "topic" });
    expect(reading('/topic "search" rest')).toMatchObject({ path: "topic" });
    expect(reading('/topic "mark" rest')).toMatchObject({ path: "topic" });

    expect(readTopicMarkArguments('"list" rest')).toEqual({ title: "list", summary: "rest" });
  });

  it("offers every word the family runs", () => {
    const offered = listConversationCommands()
      .filter((row) => row.path.startsWith("topic"))
      .map((row) => row.path);

    expect(offered).toEqual(["topic", "topic list", "topic search", "topic show", "topic mark"]);
  });

  it("repeats the usage line a title-less mark is refused with", () => {
    expect(TOPIC_MARK_USAGE).toBe("usage: /topic <title> [summary]");
  });
});
