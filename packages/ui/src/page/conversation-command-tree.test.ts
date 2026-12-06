/**
 * The command tree, the candidate list and the draft reading.
 *
 * Each case states one draft and the whole answer it must produce, so a loosened
 * rule goes red on the case that names what it broke: a menu that offers a retired
 * spelling, a reading that swallows a token after the caret, a path the tree
 * declares available twice, a reason the runtime gave being replaced by the tree's
 * own, or a draft that is not a command being read as one.
 */

import { describe, expect, it } from "vitest";

import {
  COMMAND_UNAVAILABLE_REASONS,
  COMPACT_COMMAND_USAGE,
  completeConversationCommand,
  LEGACY_COMMAND_PATHS,
  listConversationCommands,
  readConversationCommand,
  REMOVED_COMMAND_PATHS,
  type ConversationCommandCandidate,
  type ConversationCommandReading,
} from "./conversation-command-tree.js";

/** A runtime with nothing to say about any path. */
const NOTHING = (): string | undefined => undefined;

/** A runtime that refuses everything with one reason. */
const NO_PERMISSION = (): string | undefined => "no-permission";

/** The labels a candidate list offers, in order. */
function labels(candidates: readonly ConversationCommandCandidate[]): readonly string[] {
  return candidates.map((candidate) => candidate.label);
}

/** The candidate with one label, or `undefined`. */
function candidate(
  candidates: readonly ConversationCommandCandidate[],
  label: string,
): ConversationCommandCandidate | undefined {
  return candidates.find((entry) => entry.label === label);
}

/** The rows a help surface would render, by path. */
function rowMap(): ReadonlyMap<string, ReturnType<typeof listConversationCommands>[number]> {
  return new Map(listConversationCommands().map((row) => [row.path, row]));
}

/** Read a draft expecting a reason-free command, and return it narrowed. */
function expectCommand(
  reading: ConversationCommandReading,
): Extract<ConversationCommandReading, { kind: "command" }> {
  if (reading.kind !== "command") {
    throw new Error(`expected a command reading, got ${reading.kind}`);
  }
  return reading;
}

describe("the candidate list", () => {
  it("offers the canonical roots in menu order with a slash label and a stable id", () => {
    const candidates = completeConversationCommand("/", 1, NOTHING);

    expect(candidates[0]?.label).toBe("/agent");
    expect(candidates[0]?.id).toBe("agent");
    expect(candidates.at(-1)?.label).toBe("/topic");
    expect(labels(candidates)).toContain("/context");
    expect(labels(candidates)).toContain("/usage");
    expect(new Set(candidates.map((entry) => entry.id)).size).toBe(candidates.length);
  });

  it("never offers a retired, internal, terminal-only or host-chrome word", () => {
    const offered = labels(completeConversationCommand("/", 1, NOTHING));

    for (const word of [
      "/clear",
      "/tabs",
      "/close",
      "/exit",
      "/rename",
      "/profile",
      "/session-id",
    ]) {
      expect(offered).not.toContain(word);
    }
  });

  it("matches the root by containment, the historical way", () => {
    // `rea` is inside `dream` but is not its prefix, so a prefix-only first level
    // would offer nothing here.
    expect(labels(completeConversationCommand("/rea", 4, NOTHING))).toEqual(["/dream"]);
    expect(labels(completeConversationCommand("/cal", 4, NOTHING))).toContain("/recall");
    expect(labels(completeConversationCommand("/o", 2, NOTHING))).toContain("/model");
  });

  it("matches every deeper level by prefix, never by containment", () => {
    const children = labels(completeConversationCommand("/agent ", 7, NOTHING));

    expect(children).toContain("pin");
    expect(children).toContain("profile");
    expect(children).not.toContain("ade");
    expect(completeConversationCommand("/agent i", 8, NOTHING)).toEqual([]);
  });

  it("replaces the whole token under the caret and keeps the tokens after it", () => {
    const draft = "/agent pin foo";
    const candidates = completeConversationCommand(draft, 8, NOTHING);
    const pinned = candidate(candidates, "pinned");

    expect(pinned?.replaceStart).toBe(7);
    expect(pinned?.replaceEnd).toBe(10);
    expect(pinned?.exact).toBe(false);

    const first = candidates[0];
    expect(first?.replaceStart).toBe(7);
    expect(first?.replaceEnd).toBe(10);

    const applied = `${draft.slice(0, 7)}${pinned?.insertText}${draft.slice(10)}`;
    expect(applied).toBe("/agent pinned foo");
  });

  it("marks the word already typed as exact, at both levels", () => {
    const root = completeConversationCommand("/agent", 6, NOTHING);
    expect(candidate(root, "/agent")?.exact).toBe(true);
    expect(candidate(completeConversationCommand("/age", 4, NOTHING), "/agent")?.exact).toBe(false);

    const leaf = completeConversationCommand("/agent pin", 10, NOTHING);
    expect(candidate(leaf, "pin")?.exact).toBe(true);
    expect(candidate(completeConversationCommand("/agent pi", 9, NOTHING), "pin")?.exact).toBe(
      false,
    );
  });

  it("offers flags and enumerated values at the argument window", () => {
    const override = competeOne("/context limit ", "--override");
    expect(override?.id).toBe("context.limit.--override");

    expect(labels(completeConversationCommand("/config font-width ", 20, NOTHING))).toEqual([
      "auto",
      "narrow",
      "wide",
    ]);

    expect(labels(completeConversationCommand("/recall config ", 15, NOTHING))).toContain("limit");
  });

  it("keeps offering a flag after a free-text value, and drops one already typed", () => {
    expect(labels(completeConversationCommand("/context limit 128k ", 20, NOTHING))).toEqual([
      "--override",
    ]);
    expect(completeConversationCommand("/context limit --override ", 26, NOTHING)).toEqual([]);
  });

  it("stops offering subcommands once free text has been consumed", () => {
    expect(labels(completeConversationCommand("/dream note ", 12, NOTHING))).toEqual(["remove"]);
    expect(completeConversationCommand("/dream note buy ", 16, NOTHING)).toEqual([]);
  });

  it("carries the runtime's reason, and falls back to the tree's barrier", () => {
    const refused = completeConversationCommand("/dream", 6, NO_PERMISSION);
    expect(candidate(refused, "/dream")?.unavailableReason).toBe("no-permission");

    // `/dream config` is a declared word this build cannot run, so the candidate
    // states the tree's own reason.
    const declared = completeConversationCommand("/memory ", 8, NOTHING);
    expect(candidate(declared, "init")?.unavailableReason).toBeUndefined();

    const barred = completeConversationCommand("/dream ", 7, NOTHING);
    expect(candidate(barred, "config")?.unavailableReason).toBe(
      COMMAND_UNAVAILABLE_REASONS.notWired,
    );

    const wired = completeConversationCommand("/usage", 6, NOTHING);
    expect(candidate(wired, "/usage")?.unavailableReason).toBeUndefined();
  });

  it("has no candidates for anything that is not a command draft", () => {
    expect(completeConversationCommand("hello", 5, NOTHING)).toEqual([]);
    expect(completeConversationCommand("/tmp/x", 6, NOTHING)).toEqual([]);
    expect(completeConversationCommand("/agent\npin", 6, NOTHING)).toEqual([]);
    expect(completeConversationCommand(" /agent", 7, NOTHING)).toEqual([]);
    expect(completeConversationCommand("/2024", 5, NOTHING)).toEqual([]);
  });

  it("follows a migrated word into its canonical children", () => {
    const candidates = labels(completeConversationCommand("/profile ", 9, NOTHING));
    expect(candidates).toEqual(["save", "load", "delete", "usage"]);
  });

  it("mirrors the recall family under the memory hub", () => {
    const children = labels(completeConversationCommand("/memory recall ", 15, NOTHING));
    expect(children).toContain("config");
    expect(children).toContain("embedding");
  });
});

describe("the draft reading", () => {
  it("reads an ordinary draft, a path and a multi-line draft as messages", () => {
    expect(readConversationCommand("hello", NOTHING)).toEqual({ kind: "message" });
    expect(readConversationCommand("/tmp/x", NOTHING)).toEqual({ kind: "message" });
    expect(readConversationCommand("/agent\npin", NOTHING)).toEqual({ kind: "message" });
    expect(readConversationCommand(" /agent", NOTHING)).toEqual({ kind: "message" });
  });

  it("reads a bare slash as incomplete and an undeclared word as unknown", () => {
    expect(readConversationCommand("/", NOTHING)).toEqual({ kind: "incomplete" });
    expect(readConversationCommand("/nope", NOTHING)).toEqual({ kind: "unknown", token: "nope" });
    expect(readConversationCommand("/agent nope", NOTHING).kind).toBe("invalid");
  });

  it("returns the canonical path with the arguments split off", () => {
    const reading = readConversationCommand("/context limit 128k", NOTHING);
    expect(reading).toEqual({
      kind: "command",
      path: "context limit",
      args: ["128k"],
      rawArgs: "128k",
    });

    expect(readConversationCommand("/agent pin", NOTHING)).toEqual({
      kind: "command",
      path: "agent pin",
      args: [],
      rawArgs: "",
    });
  });

  it("keeps free text exactly as typed, inside rawArgs", () => {
    const described = readConversationCommand('/agent describe "hello  world"', NOTHING);
    expect(described).toEqual({
      kind: "command",
      path: "agent describe",
      args: ['"hello', 'world"'],
      rawArgs: '"hello  world"',
    });

    expect(readConversationCommand("/cd /tmp/my dir", NOTHING)).toEqual({
      kind: "command",
      path: "cd",
      args: ["/tmp/my", "dir"],
      rawArgs: "/tmp/my dir",
    });
  });

  it("honours each family's declared default for a bare invocation", () => {
    expect(expectCommand(readConversationCommand("/session", NOTHING)).path).toBe("session");
    expect(expectCommand(readConversationCommand("/messages", NOTHING)).path).toBe("messages");
    expect(expectCommand(readConversationCommand("/config", NOTHING)).path).toBe("config");
    expect(expectCommand(readConversationCommand("/context", NOTHING)).path).toBe("context");
    expect(expectCommand(readConversationCommand("/agent", NOTHING)).path).toBe("agent list");
    expect(expectCommand(readConversationCommand("/skill", NOTHING)).path).toBe("skill");
    expect(expectCommand(readConversationCommand("/compact", NOTHING)).path).toBe("compact");
    expect(expectCommand(readConversationCommand("/topic", NOTHING)).path).toBe("topic");
    expect(expectCommand(readConversationCommand("/help", NOTHING)).path).toBe("help");
    expect(readConversationCommand("/dream", NOTHING)).toEqual({
      kind: "command",
      path: "dream status",
      args: [],
      rawArgs: "",
    });
  });

  it("refuses argument lists the declared window does not allow", () => {
    expect(readConversationCommand("/reload now", NOTHING)).toEqual({
      kind: "invalid",
      path: "reload",
      usage: "/reload",
    });

    // A closed window: the flag is not declared and the node takes no text, so the
    // tree refuses it rather than handing it to an action that would repeat this.
    const unknownFlag = readConversationCommand("/reload --force", NOTHING);
    expect(unknownFlag).toEqual({
      kind: "invalid",
      path: "reload",
      usage: "/reload",
    });

    expect(readConversationCommand("/context limit --override --override", NOTHING).kind).toBe(
      "invalid",
    );

    expect(readConversationCommand("/context pending foo", NOTHING)).toEqual({
      kind: "invalid",
      path: "context pending",
      usage: "/context pending [full]",
    });

    expect(readConversationCommand("/context pending --full", NOTHING)).toEqual({
      kind: "invalid",
      path: "context pending",
      usage: "/context pending [full]",
    });

    expect(readConversationCommand("/session id foo", NOTHING).kind).toBe("invalid");
  });

  it("keeps a flag-shaped word in free text instead of refusing the line", () => {
    expect(readConversationCommand("/btw what does --force do", NOTHING)).toEqual({
      kind: "command",
      path: "btw",
      args: ["what", "does", "--force", "do"],
      rawArgs: "what does --force do",
    });

    expect(readConversationCommand("/btw --help", NOTHING)).toEqual({
      kind: "command",
      path: "btw",
      args: ["--help"],
      rawArgs: "--help",
    });

    expect(readConversationCommand("/cd --x=y", NOTHING)).toEqual({
      kind: "command",
      path: "cd",
      args: ["--x=y"],
      rawArgs: "--x=y",
    });

    expect(readConversationCommand("/agent describe explain --x in prose", NOTHING)).toEqual({
      kind: "command",
      path: "agent describe",
      args: ["explain", "--x", "in", "prose"],
      rawArgs: "explain --x in prose",
    });
  });

  it("lets free text repeat a flag-shaped word nobody declared", () => {
    expect(readConversationCommand("/btw --x --x", NOTHING)).toEqual({
      kind: "command",
      path: "btw",
      args: ["--x", "--x"],
      rawArgs: "--x --x",
    });
  });

  it("still recognises a declared flag on a node that also takes free text", () => {
    // `reflect` is the wired node whose window is free text plus one declared
    // flag, so neither the text nor the flag may swallow the other.
    expect(readConversationCommand("/reflect --instruction keep --force", NOTHING)).toEqual({
      kind: "command",
      path: "reflect",
      args: ["--instruction", "keep", "--force"],
      rawArgs: "--instruction keep --force",
    });

    expect(readConversationCommand("/reflect note --instruction keep", NOTHING)).toEqual({
      kind: "command",
      path: "reflect",
      args: ["note", "--instruction", "keep"],
      rawArgs: "note --instruction keep",
    });
  });

  it("still refuses a declared flag repeated on a free-text node", () => {
    expect(readConversationCommand("/reflect --instruction a --instruction b", NOTHING)).toEqual({
      kind: "invalid",
      path: "reflect",
      usage: "/reflect [--instruction TEXT]",
    });
  });

  it("hands a text node's unknown flag to the action that owns its values", () => {
    // `context limit` takes text, so the tree cannot call `--force` a flag it owns;
    // the action's own parser is the layer that refuses it and names it.
    expect(readConversationCommand("/context limit --force", NOTHING)).toEqual({
      kind: "command",
      path: "context limit",
      args: ["--force"],
      rawArgs: "--force",
    });
  });

  it("keeps a closed node's window closed", () => {
    expect(readConversationCommand("/context pending --full", NOTHING)).toEqual({
      kind: "invalid",
      path: "context pending",
      usage: "/context pending [full]",
    });

    expect(readConversationCommand("/reload --force", NOTHING)).toEqual({
      kind: "invalid",
      path: "reload",
      usage: "/reload",
    });

    expect(readConversationCommand("/compact --force", NOTHING)).toEqual({
      kind: "invalid",
      path: "compact",
      usage: COMPACT_COMMAND_USAGE,
    });
  });

  it("answers a barred word before judging the arguments it was given", () => {
    // The words this build cannot run are barred, so their own reason is
    // answered first; the shape of the line's arguments cannot turn it into a
    // malformed command.
    const cases: readonly (readonly [string, string])[] = [["/dream config", "dream config"]];

    for (const [line, path] of cases) {
      expect(readConversationCommand(line, NOTHING), line).toEqual({
        kind: "unavailable",
        path,
        reason: COMMAND_UNAVAILABLE_REASONS.notWired,
      });
    }
  });

  it("judges compact's arguments by the frozen command's accepted set", () => {
    expect(readConversationCommand("/compact", NOTHING)).toEqual({
      kind: "command",
      path: "compact",
      args: [],
      rawArgs: "",
    });
    expect(readConversationCommand("/compact help", NOTHING)).toEqual({
      kind: "command",
      path: "compact",
      args: ["help"],
      rawArgs: "help",
    });
    expect(readConversationCommand("/compact 3", NOTHING)).toEqual({
      kind: "command",
      path: "compact",
      args: ["3"],
      rawArgs: "3",
    });
    expect(expectCommand(readConversationCommand("/compact config", NOTHING)).path).toBe(
      "compact config",
    );

    for (const draft of [
      "/compact 0",
      "/compact -3",
      "/compact invalid-arg",
      "/compact three",
      "/compact 3 4",
      "/compact all",
    ]) {
      expect(readConversationCommand(draft, NOTHING), draft).toEqual({
        kind: "invalid",
        path: "compact",
        usage: COMPACT_COMMAND_USAGE,
      });
    }
  });

  it("states the build's own reasons for the words it excludes", () => {
    expect(readConversationCommand("/config statusline", NOTHING)).toEqual({
      kind: "unavailable",
      path: "config statusline",
      reason: COMMAND_UNAVAILABLE_REASONS.shellOnly,
    });
    expect(readConversationCommand("/tabs", NOTHING)).toEqual({
      kind: "unavailable",
      path: "tabs",
      reason: COMMAND_UNAVAILABLE_REASONS.hostNative,
    });
    expect(readConversationCommand("/agent ade", NOTHING)).toEqual({
      kind: "unavailable",
      path: "agent ade",
      reason: COMMAND_UNAVAILABLE_REASONS.backendOnly,
    });
    expect(readConversationCommand("/session logout", NOTHING).kind).toBe("unavailable");
  });

  it("keeps the unproven compatibility words hidden and unavailable", () => {
    expect(readConversationCommand("/clear", NOTHING)).toEqual({
      kind: "unavailable",
      path: "clear",
      reason: COMMAND_UNAVAILABLE_REASONS.unprovenBackend,
      replacement: "new",
    });
    expect(readConversationCommand("/clear", NOTHING, [], true)).toEqual({
      kind: "command",
      path: "clear",
      args: [],
      rawArgs: "",
    });
    expect(readConversationCommand("/clear extra", NOTHING, [], true).kind).toBe("invalid");
    expect(readConversationCommand("/messages clear", NOTHING, [], true)).toEqual({
      kind: "unavailable",
      path: "messages clear",
      reason: COMMAND_UNAVAILABLE_REASONS.unprovenBackend,
      replacement: "new",
    });
  });

  it("asks the runtime last, and lets its reason win over nothing", () => {
    const refused = readConversationCommand("/usage", () => "no-permission");
    expect(refused).toEqual({ kind: "unavailable", path: "usage", reason: "no-permission" });
  });

  it("turns the ambiguous rename into a choice, and an explicit target into a path", () => {
    expect(readConversationCommand("/rename My Session", NOTHING)).toEqual({
      kind: "rename-choice",
      name: "My Session",
    });
    expect(readConversationCommand("/rename agent Bob", NOTHING)).toEqual({
      kind: "command",
      path: "agent rename",
      args: ["Bob"],
      rawArgs: "Bob",
    });
    expect(readConversationCommand("/rename convo Chat", NOTHING)).toEqual({
      kind: "command",
      path: "session rename",
      args: ["Chat"],
      rawArgs: "Chat",
    });
    expect(readConversationCommand("/rename", NOTHING)).toEqual({
      kind: "invalid",
      path: "rename",
      usage: "/rename <name>",
    });
  });

  it("resolves the internal routing spellings to their canonical path", () => {
    expect(readConversationCommand("/session-id", NOTHING)).toEqual({
      kind: "command",
      path: "session id",
      args: [],
      rawArgs: "",
    });
    expect(readConversationCommand("/hidden-sessions", NOTHING)).toEqual({
      kind: "command",
      path: "maintenance sessions",
      args: [],
      rawArgs: "",
    });
  });

  it("lets a bare family whose only meaning is help stay runnable while barred", () => {
    expect(expectCommand(readConversationCommand("/topic", NOTHING)).path).toBe("topic");
    expect(readConversationCommand("/dream config", NOTHING).kind).toBe("unavailable");
  });

  it("reaches the two maintenance surfaces this build answers", () => {
    // The hub itself only renders help, which needs no action.
    expect(expectCommand(readConversationCommand("/maintenance", NOTHING)).path).toBe(
      "maintenance",
    );

    // The list reading, with no argument: an empty argument line is the reading.
    expect(readConversationCommand("/maintenance bg", NOTHING)).toEqual({
      kind: "command",
      path: "maintenance bg",
      args: [],
      rawArgs: "",
    });

    // The stop form is free text after the path, so the action decides what a
    // process id is rather than the tree.
    expect(readConversationCommand("/maintenance bg stop monitor-1", NOTHING)).toEqual({
      kind: "command",
      path: "maintenance bg",
      args: ["stop", "monitor-1"],
      rawArgs: "stop monitor-1",
    });

    // A stop with no id still reaches the action, which answers with its usage:
    // the tree refusing a word the action owns would hide that sentence.
    expect(readConversationCommand("/maintenance bg stop", NOTHING)).toEqual({
      kind: "command",
      path: "maintenance bg",
      args: ["stop"],
      rawArgs: "stop",
    });

    // The hidden-record panel is opened, not read.
    expect(readConversationCommand("/maintenance sessions", NOTHING)).toEqual({
      kind: "command",
      path: "maintenance sessions",
      args: [],
      rawArgs: "",
    });
  });

  it("reads the wired feedback word as the command it now is", () => {
    expect(readConversationCommand("/maintenance feedback", NOTHING)).toMatchObject({
      kind: "command",
      path: "maintenance feedback",
      args: [],
      rawArgs: "",
    });
  });

  it("keeps the deferred GitHub-app word unavailable", () => {
    for (const word of ["install-github-app"]) {
      expect(readConversationCommand(`/maintenance ${word}`, NOTHING), word).toMatchObject({
        kind: "unavailable",
        path: `maintenance ${word}`,
        reason: COMMAND_UNAVAILABLE_REASONS.notWired,
      });
    }
  });

  it("keeps the retired spelling of the hidden word answering with its reason", () => {
    // Hidden means "not taught in a menu", not "unrecognised": the old top-level
    // word still resolves and still explains why it cannot run.
    expect(readConversationCommand("/install-github-app", NOTHING)).toEqual({
      kind: "unavailable",
      path: "maintenance install-github-app",
      reason: COMMAND_UNAVAILABLE_REASONS.notWired,
    });
  });
});

describe("the paths both shells already perform", () => {
  it("has no static barrier on the wired readings", () => {
    for (const path of [
      "usage",
      "context",
      "context limit",
      "context pending",
      "reload",
      "compact",
      "settings",
      "help",
    ]) {
      const reading = readConversationCommand(`/${path}`, NOTHING);
      expect(reading.kind, path).toBe("command");
      const row = rowMap().get(path);
      expect(row, path).toBeDefined();
      expect(row?.unavailableReason, path).toBeUndefined();
    }
  });
});

describe("the retired tables", () => {
  it("migrates every moved word to the canonical path it names", () => {
    expect(Object.keys(LEGACY_COMMAND_PATHS)).toHaveLength(43);

    for (const [word, target] of Object.entries(LEGACY_COMMAND_PATHS)) {
      const reading = readConversationCommand(`/${word}`, NOTHING);
      expect(["command", "unavailable"], word).toContain(reading.kind);
      expect((reading as { path?: string }).path, word).toBe(target);
    }

    // The one moved word that is a question rather than a path.
    expect(readConversationCommand("/rename Kept Name", NOTHING).kind).toBe("rename-choice");
  });

  it("keeps the moved word's arguments", () => {
    expect(readConversationCommand("/secret set KEY value", NOTHING)).toEqual({
      kind: "command",
      path: "config secret",
      args: ["set", "KEY", "value"],
      rawArgs: "set KEY value",
    });
    expect(readConversationCommand("/context-limit 128k --override", NOTHING)).toEqual({
      kind: "command",
      path: "context limit",
      args: ["128k", "--override"],
      rawArgs: "128k --override",
    });
    expect(readConversationCommand("/topics --all", NOTHING)).toEqual({
      kind: "command",
      path: "topic list",
      args: ["--all"],
      rawArgs: "--all",
    });
  });

  it("answers every removed word with the surviving path, not a redirect", () => {
    expect(Object.keys(REMOVED_COMMAND_PATHS)).toHaveLength(7);

    for (const [word, replacement] of Object.entries(REMOVED_COMMAND_PATHS)) {
      expect(readConversationCommand(`/${word}`, NOTHING), word).toEqual({
        kind: "unavailable",
        path: word,
        reason: COMMAND_UNAVAILABLE_REASONS.removed,
        replacement,
      });
    }
  });
});

describe("the paths the command matrix exercises", () => {
  it("splits each wired path from the arguments after it", () => {
    expect(readConversationCommand("/agent profile save prod", NOTHING)).toEqual({
      kind: "command",
      path: "agent profile",
      args: ["save", "prod"],
      rawArgs: "save prod",
    });
    expect(readConversationCommand("/context pending full", NOTHING)).toEqual({
      kind: "command",
      path: "context pending",
      args: ["full"],
      rawArgs: "full",
    });
    expect(readConversationCommand("/config secret set KEY value", NOTHING)).toEqual({
      kind: "command",
      path: "config secret",
      args: ["set", "KEY", "value"],
      rawArgs: "set KEY value",
    });
    expect(readConversationCommand("/skill skill-creator make a skill", NOTHING)).toEqual({
      kind: "command",
      path: "skill skill-creator",
      args: ["make", "a", "skill"],
      rawArgs: "make a skill",
    });
    expect(readConversationCommand("/context limit 128k --override", NOTHING)).toEqual({
      kind: "command",
      path: "context limit",
      args: ["128k", "--override"],
      rawArgs: "128k --override",
    });
  });

  it("names the deepest declared path even for a family that is not wired", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["/maintenance install-github-app --repo owner/name", "maintenance install-github-app"],
    ];

    for (const [draft, path] of cases) {
      expect(readConversationCommand(draft, NOTHING), draft).toEqual({
        kind: "unavailable",
        path,
        reason: COMMAND_UNAVAILABLE_REASONS.notWired,
      });
    }

    // The reserved child word inside free text stays text: this writes a note whose
    // body begins with the word `remove`.
    expect(readConversationCommand("/dream note buy remove", NOTHING)).toEqual({
      kind: "command",
      path: "dream note",
      args: ["buy", "remove"],
      rawArgs: "buy remove",
    });
  });

  it("offers each argument window the matrix names", () => {
    const config = "/recall embedding config ";
    expect(labels(completeConversationCommand(config, config.length, NOTHING))).toEqual([
      "chunk-target",
      "chunk-max",
      "chunk-overlap",
      "max-chunks",
      "threads",
      "gpu",
      "--json",
    ]);

    const autostart = "/schedule autostart ";
    expect(labels(completeConversationCommand(autostart, autostart.length, NOTHING))).toEqual([
      "on",
      "off",
      "status",
    ]);

    const dream = "/dream ";
    expect(labels(completeConversationCommand(dream, dream.length, NOTHING))).toEqual([
      "status",
      "run",
      "config",
      "on",
      "off",
      "note",
      "notes",
    ]);

    const memoryRecall = "/memory recall ";
    expect(
      labels(completeConversationCommand(memoryRecall, memoryRecall.length, NOTHING)),
    ).toContain("embedding");
  });
});

describe("the recall family", () => {
  it("reaches the five passive-recall actions under both spellings", () => {
    for (const prefix of ["recall", "memory recall"]) {
      for (const verb of ["status", "on", "off", "config"]) {
        const path = `${prefix} ${verb}`;
        expect(readConversationCommand(`/${path}`, NOTHING), path).toEqual({
          kind: "command",
          path,
          args: [],
          rawArgs: "",
        });
      }

      // `now` carries the query the engine's dry run needs.
      const now = `${prefix} now`;
      expect(readConversationCommand(`/${now} borrow checker`, NOTHING), now).toEqual({
        kind: "command",
        path: now,
        args: ["borrow", "checker"],
        rawArgs: "borrow checker",
      });
      expect(readConversationCommand(`/${prefix} config limit 5`, NOTHING)).toEqual({
        kind: "command",
        path: `${prefix} config`,
        args: ["limit", "5"],
        rawArgs: "limit 5",
      });
    }
  });

  it("runs the transcript-index build, refusing only its argument window", () => {
    // The lexical corpus build is wired, so a bare word reaches the command arm;
    // the pass is whole-store by design, so a flag is a usage refusal there.
    for (const path of ["recall build", "memory recall build"]) {
      expect(readConversationCommand(`/${path}`, NOTHING), path).toEqual({
        kind: "command",
        path,
        args: [],
        rawArgs: "",
      });
    }

    expect(readConversationCommand("/recall build --cancel", NOTHING)).toEqual({
      kind: "invalid",
      path: "recall build",
      usage: "/recall build",
    });
  });

  it("runs the vector-recall words this build wires", () => {
    // The two spellings are the same family: the tree offers each word under both
    // hubs, and both reach an action instead of a barrier. The rest of the family
    // is covered where the section is tested.
    for (const path of ["recall embedding status", "memory recall embedding build"]) {
      expect(readConversationCommand(`/${path}`, NOTHING).kind, path).toBe("command");
    }

    // The embedding hub still renders its own help: a reader asking what the
    // family offers gets the list, not silence.
    for (const path of ["recall embedding", "memory recall embedding"]) {
      expect(readConversationCommand(`/${path}`, NOTHING), path).toEqual({
        kind: "command",
        path,
        args: [],
        rawArgs: "",
      });
    }
  });

  it("keeps a trailing word on a one-argument word an error", () => {
    expect(readConversationCommand("/recall status now", NOTHING).kind).toBe("invalid");
    expect(readConversationCommand("/memory recall on now", NOTHING).kind).toBe("invalid");
  });
});

describe("the help surface", () => {
  it("lists the visible roots without the hidden ones", () => {
    const rows = listConversationCommands();
    const roots = rows.filter((row) => !row.path.includes(" "));

    expect(roots).toHaveLength(27);
    for (const hidden of ["clear", "close", "tabs", "exit"]) {
      expect(
        rows.some((row) => row.path === hidden),
        hidden,
      ).toBe(false);
    }
  });

  it("counts the hub leaves, offered and hidden, as one table", () => {
    const rows = listConversationCommands();
    const hubs = [
      "agent",
      "session",
      "messages",
      "skill",
      "context",
      "config",
      "maintenance",
      "memory",
    ];

    const offered = rows.filter((row) => {
      const segments = row.path.split(" ");
      return segments.length === 2 && hubs.includes(segments[0] ?? "");
    });
    const hiddenLeaves = [
      "agent ade",
      "session logout",
      "messages clear",
      "config statusline",
      "config title",
      "config terminal",
      "config font-width",
      "config console-font",
      "config stream",
      "config reasoning-tab",
      "maintenance install-github-app",
    ];

    expect(offered).toHaveLength(35);
    expect(offered.length + hiddenLeaves.length).toBe(46);
  });

  it("renders a usage line per path and one default action per family", () => {
    const rows = rowMap();

    expect(rows.get("agent pin")?.usage).toBe("/agent pin [name]");
    expect(rows.get("context")?.usage).toBe("/context <limit|pending>");
    expect(rows.get("context limit")?.options).toEqual(["--override"]);
    expect(rows.get("context")?.defaultAction).toEqual({ kind: "self" });
    expect(rows.get("session")?.defaultAction).toEqual({ kind: "help" });
    expect(rows.get("dream")?.defaultAction).toEqual({ kind: "subcommand", path: "dream status" });
    expect(rows.get("maintenance bg")?.usage).toBe("/maintenance bg [stop <process id>]");
  });

  it("does not teach the deferred GitHub-app word in help or completion", () => {
    expect(
      listConversationCommands().some((row) => row.path === "maintenance install-github-app"),
    ).toBe(false);

    const word = "/maintenance ";
    const entries = labels(completeConversationCommand(word, word.length, NOTHING));

    expect(entries).toContain("bg");
    expect(entries).toContain("sessions");
    expect(entries).toContain("feedback");
    expect(entries).not.toContain("install-github-app");
  });

  it("marks the not-yet-wired families and leaves the wired ones unmarked", () => {
    const rows = rowMap();

    // The search word runs in both shells, so it carries no reason: a barrier
    // here would be the menu telling a reader an action does nothing.
    expect(rows.get("search")?.unavailableReason).toBeUndefined();

    // The memory hub and the recall hub are offered, because each has words this
    // build can run. What cannot run is stated per word, so a reader can see which
    // child of a partly wired family is reachable and which is not.
    // `/memory init` runs in both shells now, so it carries no reason either.
    expect(rows.get("memory init")?.unavailableReason).toBeUndefined();

    // The dream and schedule families are wired word by word, so neither hub is
    // barred; the words this build cannot run keep their own reason.
    expect(rows.get("dream")?.unavailableReason).toBeUndefined();
    expect(rows.get("schedule")?.unavailableReason).toBeUndefined();

    // The topic family is wired word by word, so the hub and all four words it
    // offers are runnable and none of them inherits a reason from a neighbour.
    expect(rows.get("topic")?.unavailableReason).toBeUndefined();
    expect(rows.get("topic show")?.unavailableReason).toBeUndefined();

    for (const path of ["topic list", "topic search", "topic mark"]) {
      expect(rows.get(path)?.unavailableReason, path).toBeUndefined();
    }

    expect(rows.get("memory")?.unavailableReason).toBeUndefined();
    expect(rows.get("recall")?.unavailableReason).toBeUndefined();

    for (const path of ["memory palace"]) {
      expect(rows.get(path)?.unavailableReason, path).toBe(COMMAND_UNAVAILABLE_REASONS.notWired);
    }

    // The reflection record runs in both shells: the bare word reads it and a
    // keyed word writes one value, so the word carries no reason of its own.
    expect(rows.get("memory config")?.unavailableReason).toBeUndefined();

    for (const path of [
      "recall status",
      "recall on",
      "recall off",
      "recall build",
      "recall now",
      "recall config",
      "recall embedding",
      "memory recall",
      "memory recall status",
      "memory recall on",
      "memory recall off",
      "memory recall build",
      "memory recall now",
      "memory recall config",
    ]) {
      expect(rows.get(path)?.unavailableReason, path).toBeUndefined();
    }

    // The maintenance hub is wired for three of its words; the rest keep their
    // own reason rather than inheriting one from the family.
    expect(rows.get("maintenance")?.unavailableReason).toBeUndefined();
    expect(rows.get("maintenance feedback")?.unavailableReason).toBeUndefined();
    expect(rows.get("maintenance bg")?.unavailableReason).toBeUndefined();
    expect(rows.get("maintenance sessions")?.unavailableReason).toBeUndefined();

    expect(rows.get("maintenance workflows")?.unavailableReason).toBeUndefined();

    // The deferred GitHub-app word has no help row at all, so it is absent here
    // rather than marked; its typed answer is pinned with the deferred words.

    for (const path of ["agent", "context", "model", "settings", "help", "usage"]) {
      expect(rows.get(path)?.unavailableReason, path).toBeUndefined();
    }
  });
});

/** One candidate by label, from a fresh completion call. */
function competeOne(text: string, label: string): ConversationCommandCandidate | undefined {
  return candidate(completeConversationCommand(text, text.length, NOTHING), label);
}
