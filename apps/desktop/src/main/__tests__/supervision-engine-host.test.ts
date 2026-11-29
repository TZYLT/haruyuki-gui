import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Engine,
  readRuntimeMarker,
  runtimeMarkerPath,
  writeRuntimeMarker,
  type EngineDegradation,
  type EngineSpawnSpec,
  type RuntimeMarker,
} from "@haruyuki/core";

import { crashDirFor, readCrashRecords } from "../crash/records.js";
import { startEngineHost, stopEngineHost, type EngineHost } from "../supervision/engine-host.js";

const created: string[] = [];
const hosts: EngineHost[] = [];
/** The home variable the spec builder reads; restored so the suite leaves the process as it found it. */
const inheritedEngineHome = process.env["HARUYUKI_HOME"];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "d4-engine-host-"));

  created.push(dir);

  return dir;
}

beforeEach(() => {
  // The builder now reads the parent's HARUYUKI_HOME, so each test states its own
  // value instead of inheriting one from the machine running the suite.
  delete process.env["HARUYUKI_HOME"];
});

afterEach(async () => {
  while (hosts.length > 0) {
    const host = hosts.pop();

    if (host !== undefined) await stopEngineHost(host).catch(() => undefined);
  }

  while (created.length > 0) {
    const dir = created.pop();

    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

afterAll(() => {
  if (inheritedEngineHome === undefined) delete process.env["HARUYUKI_HOME"];
  else process.env["HARUYUKI_HOME"] = inheritedEngineHome;
});

const NOW = new Date("2026-11-16T12:00:00.000Z");

/**
 * A pid that cannot name a live process on the platforms this app runs on:
 * above Linux's pid_max, odd (Windows pids are multiples of four), and not a
 * value a test process would be assigned. A fixed low pid is not safe here: the
 * production liveness check treats EPERM as alive, so any real process that
 * happens to hold the number would make stop report an orphan.
 */
const DEAD_PID = 2_147_483_647;

/** A second fake pid, distinct from {@link DEAD_PID} and equally unused. */
const SECOND_PID = DEAD_PID - 1;

type StartArgs = {
  spawnSpec: EngineSpawnSpec;
  tokenDir: string;
  expectedEngineVersion?: string;
};

/** A scripted stand-in for the facade; it never spawns anything. */
class FakeEngine {
  state = "idle";
  pid: number | null = null;
  appServerInfo: { engineVersion: string; protocolVersion: number } | null = null;
  lastExit: { code: number | null; signal: string | null } | null = null;
  degradations: EngineDegradation[] = [];

  startCalls = 0;
  /** Number of state listeners present when `start` was entered. */
  listenerCountAtStart = 0;
  stopCalls = 0;
  stopTimeouts: number[] = [];
  lastStart: StartArgs | null = null;
  startError: Error | null = null;
  stopError: Error | null = null;
  stopFinalState = "closed";
  stopClearsPid = true;
  stderr = ["WATCHDOG_OK=4242"];
  /** The pid the next `start` should report; null keeps the DEAD_PID default. */
  nextPid: number | null = null;

  private readonly listeners = new Set<(state: string) => void>();

  async start(args: StartArgs): Promise<{ engineVersion: string; protocolVersion: number }> {
    this.startCalls += 1;
    this.lastStart = args;
    this.listenerCountAtStart = this.listeners.size;

    if (this.startError !== null) {
      this.state = "failed";
      throw this.startError;
    }

    this.pid = this.nextPid ?? DEAD_PID;
    this.nextPid = null;
    this.state = "ready";
    this.appServerInfo = { engineVersion: "0.6.0", protocolVersion: 1 };

    return this.appServerInfo;
  }

  async stopGraceful(timeoutMs = 5_000): Promise<void> {
    this.stopCalls += 1;
    this.stopTimeouts.push(timeoutMs);

    if (this.stopError !== null) throw this.stopError;

    this.state = this.stopFinalState;
    if (this.stopClearsPid) this.pid = null;
  }

  stderrTail(): readonly string[] {
    return this.stderr;
  }

  onState(callback: (state: string) => void): () => void {
    this.listeners.add(callback);

    return () => {
      this.listeners.delete(callback);
    };
  }

  emitState(state: string): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}

function asEngine(engine: FakeEngine): Engine {
  return engine as unknown as Engine;
}

function bootMarker(instanceId = "boot-run"): RuntimeMarker {
  return {
    schemaVersion: 1,
    instanceId,
    startedAt: NOW.toISOString(),
    appVersion: "0.1.0",
    engine: null,
  };
}

async function bundleIn(dir: string): Promise<string> {
  const bundle = path.join(dir, "haruyuki.js");

  await writeFile(bundle, "// stand-in engine bundle\n", "utf8");

  return bundle;
}

describe("restartWithSpec", () => {
  it("stops the old pid, starts the supplied spec once, and rewrites the marker", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const first = new FakeEngine();
    const second = new FakeEngine();
    const engines = [first, second];
    let index = 0;

    second.nextPid = SECOND_PID;

    const started = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(engines[index++] ?? second),
      resolveWatchdog: () => null,
      onCrash: () => undefined,
    });

    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const spec = first.lastStart?.spawnSpec;

    expect(spec).toBeDefined();
    if (spec === undefined) return;

    const restarted = await started.host.restartWithSpec(spec);

    expect(first.stopCalls).toBe(1);
    expect(first.state).toBe("closed");
    expect(restarted.ok).toBe(true);
    if (!restarted.ok) return;

    hosts.push(restarted.host);

    expect(restarted.host.engine).toBe(second);
    expect(restarted.host.pid).toBe(SECOND_PID);
    expect(second.startCalls).toBe(1);
    expect(second.lastStart?.spawnSpec).toBe(spec);

    const read = await readRuntimeMarker(dir);

    expect(read.ok).toBe(true);
    if (!read.ok) return;

    expect(read.marker.engine?.pid).toBe(SECOND_PID);
  });

  it("still restarts when the old engine is already failed", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const first = new FakeEngine();
    const second = new FakeEngine();
    const engines = [first, second];
    let index = 0;

    second.nextPid = 6262;

    const started = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(engines[index++] ?? second),
      resolveWatchdog: () => null,
    });

    expect(started.ok).toBe(true);
    if (!started.ok) return;

    // The user is looking at a crashed engine, not a live one.
    first.state = "failed";
    first.pid = null;

    const spec = first.lastStart?.spawnSpec;

    expect(spec).toBeDefined();
    if (spec === undefined) return;

    const restarted = await started.host.restartWithSpec(spec);

    expect(restarted.ok).toBe(true);
    if (!restarted.ok) return;

    hosts.push(restarted.host);
    expect(restarted.host.pid).toBe(6262);
  });

  it("does not start a second engine when the old one cannot be stopped", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const first = new FakeEngine();
    const second = new FakeEngine();

    first.nextPid = process.pid;
    first.stopFinalState = "ready";
    first.stopClearsPid = false;

    const started = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(first),
      resolveWatchdog: () => null,
    });

    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const spec = first.lastStart?.spawnSpec;

    expect(spec).toBeDefined();
    if (spec === undefined) return;

    const restarted = await started.host.restartWithSpec(spec);

    expect(restarted.ok).toBe(false);
    if (restarted.ok) return;

    expect(restarted.reason).toBe("start-failed");
    expect(second.startCalls).toBe(0);

    // Release the still-live fake so the next test's single-host guard is not
    // contaminated by this deliberately failed restart. The pid is the host's
    // liveness fact; it is readonly to production code, not to this test.
    (started.host as unknown as { pid: number }).pid = 1;
    await stopEngineHost(started.host).catch(() => undefined);
  });
});

describe("startEngineHost", () => {
  it("skips without starting, writing or throwing when no bundle exists", async () => {
    const dir = await tempDir();
    const engine = new FakeEngine();
    const events: Array<{ event: string; detail?: Record<string, unknown> }> = [];

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      searchFrom: [dir],
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
      onLog: (event, detail) => events.push({ event, ...(detail === undefined ? {} : { detail }) }),
    });

    expect(result).toEqual({ ok: false, reason: "missing-bundle" });
    expect(engine.startCalls).toBe(0);

    const read = await readRuntimeMarker(dir);

    expect(read.ok).toBe(false);
    expect(events.some((entry) => entry.event === "supervision.engine.bootstrap")).toBe(true);
    expect(events.at(-1)?.detail?.["state"]).toBe("skipped");
  });

  it("starts the engine, writes the marker and exposes the same instance", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);

    await writeRuntimeMarker(dir, bootMarker("live-run"));

    const engine = new FakeEngine();

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      now: () => NOW,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
      onCrash: () => undefined,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    hosts.push(result.host);

    expect(result.host.engine).toBe(engine);
    expect(engine.listenerCountAtStart).toBe(1);
    expect(result.host.pid).toBe(DEAD_PID);
    expect(result.host.bundlePath).toBe(bundle);
    expect(result.host.watchdog).toBe("unknown");

    const start = engine.lastStart;

    expect(start).not.toBeNull();
    if (start === null) return;

    expect(start.tokenDir).toBe(path.join(dir, "engine-token"));
    expect(start.spawnSpec.exePath).toBe(process.execPath);
    expect(start.spawnSpec.bundlePath).toBe(bundle);
    expect(start.spawnSpec.argvPrefix).toEqual([
      "server",
      "--ws-auth",
      "capability-token",
      "--ws-token-file",
    ]);
    expect(start.spawnSpec.cwd).toBe(dir);
    expect(start.spawnSpec.stdio).toBe("pipe");
    expect(start.spawnSpec.windowsHide).toBe(true);
    expect(start.spawnSpec.detached).toBe(false);
    expect(start.spawnSpec.env["ELECTRON_RUN_AS_NODE"]).toBe("1");
    // No home is chosen and no HARUYUKI_HOME is set (cleared before each test),
    // so the default under userData stands.
    expect(start.spawnSpec.env["HARUYUKI_HOME"]).toBe(path.join(dir, "engine-home"));
    expect(start.spawnSpec.env["NODE_OPTIONS"]).toBeUndefined();

    const read = await readRuntimeMarker(dir);

    expect(read.ok).toBe(true);
    if (!read.ok) return;

    expect(read.marker.instanceId).toBe("live-run");
    expect(read.marker.appVersion).toBe("0.1.0");
    expect(read.marker.engine).not.toBeNull();
    expect(read.marker.engine?.pid).toBe(DEAD_PID);
    expect(read.marker.engine?.bundlePath).toBe(bundle);
    expect(read.marker.engine?.exePath).toBe(process.execPath);
    expect(read.marker.engine?.tokenFile).toBe(path.join(dir, "engine-token", "engine-token"));
    expect(read.marker.engine?.port).toBeNull();
    expect(read.marker.engine?.watchdog).toBe("unknown");
    expect(read.marker.engine?.runToken).not.toBe("");
    expect(read.marker.engine?.startedAt).toBe(NOW.toISOString());
  });

  it("injects the watchdog with forward slashes and records it as active", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const watchdog = path.join(dir, "spawn-spec", "watchdog.cjs");

    await mkdir(path.dirname(watchdog), { recursive: true });
    await writeFile(watchdog, "// watchdog\n", "utf8");

    const engine = new FakeEngine();

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => watchdog,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    hosts.push(result.host);

    expect(result.host.watchdog).toBe("active");

    const nodeOptions = engine.lastStart?.spawnSpec.env["NODE_OPTIONS"];

    expect(nodeOptions).toBe(`--require "${watchdog.replaceAll("\\", "/")}"`);
    expect(nodeOptions).not.toContain("\\");
  });

  it("finds the core watchdog without an override", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const engine = new FakeEngine();

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(engine),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    hosts.push(result.host);

    expect(result.host.watchdog).toBe("active");

    const nodeOptions = engine.lastStart?.spawnSpec.env["NODE_OPTIONS"] ?? "";

    expect(nodeOptions).toContain("runtime/watchdog.cjs");
    expect(nodeOptions).not.toContain("\\");
  });

  it("returns start-failed, writes no engine marker and never throws", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const engine = new FakeEngine();

    engine.startError = new Error("spawn failed");

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
    });

    expect(result).toMatchObject({ ok: false, reason: "start-failed", detail: "spawn failed" });
    expect(engine.stopCalls).toBe(1);

    const read = await readRuntimeMarker(dir);

    expect(read.ok).toBe(false);
  });

  it("leaves the boot marker with engine null when the start fails", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);

    await writeRuntimeMarker(dir, bootMarker("failed-start-run"));

    const engine = new FakeEngine();

    engine.startError = new Error("spawn failed");

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
    });

    expect(result.ok).toBe(false);

    const read = await readRuntimeMarker(dir);

    expect(read.ok).toBe(true);
    if (!read.ok) return;

    expect(read.marker.instanceId).toBe("failed-start-run");
    expect(read.marker.engine).toBeNull();
  });

  it("refuses a second start while one host is live", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const engine = new FakeEngine();

    const first = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
    });

    expect(first.ok).toBe(true);
    if (!first.ok) return;

    hosts.push(first.host);

    const second = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(new FakeEngine()),
      resolveWatchdog: () => null,
    });

    expect(second).toEqual({ ok: false, reason: "already-started" });
    expect(engine.startCalls).toBe(1);
  });

  it("installs the P3 crash watcher when onCrash is supplied", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const engine = new FakeEngine();
    const crashes: string[] = [];

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
      onCrash: (record) => crashes.push(record.kind),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    hosts.push(result.host);

    engine.lastExit = { code: 1, signal: null };
    engine.emitState("failed");

    await vi.waitFor(() => expect(crashes).toEqual(["engine"]));

    expect(readCrashRecords(crashDirFor(dir))).toHaveLength(1);
  });

  it("puts a chosen home into HARUYUKI_HOME instead of the default", async () => {
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const chosen = path.join(dir, "chosen-home");
    const engine = new FakeEngine();

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineHomeDir: chosen,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    hosts.push(result.host);

    expect(engine.lastStart?.spawnSpec.env["HARUYUKI_HOME"]).toBe(chosen);
    // The rest of the spec is unchanged: only the home moves.
    expect(engine.lastStart?.spawnSpec.cwd).toBe(dir);
  });

  it("takes the home from the parent environment when no home was chosen", async () => {
    // This is how a launched shell is put on an existing home, and how "two
    // processes, one home" becomes reachable without a settings screen.
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const fromEnvironment = path.join(dir, "environment-home");
    const engine = new FakeEngine();

    process.env["HARUYUKI_HOME"] = fromEnvironment;

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    hosts.push(result.host);

    expect(engine.lastStart?.spawnSpec.env["HARUYUKI_HOME"]).toBe(fromEnvironment);
    // Only the state tree moves: the child still launches from `userData`.
    expect(engine.lastStart?.spawnSpec.cwd).toBe(dir);
  });

  it("prefers a chosen home over the parent environment", async () => {
    // The user's application-level choice is the more specific instruction, and
    // losing it to an inherited variable would silently move their state.
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const chosen = path.join(dir, "chosen-home");
    const engine = new FakeEngine();

    process.env["HARUYUKI_HOME"] = path.join(dir, "environment-home");

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineHomeDir: chosen,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    hosts.push(result.host);

    expect(engine.lastStart?.spawnSpec.env["HARUYUKI_HOME"]).toBe(chosen);
  });

  it("ignores a relative environment home instead of passing it to the child", async () => {
    // The child's cwd is the default home, not this process's cwd, so a relative
    // path names a directory the caller did not. It falls back to the default.
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const engine = new FakeEngine();

    process.env["HARUYUKI_HOME"] = "relative-home";

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    hosts.push(result.host);

    expect(engine.lastStart?.spawnSpec.env["HARUYUKI_HOME"]).toBe(path.join(dir, "engine-home"));
  });

  it("reports the home the failed spec carried", async () => {
    // The caller classifies a refused home from this value; re-deriving it there
    // could name a different directory than the one the engine refused.
    const dir = await tempDir();
    const bundle = await bundleIn(dir);
    const chosen = path.join(dir, "chosen-home");
    const engine = new FakeEngine();

    engine.startError = new Error("spawn failed");

    const result = await startEngineHost({
      userData: dir,
      appVersion: "0.1.0",
      bundlePath: bundle,
      engineHomeDir: chosen,
      engineFactory: () => asEngine(engine),
      resolveWatchdog: () => null,
    });

    expect(result).toMatchObject({ ok: false, reason: "start-failed", engineHome: chosen });
  });
});
