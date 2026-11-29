import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runtimeMarkerPath, type Engine } from "@haruyuki/core";

import { stopEngineHost, type EngineHost } from "../supervision/engine-host.js";

const created: string[] = [];

/**
 * A pid that cannot name a live process on the platforms this app runs on:
 * above Linux's pid_max, odd (Windows pids are multiples of four). The
 * production liveness check treats EPERM as alive, so a fixed low pid can
 * collide with an unrelated process on a developer's machine and make stop
 * report an orphan that is not there.
 */
const DEAD_PID = 2_147_483_647;

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "d4-engine-stop-"));

  created.push(dir);

  return dir;
}

afterEach(async () => {
  while (created.length > 0) {
    const dir = created.pop();

    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

/** The only facade member `stopEngineHost` reads. */
class FakeEngine {
  state = "ready";
  pid: number | null = DEAD_PID;
  stopTimeouts: number[] = [];
  stopError: Error | null = null;
  stopFinalState = "closed";
  stopClearsPid = true;

  async stopGraceful(timeoutMs = 5_000): Promise<void> {
    this.stopTimeouts.push(timeoutMs);

    if (this.stopError !== null) throw this.stopError;

    this.state = this.stopFinalState;
    if (this.stopClearsPid) this.pid = null;
  }
}

function hostFor(engine: FakeEngine, userData: string): EngineHost {
  return {
    engine: engine as unknown as Engine,
    pid: engine.pid ?? DEAD_PID,
    bundlePath: "/repo/engine/haruyuki.js",
    watchdog: "unknown",
    markerPath: runtimeMarkerPath(userData),
    tokenFile: path.join(userData, "engine-token", "engine-token"),
    startedAt: "2026-11-16T12:00:00.000Z",
    restartWithSpec: async () => ({ ok: false, reason: "already-started" }),
  };
}

describe("stopEngineHost", () => {
  it("reports success for a closed engine and uses the 5 s default", async () => {
    const dir = await tempDir();
    const engine = new FakeEngine();

    engine.state = "ready";
    engine.pid = DEAD_PID;

    const result = await stopEngineHost(hostFor(engine, dir));

    expect(result).toEqual({ stopped: true });
    expect(engine.stopTimeouts).toEqual([5_000]);
  });

  it("reports failure when the engine is still alive and not closed", async () => {
    const dir = await tempDir();
    const engine = new FakeEngine();

    engine.state = "ready";
    engine.pid = process.pid;
    engine.stopFinalState = "ready";
    engine.stopClearsPid = false;

    const result = await stopEngineHost(hostFor(engine, dir));

    expect(result.stopped).toBe(false);
    expect(result.reason).toBe("engine state is ready");
  });

  it("reports failure, not an exception, when the stop itself throws", async () => {
    const dir = await tempDir();
    const engine = new FakeEngine();

    engine.state = "ready";
    engine.pid = process.pid;
    engine.stopError = new Error("taskkill denied");
    engine.stopFinalState = "ready";
    engine.stopClearsPid = false;

    const result = await stopEngineHost(hostFor(engine, dir));

    expect(result.stopped).toBe(false);
    expect(result.reason).toBe("taskkill denied");
  });

  it("does not trust a closed state when the spawned pid is still alive", async () => {
    const dir = await tempDir();
    const engine = new FakeEngine();

    engine.state = "ready";
    engine.pid = process.pid;
    engine.stopFinalState = "closed";
    engine.stopClearsPid = true;

    const result = await stopEngineHost(hostFor(engine, dir));

    expect(result.stopped).toBe(false);
    expect(result.reason).toBe("engine state is closed");
  });

  it("treats a failed engine with no pid as stopped", async () => {
    const dir = await tempDir();
    const engine = new FakeEngine();

    engine.state = "failed";
    engine.pid = null;
    engine.stopFinalState = "failed";

    const result = await stopEngineHost(hostFor(engine, dir));

    expect(result).toEqual({ stopped: true });
  });
});
