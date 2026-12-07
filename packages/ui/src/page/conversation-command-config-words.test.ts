/**
 * The display-preference words: the reminder switch and the formula switch.
 *
 * Both are display preferences: the engine keeps injecting its reminders and the
 * text already is Markdown, so the window decides what it draws. The catalogue
 * rows must read as runnable commands with the three arguments each accepts, and
 * no barrier.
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

describe("the formula switch word", () => {
  it("reads the bare word as a command with no arguments", () => {
    expect(readConversationCommand("/config render-math", NOTHING)).toEqual({
      kind: "command",
      path: "config render-math",
      args: [],
      rawArgs: "",
    });
  });

  it("carries the argument the engine accepts", () => {
    for (const word of ["on", "off", "status"]) {
      expect(readConversationCommand(`/config render-math ${word}`, NOTHING), word).toEqual({
        kind: "command",
        path: "config render-math",
        args: [word],
        rawArgs: word,
      });
    }
  });

  it("refuses a word outside the argument window instead of reading it as one", () => {
    expect(readConversationCommand("/config render-math maybe", NOTHING).kind).toBe("invalid");
    expect(readConversationCommand("/config render-math on now", NOTHING).kind).toBe("invalid");
  });

  it("marks the row reachable in the help surface", () => {
    const rows = listConversationCommands();
    const row = rows.find((entry) => entry.path === "config render-math");

    expect(row).toBeDefined();
    expect(row?.unavailableReason).toBeUndefined();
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

describe("the config words", () => {
  it("reads each as a command that forwards its words", () => {
    for (const path of ["config mcp", "config hooks"]) {
      expect(readConversationCommand(`/${path} list`, NOTHING), path).toMatchObject({
        kind: "command",
        path,
        args: ["list"],
        rawArgs: "list",
      });
    }
  });

  it("marks both rows reachable in the help surface", () => {
    const rows = listConversationCommands();
    for (const path of ["config mcp", "config hooks"]) {
      expect(rows.find((entry) => entry.path === path)?.unavailableReason, path).toBeUndefined();
    }
  });
});
