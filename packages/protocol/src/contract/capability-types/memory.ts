/**
 * Capability IO for the `memory` family.
 *
 * Memory is a git-backed tree per agent: writes carry an optional commit
 * message and come back with `committed`/`commit_sha`, which is why the read and
 * write outputs are not symmetric.
 *
 * The lifecycle rows keep the same tree recoverable. Disabling only flips the
 * per-agent setting and reports what stayed on disk; syncing validates or
 * creates the local repository without contacting a remote; resetting copies the
 * tree to a verified backup before it replaces the working tree. None of them
 * carries a runtime scope object: the agent id is a body field, like
 * `memory.enable`.
 *
 * The remote rows manage the one extra git remote of that per-agent repository.
 * Every output is redacted by the engine because a remote URL may carry a
 * credential, and `set` stores the URL without pushing - an explicit `push` is a
 * separate call so a settings write never performs a network operation.
 */

/** One row of `memory.list` (`protocol_v2.ts:1180-1191`). */
export interface MemoryFileEntry {
  readonly relative_path: string;
  readonly is_system: boolean;
  readonly description: string | null;
  readonly content: string;
  readonly size: number;
  readonly references?: readonly string[];
  readonly kind?: "markdown" | "image";
  readonly mime_type?: string | null;
}

/** One row of `memory.history` (`protocol_v2.ts:1204-1210`). */
export interface MemoryHistoryCommit {
  readonly sha: string;
  readonly message: string;
  readonly timestamp: string;
  readonly author_name: string | null;
}

export interface MemoryCommitDiffInput {
  readonly agent_id: string;
  readonly sha: string;
}

export interface MemoryDeleteFileInput {
  readonly agent_id: string;
  readonly path: string;
  readonly commit_message?: string;
}

export interface MemoryEnableInput {
  readonly agent_id: string;
}

export interface MemoryFileAtRefInput {
  readonly agent_id: string;
  readonly file_path: string;
  readonly ref: string;
}

export interface MemoryHistoryInput {
  readonly agent_id: string;
  readonly file_path?: string;
  readonly limit?: number;
}

export interface MemoryListInput {
  readonly agent_id: string;
  readonly include_references?: boolean;
}

export interface MemoryReadFileInput {
  readonly agent_id: string;
  readonly path: string;
  readonly encoding?: "utf8" | "base64";
}

export interface MemoryWriteFileInput {
  readonly agent_id: string;
  readonly path: string;
  readonly content: string;
  readonly encoding?: "utf8" | "base64";
  readonly commit_message?: string;
}

export interface MemoryCommitDiffOutput {
  readonly sha: string;
  readonly diff: string | null;
}

export interface MemoryDeleteFileOutput {
  readonly agent_id: string;
  readonly path: string;
  readonly committed?: boolean;
  readonly commit_sha?: string;
}

export interface MemoryEnableOutput {
  readonly memory_directory?: string;
}

export interface MemoryFileAtRefOutput {
  readonly file_path: string;
  readonly ref: string;
  readonly content: string | null;
}

export interface MemoryHistoryOutput {
  readonly file_path: string;
  readonly commits: readonly MemoryHistoryCommit[];
}

export interface MemoryListOutput {
  readonly entries: readonly MemoryFileEntry[];
  readonly done: boolean;
  readonly total: number;
  readonly memfs_enabled?: boolean;
  readonly memfs_initialized?: boolean;
}

export interface MemoryReadFileOutput {
  readonly agent_id: string;
  readonly path: string;
  readonly content: string | null;
  readonly encoding: "utf8" | "base64";
}

export interface MemoryWriteFileOutput {
  readonly agent_id: string;
  readonly path: string;
  readonly committed?: boolean;
  readonly commit_sha?: string;
}

/* Lifecycle ---------------------------------------------------------------- */

/** A feature that is unavailable while the agent's MemFS setting is off. */
export interface MemoryUnavailableFeature {
  /** Stable identifier a client can branch on. */
  readonly feature: "reflection" | "memory_sync";
  /** Why the feature needs the memory repository. */
  readonly reason: string;
}

export interface MemoryDisableInput {
  readonly agent_id: string;
}

export interface MemoryDisableOutput {
  readonly agent_id: string;
  readonly success: boolean;
  /**
   * The memory directory that was left in place, or `null` when the path could
   * not be resolved (the `error` says why).
   */
  readonly memory_directory: string | null;
  /** Regular files still present in the working tree (`.git` excluded). */
  readonly files_kept: number;
  readonly git_history_kept: boolean;
  /** Commits still reachable from HEAD; `null` when there is no HEAD. */
  readonly commits_kept: number | null;
  /** What stops working now, each with the gate's own reason. */
  readonly unavailable: readonly MemoryUnavailableFeature[];
  readonly error?: string;
}

export interface MemorySyncInput {
  readonly agent_id: string;
}

export interface MemorySyncOutput {
  readonly agent_id: string;
  readonly success: boolean;
  readonly memory_directory: string | null;
  /** Whether a git repository exists after the sync. */
  readonly repo_present: boolean;
  /** Whether the sync had to create the repository. */
  readonly initialized: boolean;
  readonly head: string | null;
  readonly branch: string | null;
  /** Uncommitted paths counted from `git status --porcelain`. */
  readonly dirty_files: number;
  readonly commits: number;
  /** Findings that do not fail the call but a client should render. */
  readonly problems: readonly string[];
  readonly error?: string;
}

export interface MemoryResetInput {
  readonly agent_id: string;
}

export interface MemoryResetOutput {
  readonly agent_id: string;
  readonly success: boolean;
  /** The memory directory now in use; populated on failure too. */
  readonly memory_directory: string | null;
  /**
   * The verified backup of the previous tree, or `null` when the tree was empty.
   * On failure this is the actual location of whatever copy exists.
   */
  readonly backup_path: string | null;
  /** Whether a backup was taken (false only when there was nothing to copy). */
  readonly backed_up: boolean;
  /** Working-tree files the reset replaced. */
  readonly files_removed: number;
  readonly initialized: boolean;
  readonly error?: string;
}

/* Remote ------------------------------------------------------------------- */

/** One push attempt, as the wire reports it. */
export interface MemoryRemotePushSummary {
  readonly ok: boolean;
  /** The branch pushed, or `null` when nothing was pushed. */
  readonly branch: string | null;
  /** The remote URL, redacted. */
  readonly url: string | null;
  /** The git output (or the reason the push could not start), redacted. */
  readonly output: string;
}

export interface MemoryRemoteSetInput {
  readonly agent_id: string;
  /** The git remote URL; non-empty after trimming, 2048 characters at most. */
  readonly url: string;
}

export interface MemoryRemoteUnsetInput {
  readonly agent_id: string;
}

export interface MemoryRemoteStatusInput {
  readonly agent_id: string;
}

export interface MemoryRemotePushInput {
  readonly agent_id: string;
}

export interface MemoryRemoteSetOutput {
  readonly agent_id: string;
  readonly success: boolean;
  /** The stored URL, redacted; `null` when the set failed. */
  readonly url: string | null;
  readonly error?: string;
}

export interface MemoryRemoteUnsetOutput {
  readonly agent_id: string;
  readonly success: boolean;
  /**
   * `false` when nothing was configured - not an error, and never a throw.
   * Named `cleared` because the outbound router reserves `removed`.
   */
  readonly cleared: boolean;
  /** The URL that was removed, redacted; `null` when nothing was configured. */
  readonly previous_url: string | null;
  readonly error?: string;
}

export interface MemoryRemoteStatusOutput {
  readonly agent_id: string;
  readonly success: boolean;
  readonly configured: boolean;
  /** The configured URL, redacted; `null` when unset. */
  readonly url: string | null;
  /** Tail of the post-commit push log, redacted; empty when there is none. */
  readonly push_log: string;
  /** Whether the memory directory holds a git repository at all. */
  readonly repo_present: boolean;
  readonly error?: string;
}

export interface MemoryRemotePushOutput {
  readonly agent_id: string;
  readonly success: boolean;
  /**
   * The attempt's summary. `success: true` with `push.ok: false` is a push that
   * ran and was rejected - the reason is in `push.output`; `push` is `null`
   * only when the command itself failed.
   */
  readonly push: MemoryRemotePushSummary | null;
  readonly error?: string;
}

export interface MemoryIo {
  readonly "memory.commitDiff": {
    readonly input: MemoryCommitDiffInput;
    readonly output: MemoryCommitDiffOutput;
  };
  readonly "memory.deleteFile": {
    readonly input: MemoryDeleteFileInput;
    readonly output: MemoryDeleteFileOutput;
  };
  readonly "memory.disable": {
    readonly input: MemoryDisableInput;
    readonly output: MemoryDisableOutput;
  };
  readonly "memory.enable": {
    readonly input: MemoryEnableInput;
    readonly output: MemoryEnableOutput;
  };
  readonly "memory.fileAtRef": {
    readonly input: MemoryFileAtRefInput;
    readonly output: MemoryFileAtRefOutput;
  };
  readonly "memory.history": {
    readonly input: MemoryHistoryInput;
    readonly output: MemoryHistoryOutput;
  };
  readonly "memory.list": { readonly input: MemoryListInput; readonly output: MemoryListOutput };
  readonly "memory.readFile": {
    readonly input: MemoryReadFileInput;
    readonly output: MemoryReadFileOutput;
  };
  readonly "memory.remotePush": {
    readonly input: MemoryRemotePushInput;
    readonly output: MemoryRemotePushOutput;
  };
  readonly "memory.remoteSet": {
    readonly input: MemoryRemoteSetInput;
    readonly output: MemoryRemoteSetOutput;
  };
  readonly "memory.remoteStatus": {
    readonly input: MemoryRemoteStatusInput;
    readonly output: MemoryRemoteStatusOutput;
  };
  readonly "memory.remoteUnset": {
    readonly input: MemoryRemoteUnsetInput;
    readonly output: MemoryRemoteUnsetOutput;
  };
  readonly "memory.reset": {
    readonly input: MemoryResetInput;
    readonly output: MemoryResetOutput;
  };
  readonly "memory.sync": {
    readonly input: MemorySyncInput;
    readonly output: MemorySyncOutput;
  };
  readonly "memory.writeFile": {
    readonly input: MemoryWriteFileInput;
    readonly output: MemoryWriteFileOutput;
  };
}
