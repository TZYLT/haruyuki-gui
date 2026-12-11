/**
 * Building the spawn spec for a start, outside the controller.
 *
 * The spec is the contract between this shell and the engine child: the
 * environment is complete, `HARUYUKI_HOME` is the home the start was given, and
 * the watchdog preload is the one flag the child may not lose. None of that is a
 * decision the controller makes, so it lives here; the controller only reports the
 * refusal when the files the spec names are not there.
 *
 * The filesystem and Electron reads are injected exactly once: `app.getPath` is
 * real, `existsSync` is real, and both live inside this module so a test can drive
 * the controller without an Electron process.
 */

import { existsSync } from "node:fs";
import path from "node:path";

import { app } from "electron";

import type { EngineSpawnSpec } from "@haruyuki/core";

import type { RuntimeFailure } from "../../shared/runtime.js";
import { desktopPaths, buildSpawnSpec, ensurePaths } from "../host-port.js";

/** What the spec build needs from the runtime's layout. */
export interface SpecBuildDeps {
  /** `app.getAppPath()`, which the dev bundle search is rooted at. */
  readonly appPath: string;
  /** The watchdog preload the child is started with. */
  readonly watchdogPath: string;
  /** The directory a failed build is reported against. */
  readonly logsDir: string;
}

/**
 * Build a spec against the real layout; `buildSpawnSpec` owns the shape.
 *
 * @param deps the layout facts
 * @param bundlePath the bundle to spawn
 * @param home the engine home, or `undefined` for the documented default
 * @returns the spec, or the failure the page shows when a file is missing
 */
export async function buildSpecFor(
  deps: SpecBuildDeps,
  bundlePath: string,
  home: string | undefined,
): Promise<
  | { readonly ok: true; readonly spec: EngineSpawnSpec }
  | { readonly ok: false; readonly failure: RuntimeFailure }
> {
  const paths = desktopPaths((name) => app.getPath(name as Parameters<typeof app.getPath>[0]));

  await ensurePaths(paths);

  const built = await buildSpawnSpec(
    { bundlePath, watchdogPath: deps.watchdogPath },
    paths,
    existsSync,
    deps.appPath,
    home,
  );

  if (!built.ok) {
    return {
      ok: false,
      failure: {
        kind: "start-failed",
        detail: built.reason,
        engineDir: path.dirname(bundlePath),
        logPath: deps.logsDir,
      },
    };
  }

  return { ok: true, spec: built.spec };
}
