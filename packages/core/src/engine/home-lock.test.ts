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
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  acquireHomeLock,
  HOME_LOCK_DIR_NAME,
  HOME_LOCK_HELD,
  inspectHomeLock,
  isHomeLockHeldError,
} from "./home-lock";
import { takeOverStaleHome } from "../supervision/takeover";
import type { ProcessEvidence } from "../supervision/types";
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
    expect(error.holder?.hostPid).toBe(pid);
    expect(error.holder?.shell).toBeNull();
    expect(error.holder?.enginePid).toBeUndefined();
    expect(error.holder?.startedAt).toBe(startedAt);
    expect(error.holder?.alive).toBe(true);
    expect(error.holder?.stale).toBe(false);
    // The record this test writes is the pre-identity format, and the refusal
    // says so instead of pretending the claim names an engine.
    expect(error.holder?.legacy).toBe(true);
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

describe("holder identity", () => {
  it("records the host pid, shell and engine pid in holder.json", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const lock = await acquireHomeLock(home, { identity: { shell: "desktop" } });

    expect(lock.holder).toMatchObject({
      pid: process.pid,
      hostPid: process.pid,
      shell: "desktop",
      alive: true,
      stale: false,
      legacy: false,
    });
    expect(lock.holder?.enginePid).toBeUndefined();

    const initial = await readHolderRecord(lockDirectory(home));
    expect(initial.pid).toBe(process.pid);
    expect(initial.hostPid).toBe(process.pid);
    expect(initial.shell).toBe("desktop");
    expect(initial.heartbeatAt).toBeGreaterThan(0);
    expect(initial.enginePid).toBeUndefined();

    // The child does not exist when the claim is taken, so its pid arrives
    // afterwards, and the first one wins because one claim is one engine tree.
    expect(await lock.recordEnginePid(424_242)).toBe(true);
    expect(lock.holder?.enginePid).toBe(424_242);
    expect(await lock.recordEnginePid(424_243)).toBe(false);
    // A host pid is never recorded as the engine: a takeover would kill the host.
    expect(await lock.recordEnginePid(process.pid)).toBe(false);

    const updated = await readHolderRecord(lockDirectory(home));
    expect(updated.enginePid).toBe(424_242);
    expect(updated.nonce).toBe(initial.nonce);

    await lock.release();

    // A claim can also be created with an engine already known, which is what a
    // shell that adopts a running engine does.
    const seeded = await acquireHomeLock(await makeDir(await makeRoot(), "home"), {
      identity: { hostPid: process.pid, enginePid: 777, shell: "vscode" },
    });
    expect(seeded.holder?.enginePid).toBe(777);

    if (seeded.home === null) {
      throw new Error("expected the seeded claim to name its home");
    }

    expect((await readHolderRecord(lockDirectory(seeded.home))).enginePid).toBe(777);
    await seeded.release();
  });

  it("mirrors the heartbeat into holder.json while the claim is held", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const lock = await acquireHomeLock(home, { heartbeatIntervalMs: 40 });
    const first = await readHolderRecord(lockDirectory(home));

    await delay(200);

    const later = await readHolderRecord(lockDirectory(home));
    expect(later.nonce).toBe(first.nonce);
    expect(later.heartbeatAt ?? 0).toBeGreaterThan(first.startedAt);
    await lock.release();
  });

  it("inspects a claim without taking it", async () => {
    const home = await makeDir(await makeRoot(), "home");

    expect(await inspectHomeLock(undefined)).toEqual({
      home: null,
      present: false,
      holder: null,
      stale: false,
    });

    const lock = await acquireHomeLock(home, { identity: { shell: "vscode" } });
    const inspection = await inspectHomeLock(home);

    expect(inspection.home).toBe(path.resolve(home));
    expect(inspection.present).toBe(true);
    expect(inspection.stale).toBe(false);
    expect(inspection.holder).toMatchObject({
      pid: process.pid,
      hostPid: process.pid,
      shell: "vscode",
      alive: true,
      legacy: false,
    });

    await lock.release();
    expect((await inspectHomeLock(home)).present).toBe(false);
  });
});

describe("recorded engine identity", () => {
  it("carries the image and the spawn instant through the read side", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const lock = await acquireHomeLock(home);
    const engineStartedAt = Date.now();

    expect(
      await lock.recordEnginePid(55_555, {
        engineExePath: process.execPath,
        engineStartedAt,
      }),
    ).toBe(true);

    const record = await readHolderRecord(lockDirectory(home));
    expect(record.engineExePath).toBe(process.execPath);
    expect(record.engineStartedAt).toBe(engineStartedAt);

    const inspection = await inspectHomeLock(home);
    expect(inspection.holder?.enginePid).toBe(55_555);
    expect(inspection.holder?.engineExePath).toBe(process.execPath);
    expect(inspection.holder?.engineStartedAt).toBe(engineStartedAt);

    await lock.release();
  });

  it("reads a claim written before the identity fields as legacy without one", async () => {
    const home = await makeDir(await makeRoot(), "home");
    await writeForeignClaim(home, { pid: 999_999, startedAt: 1_000, heartbeatAt: Date.now() });

    const inspection = await inspectHomeLock(home);
    expect(inspection.holder?.legacy).toBe(true);
    expect(inspection.holder?.engineExePath).toBeUndefined();
    expect(inspection.holder?.engineStartedAt).toBeUndefined();
  });

  it("treats a malformed identity field as unrecorded instead of rejecting the claim", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const directory = lockDirectory(home);

    // The record's instants are epoch milliseconds, so an ISO string is not one;
    // a blank image path names nothing. Both are dropped, and the claim stays
    // readable - a damaged optional field can only make a takeover stricter.
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, HOLDER_FILE),
      JSON.stringify({
        nonce: "malformed-identity",
        pid: process.pid,
        hostPid: process.pid,
        enginePid: 900_002,
        startedAt: Date.now(),
        engineExePath: "   ",
        engineStartedAt: new Date().toISOString(),
      }),
      "utf8",
    );
    await writeFile(path.join(directory, HEARTBEAT_FILE), "", "utf8");

    const inspection = await inspectHomeLock(home);
    expect(inspection.present).toBe(true);
    expect(inspection.holder?.enginePid).toBe(900_002);
    expect(inspection.holder?.engineExePath).toBeUndefined();
    expect(inspection.holder?.engineStartedAt).toBeUndefined();
  });

  it("hands the recorded identity to the takeover, which kills only the proven engine", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const lock = await acquireHomeLock(home);
    const engineStartedAt = Date.now() - 500;

    expect(
      await lock.recordEnginePid(31_338, { engineExePath: process.execPath, engineStartedAt }),
    ).toBe(true);

    // The holder itself is the takeover subject: no translation layer, and no
    // caller-supplied image, because the claim now records both facts.
    const holder = lock.holder;

    if (holder === null || holder.enginePid === undefined) {
      throw new Error("expected the claim to report its engine");
    }

    const killed: number[] = [];
    const result = await takeOverStaleHome(holder, {
      collect: (marker) =>
        Promise.resolve(
          evidenceFor({
            pid: marker.pid,
            imagePath: process.execPath,
            createdAt: new Date(engineStartedAt).toISOString(),
          }),
        ),
      kill: (marker) => {
        killed.push(marker.pid);
        return Promise.resolve({ ok: true });
      },
    });

    expect(result.outcome).toBe("killed");
    expect(killed).toEqual([31_338]);
    await lock.release();
  });

  it("refuses an engine whose claim records no identity, even while the pid is alive", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const directory = lockDirectory(home);
    const startedAt = Date.now() - 1_000;

    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, HOLDER_FILE),
      JSON.stringify({
        nonce: "older-build",
        pid: process.pid,
        hostPid: process.pid,
        enginePid: 900_001,
        startedAt,
      }),
      "utf8",
    );
    await writeFile(path.join(directory, HEARTBEAT_FILE), "", "utf8");

    const inspection = await inspectHomeLock(home);
    const holder = inspection.holder;

    if (holder === null || holder.enginePid !== 900_001) {
      throw new Error("expected the older claim to name its engine");
    }

    // Not a legacy record - it names its host and engine - but it predates the
    // engine identity, so the takeover must refuse instead of guessing.
    expect(holder.legacy).toBe(false);
    expect(holder.engineExePath).toBeUndefined();
    expect(holder.engineStartedAt).toBeUndefined();

    const killed: number[] = [];
    const result = await takeOverStaleHome(holder, {
      collect: (marker) =>
        Promise.resolve(
          evidenceFor({
            pid: marker.pid,
            imagePath: process.execPath,
            createdAt: new Date(startedAt).toISOString(),
          }),
        ),
      kill: (marker) => {
        killed.push(marker.pid);
        return Promise.resolve({ ok: true });
      },
    });

    expect(result.outcome).toBe("refused");
    expect(result.code).toBe("identity-not-proven");
    expect(killed).toEqual([]);
  });
});

describe("stale claim observability", () => {
  it("reports the claim it replaced as a value", async () => {
    const home = await makeDir(await makeRoot(), "home");
    await writeForeignClaim(home, {
      pid: process.pid,
      startedAt: 1_000,
      heartbeatAt: Date.now() - 10_000,
    });

    const lock = await acquireHomeLock(home, { staleAfterMs: 1_000 });

    expect(lock.reclaimed).toMatchObject({
      kind: "stale-lock-reclaimed",
      home: path.resolve(home),
      at: expect.any(Number),
      previous: expect.objectContaining({
        pid: process.pid,
        alive: true,
        stale: true,
        legacy: true,
      }),
    });

    await lock.release();
  });

  it("reports no reclaim for a home it created itself", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const lock = await acquireHomeLock(home);

    expect(lock.reclaimed).toBeNull();
    await lock.release();
  });
});

describe("takeover hand-off", () => {
  it("refuses to blind-kill a legacy claim that names no engine", async () => {
    const home = await makeDir(await makeRoot(), "home");
    await writeForeignClaim(home, { pid: 999_999, startedAt: 1_000, heartbeatAt: Date.now() });

    const inspection = await inspectHomeLock(home);
    if (inspection.holder === null) {
      throw new Error("expected the claim to report a holder");
    }

    const killed: number[] = [];
    const result = await takeOverStaleHome(inspection.holder, {
      collect: () =>
        Promise.reject(new Error("a claim with no engine pid must not even collect evidence")),
      kill: (marker) => {
        killed.push(marker.pid);
        return Promise.resolve({ ok: true });
      },
    });

    expect(result.outcome).toBe("refused");
    expect(result.code).toBe("no-engine-pid");
    expect(killed).toEqual([]);
  });

  it("kills the recorded engine once the evidence identifies it", async () => {
    const home = await makeDir(await makeRoot(), "home");
    const lock = await acquireHomeLock(home);

    await lock.recordEnginePid(31_337);

    // Read the holder after recording: the handle's view is live, and a snapshot
    // taken before the record would carry no engine pid.
    const claimed = lock.holder;

    if (claimed === null) {
      throw new Error("expected the claim to report a holder");
    }

    const killed: number[] = [];
    const result = await takeOverStaleHome(
      { ...claimed, engineExePath: "engine-node" },
      {
        collect: (marker) =>
          Promise.resolve(
            evidenceFor({
              pid: marker.pid,
              imagePath: "engine-node",
              createdAt: new Date(claimed.startedAt).toISOString(),
            }),
          ),
        kill: (marker) => {
          killed.push(marker.pid);
          return Promise.resolve({ ok: true });
        },
      },
    );

    expect(result.outcome).toBe("killed");
    expect(result.enginePid).toBe(31_337);
    expect(killed).toEqual([31_337]);
    await lock.release();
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
    const hooks = path.join(root, "resolve-hooks.mjs");
    await writeFile(script, RACE_SOURCE, "utf8");
    await writeFile(hooks, RESOLVE_HOOKS_SOURCE, "utf8");

    // A stale claim both processes will see at the same moment: the pid is alive
    // (this test process), the heartbeat is far past the child's threshold.
    await writeForeignClaim(home, {
      pid: process.pid,
      startedAt: Date.now() - 10_000,
      heartbeatAt: Date.now() - 10_000,
    });

    const first = spawnRaceChild(script, hooks, modulePath, home, goFile);
    const second = spawnRaceChild(script, hooks, modulePath, home, goFile);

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
 * Resolution the children need to run the module from source.
 *
 * Node runs a `.ts` entry natively, but a relative import inside that source
 * names its sibling without an extension because the repository is bundled
 * rather than executed raw. The hook supplies what the bundler would: for a
 * relative specifier with no file of its own, try `.ts` and then `index.ts`.
 */
const RESOLVE_HOOKS_SOURCE = `import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const plain = /^\\.[^/]*(\\/|$)/.test(specifier) && !/\\.[cm]?[jt]sx?$/.test(specifier);
    if (plain && context.parentURL !== undefined) {
      for (const suffix of [".ts", "/index.ts"]) {
        const candidate = new URL(specifier + suffix, context.parentURL);
        if (existsSync(fileURLToPath(candidate))) {
          return nextResolve(specifier + suffix, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
`;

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
  hooks: string,
  modulePath: string,
  home: string,
  goFile: string,
): RaceChild {
  const child = track(
    spawn(
      process.execPath,
      [
        // `--import` takes a URL, not a Windows path: a drive letter would be read
        // as a package name and the hook would never load.
        "--import",
        pathToFileURL(hooks).href,
        script,
        modulePath,
        home,
        goFile,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    ),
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
  hostPid?: number;
  enginePid?: number;
  engineExePath?: string;
  engineStartedAt?: number;
  shell?: string;
  heartbeatAt?: number;
};

async function readHolderRecord(directory: string): Promise<HolderRecord> {
  const parsed: unknown = JSON.parse(await readFile(path.join(directory, HOLDER_FILE), "utf8"));

  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("the holder file is not an object");
  }

  return parsed as HolderRecord;
}

/** Synthetic evidence for a takeover decision; the OS reader is exercised elsewhere. */
function evidenceFor(overrides: Partial<ProcessEvidence>): ProcessEvidence {
  return {
    pid: 0,
    alive: true,
    imagePath: null,
    createdAt: null,
    runToken: null,
    tokenFileExists: false,
    portListening: false,
    matched: false,
    reason: "",
    ...overrides,
  };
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
