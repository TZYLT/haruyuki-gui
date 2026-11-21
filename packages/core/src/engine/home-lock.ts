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
 * - `holder.json`: `{ "nonce": string, "pid": number, "startedAt": number }`,
 *   written once and never rewritten;
 * - `heartbeat`: an empty file whose mtime is refreshed every 2 s while the claim
 *   is held.
 *
 * The heartbeat is an mtime rather than a rewritten JSON field on purpose: a
 * reader can never observe a half-written heartbeat, and one `utimes` is one
 * metadata update instead of a truncate-and-write that a crash can leave empty.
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

/** Environment variable through which the child learns its engine home. */
export const ENGINE_HOME_ENV = "HARUYUKI_HOME";

/** Name of the claim directory inside the engine home. */
export const HOME_LOCK_DIR_NAME = ".haruyuki-engine-home-lock";

/** Stable code carried by {@link HomeLockHeldError}. */
export const HOME_LOCK_HELD = "HOME_LOCK_HELD";

const HOLDER_FILE_NAME = "holder.json";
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

/** What the caller learns about the current holder of a home. */
export type HomeLockHolder = {
  /** Process id of the holder. */
  readonly pid: number;
  /** `Date.now()` when the holder claimed the home. */
  readonly startedAt: number;
  /** `Date.now()`-comparable mtime of the last heartbeat, or `null` if unknown. */
  readonly heartbeatAt: number | null;
  /** Whether the holder's process still exists at the moment of the read. */
  readonly alive: boolean;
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
  release(): Promise<void>;
};

/** Timing overrides; the defaults are the documented production values. */
export type HomeLockOptions = {
  heartbeatIntervalMs?: number;
  staleAfterMs?: number;
  /** Clock used for staleness; injectable so a test does not have to wait. */
  now?: () => number;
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
    super(heldMessage(home, holder));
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
    holders: 1,
    timer: null,
    releasing: null,
  };

  claim.timer = startHeartbeat(resolved, settings.heartbeatIntervalMs);
  processClaims.set(resolved, claim);

  return handleFor(claim, "owner");
}

// --- process-wide registry --------------------------------------------------

type Settings = {
  readonly heartbeatIntervalMs: number;
  readonly staleAfterMs: number;
  readonly now: () => number;
};

type ProcessClaim = {
  readonly home: string;
  readonly holder: HomeLockHolder;
  readonly nonce: string;
  holders: number;
  timer: NodeJS.Timeout | null;
  releasing: Promise<void> | null;
};

const processClaims = new Map<string, ProcessClaim>();

/** Released claims whose files are still being deleted. */
const pendingReleases = new Map<string, Promise<void>>();

function handleFor(claim: ProcessClaim, mode: "owner" | "reentry"): HomeLockHandle {
  let released = false;

  return {
    home: claim.home,
    mode,
    holder: claim.holder,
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
    release: () => Promise.resolve(),
  };
}

// --- acquisition and reclamation -------------------------------------------

type HolderRecord = {
  readonly nonce: string;
  readonly pid: number;
  readonly startedAt: number;
};

/** A claim this module created: the public holder view plus its private nonce. */
type Claim = {
  readonly holder: HomeLockHolder;
  readonly nonce: string;
};

type Snapshot = {
  readonly holder: HomeLockHolder | null;
  readonly stale: boolean;
};

async function claimHome(home: string, settings: Settings): Promise<Claim> {
  for (let attempt = 0; attempt < RECLAIM_ATTEMPTS; attempt += 1) {
    const created = await tryCreateClaim(home, settings.now);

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
 * Create the claim directory and write its holder heartbeat.
 *
 * Returns `null` when the directory already exists, which is the only ordinary
 * "someone else may own this" answer; any other filesystem fault is propagated
 * because the caller cannot classify it as a held home.
 */
async function tryCreateClaim(home: string, now: () => number): Promise<Claim | null> {
  const directory = lockDirectory(home);

  try {
    await mkdir(directory);
  } catch (error) {
    if (isAlreadyExists(error)) {
      return null;
    }

    throw error;
  }

  const record: HolderRecord = {
    nonce: randomBytes(16).toString("hex"),
    pid: process.pid,
    startedAt: now(),
  };

  try {
    await writeFile(path.join(directory, HOLDER_FILE_NAME), JSON.stringify(record), "utf8");
    await writeFile(path.join(directory, HEARTBEAT_FILE_NAME), "", "utf8");
  } catch (error) {
    // A claim nobody can read is useless to its owner; do not leave it behind.
    await removeClaimFiles(home);
    throw error;
  }

  return {
    holder: {
      pid: record.pid,
      startedAt: record.startedAt,
      heartbeatAt: now(),
      alive: true,
    },
    nonce: record.nonce,
  };
}

async function readSnapshot(home: string, settings: Settings): Promise<Snapshot | null> {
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
    // set up; an old one has no owner that can explain itself.
    return {
      holder: null,
      stale: settings.now() - directoryStat.mtimeMs > SETUP_GRACE_MS,
    };
  }

  const beat = heartbeatAt ?? directoryStat.mtimeMs;
  const alive = isProcessAlive(record.pid);

  return {
    holder: {
      pid: record.pid,
      startedAt: record.startedAt,
      heartbeatAt,
      alive,
    },
    stale: !alive || settings.now() - beat > settings.staleAfterMs,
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

    if (snapshot !== null) {
      await removeClaimFiles(home);
    }

    return await tryCreateClaim(home, settings.now);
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

function startHeartbeat(home: string, intervalMs: number): NodeJS.Timeout {
  const timer = setInterval(() => {
    void beat(home);
  }, intervalMs);

  // A held claim must never keep the host process alive on its own.
  timer.unref();

  return timer;
}

async function beat(home: string): Promise<void> {
  const now = new Date();

  try {
    await utimes(path.join(lockDirectory(home), HEARTBEAT_FILE_NAME), now, now);
  } catch {
    // The claim is gone or being released; reclaim and release own the outcome.
  }
}

// --- filesystem helpers -----------------------------------------------------

function lockDirectory(home: string): string {
  return path.join(home, HOME_LOCK_DIR_NAME);
}

function guardDirectory(home: string): string {
  return `${lockDirectory(home)}${GUARD_DIR_SUFFIX}`;
}

async function readHolder(directory: string): Promise<HolderRecord | null> {
  let text: string;

  try {
    text = await readFile(path.join(directory, HOLDER_FILE_NAME), "utf8");
  } catch {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(text);

    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }

    const record = parsed as Record<string, unknown>;

    if (typeof record.nonce !== "string" || record.nonce.length === 0) {
      return null;
    }

    if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 0) {
      return null;
    }

    if (typeof record.startedAt !== "number" || !Number.isFinite(record.startedAt)) {
      return null;
    }

    return { nonce: record.nonce, pid: record.pid, startedAt: record.startedAt };
  } catch {
    return null;
  }
}

/** Delete the two files this module owns, then the claim directory itself. */
async function removeClaimFiles(home: string): Promise<void> {
  const directory = lockDirectory(home);

  await unlink(path.join(directory, HOLDER_FILE_NAME)).catch(() => undefined);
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

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but this user may not signal it.
    return errorCode(error) === "EPERM";
  }
}

// --- settings and messages --------------------------------------------------

function resolveSettings(options: HomeLockOptions): Settings {
  return {
    heartbeatIntervalMs: positive(options.heartbeatIntervalMs, DEFAULT_HEARTBEAT_INTERVAL_MS),
    staleAfterMs: positive(options.staleAfterMs, DEFAULT_STALE_AFTER_MS),
    now: options.now ?? (() => Date.now()),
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

function heldMessage(home: string, holder: HomeLockHolder | null): string {
  const base = `the engine home "${home}" is already in use by another process`;

  if (holder === null) {
    return `${base} (its claim is still being written); choose another directory`;
  }

  const started = new Date(holder.startedAt).toISOString();
  const beat = holder.heartbeatAt === null ? "never" : new Date(holder.heartbeatAt).toISOString();
  const liveness = holder.alive ? "the process is alive" : "the process is gone";

  return (
    `${base}: pid ${holder.pid}, started ${started}, last heartbeat ${beat} ` +
    `(${liveness}); choose another directory`
  );
}
