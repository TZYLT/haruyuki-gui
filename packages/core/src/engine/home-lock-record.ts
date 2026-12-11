/**
 * Serialised writes to one claim's holder record.
 *
 * The heartbeat mirror and the engine-pid record both read-modify-write the same
 * file. Without a queue a beat that read before a recorded engine pid could
 * write it back away, and a takeover would lose the target it must not kill by
 * mistake. Every writer therefore goes through `enqueueWrite`, which chains one
 * task after the previous one whether or not it succeeded.
 *
 * The engine pid is the only pid a later forced takeover may kill, which is why
 * recording it has its own ownership checks: the first pid recorded wins, a pid
 * equal to the host is refused, and a claim that was already reclaimed is never
 * rewritten.
 */

import { isUsablePid } from "./home-lock-holder";
import type { HomeLockHolder } from "./home-lock-holder";

import { lockDirectory, readHolder } from "./home-lock-files";
import { writeHolderRecord } from "./home-lock-holder";

/** Mutable write queue shared by every writer of one claim. */
export type ClaimWriteQueue = {
  writes: Promise<void>;
};

/** Everything recording the engine pid needs from a live claim. */
export type RecordClaim = ClaimWriteQueue & {
  readonly home: string;
  readonly nonce: string;
  holder: HomeLockHolder;
  readonly releasing: Promise<void> | null;
};

/**
 * Serialise the holder-file writes of one claim.
 *
 * A failed task must not poison the queue: the next task still runs, because a
 * teardown that needs one last write cannot be blocked by an earlier failure.
 */
export function enqueueWrite<T>(claim: ClaimWriteQueue, task: () => Promise<T>): Promise<T> {
  const run = claim.writes.then(
    () => task(),
    () => task(),
  );
  claim.writes = run.then(
    () => undefined,
    () => undefined,
  );

  return run;
}

/** Wait for the queued holder writes of `claim` to settle. */
export async function settleWrites(claim: ClaimWriteQueue): Promise<void> {
  await claim.writes;
}

/**
 * Record the spawned engine's pid on the claim.
 *
 * Owned by the handle rather than the acquire call because the claim exists
 * before the child does. The record is re-read first: a claim that was reclaimed
 * in the meantime belongs to another process and must not be rewritten. The
 * first engine pid wins, because one claim is one engine tree; recording a
 * different one later would change which process a takeover targets.
 */
export function recordEnginePid(claim: RecordClaim, enginePid: number): Promise<boolean> {
  if (!isUsablePid(enginePid) || enginePid === claim.holder.hostPid) {
    return Promise.resolve(false);
  }

  // A release already started deleting this claim; a rewrite queued now could
  // recreate the holder file after the delete and leave a claim nobody beats.
  if (claim.releasing !== null) {
    return Promise.resolve(false);
  }

  return enqueueWrite(claim, async () => {
    if (claim.holder.enginePid !== undefined) {
      return claim.holder.enginePid === enginePid;
    }

    const directory = lockDirectory(claim.home);
    const current = await readHolder(directory);

    if (current === null || current.nonce !== claim.nonce) {
      return false;
    }

    if (current.enginePid !== undefined) {
      claim.holder = { ...claim.holder, enginePid: current.enginePid };
      return current.enginePid === enginePid;
    }

    try {
      await writeHolderRecord(directory, { ...current, enginePid });
    } catch {
      return false;
    }

    claim.holder = { ...claim.holder, enginePid };
    return true;
  });
}
