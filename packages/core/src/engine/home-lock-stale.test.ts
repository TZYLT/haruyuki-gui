/**
 * The staleness rule and the passive snapshot.
 *
 * A reader must never turn "I cannot read the record" into "nobody owns this",
 * and it must not mistake a slow owner for a dead one. These cases pin both
 * directions, the file-mtime precedence over the mirrored field, and the older
 * record format that names no shell or engine.
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { HEARTBEAT_FILE_NAME, lockDirectory } from "./home-lock-files";
import { HOLDER_FILE_NAME } from "./home-lock-holder";
import {
  DEFAULT_STALE_AFTER_MS,
  positive,
  readSnapshot,
  resolveClaimIdentity,
  resolveReadSettings,
} from "./home-lock-stale";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** @returns a temp directory this file cleans up */
async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "haruyuki-lock-stale-"));
  roots.push(root);
  return root;
}

/** @param record the holder to write @returns the home it describes */
async function makeClaim(record: Record<string, unknown>): Promise<string> {
  const home = path.join(await makeRoot(), "home");
  const directory = lockDirectory(home);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, HOLDER_FILE_NAME), JSON.stringify(record), "utf8");
  return home;
}

/** @returns a pid that has already exited */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });

  if (child.pid === undefined) {
    throw new Error("the helper process did not report a pid");
  }

  await once(child, "exit");
  return child.pid;
}

describe("positive", () => {
  it("keeps a usable number and falls back for anything else", () => {
    expect(positive(2_500, 1_000)).toBe(2_500);
    expect(positive(2_500.9, 1_000)).toBe(2_500);
    expect(positive(undefined, 1_000)).toBe(1_000);
    expect(positive(0, 1_000)).toBe(1_000);
    expect(positive(-5, 1_000)).toBe(1_000);
    expect(positive(Number.NaN, 1_000)).toBe(1_000);
    expect(positive(Number.POSITIVE_INFINITY, 1_000)).toBe(1_000);
  });
});

describe("resolveReadSettings", () => {
  it("uses the documented threshold and the wall clock by default", () => {
    const settings = resolveReadSettings({});

    expect(settings.staleAfterMs).toBe(DEFAULT_STALE_AFTER_MS);
    expect(settings.now()).toBeGreaterThan(0);
  });

  it("honours a caller's threshold and clock", () => {
    const settings = resolveReadSettings({ staleAfterMs: 5_000, now: () => 42 });

    expect(settings.staleAfterMs).toBe(5_000);
    expect(settings.now()).toBe(42);
  });
});

describe("resolveClaimIdentity", () => {
  it("names this process when the caller does not", () => {
    expect(resolveClaimIdentity(undefined)).toEqual({
      hostPid: process.pid,
      shell: null,
      enginePid: undefined,
    });
  });

  it("keeps a usable host, shell and engine", () => {
    expect(resolveClaimIdentity({ hostPid: 4_242, shell: "vscode", enginePid: 4_243 })).toEqual({
      hostPid: 4_242,
      shell: "vscode",
      enginePid: 4_243,
    });
  });

  it("never points a takeover at the host or at an unusable pid", () => {
    expect(resolveClaimIdentity({ hostPid: process.pid, enginePid: process.pid }).enginePid).toBe(
      undefined,
    );
    expect(resolveClaimIdentity({ enginePid: -1 }).enginePid).toBe(undefined);
    expect(resolveClaimIdentity({ hostPid: Number.NaN }).hostPid).toBe(process.pid);
    expect(resolveClaimIdentity({ shell: "something-else" as never }).shell).toBeNull();
  });
});

describe("readSnapshot", () => {
  it("answers null when the home has no claim", async () => {
    expect(await readSnapshot(path.join(await makeRoot(), "home"), resolveReadSettings({}))).toBe(
      null,
    );
  });

  it("reports a live owner with a fresh record as not stale", async () => {
    const startedAt = Date.now() - 1_000;
    const home = await makeClaim({
      nonce: "n1",
      pid: process.pid,
      hostPid: process.pid,
      startedAt,
      heartbeatAt: startedAt,
    });

    const snapshot = await readSnapshot(home, resolveReadSettings({}));

    expect(snapshot?.stale).toBe(false);
    expect(snapshot?.holder).toMatchObject({
      pid: process.pid,
      hostPid: process.pid,
      alive: true,
      stale: false,
      legacy: false,
    });
  });

  it("reports a claim whose host is gone as stale", async () => {
    const pid = await deadPid();
    const home = await makeClaim({ nonce: "n1", pid, hostPid: pid, startedAt: Date.now() });

    const snapshot = await readSnapshot(home, resolveReadSettings({}));

    expect(snapshot?.stale).toBe(true);
    expect(snapshot?.holder?.alive).toBe(false);
  });

  it("reports a live but silent owner as stale and still alive", async () => {
    const home = await makeClaim({
      nonce: "n1",
      pid: process.pid,
      hostPid: process.pid,
      startedAt: Date.now(),
      heartbeatAt: Date.now() - 10_000,
    });

    const snapshot = await readSnapshot(home, resolveReadSettings({ staleAfterMs: 1_000 }));

    expect(snapshot?.stale).toBe(true);
    expect(snapshot?.holder?.alive).toBe(true);
  });

  it("prefers the heartbeat file's mtime over the mirrored field", async () => {
    const home = await makeClaim({
      nonce: "n1",
      pid: process.pid,
      hostPid: process.pid,
      startedAt: Date.now(),
      heartbeatAt: Date.now() - 60_000,
    });
    await writeFile(path.join(lockDirectory(home), HEARTBEAT_FILE_NAME), "", "utf8");

    const snapshot = await readSnapshot(home, resolveReadSettings({}));

    expect(snapshot?.stale).toBe(false);
  });

  it("does not call a fresh claim stale while its record is still being written", async () => {
    const home = path.join(await makeRoot(), "home");
    const directory = lockDirectory(home);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, HOLDER_FILE_NAME), "{not json", "utf8");

    const snapshot = await readSnapshot(home, resolveReadSettings({}));

    expect(snapshot?.holder).toBeNull();
    expect(snapshot?.stale).toBe(false);
  });

  it("calls a claim with neither a record nor a beat stale once the grace passes", async () => {
    const home = path.join(await makeRoot(), "home");
    const directory = lockDirectory(home);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, HOLDER_FILE_NAME), "{not json", "utf8");

    const snapshot = await readSnapshot(home, {
      staleAfterMs: 1_000,
      now: () => Date.now() + 10_000,
    });

    expect(snapshot?.holder).toBeNull();
    expect(snapshot?.stale).toBe(true);
  });

  it("reads an older record that names no shell or engine", async () => {
    const startedAt = Date.now() - 1_000;
    const home = await makeClaim({ nonce: "legacy", pid: process.pid, startedAt });

    const snapshot = await readSnapshot(home, resolveReadSettings({}));

    expect(snapshot?.holder).toMatchObject({
      pid: process.pid,
      hostPid: process.pid,
      shell: null,
      legacy: true,
      stale: false,
    });
    expect(snapshot?.holder?.enginePid).toBeUndefined();
  });
});
