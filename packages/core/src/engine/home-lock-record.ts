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
 * rewritten. The engine's identity - the image path and spawn instant a takeover
 * compares against the operating system - is written in the same rewrite, so the
 * claim never names a pid without the facts that could prove it.
 */

import { isUsableExePath, isUsableInstant, isUsablePid } from "./home-lock-holder";
import type { HolderRecord, HomeLockHolder } from "./home-lock-holder";

import { lockDirectory, readHolder } from "./home-lock-files";
import { writeHolderRecord } from "./home-lock-holder";

/** Mutable write queue shared by every writer of one claim. */
export type ClaimWriteQueue = {
  writes: Promise<void>;
};

/**
 * Engine identity facts the host knows at spawn time.
 *
 * Both are optional because a caller may not be able to name them, and a
 * takeover treats a missing fact as a missing fact - never as a match.
 */
export type EngineClaimFacts = {
  /** Image path the host actually spawned; omitted when it cannot be named. */
  readonly engineExePath?: string;
  /** Epoch ms (`Date.now()`) at spawn; omitted when it is not known. */
  readonly engineStartedAt?: number;
};

/** The holder-record fields one identity write adds; absent means "not written". */
type EngineIdentityFields = {
  engineExePath?: string;
  engineStartedAt?: number;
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
 * Record the spawned engine's pid, and the identity facts that let a later
 * takeover prove it, on the claim.
 *
 * Owned by the handle rather than the acquire call because the claim exists
 * before the child does. The record is re-read first: a claim that was reclaimed
 * in the meantime belongs to another process and must not be rewritten. The
 * first engine pid wins, because one claim is one engine tree; recording a
 * different one later would change which process a takeover targets.
 *
 * The identity fields travel in the same atomic rewrite as the pid, on purpose:
 * a record that names a pid without its image and spawn instant is exactly the
 * record a takeover must refuse, so writing them together leaves no window in
 * which our own claim is that record. A fact the caller cannot supply is dropped
 * rather than fabricated, and a second call for the same pid may only fill a
 * field an earlier call left out - it can never rewrite a recorded fact.
 */
export function recordEnginePid(
  claim: RecordClaim,
  enginePid: number,
  facts: EngineClaimFacts = {},
): Promise<boolean> {
  if (!isUsablePid(enginePid) || enginePid === claim.holder.hostPid) {
    return Promise.resolve(false);
  }

  // A release already started deleting this claim; a rewrite queued now could
  // recreate the holder file after the delete and leave a claim nobody beats.
  if (claim.releasing !== null) {
    return Promise.resolve(false);
  }

  const supplied = identityFieldsOf(facts);

  return enqueueWrite(claim, async () => {
    const directory = lockDirectory(claim.home);
    const current = await readHolder(directory);

    if (current === null || current.nonce !== claim.nonce) {
      return false;
    }

    if (current.enginePid !== undefined && current.enginePid !== enginePid) {
      claim.holder = { ...claim.holder, enginePid: current.enginePid };
      return false;
    }

    // First recorded value wins per fact: a later call may complete the record
    // for the same pid, never overwrite what it already states.
    const completed: EngineIdentityFields = {
      ...(supplied.engineExePath === undefined || current.engineExePath !== undefined
        ? {}
        : { engineExePath: supplied.engineExePath }),
      ...(supplied.engineStartedAt === undefined || current.engineStartedAt !== undefined
        ? {}
        : { engineStartedAt: supplied.engineStartedAt }),
    };
    const next: HolderRecord = { ...current, enginePid, ...completed };
    const needsWrite =
      current.enginePid !== enginePid ||
      completed.engineExePath !== undefined ||
      completed.engineStartedAt !== undefined;

    if (needsWrite) {
      try {
        await writeHolderRecord(directory, next);
      } catch {
        return false;
      }
    }

    claim.holder = {
      ...claim.holder,
      enginePid,
      ...(next.engineExePath === undefined ? {} : { engineExePath: next.engineExePath }),
      ...(next.engineStartedAt === undefined ? {} : { engineStartedAt: next.engineStartedAt }),
    };
    return true;
  });
}

/** Keep only the identity facts that are usable as recorded evidence. */
function identityFieldsOf(facts: EngineClaimFacts): EngineIdentityFields {
  return {
    ...(isUsableExePath(facts.engineExePath) ? { engineExePath: facts.engineExePath } : {}),
    ...(isUsableInstant(facts.engineStartedAt) ? { engineStartedAt: facts.engineStartedAt } : {}),
  };
}
