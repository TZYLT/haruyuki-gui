/**
 * Whether the engine home is claimed by another process.
 *
 * The engine facade claims `<HARUYUKI_HOME>/.haruyuki-engine-home-lock` before it
 * spawns anything and refuses a second claimant. The core child reports that
 * refusal as a `start-failed` status whose detail is a human sentence; the panel
 * needs the cause, not the sentence, so this asks the one structural question
 * the engine itself acted on: is the claim still there?
 *
 * The home is the active engine home: the shell default unless the user adopted
 * another one. It is the value the core child writes into `HARUYUKI_HOME`. This
 * module never derives a home of its own.
 *
 * The claim name is duplicated from `packages/core/src/engine/home-lock.ts`: the
 * engine facade does not export that module through its package entry points,
 * and a deep import into the package is not part of its contract. Only the
 * directory's existence is read -- its contents (pid, heartbeat) belong to the
 * engine, and re-implementing its staleness rules here would let this shell
 * report a stale claim as a live one.
 */

import { statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

/** The claim directory the engine creates inside the home it owns. */
export const ENGINE_HOME_CLAIM_DIR = ".haruyuki-engine-home-lock";

/**
 * Whether a claim exists in `home`.
 *
 * Synchronous because its only caller is a status listener, which the core pipe
 * delivers as a value: the check is one `stat`, on a path that has already
 * failed to start once, and making the listener async would reorder it against
 * the phase the panel is showing.
 *
 * @param home the core child's `paths.userData`
 * @returns whether the engine's claim directory exists
 */
export function isHomeClaimed(home: string): boolean {
  try {
    return statSync(join(home, ENGINE_HOME_CLAIM_DIR)).isDirectory();
  } catch {
    return false;
  }
}

/** Allow the previous extension host to release its home during a window reload. */
export async function waitForHomeRelease(home: string, current: () => boolean): Promise<boolean> {
  const deadline = Date.now() + 6_000;
  while (current() && isHomeClaimed(home) && Date.now() < deadline) await setTimeout(150);
  return current() && !isHomeClaimed(home);
}
