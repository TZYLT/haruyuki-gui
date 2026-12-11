/**
 * The "another process owns this engine home" failure, as the shell reports it.
 *
 * The engine facade claims `<HARUYUKI_HOME>/.haruyuki-engine-home-lock` before
 * it spawns anything, and refuses the second claimant. The refusal reaches this
 * process as a `SPAWN_FAILED` start failure whose detail is a human sentence
 * naming the holder's pid, start time and heartbeat. That sentence is for the
 * log: nothing here reads it for control flow.
 *
 * What this module reads instead is the fact the engine itself acted on - the
 * claim directory named by the spawn spec's own home - so the classification is
 * a filesystem observation and not a phrase match. The spec is the only source
 * of the home: `HARUYUKI_HOME` is what the child will actually use, and a second
 * derivation here could disagree with it about which directory is at stake.
 *
 * The claim's name is the core's own (`HOME_LOCK_DIR_NAME`, through
 * `isEngineHomeClaimed`): the directory used to be copied into each shell, which
 * made one rule two constants that could drift apart.
 */

import type { EngineSpawnSpec } from "@haruyuki/core";
import { isEngineHomeClaimed } from "@haruyuki/core";

import type { RuntimeFailure } from "../shared/runtime.js";

/** The environment variable that carries the engine home to the child. */
export const ENGINE_HOME_ENV = "HARUYUKI_HOME";

/**
 * The home a spawn spec carries, or `undefined` when it names none.
 *
 * A spec without the variable asks the engine for a no-op claim (the facade
 * documents that as "nothing to guard"), so there is no conflict to report.
 *
 * @param spec the spec the failed start was given
 * @returns the home, or `undefined` when the spec names none
 */
export function homeOfSpec(spec: EngineSpawnSpec): string | undefined {
  const home = spec.env[ENGINE_HOME_ENV];

  return home === undefined || home.trim() === "" ? undefined : home;
}

/**
 * Whether another process's claim is present in `home`.
 *
 * Delegated to the core's own existence rule: only the claim directory's
 * presence is read, so this shell never re-implements the engine's collision,
 * heartbeat and staleness decisions. The engine already made that decision when
 * it refused; this asks the one question left.
 *
 * @param home the engine home from the failed spec
 * @returns whether the claim directory exists
 */
export async function isHomeClaimed(home: string): Promise<boolean> {
  return isEngineHomeClaimed(home);
}

/** The facts a failed engine start carries into the classification. */
export interface EngineStartFailureFacts {
  /** The technical sentence from the facade; for the log, never for branching. */
  readonly detail?: string;
  /** The home the failed spec carried, when a spec was built. */
  readonly engineHome?: string;
}

/** Where the failure happened, for the page's secondary facts. */
export interface StartFailureContext {
  /** The engine bundle's directory, when the start had one. */
  readonly engineDir?: string;
  /** The directory the log lives in. */
  readonly logsDir: string;
}

/**
 * Turn a failed start into the failure the renderer shows.
 *
 * A held home is a class of its own because its answer is not "try again": the
 * other process is not this shell's to stop, so the page offers a different
 * directory or a clean exit. Every other start failure keeps the generic
 * sentence, because only the paragraph in the log says what happened.
 *
 * @param facts what the failed start reported
 * @param context where it failed
 * @returns the failure the renderer's channel carries
 */
export async function classifyStartFailure(
  facts: EngineStartFailureFacts,
  context: StartFailureContext,
): Promise<RuntimeFailure> {
  const detail = facts.detail ?? "The engine did not start; see the log for the spawn failure.";
  const engineDir = context.engineDir === undefined ? {} : { engineDir: context.engineDir };

  if (facts.engineHome !== undefined && (await isHomeClaimed(facts.engineHome))) {
    return {
      kind: "home-in-use",
      detail,
      homeDir: facts.engineHome,
      logPath: context.logsDir,
      ...engineDir,
    };
  }

  return { kind: "start-failed", detail, logPath: context.logsDir, ...engineDir };
}
