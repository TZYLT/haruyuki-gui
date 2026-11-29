/**
 * The recall settings rows as compile-time tripwires.
 *
 * Same contract as the topic read's tripwire: this file has no runtime test and
 * is not collected by the test runner (its name is not `*.test.ts`). It is read
 * by `tsc`, and its only job is to fail the build when the shape of a recall
 * row, the reply that carries its receipt, or the build/cancel association
 * changes.
 *
 * The capability table names the five rows and the snapshot carries their
 * request fields, but neither notices when the typed row drifts. Adding,
 * removing or renaming a field makes `Equal` resolve to `false`, and
 * `Expect<false>` is a compile error.
 *
 * To see it fail: add a field to `SettingsCancelRecallInput` and run the package
 * typecheck; remove it and the typecheck is green again.
 */

import type { ConversationSyncInput } from "../conversation.js";
import type {
  RecallBuildSnapshot,
  RecallStatusSnapshot,
  SettingsBuildRecallInput,
  SettingsBuildRecallOutput,
  SettingsCancelRecallInput,
  SettingsCancelRecallOutput,
  SettingsDisableRecallOutput,
  SettingsEnableRecallOutput,
  SettingsGetRecallStatusInput,
  SettingsGetRecallStatusOutput,
  SettingsIo,
} from "../settings.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/** The status read carries no body beyond the scope envelope. */
type StatusBodyEmpty = Expect<Equal<keyof SettingsGetRecallStatusInput, never>>;

/** A build takes only its trigger; the detached variant is not offered here. */
type BuildBodyKeys = Expect<Equal<keyof SettingsBuildRecallInput, "mode">>;

/** A cancel takes only the build it wants stopped. */
type CancelBodyKeys = Expect<Equal<keyof SettingsCancelRecallInput, "build_id">>;

/** The build identity a reply returns is exactly the handle a cancel accepts. */
type BuildIdIsCancelHandle = Expect<
  Equal<SettingsBuildRecallOutput["build_id"], SettingsCancelRecallInput["build_id"]>
>;

/** Every reply carries the receipt: `success`, its payload fields and `error`. */
type StatusReplyKeys = Expect<
  Equal<keyof SettingsGetRecallStatusOutput, "error" | "status" | "success">
>;

type EnableReplyKeys = Expect<
  Equal<
    keyof SettingsEnableRecallOutput,
    "build_started" | "enabled" | "error" | "reason" | "success"
  >
>;

type DisableReplyKeys = Expect<
  Equal<keyof SettingsDisableRecallOutput, "enabled" | "error" | "success">
>;

type BuildReplyKeys = Expect<
  Equal<keyof SettingsBuildRecallOutput, "build_id" | "error" | "reason" | "started" | "success">
>;

type CancelReplyKeys = Expect<
  Equal<keyof SettingsCancelRecallOutput, "cancelled" | "error" | "success">
>;

/** A null status means no runtime port, never an index that is merely empty. */
type StatusMayBeNull = Expect<
  Equal<SettingsGetRecallStatusOutput["status"], RecallStatusSnapshot | null>
>;

/** The build row carries no failure list: unit failures never reach the wire. */
type BuildSnapshotKeys = Expect<
  Equal<
    keyof RecallBuildSnapshot,
    | "build_id"
    | "error"
    | "eta_ms"
    | "mode"
    | "processed_chunks"
    | "progress"
    | "started_at"
    | "state"
    | "total_chunks"
    | "updated_at"
  >
>;

/** All five rows are registered under their capability names. */
type RecallRowsRegistered = Expect<
  Equal<
    Extract<
      keyof SettingsIo,
      | "settings.buildRecall"
      | "settings.cancelRecall"
      | "settings.disableRecall"
      | "settings.enableRecall"
      | "settings.getRecallStatus"
    >,
    | "settings.buildRecall"
    | "settings.cancelRecall"
    | "settings.disableRecall"
    | "settings.enableRecall"
    | "settings.getRecallStatus"
  >
>;

/** Each registered row is still an input/output pair. */
type StatusRowShape = Expect<
  Equal<keyof SettingsIo["settings.getRecallStatus"], "input" | "output">
>;

type BuildRowShape = Expect<Equal<keyof SettingsIo["settings.buildRecall"], "input" | "output">>;

/** The sync body exposes only the replay switch this surface needs. */
type SyncBodyKeys = Expect<Equal<keyof ConversationSyncInput, "force_device_status">>;

export type RecallIoContractTripwire =
  | StatusBodyEmpty
  | BuildBodyKeys
  | CancelBodyKeys
  | BuildIdIsCancelHandle
  | StatusReplyKeys
  | EnableReplyKeys
  | DisableReplyKeys
  | BuildReplyKeys
  | CancelReplyKeys
  | StatusMayBeNull
  | BuildSnapshotKeys
  | RecallRowsRegistered
  | StatusRowShape
  | BuildRowShape
  | SyncBodyKeys;
