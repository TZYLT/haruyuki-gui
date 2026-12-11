/**
 * The periodic beat that keeps an engine-home claim fresh.
 *
 * A held claim refreshes two things every interval: the heartbeat file's mtime,
 * then the `heartbeatAt` mirror in `holder.json`. The mtime is written first
 * because it is the signal every build understands; a failure there means the
 * claim is gone or being released, so the beat stops and the reclaim/release
 * path owns the outcome. The mirror is written only after re-reading the record
 * and confirming the nonce, so a handle whose claim was reclaimed while it was
 * silent can never overwrite the new owner's record.
 *
 * The timer is unref'd: a held claim must never keep the host process alive on
 * its own. Stopping is idempotent, because release, a failed beat and a reclaim
 * can all decide the claim is no longer this process's.
 */

import { utimes } from "node:fs/promises";
import path from "node:path";

import { enqueueWrite } from "./home-lock-record";
import type { ClaimWriteQueue } from "./home-lock-record";
import { holderView } from "./home-lock-holder";
import type { HomeLockHolder } from "./home-lock-holder";

import { HEARTBEAT_FILE_NAME, lockDirectory, readHolder } from "./home-lock-files";
import { writeHolderRecord } from "./home-lock-holder";

/** The mutable parts of a claim one beat needs. */
export type HeartbeatClaim = ClaimWriteQueue & {
  readonly home: string;
  readonly nonce: string;
  holder: HomeLockHolder;
  timer: NodeJS.Timeout | null;
};

/** Timing of the beat; both values are resolved by the caller. */
export type HeartbeatSettings = {
  readonly heartbeatIntervalMs: number;
  readonly now: () => number;
};

/** Begin beating for `claim`; the returned timer belongs to the claim. */
export function startHeartbeat(claim: HeartbeatClaim, settings: HeartbeatSettings): NodeJS.Timeout {
  const timer = setInterval(() => {
    void beat(claim, settings);
  }, settings.heartbeatIntervalMs);

  // A held claim must never keep the host process alive on its own.
  timer.unref();

  return timer;
}

/** Stop beating: the claim this handle refers to is no longer ours. */
export function stopHeartbeat(claim: Pick<HeartbeatClaim, "timer">): void {
  if (claim.timer !== null) {
    clearInterval(claim.timer);
    claim.timer = null;
  }
}

/**
 * Refresh one beat: the heartbeat file's mtime first, then the JSON mirror.
 *
 * Both steps are queued behind the claim's other holder writes, so a beat that
 * runs after a queued engine-pid record observes that record instead of
 * overwriting it.
 */
function beat(claim: HeartbeatClaim, settings: HeartbeatSettings): Promise<void> {
  return enqueueWrite(claim, async () => {
    const at = settings.now();
    const directory = lockDirectory(claim.home);

    try {
      const when = new Date(at);
      await utimes(path.join(directory, HEARTBEAT_FILE_NAME), when, when);
    } catch {
      stopHeartbeat(claim);
      return;
    }

    const current = await readHolder(directory);

    if (current === null || current.nonce !== claim.nonce) {
      stopHeartbeat(claim);
      return;
    }

    try {
      await writeHolderRecord(directory, { ...current, heartbeatAt: at });
    } catch {
      // A heartbeat is best effort; the next beat retries and release settles the
      // queue, so a failed mirror cannot block teardown.
      return;
    }

    claim.holder = holderView(current, { heartbeatAt: at, alive: true, stale: false });
  });
}
