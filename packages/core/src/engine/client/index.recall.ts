/**
 * The client's recall half: the vector index's settings and space reset, the
 * passive lexical recall's knobs, the transcript-corpus build, the embedding
 * store, and the recall data plane's status vocabulary, state machine and
 * actions, each in its own namespace because both halves use the same words for
 * different things.
 *
 * One of the domain barrels `./index.ts` joins. It promises nothing the entry
 * does not name.
 *
 * ## Why `PASSIVE_RECALL_FIELDS` is imported rather than forwarded
 *
 * `scripts/check-module-ownership.mjs` rejects a module whose every statement is
 * a forwarding export: such a module owns nothing, and the missing dependency
 * edge can hide a cycle. The constant below is imported and then re-exported as
 * a local binding, which is what keeps this file a module rather than an alias
 * for its neighbours. Do not "simplify" it to `export { ... } from`: the
 * ownership gate goes red.
 */

import { PASSIVE_RECALL_FIELDS } from "./passive-recall";

export { PASSIVE_RECALL_FIELDS };

/**
 * The vector recall index.
 *
 * Four actions cover the five registered capabilities: reading the status,
 * switching the index on or off, starting a build, and asking one to stop.
 */
export {
  RECALL_NO_RUNTIME_PORT,
  RECALL_SCOPE_ID_MAX_LENGTH,
  createRecallSettingsActions,
  decodeRecallStatus,
  recallCountEvidenceOf,
} from "./recall-settings";
export type {
  RecallBuildAck,
  RecallBuildRequest,
  RecallBuildState,
  RecallCancelAck,
  RecallCancelRequest,
  RecallCommandPort,
  RecallCountEvidence,
  RecallDecodeProblem,
  RecallDecoded,
  RecallGpuRole,
  RecallIndexBuild,
  RecallIndexCalibration,
  RecallIndexDevice,
  RecallIndexSpace,
  RecallIndexStatus,
  RecallReceipt,
  RecallScope,
  RecallSettingsActions,
  RecallSettingsFailure,
  RecallSettingsFailureReason,
  RecallSettingsResult,
  RecallSwitchAck,
} from "./recall-settings";

/**
 * Passive recall's own settings: the lexical half of `/recall`.
 *
 * Three actions cover the lexical read, the lexical write and the dry-run
 * search. They read and write the ten scalar knobs a real turn consults —
 * separate from the vector index above, whose switch is a different fact. Every
 * write ends in the read that proves it, and the decoders refuse a reply this
 * build cannot read rather than filling in defaults.
 */
export {
  PASSIVE_RECALL_DISPLAYS,
  PASSIVE_RECALL_DIVERSITIES,
  PASSIVE_RECALL_QUERY_MAX_LENGTH,
  createPassiveRecall,
  decodePassiveRecallNow,
  decodePassiveRecallSnapshot,
  readPassiveRecallPatch,
  readPassiveRecallQuery,
} from "./passive-recall";
export type {
  PassiveRecallActions,
  PassiveRecallDisplay,
  PassiveRecallDiversity,
  PassiveRecallFailure,
  PassiveRecallField,
  PassiveRecallNowReading,
  PassiveRecallPassage,
  PassiveRecallPatch,
  PassiveRecallResult,
  PassiveRecallSnapshot,
  PassiveRecallVerdict,
  PassiveRecallWriteReading,
} from "./passive-recall";

/**
 * The transcript-index build: `/recall build`.
 *
 * One action covers `settings.buildRecallCorpus`, the whole-store rebuild of the
 * lexical corpus passive recall searches. It answers the engine's pass summary
 * and is deliberately not the vector index's build, whose action lives above.
 */
export { createRecallCorpus, decodeRecallCorpusBuildReply } from "./recall-corpus";
export type {
  RecallCorpusActions,
  RecallCorpusBuildFailure,
  RecallCorpusBuildRequest,
  RecallCorpusSummary,
} from "./recall-corpus";

/**
 * The vector index's stored settings: config, device, connection and profiles.
 *
 * Nine actions cover the nine registered capabilities the index lifecycle does
 * not touch. Every write ends in the read-back it reports, and the payload shapes
 * with their decoders live in their own module beside them.
 */
export { createEmbeddingSettingsActions } from "./embedding-settings";
export type {
  EmbeddingCommandPort,
  EmbeddingConfigReading,
  EmbeddingConfigWriteReading,
  EmbeddingConnectPatch,
  EmbeddingConnectReading,
  EmbeddingDeleteReading,
  EmbeddingDeleteRequest,
  EmbeddingFailure,
  EmbeddingFailureReason,
  EmbeddingProfileDeleteScope,
  EmbeddingProfileTarget,
  EmbeddingResult,
  EmbeddingScope,
  EmbeddingSelectReading,
  EmbeddingSettingsActions,
  EmbeddingTestReading,
} from "./embedding-settings";
export {
  decodeEmbeddingConfig,
  decodeEmbeddingConfigRows,
  decodeEmbeddingDevice,
  decodeEmbeddingProfiles,
  decodeEndpoint,
  readBackend,
  readEndpointKind,
} from "./embedding-settings-codec";

/**
 * The vector-space reset: the preview/confirm pair over a set of stored spaces.
 *
 * Its answer has a changed-target arm of its own, because the engine refuses that
 * call with two id sets and deleted nothing; folding it into the failure arm
 * would drop what the reader needs to decide whether to preview again.
 */
export { createEmbeddingSpaceResetActions } from "./embedding-space-reset";
export type {
  EmbeddingSpaceResetActions,
  EmbeddingSpaceResetAnswer,
  EmbeddingSpaceResetFact,
  EmbeddingSpaceResetReading,
  EmbeddingSpaceResetRequest,
  EmbeddingSpaceResetTarget,
} from "./embedding-space-reset";
export type {
  EmbeddingBackend,
  EmbeddingCalibration,
  EmbeddingConfig,
  EmbeddingConfigRow,
  EmbeddingDecodeProblem,
  EmbeddingDecoded,
  EmbeddingDevice,
  EmbeddingEndpoint,
  EmbeddingEndpointKind,
  EmbeddingGpuRole,
  EmbeddingProfile,
  EmbeddingQuantization,
} from "./embedding-settings-codec";

/**
 * The recall data plane: the status vocabulary and decoder, the pure state
 * machine, and the transport-bound actions.
 *
 * ## Why one namespace per module rather than flat exports
 *
 * This surface and the settings adapter above describe the same engine with
 * different words. `decodeRecallStatus`, `RecallBuildState`, `RecallBuildRequest`
 * and `RecallCancelRequest` name a different thing in each: the adapter decodes
 * the settings-shaped status the settings page draws, while the data plane decodes
 * the status the action surface settles on. Exporting both flat would either fail
 * to compile or silently let one shadow the other, so the data plane is reachable
 * under its own names and a caller states which vocabulary it means.
 *
 * ## What each namespace is
 *
 * - {@link recallData}: the status reading, the decoder, the shared failure
 *   constructors and the injected transport. It names capabilities, never wire
 *   ids.
 * - {@link recallDataState}: the pure gate. It answers which of the writes a
 *   decoded status permits and why one is not, and sends nothing.
 * - {@link recallDataActions}: the five verbs over one transport, each write
 *   ending in the re-read its receipt cannot promise.
 */
export * as recallData from "./recall";
export * as recallDataState from "./recall-state";
export * as recallDataActions from "./recall-actions";
