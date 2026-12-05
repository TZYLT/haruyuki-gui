/**
 * The desktop's mount of the memory store-lifecycle route.
 *
 * ## Why this file exists at all
 *
 * `createMemoryLifecyclePorts` is pure: it takes a sender, a file action and a
 * backup store, so a test drives it without Electron. The pieces only the running
 * application has — where Electron keeps user data, and therefore where backups
 * live — are gathered here, beside the other composition modules. The route
 * itself is the memory channel the app already registers, so mounting means
 * handing its registrar one more port.
 *
 * ## Where a backup goes
 *
 * `<userData>/memory-backups/<agent slug>/<UTC stamp>`. The shared planner derives
 * the last two segments; this module only names the root, and it is the same root
 * on every run of the same profile, so a reader can find yesterday's copy again.
 *
 * ## What is not composed here
 *
 * The sender and the file action belong to the memory/topic composition, which
 * already builds them over the command lifecycle. Passing them in keeps one
 * command client in the process instead of a second one for this route.
 */

import { app } from "electron";
import { join } from "node:path";

import type { MemoryActions, MemorySend } from "@haruyuki/core";

import { createDiskMemoryBackupStore } from "./memory-backup-store.js";
import { createMemoryLifecyclePorts } from "./memory-lifecycle-ports.js";
import type { MemoryLifecyclePorts } from "./memory-lifecycle-ipc.js";

/** The folder name under `userData` that holds every memory backup. */
export const MEMORY_BACKUP_DIR = "memory-backups";

/**
 * The root every memory backup is written under.
 *
 * @param userData `app.getPath("userData")`
 * @returns the absolute backup root
 */
export function memoryBackupRootOf(userData: string): string {
  return join(userData, MEMORY_BACKUP_DIR);
}

/** What this mount needs from the composition root. */
export interface DesktopMemoryLifecycleInput {
  /** The file-tree action, for the reset preview's listing read. */
  readonly memory: Pick<MemoryActions, "list">;
  /** The process's one command sender. */
  readonly send: MemorySend;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string) => void;
}

/**
 * Compose the lifecycle route's ports with the desktop's own backup location.
 *
 * @param input the sender, the file action and an optional sink
 * @returns the eight functions the memory route mounts
 */
export function createDesktopMemoryLifecyclePorts(
  input: DesktopMemoryLifecycleInput,
): MemoryLifecyclePorts {
  return createMemoryLifecyclePorts({
    memory: input.memory,
    send: input.send,
    backupRoot: memoryBackupRootOf(app.getPath("userData")),
    store: createDiskMemoryBackupStore(),
    ...(input.log === undefined ? {} : { log: input.log }),
  });
}
