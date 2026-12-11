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
 * The heartbeat file's mtime is the authoritative beat: one `utimes` is one
 * metadata update a reader can never observe half-written, and every build
 * understands it. `holder.json` mirrors that beat in `heartbeatAt` for a
 * structured reader, and the mirror is written with an atomic rename, which a
 * crash cannot leave truncated either. A reader prefers the file's mtime and
 * falls back to the mirrored field when the heartbeat file is unreadable.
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
 * than {@link DEFAULT_STALE_AFTER_MS}. That threshold is 60 s against a 2 s
 * beat: 30 missed beats comfortably exceed a blocking filesystem call, a 5 s
 * stop budget and a long GC pause, so a slow owner is not robbed of its home,
 * while a process that has genuinely stopped making progress stops blocking the
 * product forever. A live-but-silent owner is still reported with `alive: true`,
 * so "hung" and "crashed" are distinguishable in the refusal even though both
 * are reclaimable.
 *
 * Reclaim protocol
 * ----------------
 * Deletion and creation of a claim are serialised by a second directory,
 * `<claim>.reclaim`, used as a short-lived mutex. Only the guard holder may delete
 * a stale claim, so two processes that both decide "stale" cannot both end up
 * believing they own the home: the loser of the guard re-reads the claim, sees
 * the winner's fresh heartbeat and is refused. The guard is held for a few
 * filesystem operations only; a guard left behind by a crashed reclaimer is
 * removed after {@link GUARD_STALE_MS}, so a reclaim cannot wedge permanently.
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
 */

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rmdir, stat, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  createHolderRecord,
  HOLDER_FILE_NAME,
  HOLDER_TEMP_FILE_NAME,
  holderConflictMessage,
  holderView,
  isHomeLockShell,
  isUsablePid,
  parseHolderRecord,
  writeHolderRecord,
} from "./home-lock-holder";
import type {
  HolderRecord,
  HomeLockHolder,
  HomeLockIdentity,
  HomeLockShell,
} from "./home-lock-holder";
import { isProcessAlive } from "../supervision/reclaim";

/**
 * The holder view and its identity types are declared beside the record they
 * describe (`home-lock-holder.ts`) and are republished here, where callers
 * already import the lock from.
 */
export type { HomeLockHolder, HomeLockIdentity, HomeLockShell } from "./home-lock-holder";

/** Environment variable through which the child learns its engine home. */
export const ENGINE_HOME_ENV = "HARUYUKI_HOME";

/** Name of the claim directory inside the engine home. */
export const HOME_LOCK_DIR_NAME = ".haruyuki-engine-home-lock";

/** Stable code carried by {@link HomeLockHeldError}. */
export const HOME_LOCK_HELD = "HOME_LOCK_HELD";

const HEARTBEAT_FILE_NAME = "heartbeat";
const GUARD_DIR_SUFFIX = ".reclaim";

/** How often a held claim refreshes its heartbeat. */
const DEFAULT_HEARTBEAT_INTERVAL_MS = 2_000;

/**
 * How old a heartbeat may be before its claim counts as stale.
 *
 * Deliberately 30 times the beat: a live owner that merely stalls must survive,
 * and the product only wants to reclaim a home nothing is actively using.
 */
const DEFAULT_STALE_AFTER_MS = 60_000;

/** A claim directory younger than this may still be writing its holder file. */
const SETUP_GRACE_MS = 2_000;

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
 * A stale claim this process replaced.
 *
 * A reclaim is a normal start-up path, not an error, but it is the moment one
 * instance takes a home away from a previous one, so it is reported as a value:
 * the caller can log it, count it or ignore it, and a test can observe it
 * without reading logs. Nothing in this module renders a message for it - the
 * surface that decides whether to tell the user lives in the shells.
 */
export type HomeLockReclaimEvent = {
  readonly kind: "stale-lock-reclaimed";
  /** Resolved home whose claim was replaced. */
  readonly home: string;
  /** `Date.now()` when the old claim was dropped and the new one created. */
  readonly at: number;
  /** The holder that was replaced, or `null` when its record was unreadable. */
  readonly previous: HomeLockHolder | null;
};

/** How a handle relates to the claim it returned. */
export type HomeLockMode = "owner" | "reentry" | "noop";

/**
 * One claim reference.
 *
 * A handle is idempotent on release and safe to drop on any teardown path. An
 * `owner` handle created the claim, a `reentry` handle shares an owner in this
 * process, and a `noop` handle guards nothing because the caller named no home.
 */
export type HomeLockHandle = {
  /** Resolved home that was claimed, or `null` for a no-op handle. */
  readonly home: string | null;
  readonly mode: HomeLockMode;
  /** The holder at acquire time, or `null` for a no-op handle. */
  readonly holder: HomeLockHolder | null;
  /** What this acquire reclaimed, or `null` when it created a fresh claim. */
  readonly reclaimed: HomeLockReclaimEvent | null;
  /**
   * Record the spawn pid of the child engine on this claim.
   *
   * The claim exists before the child does, so the engine pid arrives later. The
   * file is rewritten atomically, and ownership is verified first: a handle whose
   * claim was already reclaimed records nothing and returns `false`. The first
   * pid recorded wins, because one claim holds one engine tree; a second engine
   * in the same process joins the same claim without changing who a takeover
   * would target.
   */
  recordEnginePid(enginePid: number): Promise<boolean>;
  release(): Promise<void>;
};

/** Timing overrides; the defaults are the documented production values. */
export type HomeLockOptions = {
  heartbeatIntervalMs?: number;
  staleAfterMs?: number;
  /** Clock used for staleness; injectable so a test does not have to wait. */
  now?: () => number;
  /**
   * Who is claiming, recorded in `holder.json`.
   *
   * Both shells should pass `shell` and the pid of the process that owns the
   * claim; `enginePid` is normally recorded later with
   * {@link HomeLockHandle.recordEnginePid} because the child does not exist yet.
   */
  identity?: HomeLockIdentity;
};

/** Read-only options for {@link inspectHomeLock}. */
export type HomeLockReadOptions = Pick<HomeLockOptions, "staleAfterMs" | "now">;

/**
 * What a reader learns about a home without claiming it.
 *
 * This is the structured answer the refusal error also carries: identity of the
 * host and its engine, the last beat, liveness, staleness and whether the record
 * came from an older build. A shell renders a conflict page from these fields
 * instead of parsing a sentence.
 */
export type HomeLockInspection = {
  /** Resolved home that was read, or `null` when the caller named no home. */
  readonly home: string | null;
  /** Whether a claim directory exists. */
  readonly present: boolean;
  /** The holder, or `null` when there is no claim or its record is unreadable. */
  readonly holder: HomeLockHolder | null;
  /** Whether the claim is reclaimable by the caller's threshold. */
  readonly stale: boolean;
};

/**
 * The structured refusal of {@link acquireHomeLock}.
 *
 * Carries the stable {@link HOME_LOCK_HELD} code and the holder's identity, so a
 * caller can branch and render a message without parsing prose. `message` is the
 * human sentence, and it names the remedy ("choose another directory") because
 * the product must not take the home over from the first process.
 */
export class HomeLockHeldError extends Error {
  readonly code = HOME_LOCK_HELD;

  readonly home: string;

  readonly holder: HomeLockHolder | null;

  constructor(home: string, holder: HomeLockHolder | null) {
    super(holderConflictMessage(home, holder));
    this.name = "HomeLockHeldError";
    this.home = home;
    this.holder = holder;
  }
}

/** Guard for the structured refusal, usable on an unknown thrown value. */
export function isHomeLockHeldError(value: unknown): value is HomeLockHeldError {
  if (value instanceof HomeLockHeldError) {
    return true;
  }

  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as { code?: unknown; home?: unknown };

  return record.code === HOME_LOCK_HELD && typeof record.home === "string";
}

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

type ReadSettings = {
  readonly staleAfterMs: number;
  readonly now: () => number;
};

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
    recordEnginePid: (enginePid: number): Promise<boolean> => recordEnginePid(claim, enginePid),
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

  if (claim.timer !== null) {
    clearInterval(claim.timer);
    claim.timer = null;
  }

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

type Snapshot = {
  readonly holder: HomeLockHolder | null;
  readonly stale: boolean;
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

async function readSnapshot(home: string, settings: ReadSettings): Promise<Snapshot | null> {
  const directory = lockDirectory(home);
  const directoryStat = await statOrNull(directory);

  if (directoryStat === null) {
    return null;
  }

  const record = await readHolder(directory);
  const heartbeatAt =
    (await statOrNull(path.join(directory, HEARTBEAT_FILE_NAME)))?.mtimeMs ?? null;

  if (record === null) {
    // The holder file is missing or unreadable. A fresh directory is still being
    // set up, and a fresh heartbeat proves a live owner even when the record
    // cannot be read this instant (a read racing an atomic replacement); only a
    // directory with neither is a claim nobody explains.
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
  const settings: ReadSettings = {
    staleAfterMs: positive(options.staleAfterMs, DEFAULT_STALE_AFTER_MS),
    now: options.now ?? (() => Date.now()),
  };
  const snapshot = await readSnapshot(resolved, settings);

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

// --- heartbeat --------------------------------------------------------------

function startHeartbeat(claim: ProcessClaim, settings: Settings): NodeJS.Timeout {
  const timer = setInterval(() => {
    void beat(claim, settings);
  }, settings.heartbeatIntervalMs);

  // A held claim must never keep the host process alive on its own.
  timer.unref();

  return timer;
}

/**
 * Refresh one beat: the heartbeat file's mtime first, then the JSON mirror.
 *
 * The mtime is written first because it is the signal every build understands; a
 * failure there means the claim is gone or being released, so the beat stops and
 * the reclaim/release path owns the outcome. The mirror is written only after
 * re-reading the record and confirming the nonce, so a handle whose claim was
 * reclaimed while it was silent can never overwrite the new owner's record.
 */
function beat(claim: ProcessClaim, settings: Settings): Promise<void> {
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

/** Stop beating: the claim this handle refers to is no longer ours. */
function stopHeartbeat(claim: ProcessClaim): void {
  if (claim.timer !== null) {
    clearInterval(claim.timer);
    claim.timer = null;
  }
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
function recordEnginePid(claim: ProcessClaim, enginePid: number): Promise<boolean> {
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

/**
 * Serialise the holder-file writes of one claim.
 *
 * The heartbeat mirror and {@link recordEnginePid} both read-modify-write the
 * same file; without a queue a beat that read before a recorded engine pid could
 * write it back away, and a takeover would lose its target.
 */
function enqueueWrite<T>(claim: ProcessClaim, task: () => Promise<T>): Promise<T> {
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
async function settleWrites(claim: ProcessClaim): Promise<void> {
  await claim.writes;
}

// --- filesystem helpers -----------------------------------------------------

function lockDirectory(home: string): string {
  return path.join(home, HOME_LOCK_DIR_NAME);
}

function guardDirectory(home: string): string {
  return `${lockDirectory(home)}${GUARD_DIR_SUFFIX}`;
}

async function readHolder(directory: string): Promise<HolderRecord | null> {
  const file = path.join(directory, HOLDER_FILE_NAME);
  let text: string;

  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return null;
    }

    // A record is replaced atomically, so a transient open failure (a scanner
    // holding the file, a rename in flight) must not read as "no holder". One
    // retry, then report unknown; the caller treats that as unreadable, not as
    // an owner that never existed.
    try {
      text = await readFile(file, "utf8");
    } catch {
      return null;
    }
  }

  return parseHolderRecord(text);
}

/** Delete the files this module owns, including a leftover temporary, then the directory. */
async function removeClaimFiles(home: string): Promise<void> {
  const directory = lockDirectory(home);

  await unlink(path.join(directory, HOLDER_FILE_NAME)).catch(() => undefined);
  await unlink(path.join(directory, HOLDER_TEMP_FILE_NAME)).catch(() => undefined);
  await unlink(path.join(directory, HEARTBEAT_FILE_NAME)).catch(() => undefined);
  await rmdir(directory).catch(() => undefined);
}

async function statOrNull(target: string): Promise<{ mtimeMs: number } | null> {
  try {
    return await stat(target);
  } catch {
    return null;
  }
}

function isAlreadyExists(error: unknown): boolean {
  return errorCode(error) === "EEXIST";
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }

  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

// --- settings and messages --------------------------------------------------

/**
 * Who this claim belongs to.
 *
 * An invalid pid falls back to this process rather than failing the acquire: the
 * lock's job is exclusivity, and a claim that cannot name its host is still a
 * valid claim. An `enginePid` equal to the host pid is dropped here because the
 * record must never point a takeover at the host itself.
 */
function resolveClaimIdentity(identity: HomeLockIdentity | undefined): {
  hostPid: number;
  shell: HomeLockShell | null;
  enginePid: number | undefined;
} {
  const hostPid = isUsablePid(identity?.hostPid) ? identity.hostPid : process.pid;
  const shell = isHomeLockShell(identity?.shell) ? identity.shell : null;
  const enginePid =
    isUsablePid(identity?.enginePid) && identity.enginePid !== hostPid
      ? identity.enginePid
      : undefined;

  return { hostPid, shell, enginePid };
}

function resolveSettings(options: HomeLockOptions): Settings {
  return {
    heartbeatIntervalMs: positive(options.heartbeatIntervalMs, DEFAULT_HEARTBEAT_INTERVAL_MS),
    staleAfterMs: positive(options.staleAfterMs, DEFAULT_STALE_AFTER_MS),
    now: options.now ?? (() => Date.now()),
    identity: options.identity,
  };
}

function positive(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }

  return Math.trunc(value);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
