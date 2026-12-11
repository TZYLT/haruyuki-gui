/**
 * Reading the facts a failure page shows out of the resolver's answer.
 *
 * The resolver speaks in sentences because a log line is read by a person; the
 * page shows lists because a list is what a user can act on. This module is the
 * one place those two forms meet, so no rendering code ever parses prose and no
 * sentence is reworded without the lists following it.
 *
 * It was carved out of the controller when that file reached its line budget.
 * The split is by responsibility and not by size: everything here is pure, takes
 * data in and returns data out, and has no idea that a process or a panel
 * exists.
 */

import type { RuntimeFailureKind } from "../core/ipc.js";

/**
 * How a refusal from `./engine-source.ts` is reported in the runtime's words.
 *
 * The resolver answers in the terms of its search; the panel's failure kinds are
 * the runtime's. This table is the whole translation, so the two vocabularies
 * meet in exactly one place.
 *
 * `version-unknown` keeps its own kind rather than folding into `missing-engine`:
 * a folder that is there and cannot say what version it is would otherwise be
 * reported as a folder that does not exist, which names the wrong problem and
 * hides the one fact that explains it.
 */
const FAILURE_FOR_REASON: Readonly<Record<string, RuntimeFailureKind>> = {
  missing: "missing-engine",
  "invalid-dir": "invalid-dir",
  "version-unknown": "version-unknown",
};

/**
 * The failure kind one resolver reason maps to.
 *
 * An unrecognised reason is a discovery failure by default: a page that says
 * "not found" is wrong but harmless, where a page that throws during a failure
 * is the worst possible moment for it.
 *
 * @param reason a reason from the resolver
 * @returns the runtime failure kind
 */
export function failureKindFor(reason: string): RuntimeFailureKind {
  return FAILURE_FOR_REASON[reason] ?? "missing-engine";
}

/**
 * Split one failure sentence back into the entries it named.
 *
 * The resolver builds its sentence as `<dir>: <entry> is missing, <entry> is not
 * a directory`, and that list is exactly the repair list a user needs. It is
 * read here -- once, at the boundary -- rather than in the page, so no rendering
 * code parses prose. A sentence that does not have the shape yields nothing
 * instead of guessing.
 *
 * @param detail the resolver's sentence, when there is one
 * @returns the entries, without the `is missing` / `is not a ...` tails
 */
export function missingEntriesOf(detail: string | undefined): {
  missingEntries?: readonly string[];
} {
  if (detail === undefined) return {};

  const entries = new Set<string>();

  for (const match of detail.matchAll(/\b([\w.-]+) is (?:missing|not a [a-z]+)\b/g)) {
    if (match[1] !== undefined && match[1].length > 0) entries.add(match[1]);
  }

  return entries.size === 0 ? {} : { missingEntries: [...entries] };
}

/**
 * The places worth showing a user who has to go and find the engine.
 *
 * Deliberately NOT every directory the resolver walks. `PATH` on a real machine
 * holds dozens of directories that have nothing to do with engines -- `system32`,
 * a CUDA toolkit, a Java install -- and the resolver only looks for an engine
 * package *inside* each one. Listing those inputs would tell the user the shell
 * read an environment variable, which is not something they can act on, and would
 * bury the one entry they chose themselves under that noise.
 *
 * What is left is exactly what a user can act on:
 *
 * 1. the `enginePath` value they set -- the one line they own, so it leads;
 * 2. every directory that was actually opened and refused, which is the folder
 *    to go and repair.
 *
 * Both arrive as data. The refused directories used to be read back out of the
 * resolver's sentence with a line-anchored pattern, which could never match:
 * every note begins with prose ("the picked directory does not name a usable
 * engine: ..."), never with a path. The list was therefore always just the
 * configured value, and the one useful entry never appeared.
 *
 * @param configured the `enginePath` value the shell read, when one is set
 * @param inspected the directories the resolver opened and refused
 * @returns the paths to show, or nothing when there are none worth showing
 */
export function searchedPathsOf(
  configured: string | undefined,
  inspected: readonly string[] | undefined,
): { searchedPaths?: readonly string[] } {
  const paths: string[] = [];

  if (configured !== undefined && configured.trim() !== "") paths.push(configured.trim());

  for (const dir of inspected ?? []) paths.push(dir);

  const unique = [...new Set(paths.filter((path) => path !== ""))];

  return unique.length === 0 ? {} : { searchedPaths: unique };
}

/**
 * The facts about the holder of a refused home, as the page draws them.
 *
 * A second instance cannot start, and the only useful thing it can say is who
 * holds the directory and whether that holder can be taken over. Those facts
 * live in the claim; this module carries them out of it without re-deriving
 * anything -- `alive` and `stale` are the lock's own verdicts, not this shell's.
 *
 * Everything but `homeDir` is optional on purpose: the claim may predate a field
 * (a legacy record has no engine pid, shell or heartbeat), and a page that
 * invented one would offer a takeover it cannot perform.
 */
export interface HomeInUseHolder {
  /** The directory the other process holds. */
  readonly homeDir: string;
  /** Shell family that holds it, when the claim names one. */
  readonly shell?: "desktop" | "vscode" | null;
  /** Process that wrote the claim; never a stop target. */
  readonly hostPid?: number;
  /** Child engine that host started; the only stop target a takeover may use. */
  readonly enginePid?: number;
  /** When the holder claimed the home, in epoch milliseconds. */
  readonly startedAt?: number;
  /** The holder's last beat, in epoch milliseconds, when one was recorded. */
  readonly heartbeatAt?: number | null;
  /** Whether the holder's process still existed when the claim was read. */
  readonly alive?: boolean;
  /** Whether the claim counts as reclaimable by the lock's own threshold. */
  readonly stale?: boolean;
  /** True when the record predates the identity fields. */
  readonly legacy?: boolean;
}

/**
 * The extra field the panel needs when the engine refused a home another
 * process owns.
 *
 * The core child reports the refusal as `start-failed`, the same kind it uses
 * for every start that did not come up, so the kind alone cannot name the cause.
 * `homeInUse` is that name: the page switches on it and shows the directory the
 * other process holds, plus -- when the claim was readable -- who holds it and
 * what a takeover would act on. It is not part of the child's message, because
 * the child has no structural fact to send -- the detail it produces is a
 * sentence.
 */
export interface HomeRefusal {
  readonly homeInUse: HomeInUseHolder;
}

/**
 * The holder view the claim reader returns, narrowed to what the page draws.
 *
 * Structural rather than imported: this module stays pure data in and data out,
 * and it has no business knowing which package owns the lock.
 */
export interface HomeHolderFacts {
  readonly shell?: "desktop" | "vscode" | null;
  readonly hostPid?: number;
  readonly enginePid?: number;
  readonly startedAt?: number;
  readonly heartbeatAt?: number | null;
  readonly alive?: boolean;
  readonly stale?: boolean;
  readonly legacy?: boolean;
}

/**
 * Add the held-home name to a start failure when the home is still claimed.
 *
 * A claim that is present after a failed start is the engine's own evidence that
 * it refused: it releases the claim it took on every other failure path, so a
 * claim that remains belongs to the other process. A claim that has gone by the
 * time the status arrives means the other process let go, and the failure then
 * stays the generic one a retry can clear.
 *
 * The holder's details travel only when the caller read them; a claim that was
 * present but unreadable still produces the directory, which is the one fact the
 * heading needs.
 *
 * @param failure the child's failure, when it sent one
 * @param home the engine home from the child's own `paths.userData`
 * @param claimed whether a claim directory exists at `home`
 * @param holder the holder's structured facts, when the caller read the claim
 * @returns the extra field, or nothing when this is not a held home
 */
export function homeRefusalOf(
  failure: { readonly kind: string } | undefined,
  home: string,
  claimed: boolean,
  holder?: HomeHolderFacts | null,
): HomeRefusal | undefined {
  if (failure === undefined || failure.kind !== "start-failed" || !claimed) return undefined;

  if (holder === undefined || holder === null) return { homeInUse: { homeDir: home } };

  const enginePid = holder.enginePid;
  const hostPid = holder.hostPid;
  const startedAt = holder.startedAt;
  const heartbeatAt = holder.heartbeatAt;

  return {
    homeInUse: {
      homeDir: home,
      ...(holder.shell === undefined ? {} : { shell: holder.shell }),
      ...(hostPid === undefined ? {} : { hostPid }),
      ...(enginePid === undefined ? {} : { enginePid }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(heartbeatAt === undefined ? {} : { heartbeatAt }),
      ...(holder.alive === undefined ? {} : { alive: holder.alive }),
      ...(holder.stale === undefined ? {} : { stale: holder.stale }),
      ...(holder.legacy === undefined ? {} : { legacy: holder.legacy }),
    },
  };
}
