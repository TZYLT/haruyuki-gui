/**
 * The engine-home claim a crash path reads before it shows a crash page.
 *
 * ## Why the crash path reads a claim at all
 *
 * An engine that reached `ready` and then ended has two possible stories, and
 * they need different screens. Either it crashed -- the window's own failure,
 * shown on the crash page -- or another Haruyuki took the directory over, which
 * stops this window's engine on purpose and leaves the conflict surface to
 * explain a decision the user (or the other window) already made. Drawing the
 * crash page for the second story tells the reader their shell broke at the one
 * moment it worked exactly as designed.
 *
 * ## Why the rule is stated once
 *
 * The same judgement decides the pre-start refusal's `home-taken-over` state in
 * `home-conflict-wiring.ts`: a claim belongs to another process when its host pid
 * is not this one. Two copies of that comparison would eventually disagree about
 * an edge (a claim with our pid but another engine, a stale claim), so the
 * predicate lives here and both paths call it.
 *
 * ## Why the claim is read from a cell
 *
 * The crash callback is installed before the runtime exists and knows neither the
 * home this window serves nor the lock reader. The conflict half already holds
 * both, so it installs a source here when a start becomes ready; a crash before
 * that -- an engine that never came up -- reads no claim and keeps the crash page
 * it always had. A source that throws is the same as no claim: the crash page is
 * the safe answer, and a takeover we cannot prove is not one to announce.
 */

import type { HomeLockHolder, HomeLockInspection } from "@haruyuki/core";

/** One claim read beside the home it describes. */
export interface ServedHomeClaim {
  /** The absolute engine home the claim is on. */
  readonly home: string;
  /** The structured claim, as the lock reader returned it. */
  readonly inspection: HomeLockInspection;
}

/** How the crash path reads the claim on the home this window's engine served. */
export type ServedHomeClaimSource = () => Promise<ServedHomeClaim | null>;

/**
 * Whether a claim names a host other than this one.
 *
 * A claim with no holder names nobody, and a claim whose host is this process is
 * this window's own engine: neither is a takeover. Only a present holder with a
 * different host pid is somebody else holding the directory. The argument is
 * structural because the conflict half holds the wire projection of the claim
 * rather than the lock's own view; both agree on the one field this rule reads.
 *
 * @param holder the structured claim, or `null` when no holder was read
 * @param ownHostPid this shell's host process id
 * @returns whether another process holds the claim
 */
export function claimNamesAnotherHost(
  holder: { readonly hostPid: number } | null | undefined,
  ownHostPid: number,
): boolean {
  return holder !== null && holder !== undefined && holder.hostPid !== ownHostPid;
}

/** Another host holding the home this window's engine was serving. */
export interface TakenOverVerdict {
  /** The absolute engine home another process took. */
  readonly home: string;
  /** The claim now naming that process. */
  readonly holder: HomeLockHolder;
}

/**
 * The takeover a finished crash implies, or `null` when the story is a crash.
 *
 * @param claim the claim read beside the served home, or `null` when there was none
 * @param ownHostPid this shell's host process id
 * @returns the takeover, or `null` when this window still owns the directory
 */
export function takenOverVerdictOf(
  claim: ServedHomeClaim | null,
  ownHostPid: number,
): TakenOverVerdict | null {
  if (claim === null) return null;

  const holder = claim.inspection.holder;

  if (holder === null || !claimNamesAnotherHost(holder, ownHostPid)) return null;

  return { home: claim.home, holder };
}

/** The installed source, or `null` before a runtime published one. */
let installed: ServedHomeClaimSource | null = null;

/**
 * Install the source the crash path reads.
 *
 * Re-installing replaces the previous source: one process runs one runtime at a
 * time, and a source from a runtime that has gone away could only answer about a
 * home nobody serves.
 *
 * @param source the claim reader
 * @returns an idempotent uninstall that leaves a later source in place
 */
export function installServedHomeClaim(source: ServedHomeClaimSource): () => void {
  installed = source;

  let removed = false;

  return () => {
    if (removed) return;

    removed = true;

    if (installed === source) installed = null;
  };
}

/**
 * The source the crash path should read, or `null` when none was installed.
 *
 * @returns the installed source
 */
export function servedHomeClaim(): ServedHomeClaimSource | null {
  return installed;
}
