/**
 * Capability IO for the `settings` family.
 *
 * Three settings surfaces live here: experiment flags, the reflection switches
 * and the dream feature. Each answers with the full snapshot after a write, so
 * the UI never guesses what the engine accepted. The dream rows use the engine's
 * wire names (`dream_status`, `get_dream_settings`, `set_dream_settings`) while
 * the capability names keep the settings surface that manages them, the same way
 * the recall rows sit here above their `embedding_*` wires.
 *
 * The vector recall index lives here as well, under the settings surface that
 * manages it. Its rows use the product's word ("recall") while the capability
 * table's right column keeps the engine's ("embedding"). Every one of them is
 * addressed by an agent runtime scope: the space, its build and its status are
 * per agent, even though the enabled switch itself is a global setting. Each
 * call is request/response, and the reply is the only receipt: `success` says
 * the command ran, the payload says what the engine now believes, and `error`
 * carries a refusal. Nothing here is confirmed by a pushed frame except the
 * progress summary, which a caller reads through a forced device status.
 *
 * The passive-recall scalars are a **second, separate recall source**: the ten
 * turn-path knobs (budget, dedup window, caps, display) are global settings named
 * `settings.*RecallSettings`, while the vector index keeps its own switch, build
 * and profile rows. A client must never present one as the other, so the two
 * families keep distinct capability names even though both say "recall". The
 * lexical corpus build (`settings.buildRecallCorpus`, wire `recall_build`) is the
 * third piece: it rewrites the transcript sidecars the passive search reads, and
 * it is not the vector build on `embedding_build`, which is why the two are kept
 * apart in both name and notes.
 *
 * The MCP server rows manage one agent's local MCP configuration. The wire is
 * the engine's own settings file, so the read returns the stored list and the
 * write replaces it whole and answers the persisted result; values are returned
 * as stored, including `env` and `headers`, and masking a secret is a client
 * presentation rule rather than a wire one.
 */

import type {
  ExperimentId,
  ExperimentSnapshot,
  ReflectionMergeMode,
  ReflectionSettingsScope,
  ReflectionSettingsSnapshot,
  ReflectionTriggerMode,
} from "./engine-domain.js";

export type SettingsGetExperimentsInput = Record<never, never>;

export type SettingsGetReflectionInput = Record<never, never>;

export interface SettingsSetExperimentInput {
  readonly experiment_id: ExperimentId;
  readonly enabled: boolean;
}

/** The switch body accepted by `set_reflection` (`protocol_v2.ts:210-230`). */
export interface ReflectionSettingsPatch {
  readonly trigger: ReflectionTriggerMode;
  readonly step_count: number;
  /** Run reflection after compaction. Omission keeps the current value. */
  readonly on_compaction?: boolean;
  /** Set the reflection interval in user messages. Omission keeps the current value. */
  readonly every_user_messages?: number;
  readonly delete_session_on_success?: boolean;
  readonly timeout_minutes?: number;
  /** @deprecated The engine accepts this field for compatibility and ignores it. */
  readonly merge?: ReflectionMergeMode;
  /** @deprecated The engine accepts this field for compatibility and ignores it. */
  readonly merge_instructions?: string;
}

export interface SettingsSetReflectionInput {
  readonly scope?: ReflectionSettingsScope;
  readonly settings: ReflectionSettingsPatch;
}

export interface SettingsGetExperimentsOutput {
  readonly experiments: readonly ExperimentSnapshot[];
}

export interface SettingsGetReflectionOutput {
  readonly reflection_settings: ReflectionSettingsSnapshot | null;
}

export interface SettingsSetExperimentOutput {
  readonly experiments: readonly ExperimentSnapshot[];
}

export interface SettingsSetReflectionOutput {
  readonly reflection_settings: ReflectionSettingsSnapshot | null;
  readonly scope: ReflectionSettingsScope;
}

/** Build trigger accepted by `settings.buildRecall` (`embedding-protocol.ts`). */
export type RecallBuildMode = "incremental" | "full";

/** Lifecycle phase the index reports for its last or live build. */
export type RecallBuildState =
  "idle" | "running" | "cancelling" | "completed" | "cancelled" | "failed";

/** Which implementation computes vectors. */
export type RecallBackendKind = "builtin" | "endpoint";

/** HTTP dialect of a remote embedding endpoint. */
export type RecallEndpointKind = "openai" | "ollama";

/** Where a build may run its acceleration. */
export type RecallGpuRole = "auto" | "off" | "index-only";

/** Storage precision of the vector file. */
export type RecallQuantization = "float32" | "int8";

/**
 * One external endpoint, as a resolved setting renders it.
 *
 * The credential is write-only on the connect command and is never part of this
 * shape, so a read-back can be shown without redaction.
 */
export interface RecallEndpointConfig {
  readonly kind: RecallEndpointKind;
  readonly base_url: string;
  readonly model: string;
  readonly dimensions: number;
  readonly timeout_ms?: number;
}

/** Resolved settings the engine is running with. */
export interface RecallSettingsSnapshot {
  readonly enabled: boolean;
  readonly backend: RecallBackendKind;
  readonly model: string;
  readonly endpoint: RecallEndpointConfig | null;
  /** Vector-arm weight in [0, 1]; `0` means lexical only. */
  readonly weight: number;
  /** Per-arm candidate depth; the two arms are always equal. */
  readonly candidate_depth: number;
  readonly chunk_target: number;
  readonly chunk_max: number;
  readonly chunk_overlap: number;
  readonly max_chunks_per_message: number;
  readonly threads: number;
  readonly gpu: RecallGpuRole;
  readonly quantization: RecallQuantization;
  readonly keep_spaces: number;
}

/** One model space on disk, as the status read reports it. */
export interface RecallSpaceSnapshot {
  readonly space_id: string;
  readonly model: string;
  readonly dimensions: number;
  readonly quantization: RecallQuantization;
  /** Embeddable text that made it into the index, 0..1. */
  readonly coverage: number;
  readonly conversations: number;
  readonly chunks: number;
  readonly bytes: number;
  readonly built_at: string | null;
}

/** Result of the bounded calibration pass the last build recorded. */
export interface RecallCalibrationSnapshot {
  /** Hardware/runtime fingerprint; a change re-runs calibration. */
  readonly fingerprint: string;
  readonly measured_at: string;
  readonly query_latency_p50_ms: number;
  readonly query_latency_p90_ms: number;
  readonly batch_throughput_per_s: number;
  readonly gpu_role: RecallGpuRole;
  readonly threads: number;
  readonly quantization: RecallQuantization;
  /** Why a probed GPU was not used; already redacted by the engine. */
  readonly gpu_reason?: string;
}

/**
 * The live or last-finished build.
 *
 * There is deliberately no failure list. A run whose units fail finishes as
 * `completed`, and those failures stay in the on-disk checkpoint: they never
 * reach this reply. `error` appears only for a build whose phase is `failed`,
 * and a build interrupted by a lost lock can repeat the previous reason. So the
 * honest progress facts are `state` and the chunk counts, and "did anything
 * land" is answered by the space, not by this row.
 */
export interface RecallBuildSnapshot {
  readonly build_id: string;
  readonly mode: RecallBuildMode;
  readonly state: RecallBuildState;
  readonly started_at: string;
  readonly updated_at: string;
  /** 0..1. */
  readonly progress: number;
  readonly processed_chunks: number;
  readonly total_chunks: number;
  /** Wall-clock estimate in ms; `null` until the runner has a rate. */
  readonly eta_ms: number | null;
  /** Present only when `state` is `failed`; the engine redacts credentials. */
  readonly error?: string;
}

/** Everything the status row answers, in one round-trip. */
export interface RecallStatusSnapshot {
  readonly enabled: boolean;
  /** A configured space matches the current model and can answer queries. */
  readonly ready: boolean;
  readonly settings: RecallSettingsSnapshot;
  readonly space: RecallSpaceSnapshot | null;
  readonly calibration: RecallCalibrationSnapshot | null;
  readonly build: RecallBuildSnapshot | null;
  /** Endpoint backend on a non-loopback URL: query text leaves the machine. */
  readonly egress: boolean;
  /** Last enable/build failure, actionable and redacted; `null` when healthy. */
  readonly failure: string | null;
}

/** The status read sends nothing but the scope (envelope). */
export type SettingsGetRecallStatusInput = Record<never, never>;

/** Enabling and disabling send nothing but the scope (envelope). */
export type SettingsEnableRecallInput = Record<never, never>;

export type SettingsDisableRecallInput = Record<never, never>;

export interface SettingsBuildRecallInput {
  /** `full` rebuilds every space; omitted means incremental. */
  readonly mode?: RecallBuildMode;
}

export interface SettingsCancelRecallInput {
  /**
   * The build to stop. Omitted means whichever build is live for this agent;
   * pass the `build_id` a build reply returned to make the association
   * explicit, because the reply only says whether a live build matched.
   */
  readonly build_id?: string;
}

export interface SettingsGetRecallStatusOutput {
  readonly success: boolean;
  /**
   * `null` when the listener has no runtime port for this scope. That is a
   * broken link, not an unconfigured user: an engine with nothing configured
   * still answers a snapshot whose `space` is `null`.
   */
  readonly status: RecallStatusSnapshot | null;
  readonly error?: string;
}

export interface SettingsEnableRecallOutput {
  readonly success: boolean;
  readonly enabled: boolean;
  /** True when enabling started the first build because no space existed. */
  readonly build_started: boolean;
  /** Why no first build started, when enabling tried one and it declined. */
  readonly reason?: string;
  readonly error?: string;
}

export interface SettingsDisableRecallOutput {
  readonly success: boolean;
  readonly enabled: boolean;
  readonly error?: string;
}

export interface SettingsBuildRecallOutput {
  readonly success: boolean;
  /** `false` with a `reason` when the launcher declined (disabled, lock, ...). */
  readonly started: boolean;
  /** Identity of the build; the value the cancel row takes. */
  readonly build_id?: string;
  readonly reason?: string;
  readonly error?: string;
}

export interface SettingsCancelRecallOutput {
  readonly success: boolean;
  /**
   * `false` when no live build matched. This reply is not the terminal state:
   * re-read the status row after the build stops, because a cancel issued while
   * the build directory is still being created is refused even though a build
   * is running.
   */
  readonly cancelled: boolean;
  readonly error?: string;
}

/* Vector index: profiles, device and build knobs --------------------------- */

/**
 * One stored vector space, as the profile picker lists it.
 *
 * `index` is the 1-based row number the select/delete/pin bodies take; the
 * `space_id` is the stable alternative. A `legacy` space predates the profile
 * metadata file: it can be listed and deleted, but selecting it is refused.
 */
export interface RecallProfileRow {
  readonly index: number;
  readonly space_id: string;
  readonly model: string;
  readonly dimensions: number | null;
  readonly quantization: string | null;
  readonly chunks: number;
  readonly bytes: number | null;
  readonly built_at: string | null;
  readonly active: boolean;
  readonly pinned: boolean;
  readonly legacy: boolean;
}

/**
 * Which device the last build actually used, projected from its state file.
 *
 * The optional fields keep the record small when a build predates the block;
 * `degraded_reason` is already redacted by the handler, so it is safe to show.
 */
export interface RecallDeviceSnapshot {
  readonly backend: RecallBackendKind;
  readonly requested: readonly string[];
  readonly initialized: readonly string[];
  /** True when a non-CPU provider was accepted. */
  readonly gpu: boolean;
  readonly degraded: boolean;
  readonly degraded_reason?: string;
  readonly threads: number;
  readonly warmup_ms: number;
  /** ISO timestamp of the run that recorded the block. */
  readonly measured_at: string;
}

/** One build knob row the config read answers. */
export interface RecallConfigRow {
  readonly key: string;
  readonly value: number | string;
}

/**
 * Mutable subset `embedding_connect` accepts.
 *
 * `api_key` is the write-only credential and is never part of a resolved
 * snapshot, so a form can read the settings back without redaction.
 */
export interface RecallConnectPatch {
  readonly enabled?: boolean;
  readonly backend?: RecallBackendKind;
  readonly model?: string;
  readonly endpoint?: RecallEndpointConfig | null;
  readonly api_key?: string;
  readonly weight?: number;
  readonly candidate_depth?: number;
  readonly chunk_target?: number;
  readonly chunk_max?: number;
  readonly chunk_overlap?: number;
  readonly max_chunks_per_message?: number;
  readonly threads?: number;
  readonly gpu?: RecallGpuRole;
  readonly quantization?: RecallQuantization;
  readonly keep_spaces?: number;
}

export interface SettingsConnectRecallInput {
  readonly patch: RecallConnectPatch;
}

export interface SettingsGetRecallConfigInput {
  /** Omit to read every key. */
  readonly key?: string;
}

export interface SettingsSetRecallConfigInput {
  readonly key: string;
  readonly value: number | string;
}

/** The device and device-test reads send nothing but the scope (envelope). */
export type SettingsGetRecallDeviceInput = Record<never, never>;

export type SettingsTestRecallDeviceInput = Record<never, never>;

/** The profile list sends nothing but the scope (envelope). */
export type SettingsListRecallProfilesInput = Record<never, never>;

export interface SettingsSelectRecallProfileInput {
  /** 1-based row number from the list; an alternative to `space_id`. */
  readonly index?: number;
  readonly space_id?: string;
}

/** Which stored spaces a delete removes; omitted means `current`. */
export type RecallProfileDeleteScope = "current" | "all" | "model";

export interface SettingsDeleteRecallProfileInput {
  readonly scope?: RecallProfileDeleteScope;
  readonly index?: number;
  readonly space_id?: string;
  /** The destructive call needs this to proceed; without it the reply previews. */
  readonly confirm?: boolean;
}

export interface SettingsPinRecallProfileInput {
  readonly index?: number;
  readonly space_id?: string;
  readonly pinned: boolean;
}

export interface SettingsConnectRecallOutput {
  readonly success: boolean;
  readonly settings: RecallSettingsSnapshot | null;
  /** The space the merged settings address; `null` when the id could not resolve. */
  readonly space_id: string | null;
  /** True when the patch invalidated the existing space. */
  readonly requires_rebuild: boolean;
  readonly error?: string;
}

export interface SettingsGetRecallConfigOutput {
  readonly success: boolean;
  readonly keys: readonly RecallConfigRow[];
  readonly settings: RecallSettingsSnapshot | null;
  readonly error?: string;
}

export interface SettingsSetRecallConfigOutput {
  readonly success: boolean;
  readonly settings: RecallSettingsSnapshot | null;
  readonly requires_rebuild: boolean;
  readonly error?: string;
}

export interface SettingsGetRecallDeviceOutput {
  readonly success: boolean;
  readonly device: RecallDeviceSnapshot | null;
  readonly error?: string;
}

export interface SettingsTestRecallDeviceOutput {
  readonly success: boolean;
  readonly calibration: RecallCalibrationSnapshot | null;
  readonly error?: string;
}

export interface SettingsListRecallProfilesOutput {
  readonly success: boolean;
  readonly profiles: readonly RecallProfileRow[];
  readonly error?: string;
}

export interface SettingsSelectRecallProfileOutput {
  readonly success: boolean;
  readonly settings: RecallSettingsSnapshot | null;
  readonly requires_rebuild: boolean;
  /** Set when the space is legacy and cannot be selected. */
  readonly reason?: string;
  readonly error?: string;
}

export interface SettingsDeleteRecallProfileOutput {
  readonly success: boolean;
  /** Spaces removed; `0` when the request was only a preview. */
  readonly removed_spaces: number;
  readonly requires_rebuild: boolean;
  /** True when the destructive call needs `confirm: true` to proceed. */
  readonly requires_confirmation?: boolean;
  /** Human-readable preview of what would be deleted. */
  readonly preview?: string;
  readonly error?: string;
}

export interface SettingsPinRecallProfileOutput {
  readonly success: boolean;
  readonly profiles: readonly RecallProfileRow[];
  readonly error?: string;
}

/* Passive recall scalars --------------------------------------------------- */

/**
 * How the two recall arms share the injected slots.
 *
 * `none` lets the best-scoring passages win, `file` keeps one passage per
 * source file, and `split` reserves half the slots for each arm.
 */
export type RecallDiversityMode = "none" | "file" | "split";

/** How much of an injected recall block the transcript shows. */
export type RecallDisplayMode = "silent" | "summary" | "full";

/**
 * The ten passive-recall scalars, resolved.
 *
 * This is the turn path's own configuration - the budget, dedup window, caps and
 * display knobs - and it is deliberately separate from {@link
 * RecallSettingsSnapshot}, which configures the vector index. `enabled` here is
 * the passive recall switch only; the index switch lives behind the status row.
 */
export interface RecallScalarSettings {
  readonly enabled: boolean;
  /** Wall-clock budget per turn in ms; `0` means no budget. */
  readonly timeoutMs: number;
  /** User turns a recalled passage stays suppressed for; `0` means no window. */
  readonly dedupTurns: number;
  /** Passages injected per turn, across both sources. */
  readonly limit: number;
  /** Characters kept per passage before truncation. */
  readonly excerptCharacters: number;
  /** Hard ceiling on the injected excerpt text. */
  readonly totalCharacters: number;
  /** Relative score floor as a share of the best surviving score, `[0, 1]`. */
  readonly minScoreRatio: number;
  readonly diversity: RecallDiversityMode;
  /** Memory context: lines on each side of the hit line. */
  readonly excerptLines: number;
  readonly display: RecallDisplayMode;
}

/**
 * The writable subset: every scalar optional, so an old client keeps working
 * when the family grows. The handler validates the whole patch before writing
 * any of it, so a partly invalid patch changes nothing.
 */
export type RecallScalarSettingsPatch = Partial<RecallScalarSettings>;

/**
 * Verdict of one recall search.
 *
 * A dry run never reports `suppressed`: suppression writes the dedup window,
 * which a dry run does not touch.
 */
export type RecallVerdict = "injected" | "no-match" | "suppressed" | "unavailable" | "failed";

/** One passage a dry-run search would inject. */
export interface RecallNowPassage {
  readonly source: "transcript" | "memory";
  /** The one-line origin label the engine already formats. */
  readonly header: string;
  /** The passage text, truncated to the configured per-entry budget. */
  readonly text: string;
}

/** The scalar read sends nothing but the runtime scope (envelope). */
export type SettingsGetRecallSettingsInput = Record<never, never>;

export interface SettingsSetRecallSettingsInput {
  readonly patch: RecallScalarSettingsPatch;
}

export interface SettingsRecallNowInput {
  /** The query text; required and non-empty. */
  readonly query: string;
  /** Override the configured budget in ms; `0` disables the budget. */
  readonly timeout_ms?: number;
}

export interface SettingsGetRecallSettingsOutput {
  readonly success: boolean;
  /** The resolved scalars; `null` only when the read itself failed. */
  readonly settings: RecallScalarSettings | null;
  readonly error?: string;
}

export interface SettingsSetRecallSettingsOutput {
  readonly success: boolean;
  /**
   * The snapshot read back after the write, not an echo of the patch: the
   * resolver owns the defaults and clamping, so this is what the turn path uses.
   */
  readonly settings: RecallScalarSettings | null;
  readonly error?: string;
}

export interface SettingsRecallNowOutput {
  readonly success: boolean;
  /** The search verdict; `null` only when the command itself failed. */
  readonly status: RecallVerdict | null;
  /** Empty is a real answer (no match or a failed search); never omitted. */
  readonly passages: readonly RecallNowPassage[];
  /** The budget cut the search short; `passages` is what was found by then. */
  readonly timedOut: boolean;
  /** Why the search produced what it did, when the service says so. */
  readonly reason?: string;
  readonly error?: string;
}

/* Dream run ---------------------------------------------------------------- */

/**
 * Largest per-run token budget a manual run may request.
 *
 * The engine bounds its own per-run setting to the same value, so a wire budget
 * can never describe an allowance the settings layer itself would refuse.
 */
export const DREAM_MAX_BUDGET_TOKENS = Number.MAX_SAFE_INTEGER;

/**
 * The manual run body.
 *
 * `trigger` accepts only `manual`: idle and scheduled runs are started by the
 * engine's own signals and cannot be requested over the wire. An omitted
 * `budget_tokens` uses the resolved `min(pressure x factor, maxPerRun)`
 * allowance; a value outside `1..DREAM_MAX_BUDGET_TOKENS` is refused before the
 * launcher sees it.
 */
export interface SettingsDreamRunInput {
  readonly trigger?: "manual";
  readonly budget_tokens?: number;
}

export interface SettingsDreamRunOutput {
  readonly success: boolean;
  /** `false` with a `reason` when the launcher declined; not a started run. */
  readonly started: boolean;
  /** The run this launch produced; absent when nothing started. */
  readonly runId?: string;
  /** The budget the engine accepted for this launch, echoed when one was sent. */
  readonly budget_tokens?: number;
  readonly reason?: string;
  readonly error?: string;
}

/* Dream -------------------------------------------------------------------- */
/*
 * Dream is the engine's background run over one agent's own memory. Its three
 * wires live under the settings surface that manages the feature - `dream_status`
 * reads, `get_dream_settings` and `set_dream_settings` read and patch - exactly
 * like the vector recall rows above, whose wires are named `embedding_*`. All
 * three are addressed by an agent runtime scope and all three answer in one
 * round trip.
 *
 * The values are the engine's own vocabulary: a patch that omits a key keeps the
 * current value, and the reply is always the fully resolved snapshot so a client
 * never merges the global defaults and the agent override itself. The body's own
 * `scope` field picks which of the two layers a patch writes; it is not the
 * runtime scope the wire carries.
 */

/** One tier of a dream run, cheapest first. */
export type DreamTier = "tidy" | "think" | "task" | "wander";

/** Persisted outcome of a dream run. */
export type DreamRunStatus =
  "running" | "succeeded" | "failed" | "timeout" | "cancelled" | "budget_exhausted" | "unfinished";

/** Which signal started a dream run. */
export type DreamTriggerSource = "idle" | "manual" | "scheduled";

/** Execution permission tier a dream run inherits. */
export type DreamPermissionMode = "standard" | "acceptEdits" | "unrestricted";

/** One idle window, in the agent's local clock (`HH:MM`). */
export interface DreamIdleWindow {
  readonly start: string;
  readonly end: string;
}

/** One live run, as the status read reports it. */
export interface DreamRunningRunSnapshot {
  readonly runId: string;
  /** Epoch milliseconds, written before the child process spawned. */
  readonly startedAt: number;
  readonly spentTokens: number;
  readonly budgetTokens: number;
  /** Highest tier reached so far; `null` before the first tier completes. */
  readonly tier: DreamTier | null;
}

/** The last finished run, for a client that does not read conversation rows. */
export interface DreamLastRunSnapshot {
  readonly runId: string;
  readonly status: DreamRunStatus;
  readonly triggerSource: DreamTriggerSource;
  readonly startedAt: number;
  readonly endedAt: number | null;
}

/** The whole status answer of `dream_status`. */
export interface DreamStatusSnapshot {
  /** Master switch, resolved from the global defaults and the agent override. */
  readonly enabled: boolean;
  /** `null` when no run is live for this agent. */
  readonly running: DreamRunningRunSnapshot | null;
  /**
   * Earliest next automatic evaluation, ISO. `null` means no window or cooldown
   * pushed it; the signal source may still start a run on the next tick.
   */
  readonly nextEligibleAt: string | null;
  readonly lastRun: DreamLastRunSnapshot | null;
}

/** Every dream knob resolved, plus the agent it belongs to. */
export interface DreamSettingsSnapshot {
  readonly agent_id: string;
  readonly enabled: boolean;
  readonly permissionMode: DreamPermissionMode;
  readonly idleWindows: readonly DreamIdleWindow[];
  readonly silenceMinutes: number;
  readonly pressureThreshold: number;
  readonly budgetFactor: number;
  readonly maxPerRun: number;
  readonly maxPerDay: number | null;
  readonly timeLimitMinutes: number | null;
  readonly tiers: Readonly<Record<DreamTier, boolean>>;
  readonly autoTrigger: boolean;
  readonly overBudgetApprovals: number;
}

/**
 * A partial patch: an omitted key keeps its current resolved value. `tiers` is
 * writable one tier at a time, because a caller flipping one tier must not have
 * to restate the other three.
 */
export interface DreamSettingsPatch {
  readonly enabled?: boolean;
  readonly permissionMode?: DreamPermissionMode;
  readonly idleWindows?: readonly DreamIdleWindow[];
  readonly silenceMinutes?: number;
  readonly pressureThreshold?: number;
  readonly budgetFactor?: number;
  readonly maxPerRun?: number;
  readonly maxPerDay?: number | null;
  readonly timeLimitMinutes?: number | null;
  readonly tiers?: Partial<Record<DreamTier, boolean>>;
  readonly autoTrigger?: boolean;
  readonly overBudgetApprovals?: number;
}

/** The status read sends nothing but the runtime scope (envelope). */
export type SettingsGetDreamStatusInput = Record<never, never>;

/** The settings read sends nothing but the runtime scope (envelope). */
export type SettingsGetDreamInput = Record<never, never>;

/** Which storage layer a patch writes. Omitted means the global defaults. */
export type DreamSettingsScope = "global" | "agent";

export interface SettingsSetDreamInput {
  readonly settings: DreamSettingsPatch;
  /**
   * `global` writes the defaults every agent inherits; `agent` writes this
   * agent's override map. Omitted is `global`.
   */
  readonly scope?: DreamSettingsScope;
}

export interface SettingsGetDreamStatusOutput {
  readonly success: boolean;
  /** `null` when the listener has no dream port for this scope. */
  readonly status: DreamStatusSnapshot | null;
  readonly error?: string;
}

export interface SettingsGetDreamOutput {
  readonly success: boolean;
  readonly settings: DreamSettingsSnapshot | null;
  readonly error?: string;
}

/** The patch reply is the full resolved snapshot, not just what was written. */
export interface SettingsSetDreamOutput {
  readonly success: boolean;
  readonly settings: DreamSettingsSnapshot | null;
  readonly error?: string;
}

/** One conversation whose transcript sidecar could not be written. */
export interface RecallBuildFailure {
  /** The conversation directory name, which is its store key. */
  readonly conversationKey: string;
  /** The reason the sidecar could not be written. */
  readonly reason: string;
}

/**
 * The counters one lexical corpus build reports back.
 *
 * A failed directory is not a skipped one: `skipped` means there was no
 * transcript to index, `failures` means there was one and it could not be
 * indexed. Only the second is a defect a client should surface as such.
 */
export interface RecallBuildSummary {
  /** Conversations with a transcript in scope. */
  readonly conversations: number;
  /** Sidecars written or rewritten. */
  readonly indexed: number;
  /** Index records written across those sidecars. */
  readonly records: number;
  /** Conversations skipped because they have no transcript to index. */
  readonly skipped: number;
  /** Conversations whose sidecar could not be written. */
  readonly failures: readonly RecallBuildFailure[];
  /** Wall-clock duration of the pass. */
  readonly elapsedMs: number;
  /**
   * The budget ran out before every directory in scope was visited, so the
   * counters describe the visited slice only. The build is not rolled back and
   * calling it again re-ingests every conversation.
   */
  readonly timedOut: boolean;
}

export interface SettingsBuildRecallCorpusInput {
  /**
   * Wall-clock budget for the whole pass, in ms. `0` or omitted means no budget;
   * the budget stops between conversations, so a timed-out pass has always
   * finished the conversation it was on.
   */
  readonly timeout_ms?: number;
}

export interface SettingsBuildRecallCorpusOutput {
  readonly success: boolean;
  /**
   * `null` only when the engine has no local store or the read threw. A pass
   * that indexed nothing still answers a summary, because "nothing to index yet"
   * is a result rather than an error.
   */
  readonly summary: RecallBuildSummary | null;
  readonly error?: string;
}

/** The three transports the engine connects an MCP server over. */
export type McpTransportWire = "stdio" | "http" | "sse";

/** A server launched as a child process. */
export interface McpStdioServer {
  /** Unique within one agent's list; this is what the manager keys on. */
  readonly name: string;
  readonly transport: "stdio";
  readonly command: string;
  readonly args?: readonly string[];
  /** Environment added to the child; values are returned as stored. */
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
}

/** A server reached over HTTP or SSE. */
export interface McpRemoteServer {
  readonly name: string;
  readonly transport: "http" | "sse";
  readonly url: string;
  /** Request headers; values are returned as stored. */
  readonly headers?: Readonly<Record<string, string>>;
}

export type McpServerWire = McpStdioServer | McpRemoteServer;

export type SettingsMcpServersGetInput = Record<never, never>;

/**
 * The stored list, oldest entry first (its stored order). `servers` is always
 * present: an agent with none configured is `success: true, servers: []`.
 */
export interface SettingsMcpServersGetOutput {
  readonly success: boolean;
  readonly servers: readonly McpServerWire[];
  readonly error?: string;
}

export interface SettingsMcpServersSetInput {
  /**
   * The whole list, not a merge: the engine's store has no per-entry identity,
   * so a client edits the list it read and sends it back in full.
   */
  readonly servers: readonly McpServerWire[];
}

/**
 * The list as stored after the write, answered from the store rather than echoed
 * from the request. A rejected list is `success: false` with the previous list
 * and an `error`, and nothing is written in that case.
 */
export interface SettingsMcpServersSetOutput {
  readonly success: boolean;
  readonly servers: readonly McpServerWire[];
  readonly error?: string;
}

export interface SettingsIo {
  readonly "settings.buildRecall": {
    readonly input: SettingsBuildRecallInput;
    readonly output: SettingsBuildRecallOutput;
  };
  readonly "settings.buildRecallCorpus": {
    readonly input: SettingsBuildRecallCorpusInput;
    readonly output: SettingsBuildRecallCorpusOutput;
  };
  readonly "settings.cancelRecall": {
    readonly input: SettingsCancelRecallInput;
    readonly output: SettingsCancelRecallOutput;
  };
  readonly "settings.connectRecall": {
    readonly input: SettingsConnectRecallInput;
    readonly output: SettingsConnectRecallOutput;
  };
  readonly "settings.deleteRecallProfile": {
    readonly input: SettingsDeleteRecallProfileInput;
    readonly output: SettingsDeleteRecallProfileOutput;
  };
  readonly "settings.disableRecall": {
    readonly input: SettingsDisableRecallInput;
    readonly output: SettingsDisableRecallOutput;
  };
  readonly "settings.dreamRun": {
    readonly input: SettingsDreamRunInput;
    readonly output: SettingsDreamRunOutput;
  };
  readonly "settings.enableRecall": {
    readonly input: SettingsEnableRecallInput;
    readonly output: SettingsEnableRecallOutput;
  };
  readonly "settings.getDream": {
    readonly input: SettingsGetDreamInput;
    readonly output: SettingsGetDreamOutput;
  };
  readonly "settings.getDreamStatus": {
    readonly input: SettingsGetDreamStatusInput;
    readonly output: SettingsGetDreamStatusOutput;
  };
  readonly "settings.getExperiments": {
    readonly input: SettingsGetExperimentsInput;
    readonly output: SettingsGetExperimentsOutput;
  };
  readonly "settings.getRecallConfig": {
    readonly input: SettingsGetRecallConfigInput;
    readonly output: SettingsGetRecallConfigOutput;
  };
  readonly "settings.getRecallDevice": {
    readonly input: SettingsGetRecallDeviceInput;
    readonly output: SettingsGetRecallDeviceOutput;
  };
  readonly "settings.getRecallSettings": {
    readonly input: SettingsGetRecallSettingsInput;
    readonly output: SettingsGetRecallSettingsOutput;
  };
  readonly "settings.getRecallStatus": {
    readonly input: SettingsGetRecallStatusInput;
    readonly output: SettingsGetRecallStatusOutput;
  };
  readonly "settings.getReflection": {
    readonly input: SettingsGetReflectionInput;
    readonly output: SettingsGetReflectionOutput;
  };
  readonly "settings.listRecallProfiles": {
    readonly input: SettingsListRecallProfilesInput;
    readonly output: SettingsListRecallProfilesOutput;
  };
  readonly "settings.mcpServersGet": {
    readonly input: SettingsMcpServersGetInput;
    readonly output: SettingsMcpServersGetOutput;
  };
  readonly "settings.mcpServersSet": {
    readonly input: SettingsMcpServersSetInput;
    readonly output: SettingsMcpServersSetOutput;
  };
  readonly "settings.pinRecallProfile": {
    readonly input: SettingsPinRecallProfileInput;
    readonly output: SettingsPinRecallProfileOutput;
  };
  readonly "settings.recallNow": {
    readonly input: SettingsRecallNowInput;
    readonly output: SettingsRecallNowOutput;
  };
  readonly "settings.selectRecallProfile": {
    readonly input: SettingsSelectRecallProfileInput;
    readonly output: SettingsSelectRecallProfileOutput;
  };
  readonly "settings.setDream": {
    readonly input: SettingsSetDreamInput;
    readonly output: SettingsSetDreamOutput;
  };
  readonly "settings.setExperiment": {
    readonly input: SettingsSetExperimentInput;
    readonly output: SettingsSetExperimentOutput;
  };
  readonly "settings.setRecallConfig": {
    readonly input: SettingsSetRecallConfigInput;
    readonly output: SettingsSetRecallConfigOutput;
  };
  readonly "settings.setRecallSettings": {
    readonly input: SettingsSetRecallSettingsInput;
    readonly output: SettingsSetRecallSettingsOutput;
  };
  readonly "settings.setReflection": {
    readonly input: SettingsSetReflectionInput;
    readonly output: SettingsSetReflectionOutput;
  };
  readonly "settings.testRecallDevice": {
    readonly input: SettingsTestRecallDeviceInput;
    readonly output: SettingsTestRecallDeviceOutput;
  };
}
