/**
 * Engine-home lock: one live process owns one engine home directory at a time.
 *
 * The engine home holds sessions, settings and a capability token. Electron's
 * single-instance lock only covers one application identity, so it cannot stop a
 * second Haruyuki process from pointing a second engine at the same home; two
 * engines writing that tree at once lose data. This module claims the home
 * itself before a child is spawned and refuses the second claimant with a
 * structured error instead of letting it corrupt state.
 *
 * Claim layout
 * ------------
 * The claim is a directory, `<home>/.haruyuki-engine-home-lock`, because `mkdir`
 * either creates it or fails with `EEXIST` atomically on every platform we ship.
 * Inside it the owner writes, in this order:
 *
 * - `holder.json`: `{ "nonce": string, "pid": number, "hostPid": number,
 *   "startedAt": number, "heartbeatAt": number }`, plus `"enginePid": number`
 *   once the child exists and `"shell": "desktop" | "vscode"` when the claiming
 *   shell names itself. The record is defined in `home-lock-holder.ts`, which
 *   also documents the compatibility rule: a file with only `nonce`, `pid` and
 *   `startedAt` is a valid, older record and is read as `legacy: true`.
 * - `heartbeat`: an empty file whose mtime is refreshed every 2 s while the claim
 *   is held.
 *
 * Host and engine
 * ---------------
 * The claim names two processes: `hostPid` claimed the home and keeps it fresh,
 * `enginePid` is the child it spawned. They die independently, so a crashed host
 * leaves an engine that still writes the same tree; recording the engine pid is
 * what lets a later start decide whether a forced takeover is safe. Killing is
 * not this module's decision: a stale claim is only ever killed through the
 * evidence-gated primitive in `supervision/takeover.ts`, which accepts a
 * `HomeLockHolder` as its subject.
 *
 * Staleness
 * ---------
 * A claim is stale when its pid no longer exists, or when its heartbeat is older
 * than the documented threshold (60 s against a 2 s beat). The rule itself, and
 * the passive read that applies it, live in `home-lock-stale.ts`; this module
 * only acts on the answer.
 *
 * Reclaim protocol
 * ----------------
 * Deletion and creation of a claim are serialised by a second directory,
 * `<claim>.reclaim`, used as a short-lived mutex. Only the guard holder may delete
 * a stale claim, so two processes that both decide "stale" cannot both end up
 * believing they own the home: the loser of the guard re-reads the claim, sees
 * the winner's fresh heartbeat and is refused. The guard is held for a few
 * filesystem operations only; a guard left behind by a crashed reclaimer is
 * removed after its own threshold, so a reclaim cannot wedge permanently.
 *
 * Release
 * -------
 * Release is owner-only: the holder is read again (under the same guard) and its
 * nonce compared with the handle's before anything is deleted, so a handle whose
 * claim was already revoked cannot delete the new owner's claim. Cleanup never
 * rejects, because every teardown path must finish; a claim that survives a
 * failed delete becomes stale after the threshold and is reclaimable.
 *
 * Same process, same home
 * -----------------------
 * A module-level registry shares one claim between all acquires in this process,
 * counted by holder. A second `Engine` in the same process therefore joins its
 * own lock instead of being refused, and only the last release deletes the
 * claim - the first engine stopping must not unlock a home the second one still
 * writes.
 *
 * No home named
 * -------------
 * `acquireHomeLock(undefined | null | "")` returns a no-op handle (`mode:
 * "noop"`) whose release does nothing: there is nothing to guard, and the handle
 * says so instead of silently pretending to own something. The home is only ever
 * the `HARUYUKI_HOME` value from the spawn spec's environment, i.e. the value the
 * child will actually use; this module never derives a default home of its own,
 * because a second derivation can disagree with the child about which directory
 * is at stake.
 *
 * Where the parts live
 * --------------------
 * `home-lock-files.ts` owns paths and reads, `home-lock-stale.ts` owns the
 * staleness rule, `home-lock-record.ts` serialises holder writes and records the
 * engine pid, `home-lock-heartbeat.ts` owns the beat, and `home-lock-contract.ts`
 * declares the values and types a caller sees. The lifecycle - acquire, reclaim,
 * release - is the only thing this file owns.
 */

import { randomBytes } from "node:crypto";
import { mkdir, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  delay,
  guardDirectory,
  HEARTBEAT_FILE_NAME,
  isAlreadyExists,
  lockDirectory,
  readHolder,
  removeClaimFiles,
  statOrNull,
} from "./home-lock-files";
import { startHeartbeat, stopHeartbeat } from "./home-lock-heartbeat";
import { recordEnginePid, settleWrites } from "./home-lock-record";
import type { EngineClaimFacts } from "./home-lock-record";
import {
  positive,
  readSnapshot,
  resolveClaimIdentity,
  resolveReadSettings,
} from "./home-lock-stale";
import type { ReadSettings, Snapshot } from "./home-lock-stale";
import { createHolderRecord, holderView, writeHolderRecord } from "./home-lock-holder";
import type { HomeLockHolder, HomeLockIdentity } from "./home-lock-holder";
import { HomeLockHeldError, isHomeLockHeldError } from "./home-lock-contract";
import type {
  HomeLockHandle,
  HomeLockInspection,
  HomeLockOptions,
  HomeLockReadOptions,
  HomeLockReclaimEvent,
} from "./home-lock-contract";

/** Environment variable through which the child learns its engine home. */
export const ENGINE_HOME_ENV = "HARUYUKI_HOME";

/**
 * The holder view, the claim name and the public contract are declared beside
 * the record they describe and are republished here, where callers already
 * import the lock from.
 */
export { HOME_LOCK_DIR_NAME } from "./home-lock-files";
export type { HomeLockHolder, HomeLockIdentity, HomeLockShell } from "./home-lock-holder";
export type { EngineClaimFacts } from "./home-lock-record";
export { isEngineHomeClaimed, isEngineHomeClaimedSync } from "./home-lock-presence";
export { HOME_LOCK_HELD, HomeLockHeldError, isHomeLockHeldError } from "./home-lock-contract";
export type {
  HomeLockHandle,
  HomeLockInspection,
  HomeLockMode,
  HomeLockOptions,
  HomeLockReadOptions,
  HomeLockReclaimEvent,
} from "./home-lock-contract";

/** How often a held claim refreshes its heartbeat. */
const DEFAULT_HEARTBEAT_INTERVAL_MS = 2_000;

/** A guard directory older than this was left behind by a crashed reclaimer. */
const GUARD_STALE_MS = 10_000;

/** How many create/reclaim rounds one acquire may run before giving up. */
const RECLAIM_ATTEMPTS = 6;

/** Pause between reclaim rounds while another process holds the guard. */
const RECLAIM_WAIT_MS = 50;

/** How many times release waits for the reclaim guard before leaving the claim. */
const RELEASE_GUARD_ATTEMPTS = 10;

/** Pause between release attempts to take the reclaim guard. */
const RELEASE_GUARD_WAIT_MS = 50;

/**
 * Claim `home`, or throw {@link HomeLockHeldError} when another process owns it.
 *
 * A `null`/`undefined`/empty home returns a no-op handle. A same-process claim on
 * an already-held home returns a `reentry` handle that shares the owner's claim.
 */
export async function acquireHomeLock(
  home: string | null | undefined,
  options: HomeLockOptions = {},
): Promise<HomeLockHandle> {
  if (home === undefined || home === null || home.trim().length === 0) {
    return noopHandle();
  }

  const resolved = path.resolve(home);

  // A release fired by a previous teardown may still be deleting the claim; a new
  // claim must not read that leftover as a foreign holder and refuse itself.
  const pendingRelease = pendingReleases.get(resolved);
  if (pendingRelease !== undefined) {
    await pendingRelease;
  }

  const existing = processClaims.get(resolved);
  if (existing !== undefined) {
    existing.holders += 1;
    return handleFor(existing, "reentry");
  }

  const settings = resolveSettings(options);
  await mkdir(resolved, { recursive: true });

  let claimed: Claim;

  try {
    claimed = await claimHome(resolved, settings);
  } catch (error) {
    // Two concurrent acquires in this one process can race before the winner is
    // registered. The loser is not a foreign process, so it joins the winner
    // instead of failing on its own lock.
    if (isHomeLockHeldError(error) && error.holder?.pid === process.pid) {
      const late = processClaims.get(resolved);

      if (late !== undefined) {
        late.holders += 1;
        return handleFor(late, "reentry");
      }
    }

    throw error;
  }

  const claim: ProcessClaim = {
    home: resolved,
    holder: claimed.holder,
    nonce: claimed.nonce,
    reclaimed: claimed.reclaimed,
    holders: 1,
    timer: null,
    releasing: null,
    writes: Promise.resolve(),
  };

  claim.timer = startHeartbeat(claim, settings);
  processClaims.set(resolved, claim);

  return handleFor(claim, "owner");
}

// --- process-wide registry --------------------------------------------------

type Settings = ReadSettings & {
  readonly heartbeatIntervalMs: number;
  readonly identity: HomeLockIdentity | undefined;
};

type ProcessClaim = {
  readonly home: string;
  holder: HomeLockHolder;
  readonly nonce: string;
  readonly reclaimed: HomeLockReclaimEvent | null;
  holders: number;
  timer: NodeJS.Timeout | null;
  releasing: Promise<void> | null;
  /** Serialises every holder-file write this process makes for the claim. */
  writes: Promise<void>;
};

const processClaims = new Map<string, ProcessClaim>();

/** Released claims whose files are still being deleted. */
const pendingReleases = new Map<string, Promise<void>>();

function handleFor(claim: ProcessClaim, mode: "owner" | "reentry"): HomeLockHandle {
  let released = false;

  return {
    home: claim.home,
    mode,
    // Getters, not snapshots: `recordEnginePid` and the heartbeat update the
    // holder while the handle is live, and a caller that reads it late should
    // see the engine it recorded rather than the claim-time view.
    get holder(): HomeLockHolder {
      return claim.holder;
    },
    get reclaimed(): HomeLockReclaimEvent | null {
      return claim.reclaimed;
    },
    recordEnginePid: (enginePid: number, facts?: EngineClaimFacts): Promise<boolean> =>
      recordEnginePid(claim, enginePid, facts),
    release: (): Promise<void> => {
      if (released) {
        return claim.releasing ?? Promise.resolve();
      }

      released = true;
      return releaseClaim(claim);
    },
  };
}

function releaseClaim(claim: ProcessClaim): Promise<void> {
  claim.holders -= 1;

  if (claim.holders > 0) {
    return Promise.resolve();
  }

  if (claim.releasing !== null) {
    return claim.releasing;
  }

  stopHeartbeat(claim);

  if (processClaims.get(claim.home) === claim) {
    processClaims.delete(claim.home);
  }

  const releasing = deleteOwnedClaim(claim).finally(() => {
    pendingReleases.delete(claim.home);
  });

  claim.releasing = releasing;
  pendingReleases.set(claim.home, releasing);

  return releasing;
}

function noopHandle(): HomeLockHandle {
  return {
    home: null,
    mode: "noop",
    holder: null,
    reclaimed: null,
    // Nothing was claimed, so there is no record to attach an engine pid to.
    recordEnginePid: () => Promise.resolve(false),
    release: () => Promise.resolve(),
  };
}

// --- acquisition and reclamation -------------------------------------------

/** A claim this module created: the public holder view plus its private nonce. */
type Claim = {
  readonly holder: HomeLockHolder;
  readonly nonce: string;
  readonly reclaimed: HomeLockReclaimEvent | null;
};

async function claimHome(home: string, settings: Settings): Promise<Claim> {
  for (let attempt = 0; attempt < RECLAIM_ATTEMPTS; attempt += 1) {
    const created = await tryCreateClaim(home, settings);

    if (created !== null) {
      return created;
    }

    const snapshot = await readSnapshot(home, settings);

    if (snapshot === null) {
      // The claim vanished between `mkdir` and the read; try to create it again.
      continue;
    }

    if (!snapshot.stale) {
      if (snapshot.holder === null) {
        // A fresh directory without a readable holder: a foreign process may
        // still be writing it, and a concurrent acquire in this process is not
        // registered yet. Waiting a round avoids naming a holder that does not
        // exist and lets a same-process race resolve through the registry.
        await delay(RECLAIM_WAIT_MS);
        continue;
      }

      throw new HomeLockHeldError(home, snapshot.holder);
    }

    const reclaimed = await reclaim(home, settings);

    if (reclaimed !== null) {
      return reclaimed;
    }
    // Another process moved first; loop and observe its claim instead of
    // deleting anything ourselves.
  }

  const last = await readSnapshot(home, settings);
  throw new HomeLockHeldError(home, last?.holder ?? null);
}

/**
 * Create the claim directory and write its holder record and heartbeat file.
 *
 * Returns `null` when the directory already exists, which is the only ordinary
 * "someone else may own this" answer; any other filesystem fault is propagated
 * because the caller cannot classify it as a held home.
 *
 * `reclaimedFrom` separates the two ways a claim can be created: omitted means
 * this is a fresh home, `null` means a stale claim was dropped but its holder was
 * unreadable, and a holder means a stale claim named whom it replaced. Only the
 * last two produce a {@link HomeLockReclaimEvent}.
 */
async function tryCreateClaim(
  home: string,
  settings: Settings,
  reclaimedFrom?: HomeLockHolder | null,
): Promise<Claim | null> {
  const directory = lockDirectory(home);

  try {
    await mkdir(directory);
  } catch (error) {
    if (isAlreadyExists(error)) {
      return null;
    }

    throw error;
  }

  const identity = resolveClaimIdentity(settings.identity);
  const startedAt = settings.now();
  const record = createHolderRecord({
    nonce: randomBytes(16).toString("hex"),
    hostPid: identity.hostPid,
    startedAt,
    shell: identity.shell,
    ...(identity.enginePid === undefined ? {} : { enginePid: identity.enginePid }),
    heartbeatAt: startedAt,
  });

  try {
    await writeHolderRecord(directory, record);
    await writeFile(path.join(directory, HEARTBEAT_FILE_NAME), "", "utf8");
  } catch (error) {
    // A claim nobody can read is useless to its owner; do not leave it behind.
    await removeClaimFiles(home);
    throw error;
  }

  const reclaimed: HomeLockReclaimEvent | null =
    reclaimedFrom === undefined
      ? null
      : { kind: "stale-lock-reclaimed", home, at: startedAt, previous: reclaimedFrom };

  return {
    holder: holderView(record, { heartbeatAt: startedAt, alive: true, stale: false }),
    nonce: record.nonce,
    reclaimed,
  };
}

/**
 * Read the current holder of `home` without claiming it.
 *
 * The passive counterpart of {@link acquireHomeLock}: a start-up that only wants
 * to explain "the home is in use" reads the same structured fields the refusal
 * error carries, and the evidence-gated takeover in `supervision/takeover.ts`
 * takes a `HomeLockHolder` as its subject, so no translation layer is needed.
 */
export async function inspectHomeLock(
  home: string | null | undefined,
  options: HomeLockReadOptions = {},
): Promise<HomeLockInspection> {
  if (home === undefined || home === null || home.trim().length === 0) {
    return { home: null, present: false, holder: null, stale: false };
  }

  const resolved = path.resolve(home);
  const snapshot: Snapshot | null = await readSnapshot(resolved, resolveReadSettings(options));

  return {
    home: resolved,
    present: snapshot !== null,
    holder: snapshot?.holder ?? null,
    stale: snapshot?.stale ?? false,
  };
}

/**
 * Replace a stale claim while holding the reclaim guard.
 *
 * Returns the new holder, or `null` when the caller must retry: the guard was
 * busy, or the claim was renewed between the staleness read and the guard.
 */
async function reclaim(home: string, settings: Settings): Promise<Claim | null> {
  const guard = guardDirectory(home);

  try {
    await mkdir(guard);
  } catch (error) {
    if (!isAlreadyExists(error)) {
      throw error;
    }

    const guardStat = await statOrNull(guard);

    if (guardStat !== null && settings.now() - guardStat.mtimeMs > GUARD_STALE_MS) {
      // The reclaimer that created it is gone; dropping the mutex is safe because
      // only the successful `mkdir` below grants the right to delete a claim.
      await rmdir(guard).catch(() => undefined);
      return null;
    }

    await delay(RECLAIM_WAIT_MS);
    return null;
  }

  try {
    const snapshot = await readSnapshot(home, settings);

    if (snapshot !== null && !snapshot.stale) {
      // The owner proved it is alive while we were waiting for the guard.
      return null;
    }

    const previous = snapshot?.holder ?? null;

    if (snapshot !== null) {
      await removeClaimFiles(home);
    }

    return await tryCreateClaim(home, settings, previous);
  } finally {
    await rmdir(guard).catch(() => undefined);
  }
}

// --- release ----------------------------------------------------------------

/**
 * Delete this handle's claim, verifying ownership first.
 *
 * Never rejects: a teardown path must not fail because a directory was busy, and
 * a surviving claim is stale after the threshold and therefore reclaimable.
 */
async function deleteOwnedClaim(claim: ProcessClaim): Promise<void> {
  const guard = guardDirectory(claim.home);
  let guarded = false;

  try {
    // A queued heartbeat mirror must land before the delete, or it would recreate
    // the holder file the delete just removed.
    await settleWrites(claim);

    for (let attempt = 0; attempt < RELEASE_GUARD_ATTEMPTS && !guarded; attempt += 1) {
      try {
        await mkdir(guard);
        guarded = true;
      } catch (error) {
        if (!isAlreadyExists(error)) {
          throw error;
        }

        const guardStat = await statOrNull(guard);

        if (guardStat !== null && Date.now() - guardStat.mtimeMs > GUARD_STALE_MS) {
          await rmdir(guard).catch(() => undefined);
          continue;
        }

        await delay(RELEASE_GUARD_WAIT_MS);
      }
    }

    if (!guarded) {
      // A reclaim is in progress and will reach its own answer about this claim;
      // deleting concurrently could remove the claim it is about to publish.
      return;
    }

    const current = await readHolder(lockDirectory(claim.home));

    if (current === null || current.nonce !== claim.nonce) {
      // Someone reclaimed the claim after this handle's heartbeat stopped; the
      // new owner's claim must survive this handle's teardown.
      return;
    }

    await removeClaimFiles(claim.home);
  } catch {
    // Best effort by contract; the stale threshold recovers a failed delete.
  } finally {
    if (guarded) {
      await rmdir(guard).catch(() => undefined);
    }
  }
}

// --- settings ---------------------------------------------------------------

function resolveSettings(options: HomeLockOptions): Settings {
  return {
    ...resolveReadSettings(options),
    heartbeatIntervalMs: positive(options.heartbeatIntervalMs, DEFAULT_HEARTBEAT_INTERVAL_MS),
    identity: options.identity,
  };
}
