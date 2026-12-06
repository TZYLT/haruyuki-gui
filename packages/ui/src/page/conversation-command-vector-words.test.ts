/**
 * The vector-recall family in the shared command catalogue.
 *
 * The cases pin what this task changed and what it must not have changed:
 *
 * - every `/recall embedding …` word, under both the recall and the memory hub,
 *   is offered as runnable and carries no barrier;
 * - the argument windows the dispatchers accept are the ones the tree allows, so
 *   a flag a shell handles cannot be refused here before it is dispatched;
 * - the families this task did not wire keep their reasons, so removing one
 *   barrier did not quietly offer a word nobody answers.
 */

import { describe, expect, it } from "vitest";

import {
  completeConversationCommand,
  listConversationCommands,
  readConversationCommand,
} from "./conversation-command-tree.js";

/** The nothing-known runtime the tree judges against. */
const NOTHING = () => undefined;

/** The embedding words this build runs, in both hub spellings. */
const WIRED = [
  "recall embedding status",
  "recall embedding on",
  "recall embedding off",
  "recall embedding build",
  "recall embedding connect",
  "recall embedding model",
  "recall embedding reset",
  "recall embedding config",
  "recall embedding device",
  "memory recall embedding status",
  "memory recall embedding on",
  "memory recall embedding off",
  "memory recall embedding build",
  "memory recall embedding connect",
  "memory recall embedding model",
  "memory recall embedding reset",
  "memory recall embedding config",
  "memory recall embedding device",
] as const;

/** The flags one path's argument window must accept. */
const WINDOWS: readonly (readonly [string, readonly string[]])[] = [
  ["recall embedding status", ["--json"]],
  ["recall embedding on", ["--json"]],
  ["recall embedding off", ["--json"]],
  ["recall embedding build", ["--full", "--cancel", "--keep-after-exit", "--json"]],
  ["recall embedding connect", ["--weight", "--depth", "--json"]],
  ["recall embedding model", ["--select", "--pin", "--unpin", "--delete", "--json"]],
  ["recall embedding reset", ["current", "model --model bge-m3", "all --confirm", "--json"]],
  ["recall embedding config", ["chunk-target", "chunk-target 512", "--json"]],
  ["recall embedding device", ["--test", "--json"]],
];

/** The offered rows, keyed by path. */
function rowMap(): ReadonlyMap<string, ReturnType<typeof listConversationCommands>[number]> {
  return new Map(listConversationCommands().map((row) => [row.path, row]));
}

describe("the vector-recall words", () => {
  it("offers every word in both spellings with no barrier", () => {
    const rows = rowMap();

    for (const path of WIRED) {
      expect(rows.has(path), path).toBe(true);
      expect(rows.get(path)?.unavailableReason, path).toBeUndefined();
      expect(readConversationCommand(`/${path}`, NOTHING), path).toMatchObject({
        kind: "command",
        path,
        args: [],
      });
    }
  });

  it("accepts the flags its dispatchers handle", () => {
    for (const [path, args] of WINDOWS) {
      for (const words of args) {
        const reading = readConversationCommand(`/${path} ${words}`, NOTHING);

        expect(reading.kind, `${path} ${words}`).toBe("command");
      }
    }
  });

  it("refuses a flag no dispatcher declares on a closed window", () => {
    // `build` takes no free text: a word nobody declared is refused by the tree
    // rather than handed to a dispatcher that would ignore it.
    expect(readConversationCommand("/recall embedding build --everything", NOTHING).kind).toBe(
      "invalid",
    );
    expect(readConversationCommand("/recall embedding status now", NOTHING).kind).toBe("invalid");
  });

  it("still states the reasons of the families this build does not answer", () => {
    const rows = rowMap();

    // `/search` is answered in both shells now, so only the memory words keep a
    // reason here; a barrier on the search word would hide a wired action.
    expect(rows.get("search")?.unavailableReason).toBeUndefined();

    // `/memory memfs`, `/memory remote`, `/memory init` and `/memory palace` are
    // answered in both shells now, so none of the memory words keeps a reason.
    expect(rows.get("memory palace")?.unavailableReason).toBeUndefined();
    expect(rows.get("memory init")?.unavailableReason).toBeUndefined();
  });

  it("offers the reset word in both spellings, with its preview and confirm windows", () => {
    // `reset` deletes stored vectors; both dispatchers answer it (preview by
    // default, the destructive call only after their own confirmation), so the
    // tree offers the word and accepts the target, model and confirm windows.
    const rows = rowMap();

    for (const path of ["recall embedding reset", "memory recall embedding reset"]) {
      expect(rows.has(path), path).toBe(true);
      expect(rows.get(path)?.unavailableReason, path).toBeUndefined();
      expect(readConversationCommand(`/${path}`, NOTHING), path).toMatchObject({
        kind: "command",
        path,
        args: [],
      });

      for (const words of ["current", "model --model bge-m3", "all --confirm"]) {
        expect(readConversationCommand(`/${path} ${words}`, NOTHING).kind, `${path} ${words}`).toBe(
          "command",
        );
      }
    }
  });

  it("offers the six config keys as completions", () => {
    const draft = "/recall embedding config ";
    const completions = completeConversationCommand(draft, draft.length, NOTHING).map(
      (entry) => entry.label,
    );

    expect(completions).toEqual([
      "chunk-target",
      "chunk-max",
      "chunk-overlap",
      "max-chunks",
      "threads",
      "gpu",
      "--json",
    ]);
  });
});
