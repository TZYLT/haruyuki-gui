/**
 * The claim's filesystem layer.
 *
 * These cases pin the paths every other module builds on, and the read/delete
 * behaviour the claim protocol relies on: a missing or unreadable record is
 * reported as "unknown", never as a fabricated holder, and deleting a claim
 * tolerates the files it no longer has.
 */

import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  delay,
  errorCode,
  GUARD_DIR_SUFFIX,
  HEARTBEAT_FILE_NAME,
  HOME_LOCK_DIR_NAME,
  guardDirectory,
  isAlreadyExists,
  lockDirectory,
  readHolder,
  removeClaimFiles,
  statOrNull,
} from "./home-lock-files";
import { HOLDER_FILE_NAME, HOLDER_TEMP_FILE_NAME } from "./home-lock-holder";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** @returns a temp directory this file cleans up */
async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "haruyuki-lock-files-"));
  roots.push(root);
  return root;
}

/** @param home the home whose claim is written @returns the claim directory */
async function makeClaim(home: string): Promise<string> {
  const directory = lockDirectory(home);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, HOLDER_FILE_NAME),
    JSON.stringify({ nonce: "n1", pid: 12, startedAt: 34 }),
    "utf8",
  );
  await writeFile(path.join(directory, HEARTBEAT_FILE_NAME), "", "utf8");
  return directory;
}

describe("claim paths", () => {
  it("places the claim and the reclaim guard inside the home", () => {
    const home = path.join("homes", "one");

    expect(lockDirectory(home)).toBe(path.join(home, HOME_LOCK_DIR_NAME));
    expect(guardDirectory(home)).toBe(`${lockDirectory(home)}${GUARD_DIR_SUFFIX}`);
    expect(HOME_LOCK_DIR_NAME.startsWith(".")).toBe(true);
  });
});

describe("readHolder", () => {
  it("answers null when the claim has no record", async () => {
    const home = path.join(await makeRoot(), "home");
    await mkdir(lockDirectory(home), { recursive: true });

    expect(await readHolder(lockDirectory(home))).toBeNull();
  });

  it("parses the record the owner wrote", async () => {
    const home = path.join(await makeRoot(), "home");
    const directory = await makeClaim(home);

    expect(await readHolder(directory)).toMatchObject({ nonce: "n1", pid: 12, startedAt: 34 });
  });

  it("answers null for a record that is not usable", async () => {
    const home = path.join(await makeRoot(), "home");
    const directory = await makeClaim(home);
    await writeFile(path.join(directory, HOLDER_FILE_NAME), "{not json", "utf8");

    expect(await readHolder(directory)).toBeNull();
  });
});

describe("removeClaimFiles", () => {
  it("removes the record, a leftover temporary and the heartbeat, then the directory", async () => {
    const home = path.join(await makeRoot(), "home");
    const directory = await makeClaim(home);
    const temporary = path.join(directory, HOLDER_TEMP_FILE_NAME);
    await writeFile(temporary, "half-written", "utf8");

    await removeClaimFiles(home);

    expect(await statOrNull(directory)).toBeNull();
  });

  it("tolerates a claim whose files are already gone", async () => {
    const root = await makeRoot();
    const home = path.join(root, "home");
    await mkdir(home, { recursive: true });

    await expect(removeClaimFiles(home)).resolves.toBeUndefined();
    expect(await readdir(home)).toEqual([]);
  });
});

describe("statOrNull", () => {
  it("reports an existing target's mtime and null for a missing one", async () => {
    const root = await makeRoot();
    const existing = path.join(root, "existing");
    await writeFile(existing, "", "utf8");
    const when = new Date("2026-01-02T03:04:05.000Z");
    await utimes(existing, when, when);

    const found = await statOrNull(existing);

    expect(found?.mtimeMs).toBeCloseTo(when.getTime(), -1);
    expect(await statOrNull(path.join(root, "missing"))).toBeNull();
  });
});

describe("error helpers", () => {
  it("recognises EEXIST without swallowing other failures", () => {
    const exists = Object.assign(new Error("exists"), { code: "EEXIST" });

    expect(isAlreadyExists(exists)).toBe(true);
    expect(isAlreadyExists(Object.assign(new Error("gone"), { code: "ENOENT" }))).toBe(false);
    expect(isAlreadyExists(new Error("no code"))).toBe(false);
    expect(errorCode(exists)).toBe("EEXIST");
    expect(errorCode({})).toBeUndefined();
    expect(errorCode(null)).toBeUndefined();
  });
});

describe("delay", () => {
  it("resolves after the requested pause", async () => {
    const started = Date.now();
    await delay(20);

    expect(Date.now() - started).toBeGreaterThanOrEqual(10);
  });
});
