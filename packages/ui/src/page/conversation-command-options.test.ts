/**
 * The typed flag declarations for `/search` and `/topic`.
 *
 * The cases read the declaration itself rather than a second hand-written flag
 * list: a legal flag and its value kind, an undeclared flag, the bare `--`
 * separator that keeps flag-shaped text, an enumerated value outside the set, a
 * number that is not a whole positive integer, a flag whose value is missing, and
 * the requirement that the menu's word list is the declaration's own flags. The
 * tree cases beside them pin that adding these fields changed no existing node's
 * reading.
 */

import { describe, expect, it } from "vitest";

import {
  CONVERSATION_COMMAND_TREE,
  conversationCommandOptionSpecs,
  readConversationCommandArguments,
  type ConversationCommandArguments,
  type ConversationCommandNode,
  type ConversationCommandOptionSpec,
} from "./conversation-command-catalog.js";
import { COMMAND_OPTION_COPY_KEYS, commandOptionCopyOf } from "./conversation-command-copy.js";
import {
  completeConversationCommand,
  listConversationCommands,
  readConversationCommand,
  type ConversationCommandCandidate,
} from "./conversation-command-tree.js";

/** A runtime with nothing to say about any path. */
const NOTHING = (): string | undefined => undefined;

/** A parsed reading, narrowed after asserting it is one. */
function parsed(
  result: ConversationCommandArguments,
): Extract<ConversationCommandArguments, { kind: "parsed" }> {
  if (result.kind !== "parsed") {
    throw new Error(`expected a parsed reading, got ${result.kind}`);
  }
  return result;
}

/** The refusal a reading produced, narrowed after asserting it produced one. */
function errorOf(result: ConversationCommandArguments): {
  readonly kind: string;
  readonly [key: string]: unknown;
} {
  if (result.kind !== "error") {
    throw new Error(`expected an error reading, got ${result.kind}`);
  }
  return result.error;
}

/** The labels a completion call offers for one path's argument window. */
function offered(path: string): readonly string[] {
  const text = `/${path} `;
  const candidates: readonly ConversationCommandCandidate[] = completeConversationCommand(
    text,
    text.length,
    NOTHING,
  );
  return candidates.map((candidate) => candidate.label);
}

/** Every path in the catalogue that declares typed flags, with its specs. */
function declaredOptionSlots(): readonly {
  readonly path: string;
  readonly specs: readonly ConversationCommandOptionSpec[];
}[] {
  const slots: { path: string; specs: readonly ConversationCommandOptionSpec[] }[] = [];

  const visit = (nodes: readonly ConversationCommandNode[], prefix: string): void => {
    for (const node of nodes) {
      const path = prefix === "" ? node.segment : `${prefix} ${node.segment}`;
      if (node.optionSpecs !== undefined) slots.push({ path, specs: node.optionSpecs });
      if (node.children !== undefined) visit(node.children, path);
    }
  };

  visit(CONVERSATION_COMMAND_TREE, "");
  return slots;
}

describe("the /search flag window", () => {
  it("reads the declared flags and leaves the query words in order", () => {
    const result = parsed(
      readConversationCommandArguments("search", [
        "--all-agents",
        "--limit",
        "25",
        "--from",
        "2026-01-01",
        "--to",
        "2026-02-01T12:00:00Z",
        "--mode",
        "hybrid",
        "release",
        "notes",
      ]),
    );

    expect(result.options).toEqual({
      "--all-agents": true,
      "--limit": 25,
      "--from": "2026-01-01",
      "--to": "2026-02-01T12:00:00Z",
      "--mode": "hybrid",
    });
    expect(result.positionals).toEqual(["release", "notes"]);
  });

  it("accepts each declared mode and refuses a name outside the set", () => {
    for (const mode of ["fts", "vector", "hybrid"] as const) {
      expect(parsed(readConversationCommandArguments("search", ["--mode", mode])).options).toEqual({
        "--mode": mode,
      });
    }

    for (const mode of ["fuzzy", "FTS", "full-text"]) {
      expect(errorOf(readConversationCommandArguments("search", ["--mode", mode]))).toEqual({
        kind: "invalid-value",
        option: "--mode",
        value: mode,
        expected: "--mode <fts|vector|hybrid>",
      });
    }
  });

  it("refuses a limit that is not a whole number of at least one", () => {
    for (const limit of ["0", "-2", "2.5", "many", "1e2", "0x10"]) {
      expect(
        errorOf(readConversationCommandArguments("search", ["--limit", limit])),
        limit,
      ).toEqual({
        kind: "invalid-value",
        option: "--limit",
        value: limit,
        expected: "--limit <n>",
      });
    }
  });

  it("refuses a date bound that is not an ISO 8601 date or instant", () => {
    for (const date of ["next week", "20260101", "2026-13-01", "2026-02-30", "2026-1-1"]) {
      expect(errorOf(readConversationCommandArguments("search", ["--from", date])), date).toEqual({
        kind: "invalid-value",
        option: "--from",
        value: date,
        expected: "--from <iso-date>",
      });
    }

    expect(
      parsed(readConversationCommandArguments("search", ["--from", "2026-01-01T08:30:00+08:00"]))
        .options,
    ).toEqual({ "--from": "2026-01-01T08:30:00+08:00" });
  });

  it("refuses an undeclared flag instead of treating it as the query", () => {
    expect(errorOf(readConversationCommandArguments("search", ["--bogus"]))).toEqual({
      kind: "unknown-option",
      option: "--bogus",
    });
  });

  it("keeps text after a bare separator, including flag-shaped words", () => {
    expect(
      parsed(
        readConversationCommandArguments("search", ["--limit", "5", "--", "--mode", "hybrid"]),
      ),
    ).toEqual({
      kind: "parsed",
      positionals: ["--mode", "hybrid"],
      options: { "--limit": 5 },
    });

    expect(
      parsed(readConversationCommandArguments("search", ["--", "--all-agents", "literal"])),
    ).toEqual({
      kind: "parsed",
      positionals: ["--all-agents", "literal"],
      options: {},
    });
  });

  it("refuses a flag whose value is missing", () => {
    for (const args of [["--limit"], ["--from"], ["--to"], ["--mode"]]) {
      expect(errorOf(readConversationCommandArguments("search", args)), args.join(" ")).toEqual({
        kind: "missing-value",
        option: args[0],
      });
    }

    expect(errorOf(readConversationCommandArguments("search", ["--limit", "--mode"]))).toEqual({
      kind: "missing-value",
      option: "--limit",
    });
  });

  it("refuses a flag repeated in one line", () => {
    expect(
      errorOf(readConversationCommandArguments("search", ["--limit", "1", "--limit", "2"])),
    ).toEqual({ kind: "duplicate-option", option: "--limit" });
    expect(
      errorOf(readConversationCommandArguments("search", ["--all-agents", "--all-agents"])),
    ).toEqual({ kind: "duplicate-option", option: "--all-agents" });
  });
});

describe("the /topic flag windows", () => {
  it("reads the list flags and accepts a bare list", () => {
    expect(parsed(readConversationCommandArguments("topic list", ["--all", "--context"]))).toEqual({
      kind: "parsed",
      positionals: [],
      options: { "--all": true, "--context": true },
    });
    expect(parsed(readConversationCommandArguments("topic list", []))).toEqual({
      kind: "parsed",
      positionals: [],
      options: {},
    });
  });

  it("reads the show and mark titles with their flags", () => {
    expect(
      parsed(
        readConversationCommandArguments("topic show", ["#3", "--full", "--out", "/tmp/topic.txt"]),
      ),
    ).toEqual({
      kind: "parsed",
      positionals: ["#3"],
      options: { "--full": true, "--out": "/tmp/topic.txt" },
    });

    expect(
      parsed(readConversationCommandArguments("topic mark", ["Release", "notes", "--summary"])),
    ).toEqual({
      kind: "parsed",
      positionals: ["Release", "notes"],
      options: { "--summary": true },
    });
  });

  it("reads the export flags and refuses a positional it does not take", () => {
    expect(
      parsed(
        readConversationCommandArguments("topic export", ["--full", "--out", "/tmp/topics.txt"]),
      ),
    ).toEqual({
      kind: "parsed",
      positionals: [],
      options: { "--full": true, "--out": "/tmp/topics.txt" },
    });

    expect(errorOf(readConversationCommandArguments("topic list", ["extra"]))).toEqual({
      kind: "unexpected-argument",
      argument: "extra",
    });
    expect(errorOf(readConversationCommandArguments("topic export", ["extra"]))).toEqual({
      kind: "unexpected-argument",
      argument: "extra",
    });
  });

  it("requires the title a show or mark line was declared to carry", () => {
    expect(errorOf(readConversationCommandArguments("topic show", []))).toEqual({
      kind: "missing-argument",
      expected: "<#n|title> [--full] [--out <path>]",
    });
    expect(errorOf(readConversationCommandArguments("topic mark", []))).toEqual({
      kind: "missing-argument",
      expected: "<title> [--summary]",
    });
    expect(errorOf(readConversationCommandArguments("topic mark", ["--summary"]))).toEqual({
      kind: "missing-argument",
      expected: "<title> [--summary]",
    });
  });

  it("refuses an undeclared flag and an unreadable enum on the topic windows", () => {
    expect(errorOf(readConversationCommandArguments("topic list", ["--bogus"]))).toEqual({
      kind: "unknown-option",
      option: "--bogus",
    });
    expect(errorOf(readConversationCommandArguments("topic export", ["--out"]))).toEqual({
      kind: "missing-value",
      option: "--out",
    });
  });

  it("does not invent a window for a path that declares only plain words", () => {
    expect(readConversationCommandArguments("topic search", ["anything"])).toEqual({
      kind: "not-declared",
    });
    expect(readConversationCommandArguments("btw", ["anything"])).toEqual({ kind: "not-declared" });
    expect(readConversationCommandArguments("not-a-path", [])).toEqual({ kind: "not-declared" });
  });
});

describe("the declaration is the single source", () => {
  it("declares exactly the search and topic paths", () => {
    expect(declaredOptionSlots().map((slot) => slot.path)).toEqual([
      "search",
      "topic list",
      "topic show",
      "topic mark",
      "topic export",
    ]);
  });

  it("gives every declared flag the same word list the help surface shows", () => {
    const rows = new Map(listConversationCommands().map((row) => [row.path, row]));

    for (const { path, specs } of declaredOptionSlots()) {
      expect(rows.get(path)?.options, path).toEqual(specs.map(({ flag }) => flag));
    }
  });

  it("offers every declared flag through the candidate list", () => {
    for (const { path, specs } of declaredOptionSlots()) {
      const labels = offered(path);

      for (const { flag } of specs) {
        expect(labels, `${path} ${flag}`).toContain(flag);
      }
    }
  });

  it("resolves the new topic subcommands as paths, with the parent's reason", () => {
    expect(readConversationCommand("/topic mark Release notes", NOTHING)).toEqual({
      kind: "unavailable",
      path: "topic mark",
      reason: "not-wired",
    });
    expect(readConversationCommand("/topic export --full", NOTHING)).toEqual({
      kind: "unavailable",
      path: "topic export",
      reason: "not-wired",
    });
    expect(offered("topic")).toEqual(expect.arrayContaining(["mark", "export"]));
  });

  it("leaves the tree's free-text rule for flag-shaped prose untouched", () => {
    // The tree keeps a flag-shaped word in free text because the node's action,
    // not the menu, owns what a value means. Adding typed declarations must not
    // turn that reading into a malformed command.
    expect(readConversationCommand("/btw what does --force do", NOTHING)).toEqual({
      kind: "command",
      path: "btw",
      args: ["what", "does", "--force", "do"],
      rawArgs: "what does --force do",
    });
    expect(readConversationCommand("/context limit --force", NOTHING)).toEqual({
      kind: "command",
      path: "context limit",
      args: ["--force"],
      rawArgs: "--force",
    });
  });

  it("exposes the same specs through the path lookup", () => {
    expect(conversationCommandOptionSpecs("topic mark")).toEqual([
      { flag: "--summary", value: { kind: "boolean" } },
    ]);
    expect(conversationCommandOptionSpecs("topic search")).toBeUndefined();
    expect(conversationCommandOptionSpecs("not-a-path")).toBeUndefined();
  });
});

describe("the English option copy", () => {
  it("describes every declared flag and nothing else", () => {
    const declared = declaredOptionSlots().flatMap(({ path, specs }) =>
      specs.map(({ flag }) => `${path} ${flag}`),
    );

    expect(COMMAND_OPTION_COPY_KEYS).toEqual(declared);
    expect(new Set(COMMAND_OPTION_COPY_KEYS).size).toBe(COMMAND_OPTION_COPY_KEYS.length);

    for (const { path, specs } of declaredOptionSlots()) {
      for (const { flag } of specs) {
        const sentence = commandOptionCopyOf(path, flag);
        expect(sentence, `${path} ${flag}`).toBeTruthy();
        expect(sentence, `${path} ${flag}`).not.toMatch(
          /[\u3000-\u303F\u3040-\u30FF\u4E00-\u9FFF\uFF00-\uFFEF]/u,
        );
      }
    }
  });

  it("answers nothing for a slot outside the table", () => {
    expect(commandOptionCopyOf("search", "--bogus")).toBeUndefined();
    expect(commandOptionCopyOf("btw", "--summary")).toBeUndefined();
  });
});
