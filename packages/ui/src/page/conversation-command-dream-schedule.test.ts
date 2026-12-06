/**
 * The dream and schedule families' reachability in the shared catalogue.
 *
 * Both families are wired word by word, so the hub is offered and no word in
 * either family carries a barrier. The cases read the tree rather than a second
 * hand-written list, so a barrier that appears or moves turns this file red with
 * the path name in the assertion message.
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

/** The words below each family this build runs. */
const WIRED = {
  dream: [
    "dream status",
    "dream run",
    "dream on",
    "dream off",
    "dream note",
    "dream note remove",
    "dream notes",
    "dream config",
  ],
  schedule: [
    "schedule list",
    "schedule show",
    "schedule add",
    "schedule run",
    "schedule pause",
    "schedule resume",
    "schedule delete",
    "schedule logs",
    "schedule autostart",
  ],
} as const;

describe("the dream and schedule families", () => {
  it("offers both hubs and every wired word without a reason", () => {
    const rows = new Map(listConversationCommands().map((row) => [row.path, row]));

    for (const hub of ["dream", "schedule"]) {
      expect(rows.has(hub), hub).toBe(true);
      expect(rows.get(hub)?.unavailableReason, hub).toBeUndefined();
    }

    for (const paths of Object.values(WIRED)) {
      for (const path of paths) {
        expect(rows.has(path), path).toBe(true);
        expect(rows.get(path)?.unavailableReason, path).toBeUndefined();
      }
    }
  });

  it("answers the record's word like its siblings", () => {
    // The record's word reads and writes, so it is a command like its siblings;
    // its arguments stay free text for the action to judge.
    expect(reading("/dream config")).toEqual({
      kind: "command",
      path: "dream config",
      args: [],
      rawArgs: "",
    });
    expect(reading("/dream config maxPerRun 50000")).toEqual({
      kind: "command",
      path: "dream config",
      args: ["maxPerRun", "50000"],
      rawArgs: "maxPerRun 50000",
    });
    expect(reading("/dream status")).toMatchObject({ kind: "command", path: "dream status" });
    expect(reading("/schedule autostart on")).toEqual({
      kind: "command",
      path: "schedule autostart",
      args: ["on"],
      rawArgs: "on",
    });
    expect(reading("/schedule list")).toMatchObject({ kind: "command", path: "schedule list" });
  });

  it("reads a bare dream as its status face and a bare schedule as its hub", () => {
    expect(reading("/dream")).toEqual({
      kind: "command",
      path: "dream status",
      args: [],
      rawArgs: "",
    });

    expect(reading("/schedule")).toEqual({
      kind: "command",
      path: "schedule",
      args: [],
      rawArgs: "",
    });
  });

  it("keeps each word's arguments free text for the action to judge", () => {
    expect(reading("/dream run --budget 50000")).toEqual({
      kind: "command",
      path: "dream run",
      args: ["--budget", "50000"],
      rawArgs: "--budget 50000",
    });

    expect(reading("/dream note buy milk")).toEqual({
      kind: "command",
      path: "dream note",
      args: ["buy", "milk"],
      rawArgs: "buy milk",
    });

    expect(reading("/schedule add --cron 0 9 * * *")).toEqual({
      kind: "command",
      path: "schedule add",
      args: ["--cron", "0", "9", "*", "*", "*"],
      rawArgs: "--cron 0 9 * * *",
    });
  });
});
