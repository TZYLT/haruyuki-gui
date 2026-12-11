/**
 * The serialised record writer.
 *
 * One claim has one holder file and three writers - the acquire, the heartbeat
 * mirror and the engine-pid record - so the queue and the ownership checks
 * around the engine pid are the whole contract worth testing here.
 */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { enqueueWrite, recordEnginePid, settleWrites } from "./home-lock-record";
import type { ClaimWriteQueue, RecordClaim } from "./home-lock-record";
import { lockDirectory, readHolder } from "./home-lock-files";
import { holderView, writeHolderRecord } from "./home-lock-holder";
import type { HolderRecord } from "./home-lock-holder";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

type Fixture = {
  readonly home: string;
  readonly claim: RecordClaim;
};

/** @param overrides record fields to replace @returns a live-looking claim */
async function fixture(overrides: Partial<HolderRecord> = {}): Promise<Fixture> {
  const root = await mkdtemp(path.join(tmpdir(), "haruyuki-lock-record-"));
  roots.push(root);
  const home = path.join(root, "home");
  const directory = lockDirectory(home);
  const startedAt = Date.now();
  const record: HolderRecord = {
    nonce: "n1",
    pid: process.pid,
    hostPid: process.pid,
    startedAt,
    heartbeatAt: startedAt,
    ...overrides,
  };

  await mkdir(directory, { recursive: true });
  await writeHolderRecord(directory, record);

  return {
    home,
    claim: {
      home,
      nonce: record.nonce,
      holder: holderView(record, { heartbeatAt: startedAt, alive: true, stale: false }),
      releasing: null,
      writes: Promise.resolve(),
    },
  };
}

describe("recordEnginePid", () => {
  it("writes the child pid and reports the new value to the handle", async () => {
    const { home, claim } = await fixture();

    expect(await recordEnginePid(claim, 4_242)).toBe(true);
    expect(claim.holder.enginePid).toBe(4_242);
    expect((await readHolder(lockDirectory(home)))?.enginePid).toBe(4_242);
  });

  it("keeps the first recorded pid: one claim is one engine tree", async () => {
    const { home, claim } = await fixture();

    expect(await recordEnginePid(claim, 4_242)).toBe(true);
    expect(await recordEnginePid(claim, 4_243)).toBe(false);
    expect((await readHolder(lockDirectory(home)))?.enginePid).toBe(4_242);
  });

  it("refuses the host pid and any pid that cannot name a process", async () => {
    const { claim } = await fixture();

    for (const pid of [process.pid, 0, -1, Number.NaN, 1.5]) {
      expect(await recordEnginePid(claim, pid)).toBe(false);
    }

    expect(claim.holder.enginePid).toBeUndefined();
  });

  it("records nothing once the claim's release has started", async () => {
    const { home, claim } = await fixture();
    const releasing: RecordClaim = {
      ...claim,
      releasing: Promise.resolve(),
      holder: claim.holder,
    };

    expect(await recordEnginePid(releasing, 4_242)).toBe(false);
    expect((await readHolder(lockDirectory(home)))?.enginePid).toBeUndefined();
  });

  it("leaves a claim that was reclaimed by another process alone", async () => {
    const { home, claim } = await fixture();
    await writeHolderRecord(lockDirectory(home), {
      nonce: "someone-else",
      pid: process.pid,
      hostPid: process.pid,
      startedAt: Date.now(),
    });

    expect(await recordEnginePid(claim, 4_242)).toBe(false);
    expect((await readHolder(lockDirectory(home)))?.nonce).toBe("someone-else");
  });

  it("adopts an engine pid that already reached the record", async () => {
    const { claim } = await fixture({ enginePid: 900 });

    expect(await recordEnginePid(claim, 900)).toBe(true);
    expect(claim.holder.enginePid).toBe(900);
    expect(await recordEnginePid(claim, 901)).toBe(false);
  });
});

describe("engine identity", () => {
  it("writes the image and the spawn instant in the same record as the pid", async () => {
    const { home, claim } = await fixture();
    const engineStartedAt = Date.now();

    expect(
      await recordEnginePid(claim, 4_242, {
        engineExePath: "/opt/haruyuki/node",
        engineStartedAt,
      }),
    ).toBe(true);

    // One atomic rewrite carries all three facts, so a reader never sees a pid
    // that names no engine.
    expect(await readHolder(lockDirectory(home))).toMatchObject({
      enginePid: 4_242,
      engineExePath: "/opt/haruyuki/node",
      engineStartedAt,
    });
    expect(claim.holder.engineExePath).toBe("/opt/haruyuki/node");
    expect(claim.holder.engineStartedAt).toBe(engineStartedAt);
  });

  it("drops an image and an instant it cannot record instead of writing them", async () => {
    const { home, claim } = await fixture();

    expect(
      await recordEnginePid(claim, 4_242, { engineExePath: "  ", engineStartedAt: Number.NaN }),
    ).toBe(true);

    const record = await readHolder(lockDirectory(home));
    expect(record?.enginePid).toBe(4_242);
    expect(record?.engineExePath).toBeUndefined();
    expect(record?.engineStartedAt).toBeUndefined();
  });

  it("completes the identity of a pid it already recorded, and never rewrites a fact", async () => {
    const { claim } = await fixture();

    expect(await recordEnginePid(claim, 4_242, { engineExePath: "/first/node" })).toBe(true);
    expect(
      await recordEnginePid(claim, 4_242, {
        engineExePath: "/second/node",
        engineStartedAt: 999,
      }),
    ).toBe(true);

    expect(claim.holder.engineExePath).toBe("/first/node");
    expect(claim.holder.engineStartedAt).toBe(999);
  });

  it("records no identity for a pid the claim has already given to another engine", async () => {
    const { home, claim } = await fixture();

    expect(await recordEnginePid(claim, 4_242)).toBe(true);
    expect(await recordEnginePid(claim, 4_243, { engineExePath: "/other/node" })).toBe(false);

    const record = await readHolder(lockDirectory(home));
    expect(record?.enginePid).toBe(4_242);
    expect(record?.engineExePath).toBeUndefined();
  });
});

describe("write queue", () => {
  it("runs tasks in order and does not let a failure block the next one", async () => {
    const order: string[] = [];
    const claim: ClaimWriteQueue = { writes: Promise.resolve() };

    const first = enqueueWrite(claim, async () => {
      order.push("first");
      return 1;
    });
    const second = enqueueWrite(claim, async () => {
      throw new Error("this write failed");
    });
    const third = enqueueWrite(claim, async () => {
      order.push("third");
      return 3;
    });

    await expect(first).resolves.toBe(1);
    await expect(second).rejects.toThrow("this write failed");
    await expect(third).resolves.toBe(3);
    expect(order).toEqual(["first", "third"]);
  });

  it("settles only after the queued task finished", async () => {
    const claim: ClaimWriteQueue = { writes: Promise.resolve() };
    let finished = false;

    const queued = enqueueWrite(claim, async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
      finished = true;
    });

    await settleWrites(claim);
    expect(finished).toBe(true);
    await queued;
  });
});
