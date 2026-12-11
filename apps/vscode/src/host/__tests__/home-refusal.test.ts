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

  it("carries the holder's structured facts when the claim was read", () => {
    // A second instance has to name who holds the directory and what a takeover
    // would act on, so the facts travel with the refusal instead of being read
    // again by the page.
    const refusal = homeRefusalOf({ kind: "start-failed" }, "C:/home", true, {
      shell: "desktop",
      hostPid: 1200,
      enginePid: 4300,
      startedAt: 1_767_000_000_000,
      heartbeatAt: 1_767_000_030_000,
      alive: true,
      stale: false,
      legacy: false,
    });

    expect(refusal).toEqual({
      homeInUse: {
        homeDir: "C:/home",
        shell: "desktop",
        hostPid: 1200,
        enginePid: 4300,
        startedAt: 1_767_000_000_000,
        heartbeatAt: 1_767_000_030_000,
        alive: true,
        stale: false,
        legacy: false,
      },
    });
  });

  it("keeps only the fields the claim actually recorded", () => {
    // A legacy claim names no engine and no shell; forwarding `undefined` as a
    // value would let a page draw "not recorded" for a fact it never received.
    const refusal = homeRefusalOf({ kind: "start-failed" }, "C:/home", true, { legacy: true });

    expect(refusal).toEqual({ homeInUse: { homeDir: "C:/home", legacy: true } });
    expect(refusal?.homeInUse).not.toHaveProperty("enginePid");
    expect(refusal?.homeInUse).not.toHaveProperty("shell");
  });

  it("still names the directory when the claim could not be read", () => {
    // The heading only needs the directory, and a claim that is present but
    // unreadable must not take that fact away with it.
    expect(homeRefusalOf({ kind: "start-failed" }, "C:/home", true, null)).toEqual({
      homeInUse: { homeDir: "C:/home" },
    });
  });

  it("forwards a host-named engine pid rather than deciding what to do with it", () => {
    // Whether that pid may be stopped is the takeover page's question: this layer
    // carries the claim's fields as they are, so the page and the flow answer with
    // the same rule instead of one of them guessing here.
    expect(
      homeRefusalOf({ kind: "start-failed" }, "C:/home", true, { hostPid: 1200, enginePid: 1200 }),
    ).toEqual({ homeInUse: { homeDir: "C:/home", hostPid: 1200, enginePid: 1200 } });
  });

  it("leaves a start failure alone when the claim is gone", () => {
    // The other process let go between the refusal and this status: retry is the
    // honest answer, and the generic start page already offers it.
    expect(homeRefusalOf({ kind: "start-failed" }, "C:/home", false)).toBeUndefined();
    expect(
      homeRefusalOf({ kind: "start-failed" }, "C:/home", false, { enginePid: 4300 }),
    ).toBeUndefined();
  });

  it("leaves every other failure kind alone", () => {
    expect(homeRefusalOf({ kind: "crash" }, "C:/home", true)).toBeUndefined();
    expect(homeRefusalOf({ kind: "missing-engine" }, "C:/home", true)).toBeUndefined();
    expect(homeRefusalOf(undefined, "C:/home", true)).toBeUndefined();
  });
});
