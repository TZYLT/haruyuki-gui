/**
 * Filesystem primitives of the engine-home claim.
 *
 * The claim is a directory, `<home>/.haruyuki-engine-home-lock`, plus two files
 * inside it: the holder record, whose shape is documented in
 * `home-lock-holder.ts`, and the heartbeat marker, whose mtime is the
 * authoritative beat. This module owns the paths, the read/delete helpers and
 * the small errno checks the claim protocol builds on.
 *
 * Nothing here makes a decision: staleness lives in `home-lock-stale.ts`, and
 * ownership lives in `home-lock.ts`, so each rule has exactly one owner.
 */

import { readFile, rmdir, stat, unlink } from "node:fs/promises";
import path from "node:path";

import { HOLDER_FILE_NAME, HOLDER_TEMP_FILE_NAME, parseHolderRecord } from "./home-lock-holder";
import type { HolderRecord } from "./home-lock-holder";

/** Name of the claim directory inside the engine home. */
export const HOME_LOCK_DIR_NAME = ".haruyuki-engine-home-lock";

/** Heartbeat marker; its mtime is the beat every build understands. */
export const HEARTBEAT_FILE_NAME = "heartbeat";

/** Suffix of the short-lived mutex directory that serialises reclaim and release. */
export const GUARD_DIR_SUFFIX = ".reclaim";

/** The claim directory of one home. */
export function lockDirectory(home: string): string {
  return path.join(home, HOME_LOCK_DIR_NAME);
}

/** The reclaim guard of one home; a sibling of its claim directory. */
export function guardDirectory(home: string): string {
  return `${lockDirectory(home)}${GUARD_DIR_SUFFIX}`;
}

/**
 * Read the record inside `directory`, or `null` when there is none to trust.
 *
 * A record is replaced atomically, so a transient open failure (a scanner
 * holding the file, a rename in flight) must not read as "no holder". One retry,
 * then report unknown; the caller treats that as unreadable, not as an owner
 * that never existed.
 */
export async function readHolder(directory: string): Promise<HolderRecord | null> {
  const file = path.join(directory, HOLDER_FILE_NAME);
  let text: string;

  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return null;
    }

    try {
      text = await readFile(file, "utf8");
    } catch {
      return null;
    }
  }

  return parseHolderRecord(text);
}

/** Delete the files this lock owns, including a leftover temporary, then the directory. */
export async function removeClaimFiles(home: string): Promise<void> {
  const directory = lockDirectory(home);

  await unlink(path.join(directory, HOLDER_FILE_NAME)).catch(() => undefined);
  await unlink(path.join(directory, HOLDER_TEMP_FILE_NAME)).catch(() => undefined);
  await unlink(path.join(directory, HEARTBEAT_FILE_NAME)).catch(() => undefined);
  await rmdir(directory).catch(() => undefined);
}

/** `stat` the target, or `null` when it does not exist (or cannot be read). */
export async function statOrNull(target: string): Promise<{ mtimeMs: number } | null> {
  try {
    return await stat(target);
  } catch {
    return null;
  }
}

/** Whether a filesystem failure means "the path already exists". */
export function isAlreadyExists(error: unknown): boolean {
  return errorCode(error) === "EEXIST";
}

/** The `code` of a filesystem error, or `undefined` for anything else. */
export function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }

  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/** Wait before retrying a guard that another process holds. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
