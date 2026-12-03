/**
 * The migration's write-back, and the write queue it shares with the renderer.
 *
 * The defect these cases pin
 *   A retry could run while the renderer was saving, and its write-back called
 *   `store.save` directly instead of joining the channel's serial write queue.
 *   The store advances the revision only after the bytes land, so the retry's
 *   revision check could pass while a renderer save was already writing;
 *   whichever finished last owned the file, and the user's layout could be
 *   replaced by a migrated copy of the revision before their edit. Draining the
 *   save window first narrowed that race, it did not close it: a save already
 *   queued or in flight when the window was drained was invisible to the check.
 *
 * What pins it
 *   The first block drives `writeMigratedDoc` over the real channel and a store
 *   whose writes the test releases one at a time, so "the migration write is
 *   ordered after the save in flight, and the revision is re-read when it runs"
 *   is an assertion instead of timing luck. The second block checks that a
 *   retry actually goes through that queue, and that the stale and retry
 *   semantics around a migrated revision are unchanged.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createLayoutChannel, layoutPath } from "@haruyuki/core";
import type { DraftStore, LayoutSaveResult, LayoutStore } from "@haruyuki/core";
import type { Frame, LayoutDoc, LayoutStatus } from "@haruyuki/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PURE_SAMPLE_LAYOUT } from "../../__tests__/fixtures/workspace-default-layout.js";
import { WORKSPACE_DEFAULT_LAYOUT } from "../../../shared/workspace-default-layout.js";
import { PAGE_IDS } from "../catalog.js";
import { createLayoutWiring, writeMigratedDoc } from "../wiring.js";

const OK_STATUS: LayoutStatus = {
  outcome: "ok",
  writable: true,
  foundVersion: 1,
  unknownPageIds: [],
};

/** A minimal document; the channel never validates, the fake store does not either. */
function tabDoc(tabId: string): LayoutDoc {
  return {
    version: 1,
    root: { type: "panel", id: "p1", tabs: [{ tabId, pageId: "sample.conversation" }] },
  };
}

/** Let the queue start the task the previous step unblocked. */
async function turn(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

interface ControlledStore {
  readonly store: LayoutStore;
  /** Documents handed to `save`, in call order. */
  readonly saved: LayoutDoc[];
  /** The store's live state, updated when a pending write is released. */
  readonly state: { doc: LayoutDoc; revision: number };
  /** Complete the oldest pending write with the document it carries. */
  release(): void;
}

/**
 * A `LayoutStore` whose writes stay pending until the test releases them.
 *
 * The real store adopts a document and advances the revision only after the
 * write lands; this stub does the same, and the test decides when. That is what
 * makes "the migration write waited" an observable fact.
 */
function controlledStore(initial: LayoutDoc = tabDoc("tab-initial")): ControlledStore {
  const state = { doc: initial, revision: 0 };
  const saved: LayoutDoc[] = [];
  const pending: (() => void)[] = [];

  const store: LayoutStore = {
    async load() {
      return {
        ok: true,
        doc: state.doc,
        outcome: OK_STATUS.outcome,
        writable: OK_STATUS.writable,
        foundVersion: OK_STATUS.foundVersion,
        unknownPageIds: [],
      };
    },
    save(next) {
      saved.push(next);

      return new Promise<LayoutSaveResult>((resolve) => {
        pending.push(() => {
          state.doc = next;
          state.revision += 1;
          resolve({ ok: true, revision: state.revision });
        });
      });
    },
    validate(value) {
      return { ok: true, doc: value as LayoutDoc, unknownPageIds: [] };
    },
    getDoc() {
      return structuredClone(state.doc);
    },
    getRevision() {
      return state.revision;
    },
    isWritable() {
      return true;
    },
    getStatus() {
      return { ...OK_STATUS, unknownPageIds: [] };
    },
    async flush() {},
    async close() {},
  };

  return {
    store,
    saved,
    state,
    release() {
      const next = pending.shift();

      if (next === undefined) throw new Error("no write is pending");

      next();
    },
  };
}

/** A draft store the channel can delegate to; these cases never type. */
function stubDrafts(): DraftStore {
  return {
    async loadDraft() {
      return null;
    },
    async saveDraft() {
      return { ok: true };
    },
    async clearDraft() {
      return { ok: true };
    },
    async flush() {},
    async close() {},
  };
}

describe("writeMigratedDoc", () => {
  it("queues the migrated write behind the save in flight and retires the candidate", async () => {
    const fake = controlledStore(tabDoc("tab-boot"));
    const channel = createLayoutChannel({
      store: fake.store,
      draftStore: stubDrafts(),
      send: () => undefined,
    });

    // The renderer's save reaches the store: its write is in flight.
    const userDoc = tabDoc("tab-user");
    const userSave = channel.handleSave({ baseRevision: 0, doc: userDoc });
    const flushed = channel.flush();
    await turn();
    expect(fake.saved).toEqual([userDoc]);

    // The retry's write-back starts while that write is blocked.
    const migrated = tabDoc("tab-migrated");
    const write = writeMigratedDoc({
      channel,
      store: fake.store,
      doc: migrated,
      revisionBefore: 0,
    });
    await turn();

    // Queued, not writing: a direct save would already be past the revision
    // check and on its way to the file here, which is the defect these cases
    // exist for.
    expect(fake.saved).toEqual([userDoc]);
    expect(fake.store.getRevision()).toBe(0);

    // The user's write lands and advances the revision.
    fake.release();
    await expect(userSave).resolves.toEqual({ ok: true, revision: 1 });

    // The candidate was built from revision 0, so it is retired, not written.
    await expect(write).resolves.toEqual({ kind: "superseded", revision: 1 });
    expect(fake.saved).toEqual([userDoc]);
    expect(fake.store.getDoc()).toEqual(userDoc);
    await flushed;
  });

  it("writes directly at boot, and refuses a candidate the store has outgrown", async () => {
    const fake = controlledStore();

    // Before the channel exists nothing else can write, so no queue is needed.
    const saved = writeMigratedDoc({
      channel: null,
      store: fake.store,
      doc: tabDoc("tab-migrated"),
      revisionBefore: 0,
    });
    expect(fake.saved).toHaveLength(1);
    fake.release();
    await expect(saved).resolves.toEqual({ kind: "saved" });

    // The same check still retires a candidate read before that write.
    const stale = writeMigratedDoc({
      channel: null,
      store: fake.store,
      doc: tabDoc("tab-other"),
      revisionBefore: 0,
    });

    await expect(stale).resolves.toEqual({ kind: "superseded", revision: 1 });
    expect(fake.saved).toHaveLength(1);
  });
});

const dirs: string[] = [];

/** A `userData` directory this test removes afterwards. */
function temporaryUserData(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "haruyuki-layout-wiring-"));
  dirs.push(dir);

  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Write a layout document where the store will look for it. */
function writeLayout(userData: string, doc: unknown): void {
  const file = layoutPath(userData, "desktop");

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(doc));
}

/** The layout document on disk, as the next launch would read it. */
function readLayout(userData: string): LayoutDoc {
  return JSON.parse(readFileSync(layoutPath(userData, "desktop"), "utf8")) as LayoutDoc;
}

/** One legacy document carrying rail visibility in the preserved bag. */
function legacyWithRails(rails: Record<string, unknown>): LayoutDoc {
  return { ...PURE_SAMPLE_LAYOUT, extras: { writtenBy: "0.3.0", rails } };
}

/** A host that records frames, so a publish cannot escape the test. */
function recordingHost(frames: Frame[]): { send(frame: Frame): void } {
  return { send: (frame) => frames.push(frame) };
}

describe("the retry over the real wiring", () => {
  it("writes through the channel queue and keeps the stale and retry semantics", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    let attempts = 0;

    writeLayout(userData, legacyWithRails({ leftHidden: true }));

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
      migrateRailPreferences: async () => {
        attempts += 1;

        // The boot attempt cannot persist the values; the retry can.
        return attempts > 1;
      },
    });

    // The boot attempt saved the structural part and left the rail values owed.
    expect(wiring.migration.state).toBe("deferred");
    expect(wiring.channel.handleState().revision).toBe(1);

    const queued = vi.spyOn(wiring.channel, "enqueueWrite");
    const report = await wiring.migration.retry();

    // The write-back joined the same serial chain the renderer's saves use.
    expect(queued).toHaveBeenCalledTimes(1);
    expect(report.state).toBe("migrated");

    const state = wiring.channel.handleState();
    expect(state.revision).toBe(2);
    expect(state.doc.extras).toEqual({ writtenBy: "0.3.0" });
    expect(readLayout(userData)).toEqual(state.doc);

    // A save the renderer built on the boot revision is still refused as stale,
    // and the refusal carries the revision the migration left behind.
    await expect(wiring.channel.handleSave({ baseRevision: 1, doc: state.doc })).resolves.toEqual({
      ok: false,
      code: "LAYOUT_REVISION_STALE",
      revision: 2,
    });

    // Re-basing on that revision is accepted: the recovery entry is intact.
    const reAccepted = wiring.channel.handleSave({ baseRevision: 2, doc: state.doc });
    await wiring.channel.flush();
    await expect(reAccepted).resolves.toEqual({ ok: true, revision: 3 });

    await wiring.close();
  });
});
