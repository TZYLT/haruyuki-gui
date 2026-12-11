/**
 * The public value and type surface of the engine-home lock.
 *
 * Everything a caller outside the lock needs to talk about a claim lives here:
 * the stable refusal code, the structured error, the handle it returns and the
 * shapes of its options and inspection result. The protocol that produces those
 * values lives in `home-lock.ts`; keeping the declaration beside it and the
 * behaviour in one implementation is what lets the refusal be read without
 * parsing prose while `home-lock.ts` stays about the claim lifecycle.
 *
 * `HomeLockHolder`, `HomeLockIdentity` and `HomeLockShell` are declared beside
 * the record they describe (`home-lock-holder.ts`) and are republished by
 * `home-lock.ts`, where callers already import the lock from.
 */

import { holderConflictMessage } from "./home-lock-holder";
import type { HomeLockHolder, HomeLockIdentity } from "./home-lock-holder";
import type { EngineClaimFacts } from "./home-lock-record";

/** Stable code carried by {@link HomeLockHeldError}. */
export const HOME_LOCK_HELD = "HOME_LOCK_HELD";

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
   * Record the spawn pid of the child engine on this claim, together with the
   * identity facts a later takeover compares against the operating system.
   *
   * The claim exists before the child does, so the engine pid arrives later. The
   * file is rewritten atomically, and ownership is verified first: a handle whose
   * claim was already reclaimed records nothing and returns `false`. The first
   * pid recorded wins, because one claim holds one engine tree; a second engine
   * in the same process joins the same claim without changing who a takeover
   * would target.
   *
   * `facts` is optional because a caller may not be able to name the image or
   * the spawn instant; an omitted fact is left unrecorded, and a takeover then
   * refuses rather than guesses. Recording the two in this same call is what
   * keeps "the claim names an engine" and "the claim names which engine" from
   * ever being different moments on disk.
   */
  recordEnginePid(enginePid: number, facts?: EngineClaimFacts): Promise<boolean>;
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

/** Read-only options for `inspectHomeLock`. */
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
 * The structured refusal of `acquireHomeLock`.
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
