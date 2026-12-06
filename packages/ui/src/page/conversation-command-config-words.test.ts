/**
 * The reminder switch's word.
 *
 * The word is a display preference: the engine keeps injecting its reminders and
 * the window decides whether to draw them, so the catalogue row must read as a
 * runnable command with the three arguments the engine accepts, and no barrier.
 */

import { describe, expect, it } from "vitest";

import { listConversationCommands, readConversationCommand } from "./conversation-command-tree.js";

const NOTHING = (): string | undefined => undefined;

describe("the reminder switch word", () => {
  it("reads the bare word as a command with no arguments", () => {
    expect(readConversationCommand("/config system-reminders", NOTHING)).toEqual({
      kind: "command",
      path: "config system-reminders",
      args: [],
      rawArgs: "",
    });
  });

  it("carries the argument the engine accepts", () => {
    for (const word of ["on", "off", "status"]) {
      expect(readConversationCommand(`/config system-reminders ${word}`, NOTHING), word).toEqual({
        kind: "command",
        path: "config system-reminders",
        args: [word],
        rawArgs: word,
      });
    }
  });
});

describe("the workflow view word", () => {
  it("reads the bare word as a command with no arguments", () => {
    expect(readConversationCommand("/maintenance workflows", NOTHING)).toEqual({
      kind: "command",
      path: "maintenance workflows",
      args: [],
      rawArgs: "",
    });
  });

  it("marks the row reachable in the help surface", () => {
    const rows = listConversationCommands();
    const row = rows.find((entry) => entry.path === "maintenance workflows");
    expect(row).toBeDefined();
    expect(row?.unavailableReason).toBeUndefined();
  });
});
