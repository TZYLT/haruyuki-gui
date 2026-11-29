/**
 * The durable first-tier marker, its home scoping and the bind-time claim.
 *
 * The filesystem is real: the point of this module is that an id is on disk
 * before it is exposed, so a fake filesystem would test the fake's idea of
 * durability. Every path is under the runner's temp root.
 */

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  canonicalHomeKey,
  createFirstTier,
  createFirstTierBank,
  createFirstTierStore,
  firstTierFileFor,
  type FirstTierState,
  type FirstTierStore,
} from "../settings-first-tier.js";

/** Directories this file created, removed after each case. */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** @returns a fresh temp directory this file owns */
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "haruyuki-first-tier-"));
  roots.push(root);
  return root;
}

/** The home every store in one case uses unless the case says otherwise. */
const HOME = join("homes", "default");

describe("the first-tier marker file", () => {
  it("acknowledges add before a reload can lose it, and reads it back", async () => {
    const file = join(makeRoot(), "pending.json");
    const first = createFirstTierStore(file, HOME);

    await expect(first.add("agent-new")).resolves.toBe(true);

    // The flushed temporary sibling is renamed onto the document, not left
    // beside it: a later writer cannot trip over a stale staging file.
    expect(readdirSync(dirname(file)).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    // A new activation, before any close or debounce window: the id is already
    // on disk because add awaited the write and the readback.
    const reopened = createFirstTierStore(file, HOME);
    await expect(reopened.read("agent-new")).resolves.toBe("pending");

    await expect(reopened.clear("agent-new")).resolves.toBe(true);
    const third = createFirstTierStore(file, HOME);
    await expect(third.read("agent-new")).resolves.toBe("configured");
  });

  it("refuses an add when the marker path cannot be written", async () => {
    const root = makeRoot();
    const blocker = join(root, "not-a-directory");
    writeFileSync(blocker, "x", "utf8");

    const store = createFirstTierStore(join(blocker, "pending.json"), HOME);

    await expect(store.add("agent-new")).resolves.toBe(false);
  });

  it("re-reads before answering, so a second window sees another's clear", async () => {
    const file = join(makeRoot(), "pending.json");
    const first = createFirstTierStore(file, HOME);
    const second = createFirstTierStore(file, HOME);

    await first.add("agent-new");
    await expect(second.read("agent-new")).resolves.toBe("pending");

    await first.clear("agent-new");

    // The second window had already cached "pending"; an unrefreshed read would
    // send standard after a tier had been chosen.
    await expect(second.read("agent-new")).resolves.toBe("configured");
  });

  it("does not apply one home's marker to another home", async () => {
    const storage = makeRoot();
    const first = createFirstTierBank(storage).forHome(join("homes", "alpha"));
    const second = createFirstTierBank(storage).forHome(join("homes", "beta"));

    await first.add("agent-shared");

    // The engine can reuse an id in another home. Beta must not state standard
    // for an agent its own reader has already configured.
    await expect(second.state("agent-shared")).resolves.toBe("configured");
    const claim = await second.begin("agent-shared");
    expect(claim.mode).toBeUndefined();
    await claim.finish(false);

    expect(firstTierFileFor(storage, join("homes", "alpha"))).not.toBe(
      firstTierFileFor(storage, join("homes", "beta")),
    );
  });

  it("treats a document written for another home as unreadable", async () => {
    const file = join(makeRoot(), "pending.json");
    await createFirstTierStore(file, join("homes", "alpha")).add("agent-a");

    // A hand-edited or copied document naming another home must not initialize
    // this home's agent of the same id.
    const store = createFirstTierStore(file, join("homes", "beta"));

    await expect(store.read("agent-a")).resolves.toBe("unreadable");
    await expect(store.add("agent-b")).resolves.toBe(false);
  });

  it("persists two confirmed creates that overlap", async () => {
    const file = join(makeRoot(), "pending.json");
    const store = createFirstTierStore(file, HOME);

    const [first, second] = await Promise.all([store.add("agent-one"), store.add("agent-two")]);

    expect([first, second]).toEqual([true, true]);
    const reopened = createFirstTierStore(file, HOME);
    await expect(reopened.read("agent-one")).resolves.toBe("pending");
    await expect(reopened.read("agent-two")).resolves.toBe("pending");
  });

  it("does not stay unreadable after the file is repaired on disk", async () => {
    const file = join(makeRoot(), "pending.json");
    writeFileSync(file, "{", "utf8");

    const store = createFirstTierStore(file, HOME);
    await expect(store.read("agent-new")).resolves.toBe("unreadable");

    writeFileSync(
      file,
      JSON.stringify({ version: 1, home: canonicalHomeKey(HOME), pending: ["agent-new"] }),
      "utf8",
    );

    // A previous read must not pin the store unreadable after a clean rewrite.
    await expect(store.read("agent-new")).resolves.toBe("pending");
  });

  it("treats a malformed document as unreadable instead of empty", async () => {
    const file = join(makeRoot(), "pending.json");
    writeFileSync(file, JSON.stringify({ pending: "not-a-list" }), "utf8");

    const store = createFirstTierStore(file, HOME);

    await expect(store.read("agent-new")).resolves.toBe("unreadable");
    await expect(store.add("agent-new")).resolves.toBe(false);
  });

  it("keeps the same store for one canonical home", () => {
    const storage = makeRoot();
    const bank = createFirstTierBank(storage);

    expect(bank.forHome(join("homes", "alpha"))).toBe(bank.forHome(join("homes", "alpha") + "/"));
    expect(canonicalHomeKey(join("homes", "alpha"))).toContain("alpha");
  });
});

describe("the bind-time first-tier claim", () => {
  /** A store double that reports one pending id and can fail its clear. */
  function pendingStore(clearResult: boolean): {
    readonly store: FirstTierStore;
    readonly clear: ReturnType<typeof vi.fn>;
  } {
    const clear = vi.fn(async () => clearResult);
    const store: FirstTierStore = {
      async read(): Promise<FirstTierState> {
        return "pending";
      },
      async add(): Promise<boolean> {
        return true;
      },
      clear,
    };

    return { store, clear };
  }

  it("queues a second panel behind the first and then preserves the tier", async () => {
    const store = createFirstTierStore(join(makeRoot(), "pending.json"), HOME);
    await store.add("agent-new");

    const firstTier = createFirstTier(store);
    const first = await firstTier.begin("agent-new");
    const second = firstTier.begin("agent-new");

    expect(first.mode).toBe("standard");

    await first.finish(true);

    const next = await second;
    expect(next.mode).toBeUndefined();
    await next.finish(false);

    const later = await firstTier.begin("agent-new");
    expect(later.mode).toBeUndefined();
    await later.finish(false);
  });

  it("reports a failed clear so the caller fails before exposing the runtime", async () => {
    const { store, clear } = pendingStore(false);
    const firstTier = createFirstTier(store);

    const first = await firstTier.begin("agent-new");
    expect(first.mode).toBe("standard");

    // The bind must not be exposed: the marker is still on disk and would
    // otherwise reapply standard after a restart over a chosen tier.
    await expect(first.finish(true)).resolves.toBe(false);
    expect(clear).toHaveBeenCalledTimes(1);

    const later = await firstTier.begin("agent-new");
    expect(later.mode).toBe("standard");
    await later.finish(false);
  });

  it("keeps the marker pending across a restart when its clear failed", async () => {
    const file = join(makeRoot(), "pending.json");
    const durable = createFirstTierStore(file, HOME);
    await durable.add("agent-new");

    const failing: FirstTierStore = {
      read: (agentId) => durable.read(agentId),
      add: (agentId) => durable.add(agentId),
      clear: async () => false,
    };
    const first = await createFirstTier(failing).begin("agent-new");
    await expect(first.finish(true)).resolves.toBe(false);

    // The bind failed before exposure, so the next process sees a marker and
    // retries the safe initialization rather than opening the agent on the
    // engine's default tier.
    const reopened = createFirstTierStore(file, HOME);
    await expect(reopened.read("agent-new")).resolves.toBe("pending");

    const next = await createFirstTier(reopened).begin("agent-new");
    expect(next.mode).toBe("standard");
    await next.finish(false);
  });

  it("refuses the bind when the marker file is unreadable", async () => {
    const store: FirstTierStore = {
      async read(): Promise<FirstTierState> {
        return "unreadable";
      },
      async add(): Promise<boolean> {
        return false;
      },
      async clear(): Promise<boolean> {
        return false;
      },
    };
    const firstTier = createFirstTier(store);

    const claim = await firstTier.begin("agent-new");

    expect(claim.mode).toBeUndefined();
    expect(claim.refusal).toContain("unreadable");
    await claim.finish(false);
  });
});
