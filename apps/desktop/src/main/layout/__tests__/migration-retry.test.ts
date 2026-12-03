/**
 * The production entry for a layout migration that could not finish at boot.
 *
 * The defect this suite pins
 *   `createLayoutWiring` already reported a migration it could not complete and
 *   offered `retry()` on the report, but production only read `.channel`. A
 *   recoverable failure therefore meant "recovered never": the window kept
 *   serving the document that was loaded, the only retry was the user's next
 *   launch, and a single boot log line was the whole trace.
 *
 * Two halves, two kinds of evidence
 *   The timeline half is driven with a fake report: one backoff, one attempt,
 *   one log line, and nothing re-armed. It would be invisible against a real
 *   store, where the timing is the only claim.
 *   The document half uses a real directory and the real store, because the
 *   claims are about the file: an I/O failure finished by the retry, a newer
 *   build's document left untouched, a damaged one never overwritten, and --
 *   the case the whole revision guard exists for -- a user write that lands
 *   while the retry is in flight never replaced by the document it was about to
 *   migrate.
 */

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { layoutPath } from "@haruyuki/core";
import type { Frame, LayoutDoc, LayoutSnapshotBody } from "@haruyuki/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PURE_SAMPLE_LAYOUT } from "../../__tests__/fixtures/workspace-default-layout.js";
import { WORKSPACE_DEFAULT_LAYOUT } from "../../../shared/workspace-default-layout.js";
import { PAGE_IDS } from "../catalog.js";
import {
  retryDeferredLayoutMigration,
  type LayoutMigrationRetryHost,
  type LayoutMigrationRetryScheduler,
} from "../migration-retry.js";
import {
  createLayoutWiring,
  type LayoutMigrationFailure,
  type LayoutMigrationReport,
  type LayoutWiring,
} from "../wiring.js";

/** One report, described the way the fake needs it. */
interface ReportSpec {
  readonly state: LayoutMigrationReport["state"];
  readonly failure?: LayoutMigrationFailure | null;
}

/** The policy host plus what the fake recorded while the entry used it. */
interface FakeHost extends LayoutMigrationRetryHost {
  /** Calls in the order the entry made them: `flush`, then `retry`. */
  calls(): readonly string[];
  retries(): number;
}

function reportOf(
  spec: ReportSpec,
  retry: () => Promise<LayoutMigrationReport>,
): LayoutMigrationReport {
  return {
    state: spec.state,
    consumedRailKeys: [],
    failure: spec.failure ?? null,
    retry,
  };
}

/** A layout subsystem whose report and retry answer are fixed by the test. */
function fakeHost(
  initial: ReportSpec,
  outcome: ReportSpec | Error,
  publishFails = false,
): FakeHost {
  const calls: string[] = [];
  let retries = 0;

  const retry = async (): Promise<LayoutMigrationReport> => {
    retries += 1;
    calls.push("retry");

    if (outcome instanceof Error) throw outcome;

    return reportOf(outcome, retry);
  };

  return {
    migration: reportOf(initial, retry),
    channel: {
      async flush(): Promise<void> {
        calls.push("flush");
      },
      publish(): void {
        calls.push("publish");

        if (publishFails) throw new Error("the renderer is gone");
      },
    },
    calls: () => [...calls],
    retries: () => retries,
  };
}

/** A scheduler that records the one timer it is given, so the test can fire it. */
interface ManualScheduler extends LayoutMigrationRetryScheduler {
  /** Timers still waiting: zero proves the entry did not re-arm. */
  armed(): number;
  fire(): void;
}

function manualScheduler(): ManualScheduler {
  const timers: Array<() => void> = [];

  return {
    armed: () => timers.length,
    setTimeout(callback: () => void): unknown {
      timers.push(callback);

      return timers.length;
    },
    fire() {
      const next = timers.shift();

      if (next === undefined) throw new Error("no retry was armed");

      next();
    },
  };
}

/** A failure the report itself says another attempt can finish. */
function recoverableFailure(code = "LAYOUT_MIGRATION_PREFS_FAILED"): LayoutMigrationFailure {
  return { code, phase: "preferences", recoverable: true };
}

describe("retryDeferredLayoutMigration policy", () => {
  it("waits for the single backoff, flushes the channel, then retries once", async () => {
    const host = fakeHost(
      { state: "deferred", failure: recoverableFailure() },
      { state: "migrated" },
    );
    const scheduler = manualScheduler();
    const log = vi.fn();

    const run = retryDeferredLayoutMigration(host, { log, delayMs: 2_000, scheduler });

    // Nothing happens while the backoff is pending: no poll, no attempt racing
    // the renderer's first read.
    expect(scheduler.armed()).toBe(1);
    expect(host.calls()).toEqual([]);

    scheduler.fire();

    await expect(run).resolves.toBe("settled");
    // Flush first: the channel owns the renderer's write path, so its pending
    // save lands before the migration reads the store. Publish last: the window
    // that is already running has to be handed the migrated document and the
    // advanced revision, or its next save would be refused as stale once.
    expect(host.calls()).toEqual(["flush", "retry", "publish"]);
    expect(host.retries()).toBe(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("LAYOUT_MIGRATION_RETRY_SETTLED", {
      state: "migrated",
      consumedRailKeys: 0,
    });
  });

  it("still settles when the migrated document cannot reach the window", async () => {
    // The migration itself landed; only the frame failed. The report and the
    // clock are not the place to say "failed" about a store that is migrated.
    const host = fakeHost(
      { state: "deferred", failure: recoverableFailure() },
      { state: "migrated" },
      true,
    );
    const scheduler = manualScheduler();
    const log = vi.fn();

    const run = retryDeferredLayoutMigration(host, { log, delayMs: 2_000, scheduler });

    scheduler.fire();

    await expect(run).resolves.toBe("settled");
    expect(log).toHaveBeenCalledWith("LAYOUT_MIGRATION_RETRY_PUBLISH_FAILED", {
      reason: "unknown",
    });
    expect(log).toHaveBeenCalledWith("LAYOUT_MIGRATION_RETRY_SETTLED", {
      state: "migrated",
      consumedRailKeys: 0,
    });
  });

  it("records one reason and stops when the retry cannot finish either", async () => {
    const host = fakeHost(
      { state: "failed", failure: recoverableFailure("LAYOUT_IO_ERROR") },
      { state: "failed", failure: recoverableFailure("LAYOUT_IO_ERROR") },
    );
    const scheduler = manualScheduler();
    const log = vi.fn();

    const run = retryDeferredLayoutMigration(host, { log, delayMs: 2_000, scheduler });

    scheduler.fire();

    await expect(run).resolves.toBe("incomplete");
    expect(host.retries()).toBe(1);
    // No publish: there is no migrated document to hand the window.
    expect(host.calls()).toEqual(["flush", "retry"]);
    // One timer, fired and gone: the report keeps its own `retry()` entry, and
    // this entry does not arm a second attempt.
    expect(scheduler.armed()).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("LAYOUT_MIGRATION_RETRY_INCOMPLETE", {
      state: "failed",
      code: "LAYOUT_IO_ERROR",
    });
  });

  it.each(["unchanged", "migrated"] as const)(
    "does not retry a migration that already finished (%s)",
    async (state) => {
      const host = fakeHost({ state }, { state: "migrated" });
      const scheduler = manualScheduler();
      const log = vi.fn();

      await expect(
        retryDeferredLayoutMigration(host, { log, delayMs: 2_000, scheduler }),
      ).resolves.toBe("not-needed");

      expect(host.retries()).toBe(0);
      expect(scheduler.armed()).toBe(0);
      expect(log).not.toHaveBeenCalled();
    },
  );

  it("does not retry a failure the report calls unrecoverable", async () => {
    // The read-only store: an unreadable file or a newer version. Repeating the
    // attempt cannot change the answer, so it is named once and left alone.
    const host = fakeHost(
      {
        state: "deferred",
        failure: { code: "LAYOUT_UNSUPPORTED_VERSION", phase: "store", recoverable: false },
      },
      { state: "migrated" },
    );
    const scheduler = manualScheduler();
    const log = vi.fn();

    await expect(
      retryDeferredLayoutMigration(host, { log, delayMs: 2_000, scheduler }),
    ).resolves.toBe("not-recoverable");

    expect(host.retries()).toBe(0);
    expect(scheduler.armed()).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("LAYOUT_MIGRATION_RETRY_SKIPPED", {
      state: "deferred",
      code: "LAYOUT_UNSUPPORTED_VERSION",
    });
  });

  it("reports an aborted retry instead of throwing into the boot path", async () => {
    // What `retry()` does after `close()`: the shell is going away and the
    // report refuses rather than pretending. The entry catches it.
    const host = fakeHost(
      { state: "deferred", failure: recoverableFailure() },
      new Error("the layout migration cannot retry after close"),
    );
    const scheduler = manualScheduler();
    const log = vi.fn();

    const run = retryDeferredLayoutMigration(host, { log, delayMs: 2_000, scheduler });

    scheduler.fire();

    await expect(run).resolves.toBe("aborted");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("LAYOUT_MIGRATION_RETRY_ABORTED", { reason: "unknown" });
  });

  it("does nothing when the layout subsystem was never assembled", async () => {
    const scheduler = manualScheduler();
    const log = vi.fn();

    await expect(
      retryDeferredLayoutMigration(null, { log, delayMs: 2_000, scheduler }),
    ).resolves.toBe("not-needed");

    expect(scheduler.armed()).toBe(0);
    expect(log).not.toHaveBeenCalled();
  });
});

const dirs: string[] = [];

/** A `userData` directory this test removes afterwards. */
function temporaryUserData(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "haruyuki-layout-retry-"));
  dirs.push(dir);

  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Write a layout document where the store will look for it. */
function writeLayout(userData: string, doc: unknown): string {
  const file = layoutPath(userData, "desktop");

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(doc));

  return file;
}

/** The layout document on disk, as the next launch would read it. */
function readLayout(userData: string): LayoutDoc & { readonly [field: string]: unknown } {
  return JSON.parse(readFileSync(layoutPath(userData, "desktop"), "utf8")) as LayoutDoc & {
    readonly [field: string]: unknown;
  };
}

/** A host that records the frames the wiring sends. */
function recordingHost(frames: Frame[]): { send(frame: Frame): void } {
  return { send: (frame) => frames.push(frame) };
}

/** One legacy document carrying rail visibility in the preserved bag. */
function legacyWithRails(rails: Record<string, unknown>): LayoutDoc {
  return { ...PURE_SAMPLE_LAYOUT, extras: { writtenBy: "0.3.0", rails } };
}

/** What the user's own document looks like: the loaded tree plus their edit. */
function userEdit(doc: LayoutDoc): LayoutDoc {
  return { ...doc, extras: { ...(doc.extras ?? {}), userEdit: true } };
}

describe("retryDeferredLayoutMigration over the real store", () => {
  it("finishes a recoverable I/O failure and the channel serves the migrated document", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    const file = writeLayout(userData, legacyWithRails({ leftHidden: true }));
    let sabotaged = false;

    // The preference write runs after the load and before the document write, so
    // it is the one point where the test can make the store's rename fail. A
    // rename onto a directory is refused on every platform this shell ships to.
    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
      migrateRailPreferences: async () => {
        if (!sabotaged) {
          sabotaged = true;
          rmSync(file);
          mkdirSync(file);
        }

        return true;
      },
    });

    expect(wiring.migration.state).toBe("failed");
    expect(wiring.migration.failure).toMatchObject({
      code: "LAYOUT_IO_ERROR",
      phase: "save",
      recoverable: true,
    });

    // The file becomes writable again; the production entry is what retries it.
    rmSync(file, { recursive: true });

    const scheduler = manualScheduler();
    const log = vi.fn();
    const run = retryDeferredLayoutMigration(wiring, { log, delayMs: 2_000, scheduler });

    scheduler.fire();

    await expect(run).resolves.toBe("settled");
    expect(wiring.migration.state).toBe("migrated");

    // The channel is the authority the window reads: after the retry it answers
    // with the migrated document, not the legacy one the boot loaded.
    const state = wiring.channel.handleState();

    expect(state.revision).toBe(1);
    expect(state.doc.extras).toEqual({ writtenBy: "0.3.0" });
    expect(state.doc.root).toEqual(WORKSPACE_DEFAULT_LAYOUT.root);
    expect(readLayout(userData)).toEqual(state.doc);

    // The window that was already open received the migrated document and the
    // advanced revision as a snapshot: the shell does not have to wait for the
    // renderer to notice through a refused save.
    expect(frames).toHaveLength(1);

    const snapshot = frames[0]?.body as LayoutSnapshotBody;

    expect(snapshot.revision).toBe(state.revision);
    expect(snapshot.items).toEqual([state.doc]);

    // And a save built on that pushed revision is accepted, not refused as
    // stale: the publish is what closes the revision gap.
    const migrated = snapshot.items[0] as LayoutDoc;
    const saved = wiring.channel.handleSave({
      baseRevision: snapshot.revision,
      doc: migrated,
    });

    await wiring.channel.flush();

    expect(await saved).toEqual({ ok: true, revision: 2 });

    await wiring.close();
  });

  it("never replaces a write the user made while the retry was in flight", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    let wiring: LayoutWiring | null = null;
    let attempts = 0;

    writeLayout(userData, legacyWithRails({ leftHidden: true }));

    const migrateRailPreferences = async (): Promise<boolean> => {
      attempts += 1;

      if (attempts === 2) {
        // The user is working while the retry runs: their document is written
        // through the same channel the window uses, so the store's revision
        // moves past the one the migration read.
        const current = wiring;

        if (current === null) throw new Error("the retry ran before the wiring existed");

        const before = current.channel.handleState();
        const saved = current.channel.handleSave({
          baseRevision: before.revision,
          doc: userEdit(before.doc),
        });

        // The channel's own save window is drained rather than waited out: this
        // is the same flush the production entry runs before it retries.
        await current.channel.flush();
        await saved;
      }

      return attempts > 1;
    };

    wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
      migrateRailPreferences,
    });

    // The structural part landed at boot but the rail values did not, which is
    // the recoverable case the production entry exists for.
    expect(wiring.migration.state).toBe("deferred");
    expect(wiring.migration.failure).toMatchObject({
      code: "LAYOUT_MIGRATION_PREFS_FAILED",
      recoverable: true,
    });
    expect(readLayout(userData).extras).toEqual({
      writtenBy: "0.3.0",
      rails: { leftHidden: true },
    });

    // The user's write during the retry lands first, so the retry's candidate --
    // derived from the document it read before that write -- must not be saved.
    const userDocument = userEdit(readLayout(userData));
    const scheduler = manualScheduler();
    const log = vi.fn();
    const run = retryDeferredLayoutMigration(wiring, { log, delayMs: 2_000, scheduler });

    scheduler.fire();

    await expect(run).resolves.toBe("incomplete");

    const state = wiring.channel.handleState();

    // The user's revision is the last one; the retry did not write over it.
    expect(state.revision).toBe(2);
    expect(state.doc.extras).toEqual({
      writtenBy: "0.3.0",
      rails: { leftHidden: true },
      userEdit: true,
    });
    expect(readLayout(userData)).toEqual(userDocument);
    expect(wiring.migration.state).toBe("deferred");
    expect(wiring.migration.failure).toMatchObject({
      code: "LAYOUT_MIGRATION_SUPERSEDED",
      phase: "save",
      recoverable: true,
    });
    expect(log).toHaveBeenCalledWith("LAYOUT_MIGRATION_RETRY_INCOMPLETE", {
      state: "deferred",
      code: "LAYOUT_MIGRATION_SUPERSEDED",
    });

    // The recovery entry the report always offered is still there: once the
    // window is quiet again it finishes the migration on the user's document.
    const again = await wiring.migration.retry();

    expect(again.state).toBe("migrated");
    expect(readLayout(userData).extras).toEqual({ writtenBy: "0.3.0", userEdit: true });

    await wiring.close();
  });

  it("leaves a document from a newer build alone and does not spend a retry on it", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    const future = { ...PURE_SAMPLE_LAYOUT, version: 2 };
    const file = writeLayout(userData, future);

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    expect(wiring.migration.state).toBe("deferred");
    expect(wiring.migration.failure).toMatchObject({
      code: "LAYOUT_UNSUPPORTED_VERSION",
      phase: "store",
      recoverable: false,
    });

    const scheduler = manualScheduler();
    const log = vi.fn();

    await expect(
      retryDeferredLayoutMigration(wiring, { log, delayMs: 2_000, scheduler }),
    ).resolves.toBe("not-recoverable");

    expect(scheduler.armed()).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(JSON.stringify(future));
    expect(log).toHaveBeenCalledWith("LAYOUT_MIGRATION_RETRY_SKIPPED", {
      state: "deferred",
      code: "LAYOUT_UNSUPPORTED_VERSION",
    });

    await wiring.close();
  });

  it("never overwrites a damaged document and reports nothing to retry", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    const file = layoutPath(userData, "desktop");
    const damaged = "{ not a layout document";

    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, damaged);

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    // The store backed the bytes up and fell back to the default; the default is
    // not a legacy document, so there is nothing for the retry to finish.
    expect(wiring.migration.state).toBe("unchanged");

    const scheduler = manualScheduler();
    const log = vi.fn();

    await expect(
      retryDeferredLayoutMigration(wiring, { log, delayMs: 2_000, scheduler }),
    ).resolves.toBe("not-needed");

    expect(readFileSync(file, "utf8")).toBe(damaged);
    expect(
      readdirSync(path.dirname(file)).filter((name) => name.includes(".corrupt-")),
    ).toHaveLength(1);
    expect(scheduler.armed()).toBe(0);

    await wiring.close();
  });

  it("does not retry a document it cannot read, and never replaces it", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    const file = layoutPath(userData, "desktop");

    // A directory where the document should be: `stat` succeeds, every read
    // fails, and no save may take the path. This is the read-only store branch
    // the shell must not loop over.
    mkdirSync(path.dirname(file), { recursive: true });
    mkdirSync(file);

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    expect(wiring.migration.state).toBe("deferred");
    expect(wiring.migration.failure).toMatchObject({
      code: "LAYOUT_IO_ERROR",
      phase: "store",
      recoverable: false,
    });

    const scheduler = manualScheduler();
    const log = vi.fn();

    await expect(
      retryDeferredLayoutMigration(wiring, { log, delayMs: 2_000, scheduler }),
    ).resolves.toBe("not-recoverable");

    expect(scheduler.armed()).toBe(0);
    expect(log).toHaveBeenCalledWith("LAYOUT_MIGRATION_RETRY_SKIPPED", {
      state: "deferred",
      code: "LAYOUT_IO_ERROR",
    });
    // The path is still the directory the user's disk had: nothing was written.
    expect(readdirSync(file)).toEqual([]);

    await wiring.close();
  });
});

describe("the composition root", () => {
  it("arms the retry from main after the first window is ready", () => {
    // The defect this guards: the report and `retry()` existed and had no
    // production caller, so a recoverable failure was never retried at all. A
    // source assertion is the only way to pin a composition-root line without
    // launching Electron; it is narrow on purpose.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(path.join(here, "..", "..", "main.ts"), "utf8");
    const ready = source.indexOf("mainWindow = await createWindow(");
    const call = source.indexOf(
      "retryDeferredLayoutMigration(layoutWiring, { log: logSupervision })",
    );

    expect(ready).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(ready);
  });
});
