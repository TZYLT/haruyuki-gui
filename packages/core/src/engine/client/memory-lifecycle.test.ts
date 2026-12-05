/**
 * The memory store's lifecycle and the reset that copies before it replaces.
 *
 * The cases pin what these modules exist for:
 *
 * - **every command states one agent** - the eight bodies carry the agent id and
 *   nothing a caller did not state;
 * - **a refusal is not an empty answer** - a disabled store's kept facts and a
 *   refused read stay distinct;
 * - **a push that was rejected is a receipt** - `push.ok: false` with
 *   `success: true` is a readable attempt, not a failed request;
 * - **a malformed remote URL sends nothing** - the local rule runs before the
 *   sender, so a cancelled or mistyped confirmation leaves no state behind;
 * - **the preview only reads** - opening the reset confirmation and cancelling
 *   calls no sync, no copy and no reset, so nothing can be created either;
 * - **the backup precedes the reset** - a recorded call order proves the copy and
 *   its read-back happen before the engine is asked to replace the tree;
 * - **a moved target refuses the reset** - facts that disagree with the
 *   confirmation stop everything before a copy is made;
 * - **a failed backup keeps the store** - a copy or read-back failure stops
 *   before the reset and reports that no reset was sent;
 * - **a failed reset keeps the recoverable path** - the copy that exists is
 *   named in the failed answer.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  memoryBackupAgentSlug,
  memoryBackupDirectoryOf,
  planMemoryReset,
  resetMemoryWithBackup,
} from "./memory-backup.js";
import type {
  MemoryBackupPlan,
  MemoryBackupSettled,
  MemoryBackupStore,
  MemoryResetDeps,
  MemoryResetPlan,
} from "./memory-backup.js";
import { createMemoryLifecycleActions, readMemoryRemoteUrl } from "./memory-lifecycle.js";
import type { MemoryLifecycleActions } from "./memory-lifecycle.js";
import type { MemoryPorts } from "./memory.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

const AGENT = "agent-a";
const DIRECTORY = "C:/home/agents/agent-a/memory";
const BACKUP_ROOT = "C:/home/backups";

/** One successful command result carrying `data`. */
function answered(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** One success payload. */
function responseOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, ...overrides };
}

/** One refused payload. */
function refusalOf(error: string): Record<string, unknown> {
  return { success: false, error };
}

/** A port whose sender answers one payload and records every request. */
function portOf(answer: unknown): { ports: MemoryPorts; calls: CommandRequest[] } {
  const calls: CommandRequest[] = [];
  return {
    calls,
    ports: {
      send: async (request) => {
        calls.push(request);
        return answered(answer);
      },
    },
  };
}

/** The protocol's wire id for a capability, read from the frozen table. */
async function wireOf(capability: string): Promise<string> {
  const { wireIdOf } = await import("./capability-names.js");
  return wireIdOf(capability as never);
}

/**
 * The committed contract artifacts the wire expectations are read from.
 *
 * The suite must not spell a wire id: `client/` writes capability names, and the
 * wire vocabulary belongs to the contract and to `capability-names`. Reading the
 * expectations from the same artifacts the table was generated from keeps the
 * test proving the mapping without becoming a second copy of it.
 */
const CAPABILITIES_URL = new URL(
  "../../../../protocol/src/contract/capabilities.json",
  import.meta.url,
);
const SNAPSHOT_URL = new URL("../../../../protocol/src/contract/snapshot.json", import.meta.url);

/** One parsed contract artifact, narrowed by the readers below rather than trusted. */
function readJson(url: URL): unknown {
  return JSON.parse(readFileSync(url, "utf8")) as unknown;
}

/** The `wire` each authored capability row records, keyed by capability name. */
function readContractWires(): ReadonlyMap<string, string> {
  const root = readJson(CAPABILITIES_URL) as { readonly capabilities?: unknown };
  const rows = root.capabilities;

  if (!Array.isArray(rows)) throw new Error("capabilities.json: capabilities must be an array");

  return new Map(
    (rows as readonly Record<string, unknown>[]).map((row) => [
      String(row["name"]),
      String(row["wire"]),
    ]),
  );
}

/** Every command wire the engine snapshot records. */
function readSnapshotCommandWires(): ReadonlySet<string> {
  const root = readJson(SNAPSHOT_URL) as { readonly commands?: unknown };
  const rows = root.commands;

  if (!Array.isArray(rows)) throw new Error("snapshot.json: commands must be an array");

  return new Set((rows as readonly Record<string, unknown>[]).map((row) => String(row["wire"])));
}

const CONTRACT_WIRES = readContractWires();
const SNAPSHOT_COMMANDS = readSnapshotCommandWires();

/** The capabilities whose wire id this suite pins, by their protocol name. */
const WIRE_CHECKED_CAPABILITIES: readonly string[] = [
  "memory.enable",
  "memory.disable",
  "memory.sync",
  "memory.reset",
  "memory.remoteSet",
];

/* ------------------------------------------------------------------------- */
/* Requests                                                                  */
/* ------------------------------------------------------------------------- */

describe("createMemoryLifecycleActions requests", () => {
  it("sends each agent-scoped command with the agent id the caller stated", async () => {
    const { ports, calls } = portOf(responseOf({}));
    const actions = createMemoryLifecycleActions(ports);

    await actions.enable({ agentId: AGENT });
    await actions.disable({ agentId: AGENT });
    await actions.sync({ agentId: AGENT });
    await actions.reset({ agentId: AGENT });
    await actions.remoteStatus({ agentId: AGENT });
    await actions.remoteUnset({ agentId: AGENT });
    await actions.remotePush({ agentId: AGENT });

    expect(calls.map((call) => call.capability)).toEqual([
      "memory.enable",
      "memory.disable",
      "memory.sync",
      "memory.reset",
      "memory.remoteStatus",
      "memory.remoteUnset",
      "memory.remotePush",
    ]);
    for (const call of calls) expect(call.body).toEqual({ agent_id: AGENT });
  });

  it("names the wire the capability table records for each capability", async () => {
    for (const capability of WIRE_CHECKED_CAPABILITIES) {
      const recorded = CONTRACT_WIRES.get(capability);

      // A capability with no authored row is a contract gap, not a passing test.
      expect(recorded, `capabilities.json has a row for ${capability}`).toBeTypeOf("string");
      expect(await wireOf(capability), `wire for ${capability}`).toBe(recorded);
    }
  });

  it("maps onto wires the engine snapshot records as commands", async () => {
    for (const capability of WIRE_CHECKED_CAPABILITIES) {
      const wire = await wireOf(capability);

      expect(
        SNAPSHOT_COMMANDS.has(wire),
        `snapshot.json records the command for ${capability}`,
      ).toBe(true);
    }
  });

  it("refuses an empty agent id before the sender is called", async () => {
    const send = vi.fn();
    const actions = createMemoryLifecycleActions({ send });

    const settled = await actions.enable({ agentId: "  " });

    expect(settled).toMatchObject({ ok: false, failure: { code: "invalid-request" } });
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a remote set with the trimmed URL and nothing else", async () => {
    const { ports, calls } = portOf(responseOf({ url: "https://example.test/memory.git" }));
    const actions = createMemoryLifecycleActions(ports);

    const settled = await actions.remoteSet({
      agentId: AGENT,
      url: "  https://example.test/memory.git  ",
    });

    expect(settled.ok && settled.value.url).toBe("https://example.test/memory.git");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({
      agent_id: AGENT,
      url: "https://example.test/memory.git",
    });
  });

  it.each([
    ["", "required"],
    ["   ", "required"],
    ["line one\nline two", "single line"],
    [`https://example.test/${"x".repeat(2048)}`, "2048"],
  ])("refuses the remote URL %j before the sender is called", async (url, expected) => {
    const send = vi.fn();
    const actions = createMemoryLifecycleActions({ send });

    const settled = await actions.remoteSet({ agentId: AGENT, url });

    expect(settled.ok).toBe(false);
    expect(!settled.ok && settled.failure.code).toBe("invalid-request");
    expect(!settled.ok && settled.failure.message).toContain(expected);
    expect(send).not.toHaveBeenCalled();
  });

  it("reads a remote URL by one rule", () => {
    expect(readMemoryRemoteUrl("https://example.test/x.git")).toEqual({
      ok: true,
      body: "https://example.test/x.git",
    });
    expect(readMemoryRemoteUrl(42)).toMatchObject({ ok: false });
  });
});

/* ------------------------------------------------------------------------- */
/* Answers                                                                   */
/* ------------------------------------------------------------------------- */

describe("createMemoryLifecycleActions answers", () => {
  it("keeps what a disable reported was kept, and what stops running", async () => {
    const { ports } = portOf(
      responseOf({
        memory_directory: DIRECTORY,
        files_kept: 12,
        git_history_kept: true,
        commits_kept: 9,
        unavailable: [
          { feature: "reflection", reason: "reflection writes through MemFS" },
          { feature: "memory_sync", reason: "sync needs the repository" },
        ],
      }),
    );

    const settled = await createMemoryLifecycleActions(ports).disable({ agentId: AGENT });

    expect(settled.ok && settled.value).toEqual({
      memoryDirectory: DIRECTORY,
      filesKept: 12,
      gitHistoryKept: true,
      commitsKept: 9,
      unavailable: [
        { feature: "reflection", reason: "reflection writes through MemFS" },
        { feature: "memory_sync", reason: "sync needs the repository" },
      ],
    });
  });

  it("does not invent a commit count when the engine reported none", async () => {
    const { ports } = portOf(
      responseOf({
        memory_directory: DIRECTORY,
        files_kept: 0,
        git_history_kept: false,
        commits_kept: null,
        unavailable: [],
      }),
    );

    const settled = await createMemoryLifecycleActions(ports).disable({ agentId: AGENT });

    expect(settled.ok && settled.value.commitsKept).toBeNull();
    expect(settled.ok && settled.value.filesKept).toBe(0);
  });

  it("keeps a refusal's own sentence instead of an empty reading", async () => {
    const { ports } = portOf(refusalOf("memfs is not enabled for this agent"));

    const settled = await createMemoryLifecycleActions(ports).disable({ agentId: AGENT });

    expect(settled).toMatchObject({
      ok: false,
      failure: { code: "permission-denied", message: "memfs is not enabled for this agent" },
    });
  });

  it("reads a sync position, findings included", async () => {
    const { ports } = portOf(
      responseOf({
        memory_directory: DIRECTORY,
        repo_present: true,
        initialized: false,
        head: "abc1234",
        branch: "main",
        dirty_files: 4,
        commits: 0,
        problems: ["no commits yet"],
      }),
    );

    const settled = await createMemoryLifecycleActions(ports).sync({ agentId: AGENT });

    expect(settled.ok && settled.value).toMatchObject({
      memoryDirectory: DIRECTORY,
      repoPresent: true,
      initialized: false,
      head: "abc1234",
      branch: "main",
      dirtyFiles: 4,
      commits: 0,
      problems: ["no commits yet"],
    });
  });

  it("reads a reset's repository and verified backup path", async () => {
    const { ports } = portOf(
      responseOf({
        memory_directory: DIRECTORY,
        backup_path: "C:/home/backups/agent-a/20261205T214456000Z",
        backed_up: true,
        files_removed: 5,
        initialized: true,
      }),
    );

    const settled = await createMemoryLifecycleActions(ports).reset({ agentId: AGENT });

    expect(settled.ok && settled.value).toEqual({
      memoryDirectory: DIRECTORY,
      backupPath: "C:/home/backups/agent-a/20261205T214456000Z",
      backedUp: true,
      filesRemoved: 5,
      initialized: true,
    });
  });

  it("reads the remote status instead of caching the last write", async () => {
    const { ports } = portOf(
      responseOf({
        configured: true,
        url: "https://user:***@example.test/memory.git",
        push_log: "abc1234 pushed",
        repo_present: true,
      }),
    );

    const settled = await createMemoryLifecycleActions(ports).remoteStatus({ agentId: AGENT });

    expect(settled.ok && settled.value).toEqual({
      configured: true,
      url: "https://user:***@example.test/memory.git",
      pushLog: "abc1234 pushed",
      repoPresent: true,
    });
  });

  it("answers a push that ran and was rejected as a receipt, not a failure", async () => {
    const { ports } = portOf(
      responseOf({
        push: {
          ok: false,
          branch: "main",
          url: "https://example.test/memory.git",
          output: "fatal: could not read from remote repository",
        },
      }),
    );

    const settled = await createMemoryLifecycleActions(ports).remotePush({ agentId: AGENT });

    expect(settled.ok).toBe(true);
    expect(settled.ok && settled.value).toEqual({
      ok: false,
      branch: "main",
      url: "https://example.test/memory.git",
      output: "fatal: could not read from remote repository",
    });
  });

  it("answers a remote unset that cleared nothing as a fact, not an error", async () => {
    const { ports } = portOf(responseOf({ cleared: false, previous_url: null }));

    const settled = await createMemoryLifecycleActions(ports).remoteUnset({ agentId: AGENT });

    expect(settled.ok && settled.value).toEqual({ cleared: false, previousUrl: null });
  });

  it("refuses an answer whose kept facts cannot be read", async () => {
    const { ports } = portOf(responseOf({ memory_directory: DIRECTORY, files_kept: "many" }));

    const settled = await createMemoryLifecycleActions(ports).disable({ agentId: AGENT });

    expect(settled).toMatchObject({ ok: false, failure: { code: "unreadable-answer" } });
  });
});

/* ------------------------------------------------------------------------- */
/* Preview, backup and reset                                                 */
/* ------------------------------------------------------------------------- */

/** A store that records every call and answers from the test's own rules. */
function storeOf(options: {
  readonly order: string[];
  readonly copy?: (plan: MemoryBackupPlan) => Promise<MemoryBackupSettled<unknown>>;
  readonly verify?: (plan: MemoryBackupPlan) => Promise<MemoryBackupSettled<unknown>>;
}): MemoryBackupStore {
  return {
    async copy(plan) {
      options.order.push("copy");
      if (options.copy !== undefined) {
        const answer = await options.copy(plan);
        return answer as MemoryBackupSettled<never>;
      }
      return { ok: true, value: { filesCopied: 3, gitCopied: true } };
    },
    async verify(plan) {
      options.order.push("verify");
      if (options.verify !== undefined) {
        const answer = await options.verify(plan);
        return answer as MemoryBackupSettled<never>;
      }
      return { ok: true, value: { readable: true, filesRead: 3, problem: null } };
    },
  };
}

/** The reading a sync answers in the orchestration tests. */
const SYNC_READING = {
  memoryDirectory: DIRECTORY,
  repoPresent: true,
  initialized: false,
  head: "abc1234",
  branch: "main",
  dirtyFiles: 2,
  commits: 7,
  problems: [],
};

/** A deps object over one recorded call order. */
function depsOf(options: {
  readonly order: string[];
  readonly repoPresent?: boolean;
  readonly sync?: () => Promise<unknown>;
  readonly reset?: () => Promise<unknown>;
  readonly copy?: (plan: MemoryBackupPlan) => Promise<MemoryBackupSettled<unknown>>;
  readonly verify?: (plan: MemoryBackupPlan) => Promise<MemoryBackupSettled<unknown>>;
  readonly list?: () => Promise<unknown>;
  readonly remoteStatus?: () => Promise<unknown>;
}): MemoryResetDeps {
  const repoPresent = options.repoPresent ?? true;
  const reads = {
    async list() {
      options.order.push("list");
      return (
        options.list ??
        (async () => ({
          ok: true,
          value: {
            entries: [],
            total: 12,
            memfsEnabled: true,
            memfsInitialized: true,
            truncated: false,
            empty: false,
            chunks: 1,
          },
        }))
      )() as never;
    },
    async remoteStatus() {
      options.order.push("remote-status");
      return (
        options.remoteStatus ??
        (async () => ({
          ok: true,
          value: { configured: false, url: null, pushLog: "", repoPresent },
        }))
      )() as never;
    },
  };
  const actions = {
    async sync() {
      options.order.push("sync");
      return (
        options.sync ??
        (async () => ({
          ok: true,
          value: { ...SYNC_READING, repoPresent },
        }))
      )() as never;
    },
    async reset() {
      options.order.push("reset");
      return (
        options.reset ??
        (async () => ({
          ok: true,
          value: {
            memoryDirectory: DIRECTORY,
            backupPath: "C:/engine-backups/1",
            backedUp: true,
            filesRemoved: 3,
            initialized: true,
          },
        }))
      )() as never;
    },
  };
  return {
    reads,
    actions,
    store: storeOf({
      order: options.order,
      ...(options.copy === undefined ? {} : { copy: options.copy }),
      ...(options.verify === undefined ? {} : { verify: options.verify }),
    }),
    backupRoot: BACKUP_ROOT,
    now: () => NOW,
  };
}

const NOW = new Date("2026-12-05T21:44:56.123Z");

/** The plan the confirmation is decided from. */
const PLAN: MemoryResetPlan = {
  agentId: AGENT,
  repoPresent: true,
  files: 12,
  storeEnabled: true,
  backupRoot: BACKUP_ROOT,
};

describe("planMemoryReset", () => {
  it("states the agent, the impact and the backup root from reads only", async () => {
    const order: string[] = [];
    const settled = await planMemoryReset(depsOf({ order }), { agentId: AGENT });

    expect(settled.ok && settled.value).toEqual(PLAN);
    // The preview is two reads; nothing that could create a directory or a
    // repository is sent.
    expect(order).toEqual(["list", "remote-status"]);
    expect(order).not.toContain("sync");
    expect(order).not.toContain("reset");
    expect(order).not.toContain("copy");
  });

  it("creates nothing when the reader cancels after the preview", async () => {
    const order: string[] = [];
    const copy = vi.fn();
    const deps = depsOf({ order, copy });
    const reset = vi.spyOn(deps.actions, "reset");
    const sync = vi.spyOn(deps.actions, "sync");

    const settled = await planMemoryReset(deps, { agentId: AGENT });
    // Cancelling is the page's own act: no request follows the preview.
    expect(settled.ok).toBe(true);
    expect(sync).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    // The only traffic is the two state reads, so neither the memory directory
    // nor its `.git` can have been created by the preview.
    expect(order).toEqual(["list", "remote-status"]);
  });

  it("answers a preview whose reads failed without stating a plan", async () => {
    const order: string[] = [];
    const settled = await planMemoryReset(
      depsOf({
        order,
        list: async () => ({ ok: false, failure: { code: "transport-failed", message: "gone" } }),
      }),
      { agentId: AGENT },
    );

    expect(settled).toMatchObject({ ok: false, failure: { code: "transport-failed" } });
    expect(order).toEqual(["list"]);
  });

  it("does not state a repository state it could not read", async () => {
    const order: string[] = [];
    const settled = await planMemoryReset(
      depsOf({
        order,
        remoteStatus: async () => ({
          ok: false,
          failure: { code: "refused", message: "no memory repository" },
        }),
      }),
      { agentId: AGENT },
    );

    expect(settled).toMatchObject({ ok: false, failure: { code: "refused" } });
    expect(order).toEqual(["list", "remote-status"]);
  });
});

describe("resetMemoryWithBackup", () => {
  it("re-reads the target, copies, reads the copy back, then resets", async () => {
    const order: string[] = [];
    const outcome = await resetMemoryWithBackup(depsOf({ order }), {
      agentId: AGENT,
      expected: PLAN,
    });

    expect(order).toEqual(["remote-status", "sync", "copy", "verify", "reset"]);
    expect(outcome).toMatchObject({
      ok: true,
      backupPath: "C:/home/backups/agent-a/20261205T214456123",
      filesCopied: 3,
      engineBackupPath: "C:/engine-backups/1",
      memoryDirectory: DIRECTORY,
    });
  });

  it("names a deterministic backup directory for the same inputs", () => {
    const first = memoryBackupDirectoryOf({ root: BACKUP_ROOT, agentId: AGENT, now: NOW });
    const second = memoryBackupDirectoryOf({ root: `${BACKUP_ROOT}/`, agentId: AGENT, now: NOW });

    expect(first).toBe(second);
    expect(first).toBe("C:/home/backups/agent-a/20261205T214456123");
    expect(memoryBackupDirectoryOf({ root: BACKUP_ROOT, agentId: "agent-b", now: NOW })).not.toBe(
      first,
    );
    expect(
      memoryBackupDirectoryOf({
        root: BACKUP_ROOT,
        agentId: AGENT,
        now: new Date("2026-12-05T21:44:57.123Z"),
      }),
    ).not.toBe(first);
  });

  it("keeps one folder per agent and never lets the id escape the root", () => {
    // A separator becomes `_`, so the result is always one segment.
    expect(memoryBackupAgentSlug("../../etc")).toBe("_.._etc");
    expect(memoryBackupAgentSlug("agent/a")).toBe("agent_a");
    expect(memoryBackupAgentSlug("..")).toBe("agent");
    expect(memoryBackupAgentSlug("")).toBe("agent");
  });

  it("refuses a reset whose store changed after the confirmation", async () => {
    const order: string[] = [];
    const outcome = await resetMemoryWithBackup(
      depsOf({
        order,
        remoteStatus: async () => ({
          ok: true,
          value: { configured: false, url: null, pushLog: "", repoPresent: false },
        }),
      }),
      { agentId: AGENT, expected: PLAN },
    );

    // The preview said a repository existed; it is gone now. Nothing is copied
    // and nothing is reset.
    expect(order).toEqual(["remote-status"]);
    expect(outcome).toMatchObject({
      ok: false,
      failure: { code: "target-changed" },
      backupPath: null,
      resetSent: false,
    });
  });

  it("refuses a confirmation made for another agent", async () => {
    const order: string[] = [];
    const outcome = await resetMemoryWithBackup(depsOf({ order }), {
      agentId: "agent-b",
      expected: PLAN,
    });

    expect(order).toEqual([]);
    expect(outcome).toMatchObject({ ok: false, failure: { code: "target-changed" } });
  });

  it("does not reset when the copy failed, and reports what it kept", async () => {
    const order: string[] = [];
    const outcome = await resetMemoryWithBackup(
      depsOf({
        order,
        copy: async () => ({ ok: false, problem: "EACCES: permission denied" }),
      }),
      { agentId: AGENT, expected: PLAN },
    );

    expect(order).toEqual(["remote-status", "sync", "copy"]);
    expect(order).not.toContain("reset");
    expect(outcome).toMatchObject({
      ok: false,
      failure: { code: "backup-failed", message: "EACCES: permission denied" },
      backupPath: "C:/home/backups/agent-a/20261205T214456123",
      memoryDirectory: DIRECTORY,
      resetSent: false,
    });
  });

  it("does not reset when the copy exists but cannot be read back", async () => {
    const order: string[] = [];
    const outcome = await resetMemoryWithBackup(
      depsOf({
        order,
        verify: async () => ({
          ok: true,
          value: { readable: false, filesRead: 0, problem: "the copy has no readable files" },
        }),
      }),
      { agentId: AGENT, expected: PLAN },
    );

    expect(order).toEqual(["remote-status", "sync", "copy", "verify"]);
    expect(outcome).toMatchObject({
      ok: false,
      failure: { code: "backup-unreadable", message: "the copy has no readable files" },
      backupPath: "C:/home/backups/agent-a/20261205T214456123",
      // The mutation check: the destructive call was not made, and the answer
      // says so rather than reporting a reset that never happened.
      resetSent: false,
    });
  });

  it("keeps the recoverable copy's path when the engine's reset failed", async () => {
    const order: string[] = [];
    const outcome = await resetMemoryWithBackup(
      depsOf({
        order,
        reset: async () => ({
          ok: false,
          failure: { code: "refused", message: "reset failed: could not rename" },
        }),
      }),
      { agentId: AGENT, expected: PLAN },
    );

    expect(order).toEqual(["remote-status", "sync", "copy", "verify", "reset"]);
    expect(outcome).toMatchObject({
      ok: false,
      failure: { code: "refused", message: "reset failed: could not rename" },
      backupPath: "C:/home/backups/agent-a/20261205T214456123",
      memoryDirectory: DIRECTORY,
      resetSent: true,
    });
  });

  it("does not sync or copy a store the confirmation said has no repository", async () => {
    const order: string[] = [];
    const copy = vi.fn();
    const outcome = await resetMemoryWithBackup(depsOf({ order, repoPresent: false, copy }), {
      agentId: AGENT,
      expected: { ...PLAN, repoPresent: false, files: 0 },
    });

    expect(order).toEqual(["remote-status", "reset"]);
    expect(copy).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ ok: true, backupPath: null, filesCopied: 0 });
  });

  it("stops when the sync could not report the position", async () => {
    const order: string[] = [];
    const outcome = await resetMemoryWithBackup(
      depsOf({
        order,
        sync: async () => ({
          ok: false,
          failure: { code: "permission-denied", message: "EACCES" },
        }),
      }),
      { agentId: AGENT, expected: PLAN },
    );

    expect(order).toEqual(["remote-status", "sync"]);
    expect(outcome).toMatchObject({
      ok: false,
      failure: { code: "permission-denied" },
      backupPath: null,
      resetSent: false,
    });
  });
});
