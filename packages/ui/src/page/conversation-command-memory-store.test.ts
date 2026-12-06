/**
 * The memory store's two words: what a line means, what a question says and
 * what a settled answer prints.
 *
 * The cases are the contract a shell leans on. Two of them fail on the tree
 * before the words were wired at all: the rows carried a barrier, so every line
 * was answered "not wired" and no receipt could have been printed.
 */

import { describe, expect, it } from "vitest";

import { commandCopyOf } from "./conversation-command-copy.js";
import {
  MEMORY_MEMFS_COMMAND_PATH,
  MEMORY_MEMFS_USAGE,
  MEMORY_MEMFS_WORDS,
  MEMORY_REMOTE_COMMAND_PATH,
  MEMORY_REMOTE_USAGE,
  MEMORY_REMOTE_WORDS,
  MEMORY_STORE_COMMAND_PATHS,
  isMemoryMemfsWord,
  isMemoryRemoteWord,
  memoryStoreCommandLabel,
  memoryStoreConfirmationOf,
  memoryStoreDeclinedReceipt,
  memoryStorePlanNeedsConfirmation,
  memoryStoreReceipt,
  readMemoryStoreCommandArguments,
} from "./conversation-command-memory-store.js";
import { readConversationCommand } from "./conversation-command-tree.js";
import { DEFAULT_MEMORY_COPY } from "./memory/copy.js";
import type { MemoryLifecycleOutcome } from "./memory/lifecycle.js";

/** A runtime that answers nothing, so no scope decision hides a tree reading. */
const NOTHING = (): string | undefined => undefined;

/** The resolved page copy the question builders draw from. */
const copy = DEFAULT_MEMORY_COPY;

describe("the two words in the tree", () => {
  it("are offered as commands and not as barriers", () => {
    // Both lines fail on the tree before the words were wired: a barrier turns
    // every word below it into "unavailable" before an argument is read.
    expect(readConversationCommand("/memory memfs enable", NOTHING)).toMatchObject({
      kind: "command",
      path: MEMORY_MEMFS_COMMAND_PATH,
      args: ["enable"],
    });
    expect(readConversationCommand("/memory remote status", NOTHING)).toMatchObject({
      kind: "command",
      path: MEMORY_REMOTE_COMMAND_PATH,
      args: ["status"],
    });

    for (const path of MEMORY_STORE_COMMAND_PATHS) {
      for (const locale of ["en", "zh-CN"] as const) {
        expect(commandCopyOf(path, locale)?.barrier, `${path} ${locale}`).toBeUndefined();
      }
    }
  });

  it("keeps the tree's argument window equal to the word table", () => {
    // The tree refuses a verb outside the four, so the row's `options` and this
    // module's list cannot drift without one of these cases going red.
    for (const word of MEMORY_MEMFS_WORDS) {
      expect(readConversationCommand(`/memory memfs ${word}`, NOTHING), word).toMatchObject({
        kind: "command",
      });
    }

    expect(readConversationCommand("/memory memfs toggle", NOTHING).kind).toBe("invalid");
  });
});

describe("reading a line", () => {
  it("answers a bare family word with its usage line", () => {
    // A bare word names no action: it is answered, not sent.
    expect(readMemoryStoreCommandArguments(MEMORY_MEMFS_COMMAND_PATH, "")).toEqual({
      ok: false,
      reason: MEMORY_MEMFS_USAGE,
    });
    expect(readMemoryStoreCommandArguments(MEMORY_REMOTE_COMMAND_PATH, "  ")).toEqual({
      ok: false,
      reason: MEMORY_REMOTE_USAGE,
    });
  });

  it("reads the four store verbs", () => {
    const plans = MEMORY_MEMFS_WORDS.map((word) =>
      readMemoryStoreCommandArguments(MEMORY_MEMFS_COMMAND_PATH, word),
    );

    expect(plans).toEqual([
      { ok: true, plan: { kind: "enable" } },
      { ok: true, plan: { kind: "disable" } },
      { ok: true, plan: { kind: "sync" } },
      { ok: true, plan: { kind: "reset" } },
    ]);
  });

  it("reads the four remote verbs and the one URL", () => {
    expect(readMemoryStoreCommandArguments(MEMORY_REMOTE_COMMAND_PATH, "status")).toEqual({
      ok: true,
      plan: { kind: "remote-status" },
    });
    expect(readMemoryStoreCommandArguments(MEMORY_REMOTE_COMMAND_PATH, "unset")).toEqual({
      ok: true,
      plan: { kind: "remote-unset" },
    });
    expect(readMemoryStoreCommandArguments(MEMORY_REMOTE_COMMAND_PATH, "push")).toEqual({
      ok: true,
      plan: { kind: "remote-push" },
    });
    expect(
      readMemoryStoreCommandArguments(MEMORY_REMOTE_COMMAND_PATH, "set https://example.com/m.git"),
    ).toEqual({ ok: true, plan: { kind: "remote-set", url: "https://example.com/m.git" } });
  });

  it("refuses a verb nobody declared, by name", () => {
    expect(readMemoryStoreCommandArguments(MEMORY_MEMFS_COMMAND_PATH, "toggle")).toEqual({
      ok: false,
      reason: `unknown memory memfs action: toggle. ${MEMORY_MEMFS_USAGE}`,
    });
    expect(readMemoryStoreCommandArguments(MEMORY_REMOTE_COMMAND_PATH, "rm")).toMatchObject({
      ok: false,
      reason: expect.stringContaining("unknown memory remote action: rm."),
    });
  });

  it("refuses a missing or a second URL rather than joining one", () => {
    expect(readMemoryStoreCommandArguments(MEMORY_REMOTE_COMMAND_PATH, "set")).toEqual({
      ok: false,
      reason: MEMORY_REMOTE_USAGE,
    });
    expect(readMemoryStoreCommandArguments(MEMORY_REMOTE_COMMAND_PATH, "set a b")).toEqual({
      ok: false,
      reason: MEMORY_REMOTE_USAGE,
    });
  });

  it("refuses a word after a verb that takes none", () => {
    expect(readMemoryStoreCommandArguments(MEMORY_MEMFS_COMMAND_PATH, "sync now")).toEqual({
      ok: false,
      reason: MEMORY_MEMFS_USAGE,
    });
    expect(readMemoryStoreCommandArguments(MEMORY_REMOTE_COMMAND_PATH, "push --force")).toEqual({
      ok: false,
      reason: MEMORY_REMOTE_USAGE,
    });
  });

  it("recognises the declared words and no others", () => {
    for (const word of MEMORY_MEMFS_WORDS) expect(isMemoryMemfsWord(word)).toBe(true);
    for (const word of MEMORY_REMOTE_WORDS) expect(isMemoryRemoteWord(word)).toBe(true);
    expect(isMemoryMemfsWord("status")).toBe(false);
    expect(isMemoryRemoteWord("sync")).toBe(false);
  });
});

describe("the confirmation", () => {
  it("asks for the five writes the page asks for, and no read", () => {
    for (const plan of [
      { kind: "disable" },
      { kind: "reset" },
      { kind: "remote-set", url: "https://example.com/m.git" },
      { kind: "remote-unset" },
      { kind: "remote-push" },
    ] as const) {
      expect(memoryStorePlanNeedsConfirmation(plan), plan.kind).toBe(true);
    }

    for (const plan of [{ kind: "enable" }, { kind: "sync" }, { kind: "remote-status" }] as const) {
      expect(memoryStorePlanNeedsConfirmation(plan), plan.kind).toBe(false);
    }
  });

  it("asks in the page's own sentences", () => {
    expect(memoryStoreConfirmationOf({ kind: "disable" })).toBe(
      [
        copy["page.memory.lifecycleConfirmDisableTitle"],
        copy["page.memory.lifecycleConfirmDisableBody"],
      ].join("\n\n"),
    );

    const reset = memoryStoreConfirmationOf(
      { kind: "reset" },
      {
        resetPlan: {
          agentId: "agent-a",
          repoPresent: true,
          files: 7,
          storeEnabled: true,
          backupRoot: "/home/.haruyuki/memory-backups",
        },
      },
    );

    expect(reset).toContain(copy["page.memory.lifecycleConfirmResetTitle"]);
    expect(reset).toContain(copy["page.memory.lifecycleConfirmResetBody"]);
    expect(reset).toContain(`${copy["page.memory.lifecyclePlanAgent"]}: agent-a`);
    expect(reset).toContain(`${copy["page.memory.lifecyclePlanFiles"]}: 7`);
    expect(reset).toContain(
      `${copy["page.memory.lifecyclePlanRepo"]}: ${copy["page.memory.lifecyclePlanRepoPresent"]}`,
    );
    expect(reset).toContain(
      `${copy["page.memory.lifecyclePlanBackupRoot"]}: /home/.haruyuki/memory-backups`,
    );
  });

  it("names the remote a push would use", () => {
    const question = memoryStoreConfirmationOf(
      { kind: "remote-push" },
      { url: "https://example.com/m.git" },
    );

    expect(question).toContain(copy["page.memory.lifecycleConfirmRemotePushTitle"]);
    expect(question).toContain(
      `${copy["page.memory.lifecycleRemoteTarget"]}: https://example.com/m.git`,
    );

    // Nothing stored is stated as such, not left blank.
    expect(memoryStoreConfirmationOf({ kind: "remote-unset" }, { url: null })).toContain(
      `${copy["page.memory.lifecycleRemoteTarget"]}: ${copy["page.memory.lifecycleRemoteNone"]}`,
    );
  });

  it("says nothing was sent when the reader dismisses it", () => {
    expect(memoryStoreDeclinedReceipt({ kind: "disable" }, "agent-a/conversation-1")).toBe(
      "nothing was sent: the confirmation for memory memfs disable on agent-a/conversation-1 was dismissed.",
    );
  });
});

describe("the receipts", () => {
  /** The scope every receipt below is filed under. */
  const scope = "agent-a/conversation-1";

  it("prints off from the disable answer, never from a listing", () => {
    const outcome: MemoryLifecycleOutcome = {
      kind: "disabled",
      memoryDirectory: "/home/agents/agent-a/memory",
      filesKept: 4,
      gitHistoryKept: true,
      commitsKept: 12,
      unavailable: [{ feature: "reflection", reason: "the store is off" }],
    };

    const receipt = memoryStoreReceipt({ kind: "disable" }, outcome, scope);

    expect(receipt).toContain("memory memfs disable for agent-a/conversation-1");
    expect(receipt).toContain("the memory store is off, as this disable answer reported.");
    expect(receipt).toContain("files kept: 4");
    expect(receipt).toContain("git history kept: kept");
    expect(receipt).toContain("commits kept: 12");
    expect(receipt).toContain("stops: reflection (the store is off)");
    // The trap: a kept `.git` makes a listing say "enabled" after this. The
    // receipt says which reading decides the state, and claims nothing else.
    expect(receipt).toContain("a folder listing can still report the kept repository");
    expect(receipt).not.toContain("is on");
  });

  it("prints the engine's own push answer and its output", () => {
    const receipt = memoryStoreReceipt(
      { kind: "remote-push" },
      {
        kind: "remote-push",
        ok: false,
        branch: "main",
        url: "https://example.com/m.git",
        output: "To https://example.com/m.git\n ! [rejected] main",
      },
      scope,
    );

    expect(receipt).toContain("the push ran and the remote rejected it");
    expect(receipt).toContain("branch: main");
    expect(receipt).toContain("    To https://example.com/m.git");
    expect(receipt).toContain("     ! [rejected] main");
  });

  it("prints the backup a reset left behind, host copy and engine copy apart", () => {
    const receipt = memoryStoreReceipt(
      { kind: "reset" },
      {
        kind: "reset",
        memoryDirectory: "/home/agents/agent-a/memory",
        backupPath: "/home/.haruyuki/memory-backups/agent-a/2026-01-01T00-00-00-000Z",
        filesRemoved: 9,
        initialized: true,
        engineBackupPath: "/home/agents/agent-a/memory.bak",
        filesCopied: 9,
      },
      scope,
    );

    expect(receipt).toContain(
      "backup: /home/.haruyuki/memory-backups/agent-a/2026-01-01T00-00-00-000Z",
    );
    expect(receipt).toContain("engine backup: /home/agents/agent-a/memory.bak");
    expect(receipt).toContain("files copied: 9");
    expect(receipt).toContain("files replaced: 9");
  });

  it("prints the remote state the engine read, and the URL it cleared", () => {
    const status = memoryStoreReceipt(
      { kind: "remote-status" },
      {
        kind: "remote",
        configured: true,
        url: "https://example.com/m.git",
        pushLog: "main -> main",
        repoPresent: true,
      },
      scope,
    );

    expect(status).toContain("remote: https://example.com/m.git");
    expect(status).toContain("push log:");
    expect(status).toContain("    main -> main");

    expect(
      memoryStoreReceipt(
        { kind: "remote-unset" },
        { kind: "remote-unset", cleared: true, previousUrl: "https://example.com/m.git" },
        scope,
      ),
    ).toContain("previous remote: https://example.com/m.git");

    expect(
      memoryStoreReceipt(
        { kind: "remote-set", url: "https://example.com/m.git" },
        { kind: "remote-set", url: "https://example.com/m.git" },
        scope,
      ),
    ).toContain("the engine stored the remote; nothing was pushed.");
  });

  it("names each plan's own canonical path", () => {
    expect(memoryStoreCommandLabel({ kind: "sync" })).toBe("memory memfs sync");
    expect(memoryStoreCommandLabel({ kind: "remote-push" })).toBe("memory remote push");
    expect(memoryStoreCommandLabel({ kind: "remote-set", url: "u" })).toBe("memory remote set");
  });
});
