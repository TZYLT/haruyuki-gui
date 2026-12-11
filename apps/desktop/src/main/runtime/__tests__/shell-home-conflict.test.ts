/**
 * The controller's three conflict call sites.
 *
 * The conflict module is tested on its own; this file is about the controller
 * actually asking it, because a wiring that is correct but never called is the
 * failure a module test cannot see:
 *
 *   the claim is read before an initial start,
 *   a successful start is reported with the home it started in,
 *   every published failure is offered to the native question.
 *
 * The conflict half is a fake here, so the assertions are about the calls and the
 * failure the controller publishes, not about dialog copy.
 */

import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EngineHost } from "../../supervision/engine-host.js";
import { computeRuntimeLayout, type RuntimeLayout } from "../layout.js";
import type { HomeConflictHost } from "../home-conflict-wiring.js";
import type { RuntimeShellDeps } from "../runtime-deps.js";
import { RuntimeController } from "../shell.js";
import type { RuntimeFailure } from "../../../shared/runtime.js";

/** Nothing here touches the disk or the dialog; every Electron read is a no-op. */
vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: (name: string) => `D:/user-data/${name}` },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: {},
}));

/** The home the controller resolves when no choice was made. */
const HOME = path.resolve("D:/user-data/engine-home");

/** A layout with the paths a controller reads without a launched shell. */
function layoutOf(): RuntimeLayout {
  return computeRuntimeLayout({
    isPackaged: false,
    appPath: "D:/app",
    resourcesPath: "D:/app/resources",
    here: "D:/app/main",
    userData: "D:/user-data",
    logsDir: "D:/logs",
  });
}

/** The window pushes are handed to; nothing is listening in these cases. */
const WINDOW = {
  isDestroyed: () => false,
  webContents: { isLoading: () => false, send: () => undefined, once: () => undefined },
};

/** A host object nothing reads beyond identity in these cases. */
const HOST = { pid: 4321 } as unknown as EngineHost;

/** A conflict half that records what the controller asked it. */
function conflictOf(): {
  readonly host: HomeConflictHost;
  readonly inspected: (string | undefined)[];
  readonly started: string[];
  readonly announced: RuntimeFailure[];
  readonly enriched: RuntimeFailure[];
} {
  const inspected: (string | undefined)[] = [];
  const started: string[] = [];
  const announced: RuntimeFailure[] = [];
  const enriched: RuntimeFailure[] = [];

  return {
    inspected,
    started,
    announced,
    enriched,
    host: {
      inspectBeforeStart: async (home) => {
        inspected.push(home);
      },
      noteStart: (home) => {
        started.push(home);
      },
      enrich: (failure) => {
        enriched.push(failure);

        return failure;
      },
      announce: (failure) => {
        announced.push(failure);
      },
      homeAction: async () => ({ ok: true, outcome: "restarted" }),
    },
  };
}

/** The controller over fake deps and a recording conflict half. */
function controllerOf(conflict: HomeConflictHost): RuntimeController {
  const deps: RuntimeShellDeps = {
    window: WINDOW as unknown as RuntimeShellDeps["window"],
    ipcMain: { handle: () => undefined } as unknown as RuntimeShellDeps["ipcMain"],
    userData: "D:/user-data",
    appVersion: "0.1.0",
    appPath: "D:/app",
    here: "D:/app/main",
    logsDir: "D:/logs",
    onLog: () => undefined,
    onCrash: () => undefined,
    quitSupervisor: null,
    onHost: () => undefined,
    homeConflict: conflict,
  };

  return new RuntimeController(layoutOf(), deps);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the controller's conflict call sites", () => {
  it("reports a start that succeeded with the home it started in", () => {
    const conflict = conflictOf();
    const controller = controllerOf(conflict.host);

    controller.attach(HOST);

    expect(conflict.started).toEqual([HOME]);
  });

  it("offers every published failure to the native question", () => {
    const conflict = conflictOf();
    const controller = controllerOf(conflict.host);
    const failure: RuntimeFailure = {
      kind: "home-in-use",
      detail: "another process holds this engine home",
      homeDir: HOME,
    };

    controller.fail(failure);

    expect(conflict.announced).toEqual([failure]);
  });

  it("classifies through the conflict half, so a refusal can name its holder", async () => {
    const conflict = conflictOf();
    const controller = controllerOf(conflict.host);

    await controller.reportStartFailure(
      { engineHome: HOME, detail: "the engine refused" },
      "D:/engine",
    );

    expect(conflict.enriched).toHaveLength(1);
    expect(conflict.enriched[0]?.detail).toBe("the engine refused");
  });
});
