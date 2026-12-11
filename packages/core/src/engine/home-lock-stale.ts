/**
 * Staleness rules and the passive snapshot of an engine-home claim.
 *
 * A claim is stale when its host pid no longer exists, or when its heartbeat is
 * older than `DEFAULT_STALE_AFTER_MS`. That threshold is 60 s against a 2 s
 * beat: 30 missed beats comfortably exceed a blocking filesystem call, a 5 s
 * stop budget and a long GC pause, so a slow owner is not robbed of its home,
 * while a process that has genuinely stopped making progress stops blocking the
 * product forever. A live-but-silent owner is still reported with `alive: true`,
 * so "hung" and "crashed" are distinguishable in the refusal even though both
 * are reclaimable.
 *
 * The heartbeat file's mtime is the authoritative beat: one `utimes` is one
 * metadata update a reader can never observe half-written, and every build
 * understands it. `holder.json` mirrors that beat in `heartbeatAt` for a
 * structured reader, and the mirror is written with an atomic rename, which a
 * crash cannot leave truncated either. A reader prefers the file's mtime and
 * falls back to the mirrored field when the heartbeat file is unreadable.
 *
 * This module only answers questions; acquiring, reclaiming and releasing are
 * `home-lock.ts`'s decisions.
 */

import path from "node:path";

import { isHomeLockShell, holderView, isUsablePid } from "./home-lock-holder";
import type { HomeLockHolder, HomeLockIdentity, HomeLockShell } from "./home-lock-holder";
import { isProcessAlive } from "../supervision/reclaim";

import { HEARTBEAT_FILE_NAME, lockDirectory, readHolder, statOrNull } from "./home-lock-files";

/**
 * How old a heartbeat may be before its claim counts as stale.
 *
 * Deliberately 30 times the beat: a live owner that merely stalls must survive,
 * and the product only wants to reclaim a home nothing is actively using.
 */
export const DEFAULT_STALE_AFTER_MS = 60_000;

/** A claim directory younger than this may still be writing its holder file. */
export const SETUP_GRACE_MS = 2_000;

/** The timing a read of a claim uses; the two fields a reader may override. */
export type ReadSettings = {
  readonly staleAfterMs: number;
  readonly now: () => number;
};

/** What a reader learned about a claim directory. */
export type Snapshot = {
  readonly holder: HomeLockHolder | null;
  readonly stale: boolean;
};

/** Who a fresh claim names, after invalid inputs are replaced by safe defaults. */
export type ClaimIdentity = {
  readonly hostPid: number;
  readonly shell: HomeLockShell | null;
  readonly enginePid: number | undefined;
};

/**
 * Turn a caller's timing override into a usable value.
 *
 * A non-finite or non-positive value is the caller's mistake, but it must not
 * make the lock unusable: falling back to the documented default is the only
 * answer that keeps a claim guardable.
 */
export function positive(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }

  return Math.trunc(value);
}

/** Resolve the timing a passive read uses. */
export function resolveReadSettings(options: {
  readonly staleAfterMs?: number;
  readonly now?: () => number;
}): ReadSettings {
  return {
    staleAfterMs: positive(options.staleAfterMs, DEFAULT_STALE_AFTER_MS),
    now: options.now ?? (() => Date.now()),
  };
}

/**
 * Who this claim belongs to.
 *
 * An invalid pid falls back to this process rather than failing the acquire: the
 * lock's job is exclusivity, and a claim that cannot name its host is still a
 * valid claim. An `enginePid` equal to the host pid is dropped here because the
 * record must never point a takeover at the host itself.
 */
export function resolveClaimIdentity(identity: HomeLockIdentity | undefined): ClaimIdentity {
  const hostPid = isUsablePid(identity?.hostPid) ? identity.hostPid : process.pid;
  const shell = isHomeLockShell(identity?.shell) ? identity.shell : null;
  const enginePid =
    isUsablePid(identity?.enginePid) && identity.enginePid !== hostPid
      ? identity.enginePid
      : undefined;

  return { hostPid, shell, enginePid };
}

/**
 * Read the claim of `home` without claiming it, or `null` when none exists.
 *
 * A record that cannot be read is not immediately a dead claim: a fresh
 * directory may still be writing its holder file, and a fresh heartbeat proves
 * a live owner even when the record cannot be read this instant (a read racing
 * an atomic replacement). Only a directory with neither is a claim nobody
 * explains.
 */
export async function readSnapshot(home: string, settings: ReadSettings): Promise<Snapshot | null> {
  const directory = lockDirectory(home);
  const directoryStat = await statOrNull(directory);

  if (directoryStat === null) {
    return null;
  }

  const record = await readHolder(directory);
  const heartbeatAt =
    (await statOrNull(path.join(directory, HEARTBEAT_FILE_NAME)))?.mtimeMs ?? null;

  if (record === null) {
    const beat = heartbeatAt ?? directoryStat.mtimeMs;
    const age = settings.now() - directoryStat.mtimeMs;
    const sinceBeat = settings.now() - beat;

    return {
      holder: null,
      stale: age > SETUP_GRACE_MS && sinceBeat > settings.staleAfterMs,
    };
  }

  const hostPid = record.hostPid ?? record.pid;
  const beat = heartbeatAt ?? record.heartbeatAt ?? directoryStat.mtimeMs;
  const alive = isProcessAlive(hostPid);
  const stale = !alive || settings.now() - beat > settings.staleAfterMs;

  return {
    holder: holderView(record, { heartbeatAt, alive, stale }),
    stale,
  };
}
