/**
 * The read-only filesystem probes the native editor commands are given.
 *
 * ## Why this is its own module
 *
 * Two commands read a path and decide whether the editor can be handed it: the
 * memory-folder command probes one directory, and the two file commands probe one
 * file and its size. Both are the same act -- one `stat`, classified -- and both
 * are the composition root's half rather than the command module's, because the
 * command modules must run in a plain `node` process without touching the
 * filesystem themselves. Keeping the classification here means the two commands
 * cannot disagree about what `ENOENT` means.
 *
 * ## Why nothing here writes
 *
 * These probes serve commands whose whole promise is "show me what is there".
 * Browsing a memory folder must not create it, and opening a file must not touch
 * its timestamp beyond what the read does; a probe that called `mkdir` or
 * `writeFile` first would change what is being inspected. There is no create
 * path in this module at all, so a caller cannot accidentally take one.
 *
 * ## Why an unknown error is a value, not a throw
 *
 * The commands classify a refusal into a sentence the reader sees. A probe that
 * threw would reach the command as an unhandled failure and be reported as the
 * command's own bug rather than as the path's state, so every error is classified
 * here and the two arms the reader can act on (`missing`, `denied`) stay apart
 * from the arm they cannot (`unknown`).
 */

import { stat } from "node:fs/promises";

import type { MemoryFolderProbe } from "./memory-folder-command.js";
import type { NativeFileProbe } from "./native-file-commands.js";

/** Error codes that mean the path is not there. */
const NOT_FOUND_CODES = new Set(["ENOENT", "ENOTDIR"]);

/** Error codes that mean the system refused the read. */
const DENIED_CODES = new Set(["EACCES", "EPERM"]);

/**
 * Read the `code` a thrown filesystem error carries.
 *
 * @param error whatever was thrown
 * @returns the code when it is a string, else `null`
 */
function codeOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;

  const code = (error as { readonly code?: unknown }).code;

  return typeof code === "string" ? code : null;
}

/** @param error whatever a probe threw @returns the refusal it names, or `null` */
function refusalOf(error: unknown): "missing" | "denied" | null {
  const code = codeOf(error);

  if (code === null) return null;
  if (NOT_FOUND_CODES.has(code)) return "missing";
  if (DENIED_CODES.has(code)) return "denied";

  return null;
}

/**
 * Probe one directory the memory-folder command was given.
 *
 * @param path an absolute path, as the engine reported it
 * @returns what the read found
 */
export async function probeMemoryFolder(path: string): Promise<MemoryFolderProbe> {
  try {
    const stats = await stat(path);

    return stats.isDirectory() ? { kind: "directory" } : { kind: "not-directory" };
  } catch (error) {
    const refusal = refusalOf(error);

    return refusal === null ? { kind: "unknown" } : { kind: refusal };
  }
}

/**
 * Probe one file the file and diff commands were given.
 *
 * @param path an absolute path
 * @returns the file and its size, or why it is not one
 */
export async function probeNativeFile(path: string): Promise<NativeFileProbe> {
  try {
    const stats = await stat(path);

    return stats.isFile() ? { kind: "file", size: stats.size } : { kind: "directory" };
  } catch (error) {
    const refusal = refusalOf(error);

    return refusal === null ? { kind: "unknown" } : { kind: refusal };
  }
}
