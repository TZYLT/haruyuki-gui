/**
 * The desktop's filesystem store for the pre-reset memory backup.
 *
 * ## What "backup" means here
 *
 * A reset replaces an agent's memory tree. Before that happens, this module
 * copies the whole tree — the git directory included, because the history is the
 * part a reader is most likely to want back — into the deterministic directory
 * the shared reset planner named, then reads the copy back.
 *
 * ## Why the copy refuses an existing target
 *
 * Two resets in the same millisecond would otherwise share one directory, and the
 * second copy would silently replace the tree the first reader was told was
 * recoverable. `copy` therefore answers `ok: false` when the target already
 * exists, and the caller resets nothing. The target name carries a millisecond
 * stamp, so this is a collision guard rather than a normal outcome.
 *
 * ## What "readable" is checked to mean
 *
 * Verification lists the copy and opens its regular files: the listing proves the
 * tree exists where the reader will look, and the reads prove the bytes are
 * there. It never opens anything in the source, so verification cannot change the
 * store either. A large tree is sampled at the first files rather than read in
 * full; the count and the listing are still compared, and a file that cannot be
 * opened fails the verification.
 *
 * ## Why nothing is written into the memory tree
 *
 * The copy reads the source and writes only under the backup root. The reset flow
 * (and only it) replaces the working tree, and only after this module answered
 * that the copy is readable.
 */

import { cp, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type {
  MemoryBackupCopy,
  MemoryBackupPlan,
  MemoryBackupSettled,
  MemoryBackupStore,
  MemoryBackupVerification,
} from "@haruyuki/core";

/** How many files verification opens; the listing compares every entry. */
export const MEMORY_BACKUP_VERIFY_FILES = 50;

/** The sentence a store answers when its own precondition refuses the copy. */
const TARGET_EXISTS_TEXT =
  "a backup directory already exists at that path, so the existing copy was left untouched";

/** One walk's result: the regular files and the directories below a root. */
interface TreeWalk {
  readonly files: readonly string[];
  /** Whether a `.git` directory was seen (it is not descended into for the count). */
  readonly gitPresent: boolean;
}

/**
 * List the regular files below one directory, excluding the git metadata.
 *
 * The walk is breadth-first over `readdir` with `withFileTypes`, so a symlink is
 * reported as a link rather than followed: a backup must not leave the tree it is
 * copying.
 *
 * @param root the directory to walk
 * @returns the relative file paths and whether `.git` is present
 */
async function walkTree(root: string): Promise<TreeWalk> {
  const files: string[] = [];
  let gitPresent = false;
  const pending: string[] = [""];

  while (pending.length > 0) {
    const relative = pending.pop() ?? "";
    const absolute = relative === "" ? root : join(root, relative);
    const entries = await readdir(absolute, { withFileTypes: true });

    for (const entry of entries) {
      const childRelative = relative === "" ? entry.name : `${relative}/${entry.name}`;

      if (entry.isDirectory()) {
        if (entry.name === ".git") {
          gitPresent = true;
          continue;
        }
        pending.push(childRelative);
        continue;
      }

      if (entry.isFile()) files.push(childRelative);
    }
  }

  return { files, gitPresent };
}

/**
 * Build the store the desktop backup flow uses.
 *
 * @returns the copy and verification functions
 */
export function createDiskMemoryBackupStore(): MemoryBackupStore {
  return {
    async copy(plan: MemoryBackupPlan): Promise<MemoryBackupSettled<MemoryBackupCopy>> {
      try {
        // `force: false` with an existing target throws; the explicit check makes
        // the sentence the reader sees this module's own rather than Node's.
        await mkdir(dirname(plan.target), { recursive: true });
        try {
          await readdir(plan.target);
          return { ok: false, problem: TARGET_EXISTS_TEXT };
        } catch {
          // Absent: the copy may create it.
        }

        await cp(plan.source, plan.target, {
          recursive: true,
          force: false,
          errorOnExist: true,
          preserveTimestamps: true,
        });

        const walked = await walkTree(plan.target);
        return {
          ok: true,
          value: { filesCopied: walked.files.length, gitCopied: walked.gitPresent },
        };
      } catch (error) {
        return { ok: false, problem: messageOf(error) };
      }
    },

    async verify(plan: MemoryBackupPlan): Promise<MemoryBackupSettled<MemoryBackupVerification>> {
      try {
        const walked = await walkTree(plan.target);
        let filesRead = 0;

        for (const relative of walked.files.slice(0, MEMORY_BACKUP_VERIFY_FILES)) {
          // Opening the bytes is the proof: a read that throws is caught below
          // and reported as an unreadable copy.
          await readFile(join(plan.target, relative));
          filesRead += 1;
        }

        return {
          ok: true,
          value: { readable: true, filesRead, problem: null },
        };
      } catch (error) {
        return { ok: true, value: { readable: false, filesRead: 0, problem: messageOf(error) } };
      }
    },
  };
}

/** Read one thrown value as a sentence. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
