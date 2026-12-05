/**
 * The VS Code host's store-lifecycle direction.
 *
 * The host is driven with a fake panel channel and a fake command sender, so no
 * window, engine or file is involved. The cases pin:
 *
 * - **a panel with no confirmed conversation is told so** and nothing is sent;
 * - **the binding's agent is what a command names** - the request has no agent
 *   field, and a message that tried to add one changes nothing;
 * - **the fixed verbs are always owned, the reset pair only with a backup host** -
 *   without one a reset is refused before anything is sent;
 * - **a reset preview sends two reads and no write** - opening the confirmation
 *   cannot create the store it is about;
 * - **a confirmed reset copies and reads the copy back before the reset** - and a
 *   copy or verification failure resets nothing;
 * - **a store that moved after the confirmation is refused** as target-changed;
 * - **the answer is stamped with the scope** and carries the facts the shared
 *   action reported.
 *
 * The reset cases that prove the backup's path is real use a temporary directory
 * and the real filesystem store, so the code the running shell executes is the
 * code under test. The failure cases inject a store that answers `ok: false`, so
 * the ordering they pin does not depend on one machine's disk.
 */

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommandRequest, CommandResult, MemorySend } from "@haruyuki/core";
import { memoryBackupDirectoryOf } from "@haruyuki/core";

import {
  MEMORY_LIFECYCLE_MESSAGE_KIND,
  MEMORY_PANEL_LIFECYCLE_ACTIONS,
  MEMORY_PANEL_RESET_ACTIONS,
  answerMemoryLifecycleRequest,
  readMemoryLifecycleRequest,
  runMemoryLifecycleRequest,
} from "../memory-lifecycle-link.js";
import type { MemoryLifecycleLinkDeps } from "../memory-lifecycle-link.js";
import type { MemoryResetBackupHost } from "../memory-backup-store.js";
import { createVscodeMemoryBackupStore } from "../memory-backup-store.js";
import type { TrustedBinding } from "../command-path.js";

/** The pair the host vouches for in these tests. */
const BINDING: TrustedBinding = { agentId: "agent-a", conversationId: "conv-1" };

/** One successful command answer, in the memory sender's own shape. */
function answered(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** One command result the sender answers with. */
function senderOf(payloads: Record<string, unknown>): {
  readonly send: MemorySend;
  readonly calls: CommandRequest[];
} {
  const calls: CommandRequest[] = [];

  return {
    calls,
    send: async (request) => {
      calls.push(request);
      return answered(payloads[request.capability] ?? { success: true });
    },
  };
}

/** Post one request through the direction. */
async function ask(
  raw: unknown,
  options: {
    readonly binding?: TrustedBinding | null;
    readonly payloads?: Record<string, unknown>;
    readonly backup?: MemoryResetBackupHost;
    readonly store?: MemoryResetBackupHost["store"];
  } = {},
): Promise<{ readonly posted: unknown[]; readonly calls: CommandRequest[] }> {
  const posted: unknown[] = [];
  const { send, calls } = senderOf(options.payloads ?? {});

  const deps: MemoryLifecycleLinkDeps = {
    post: (message) => posted.push(message),
    binding: () => (options.binding === undefined ? BINDING : options.binding),
    sendFor: () => send,
    ...(options.backup === undefined
      ? {}
      : {
          backup:
            options.store === undefined
              ? options.backup
              : { ...options.backup, store: options.store },
        }),
    log: vi.fn(),
  };

  answerMemoryLifecycleRequest(raw, deps);

  // The answer is posted from a microtask the caller cannot await; one turn of
  // the event loop is enough, and the assertions run after it.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();

  return { posted, calls };
}

/**
 * Drive one request and wait for its answer.
 *
 * A reset touches a disk, so its answer arrives after real I/O rather than after
 * a fixed number of microtasks; this helper waits for the posted frame instead.
 */
async function drive(
  raw: unknown,
  options: {
    readonly payloads: Record<string, unknown>;
    readonly backup?: MemoryResetBackupHost;
    readonly store?: MemoryResetBackupHost["store"];
  },
): Promise<{ readonly posted: unknown[]; readonly calls: CommandRequest[] }> {
  const posted: unknown[] = [];
  const { send, calls } = senderOf(options.payloads);

  answerMemoryLifecycleRequest(raw, {
    post: (message) => posted.push(message),
    binding: () => BINDING,
    sendFor: () => send,
    ...(options.backup === undefined
      ? {}
      : {
          backup:
            options.store === undefined
              ? options.backup
              : { ...options.backup, store: options.store },
        }),
    log: vi.fn(),
  });

  await vi.waitFor(() => {
    expect(posted).toHaveLength(1);
  });

  return { posted, calls };
}

/** The plan a reset confirmation carries between the preview and the reset. */
const PLAN = {
  agentId: BINDING.agentId,
  repoPresent: true,
  files: 2,
  storeEnabled: true,
  backupRoot: "C:/storage/memory-backups",
};

/** The listing answer a preview reads: two files, the store on. */
function listAnswer(): unknown {
  return {
    success: true,
    entries: [],
    done: true,
    total: 2,
    memfs_enabled: true,
    memfs_initialized: true,
  };
}

/** The remote-status answer a preview reads: a repository exists. */
function remoteAnswer(repoPresent: boolean): unknown {
  return { success: true, configured: false, url: null, push_log: "", repo_present: repoPresent };
}

/** One sync answer naming the tree a reset copies. */
function syncAnswer(memoryDirectory: string): unknown {
  return {
    success: true,
    memory_directory: memoryDirectory,
    repo_present: true,
    initialized: false,
    head: "0123456",
    branch: "main",
    dirty_files: 0,
    commits: 1,
    problems: [],
  };
}

/** One reset answer. */
function resetAnswer(): unknown {
  return {
    success: true,
    memory_directory: null,
    backup_path: null,
    backed_up: true,
    files_removed: 2,
    initialized: true,
  };
}

/** The temporary roots one case created, removed afterwards. */
const created: string[] = [];

/** Make one temporary directory and remember it for cleanup. */
async function temporary(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  created.push(root);
  return root;
}

/** Build a memory tree: two notes and a git directory with one marker. */
async function seedMemoryTree(root: string): Promise<string> {
  const memory = join(root, "memory");
  await mkdir(join(memory, ".git"), { recursive: true });
  await writeFile(join(memory, "today.md"), "# Today\n", "utf8");
  await writeFile(join(memory, "index.md"), "- index\n", "utf8");
  await writeFile(join(memory, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
  return memory;
}

/** The clock the deterministic backup directory is derived from. */
const CLOCK = new Date("2026-12-05T21:44:56.123Z");

/** A backup host over one root, with the real store. */
function backupHostOf(root: string): MemoryResetBackupHost {
  return { root, store: createVscodeMemoryBackupStore(), now: () => CLOCK };
}

/** A store whose copy and verification answer as the case decides. */
function fakeStoreOf(answers: {
  readonly copy: Awaited<ReturnType<MemoryResetBackupHost["store"]["copy"]>>;
  readonly verify: Awaited<ReturnType<MemoryResetBackupHost["store"]["verify"]>>;
}): {
  readonly store: MemoryResetBackupHost["store"];
  readonly copy: ReturnType<typeof vi.fn>;
  readonly verify: ReturnType<typeof vi.fn>;
} {
  const copy = vi.fn(async () => answers.copy);
  const verify = vi.fn(async () => answers.verify);

  return { store: { copy, verify }, copy, verify };
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** One lifecycle message. */
function message(action: string, overrides: Record<string, unknown> = {}): unknown {
  return { kind: MEMORY_LIFECYCLE_MESSAGE_KIND, requestId: "r-1", action, ...overrides };
}

describe("readMemoryLifecycleRequest", () => {
  it("accepts each mounted verb", () => {
    for (const action of MEMORY_PANEL_LIFECYCLE_ACTIONS) {
      const read = readMemoryLifecycleRequest(message(action, { url: "https://x.test/m.git" }));

      expect(read?.action).toBe(action);
      expect(read?.requestId).toBe("r-1");
    }
  });

  it("does not own a message of another kind", () => {
    expect(readMemoryLifecycleRequest({ kind: "memory.page.request", action: "list" })).toBeNull();
  });

  it("refuses a remote set without a URL", () => {
    expect(readMemoryLifecycleRequest(message("remote-set"))).toBeNull();
  });

  it("owns a reset, keeping the plan the confirmation carried", () => {
    expect(readMemoryLifecycleRequest(message("reset", { plan: PLAN }))?.plan).toEqual(PLAN);
    // A reset with no readable plan is still this direction's message; the run
    // refuses it rather than sending a reset nobody agreed to.
    expect(readMemoryLifecycleRequest(message("reset"))?.plan).toBeUndefined();
    expect(
      readMemoryLifecycleRequest(message("reset", { plan: { agentId: 7 } }))?.plan,
    ).toBeUndefined();
    expect(MEMORY_PANEL_LIFECYCLE_ACTIONS).not.toContain("reset");
    expect(MEMORY_PANEL_RESET_ACTIONS).toContain("reset");
  });
});

describe("answerMemoryLifecycleRequest", () => {
  it("tells an unbound panel so, and sends nothing", async () => {
    const { posted, calls } = await ask(message("enable"), { binding: null });

    expect(calls).toEqual([]);
    expect(posted[0]).toMatchObject({ kind: "memory.page.failed", requestId: "r-1" });
  });

  it("answers an enable with the store's directory, under the panel's scope", async () => {
    const { posted, calls } = await ask(message("enable"), {
      payloads: { "memory.enable": { success: true, memory_directory: "C:/home/agent-a/memory" } },
    });

    expect(calls.map((call) => call.capability)).toEqual(["memory.enable"]);
    // The shared action names the agent on every body; the host's sender is what
    // turns that into the wire's runtime scope, and the link's own tests pin that.
    expect(calls[0]?.body).toMatchObject({ agent_id: "agent-a" });
    expect(posted[0]).toEqual({
      kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
      requestId: "r-1",
      scope: { homeId: "", agentId: "agent-a", generation: 0 },
      action: "enable",
      outcome: { kind: "enabled", memoryDirectory: "C:/home/agent-a/memory" },
    });
  });

  it("answers a disable with what was kept and what stopped", async () => {
    const { posted } = await ask(message("disable"), {
      payloads: {
        "memory.disable": {
          success: true,
          memory_directory: "C:/home/agent-a/memory",
          files_kept: 12,
          git_history_kept: true,
          commits_kept: 9,
          unavailable: [{ feature: "reflection", reason: "needs the repository" }],
        },
      },
    });

    expect(posted[0]).toMatchObject({
      action: "disable",
      outcome: {
        kind: "disabled",
        filesKept: 12,
        gitHistoryKept: true,
        commitsKept: 9,
        unavailable: [{ feature: "reflection", reason: "needs the repository" }],
      },
    });
  });

  it("posts the engine's own sentence when the engine refuses", async () => {
    const posted: unknown[] = [];

    const { send } = senderOf({
      "memory.enable": { success: false, error: "memfs is not enabled for this agent" },
    });

    answerMemoryLifecycleRequest(message("enable"), {
      post: (value) => posted.push(value),
      binding: () => BINDING,
      sendFor: () => send,
      log: vi.fn(),
    });

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(posted[0]).toMatchObject({
      kind: "memory.page.failed",
      failure: { message: "memfs is not enabled for this agent" },
    });
  });

  it("does not answer a message this direction does not own", () => {
    const posted: unknown[] = [];

    const owned = answerMemoryLifecycleRequest(
      { kind: "memory.page.request", requestId: "x", action: "list" },
      {
        post: (value) => posted.push(value),
        binding: () => BINDING,
        sendFor: () => senderOf({}).send,
        log: vi.fn(),
      },
    );

    expect(owned).toBe(false);
    expect(posted).toEqual([]);
  });
});

describe("runMemoryLifecycleRequest", () => {
  it("sends the binding's agent and returns the settled facts", async () => {
    const { send, calls } = senderOf({
      "memory.remoteStatus": {
        success: true,
        configured: true,
        url: "https://example.test/m.git",
        push_log: "abc1234 pushed",
        repo_present: true,
      },
    });

    const answered = await runMemoryLifecycleRequest(
      {
        kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
        requestId: "r-2",
        action: "remote-status",
      },
      { post: vi.fn(), binding: () => BINDING, sendFor: () => send, log: vi.fn() },
    );

    expect(calls[0]?.body).toMatchObject({ agent_id: BINDING.agentId });
    expect(answered).toEqual({
      ok: true,
      outcome: {
        kind: "remote",
        configured: true,
        url: "https://example.test/m.git",
        pushLog: "abc1234 pushed",
        repoPresent: true,
      },
    });
  });
});

describe("a reset, once the host has a backup location", () => {
  it("answers a preview with two reads and nothing else", async () => {
    const copy = vi.fn();
    const verify = vi.fn();
    const { posted, calls } = await drive(message("plan-reset"), {
      backup: {
        root: "C:/storage/memory-backups",
        store: { copy, verify },
        now: () => CLOCK,
      },
      payloads: { "memory.list": listAnswer(), "memory.remoteStatus": remoteAnswer(true) },
    });

    // The preview is read-only on purpose: no sync, no enable and no write can
    // run before the reader agreed to the reset.
    expect(calls.map((call) => call.capability)).toEqual(["memory.list", "memory.remoteStatus"]);
    expect(copy).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();

    expect(posted[0]).toEqual({
      kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
      requestId: "r-1",
      scope: { homeId: "", agentId: BINDING.agentId, generation: 0 },
      action: "plan-reset",
      outcome: {
        kind: "reset-plan",
        plan: {
          agentId: BINDING.agentId,
          repoPresent: true,
          files: 2,
          storeEnabled: true,
          backupRoot: "C:/storage/memory-backups",
        },
      },
    });
  });

  it("refuses a reset when no backup location is mounted, and sends nothing", async () => {
    const { posted, calls } = await ask(message("reset", { plan: PLAN }));

    expect(calls).toEqual([]);
    expect(posted[0]).toMatchObject({
      kind: "memory.page.failed",
      failure: { code: "unsupported" },
    });
  });

  it("refuses a confirmed reset that carries no readable plan", async () => {
    const { posted, calls } = await ask(message("reset"), {
      backup: backupHostOf("C:/storage/memory-backups"),
    });

    expect(calls).toEqual([]);
    expect(posted[0]).toMatchObject({
      kind: "memory.page.failed",
      failure: { code: "invalid-request" },
    });
  });

  it("copies the tree before the reset and answers with the verified copy's path", async () => {
    const root = await temporary("hz-vscode-memory-backup-");
    const memory = await seedMemoryTree(root);
    const backupRoot = join(root, "backups");

    const { posted, calls } = await drive(message("reset", { plan: { ...PLAN, backupRoot } }), {
      backup: backupHostOf(backupRoot),
      payloads: {
        "memory.remoteStatus": remoteAnswer(true),
        "memory.sync": syncAnswer(memory),
        "memory.reset": resetAnswer(),
      },
    });

    // The order is the point: re-validate the store, read its position, then the
    // engine's own reset last — after the copy exists and reads back.
    expect(calls.map((call) => call.capability)).toEqual([
      "memory.remoteStatus",
      "memory.sync",
      "memory.reset",
    ]);

    const expectedPath = memoryBackupDirectoryOf({
      root: backupRoot,
      agentId: BINDING.agentId,
      now: CLOCK,
    });

    expect(posted[0]).toEqual({
      kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
      requestId: "r-1",
      scope: { homeId: "", agentId: BINDING.agentId, generation: 0 },
      action: "reset",
      outcome: {
        kind: "reset",
        memoryDirectory: memory,
        backupPath: expectedPath,
        filesRemoved: 2,
        initialized: true,
        engineBackupPath: null,
        filesCopied: 2,
      },
    });

    // The copy is a real tree the reader can open again, history included.
    expect(await readFile(join(expectedPath, "today.md"), "utf8")).toBe("# Today\n");
    expect(await readFile(join(expectedPath, ".git", "HEAD"), "utf8")).toBe(
      "ref: refs/heads/main\n",
    );
  });

  it("resets nothing when the copy cannot be written", async () => {
    const fake = fakeStoreOf({
      copy: { ok: false, problem: "disk full" },
      verify: { ok: true, value: { readable: true, filesRead: 0, problem: null } },
    });
    const root = await temporary("hz-vscode-memory-backup-");

    const { posted, calls } = await drive(message("reset", { plan: PLAN }), {
      backup: { root, store: fake.store, now: () => CLOCK },
      payloads: {
        "memory.remoteStatus": remoteAnswer(true),
        "memory.sync": syncAnswer(join(root, "memory")),
      },
    });

    // No verification and no reset: a copy that failed leaves the store alone.
    expect(calls.map((call) => call.capability)).toEqual(["memory.remoteStatus", "memory.sync"]);
    expect(fake.verify).not.toHaveBeenCalled();
    expect(posted[0]).toMatchObject({
      kind: "memory.page.failed",
      failure: { code: "backup-failed", message: "disk full" },
    });
  });

  it("resets nothing when the copy cannot be read back", async () => {
    const fake = fakeStoreOf({
      copy: { ok: true, value: { filesCopied: 2, gitCopied: true } },
      verify: {
        ok: true,
        value: { readable: false, filesRead: 0, problem: "cannot open the copy" },
      },
    });
    const root = await temporary("hz-vscode-memory-backup-");

    const { posted, calls } = await drive(message("reset", { plan: PLAN }), {
      backup: { root, store: fake.store, now: () => CLOCK },
      payloads: {
        "memory.remoteStatus": remoteAnswer(true),
        "memory.sync": syncAnswer(join(root, "memory")),
      },
    });

    expect(calls.map((call) => call.capability)).toEqual(["memory.remoteStatus", "memory.sync"]);
    expect(posted[0]).toMatchObject({
      kind: "memory.page.failed",
      failure: { code: "backup-unreadable", message: "cannot open the copy" },
    });
  });

  it("refuses a store that moved after the confirmation", async () => {
    const root = await temporary("hz-vscode-memory-backup-");

    const { posted, calls } = await drive(
      message("reset", { plan: { ...PLAN, repoPresent: false } }),
      {
        backup: backupHostOf(root),
        payloads: { "memory.remoteStatus": remoteAnswer(true) },
      },
    );

    // One read, and no sync, copy or reset: the store the reader confirmed is
    // not the store on disk, so nothing is touched.
    expect(calls.map((call) => call.capability)).toEqual(["memory.remoteStatus"]);
    expect(posted[0]).toMatchObject({
      kind: "memory.page.failed",
      failure: { code: "target-changed" },
    });
  });
});
