/**
 * The reasons the tree gives for the words it will not run.
 *
 * One concern, split out of `conversation-command-tree.test.ts` so that file stays
 * about reading a line: every case here states one word this build excludes and
 * the reason it answers with, from the tree's own barrier to a reason the runtime
 * supplied. The cases and their names are the ones that lived beside the reader;
 * only the file changed.
 */

import { describe, expect, it } from "vitest";

import {
  COMMAND_UNAVAILABLE_REASONS,
  completeConversationCommand,
  listConversationCommands,
  readConversationCommand,
  type ConversationCommandCandidate,
  type ConversationCommandReading,
} from "./conversation-command-tree.js";

/** A runtime with nothing to say about any path. */
const NOTHING = (): string | undefined => undefined;

/** A runtime that refuses everything with one reason. */
const NO_PERMISSION = (): string | undefined => "no-permission";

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
  it("carries the runtime's reason, and falls back to the tree's barrier", () => {
    const refused = completeConversationCommand("/dream", 6, NO_PERMISSION);
    expect(candidate(refused, "/dream")?.unavailableReason).toBe("no-permission");

    const declared = completeConversationCommand("/memory ", 8, NOTHING);
    expect(candidate(declared, "init")?.unavailableReason).toBeUndefined();

    const barred = completeConversationCommand("/dream ", 7, NOTHING);
    expect(candidate(barred, "config")?.unavailableReason).toBe(
      COMMAND_UNAVAILABLE_REASONS.notWired,
    );

    const wired = completeConversationCommand("/usage", 6, NOTHING);
    expect(candidate(wired, "/usage")?.unavailableReason).toBeUndefined();
  });
});

describe("the draft reading", () => {
  it("answers a barred word before judging the arguments it was given", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["/maintenance install-github-app extra", "maintenance install-github-app"],
    ];

    for (const [line, path] of cases) {
      expect(readConversationCommand(line, NOTHING), line).toEqual({
        kind: "unavailable",
        path,
        reason: COMMAND_UNAVAILABLE_REASONS.notWired,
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
  it("lets a bare family whose only meaning is help stay runnable while barred", () => {
    expect(expectCommand(readConversationCommand("/topic", NOTHING)).path).toBe("topic");

    expect(readConversationCommand("/maintenance install-github-app", NOTHING)).toMatchObject({
      kind: "unavailable",
      reason: COMMAND_UNAVAILABLE_REASONS.notWired,
    });
    expect(readConversationCommand("/dream config", NOTHING)).toMatchObject({
      kind: "unavailable",
      reason: COMMAND_UNAVAILABLE_REASONS.notWired,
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

describe("the help surface", () => {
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
