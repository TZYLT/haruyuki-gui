/**
 * The shared "is this engine home in use?" answer.
 *
 * Both shells classify a refused engine start with this rule, so the cases that
 * matter are the ones the old per-shell copies had to reproduce: no home named,
 * no claim yet, a claim that exists but has no readable record yet, and the name
 * being a file rather than a directory. The synchronous and asynchronous forms
 * are checked side by side because they are one rule, not two.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { acquireHomeLock } from "./home-lock";
import { HOME_LOCK_DIR_NAME } from "./home-lock-files";
import { isEngineHomeClaimed, isEngineHomeClaimedSync } from "./home-lock-presence";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** @returns a temp directory this file cleans up */
async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "haruyuki-lock-presence-"));
  roots.push(root);
  return root;
}

describe("isEngineHomeClaimed", () => {
  it("answers false when the caller names no home", async () => {
    for (const home of [undefined, null, "", "   "]) {
      expect(await isEngineHomeClaimed(home)).toBe(false);
      expect(isEngineHomeClaimedSync(home)).toBe(false);
    }
  });

  it("answers false for a home whose claim was never taken", async () => {
    const home = await makeRoot();

    expect(await isEngineHomeClaimed(home)).toBe(false);
    expect(isEngineHomeClaimedSync(home)).toBe(false);
  });

  it("answers true once the claim directory exists, before its record is written", async () => {
    const home = path.join(await makeRoot(), "home");
    await mkdir(path.join(home, HOME_LOCK_DIR_NAME), { recursive: true });

    // A directory with no holder yet is still a claim somebody just took: a
    // shell must not invite a second engine in while the record is being written.
    expect(await isEngineHomeClaimed(home)).toBe(true);
    expect(isEngineHomeClaimedSync(home)).toBe(true);
  });

  it("answers false when the claim's name is a file, not a directory", async () => {
    const home = path.join(await makeRoot(), "home");
    await mkdir(home, { recursive: true });
    await writeFile(path.join(home, HOME_LOCK_DIR_NAME), "", "utf8");

    expect(await isEngineHomeClaimed(home)).toBe(false);
    expect(isEngineHomeClaimedSync(home)).toBe(false);
  });

  it("follows the claim the lock itself creates and deletes", async () => {
    const home = path.join(await makeRoot(), "home");
    const lock = await acquireHomeLock(home);

    expect(await isEngineHomeClaimed(home)).toBe(true);
    expect(isEngineHomeClaimedSync(home)).toBe(true);

    await lock.release();

    expect(await isEngineHomeClaimed(home)).toBe(false);
    expect(isEngineHomeClaimedSync(home)).toBe(false);
  });
});
