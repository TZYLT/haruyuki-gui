/**
 * The wording the vector-index settings section draws.
 *
 * ## Why this module owns a key set
 *
 * The section is not part of the delivered settings body, so it has no injected
 * pack of its own. It therefore declares a closed key list the way the recall
 * body does: the English defaults live here, the page's copy resolver fills the
 * same list from the catalogue for the active locale, and a host may override any
 * single sentence. A missing key falls back to English rather than to a blank,
 * because a blank control label is worse than an untranslated one.
 *
 * ## The wording rules every entry keeps
 *
 * - **A fact the engine did not report is said, not zeroed.** `unreported` is the
 *   sentence the section draws for every `null` member.
 * - **A write is never announced as applied by itself.** `noticeApplied` says the
 *   engine was read again; `noticeUnconfirmed` says the effect is unknown.
 * - **Unavailable is its own sentence.** A missing route is not an empty agent,
 *   and `unavailable` says which one the reader is looking at.
 */

/** Identifies the section's copy resolver in diagnostics. */
export const EMBEDDING_COPY_LAYER = "page/settings/embedding-copy" as const;

/** The section's sentence keys. Closed on purpose; a host overrides, never adds. */
export const EMBEDDING_COPY_KEYS = [
  "title",
  "description",
  "refresh",
  "loading",
  "loadFailed",
  "unavailable",
  "unreported",
  "retry",
  "working",
  "stale",
  "configTitle",
  "configEnabled",
  "configEnabledOn",
  "configEnabledOff",
  "configBackend",
  "configModel",
  "configEndpoint",
  "configEndpointNone",
  "configEndpointKind",
  "configEndpointUrl",
  "configEndpointModel",
  "configEndpointDimensions",
  "configEndpointTimeout",
  "configWeight",
  "configDepth",
  "configChunk",
  "configMaxChunks",
  "configThreads",
  "configGpu",
  "configQuantization",
  "configKeepSpaces",
  "rebuildRequired",
  "deviceTitle",
  "deviceNone",
  "deviceBackend",
  "deviceRequested",
  "deviceInitialized",
  "deviceGpu",
  "deviceDegraded",
  "deviceDegradedReason",
  "deviceThreads",
  "deviceWarmup",
  "deviceMeasuredAt",
  "deviceYes",
  "deviceNo",
  "testTitle",
  "testAction",
  "testing",
  "testNone",
  "testLatencyP50",
  "testLatencyP90",
  "testThroughput",
  "testGpuRole",
  "testGpuReason",
  "profilesTitle",
  "profilesEmpty",
  "profilesFailed",
  "profilesIndex",
  "profilesModel",
  "profilesDimensions",
  "profilesChunks",
  "profilesBytes",
  "profilesBuiltAt",
  "profilesActive",
  "profilesPinned",
  "profilesLegacy",
  "profilesLegacyHint",
  "select",
  "selecting",
  "pin",
  "unpin",
  "pinning",
  "delete",
  "deleting",
  "deleteConfirm",
  "deletePreview",
  "deletePreviewAction",
  "deleteConfirmAction",
  "deleteKeep",
  "deleteReceipt",
  "connectTitle",
  "connectHint",
  "connectBackend",
  "connectModel",
  "connectEndpointKind",
  "connectEndpointUrl",
  "connectEndpointModel",
  "connectEndpointDimensions",
  "connectWeight",
  "connectDepth",
  "connectDepthInvalid",
  "connectGpu",
  "connectQuantization",
  "connectThreads",
  "connectApply",
  "connecting",
  "configEditTitle",
  "configKey",
  "configValue",
  "configApply",
  "configSaving",
  "configKeysEmpty",
  "noticeApplied",
  "noticeRefused",
  "noticeFailed",
  "noticeUnconfirmed",
  "noticeDismiss",
] as const;

/** One key of {@link EMBEDDING_COPY_KEYS}. */
export type EmbeddingCopyKey = (typeof EMBEDDING_COPY_KEYS)[number];

/** A locale's or host's complete wording for the section. */
export type EmbeddingCopy = Readonly<Record<EmbeddingCopyKey, string>>;

/** A host's partial replacement; unsupplied keys keep the default sentence. */
export type EmbeddingCopyOverrides = Partial<Record<EmbeddingCopyKey, string>>;

/**
 * The English sentences.
 *
 * Every one states what was read or what was asked for; none promises that the
 * index can answer queries, because this section never reads the index status.
 */
export const DEFAULT_EMBEDDING_COPY: EmbeddingCopy = Object.freeze({
  title: "Vector index settings",
  description:
    "What the engine stores behind the vector index: the resolved settings, the device its last build recorded, and the spaces on disk. A value the engine did not report is shown as not reported.",
  refresh: "Read again",
  loading: "Reading the vector index settings…",
  loadFailed: "The vector index settings could not be read.",
  unavailable:
    "This engine has no vector index route for this agent, so nothing was read. That is a failed read, not an unconfigured agent.",
  unreported: "Not reported",
  retry: "Try again",
  working: "Working…",
  stale: "The session or the connection changed. Read the settings again.",
  configTitle: "Resolved settings",
  configEnabled: "Index switch",
  configEnabledOn: "on",
  configEnabledOff: "off",
  configBackend: "Backend",
  configModel: "Model",
  configEndpoint: "Endpoint",
  configEndpointNone: "No external endpoint is configured.",
  configEndpointKind: "Endpoint dialect",
  configEndpointUrl: "Endpoint URL",
  configEndpointModel: "Endpoint model",
  configEndpointDimensions: "Endpoint width",
  configEndpointTimeout: "Endpoint timeout",
  configWeight: "Vector-arm weight",
  configDepth: "Candidate depth",
  configChunk: "Chunk target / max / overlap",
  configMaxChunks: "Max chunks per message",
  configThreads: "Threads",
  configGpu: "Acceleration",
  configQuantization: "Quantization",
  configKeepSpaces: "Spaces kept",
  rebuildRequired:
    "The engine reports that this change invalidated the stored space. Rebuild it from the index section before expecting answers.",
  deviceTitle: "Device",
  deviceNone: "The engine has recorded no device block for this agent.",
  deviceBackend: "Recording backend",
  deviceRequested: "Requested providers",
  deviceInitialized: "Initialized providers",
  deviceGpu: "Non-CPU provider accepted",
  deviceDegraded: "Degraded",
  deviceDegradedReason: "Reason",
  deviceThreads: "Threads",
  deviceWarmup: "Warm-up",
  deviceMeasuredAt: "Recorded at",
  deviceYes: "yes",
  deviceNo: "no",
  testTitle: "Device test",
  testAction: "Test the device",
  testing: "Testing…",
  testNone: "The engine answered the test without a calibration pass.",
  testLatencyP50: "Query latency p50",
  testLatencyP90: "Query latency p90",
  testThroughput: "Batch throughput",
  testGpuRole: "Measured acceleration",
  testGpuReason: "GPU note",
  profilesTitle: "Stored spaces",
  profilesEmpty: "This agent has no stored space yet.",
  profilesFailed: "The stored spaces could not be read.",
  profilesIndex: "Row",
  profilesModel: "Model",
  profilesDimensions: "Width",
  profilesChunks: "Chunks",
  profilesBytes: "Bytes",
  profilesBuiltAt: "Built at",
  profilesActive: "Active",
  profilesPinned: "Pinned",
  profilesLegacy: "Legacy",
  profilesLegacyHint: "This space predates the profile metadata, so it cannot be selected.",
  select: "Select",
  selecting: "Selecting…",
  pin: "Pin",
  unpin: "Unpin",
  pinning: "Saving the pin…",
  delete: "Delete",
  deleting: "Deleting…",
  deleteConfirm: "Delete this stored space?",
  deletePreview: "The engine's preview",
  deletePreviewAction: "Preview the removal",
  deleteConfirmAction: "Delete the space",
  deleteKeep: "Keep it",
  deleteReceipt: "Stored spaces the engine removed",
  connectTitle: "Change the connection",
  connectHint:
    "Only the fields you fill in are sent. A credential is written once and is never shown back.",
  connectBackend: "Backend",
  connectModel: "Model id",
  connectEndpointKind: "Endpoint dialect",
  connectEndpointUrl: "Endpoint URL",
  connectEndpointModel: "Endpoint model",
  connectEndpointDimensions: "Endpoint width",
  connectWeight: "Vector-arm weight",
  connectDepth: "Candidate depth",
  connectDepthInvalid: "The candidate depth must be a whole number greater than zero.",
  connectGpu: "Acceleration",
  connectQuantization: "Quantization",
  connectThreads: "Threads",
  connectApply: "Apply the connection",
  connecting: "Applying…",
  configEditTitle: "Store one value",
  configKey: "Key",
  configValue: "Value",
  configApply: "Store the value",
  configSaving: "Storing…",
  configKeysEmpty: "The engine reported no editable key for this agent.",
  noticeApplied: "The engine was read again and states the new value.",
  noticeRefused: "The engine refused the change.",
  noticeFailed: "The change could not be completed.",
  noticeUnconfirmed:
    "The request was sent, but the state it claims could not be read back, so it is not confirmed. Read again before treating it as applied.",
  noticeDismiss: "Dismiss",
});

/**
 * Resolve a host's overrides over the English defaults.
 *
 * @param overrides the host's sentences, when it has any
 * @returns a complete pack
 */
export function resolveEmbeddingCopy(overrides: EmbeddingCopyOverrides | undefined): EmbeddingCopy {
  if (overrides === undefined) return DEFAULT_EMBEDDING_COPY;

  return Object.freeze({ ...DEFAULT_EMBEDDING_COPY, ...overrides });
}
