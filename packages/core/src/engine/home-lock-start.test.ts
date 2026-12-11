/**
 * Facade tests for the engine-home lock.
 *
 * These cases belong beside `engine.ts` because they are about `Engine.start`'s
 * ordering, not about the lock protocol itself (that lives in `home-lock.test.ts`):
 * a home owned by another process must be refused before a child exists, and a
 * claim must never outlive the engine that took it - whether the attempt ends with
 * a stop or with a failure.
 *
 * The children are the fake engines from `engine-test-support.ts`, so the only
 * real process in a refusal case is the simulated foreign holder.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { EngineSpawnSpec } from "./types";
import { acquireHomeLock, HOME_LOCK_DIR_NAME, inspectHomeLock } from "./home-lock";
import {
  delay,
  expectEngineFailure,
  fakeEngineSource,
  fakeEngineSpec,
  makeDir,
  makeRoot,
  recordStates,
  releaseFixtures,
  startHandshakeStub,
  startTracking,
} from "./engine-test-support";

const HOLDER_FILE = "holder.json";
const HEARTBEAT_FILE = "heartbeat";

const holders: ChildProcess[] = [];

afterEach(async () => {
  for (const holder of holders.splice(0)) {
    if (holder.exitCode === null && holder.signalCode === null) {
      holder.kill();
      await once(holder, "exit").catch(() => undefined);
    }
  }

  await releaseFixtures();
});

describe("Engine.start and the home lock", () => {
  it("refuses a held home without spawning anything", async () => {
    const root = await makeRoot();
    const home = await makeDir(root, "home");
    const tokenDir = await makeDir(root, "tokens");
    const pidFile = path.join(root, "engine.pid");
    const holder = spawnHolder();
    const pid = holder.pid;

    if (pid === undefined) {
      throw new Error("the foreign holder did not report a pid");
    }

    const startedAt = Date.now() - 5_000;
    await writeForeignClaim(home, { pid, startedAt });

    const engine = startTracking();
    const states = recordStates(engine);
    const errors: string[] = [];
    engine.onError((error) => errors.push(`${error.code}: ${error.detail}`));

    const spec = withHome(
      fakeEngineSpec(fakeEngineSource("ws://127.0.0.1:9/ws", pidFile), root),
      home,
    );
    const failure = await expectEngineFailure(
      engine.start({ spawnSpec: spec, tokenDir, portTimeoutMs: 2_000, handshakeTimeoutMs: 1_000 }),
      "SPAWN_FAILED",
    );

    // The refusal names the holder and the way out, so a host can render it.
    expect(failure.detail).toContain(`pid ${pid}`);
    expect(failure.detail).toContain("choose another directory");
    expect(failure.detail).toContain(path.resolve(home));

    expect(states).toEqual(["spawning", "failed"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("SPAWN_FAILED");
    expect(errors[0]).toContain(`pid ${pid}`);
    expect(engine.state).toBe("failed");
    expect(engine.pid).toBeNull();

    // Nothing was spawned and the foreign claim was not touched.
    await delay(50);
    expect(existsSync(pidFile)).toBe(false);
    expect(existsSync(lockDirectory(home))).toBe(true);

    // The refusal is remembered as the terminal failure code: a second start is
    // rejected with the same code instead of being retried.
    const second = await expectEngineFailure(
      engine.start({ spawnSpec: spec, tokenDir, portTimeoutMs: 2_000, handshakeTimeoutMs: 1_000 }),
      "SPAWN_FAILED",
    );
    expect(second.detail).toContain("already failed (SPAWN_FAILED)");
  });

  it("releases the claim when the engine stops", async () => {
    const root = await makeRoot();
    const home = await makeDir(root, "home");
    const tokenDir = await makeDir(root, "tokens");
    const pidFile = path.join(root, "engine.pid");
    const stub = await startHandshakeStub();
    const engine = startTracking();

    await engine.start({
      spawnSpec: withHome(fakeEngineSpec(fakeEngineSource(stub.url, pidFile), root), home),
      tokenDir,
      portTimeoutMs: 5_000,
      handshakeTimeoutMs: 2_000,
    });

    expect(engine.state).toBe("ready");
    expect(existsSync(lockDirectory(home))).toBe(true);

    await engine.stopGraceful(1_000);

    expect(engine.state).toBe("closed");
    expect(existsSync(lockDirectory(home))).toBe(false);

    // The home is immediately claimable again, so a later engine is not blocked
    // by a cleanly stopped one.
    const lock = await acquireHomeLock(home);
    expect(lock.mode).toBe("owner");
    await lock.release();
  });

  it("records the shell, the host pid and the spawned engine pid on the claim", async () => {
    const root = await makeRoot();
    const home = await makeDir(root, "home");
    const tokenDir = await makeDir(root, "tokens");
    const stub = await startHandshakeStub();
    const engine = startTracking();
    const hostPid = process.pid;
    const spec = withHome(
      fakeEngineSpec(fakeEngineSource(stub.url, path.join(root, "engine.pid")), root),
      home,
    );

    await engine.start({
      spawnSpec: spec,
      tokenDir,
      identity: { shell: "desktop", hostPid },
      portTimeoutMs: 5_000,
      handshakeTimeoutMs: 2_000,
    });

    const inspection = await inspectHomeLock(home);

    // The claim names both processes: the host that owns and beats the home, and
    // the child it spawned, which is the only pid a takeover may kill.
    expect(inspection.present).toBe(true);
    expect(inspection.holder).toMatchObject({
      shell: "desktop",
      pid: hostPid,
      hostPid,
      alive: true,
      stale: false,
      legacy: false,
    });
    expect(engine.pid).not.toBeNull();
    expect(inspection.holder?.enginePid).toBe(engine.pid);

    // The claim also says which engine that pid is: the image the spec actually
    // spawned and the instant it appeared, recorded with the pid in one write.
    expect(inspection.holder?.engineExePath).toBe(spec.exePath);
    expect(inspection.holder?.engineStartedAt).toEqual(expect.any(Number));
    expect(inspection.holder?.engineStartedAt ?? 0).toBeGreaterThanOrEqual(
      inspection.holder?.startedAt ?? 0,
    );

    await engine.stopGraceful(1_000);
    expect((await inspectHomeLock(home)).present).toBe(false);
  });

  it("releases the claim on a hard kill", async () => {
    const root = await makeRoot();
    const home = await makeDir(root, "home");
    const tokenDir = await makeDir(root, "tokens");
    const stub = await startHandshakeStub();
    const engine = startTracking();

    await engine.start({
      spawnSpec: withHome(
        fakeEngineSpec(fakeEngineSource(stub.url, path.join(root, "engine.pid")), root),
        home,
      ),
      tokenDir,
      portTimeoutMs: 5_000,
      handshakeTimeoutMs: 2_000,
    });

    expect(existsSync(lockDirectory(home))).toBe(true);

    engine.kill();
    // `kill` cannot await the unlink it starts; the follow-up graceful stop is
    // where the caller gets proof that the claim is gone.
    await engine.stopGraceful(1_000);

    expect(engine.state).toBe("closed");
    expect(existsSync(lockDirectory(home))).toBe(false);
  });

  it("releases the claim when the start fails", async () => {
    const root = await makeRoot();
    const home = await makeDir(root, "home");
    const tokenDir = await makeDir(root, "tokens");
    const engine = startTracking();

    const spec: EngineSpawnSpec = {
      ...withHome(
        fakeEngineSpec(
          fakeEngineSource("ws://127.0.0.1:9/ws", path.join(root, "engine.pid")),
          root,
        ),
        home,
      ),
      exePath: path.join(root, "missing-engine-interpreter"),
    };

    await expectEngineFailure(
      engine.start({ spawnSpec: spec, tokenDir, portTimeoutMs: 2_000, handshakeTimeoutMs: 1_000 }),
      "SPAWN_FAILED",
    );

    expect(engine.state).toBe("failed");
    expect(engine.pid).toBeNull();
    expect(existsSync(lockDirectory(home))).toBe(false);

    const lock = await acquireHomeLock(home);
    expect(lock.mode).toBe("owner");
    await lock.release();
  });

  it("shares the claim between two engines in one process", async () => {
    const root = await makeRoot();
    const home = await makeDir(root, "home");
    const tokenDirA = await makeDir(root, "tokens-a");
    const tokenDirB = await makeDir(root, "tokens-b");
    const stub = await startHandshakeStub();
    const first = startTracking();
    const second = startTracking();

    await first.start({
      spawnSpec: withHome(
        fakeEngineSpec(fakeEngineSource(stub.url, path.join(root, "first.pid")), root),
        home,
      ),
      tokenDir: tokenDirA,
      portTimeoutMs: 5_000,
      handshakeTimeoutMs: 2_000,
    });
    await second.start({
      spawnSpec: withHome(
        fakeEngineSpec(fakeEngineSource(stub.url, path.join(root, "second.pid")), root),
        home,
      ),
      tokenDir: tokenDirB,
      portTimeoutMs: 5_000,
      handshakeTimeoutMs: 2_000,
    });

    expect(first.state).toBe("ready");
    expect(second.state).toBe("ready");

    // The first engine stopping must not unlock a home the second still writes.
    await first.stopGraceful(1_000);
    expect(existsSync(lockDirectory(home))).toBe(true);

    await second.stopGraceful(1_000);
    expect(existsSync(lockDirectory(home))).toBe(false);
  });

  it("guards nothing when the spawn spec names no home", async () => {
    const root = await makeRoot();
    const tokenDir = await makeDir(root, "tokens");
    const stub = await startHandshakeStub();
    const engine = startTracking();

    await engine.start({
      spawnSpec: fakeEngineSpec(fakeEngineSource(stub.url, path.join(root, "engine.pid")), root),
      tokenDir,
      portTimeoutMs: 5_000,
      handshakeTimeoutMs: 2_000,
    });

    expect(engine.state).toBe("ready");
    // No home was named, so no claim may appear next to the engine cwd.
    expect(existsSync(path.join(root, HOME_LOCK_DIR_NAME))).toBe(false);
  });
});

// --- helpers ---------------------------------------------------------------

/** A live process standing in for the second Haruyuki instance. */
function spawnHolder(): ChildProcess {
  const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  holders.push(holder);
  return holder;
}

function withHome(spec: EngineSpawnSpec, home: string): EngineSpawnSpec {
  return { ...spec, env: { ...spec.env, HARUYUKI_HOME: home } };
}

function lockDirectory(home: string): string {
  return path.join(home, HOME_LOCK_DIR_NAME);
}

/** Leave the documented claim behind, as a running second instance would. */
async function writeForeignClaim(
  home: string,
  claim: { readonly pid: number; readonly startedAt: number },
): Promise<void> {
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
  await writeFile(path.join(directory, HEARTBEAT_FILE), "", "utf8");
}
