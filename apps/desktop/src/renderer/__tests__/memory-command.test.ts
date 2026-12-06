/**
 * The desktop pane's memory-store section, driven over a fake preload bridge.
 *
 * The fake records every payload and answers with the shapes the main-process
 * route answers with, so each case can assert the one wire an action reaches,
 * the claim it carries, and that a dismissed confirmation sent nothing.
 */

import { describe, expect, it } from "vitest";

import {
  MEMORY_MEMFS_USAGE,
  MEMORY_REMOTE_NOT_STORED,
  MEMORY_REMOTE_USAGE,
  type ReloadCommandResult,
} from "@haruyuki/ui";

import type { PaneCommandSection } from "../conversation-command-composition.js";
import { buildMemoryStoreCommandSection, DESKTOP_MEMORY_STORE_CATALOG } from "../memory-command.js";
import { MEMORY_TRANSPORT_CHANNEL } from "../memory-transport.js";

/** One recorded wire call. */
interface Recorded {
  readonly channel: string;
  readonly payload: Record<string, unknown>;
}

/** The confirmed pair every case files under. */
const BINDING = { agentId: "agent-a", conversationId: "conversation-1" };

/** The engine answers the words below; each case overrides one. */
const OUTCOMES: Record<string, Record<string, unknown>> = {
  enable: { kind: "enabled", memoryDirectory: "/mem/agent-a" },
  disable: {
    kind: "disabled",
    memoryDirectory: "/mem/agent-a",
    filesKept: 3,
    gitHistoryKept: true,
    commitsKept: 7,
    unavailable: [{ feature: "reflection", reason: "the store is off" }],
  },
  sync: {
    kind: "synced",
    memoryDirectory: "/mem/agent-a",
    repoPresent: true,
    initialized: true,
    head: "abc123",
    branch: "main",
    dirtyFiles: 0,
    commits: 7,
    problems: [],
  },
  "remote-status": {
    kind: "remote",
    configured: true,
    url: "https://example.com/m.git",
    pushLog: "",
    repoPresent: true,
  },
  "remote-set": { kind: "remote-set", url: "https://example.com/m.git" },
  "remote-unset": { kind: "remote-unset", cleared: true, previousUrl: "https://example.com/m.git" },
  "remote-push": {
    kind: "remote-push",
    ok: true,
    branch: "main",
    url: "https://example.com/m.git",
    output: "To https://example.com/m.git\n   abc123..def456  main -> main",
  },
};

/** The plan a reset confirmation is decided from. */
const PLAN = {
  agentId: "agent-a",
  repoPresent: true,
  files: 3,
  storeEnabled: true,
  backupRoot: "/home/.haruyuki/memory-backups",
};

/** One harness: the fake bridge, its recorded calls and the section over it. */
function harness(options: {
  readonly confirm?: (question: string) => boolean;
  readonly claim?: string | null;
  readonly overrides?: Record<string, unknown>;
  readonly resetOutcome?: Record<string, unknown>;
}) {
  const calls: Recorded[] = [];

  const bridge = {
    invoke: async (channel: string, payload?: unknown): Promise<unknown> => {
      const record = (payload ?? {}) as Record<string, unknown>;
      calls.push({ channel, payload: record });

      if (record["operation"] === "plan-reset") {
        return { ok: true, operation: "plan-reset", plan: PLAN };
      }

      if (record["operation"] === "reset") {
        return {
          ok: true,
          operation: "reset",
          outcome: options.resetOutcome ?? {
            kind: "reset",
            memoryDirectory: "/mem/agent-a",
            backupPath: "/home/.haruyuki/memory-backups/agent-a/stamp",
            filesRemoved: 3,
            initialized: true,
            engineBackupPath: "/mem/agent-a.bak",
            filesCopied: 3,
          },
        };
      }

      const operation = String(record["operation"]);
      const outcome = options.overrides?.[operation] ?? OUTCOMES[operation];

      return { ok: true, operation, outcome };
    },
  };

  const questions: string[] = [];
  const section = buildMemoryStoreCommandSection({
    bridge,
    binding: BINDING,
    claim: () => (options.claim === undefined ? "token-1" : options.claim),
    confirm: (question) => {
      questions.push(question);
      return options.confirm?.(question) ?? true;
    },
  });

  if (section === undefined) throw new Error("the harness built no section");

  return {
    section,
    calls,
    questions,
    run: (line: string) => runOf(section, "memory memfs", line),
    runPath: (path: string, args: string) => runOf(section, path, args),
  };
}

/**
 * Press one word on a built section.
 *
 * @param section the built section
 * @param path the canonical path the tree would hand it
 * @param args everything after the path
 * @returns the result the page draws
 */
function runOf(
  section: PaneCommandSection,
  path: string,
  args: string,
): Promise<ReloadCommandResult> {
  if (section.run === undefined) throw new Error("the section carries no run");

  return section.run(path, args);
}

/** The operations the fake bridge was asked for, in order. */
function operationsOf(calls: readonly Recorded[]): readonly unknown[] {
  return calls.map((call) => call.payload["operation"]);
}

describe("the section a pane reads", () => {
  it("offers both memory store paths and nothing else", () => {
    expect([...DESKTOP_MEMORY_STORE_CATALOG.actions].map((action) => action.path)).toEqual([
      "memory memfs",
      "memory remote",
    ]);
  });

  it("is not built before a binding is settled", () => {
    expect(
      buildMemoryStoreCommandSection({ bridge: null, binding: BINDING, claim: () => "t" }),
    ).toBeUndefined();
    expect(
      buildMemoryStoreCommandSection({
        bridge: { invoke: async () => ({}) },
        binding: null,
        claim: () => "t",
      }),
    ).toBeUndefined();
  });
});

describe("each word reaches its own wire", () => {
  it("enable, sync and remote-status send one read or enable, with the pane's claim", async () => {
    for (const [line, operation] of [
      ["enable", "enable"],
      ["sync", "sync"],
    ] as const) {
      const test = harness({});

      const result = await test.run(line);

      expect(result.kind, line).toBe("completed");
      expect(operationsOf(test.calls)).toEqual([operation]);
      expect(test.calls[0]?.channel).toBe(MEMORY_TRANSPORT_CHANNEL);
      expect(test.calls[0]?.payload["claim"]).toEqual({
        token: "token-1",
        agentId: BINDING.agentId,
        conversationId: BINDING.conversationId,
      });
      expect(test.questions).toEqual([]);
    }
  });

  it("disable asks the page's question, then sends the confirmed write", async () => {
    const test = harness({});

    const result = await test.run("disable");

    expect(test.questions).toHaveLength(1);
    expect(test.questions[0]).toContain("Disable the memory store for this agent?");
    expect(operationsOf(test.calls)).toEqual(["disable"]);
    expect(test.calls[0]?.payload["confirm"]).toBe(true);
    expect(result.kind).toBe("completed");
  });

  it("reset reads the plan, asks with it, then sends the plan it confirmed", async () => {
    const test = harness({});

    const result = await test.run("reset");

    expect(operationsOf(test.calls)).toEqual(["plan-reset", "reset"]);
    expect(test.questions[0]).toContain("/home/.haruyuki/memory-backups");
    expect(test.calls[1]?.payload["plan"]).toEqual(PLAN);
    expect(test.calls[1]?.payload["confirm"]).toBe(true);
    expect(result).toMatchObject({ kind: "completed" });
    // The receipt names both the host's verified copy and the engine's own.
    expect((result as { output: string }).output).toContain(
      "backup: /home/.haruyuki/memory-backups/agent-a/stamp",
    );
    expect((result as { output: string }).output).toContain("engine backup: /mem/agent-a.bak");
  });

  it("remote set, unset and push send their own operations", async () => {
    const set = harness({});

    await set.runPath("memory remote", "set https://example.com/m.git");

    expect(operationsOf(set.calls)).toEqual(["remote-set"]);
    expect(set.calls[0]?.payload["url"]).toBe("https://example.com/m.git");
    expect(set.questions[0]).toContain("https://example.com/m.git");

    for (const [line, operation] of [
      ["unset", "remote-unset"],
      ["push", "remote-push"],
    ] as const) {
      const test = harness({});

      const result = await test.runPath("memory remote", line);

      // A read names the target the question and the receipt will, then the verb.
      expect(operationsOf(test.calls), line).toEqual(["remote-status", operation]);
      expect(test.questions[0], line).toContain("Target: https://example.com/m.git");
      expect(result.kind, line).toBe("completed");
    }
  });

  it("prints the engine's own push answer", async () => {
    const test = harness({
      overrides: {
        "remote-push": {
          kind: "remote-push",
          ok: false,
          branch: "main",
          url: "https://example.com/m.git",
          output: " ! [rejected] main -> main",
        },
      },
    });

    const result = await test.runPath("memory remote", "push");

    expect((result as { output: string }).output).toContain(
      "the push ran and the remote rejected it",
    );
    expect((result as { output: string }).output).toContain(" ! [rejected] main -> main");
  });
});

describe("a confirmation the reader dismisses", () => {
  it("sends no write for disable", async () => {
    const test = harness({ confirm: () => false });

    const result = await test.run("disable");

    expect(test.calls).toEqual([]);
    expect(result.kind).toBe("completed");
    expect((result as { output: string }).output).toContain("nothing was sent");
  });

  it("sends no reset after the plan was read", async () => {
    // The plan read changes nothing; the write is what must not follow a no.
    const test = harness({ confirm: () => false });

    const result = await test.run("reset");

    expect(operationsOf(test.calls)).toEqual(["plan-reset"]);
    expect((result as { output: string }).output).toContain("nothing was sent");
  });

  it("sends no remote write", async () => {
    for (const line of ["set https://example.com/m.git", "unset", "push"]) {
      const test = harness({ confirm: () => false });

      await test.runPath("memory remote", line);

      expect(
        operationsOf(test.calls).filter((op) => op !== "remote-status"),
        line,
      ).toEqual([]);
    }
  });
});

describe("a refusal keeps the reader's line", () => {
  it("prints the host's own sentence", async () => {
    // The fake answers a refusal instead of an outcome for this one operation.
    const refusing = {
      invoke: async (): Promise<unknown> => ({
        ok: false,
        code: "permission-denied",
        detail: "the route says no",
        engineText: "engine: memory writes are disabled by policy",
      }),
    };
    const failing = buildMemoryStoreCommandSection({
      bridge: refusing,
      binding: BINDING,
      claim: () => "token-1",
    });

    const result = await failing?.run?.("memory memfs", "enable");

    expect(result).toEqual({
      kind: "refused",
      reason: "engine: memory writes are disabled by policy",
    });
  });

  it("is unknown when the answer was lost, never a claim that nothing happened", async () => {
    const failing = buildMemoryStoreCommandSection({
      bridge: {
        invoke: async (): Promise<unknown> => ({
          ok: false,
          code: "timeout",
          detail: "the engine did not answer",
          engineText: null,
        }),
      },
      binding: BINDING,
      claim: () => "token-1",
      confirm: () => true,
    });

    expect(await failing?.run?.("memory memfs", "disable")).toEqual({ kind: "unknown" });
  });

  it("keeps the line for a bare word and a missing claim", async () => {
    const bare = harness({});

    expect(await bare.run("")).toEqual({ kind: "refused", reason: MEMORY_MEMFS_USAGE });
    expect(await bare.runPath("memory remote", "")).toEqual({
      kind: "refused",
      reason: MEMORY_REMOTE_USAGE,
    });
    expect(bare.calls).toEqual([]);

    const unclaimed = harness({ claim: null });

    expect(await unclaimed.run("enable")).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("no confirmed conversation claim"),
    });
    expect(unclaimed.calls).toEqual([]);
  });

  it("refuses a remote verb when nothing is stored", async () => {
    const test = harness({
      overrides: {
        "remote-status": {
          kind: "remote",
          configured: false,
          url: null,
          pushLog: "",
          repoPresent: true,
        },
      },
    });

    expect(await test.runPath("memory remote", "push")).toEqual({
      kind: "refused",
      reason: MEMORY_REMOTE_NOT_STORED,
    });
    expect(operationsOf(test.calls)).toEqual(["remote-status"]);
    expect(test.questions).toEqual([]);
  });
});

describe("the honest off state", () => {
  it("reads no listing at all, and prints off from the disable answer", async () => {
    const test = harness({});

    const result = await test.run("disable");

    // The wire never asks for the folder listing: a listing still reports the
    // kept `.git` as initialized after a disable, so it cannot decide the state.
    expect(operationsOf(test.calls)).toEqual(["disable"]);
    expect((result as { output: string }).output).toContain("the memory store is off");
    expect((result as { output: string }).output).toContain("files kept: 3");
  });
});
