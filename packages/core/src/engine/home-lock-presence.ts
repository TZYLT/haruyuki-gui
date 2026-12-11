/**
 * "Is this engine home in use?" - the one definition of the claim's mere
 * presence, shared by both shells.
 *
 * The engine facade claims `<home>/.haruyuki-engine-home-lock` before it spawns
 * anything, and refuses a second claimant. A shell that turns that refusal into
 * a conflict page needs one filesystem fact: is the claim the engine refused on
 * still there? The directory name used to be copied into each shell, which made
 * one rule two constants that could drift apart; it lives beside the claim now.
 *
 * Only existence is read, deliberately. `holder.json` carries the host pid, the
 * heartbeat and the staleness threshold, and re-implementing those in a shell
 * would let it report a stale claim as a live one; a caller that needs the
 * structured facts asks `inspectHomeLock` instead.
 *
 * The two forms below are the same rule for two callers. The asynchronous one is
 * the primary primitive for filesystem work. The synchronous twin exists for the
 * caller that classifies a failure inside a status listener which delivers its
 * snapshot as a value, where an extra event-loop turn would reorder the phase
 * the user is looking at; it is one `stat` on a path that just failed.
 */

import { statSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

import { HOME_LOCK_DIR_NAME } from "./home-lock-files";

/**
 * The claim directory of `home`, or `null` when the caller named no home.
 *
 * A blank name is "no home to guard", the same reading `acquireHomeLock` gives
 * it: a claim on the wrong directory protects nothing.
 */
function claimDirectoryOf(home: string | null | undefined): string | null {
  if (home === null || home === undefined) {
    return null;
  }

  const trimmed = home.trim();

  return trimmed.length === 0 ? null : path.join(trimmed, HOME_LOCK_DIR_NAME);
}

/**
 * Whether `home` currently carries an engine-home claim directory.
 *
 * A present directory means "in use" even when its `holder.json` cannot be read:
 * the owner may be between creating the directory and writing the record, and a
 * shell must not invite a second engine into a home somebody just claimed.
 *
 * @param home the engine home from the spawn spec or the active configuration
 * @returns whether the claim directory exists, and is a directory
 */
export async function isEngineHomeClaimed(home: string | null | undefined): Promise<boolean> {
  const directory = claimDirectoryOf(home);

  if (directory === null) {
    return false;
  }

  try {
    return (await stat(directory)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * {@link isEngineHomeClaimed} without awaiting; the same rule over the same path.
 *
 * @param home the engine home from the spawn spec or the active configuration
 * @returns whether the claim directory exists, and is a directory
 */
export function isEngineHomeClaimedSync(home: string | null | undefined): boolean {
  const directory = claimDirectoryOf(home);

  if (directory === null) {
    return false;
  }

  try {
    return statSync(directory).isDirectory();
  } catch {
    return false;
  }
}
