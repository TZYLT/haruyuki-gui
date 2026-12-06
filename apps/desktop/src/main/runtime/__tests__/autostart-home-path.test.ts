/**
 * The autostart seam's home boundary: which string reaches the plan's resolver.
 *
 * The plan resolves a home to a real path and hashes it into a task name, so the
 * value it accepts has to be a filesystem path. The window's published draft
 * scope names its home by an opaque token instead -- `dh-` and sixteen hex
 * characters, derived from the home a child was started with -- and the
 * composition used to hand that token over. These cases drive the real
 * composition entry (`createDesktopAutostartHost`) with this process's own
 * `realpath` and a fake `schtasks` runner: a read registers nothing, and no case
 * reaches Electron or a machine.
 *
 * Two properties are asserted. The plan never receives a token: when this
 * process has no recorded path for the activation it is publishing, the answer is
 * "no home", not a path derived from the token. And a record belongs to exactly
 * one activation: a previous home, a previous generation of this home, and a
 * runtime that was reset all answer no path -- there is no nearest-answer
 * fallback.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it } from "vitest";

import { createDesktopAutostartHost, publishedHomePathForAutostart } from "../autostart-wiring.js";
import {
  installDraftHomeRuntime,
  noteDraftHomeCommit,
  noteDraftHomeReady,
  publishedDraftHome,
  publishedDraftHomePath,
  resetDraftHomeRuntime,
} from "../draft-home-runtime.js";

/** User-data roots created by these cases, removed after each test. */
const roots: string[] = [];

/** One fake runner: records its calls and answers "no such task". */
interface Recorder {
  readonly calls: string[][];
  readonly writes: string[];
}

/** Install the draft-home cell over a throwaway user-data root. */
function installCell(recorder: Recorder): string {
  const root = mkdtempSync(join(tmpdir(), "autostart-home-path-"));

  roots.push(root);
  installDraftHomeRuntime(
    {
      userData: root,
      window: { webContents: {} } as unknown as BrowserWindow,
      onLog: () => undefined,
    },
    () => ({ phase: "starting", appVersion: "test" }),
  );

  return root;
}

/** An empty recorder. */
function recorder(): Recorder {
  return { calls: [], writes: [] };
}

/** The production composition over a fake runner and this process's `realpath`. */
function hostOver(userDataDir: string, record: Recorder) {
  return createDesktopAutostartHost({
    runner: (args) => {
      record.calls.push([...args]);

      return { code: 1, stdout: "", stderr: "ERROR: The system cannot find the file specified." };
    },
    writeLauncher: (path) => {
      record.writes.push(path);
    },
    platform: "win32",
    userDataDir,
    resolveRealPath: (path) => realpathSync.native(path),
    electronExecutable: "C:\\Program Files\\Haruyuki\\Haruyuki.exe",
    engineEntry: "C:\\Program Files\\Haruyuki\\resources\\app.asar\\engine\\haruyuki.js",
  });
}

/** A directory this case can publish as a home. */
function homeUnder(root: string, name: string): string {
  const home = join(root, name);

  mkdirSync(home, { recursive: true });

  return home;
}

afterEach(() => {
  resetDraftHomeRuntime();
  while (roots.length > 0) {
    rmSync(roots.pop() as string, { recursive: true, force: true });
  }
});

describe("the autostart home boundary", () => {
  it("never probes a path derived from the home token", async () => {
    const record = recorder();
    const userData = installCell(record);
    const home = homeUnder(userData, "engine-home");

    noteDraftHomeReady(home);

    const scope = publishedDraftHome();

    expect(scope?.home).toMatch(/^dh-[0-9a-f]{16}$/);

    const view = await hostOver(userData, record).readAutostartState();

    // The plan was handed the recorded directory, and no query mentions the token.
    expect(view.home).toBe(realpathSync.native(home));
    expect(view.reason ?? "").not.toContain("ENOENT");
    expect(JSON.stringify(record.calls)).not.toContain(scope?.home ?? "");
  });

  it("reports no home, and registers nothing, when no path is recorded", async () => {
    const record = recorder();
    const userData = installCell(record);
    const host = hostOver(userData, record);

    const view = await host.readAutostartState();

    expect(view.home).toBe("");
    expect(view.enabled).toBe(false);
    expect(view.reason ?? "").toContain("No engine home is open");

    const written = await host.setAutostart(true);

    expect(written.home).toBe("");
    expect(record.writes).toEqual([]);
    expect(record.calls).toEqual([]);
  });
});

describe("the published home path record", () => {
  it("answers the absolute path the current activation was published with", () => {
    const userData = installCell(recorder());
    const home = homeUnder(userData, "engine-home");

    noteDraftHomeReady(home);

    expect(publishedHomePathForAutostart()).toBe(home);
  });

  it("answers no path after the runtime cell is dropped", async () => {
    const record = recorder();
    const userData = installCell(record);

    noteDraftHomeReady(homeUnder(userData, "engine-home"));
    expect(publishedHomePathForAutostart()).not.toBeNull();

    resetDraftHomeRuntime();

    expect(publishedHomePathForAutostart()).toBeNull();

    const view = await hostOver(userData, record).readAutostartState();

    expect(view.home).toBe("");
    expect(view.reason ?? "").toContain("No engine home is open");
  });

  it("never answers the previous home after a committed switch", () => {
    const userData = installCell(recorder());
    const first = homeUnder(userData, "engine-home-one");
    const second = homeUnder(userData, "engine-home-two");

    noteDraftHomeReady(first);
    const firstScope = publishedDraftHome();

    noteDraftHomeCommit(second);

    expect(firstScope).not.toBeNull();
    expect(publishedHomePathForAutostart()).toBe(second);
    // The scope the window still holds names the home it left.
    expect(publishedDraftHomePath(firstScope ?? undefined)).toBeNull();
  });

  it("answers a path only for the generation that published it", () => {
    const userData = installCell(recorder());
    const home = homeUnder(userData, "engine-home");
    const other = homeUnder(userData, "other");

    noteDraftHomeReady(home);
    const first = publishedDraftHome();

    noteDraftHomeCommit(other);
    noteDraftHomeCommit(home);
    const second = publishedDraftHome();

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second?.generation).not.toBe(first?.generation);
    expect(publishedDraftHomePath(second ?? undefined)).toBe(home);
    expect(publishedDraftHomePath(first ?? undefined)).toBeNull();
  });

  it("keeps the previous home's path across a failed trial and a rollback", () => {
    const userData = installCell(recorder());
    const first = homeUnder(userData, "engine-home-one");
    const trial = homeUnder(userData, "engine-home-two");

    noteDraftHomeReady(first);

    // A trial's ready runs while the first home is still in force.
    noteDraftHomeReady(trial);

    // The trial failed and the shell put the previous choice back.
    noteDraftHomeCommit(first);

    expect(publishedDraftHomePath()).toBe(first);
    expect(publishedHomePathForAutostart()).not.toBe(trial);
  });

  it("drops a committed activation's path when the home it named is replaced", () => {
    const userData = installCell(recorder());
    const first = homeUnder(userData, "engine-home-one");
    const second = homeUnder(userData, "engine-home-two");

    noteDraftHomeReady(first);
    noteDraftHomeCommit(second);

    const abandoned = publishedDraftHome();

    expect(publishedHomePathForAutostart()).toBe(second);

    // Going back to the first home is a new activation of it, not a revival of
    // the scope the window carried: the abandoned one stays unreadable, and the
    // path answered now is the one the new activation published.
    noteDraftHomeCommit(first);

    expect(abandoned).not.toBeNull();
    expect(publishedDraftHomePath(abandoned ?? undefined)).toBeNull();
    expect(publishedHomePathForAutostart()).toBe(first);
    expect(publishedHomePathForAutostart()).not.toBe(second);
  });

  it("records no path for a value that is not an absolute path", async () => {
    const record = recorder();
    const userData = installCell(record);

    noteDraftHomeReady("dh-0123456789abcdef");

    expect(publishedDraftHome()?.home).toMatch(/^dh-/);
    expect(publishedDraftHomePath()).toBeNull();
    expect(publishedHomePathForAutostart()).toBeNull();

    const view = await hostOver(userData, record).readAutostartState();

    expect(view.home).toBe("");
    expect(view.reason ?? "").toContain("No engine home is open");
  });
});
