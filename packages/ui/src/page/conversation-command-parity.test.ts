/**
 * Frozen command-surface contract.
 *
 * The fixtures are the contract: a count, a path or a default that drifts from
 * the frozen terminal build turns one of these rows red, and the row names the
 * exact expectation it protects. Nothing here mocks production code, because
 * the shapes being pinned do not exist in production yet.
 */

import { describe, expect, it } from "vitest";

import {
  childNames,
  DAILY_COMMAND_PATHS,
  DEFERRED_PATHS,
  findNodeById,
  findNodeByPath,
  flagsIn,
  GUI_EXCEPTIONS,
  PARITY_NODES,
  resolveCommandPath,
  ROOT_COMMAND_NAMES,
  STAGED_SPEC_GROUPS,
  TUI_ONLY_PATHS,
  walkSpecRows,
} from "./conversation-command-parity.fixture.js";
import {
  applyCompletion,
  canonicalPathOf,
  COMPLETION_RULES,
  COMPOSITION_CASES,
  completionKeysActive,
  DISMISS_CASES,
  dismissCompletion,
  enterAction,
  fillCompletion,
  isAlreadyTyped,
  MOVED_COMMANDS,
  NESTED_MATCH_CASES,
  nestedCandidates,
  REMOVED_COMMANDS,
  REPLACE_CASES,
  RETIRED_NAMES,
  ROOT_MATCH_CASES,
  rootCandidates,
} from "./conversation-command-migration.fixture.js";

const pathKey = (path: readonly string[]): string => path.join(" ");

const leafNodes = PARITY_NODES.filter((node) => node.kind === "leaf");
const hubNodes = PARITY_NODES.filter((node) => node.kind === "hub");

const findGroup = (command: string) =>
  STAGED_SPEC_GROUPS.find((group) => group.command.join(" ") === command);

describe("frozen hub tree", () => {
  it("lists the eight hubs in frozen order", () => {
    expect(hubNodes.map((hub) => hub.path[0])).toEqual([
      "agent",
      "session",
      "memory",
      "messages",
      "skill",
      "context",
      "config",
      "maintenance",
    ]);
  });

  it("pins every hub's subcommand count and the 46-row total", () => {
    const counts = Object.fromEntries(hubNodes.map((hub) => [hub.id, hub.children.length]));
    expect(counts).toEqual({
      agent: 12,
      session: 3,
      memory: 6,
      messages: 2,
      skill: 2,
      context: 2,
      config: 14,
      maintenance: 5,
    });
    expect(hubNodes.reduce((total, hub) => total + hub.children.length, 0)).toBe(46);
  });

  it("pins each hub's bare default", () => {
    const bare = Object.fromEntries(hubNodes.map((hub) => [hub.id, hub.bareAction]));
    expect(bare).toEqual({
      agent: "open-list",
      session: "show-help",
      memory: "show-self",
      messages: "show-help",
      skill: "open-list",
      context: "show-self",
      config: "show-help",
      maintenance: "show-help",
    });
  });

  it("pins the nine enumerable subcommands and their exact values", () => {
    const enumerable = PARITY_NODES.filter((node) => node.options.length > 0);
    expect(enumerable.map((node) => node.id)).toEqual([
      "agent.profile",
      "memory.memfs",
      "memory.remote",
      "config.secret",
      "config.mods",
      "config.font-width",
      "config.console-font",
      "config.reasoning-tab",
      "config.system-reminders",
    ]);
    expect(Object.fromEntries(enumerable.map((node) => [node.id, [...node.options]]))).toEqual({
      "agent.profile": ["save", "load", "delete", "usage"],
      "memory.memfs": ["enable", "disable", "sync", "reset"],
      "memory.remote": ["set", "unset", "status", "push"],
      "config.secret": ["set", "list", "unset"],
      "config.mods": ["learn", "generate-env"],
      "config.font-width": ["auto", "narrow", "wide"],
      "config.console-font": ["auto", "off"],
      "config.reasoning-tab": ["on", "off", "status"],
      "config.system-reminders": ["on", "off", "status"],
    });
  });

  it("pins the two flag-bearing hub subcommands and no others", () => {
    const flagged = PARITY_NODES.filter(
      (node) => node.kind === "leaf" && node.path.length === 2 && node.flags.length > 0,
    ).map((node) => [node.id, [...node.flags]]);
    expect(flagged).toEqual([
      ["context.limit", ["--override"]],
      ["config.terminal", ["--revert"]],
    ]);
  });

  it("pins the flags of the top-level commands separately", () => {
    const flagged = PARITY_NODES.filter(
      (node) => node.kind === "leaf" && node.path.length === 1 && node.flags.length > 0,
    ).map((node) => [node.id, [...node.flags]]);
    expect(flagged).toEqual([
      ["reflect", ["--instruction"]],
      ["topic", ["--all", "--context", "--full", "--out"]],
    ]);
  });

  it("keeps ids, paths, sources and child links consistent", () => {
    const seen = new Set<string>();
    for (const node of PARITY_NODES) {
      expect(node.id).toBe(node.path.join("."));
      expect(seen.has(node.id)).toBe(false);
      seen.add(node.id);
      expect(node.path[0]).toBeDefined();
      expect(node.source).toMatch(/^(hubs|registry)\.ts:\d+$/);
      for (const childId of node.children) {
        const child = findNodeById(childId);
        expect(child).toBeDefined();
        expect(child?.path.slice(0, -1)).toEqual([...node.path]);
      }
    }
  });

  it("pins 31 canonical top-level spellings", () => {
    expect(ROOT_COMMAND_NAMES).toHaveLength(31);
    expect(new Set(ROOT_COMMAND_NAMES).size).toBe(31);
    expect(ROOT_COMMAND_NAMES[0]).toBe("/agent");
    expect(ROOT_COMMAND_NAMES[7]).toBe("/maintenance");
    expect(ROOT_COMMAND_NAMES).toContain("/compact");
  });
});

describe("retired names", () => {
  it("pins the 44 moved names and their target groups", () => {
    expect(MOVED_COMMANDS).toHaveLength(44);
    const distribution: Record<string, number> = {};
    for (const moved of MOVED_COMMANDS) {
      const root = moved.path[0];
      if (root !== undefined) distribution[root] = (distribution[root] ?? 0) + 1;
    }
    expect(distribution).toEqual({
      agent: 12,
      session: 1,
      memory: 5,
      messages: 2,
      skill: 2,
      context: 2,
      compact: 1,
      config: 14,
      maintenance: 4,
      topic: 1,
    });
  });

  it("resolves every moved target to a declared canonical path", () => {
    expect(MOVED_COMMANDS.map((moved) => resolveCommandPath(moved.path))).not.toContain("none");
    const staged = MOVED_COMMANDS.filter((moved) => resolveCommandPath(moved.path) === "spec");
    expect(staged.map((moved) => moved.oldName)).toEqual(["/topics"]);
  });

  it("attaches each moved alias to exactly one node, apart from the staged target", () => {
    const attached = PARITY_NODES.flatMap((node) => node.aliases);
    expect(attached).toHaveLength(43);
    expect(new Set(attached).size).toBe(43);
    for (const moved of MOVED_COMMANDS) {
      const node = findNodeByPath(moved.path);
      if (node === undefined) {
        expect(moved.oldName).toBe("/topics");
      } else {
        expect(node.aliases).toContain(moved.oldName);
      }
    }
  });

  it("pins the seven removed words and their replacements", () => {
    expect(
      REMOVED_COMMANDS.map((removed) => `${removed.oldName} -> ${removed.replacement}`),
    ).toEqual([
      "/chdir -> /cd <path>",
      "/reflection -> /reflect",
      "/set-max-context -> /context limit",
      "/profiles -> /agent pinned",
      "/link -> /agent toolset",
      "/unlink -> /agent toolset",
      "/conversations -> /resume",
    ]);
    for (const removed of REMOVED_COMMANDS) {
      expect(resolveCommandPath(canonicalPathOf(removed.replacement))).not.toBe("none");
    }
  });

  it("reserves 51 retired tokens and keeps them out of the canonical roots", () => {
    expect(RETIRED_NAMES).toHaveLength(51);
    expect(new Set(RETIRED_NAMES).size).toBe(51);
    const canonicalRoots = new Set(ROOT_COMMAND_NAMES.map((name) => name.slice(1)));
    for (const name of RETIRED_NAMES) {
      expect(canonicalRoots.has(name)).toBe(false);
    }
  });
});

describe("daily acceptance coverage", () => {
  it("pins 43 unique paths that every resolve to a node", () => {
    expect(DAILY_COMMAND_PATHS).toHaveLength(43);
    expect(new Set(DAILY_COMMAND_PATHS.map(pathKey)).size).toBe(43);

    const daily = DAILY_COMMAND_PATHS.flatMap((path) => {
      const node = findNodeByPath(path);
      return node === undefined ? [] : [node];
    });
    expect(daily).toHaveLength(43);
    for (const node of daily) {
      expect(["available", "host-native", "local-unavailable"]).toContain(node.availability);
    }
  });

  it("splits the leaves into 43 daily, 7 terminal-only and 20 deferred", () => {
    expect(leafNodes).toHaveLength(70);
    expect(leafNodes.filter((node) => node.availability === "tui-only")).toHaveLength(7);
    expect(leafNodes.filter((node) => node.availability === "deferred")).toHaveLength(20);
    expect(
      leafNodes.filter((node) =>
        ["available", "host-native", "local-unavailable"].includes(node.availability),
      ),
    ).toHaveLength(43);
  });

  it("pins the seven terminal-only surfaces", () => {
    expect(TUI_ONLY_PATHS.map(pathKey)).toEqual([
      "config statusline",
      "config title",
      "config terminal",
      "config font-width",
      "config console-font",
      "config stream",
      "config reasoning-tab",
    ]);
  });

  it("declares 22 deferred paths: eight top-level words and fourteen nested rows", () => {
    expect(DEFERRED_PATHS.filter((path) => path.length === 1).map(pathKey)).toEqual([
      "memory",
      "maintenance",
      "dream",
      "search",
      "usage",
      "schedule",
      "topic",
      "recall",
    ]);
    expect(DEFERRED_PATHS.filter((path) => path.length > 1)).toHaveLength(14);
    expect(DEFERRED_PATHS).toHaveLength(22);
  });

  it("routes host chrome and local-only words to their declared treatment", () => {
    const daily = DAILY_COMMAND_PATHS.flatMap((path) => {
      const node = findNodeByPath(path);
      return node === undefined ? [] : [node];
    });
    expect(
      daily.filter((node) => node.availability === "host-native").map((node) => node.id),
    ).toEqual(["tabs", "close", "exit"]);
    expect(
      daily.filter((node) => node.availability === "local-unavailable").map((node) => node.id),
    ).toEqual(["agent.ade", "session.logout"]);
  });

  it("pins the nested compact config row as a moved-only target", () => {
    const node = findNodeByPath(["compact", "config"]);
    expect(node?.id).toBe("compact.config");
    expect(node?.aliases).toEqual(["/compaction"]);
    expect(node?.source).toBe("hubs.ts:393");
    expect(findNodeByPath(["compact"])?.children).toEqual([]);
  });
});

describe("staged subcommand vocabulary", () => {
  it("pins the four staged groups", () => {
    expect(STAGED_SPEC_GROUPS.map((group) => group.command.join(" "))).toEqual([
      "dream",
      "schedule",
      "topic",
      "recall",
    ]);
  });

  it("pins row counts and the 51 nested rows overall", () => {
    expect(findGroup("dream")?.rows).toHaveLength(7);
    expect(findGroup("schedule")?.rows).toHaveLength(9);
    expect(findGroup("topic")?.rows).toHaveLength(3);
    expect(findGroup("recall")?.rows).toHaveLength(7);

    const total = STAGED_SPEC_GROUPS.reduce(
      (sum, group) => sum + walkSpecRows(group.rows).length,
      0,
    );
    expect(total).toBe(51);
  });

  it("keeps free text and enumerable values apart", () => {
    const dream = findGroup("dream");
    const note = dream?.rows.find((spec) => spec.name === "note");
    expect(note?.textArg).toBe(true);
    expect(note?.children.map((child) => child.name)).toEqual(["remove"]);
    const notes = dream?.rows.find((spec) => spec.name === "notes");
    expect(notes?.options).toEqual(["clear"]);

    const autostart = findGroup("schedule")?.rows.find((spec) => spec.name === "autostart");
    expect(autostart?.options).toEqual(["on", "off", "status"]);
  });

  it("pins recall and embedding depth", () => {
    const recall = findGroup("recall");
    const recallConfig = recall?.rows.find((spec) => spec.name === "config");
    expect(recallConfig?.children.map((child) => child.name)).toEqual([
      "timeout",
      "dedup",
      "limit",
      "excerpt",
      "chars",
      "ratio",
      "diversity",
      "display",
      "weight",
      "depth",
    ]);

    const embedding = recall?.rows.find((spec) => spec.name === "embedding");
    expect(embedding?.children).toHaveLength(8);
    const embeddingConfig = embedding?.children.find((spec) => spec.name === "config");
    expect(embeddingConfig?.children.map((child) => child.name)).toEqual([
      "chunk-target",
      "chunk-max",
      "chunk-overlap",
      "max-chunks",
      "threads",
      "gpu",
    ]);
  });

  it("extracts flags from the spec hints", () => {
    const groupFlag = (command: string, name: string): readonly string[] =>
      flagsIn(findGroup(command)?.rows.find((spec) => spec.name === name)?.args ?? null);

    expect(groupFlag("dream", "run")).toEqual(["--budget"]);
    expect(groupFlag("schedule", "list")).toEqual(["--all"]);
    expect(groupFlag("topic", "list")).toEqual(["--all", "--context"]);
    expect(groupFlag("topic", "show")).toEqual(["--full", "--out"]);

    const embeddingRows =
      findGroup("recall")?.rows.find((spec) => spec.name === "embedding")?.children ?? [];
    const embeddingFlag = (name: string): readonly string[] =>
      flagsIn(embeddingRows.find((spec) => spec.name === name)?.args ?? null);

    expect(embeddingFlag("model")).toEqual([
      "--select",
      "--delete",
      "--pin",
      "--unpin",
      "--confirm",
      "--json",
    ]);
    expect(embeddingFlag("build")).toEqual(["--full", "--keep-after-exit", "--cancel"]);
    expect(embeddingFlag("device")).toEqual(["--test"]);
  });
});

describe("completion contract", () => {
  it("matches the command level by substring", () => {
    for (const testCase of ROOT_MATCH_CASES) {
      expect(rootCandidates(testCase.query, ROOT_COMMAND_NAMES)).toEqual(testCase.expected);
    }
  });

  it("would miss the same mid-word hit under a prefix rule", () => {
    expect(rootCandidates("rea", ROOT_COMMAND_NAMES)).toEqual(["/dream"]);
    expect(nestedCandidates("rea", ROOT_COMMAND_NAMES)).toEqual([]);
  });

  it("matches every deeper level by prefix only", () => {
    for (const testCase of NESTED_MATCH_CASES) {
      expect(nestedCandidates(testCase.query, childNames(testCase.hub))).toEqual(testCase.expected);
    }
  });

  it("replaces only the word before the cursor and fills with one separator", () => {
    for (const testCase of REPLACE_CASES) {
      expect(
        applyCompletion(testCase.input, testCase.replaceStart, testCase.replaceEnd, testCase.value),
      ).toBe(testCase.applied);
      expect(
        fillCompletion(testCase.input, testCase.replaceStart, testCase.replaceEnd, testCase.value),
      ).toBe(testCase.filled);
      expect(
        isAlreadyTyped(testCase.input, testCase.replaceStart, testCase.replaceEnd, testCase.value),
      ).toBe(testCase.alreadyTyped);
      expect(
        enterAction(testCase.input, testCase.replaceStart, testCase.replaceEnd, testCase.value),
      ).toBe(testCase.enter);
    }
  });

  it("keeps the draft on Esc", () => {
    for (const testCase of DISMISS_CASES) {
      expect(dismissCompletion(testCase.draft)).toBe(testCase.dismissed);
    }
  });

  it("suspends candidate keys and submit during composition", () => {
    for (const testCase of COMPOSITION_CASES) {
      expect(completionKeysActive(testCase.composing)).toBe(testCase.keysActive);
    }
  });

  it("declares the seven rules with provenance", () => {
    expect(COMPLETION_RULES.map((rule) => rule.id)).toEqual([
      "root-includes",
      "nested-prefix",
      "replace-before-cursor",
      "tab-or-click-fills-word-and-space",
      "escape-keeps-draft",
      "composition-suspends",
      "enter-fills-then-runs",
    ]);
    for (const rule of COMPLETION_RULES) {
      expect(rule.rule.length).toBeGreaterThan(0);
      expect(rule.source.length).toBeGreaterThan(0);
    }
  });
});

describe("GUI exceptions", () => {
  it("declares nine exceptions with unique ids", () => {
    expect(GUI_EXCEPTIONS.map((exception) => exception.id)).toEqual([
      "bare-hub-defaults",
      "bare-context-keeps-nested-editing",
      "rename-asks-target",
      "aliases-migrate-silently",
      "canonical-only-in-lists",
      "deferred-path-visible-with-reason",
      "tui-only-explains-scope",
      "host-native-chrome",
      "native-entry-parity",
    ]);
    expect(new Set(GUI_EXCEPTIONS.map((exception) => exception.id)).size).toBe(
      GUI_EXCEPTIONS.length,
    );
  });

  it("points every exception at a declared canonical path", () => {
    for (const exception of GUI_EXCEPTIONS) {
      expect(exception.rule.length).toBeGreaterThan(0);
      expect(exception.source.length).toBeGreaterThan(0);
      for (const path of exception.paths) {
        expect(resolveCommandPath(path)).not.toBe("none");
      }
    }
  });

  it("declares the migration, list, deferred and terminal policies separately", () => {
    const ids = new Set(GUI_EXCEPTIONS.map((exception) => exception.id));
    for (const required of [
      "aliases-migrate-silently",
      "canonical-only-in-lists",
      "deferred-path-visible-with-reason",
      "tui-only-explains-scope",
      "host-native-chrome",
      "rename-asks-target",
    ]) {
      expect(ids.has(required)).toBe(true);
    }
  });
});
