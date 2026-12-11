/**
 * The entry gate: when a start may run and what the window answers about where
 * it is connected.
 *
 * The real start leg forks a child and resolves an engine, so this file never
 * reaches it: the cases pin the gate's own rules -- one start at a time, nothing
 * after teardown, no restart unless a retry asks -- and the connection snapshot
 * built from the lifecycle cells. The fork itself is tested beside the start
 * module and through the controller's own cases.
 */

import { describe, expect, it } from "vitest";

import type { ControllerOptions } from "../controller-contract.js";
import type { HomeSelection } from "../controller-home-selection.js";
import { createEntryStart, type EntryStartRuntime } from "../controller-entry-start.js";
import type { ShellLog } from "../log.js";
import type { StatusMessage } from "../panel-messages.js";
import { canonicalHomeKey } from "../settings-first-tier.js";

/** A log that records nothing; no case here asserts on it. */
const log: ShellLog = {
  write: () => undefined,
  event: () => undefined,
  failure: () => undefined,
  show: () => undefined,
  droppedLines: 0,
};

/** The shell answers the start leg reads when it is built. */
function options(state: ControllerOptions["status"]["state"]): ControllerOptions {
  return {
    extensionPath: "/extension",
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
    storageRoot: "/storage",
    ensureDirectory: () => undefined,
    toFileUri: (absPath) => ({ toString: () => `file://${absPath}` }),
    locale: "en",
    folders: [],
    homeDir: "/home",
    env: {},
    settings: { read: async () => undefined, write: async () => undefined },
    log,
    status: {
      state,
      set: () => undefined,
      apply: () => undefined,
    },
    createPanel: () => {
      throw new Error("no panel is built by this test");
    },
  };
}

/** The home cursor as the gate sees it, with only the trial flag under test. */
function home(transitioning = false, onLoad: () => void = () => undefined): HomeSelection {
  const runtime = {
    started: () => false,
    setStarted: () => undefined,
    starting: () => null,
    setStarting: () => undefined,
  };

  return {
    path: () => "/engine/home",
    served: () => "/engine/home",
    initial: () => "/engine/home",
    transitioning: () => transitioning,
    unavailable: () => false,
    ensureLoaded: async () => {
      onLoad();
    },
    inspect: async () => ({
      current: { path: "/engine/home", status: "ready" },
      standard: null,
      picked: null,
    }),
    select: async () => ({ kind: "kept", reason: "cancelled", home: "/engine/home" }),
    takeOver: async () => ({ kind: "kept", reason: "not-configured", home: "/engine/home" }),
    runtime,
  };
}

/** The lifecycle cells the gate reads, all under the case's control. */
interface Cells {
  phase: ReturnType<EntryStartRuntime["phase"]>;
  started: boolean;
  pending: Promise<void> | null;
  loads: number;
}

/** One gate over the given cells and home cursor. */
function gate(
  cells: Cells,
  state: ControllerOptions["status"]["state"],
  lastStatus: () => StatusMessage | null = () => null,
  transitioning = false,
): ReturnType<typeof createEntryStart> {
  return createEntryStart({
    log,
    options: options(state),
    // The gate never reaches the child in these cases; the fork itself is the
    // start module's subject, and the controller's own cases cover it end to end.
    core: { stop: async () => undefined } as never,
    conversation: { resolve: async () => undefined },
    paths: {
      userData: "/storage/user-data",
      logs: "/storage/logs",
      cache: "/storage/cache",
      temp: "/storage/temp",
    },
    capabilities: {
      canNotify: false,
      canPopout: false,
      canFloat: false,
      canOpenExternal: false,
      canPickFiles: false,
      canReadDroppedFiles: false,
    },
    home: home(transitioning, () => {
      cells.loads += 1;
    }),
    runtime: {
      phase: () => cells.phase,
      setPhase: (value) => {
        cells.phase = value;
      },
      starting: () => cells.pending,
      setStarting: (value) => {
        cells.pending = value;
      },
      coreStarted: () => cells.started,
      setCoreStarted: (value) => {
        cells.started = value;
      },
    },
    nextGeneration: () => 1,
    generation: () => 7,
    postStatus: () => undefined,
    lastStatus,
    isClosed: () => cells.phase === "closed",
    notifyWorkspace: () => undefined,
  });
}

describe("the start gate", () => {
  it("joins the start already in flight", async () => {
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cells: Cells = { phase: "started", started: false, pending, loads: 0 };
    const entry = gate(cells, "starting");

    const joined = entry.startForEntry();

    expect(joined).toBe(pending);

    release();
    await joined;
  });

  it("does nothing after teardown", async () => {
    const cells: Cells = { phase: "closed", started: false, pending: null, loads: 0 };

    await expect(gate(cells, "failed").startForEntry()).resolves.toBeUndefined();
    expect(cells.loads).toBe(0);
  });

  it("does not restart a started child unless a retry is asked", async () => {
    const cells: Cells = { phase: "started", started: true, pending: null, loads: 0 };

    await expect(gate(cells, "connected").startForEntry()).resolves.toBeUndefined();
  });
});

describe("the connection snapshot", () => {
  it("names the served home and the current generation once connected", () => {
    const cells: Cells = { phase: "started", started: true, pending: null, loads: 0 };

    expect(gate(cells, "connected").workspaceConnection()).toEqual({
      home: canonicalHomeKey("/engine/home"),
      generation: 7,
      phase: "connected",
    });
  });

  it("reports starting while the child is not up yet", () => {
    const cells: Cells = { phase: "started", started: false, pending: null, loads: 0 };

    expect(gate(cells, "connected").workspaceConnection().phase).toBe("starting");
  });

  it("reports starting during a trial and hides the stale failure detail", () => {
    const cells: Cells = { phase: "started", started: true, pending: null, loads: 0 };
    const last = (): StatusMessage => ({
      kind: "status",
      phase: "failed",
      failure: { kind: "start-failed", detail: "the old home failed" },
    });

    expect(gate(cells, "failed", last, true).workspaceConnection()).toEqual({
      home: canonicalHomeKey("/engine/home"),
      generation: 7,
      phase: "starting",
    });
  });

  it("passes the failure detail through when no trial is running", () => {
    const cells: Cells = { phase: "started", started: false, pending: null, loads: 0 };
    const last = (): StatusMessage => ({
      kind: "status",
      phase: "failed",
      failure: { kind: "start-failed", detail: "the engine is missing" },
    });

    expect(gate(cells, "failed", last).workspaceConnection()).toMatchObject({
      phase: "failed",
      detail: "the engine is missing",
    });
  });
});
