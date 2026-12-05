/**
 * The memory lifecycle and remote rows as compile-time tripwires.
 *
 * Same contract as the topic read's tripwire: this file has no runtime test and
 * is not collected by the test runner (its name is not `*.test.ts`). It is read
 * by `tsc`, and its only job is to fail the build when a memory row, its reply
 * or the recoverability facts it answers change.
 *
 * The four lifecycle/remote families answer different questions and one must not
 * be collapsed into another: disable reports what stays on disk, sync reports the
 * local repository's position, reset reports the verified backup it took, and the
 * remote rows read or write the one extra git remote. All seven are unscoped: the
 * agent id is a body field, exactly like `memory.enable`.
 *
 * To see it fail: add a field to `MemoryResetOutput` and run the package
 * typecheck; remove it and the typecheck is green again.
 */

import type {
  MemoryDisableInput,
  MemoryDisableOutput,
  MemoryIo,
  MemoryRemotePushOutput,
  MemoryRemotePushSummary,
  MemoryRemoteSetInput,
  MemoryRemoteStatusOutput,
  MemoryRemoteUnsetOutput,
  MemoryResetInput,
  MemoryResetOutput,
  MemorySyncInput,
  MemorySyncOutput,
  MemoryUnavailableFeature,
} from "../memory.js";
import type { CapabilityInput, CapabilityOutput } from "../types.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/** Every new row is registered under its capability name. */
type RowsRegistered = Expect<
  Equal<
    Extract<
      keyof MemoryIo,
      | "memory.disable"
      | "memory.remotePush"
      | "memory.remoteSet"
      | "memory.remoteStatus"
      | "memory.remoteUnset"
      | "memory.reset"
      | "memory.sync"
    >,
    | "memory.disable"
    | "memory.remotePush"
    | "memory.remoteSet"
    | "memory.remoteStatus"
    | "memory.remoteUnset"
    | "memory.reset"
    | "memory.sync"
  >
>;

/* Disable ------------------------------------------------------------------ */

/** Disabling names one agent and nothing else. */
type DisableBodyKeys = Expect<Equal<keyof MemoryDisableInput, "agent_id">>;

/** The reply proves what was kept, so a disable can be shown as recoverable. */
type DisableReplyKeys = Expect<
  Equal<
    keyof MemoryDisableOutput,
    | "agent_id"
    | "success"
    | "memory_directory"
    | "files_kept"
    | "git_history_kept"
    | "commits_kept"
    | "unavailable"
    | "error"
  >
>;

/** A refused feature is reported with the gate's own sentence. */
type UnavailableFeatureKeys = Expect<Equal<keyof MemoryUnavailableFeature, "feature" | "reason">>;

type UnavailableFeatureMembers = Expect<
  Equal<MemoryUnavailableFeature["feature"], "reflection" | "memory_sync">
>;

/* Sync --------------------------------------------------------------------- */

type SyncBodyKeys = Expect<Equal<keyof MemorySyncInput, "agent_id">>;

/** The position report covers repository presence, HEAD, dirt and problems. */
type SyncReplyKeys = Expect<
  Equal<
    keyof MemorySyncOutput,
    | "agent_id"
    | "success"
    | "memory_directory"
    | "repo_present"
    | "initialized"
    | "head"
    | "branch"
    | "dirty_files"
    | "commits"
    | "problems"
    | "error"
  >
>;

/* Reset -------------------------------------------------------------------- */

type ResetBodyKeys = Expect<Equal<keyof MemoryResetInput, "agent_id">>;

/** A reset always answers both locations, so a failure stays recoverable. */
type ResetReplyKeys = Expect<
  Equal<
    keyof MemoryResetOutput,
    | "agent_id"
    | "success"
    | "memory_directory"
    | "backup_path"
    | "backed_up"
    | "files_removed"
    | "initialized"
    | "error"
  >
>;

/* Remote ------------------------------------------------------------------- */

/** Setting a remote takes the agent and the URL; it does not push. */
type RemoteSetBodyKeys = Expect<Equal<keyof MemoryRemoteSetInput, "agent_id" | "url">>;

type RemoteSetReplyKeys = Expect<
  Equal<keyof MemoryIo["memory.remoteSet"]["output"], "agent_id" | "success" | "url" | "error">
>;

type RemoteUnsetReplyKeys = Expect<
  Equal<
    keyof MemoryRemoteUnsetOutput,
    "agent_id" | "success" | "cleared" | "previous_url" | "error"
  >
>;

type RemoteStatusReplyKeys = Expect<
  Equal<
    keyof MemoryRemoteStatusOutput,
    "agent_id" | "success" | "configured" | "url" | "push_log" | "repo_present" | "error"
  >
>;

type RemotePushReplyKeys = Expect<
  Equal<keyof MemoryRemotePushOutput, "agent_id" | "success" | "push" | "error">
>;

/** A push that ran and was rejected is `success: true` with `push.ok: false`. */
type PushSummaryKeys = Expect<
  Equal<keyof MemoryRemotePushSummary, "ok" | "branch" | "url" | "output">
>;

/* Public capability aliases ------------------------------------------------ */

/** The package's typed aliases resolve the new rows, not a placeholder. */
type SyncInputIsPublic = Expect<Equal<CapabilityInput<"memory.sync">, MemorySyncInput>>;

type ResetOutputIsPublic = Expect<Equal<CapabilityOutput<"memory.reset">, MemoryResetOutput>>;

type RemoteSetBodyIsPublic = Expect<
  Equal<CapabilityInput<"memory.remoteSet">, MemoryRemoteSetInput>
>;

export type MemoryIoContractTripwire =
  | RowsRegistered
  | DisableBodyKeys
  | DisableReplyKeys
  | UnavailableFeatureKeys
  | UnavailableFeatureMembers
  | SyncBodyKeys
  | SyncReplyKeys
  | ResetBodyKeys
  | ResetReplyKeys
  | RemoteSetBodyKeys
  | RemoteSetReplyKeys
  | RemoteUnsetReplyKeys
  | RemoteStatusReplyKeys
  | RemotePushReplyKeys
  | PushSummaryKeys
  | SyncInputIsPublic
  | ResetOutputIsPublic
  | RemoteSetBodyIsPublic;
