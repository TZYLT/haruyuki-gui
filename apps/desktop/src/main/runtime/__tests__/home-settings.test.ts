import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { HomeObservation, HomeProbe } from "@haruyuki/core";

import {
  HomeSettings,
  type HomeRestoreOutcome,
  type HomeSettingsDeps,
  type HomeStartOutcome,
} from "../home-settings.js";
import { readRuntimeState, writeRuntimeState } from "../state.js";

/** Every fixture root a case created, removed after the case ends. */
const roots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "haruyuki-home-settings-"));
  roots.push(root);

  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A candidate the discovery model may adopt. */
function readyObservation(): HomeObservation {
  return { entry: "directory", accessible: true, recognisable: true, claimed: false };
}

/** A new directory the engine would initialise but discovery does not offer. */
function emptyObservation(): HomeObservation {
  return { entry: "directory", accessible: true, recognisable: false, claimed: false };
}

/** A recognisable home another live process owns. */
function occupiedObservation(): HomeObservation {
  return { entry: "directory", accessible: true, recognisable: true, claimed: true };
}

/** A probe backed by a path-to-answer table; an unlisted path is a test bug. */
function probeOf(answers: Readonly<Record<string, HomeObservation>>): HomeProbe {
  return (home) => {
    const answer = answers[home];

    if (answer === undefined) throw new Error(`the test did not describe ${home}`);

    return answer;
  };
}

/** Build a service with the test's narrow overrides and inert defaults. */
function serviceOf(options: {
  readonly statePath: string;
  readonly defaultHome: string;
  readonly explicit: () => string | undefined;
  readonly remember: (home: string | undefined) => void;
  readonly start: (home: string) => Promise<HomeStartOutcome>;
  readonly restore?: (home: string) => Promise<HomeRestoreOutcome>;
  readonly closed?: () => boolean;
  readonly probe?: HomeProbe;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly osHomeDir?: string;
  readonly caseInsensitivePaths?: boolean;
  readonly onLog?: HomeSettingsDeps["onLog"];
}): HomeSettings {
  return new HomeSettings({
    statePath: options.statePath,
    defaultHome: options.defaultHome,
    explicit: options.explicit,
    remember: options.remember,
    start: options.start,
    restore: options.restore ?? (async () => ({ ok: true, state: "not-needed" })),
    closed: options.closed ?? (() => false),
    ...(options.probe === undefined ? {} : { probe: options.probe }),
    environment: options.environment ?? {},
    osHomeDir: options.osHomeDir ?? path.parse(options.defaultHome).root,
    ...(options.caseInsensitivePaths === undefined
      ? {}
      : { caseInsensitivePaths: options.caseInsensitivePaths }),
    ...(options.onLog === undefined ? {} : { onLog: options.onLog }),
  });
}

describe("resolving the current home", () => {
  it("keeps explicit, environment and default precedence", async () => {
    const root = await makeRoot();
    const fallback = path.join(root, "default");
    const fromEnvironment = path.join(root, "from-env");
    let explicit: string | undefined = path.join(root, "chosen");

    const service = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: fallback,
      explicit: () => explicit,
      remember: (home) => {
        explicit = home;
      },
      start: async () => ({ ok: true }),
      environment: { HARUYUKI_HOME: fromEnvironment },
    });

    expect(service.current()).toBe(explicit);

    explicit = undefined;
    expect(service.current()).toBe(fromEnvironment);
  });

  it("ignores a relative environment value instead of resolving it against the shell", async () => {
    const root = await makeRoot();
    const fallback = path.join(root, "default");

    const service = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: fallback,
      explicit: () => undefined,
      remember: () => undefined,
      start: async () => ({ ok: true }),
      environment: { HARUYUKI_HOME: "relative/home" },
    });

    expect(service.current()).toBe(fallback);
  });
});

describe("discovering candidates without enabling one", () => {
  it("offers the standard terminal home while keeping the current home active", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const standard = path.join(root, ".haruyuki");
    let explicit: string | undefined;

    const service = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: current,
      explicit: () => explicit,
      remember: (home) => {
        explicit = home;
      },
      start: async () => ({ ok: true }),
      osHomeDir: root,
      probe: probeOf({
        [current]: emptyObservation(),
        [standard]: readyObservation(),
      }),
    });

    const discovery = await service.discover();

    expect(discovery.current).toEqual({ path: current, status: "unrecognised" });
    expect(discovery.standard).toMatchObject({
      origin: "standard",
      path: standard,
      status: "ready",
      isCurrent: false,
      adoptable: true,
    });
    expect(explicit).toBeUndefined();
  });

  it("omits a relative standard home instead of inspecting the wrong directory", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");

    const service = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: current,
      explicit: () => undefined,
      remember: () => undefined,
      start: async () => ({ ok: true }),
      osHomeDir: root,
      environment: { HARUYUKI_HOME: "relative/home" },
      probe: probeOf({ [current]: emptyObservation() }),
    });

    const discovery = await service.discover();

    expect(discovery.standard).toBeNull();
  });
});

describe("adopting a confirmed candidate", () => {
  it("starts before it remembers and writes the choice", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const standard = path.join(root, ".haruyuki");
    const statePath = path.join(root, "runtime-state.json");
    let explicit: string | undefined;
    const seen: { explicit?: string | undefined; engineHomeDir?: string | undefined } = {};

    const service = serviceOf({
      statePath,
      defaultHome: current,
      explicit: () => explicit,
      remember: (home) => {
        explicit = home;
      },
      start: async () => {
        seen.explicit = explicit;
        seen.engineHomeDir = (await readRuntimeState(statePath)).state.engineHomeDir;

        return { ok: true };
      },
      osHomeDir: root,
      probe: probeOf({
        [current]: emptyObservation(),
        [standard]: readyObservation(),
      }),
    });

    await service.discover();

    await expect(service.adopt(standard)).resolves.toEqual({
      ok: true,
      home: standard,
      persisted: true,
    });

    // Neither half happened before the start succeeded.
    expect(seen.explicit).toBeUndefined();
    expect(seen.engineHomeDir).toBeUndefined();
    expect(explicit).toBe(standard);
    await expect(readRuntimeState(statePath)).resolves.toMatchObject({
      state: { engineHomeDir: standard },
    });
  });

  it("refuses a candidate discovery did not offer and never starts it", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const standard = path.join(root, ".haruyuki");
    const stranger = path.join(root, "stranger");
    const start = vi.fn(async () => ({ ok: true }) as HomeStartOutcome);
    let explicit: string | undefined;

    const service = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: current,
      explicit: () => explicit,
      remember: (home) => {
        explicit = home;
      },
      start,
      osHomeDir: root,
      probe: probeOf({
        [current]: emptyObservation(),
        [standard]: occupiedObservation(),
      }),
    });

    await service.discover();

    await expect(service.adopt(stranger)).resolves.toMatchObject({
      ok: false,
      reason: "refused",
      refusal: "not-offered",
      home: current,
    });
    await expect(service.adopt(standard)).resolves.toMatchObject({
      ok: false,
      reason: "refused",
      refusal: "occupied",
      home: current,
    });
    expect(start).not.toHaveBeenCalled();
    expect(explicit).toBeUndefined();
  });

  it("rolls an adopted candidate back when its setting cannot be saved", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const standard = path.join(root, ".haruyuki");
    const blocker = path.join(root, "not-a-directory");
    const statePath = path.join(blocker, "runtime-state.json");
    const restore = vi.fn(async (_home: string) => ({ ok: true, state: "restored" }) as const);
    let explicit: string | undefined;

    await writeFile(blocker, "x", "utf8");

    const service = serviceOf({
      statePath,
      defaultHome: current,
      explicit: () => explicit,
      remember: (home) => {
        explicit = home;
      },
      start: async () => ({ ok: true }),
      restore,
      osHomeDir: root,
      probe: probeOf({
        [current]: emptyObservation(),
        [standard]: readyObservation(),
      }),
    });

    await service.discover();

    await expect(service.adopt(standard)).resolves.toMatchObject({
      ok: false,
      reason: "save-failed",
      home: current,
      restored: "restored",
      detail: expect.any(String),
    });
    expect(explicit).toBeUndefined();
    expect(restore).toHaveBeenCalledWith(current);
  });

  it("refuses an adoption before any discovery has run", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");

    const service = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: current,
      explicit: () => undefined,
      remember: () => undefined,
      start: async () => ({ ok: true }),
    });

    await expect(service.adopt(path.join(root, "candidate"))).resolves.toMatchObject({
      ok: false,
      reason: "refused",
      refusal: "not-offered",
    });
  });
});

describe("recovering from an occupied home", () => {
  it("starts an empty directory that discovery would not adopt", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const empty = path.join(root, "empty");
    const statePath = path.join(root, "runtime-state.json");
    const start = vi.fn(async () => ({ ok: true }) as HomeStartOutcome);
    let explicit: string | undefined;

    await mkdir(empty);

    const service = serviceOf({
      statePath,
      defaultHome: current,
      explicit: () => explicit,
      remember: (home) => {
        explicit = home;
      },
      start,
    });

    await expect(service.recover(empty)).resolves.toEqual({
      ok: true,
      home: empty,
      persisted: true,
    });
    expect(start).toHaveBeenCalledWith(empty);
    expect(explicit).toBe(empty);
    await expect(readRuntimeState(statePath)).resolves.toMatchObject({
      state: { engineHomeDir: empty },
    });
  });

  it("refuses the directory already in use, under the configured case rule", async () => {
    const root = await makeRoot();
    const current = path.join(root, "Current");
    const start = vi.fn(async () => ({ ok: true }) as HomeStartOutcome);

    const insensitive = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: current,
      explicit: () => current,
      remember: () => undefined,
      start,
      caseInsensitivePaths: true,
    });

    await expect(insensitive.recover(current.toUpperCase())).resolves.toMatchObject({
      ok: false,
      reason: "refused",
      refusal: "already-current",
    });
    expect(start).not.toHaveBeenCalled();

    const sensitive = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: current,
      explicit: () => current,
      remember: () => undefined,
      start,
      caseInsensitivePaths: false,
    });

    // On a case-sensitive host those are two directories, so the second one is
    // allowed to start; on a case-insensitive host the rule above refuses it.
    await expect(sensitive.recover(current.toUpperCase())).resolves.toMatchObject({ ok: true });
  });

  it("rejects a relative recovery path", async () => {
    const root = await makeRoot();

    const service = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: path.join(root, "current"),
      explicit: () => undefined,
      remember: () => undefined,
      start: async () => ({ ok: true }),
    });

    await expect(service.recover("relative/home")).rejects.toBeInstanceOf(TypeError);
  });
});

describe("closing and concurrent changes", () => {
  it("does not start a candidate after the shell is already closing", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const start = vi.fn(async () => ({ ok: true }) as HomeStartOutcome);

    const service = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: current,
      explicit: () => current,
      remember: () => undefined,
      start,
      closed: () => true,
    });

    await expect(service.recover(path.join(root, "candidate"))).resolves.toEqual({
      ok: false,
      reason: "closed",
      home: current,
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("does not persist or remember a trial that finished as the shell closes", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const candidate = path.join(root, "candidate");
    const statePath = path.join(root, "runtime-state.json");
    const remember = vi.fn();
    let closed = false;

    const service = serviceOf({
      statePath,
      defaultHome: current,
      explicit: () => current,
      remember,
      start: async () => {
        closed = true;

        return { ok: true };
      },
      closed: () => closed,
    });

    await expect(service.recover(candidate)).resolves.toEqual({
      ok: false,
      reason: "closed",
      home: current,
    });
    expect(remember).not.toHaveBeenCalled();
    await expect(readFile(statePath, "utf8")).rejects.toBeDefined();
  });

  it("serialises two home changes that arrive together", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const first = path.join(root, "first");
    const second = path.join(root, "second");
    const starts: string[] = [];
    let releaseFirst: (() => void) | undefined;
    let markFirstStarted: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let explicit: string | undefined = current;

    const service = serviceOf({
      statePath: path.join(root, "runtime-state.json"),
      defaultHome: current,
      explicit: () => explicit,
      remember: (home) => {
        explicit = home;
      },
      start: async (home) => {
        starts.push(home);
        if (home === first) {
          markFirstStarted?.();
          await firstGate;
        }

        return { ok: true };
      },
    });

    const one = service.recover(first);
    await firstStarted;
    const two = service.recover(second);

    expect(starts).toEqual([first]);
    releaseFirst?.();

    await one;
    await two;

    // The second start waits for the first trial to finish rather than stopping
    // the child the first one just started.
    expect(starts).toEqual([first, second]);
    expect(explicit).toBe(second);
  });
});

describe("failure handling", () => {
  it("restores the old selection and writes nothing when the start fails", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const candidate = path.join(root, "candidate");
    const statePath = path.join(root, "runtime-state.json");
    let explicit: string | undefined = current;
    const remember = vi.fn((home: string | undefined) => {
      explicit = home;
    });
    const restore = vi.fn(async (_home: string) => ({ ok: true, state: "restored" }) as const);

    const service = serviceOf({
      statePath,
      defaultHome: current,
      explicit: () => explicit,
      remember,
      start: async (home) => {
        // Simulate a start path that selected first and reported afterwards.
        explicit = home;

        return {
          ok: false,
          failure: { kind: "home-in-use", detail: "held by another process", homeDir: home },
        };
      },
      restore,
    });

    await expect(service.recover(candidate)).resolves.toMatchObject({
      ok: false,
      reason: "start-failed",
      failure: { kind: "home-in-use", detail: "held by another process", homeDir: candidate },
      home: current,
      restored: "restored",
    });
    expect(explicit).toBe(current);
    expect(remember).toHaveBeenLastCalledWith(current);
    expect(restore).toHaveBeenCalledWith(current);
    await expect(readFile(statePath, "utf8")).rejects.toBeDefined();
  });

  it("reports a failed restore instead of claiming the old home is usable", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const candidate = path.join(root, "candidate");
    const onLog = vi.fn();

    const service = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: current,
      explicit: () => current,
      remember: () => undefined,
      start: async (home) => ({
        ok: false,
        failure: { kind: "home-in-use", detail: "held", homeDir: home },
      }),
      restore: async () => ({ ok: false, detail: "the old engine would not start" }),
      onLog,
    });

    await expect(service.recover(candidate)).resolves.toMatchObject({
      ok: false,
      reason: "start-failed",
      home: current,
      restored: "failed",
      restoreDetail: "the old engine would not start",
    });
    expect(onLog).toHaveBeenCalledWith("runtime.home.restore", {
      home: current,
      detail: "the old engine would not start",
    });
  });

  it("turns a thrown start into a failure value", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");

    const service = serviceOf({
      statePath: path.join(root, "state.json"),
      defaultHome: current,
      explicit: () => current,
      remember: () => undefined,
      start: async () => {
        throw new Error("spawn refused");
      },
    });

    await expect(service.recover(path.join(root, "candidate"))).resolves.toMatchObject({
      ok: false,
      reason: "start-failed",
      failure: { kind: "start-failed", detail: "spawn refused" },
      home: current,
    });
  });

  it("rolls the trial runtime back when the state write fails", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const candidate = path.join(root, "candidate");
    const blocker = path.join(root, "not-a-directory");
    const statePath = path.join(blocker, "runtime-state.json");
    let explicit: string | undefined = current;
    const onLog = vi.fn();
    const restore = vi.fn(async (_home: string) => ({ ok: true, state: "restored" }) as const);

    await writeFile(blocker, "x", "utf8");

    const service = serviceOf({
      statePath,
      defaultHome: current,
      explicit: () => explicit,
      remember: (home) => {
        explicit = home;
      },
      start: async () => ({ ok: true }),
      restore,
      onLog,
    });

    const result = await service.recover(candidate);

    expect(result).toMatchObject({
      ok: false,
      reason: "save-failed",
      home: current,
      restored: "restored",
      detail: expect.any(String),
    });
    expect(explicit).toBe(current);
    expect(restore).toHaveBeenCalledWith(current);
    expect(onLog).toHaveBeenCalledWith(
      "runtime.home.persist",
      expect.objectContaining({ home: candidate }),
    );
  });

  it("reports a failed restore after a save failure instead of calling the old home kept", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const candidate = path.join(root, "candidate");
    const blocker = path.join(root, "not-a-directory");
    const statePath = path.join(blocker, "runtime-state.json");

    await writeFile(blocker, "x", "utf8");

    const service = serviceOf({
      statePath,
      defaultHome: current,
      explicit: () => current,
      remember: () => undefined,
      start: async () => ({ ok: true }),
      restore: async () => ({ ok: false, detail: "the old engine would not start" }),
    });

    await expect(service.recover(candidate)).resolves.toMatchObject({
      ok: false,
      reason: "save-failed",
      home: current,
      restored: "failed",
      restoreDetail: "the old engine would not start",
    });
  });

  it("merges the choice into state without discarding other fields", async () => {
    const root = await makeRoot();
    const current = path.join(root, "current");
    const candidate = path.join(root, "candidate");
    const statePath = path.join(root, "runtime-state.json");

    await writeRuntimeState(statePath, {
      stateVersion: 1,
      lastAppVersion: "1.2.3",
      lastVerifiedAt: "2026-01-01T00:00:00.000Z",
      lastResult: "ok",
      externalEngineDir: path.join(root, "elsewhere"),
    });

    const service = serviceOf({
      statePath,
      defaultHome: current,
      explicit: () => undefined,
      remember: () => undefined,
      start: async () => ({ ok: true }),
    });

    await service.recover(candidate);

    await expect(readRuntimeState(statePath)).resolves.toMatchObject({
      state: {
        lastAppVersion: "1.2.3",
        lastResult: "ok",
        externalEngineDir: path.join(root, "elsewhere"),
        engineHomeDir: candidate,
      },
    });
  });
});
