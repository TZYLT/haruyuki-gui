/**
 * The editor's real-filesystem store for the pre-reset memory backup.
 *
 * This is the one test in the domain that touches a disk: it copies a synthetic
 * tree into a temporary directory, so the code the running shell executes is the
 * code under test rather than a fake of it. Permission-denied cases are not
 * exercised here — a test cannot reliably deny its own account writes on every
 * machine — so the ACL behaviour stays on the unverified list.
 */

import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { memoryBackupDirectoryOf } from "@haruyuki/core";

import {
  MEMORY_BACKUP_DIR,
  createMemoryResetBackupHost,
  createVscodeMemoryBackupStore,
  memoryBackupRootOf,
} from "../memory-backup-store.js";

/** The temporary roots one test created, removed afterwards. */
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
  await mkdir(join(memory, "notes"), { recursive: true });
  await writeFile(join(memory, "notes", "today.md"), "# Today\n", "utf8");
  await writeFile(join(memory, "index.md"), "- index\n", "utf8");
  await writeFile(join(memory, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
  return memory;
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("memoryBackupRootOf", () => {
  it("puts the backup root under the extension's own storage directory", () => {
    const storageRoot = join("C:", "Users", "ada", "AppData", "Code", "globalStorage", "haruyuki");

    expect(memoryBackupRootOf(storageRoot)).toBe(join(storageRoot, MEMORY_BACKUP_DIR));
    expect(MEMORY_BACKUP_DIR).toBe("memory-backups");
  });
});

describe("createMemoryResetBackupHost", () => {
  it("composes the root, the store and the clock", () => {
    const clock = new Date("2026-12-05T21:44:56.123Z");
    const host = createMemoryResetBackupHost(join("storage"), () => clock);

    expect(host.root).toBe(join("storage", MEMORY_BACKUP_DIR));
    expect(host.now()).toBe(clock);
    expect(typeof host.store.copy).toBe("function");
    expect(typeof host.store.verify).toBe("function");
  });
});

describe("createVscodeMemoryBackupStore", () => {
  it("copies the tree with its git metadata and reads the copy back", async () => {
    const root = await temporary("hz-vscode-memory-backup-");
    const source = await seedMemoryTree(root);
    const target = memoryBackupDirectoryOf({
      root: join(root, "backups"),
      agentId: "agent-a",
      now: new Date("2026-12-05T21:44:56.123Z"),
    });

    const store = createVscodeMemoryBackupStore();
    const copied = await store.copy({ source, target });

    expect(copied.ok && copied.value).toEqual({ filesCopied: 2, gitCopied: true });
    expect(await readFile(join(target, "notes", "today.md"), "utf8")).toBe("# Today\n");
    // The history is part of what a reset could otherwise lose.
    expect(await readFile(join(target, ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/main\n");

    const verified = await store.verify({ source, target });

    expect(verified).toEqual({
      ok: true,
      value: { readable: true, filesRead: 2, problem: null },
    });
  });

  it("leaves the source tree exactly as it was", async () => {
    const root = await temporary("hz-vscode-memory-backup-");
    const source = await seedMemoryTree(root);
    const target = memoryBackupDirectoryOf({
      root: join(root, "backups"),
      agentId: "agent-a",
      now: new Date("2026-12-05T21:44:56.123Z"),
    });

    const store = createVscodeMemoryBackupStore();
    await store.copy({ source, target });
    await store.verify({ source, target });

    const entries = await readdir(source, { recursive: true });

    expect(entries).toContain(join("notes", "today.md"));
    expect(entries).toContain(join(".git", "HEAD"));
  });

  it("refuses to overwrite a backup that already exists", async () => {
    const root = await temporary("hz-vscode-memory-backup-");
    const source = await seedMemoryTree(root);
    const target = memoryBackupDirectoryOf({
      root: join(root, "backups"),
      agentId: "agent-a",
      now: new Date("2026-12-05T21:44:56.123Z"),
    });

    const store = createVscodeMemoryBackupStore();
    await store.copy({ source, target });

    const again = await store.copy({ source, target });

    // The first reader's recoverable tree stays exactly as it was.
    expect(again.ok).toBe(false);
    expect(await readFile(join(target, "notes", "today.md"), "utf8")).toBe("# Today\n");
  });

  it("says a copy cannot be read when its target is not there", async () => {
    const root = await temporary("hz-vscode-memory-backup-");
    const source = await seedMemoryTree(root);
    const target = join(root, "absent", "agent-a", "20260101T000000000");

    const verified = await createVscodeMemoryBackupStore().verify({ source, target });

    expect(verified.ok).toBe(true);
    expect(verified.ok && verified.value.readable).toBe(false);
    expect(verified.ok && verified.value.problem).not.toBeNull();
  });
});
