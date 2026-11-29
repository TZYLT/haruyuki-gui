/**
 * The filesystem half of home discovery: what one candidate path actually is.
 *
 * Why this exists
 *   {@link discoverHomes} decides which candidates a shell may offer, but it
 *   deliberately takes the filesystem facts as input so the model itself can
 *   never open a settings file. This module produces those facts for both
 *   shells from one place, so the desktop and the editor cannot disagree about
 *   what "recognisable", "accessible" or "occupied" means.
 *
 * What is read, and what is not
 *   Only {@link ENGINE_HOME_MARKERS} names and the shared home-lock directory
 *   are inspected. Each name is `stat`ed directly; the directory is never
 *   enumerated. That keeps the read narrow (seven names, no listing that could
 *   expose other files) and makes case identity the operating system's answer:
 *   on Windows `SETTINGS.JSON` resolves to the marker, on Linux it does not,
 *   because that is what the engine itself would see when it opens the same
 *   path. No marker and no holder file is opened, so a settings file that holds
 *   provider credentials is never read.
 *
 *   A marker with the right name but the wrong kind is a pseudo-marker, not a
 *   home: a directory named `settings.json`, or a plain file named like a data
 *   directory, is ignored. The lock follows the engine's own rule as well - a
 *   claim is the shared lock *directory*, so a plain file with that name is not
 *   an owner.
 *
 * Read errors
 *   A path that does not exist is `"absent"`; any other `stat`, `access` or
 *   marker error is remembered and reported as `accessible: false`, never as an
 *   empty directory. "Unrecognised" means the directory was read and held no
 *   marker; an entry this process could not read must not be described as a
 *   directory that simply has no engine data.
 */

import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";

import { ENGINE_HOME_MARKERS, type HomeEntryKind, type HomeObservation } from "./home-discovery.js";
import { HOME_LOCK_DIR_NAME } from "./home-lock.js";

/** The kind each marker has when the engine owns it. */
const MARKER_KINDS: Readonly<Record<(typeof ENGINE_HOME_MARKERS)[number], "file" | "directory">> = {
  "settings.json": "file",
  "sessions.jsonl": "file",
  "schedules.json": "file",
  channels: "directory",
  transcripts: "directory",
  worktrees: "directory",
  "lc-local-backend": "directory",
};

/** A `stat` outcome for the home itself; `"unreadable"` is an unknown entry. */
type HomeEntry = HomeEntryKind | "unreadable";

/** One marker's answer, distinguishing a real match from a name-only decoy. */
type MarkerAnswer = "match" | "absent" | "mismatch" | "error";

/** A probe with an explicit error flag, so an unreadable entry is not `absent`. */
interface ClaimAnswer {
  readonly found: boolean;
  readonly readFailed: boolean;
}

/**
 * Observe one candidate engine home.
 *
 * The result is exactly what {@link HomeObservation} carries: the entry kind,
 * whether this process can read and write the directory, whether at least one
 * engine marker has the expected kind, and whether the shared lock directory is
 * present. A relative path is rejected because the engine and the shell would
 * resolve it against different working directories.
 *
 * @param home absolute path to inspect
 * @returns the filesystem facts a discovery decision needs
 * @throws {TypeError} when `home` is not absolute
 */
export async function inspectEngineHome(home: string): Promise<HomeObservation> {
  if (!path.isAbsolute(home)) {
    throw new TypeError(`engine home must be an absolute path: ${home}`);
  }

  const entry = await entryOf(home);

  if (entry !== "directory") {
    return {
      entry: entry === "unreadable" ? "directory" : entry,
      accessible: false,
      recognisable: false,
      claimed: false,
    };
  }

  const [usable, markers, claim] = await Promise.all([
    isUsableDirectory(home),
    findMarker(home),
    readClaim(home),
  ]);

  return {
    entry: "directory",
    accessible: usable && !markers.readFailed && !claim.readFailed,
    recognisable: markers.found,
    claimed: claim.found,
  };
}

/** Classify the path itself; a missing path is a value, an unknown error is not. */
async function entryOf(home: string): Promise<HomeEntry> {
  try {
    return (await stat(home)).isDirectory() ? "directory" : "file";
  } catch (error) {
    return isMissing(error) ? "absent" : "unreadable";
  }
}

/** Whether the engine could list, traverse and write the directory. */
async function isUsableDirectory(home: string): Promise<boolean> {
  try {
    await access(home, constants.R_OK | constants.W_OK | constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

/** Find one marker with the kind the engine expects, remembering read errors. */
async function findMarker(home: string): Promise<{ found: boolean; readFailed: boolean }> {
  let readFailed = false;

  for (const marker of ENGINE_HOME_MARKERS) {
    const answer = await markerAt(path.join(home, marker), MARKER_KINDS[marker]);

    if (answer === "match") return { found: true, readFailed };
    if (answer === "error") readFailed = true;
  }

  return { found: false, readFailed };
}

/** One marker's answer; exact-name `stat` is what makes case identity platform-true. */
async function markerAt(file: string, expected: "file" | "directory"): Promise<MarkerAnswer> {
  try {
    const info = await stat(file);
    const actual = info.isFile() ? "file" : info.isDirectory() ? "directory" : "other";

    return actual === expected ? "match" : "mismatch";
  } catch (error) {
    return isMissing(error) ? "absent" : "error";
  }
}

/** Whether the shared claim directory is there, without reading its holder. */
async function readClaim(home: string): Promise<ClaimAnswer> {
  try {
    return {
      found: (await stat(path.join(home, HOME_LOCK_DIR_NAME))).isDirectory(),
      readFailed: false,
    };
  } catch (error) {
    return isMissing(error)
      ? { found: false, readFailed: false }
      : { found: false, readFailed: true };
  }
}

/** Whether an error means "there is nothing at this path". */
function isMissing(error: unknown): boolean {
  const code = errorCode(error);

  return code === "ENOENT" || code === "ENOTDIR";
}

/** The `code` on a Node filesystem error, if it carries one. */
function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;

  const code = (error as { code?: unknown }).code;

  return typeof code === "string" ? code : undefined;
}
