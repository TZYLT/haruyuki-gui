/**
 * The heartbeat of a held claim.
 *
 * The beat is the only thing that keeps a live claim from looking stale, so the
 * tests watch the two places it writes - the marker's mtime and the record's
 * mirror - and the two ways it must stop: the claim is gone, or it now belongs
 * to someone else.
 */

import { mkdir, mkdtemp, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { HEARTBEAT_FILE_NAME, lockDirectory, readHolder } from "./home-lock-files";
import { startHeartbeat, stopHeartbeat } from "./home-lock-heartbeat";
import type { HeartbeatClaim } from "./home-lock-heartbeat";
import { settleWrites } from "./home-lock-record";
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
  readonly claim: HeartbeatClaim;
  readonly record: HolderRecord;
};

/** @returns a held claim with its record and heartbeat marker on disk */
async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(path.join(tmpdir(), "haruyuki-lock-beat-"));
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
  };

  await mkdir(directory, { recursive: true });
  await writeHolderRecord(directory, record);
  await writeFile(path.join(directory, HEARTBEAT_FILE_NAME), "", "utf8");

  return {
    home,
    record,
    claim: {
      home,
      nonce: record.nonce,
      holder: holderView(record, { heartbeatAt: startedAt, alive: true, stale: false }),
      timer: null,
      writes: Promise.resolve(),
    },
  };
}

/** @param predicate what to wait for @param label failure description */
async function until(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }

  throw new Error(`timed out waiting for ${label}`);
}

describe("startHeartbeat", () => {
  it("refreshes the marker's mtime and the record's mirror", async () => {
    const { claim, record } = await fixture();
    let clock = record.startedAt;

    claim.timer = startHeartbeat(claim, {
      heartbeatIntervalMs: 10,
      now: () => {
        clock += 1_000;
        return clock;
      },
    });

    await until(
      () => claim.holder.heartbeatAt !== null && claim.holder.heartbeatAt > record.startedAt,
      "the first mirrored beat",
    );

    const mirrored = await readHolder(lockDirectory(claim.home));
    expect(mirrored?.heartbeatAt).toBeGreaterThan(record.startedAt);
    expect(claim.holder.heartbeatAt).toBeGreaterThan(record.startedAt);

    const beat = await stat(path.join(lockDirectory(claim.home), HEARTBEAT_FILE_NAME));
    expect(beat.mtimeMs).toBeGreaterThan(record.startedAt);

    stopHeartbeat(claim);
  });

  it("stops beating once the handle stops it", async () => {
    const { claim, record } = await fixture();

    claim.timer = startHeartbeat(claim, { heartbeatIntervalMs: 10, now: () => Date.now() });
    await until(
      () => claim.holder.heartbeatAt !== null && claim.holder.heartbeatAt > record.startedAt,
      "the first mirrored beat",
    );

    stopHeartbeat(claim);
    // A beat that was already queued when the handle stopped must land before the
    // comparison, or the "no more writes" assertion races that one write.
    await settleWrites(claim);
    const stoppedAt = (await readHolder(lockDirectory(claim.home)))?.heartbeatAt;

    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });

    expect(claim.timer).toBeNull();
    expect((await readHolder(lockDirectory(claim.home)))?.heartbeatAt).toBe(stoppedAt);
  });

  it("stops when the claim's heartbeat marker is gone", async () => {
    const { claim } = await fixture();

    claim.timer = startHeartbeat(claim, { heartbeatIntervalMs: 10, now: () => Date.now() });
    await unlink(path.join(lockDirectory(claim.home), HEARTBEAT_FILE_NAME)).catch(() => undefined);

    await until(() => claim.timer === null, "the beat to notice the missing marker");
  });

  it("stops and rewrites nothing when the claim belongs to another owner", async () => {
    const { claim } = await fixture();
    const directory = lockDirectory(claim.home);

    await writeHolderRecord(directory, {
      nonce: "someone-else",
      pid: process.pid,
      hostPid: process.pid,
      startedAt: Date.now(),
    });

    claim.timer = startHeartbeat(claim, { heartbeatIntervalMs: 10, now: () => Date.now() });

    await until(() => claim.timer === null, "the beat to notice the new owner");
    expect((await readHolder(directory))?.nonce).toBe("someone-else");
  });
});
