/**
 * The host half of a memory reset: a read-only preview, then a verified copy of
 * the store before the engine is asked to replace it.
 *
 * ## Why the preview sends only reads
 *
 * Opening the reset confirmation must change nothing: a reader who cancels has to
 * be exactly where they started. `memory.sync` is the engine's validator, and it
 * creates the repository when none exists, so it cannot run before the reader has
 * agreed to a reset. The preview therefore reads two things that only report
 * state — the folder listing (`memory.list`: enabled flag, file count, initialized
 * flag) and the repository/remote status (`memory.remoteStatus`: whether a git
 * repository exists) — and never touches the store.
 *
 * ## The order this module enforces after the confirmation
 *
 * 1. re-read the repository's presence (`memory.remoteStatus`, a read); an
 *    answer that disagrees with what the confirmation stated refuses the reset
 *    before anything is copied, so a store that changed under the reader is not
 *    replaced;
 * 2. when there is nothing to preserve, send the reset directly — the engine
 *    only initialises the store it was told to reset;
 * 3. otherwise read the position (`memory.sync`). The repository exists at this
 *    point, so the engine's sync has nothing to create; it answers the directory
 *    and the position;
 * 4. derive the deterministic backup directory from the root, the agent and the
 *    instant, copy the tree, read the copy back;
 * 5. only then send `memory.reset`;
 * 6. report both backup paths, whether the reset succeeded or failed.
 *
 * A copy or verification failure stops before step 5: the store is not touched,
 * and the failure says the backup, not the reset, is what failed. A failed reset
 * keeps the copy's path in the answer, because that path is the recoverable one.
 *
 * ## Why the path is a function of its inputs
 *
 * The backup directory is `<root>/<agent slug>/<UTC stamp>`. The same root, agent
 * and instant always produce the same path, so a host can log it before copying
 * it, a test can predict it, and a reader can find it again without a database.
 * The stamp is UTC rather than local time so a machine's time zone cannot rename
 * yesterday's backup.
 *
 * The store itself is injected: this module never imports `node:fs`. A shell
 * supplies the copy and the read-back, which is what lets the ordering above be
 * tested with a fake store and no filesystem at all.
 */

import type {
  MemoryRemoteStatusReading,
  MemoryResetReading,
  MemorySyncReading,
} from "./memory-lifecycle.js";
import type { MemoryFailure, MemoryListReading, MemorySettled } from "./memory.js";

/** The directories one backup moves between. */
export interface MemoryBackupPlan {
  /** The memory directory as the engine named it. */
  readonly source: string;
  /** The host's own copy of it, which the host creates. */
  readonly target: string;
}

/** What one copy did. */
export interface MemoryBackupCopy {
  /** Regular files copied, `.git` excluded from the count. */
  readonly filesCopied: number;
  /** Whether the repository metadata was copied too. */
  readonly gitCopied: boolean;
}

/** What reading the copy back found. */
export interface MemoryBackupVerification {
  /** Whether the copy can be listed and its files opened. */
  readonly readable: boolean;
  /** Files the verification opened. */
  readonly filesRead: number;
  /** The store's own sentence when the copy could not be read. */
  readonly problem: string | null;
}

/** A settled store operation: the value, or the store's own problem sentence. */
export type MemoryBackupSettled<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

/**
 * The filesystem work a host supplies.
 *
 * `copy` must not overwrite an existing backup directory: two resets in the same
 * instant would otherwise share one copy, and the second would silently replace
 * the first reader's recoverable tree. A store that finds its target present
 * answers `ok: false` instead.
 */
export interface MemoryBackupStore {
  readonly copy: (plan: MemoryBackupPlan) => Promise<MemoryBackupSettled<MemoryBackupCopy>>;
  readonly verify: (
    plan: MemoryBackupPlan,
  ) => Promise<MemoryBackupSettled<MemoryBackupVerification>>;
}

/** What a confirmation needs to show before a reset is confirmed. */
export interface MemoryResetPlan {
  readonly agentId: string;
  /** Whether the engine reports a git repository now; read, never created. */
  readonly repoPresent: boolean;
  /** Files the folder listing reported, or `null` when it reported no count. */
  readonly files: number | null;
  /** Whether the store setting is on, as the listing reported it. */
  readonly storeEnabled: boolean | null;
  /** The directory the backup is written under; the stamp is named afterwards. */
  readonly backupRoot: string;
}

/** The outcome of one orchestrated reset. */
export type MemoryResetOutcome =
  | {
      readonly ok: true;
      readonly reading: MemoryResetReading;
      /** The host's verified copy, or `null` when there was nothing to copy. */
      readonly backupPath: string | null;
      readonly filesCopied: number;
      /** The engine's own backup path, when it reported one. */
      readonly engineBackupPath: string | null;
      readonly memoryDirectory: string | null;
    }
  | {
      readonly ok: false;
      readonly failure: MemoryFailure;
      /** The recoverable copy, when one exists; kept on a failed reset too. */
      readonly backupPath: string | null;
      readonly memoryDirectory: string | null;
      /** Whether the engine's reset command was sent at all. */
      readonly resetSent: boolean;
    };

/** What the orchestrator needs. */
export interface MemoryResetDeps {
  /** The read-only reads the preview and the re-validation use. */
  readonly reads: {
    readonly list: (request: {
      readonly agentId: string;
    }) => Promise<MemorySettled<MemoryListReading>>;
    readonly remoteStatus: (request: {
      readonly agentId: string;
    }) => Promise<MemorySettled<MemoryRemoteStatusReading>>;
  };
  /** The lifecycle actions the reset itself uses. */
  readonly actions: {
    readonly sync: (request: {
      readonly agentId: string;
    }) => Promise<MemorySettled<MemorySyncReading>>;
    readonly reset: (request: {
      readonly agentId: string;
    }) => Promise<MemorySettled<MemoryResetReading>>;
  };
  /** The host's copy and read-back. */
  readonly store: MemoryBackupStore;
  /** The directory backups are written under, as the host states it. */
  readonly backupRoot: string;
  /** The clock, injected so the derived path is testable. */
  readonly now: () => Date;
}

/** Trim trailing separators so joining never produces a doubled one. */
function withoutTrailingSeparators(path: string): string {
  return path.replace(/[\\/]+$/, "");
}

/**
 * The agent's folder name inside the backup root.
 *
 * An agent id is an engine identifier, not a path segment: separators and the
 * characters a path cannot hold are replaced, and a name that would still be a
 * traversal on its own (`.` or `..`) becomes the fallback. The result is always
 * one segment, so a backup cannot land outside the root.
 *
 * @param agentId the engine's agent id
 * @returns a safe, non-empty folder name
 */
export function memoryBackupAgentSlug(agentId: string): string {
  const kept = agentId.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return kept === "" || kept === "." || kept === ".." ? "agent" : kept;
}

/** The UTC stamp: `YYYYMMDDTHHmmssSSS`, never local time. */
function backupStampOf(now: Date): string {
  const iso = now.toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(
    14,
    16,
  )}${iso.slice(17, 19)}${iso.slice(20, 23)}`;
}

/**
 * The deterministic backup directory for one reset.
 *
 * The path is a function of the root, the agent and the instant only: the same
 * three inputs always name the same directory, and a different instant names a
 * different one. Separators are `/`, which every host this shell runs on accepts.
 *
 * @param input the backup root, the agent id and the instant
 * @returns the absolute backup directory
 */
export function memoryBackupDirectoryOf(input: {
  readonly root: string;
  readonly agentId: string;
  readonly now: Date;
}): string {
  return `${withoutTrailingSeparators(input.root)}/${memoryBackupAgentSlug(
    input.agentId,
  )}/${backupStampOf(input.now)}`;
}

/**
 * Read the facts a reset confirmation states, without touching the store.
 *
 * Both reads only report state: the listing carries the enabled flag, the
 * initialized flag and the engine's file count; the remote status carries whether
 * a git repository exists. Neither creates the repository, which is what makes a
 * cancelled confirmation a no-op.
 *
 * @param deps the reads, the backup root and the clock
 * @param request the agent whose store is being planned for
 * @returns the plan, or the classified failure that stopped a read
 */
export async function planMemoryReset(
  deps: MemoryResetDeps,
  request: { readonly agentId: string },
): Promise<MemorySettled<MemoryResetPlan>> {
  const listing = await deps.reads.list({ agentId: request.agentId });
  if (!listing.ok) return listing;

  const remote = await deps.reads.remoteStatus({ agentId: request.agentId });
  if (!remote.ok) return remote;

  return {
    ok: true,
    value: {
      agentId: request.agentId,
      repoPresent: remote.value.repoPresent,
      files: listing.value.total ?? (listing.value.empty ? 0 : null),
      storeEnabled: listing.value.memfsEnabled,
      backupRoot: withoutTrailingSeparators(deps.backupRoot),
    },
  };
}

/** The refusal for a target that moved after the confirmation. */
function targetChanged(): { code: "target-changed"; message: string } {
  return {
    code: "target-changed",
    message:
      "The memory store changed after the reset was confirmed, so nothing was reset. Re-open the confirmation to see the current store.",
  };
}

/**
 * Run one orchestrated reset: re-validate, verified backup, then the engine's
 * reset.
 *
 * The store is not touched before the copy has been read back, and the answer
 * always says where the recoverable copy is when one was taken.
 *
 * @param deps the reads, the actions, the store, the backup root and the clock
 * @param request the agent whose store is reset, and the facts it was confirmed on
 * @returns the reset's reading with its paths, or the failure with what it kept
 */
export async function resetMemoryWithBackup(
  deps: MemoryResetDeps,
  request: { readonly agentId: string; readonly expected: MemoryResetPlan },
): Promise<MemoryResetOutcome> {
  // The plan was made for one agent; a confirmation reused for another is not a
  // confirmation of this store.
  if (request.expected.agentId !== request.agentId) {
    return {
      ok: false,
      failure: targetChanged(),
      backupPath: null,
      memoryDirectory: null,
      resetSent: false,
    };
  }

  const remote = await deps.reads.remoteStatus({ agentId: request.agentId });
  if (!remote.ok) {
    return {
      ok: false,
      failure: remote.failure,
      backupPath: null,
      memoryDirectory: null,
      resetSent: false,
    };
  }
  if (remote.value.repoPresent !== request.expected.repoPresent) {
    return {
      ok: false,
      failure: targetChanged(),
      backupPath: null,
      memoryDirectory: null,
      resetSent: false,
    };
  }

  // Nothing to preserve: the store the reader confirmed has no repository, so
  // the reset only initialises it and no copy can exist.
  if (!request.expected.repoPresent) {
    const reset = await deps.actions.reset({ agentId: request.agentId });
    if (!reset.ok) {
      return {
        ok: false,
        failure: reset.failure,
        backupPath: null,
        memoryDirectory: null,
        resetSent: true,
      };
    }
    return {
      ok: true,
      reading: reset.value,
      backupPath: null,
      filesCopied: 0,
      engineBackupPath: reset.value.backupPath,
      memoryDirectory: reset.value.memoryDirectory,
    };
  }

  // The repository exists here, so the engine's sync validates without creating
  // anything. It is still only sent after the reader confirmed the reset.
  const sync = await deps.actions.sync({ agentId: request.agentId });
  if (!sync.ok) {
    return {
      ok: false,
      failure: sync.failure,
      backupPath: null,
      memoryDirectory: null,
      resetSent: false,
    };
  }
  const memoryDirectory = sync.value.memoryDirectory;
  if (!sync.value.repoPresent || sync.value.initialized || memoryDirectory === null) {
    return {
      ok: false,
      failure: targetChanged(),
      backupPath: null,
      memoryDirectory,
      resetSent: false,
    };
  }

  const backupPath = memoryBackupDirectoryOf({
    root: deps.backupRoot,
    agentId: request.agentId,
    now: deps.now(),
  });
  const backup: MemoryBackupPlan = { source: memoryDirectory, target: backupPath };

  const copied = await deps.store.copy(backup);
  if (!copied.ok) {
    return {
      ok: false,
      failure: { code: "backup-failed", message: copied.problem },
      backupPath,
      memoryDirectory,
      resetSent: false,
    };
  }

  const verified = await deps.store.verify(backup);
  if (!verified.ok || !verified.value.readable) {
    const problem = verified.ok
      ? (verified.value.problem ?? "the backup copy could not be read")
      : verified.problem;
    return {
      ok: false,
      failure: { code: "backup-unreadable", message: problem },
      backupPath,
      memoryDirectory,
      resetSent: false,
    };
  }

  const reset = await deps.actions.reset({ agentId: request.agentId });
  if (!reset.ok) {
    return {
      ok: false,
      failure: reset.failure,
      backupPath,
      memoryDirectory,
      resetSent: true,
    };
  }

  return {
    ok: true,
    reading: reset.value,
    backupPath,
    filesCopied: copied.value.filesCopied,
    engineBackupPath: reset.value.backupPath,
    memoryDirectory: reset.value.memoryDirectory ?? memoryDirectory,
  };
}
