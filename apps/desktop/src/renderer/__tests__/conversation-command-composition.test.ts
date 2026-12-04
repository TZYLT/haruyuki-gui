/**
 * The shared command-slot composition over plain sections.
 *
 * These cases pin the four decisions a family relies on when it contributes a
 * section: the receipt key is composed once from the binding, data fields merge
 * in order, runtime words concatenate, and a press is dispatched to the family
 * that advertises the path.
 */

import { describe, expect, it } from "vitest";

import { conversationCommandScopeKey, type ConversationCommandTransport } from "@haruyuki/ui";

import {
  composePaneCommands,
  sectionOf,
  type PaneCommandSection,
} from "../conversation-command-composition.js";

const SCOPE = {
  homeId: "home-a",
  connectionGeneration: "3",
  agentId: "agent-ada",
  conversationId: "conv-1",
} as const;

/** @param output the completed line @returns one completed result */
function completed(output: string): { kind: "completed"; output: string } {
  return { kind: "completed", output };
}

/** @param paths the paths the section supports @param label the output it returns */
function sectionOfPaths(paths: readonly string[], label: string): PaneCommandSection {
  return {
    supports: (path) => paths.includes(path),
    run: async () => completed(label),
  };
}

describe("composePaneCommands", () => {
  it("composes the receipt key from the binding", () => {
    const slot = composePaneCommands(SCOPE, sectionOfPaths(["doctor"], "doctor"));

    expect(slot?.scopeKey).toBe(
      conversationCommandScopeKey({
        homeId: SCOPE.homeId,
        connectionGeneration: SCOPE.connectionGeneration,
        agentId: SCOPE.agentId,
        conversationId: SCOPE.conversationId,
      }),
    );
  });

  it("returns undefined when no family contributes", () => {
    expect(composePaneCommands(SCOPE)).toBeUndefined();
    expect(composePaneCommands(SCOPE, undefined, undefined)).toBeUndefined();
  });

  it("returns undefined when only a data section contributes", () => {
    expect(
      composePaneCommands(SCOPE, {
        availableSkills: {
          target: { agentId: "agent-ada", conversationId: "conv-1" },
          skills: [],
          repeated: [],
        },
      }),
    ).toBeUndefined();
  });

  it("merges data fields in section order and concatenates runtime words", () => {
    const slot = composePaneCommands(
      SCOPE,
      sectionOfPaths(["doctor"], "doctor"),
      {
        runtimeWords: [{ id: "mod-a", description: "A", usage: null }],
        availableSkills: null,
      },
      {
        availableSkills: {
          target: { agentId: "agent-ada", conversationId: "conv-1" },
          skills: [],
          repeated: [],
        },
        runtimeWords: [],
      },
    );

    expect(slot?.availableSkills).toEqual({
      target: { agentId: "agent-ada", conversationId: "conv-1" },
      skills: [],
      repeated: [],
    });
    expect(slot?.runtimeWords).toEqual([{ id: "mod-a", description: "A", usage: null }]);
  });

  it("advertises the union of the sections' paths", () => {
    const slot = composePaneCommands(
      SCOPE,
      sectionOfPaths(["doctor"], "first"),
      sectionOfPaths(["reflect"], "second"),
    );

    expect(slot?.supports("doctor")).toBe(true);
    expect(slot?.supports("reflect")).toBe(true);
    expect(slot?.supports("compact")).toBe(false);
  });

  it("dispatches a press to the first family that advertises the path", async () => {
    const slot = composePaneCommands(
      SCOPE,
      sectionOfPaths(["doctor"], "first"),
      sectionOfPaths(["doctor", "reflect"], "second"),
    );

    expect(await slot?.run("doctor", "")).toEqual(completed("first"));
    expect(await slot?.run("reflect", "")).toEqual(completed("second"));
  });

  it("falls back to the last family that can run when nobody advertises the path", async () => {
    const refusals: string[] = [];
    const slot = composePaneCommands(SCOPE, sectionOfPaths(["doctor"], "first"), {
      supports: () => false,
      run: async (path) => {
        refusals.push(path);

        return { kind: "refused", reason: null };
      },
    });

    expect(await slot?.run("unknown", "")).toEqual({ kind: "refused", reason: null });
    expect(refusals).toEqual(["unknown"]);
  });

  it("drops the scope key when a built transport is read as a section", () => {
    const transport: ConversationCommandTransport = {
      scopeKey: "some-key",
      supports: () => true,
      run: async () => completed("transport"),
    };

    expect(sectionOf(transport)).toEqual({
      supports: transport.supports,
      run: transport.run,
    });
    expect(sectionOf(undefined)).toBeUndefined();
  });
});
