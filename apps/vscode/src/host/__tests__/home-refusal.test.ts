/**
 * Recognising a refused home in the extension host.
 *
 * Two pieces decide it, and both are tested here: the filesystem observation
 * (does the engine's claim exist?) and the pure mapping from a child's failure
 * to the marker the panel switches on. The child cannot report the cause -- its
 * vocabulary has no code for a held home -- so this is where the cause becomes a
 * value.
 */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { homeRefusalOf } from "../engine-failure.js";
import { ENGINE_HOME_CLAIM_DIR, isHomeClaimed } from "../home-claim.js";

/** Directories this file created, removed after each case. */
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** @returns a fresh temporary directory under the OS temp root */
async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "haruyuki-home-claim-"));

  roots.push(root);

  return root;
}

describe("isHomeClaimed", () => {
  it("is false while no engine holds the home", async () => {
    expect(isHomeClaimed(await makeRoot())).toBe(false);
  });

  it("is true once the engine's claim directory exists", async () => {
    const home = await makeRoot();

    await mkdir(path.join(home, ENGINE_HOME_CLAIM_DIR));

    expect(isHomeClaimed(home)).toBe(true);
  });

  it("is false for a home that does not exist", () => {
    // The directory may be gone by the time the status arrives; "no home, no
    // conflict" is the answer that lets the generic failure stand.
    expect(isHomeClaimed(path.join(os.tmpdir(), "haruyuki-missing-home", "nope"))).toBe(false);
  });
});

describe("homeRefusalOf", () => {
  it("marks a start failure when the home is still claimed", () => {
    expect(homeRefusalOf({ kind: "start-failed" }, "C:/home", true)).toEqual({
      homeInUse: { homeDir: "C:/home" },
    });
  });

  it("leaves a start failure alone when the claim is gone", () => {
    // The other process let go between the refusal and this status: retry is the
    // honest answer, and the generic start page already offers it.
    expect(homeRefusalOf({ kind: "start-failed" }, "C:/home", false)).toBeUndefined();
  });

  it("leaves every other failure kind alone", () => {
    expect(homeRefusalOf({ kind: "crash" }, "C:/home", true)).toBeUndefined();
    expect(homeRefusalOf({ kind: "missing-engine" }, "C:/home", true)).toBeUndefined();
    expect(homeRefusalOf(undefined, "C:/home", true)).toBeUndefined();
  });
});
