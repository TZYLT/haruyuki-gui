/**
 * The recall rows as compile-time tripwires.
 *
 * Same contract as the topic read's tripwire: this file has no runtime test and
 * is not collected by the test runner (its name is not `*.test.ts`). It is read
 * by `tsc`, and its only job is to fail the build when the shape of a recall
 * row, the reply that carries its receipt, or the build/cancel association
 * changes.
 *
 * Two recall sources are covered and kept separate on purpose: the vector index
 * family (status, enable/disable, build/cancel, connect, config, device and
 * profiles) and the passive-recall scalars that configure the turn path. They
 * answer different questions and one must never be rendered as the other.
 *
 * The capability table names the rows and the snapshot carries their request
 * fields, but neither notices when the typed row drifts. Adding, removing or
 * renaming a field makes `Equal` resolve to `false`, and `Expect<false>` is a
 * compile error.
 *
 * To see it fail: add a field to `SettingsCancelRecallInput` and run the package
 * typecheck; remove it and the typecheck is green again.
 */

import type { ConversationSyncInput } from "../conversation.js";
import type {
  EmbeddingSpaceResetTarget,
  McpRemoteServer,
  McpServerWire,
  McpStdioServer,
  RecallBuildSnapshot,
  RecallBuildSummary,
  RecallDeviceSnapshot,
  RecallProfileRow,
  RecallScalarSettings,
  SpaceResetFact,
  RecallStatusSnapshot,
  RecallVerdict,
  SettingsBuildRecallCorpusInput,
  SettingsBuildRecallCorpusOutput,
  SettingsBuildRecallInput,
  SettingsBuildRecallOutput,
  SettingsCancelRecallInput,
  SettingsCancelRecallOutput,
  SettingsConnectRecallInput,
  SettingsConnectRecallOutput,
  SettingsDeleteRecallProfileInput,
  SettingsDeleteRecallProfileOutput,
  SettingsDisableRecallOutput,
  SettingsEnableRecallOutput,
  SettingsGetRecallConfigInput,
  SettingsGetRecallConfigOutput,
  SettingsGetRecallDeviceInput,
  SettingsGetRecallDeviceOutput,
  SettingsGetRecallSettingsInput,
  SettingsGetRecallSettingsOutput,
  SettingsGetRecallStatusInput,
  SettingsGetRecallStatusOutput,
  SettingsIo,
  SettingsListRecallProfilesInput,
  SettingsListRecallProfilesOutput,
  SettingsMcpServersGetInput,
  SettingsMcpServersGetOutput,
  SettingsMcpServersSetInput,
  SettingsMcpServersSetOutput,
  SettingsPinRecallProfileInput,
  SettingsPinRecallProfileOutput,
  SettingsRecallNowInput,
  SettingsRecallNowOutput,
  SettingsResetRecallSpaceInput,
  SettingsResetRecallSpaceOutput,
  SettingsSelectRecallProfileInput,
  SettingsSelectRecallProfileOutput,
  SettingsSetRecallConfigInput,
  SettingsSetRecallConfigOutput,
  SettingsSetRecallSettingsInput,
  SettingsSetRecallSettingsOutput,
  SettingsTestRecallDeviceInput,
  SettingsTestRecallDeviceOutput,
} from "../settings.js";
import type { CapabilityInput, CapabilityOutput } from "../types.js";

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

/* Vector-index rows -------------------------------------------------------- */

/** The nine index rows are registered under their capability names. */
type IndexRowsRegistered = Expect<
  Equal<
    Extract<
      keyof SettingsIo,
      | "settings.connectRecall"
      | "settings.deleteRecallProfile"
      | "settings.getRecallConfig"
      | "settings.getRecallDevice"
      | "settings.listRecallProfiles"
      | "settings.pinRecallProfile"
      | "settings.selectRecallProfile"
      | "settings.setRecallConfig"
      | "settings.testRecallDevice"
    >,
    | "settings.connectRecall"
    | "settings.deleteRecallProfile"
    | "settings.getRecallConfig"
    | "settings.getRecallDevice"
    | "settings.listRecallProfiles"
    | "settings.pinRecallProfile"
    | "settings.selectRecallProfile"
    | "settings.setRecallConfig"
    | "settings.testRecallDevice"
  >
>;

/** Connect writes a patch and answers the resolved settings plus the space. */
type ConnectBodyKeys = Expect<Equal<keyof SettingsConnectRecallInput, "patch">>;

type ConnectReplyKeys = Expect<
  Equal<
    keyof SettingsConnectRecallOutput,
    "success" | "settings" | "space_id" | "requires_rebuild" | "error"
  >
>;

type ConnectDoesNotEchoCredential = Expect<
  Equal<Extract<keyof SettingsConnectRecallOutput, "api_key">, never>
>;

/** The config pair: one optional key to read, one key/value to write. */
type ConfigGetBodyKeys = Expect<Equal<keyof SettingsGetRecallConfigInput, "key">>;

type ConfigSetBodyKeys = Expect<Equal<keyof SettingsSetRecallConfigInput, "key" | "value">>;

type ConfigGetReplyKeys = Expect<
  Equal<keyof SettingsGetRecallConfigOutput, "success" | "keys" | "settings" | "error">
>;

type ConfigSetReplyKeys = Expect<
  Equal<keyof SettingsSetRecallConfigOutput, "success" | "settings" | "requires_rebuild" | "error">
>;

/** The two device reads send only the envelope and answer engine facts. */
type DeviceBodyEmpty = Expect<Equal<keyof SettingsGetRecallDeviceInput, never>>;

type DeviceTestBodyEmpty = Expect<Equal<keyof SettingsTestRecallDeviceInput, never>>;

type DeviceReplyKeys = Expect<
  Equal<keyof SettingsGetRecallDeviceOutput, "success" | "device" | "error">
>;

type DeviceTestReplyKeys = Expect<
  Equal<keyof SettingsTestRecallDeviceOutput, "success" | "calibration" | "error">
>;

/** The profile rows name one row by number or by space id. */
type ProfileListBodyEmpty = Expect<Equal<keyof SettingsListRecallProfilesInput, never>>;

type ProfileListReplyKeys = Expect<
  Equal<keyof SettingsListRecallProfilesOutput, "success" | "profiles" | "error">
>;

type ProfileSelectBodyKeys = Expect<
  Equal<keyof SettingsSelectRecallProfileInput, "index" | "space_id">
>;

type ProfileSelectReplyKeys = Expect<
  Equal<
    keyof SettingsSelectRecallProfileOutput,
    "success" | "settings" | "requires_rebuild" | "reason" | "error"
  >
>;

type ProfileDeleteBodyKeys = Expect<
  Equal<keyof SettingsDeleteRecallProfileInput, "scope" | "index" | "space_id" | "confirm">
>;

type ProfileDeleteReplyKeys = Expect<
  Equal<
    keyof SettingsDeleteRecallProfileOutput,
    | "success"
    | "removed_spaces"
    | "requires_rebuild"
    | "requires_confirmation"
    | "preview"
    | "error"
  >
>;

type ProfilePinBodyKeys = Expect<
  Equal<keyof SettingsPinRecallProfileInput, "index" | "space_id" | "pinned">
>;

type ProfilePinReplyKeys = Expect<
  Equal<keyof SettingsPinRecallProfileOutput, "success" | "profiles" | "error">
>;

/** A listed profile keeps the engine's row vocabulary, including `index`. */
type ProfileRowKeys = Expect<
  Equal<
    keyof RecallProfileRow,
    | "index"
    | "space_id"
    | "model"
    | "dimensions"
    | "quantization"
    | "chunks"
    | "bytes"
    | "built_at"
    | "active"
    | "pinned"
    | "legacy"
  >
>;

/** The device block keeps every fact the last build recorded. */
type DeviceSnapshotKeys = Expect<
  Equal<
    keyof RecallDeviceSnapshot,
    | "backend"
    | "requested"
    | "initialized"
    | "gpu"
    | "degraded"
    | "degraded_reason"
    | "threads"
    | "warmup_ms"
    | "measured_at"
  >
>;

/* Passive-recall scalars --------------------------------------------------- */

/**
 * The passive scalars are registered as their own rows, never folded into the
 * index status row: the two recall sources stay visibly separate.
 */
type ScalarRowsRegistered = Expect<
  Equal<
    Extract<
      keyof SettingsIo,
      "settings.getRecallSettings" | "settings.setRecallSettings" | "settings.recallNow"
    >,
    "settings.getRecallSettings" | "settings.setRecallSettings" | "settings.recallNow"
  >
>;

/* Lexical corpus build ----------------------------------------------------- */

/** The corpus build row is registered next to the vector build row. */
type CorpusRowRegistered = Expect<
  Equal<keyof SettingsIo["settings.buildRecallCorpus"], "input" | "output">
>;

/** The pass takes only a wall-clock budget; `0` or omitted means no budget. */
type CorpusBodyKeys = Expect<Equal<keyof SettingsBuildRecallCorpusInput, "timeout_ms">>;

type CorpusReplyKeys = Expect<
  Equal<keyof SettingsBuildRecallCorpusOutput, "error" | "success" | "summary">
>;

/** A build with no local store answers `null`, never a synthetic summary. */
type CorpusSummaryMayBeNull = Expect<
  Equal<SettingsBuildRecallCorpusOutput["summary"], RecallBuildSummary | null>
>;

type CorpusSummaryKeys = Expect<
  Equal<
    keyof RecallBuildSummary,
    "conversations" | "elapsedMs" | "failures" | "indexed" | "records" | "skipped" | "timedOut"
  >
>;

/* MCP server settings ------------------------------------------------------ */

/** Both MCP rows are registered under their capability names. */
type McpRowsRegistered = Expect<
  Equal<
    Extract<keyof SettingsIo, "settings.mcpServersGet" | "settings.mcpServersSet">,
    "settings.mcpServersGet" | "settings.mcpServersSet"
  >
>;

type McpGetBodyEmpty = Expect<Equal<keyof SettingsMcpServersGetInput, never>>;

/** The write replaces the whole list, so the only body field is the list. */
type McpSetBodyKeys = Expect<Equal<keyof SettingsMcpServersSetInput, "servers">>;

type McpGetReplyKeys = Expect<
  Equal<keyof SettingsMcpServersGetOutput, "error" | "servers" | "success">
>;

type McpSetReplyKeys = Expect<
  Equal<keyof SettingsMcpServersSetOutput, "error" | "servers" | "success">
>;

/** The stored list is the same union on the way in and on the way out. */
type McpListIsSymmetric = Expect<
  Equal<SettingsMcpServersSetInput["servers"], SettingsMcpServersGetOutput["servers"]>
>;

/** The three transports are the engine's, not a client-side simplification. */
type McpTransportMembers = Expect<Equal<McpServerWire["transport"], "http" | "sse" | "stdio">>;

/** A stdio server carries a command; a remote one carries a url instead. */
type McpStdioKeys = Expect<
  Equal<keyof McpStdioServer, "args" | "command" | "cwd" | "env" | "name" | "transport">
>;

type McpRemoteKeys = Expect<Equal<keyof McpRemoteServer, "headers" | "name" | "transport" | "url">>;

type ScalarReadBodyEmpty = Expect<Equal<keyof SettingsGetRecallSettingsInput, never>>;

type ScalarWriteBodyKeys = Expect<Equal<keyof SettingsSetRecallSettingsInput, "patch">>;

type ScalarWriteIsPartial = Expect<
  Equal<SettingsSetRecallSettingsInput["patch"], Partial<RecallScalarSettings>>
>;

type ScalarReadReplyKeys = Expect<
  Equal<keyof SettingsGetRecallSettingsOutput, "success" | "settings" | "error">
>;

type ScalarWriteReplyKeys = Expect<
  Equal<keyof SettingsSetRecallSettingsOutput, "success" | "settings" | "error">
>;

/** The ten knobs, exactly as the engine resolves them. */
type ScalarSettingsKeys = Expect<
  Equal<
    keyof RecallScalarSettings,
    | "enabled"
    | "timeoutMs"
    | "dedupTurns"
    | "limit"
    | "excerptCharacters"
    | "totalCharacters"
    | "minScoreRatio"
    | "diversity"
    | "excerptLines"
    | "display"
  >
>;

/** The dry run takes a query and an optional budget, nothing else. */
type NowBodyKeys = Expect<Equal<keyof SettingsRecallNowInput, "query" | "timeout_ms">>;

type NowReplyKeys = Expect<
  Equal<
    keyof SettingsRecallNowOutput,
    "success" | "status" | "passages" | "timedOut" | "reason" | "error"
  >
>;

type NowVerdictMayBeNull = Expect<Equal<SettingsRecallNowOutput["status"], RecallVerdict | null>>;

type VerdictMembers = Expect<
  Equal<RecallVerdict, "injected" | "no-match" | "suppressed" | "unavailable" | "failed">
>;

/* Vector-space reset ------------------------------------------------------- */

/** The reset row is registered next to the passive dry run. */
type ResetRowRegistered = Expect<
  Equal<keyof SettingsIo["settings.resetRecallSpace"], "input" | "output">
>;

/**
 * The body names a target, the model it may match, the destructive flag and the
 * preview's space ids. `expected_spaces` is optional in the type because a
 * preview omits it; the engine's parse boundary is what makes it required for a
 * confirm, so the type mirrors the wire rather than inlining the guard.
 */
type ResetBodyKeys = Expect<
  Equal<keyof SettingsResetRecallSpaceInput, "confirm" | "expected_spaces" | "model" | "target">
>;

/** A preview may omit the confirmed set; the wire type keeps it optional. */
type ResetExpectedSpacesOptional = Expect<
  Equal<SettingsResetRecallSpaceInput["expected_spaces"], readonly string[] | undefined>
>;

/** The ids are compared as a set, never used as a selector or a path. */
type ResetExpectedSpacesAreIds = Expect<
  Equal<NonNullable<SettingsResetRecallSpaceInput["expected_spaces"]>[number], string>
>;

type ResetTargetMembers = Expect<Equal<EmbeddingSpaceResetTarget, "all" | "current" | "model">>;

/** Every reply field the preview and the destructive call share. */
type ResetReplyKeys = Expect<
  Equal<
    keyof SettingsResetRecallSpaceOutput,
    | "current_space_exists"
    | "current_spaces"
    | "error"
    | "expected_spaces"
    | "failed_space_ids"
    | "failed_spaces"
    | "matched"
    | "nothing_deleted"
    | "preview"
    | "remaining_spaces"
    | "removed_spaces"
    | "requires_confirmation"
    | "requires_rebuild"
    | "success"
  >
>;

/** The preview list is a list of facts, never a count. */
type ResetMatchedIsFacts = Expect<
  Equal<SettingsResetRecallSpaceOutput["matched"], readonly SpaceResetFact[]>
>;

type SpaceFactKeys = Expect<Equal<keyof SpaceResetFact, "model" | "space_id">>;

type SpaceFactModelMayBeNull = Expect<Equal<SpaceResetFact["model"], string | null>>;

/** An empty target is stated, so the destructive flag is always present. */
type ResetNothingDeletedIsBoolean = Expect<
  Equal<SettingsResetRecallSpaceOutput["nothing_deleted"], boolean>
>;

/** The confirmation hints exist only on the preview reply. */
type ResetPreviewIsOptional = Expect<
  Equal<SettingsResetRecallSpaceOutput["preview"], string | undefined>
>;

type ResetConfirmationIsOptional = Expect<
  Equal<SettingsResetRecallSpaceOutput["requires_confirmation"], boolean | undefined>
>;

/**
 * A target-changed refusal carries both id sets so the client can name what it
 * confirmed and what the target addresses now, then preview again.
 */
type ResetTargetChangedCarriesBothSets = Expect<
  Equal<SettingsResetRecallSpaceOutput["expected_spaces"], readonly string[] | undefined>
>;

type ResetTargetChangedCarriesCurrent = Expect<
  Equal<SettingsResetRecallSpaceOutput["current_spaces"], readonly string[] | undefined>
>;

/** The reply's id lists are ids only, never facts or paths. */
type ResetReplyIdsAreStrings = Expect<
  Equal<NonNullable<SettingsResetRecallSpaceOutput["current_spaces"]>[number], string>
>;

/* Public capability aliases ------------------------------------------------ */

/** The package's typed aliases resolve the new recall rows, not a placeholder. */
type ScalarInputIsPublic = Expect<
  Equal<CapabilityInput<"settings.setRecallSettings">, SettingsSetRecallSettingsInput>
>;

type NowOutputIsPublic = Expect<
  Equal<CapabilityOutput<"settings.recallNow">, SettingsRecallNowOutput>
>;

type IndexInputIsPublic = Expect<
  Equal<CapabilityInput<"settings.pinRecallProfile">, SettingsPinRecallProfileInput>
>;

type CorpusOutputIsPublic = Expect<
  Equal<CapabilityOutput<"settings.buildRecallCorpus">, SettingsBuildRecallCorpusOutput>
>;

type McpSetInputIsPublic = Expect<
  Equal<CapabilityInput<"settings.mcpServersSet">, SettingsMcpServersSetInput>
>;

type ResetOutputIsPublic = Expect<
  Equal<CapabilityOutput<"settings.resetRecallSpace">, SettingsResetRecallSpaceOutput>
>;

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
  | SyncBodyKeys
  | IndexRowsRegistered
  | ConnectBodyKeys
  | ConnectReplyKeys
  | ConnectDoesNotEchoCredential
  | ConfigGetBodyKeys
  | ConfigSetBodyKeys
  | ConfigGetReplyKeys
  | ConfigSetReplyKeys
  | DeviceBodyEmpty
  | DeviceTestBodyEmpty
  | DeviceReplyKeys
  | DeviceTestReplyKeys
  | ProfileListBodyEmpty
  | ProfileListReplyKeys
  | ProfileSelectBodyKeys
  | ProfileSelectReplyKeys
  | ProfileDeleteBodyKeys
  | ProfileDeleteReplyKeys
  | ProfilePinBodyKeys
  | ProfilePinReplyKeys
  | ProfileRowKeys
  | DeviceSnapshotKeys
  | ScalarRowsRegistered
  | ScalarReadBodyEmpty
  | ScalarWriteBodyKeys
  | ScalarWriteIsPartial
  | ScalarReadReplyKeys
  | ScalarWriteReplyKeys
  | ScalarSettingsKeys
  | NowBodyKeys
  | NowReplyKeys
  | NowVerdictMayBeNull
  | VerdictMembers
  | ScalarInputIsPublic
  | NowOutputIsPublic
  | IndexInputIsPublic
  | CorpusRowRegistered
  | CorpusBodyKeys
  | CorpusReplyKeys
  | CorpusSummaryMayBeNull
  | CorpusSummaryKeys
  | McpRowsRegistered
  | McpGetBodyEmpty
  | McpSetBodyKeys
  | McpGetReplyKeys
  | McpSetReplyKeys
  | McpListIsSymmetric
  | McpTransportMembers
  | McpStdioKeys
  | McpRemoteKeys
  | CorpusOutputIsPublic
  | McpSetInputIsPublic
  | ResetRowRegistered
  | ResetBodyKeys
  | ResetTargetMembers
  | ResetReplyKeys
  | ResetMatchedIsFacts
  | SpaceFactKeys
  | SpaceFactModelMayBeNull
  | ResetNothingDeletedIsBoolean
  | ResetPreviewIsOptional
  | ResetConfirmationIsOptional
  | ResetExpectedSpacesOptional
  | ResetExpectedSpacesAreIds
  | ResetTargetChangedCarriesBothSets
  | ResetTargetChangedCarriesCurrent
  | ResetReplyIdsAreStrings
  | ResetOutputIsPublic;
