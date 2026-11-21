/**
 * Tests for the engine-home lock.
 *
 * The interesting cases are the ones a single-process suite cannot exercise by
 * calling the module twice: a foreign claim, a reclaim under contention and an
 * owner-only release. A foreign claim is written with the documented on-disk
 * format; the contention case spawns two real Node processes, because the
 * in-process registry deliberately makes a second acquire in one process a
 * re-entry rather than a refusal.
 *
 * Temp directories come from the shared engine fixtures and are removed point by
 * point by `releaseFixtures`; each spawned process is killed before the tree is
 * removed.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  acquireHomeLock,
  HOME_LOCK_DIR_NAME,
  HOME_LOCK_HELD,
  isHomeLockHeldError,
} from "./home-lock";
import {
  delay,
  makeDir,
  makeRoot,
  rejectionOf,
  releaseFixtures,
  waitFor,
} from "./engine-test-support";

const HOLDER_FILE = "holder.json";
const HEARTBEAT_FILE = "heartbeat";

const spawned: ChildProcess[] = [];

afterEach(async () => {
  for (const child of spawned.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit").catch(() => undefined);
    }
  }

  await releaseFixtures();
});

describe("acquireHomeLock", () => {
  it("claims the home atomically and records pid, start time and a heartbeat", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const lock = await acquireHomeLock(home);

    expect(lock.mode).toBe("owner");
    expect(lock.home).toBe(path.resolve(home));
    expect(lock.holder?.pid).toBe(process.pid);
    expect(lock.holder?.alive).toBe(true);
    expect(lock.holder?.startedAt).toBeGreaterThan(0);

    const directory = lockDirectory(home);
    expect(existsSync(directory)).toBe(true);
    expect(existsSync(path.join(directory, HEARTBEAT_FILE))).toBe(true);

    const holder = await readHolderRecord(directory);
    expect(holder.pid).toBe(process.pid);
    expect(holder.nonce.length).toBeGreaterThan(0);
    expect(holder.startedAt).toBe(lock.holder?.startedAt);

    await lock.release();
    expect(existsSync(directory)).toBe(false);
  });

  it("is a no-op that says so when the caller names no home", async () => {
    for (const home of [undefined, null, "", "   "]) {
      const lock = await acquireHomeLock(home);

      expect(lock.mode).toBe("noop");
      expect(lock.home).toBeNull();
      expect(lock.holder).toBeNull();
      await lock.release();
    }
  });

  it("refuses a home held by a live process and reports the holder", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const holder = track(
      spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      }),
    );
    const pid = holder.pid;
    const startedAt = Date.now() - 5_000;

    if (pid === undefined) {
      throw new Error("the holder child did not report a pid");
    }

    await writeForeignClaim(home, { pid, startedAt, heartbeatAt: Date.now() });

    const error = await rejectionOf(acquireHomeLock(home));

    expect(isHomeLockHeldError(error)).toBe(true);

    if (!isHomeLockHeldError(error)) {
      throw new Error(`expected HomeLockHeldError, got ${String(error)}`);
    }

    expect(error.code).toBe(HOME_LOCK_HELD);
    expect(error.home).toBe(path.resolve(home));
    expect(error.holder?.pid).toBe(pid);
    expect(error.holder?.startedAt).toBe(startedAt);
    expect(error.holder?.alive).toBe(true);
    expect(error.message).toContain(`pid ${pid}`);
    expect(error.message).toContain("choose another directory");
    expect(error.message).toContain(path.resolve(home));

    // A refusal must not touch the holder's claim.
    const record = await readHolderRecord(lockDirectory(home));
    expect(record.pid).toBe(pid);
  });

  it("reclaims a claim whose process is gone", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const pid = await deadPid();

    await writeForeignClaim(home, { pid, startedAt: 1_000, heartbeatAt: Date.now() });

    const lock = await acquireHomeLock(home);

    expect(lock.mode).toBe("owner");
    expect(lock.holder?.pid).toBe(process.pid);

    const record = await readHolderRecord(lockDirectory(home));
    expect(record.pid).toBe(process.pid);
    expect(record.nonce).not.toBe("foreign-claim");

    await lock.release();
    expect(existsSync(lockDirectory(home))).toBe(false);
  });

  it("reclaims a live process whose heartbeat went silent", async () => {
    const home = await makeDir(await makeRoot(), "home");

    // The pid is this process, which is alive: only the heartbeat makes it stale,
    // so the threshold is the thing under test rather than pid liveness.
    await writeForeignClaim(home, {
      pid: process.pid,
      startedAt: 1_000,
      heartbeatAt: Date.now() - 10_000,
    });

    const lock = await acquireHomeLock(home, { staleAfterMs: 1_000 });

    expect(lock.mode).toBe("owner");
    expect(lock.holder?.alive).toBe(true);

    const record = await readHolderRecord(lockDirectory(home));
    expect(record.nonce).not.toBe("foreign-claim");

    await lock.release();
  });

  it("refreshes the heartbeat while the claim is held", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const lock = await acquireHomeLock(home, { heartbeatIntervalMs: 40 });
    const heartbeat = path.join(lockDirectory(home), HEARTBEAT_FILE);
    const before = (await stat(heartbeat)).mtimeMs;

    await delay(200);

    const after = (await stat(heartbeat)).mtimeMs;
    expect(after).toBeGreaterThan(before);

    await lock.release();
  });

  it("deletes only the owner's claim on release", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const lock = await acquireHomeLock(home);
    const directory = lockDirectory(home);

    // Simulate a claim reclaimed by another process after this handle lost its
    // heartbeat: the nonce changed, so release must leave the new owner alone.
    await writeFile(
      path.join(directory, HOLDER_FILE),
      JSON.stringify({ nonce: "someone-else", pid: process.pid, startedAt: 2_000 }),
      "utf8",
    );

    await lock.release();

    expect(existsSync(directory)).toBe(true);
    const record = await readHolderRecord(directory);
    expect(record.nonce).toBe("someone-else");
  });
});

describe("same-process re-entry", () => {
  it("shares one claim and removes it only with the last release", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const directory = lockDirectory(home);

    const owner = await acquireHomeLock(home);
    const second = await acquireHomeLock(home);

    expect(second.mode).toBe("reentry");
    expect(second.home).toBe(owner.home);
    expect(second.holder?.pid).toBe(owner.holder?.pid);

    await second.release();
    expect(existsSync(directory)).toBe(true);

    await owner.release();
    expect(existsSync(directory)).toBe(false);
  });

  it("keeps the claim while any handle in the process is unreleased", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const directory = lockDirectory(home);

    const first = await acquireHomeLock(home);
    const second = await acquireHomeLock(home);

    await first.release();
    expect(existsSync(directory)).toBe(true);

    await second.release();
    expect(existsSync(directory)).toBe(false);
  });
});

describe("cross-process reclaim", () => {
  it("lets exactly one of two competing processes own a stale home", async () => {
    const root = await makeRoot();
    const home = await makeDir(root, "home");
    const modulePath = fileURLToPath(new URL("./home-lock.ts", import.meta.url));
    const script = path.join(root, "race.mjs");
    const goFile = path.join(root, "go");
    await writeFile(script, RACE_SOURCE, "utf8");

    // A stale claim both processes will see at the same moment: the pid is alive
    // (this test process), the heartbeat is far past the child's threshold.
    await writeForeignClaim(home, {
      pid: process.pid,
      startedAt: Date.now() - 10_000,
      heartbeatAt: Date.now() - 10_000,
    });

    const first = spawnRaceChild(script, modulePath, home, goFile);
    const second = spawnRaceChild(script, modulePath, home, goFile);

    await waitFor(
      () =>
        first.lines.filter((line) => line === "ready").length === 1 &&
        second.lines.filter((line) => line === "ready").length === 1,
      "both race children to be ready",
    );

    await writeFile(goFile, "go", "utf8");

    const [firstExit, secondExit] = await Promise.all([first.exited, second.exited]);
    expect(firstExit).toBe(0);
    expect(secondExit).toBe(0);

    const results = [...first.lines, ...second.lines].filter((line) => line.startsWith("result "));
    const modes = results.map((line) => line.slice("result ".length));

    expect(modes.sort()).toEqual(["owner", "refused"]);
    expect(existsSync(lockDirectory(home))).toBe(false);
  });
});

// --- helpers ---------------------------------------------------------------

/**
 * A child that waits for the parent's start file and then races to claim `home`.
 * It prints the outcome instead of asserting, so the parent owns the expectation.
 */
const RACE_SOURCE = `import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [modulePath, home, goFile] = process.argv.slice(2);
const lockModule = await import(pathToFileURL(modulePath).href);

process.stdout.write("ready\\n");

const deadline = Date.now() + 10_000;
while (!existsSync(goFile)) {
  if (Date.now() > deadline) {
    process.stdout.write("result timeout\\n");
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 5));
}

try {
  const handle = await lockModule.acquireHomeLock(home, {
    heartbeatIntervalMs: 100,
    staleAfterMs: 1000,
  });
  // Hold long enough that the loser observes this process as the live owner.
  await new Promise((resolve) => setTimeout(resolve, 250));
  await handle.release();
  process.stdout.write("result " + handle.mode + "\\n");
} catch (error) {
  const refused = lockModule.isHomeLockHeldError(error);
  process.stdout.write("result " + (refused ? "refused" : "error") + "\\n");
  if (!refused) {
    process.exitCode = 1;
  }
}
`;

type RaceChild = {
  lines: string[];
  exited: Promise<number | null>;
};

function spawnRaceChild(
  script: string,
  modulePath: string,
  home: string,
  goFile: string,
): RaceChild {
  const child = track(
    spawn(process.execPath, [script, modulePath, home, goFile], {
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
  const lines: string[] = [];

  child.stdout?.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split("\n")) {
      if (line.length > 0) {
        lines.push(line.trim());
      }
    }
  });

  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => {
      resolve(code);
    });
  });

  return { lines, exited };
}

function track(child: ChildProcess): ChildProcess {
  spawned.push(child);
  return child;
}

function lockDirectory(home: string): string {
  return path.join(home, HOME_LOCK_DIR_NAME);
}

type HolderRecord = {
  nonce: string;
  pid: number;
  startedAt: number;
};

async function readHolderRecord(directory: string): Promise<HolderRecord> {
  const parsed: unknown = JSON.parse(await readFile(path.join(directory, HOLDER_FILE), "utf8"));

  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("the holder file is not an object");
  }

  return parsed as HolderRecord;
}

type ForeignClaim = {
  readonly pid: number;
  readonly startedAt: number;
  readonly heartbeatAt: number;
};

/** Write the documented on-disk claim as a foreign process would have left it. */
async function writeForeignClaim(home: string, claim: ForeignClaim): Promise<void> {
  const directory = lockDirectory(home);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, HOLDER_FILE),
    JSON.stringify({
      nonce: "foreign-claim",
      pid: claim.pid,
      startedAt: claim.startedAt,
    }),
    "utf8",
  );

  const heartbeat = path.join(directory, HEARTBEAT_FILE);
  await writeFile(heartbeat, "", "utf8");
  const when = new Date(claim.heartbeatAt);
  await utimes(heartbeat, when, when);
}

/** A pid that is guaranteed not to be running by the time the claim is read. */
async function deadPid(): Promise<number> {
  const child = track(spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" }));
  const pid = child.pid;

  if (pid === undefined) {
    throw new Error("the short-lived child did not report a pid");
  }

  await once(child, "exit");
  return pid;
}
