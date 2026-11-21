/**
 * Telling a refused home apart from every other failed start.
 *
 * The engine's refusal arrives as a `SPAWN_FAILED` start failure whose detail is
 * an English sentence, and nothing branches on that sentence here: the cases
 * below drive the classification with the claim directory the engine itself
 * refused on. The fake claim is a real directory, so the test proves the check
 * is a filesystem observation rather than a string match.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { EngineSpawnSpec } from "@haruyuki/core";

import {
  ENGINE_HOME_CLAIM_DIR,
  classifyStartFailure,
  homeOfSpec,
  isHomeClaimed,
} from "../home-conflict.js";

/** Directories this file created, removed after each case. */
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** @returns a fresh temporary directory under the OS temp root */
async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "haruyuki-home-conflict-"));

  roots.push(root);

  return root;
}

/**
 * Build the smallest spec whose environment carries a home.
 *
 * @param home the directory to name as the engine home
 * @returns a spawn spec
 */
function specWithHome(home: string): EngineSpawnSpec {
  return {
    exePath: process.execPath,
    bundlePath: path.join(home, "haruyuki.js"),
    argvPrefix: [],
    cwd: home,
    env: { HARUYUKI_HOME: home },
    stdio: "pipe",
    windowsHide: true,
    detached: false,
  };
}

/** The detail a refused start carries: a sentence nothing here reads. */
const REFUSAL_DETAIL =
  'the engine home "C:/home" is already in use by another process: pid 4321, ' +
  "started 2026-01-01T00:00:00.000Z, last heartbeat 2026-01-01T00:00:02.000Z " +
  "(the process is alive); choose another directory";

describe("homeOfSpec", () => {
  it("reads the home out of the spec and nothing else", () => {
    expect(homeOfSpec(specWithHome("C:/chosen/home"))).toBe("C:/chosen/home");
  });

  it("reports no home when the spec names none", () => {
    expect(homeOfSpec({ ...specWithHome("C:/x"), env: {} })).toBeUndefined();
    expect(homeOfSpec({ ...specWithHome("C:/x"), env: { HARUYUKI_HOME: "  " } })).toBeUndefined();
  });
});

describe("isHomeClaimed", () => {
  it("is false for a home with no claim", async () => {
    const home = await makeRoot();

    expect(await isHomeClaimed(home)).toBe(false);
  });

  it("is true once the engine's claim directory exists", async () => {
    const home = await makeRoot();

    await mkdir(path.join(home, ENGINE_HOME_CLAIM_DIR));
    await writeFile(path.join(home, ENGINE_HOME_CLAIM_DIR, "holder.json"), "{}", "utf8");

    expect(await isHomeClaimed(home)).toBe(true);
  });
});

describe("classifyStartFailure", () => {
  const context = { engineDir: "C:/app/resources/engine", logsDir: "C:/logs" };

  it("reports a held home as its own failure, with the directory named", async () => {
    const home = await makeRoot();

    await mkdir(path.join(home, ENGINE_HOME_CLAIM_DIR));

    const failure = await classifyStartFailure(
      { detail: REFUSAL_DETAIL, engineHome: home },
      context,
    );

    expect(failure.kind).toBe("home-in-use");
    expect(failure.homeDir).toBe(home);
    expect(failure.logPath).toBe("C:/logs");
  });

  it("keeps the generic start failure when the home is free", async () => {
    const home = await makeRoot();

    const failure = await classifyStartFailure(
      { detail: "spawn ENOENT", engineHome: home },
      context,
    );

    expect(failure.kind).toBe("start-failed");
    expect(failure.homeDir).toBeUndefined();
    expect(failure.detail).toBe("spawn ENOENT");
  });

  it("keeps the generic start failure when no spec was built", async () => {
    const failure = await classifyStartFailure({ detail: "no bundle" }, context);

    expect(failure.kind).toBe("start-failed");
  });

  it("falls back to a sentence when the start reported no detail", async () => {
    const home = await makeRoot();

    await mkdir(path.join(home, ENGINE_HOME_CLAIM_DIR));

    const failure = await classifyStartFailure({ engineHome: home }, context);

    expect(failure.kind).toBe("home-in-use");
    expect(failure.detail).toContain("see the log");
  });
});
