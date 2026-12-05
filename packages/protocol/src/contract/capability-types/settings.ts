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

export interface SettingsIo {
  readonly "settings.buildRecall": {
    readonly input: SettingsBuildRecallInput;
    readonly output: SettingsBuildRecallOutput;
  };
  readonly "settings.cancelRecall": {
    readonly input: SettingsCancelRecallInput;
    readonly output: SettingsCancelRecallOutput;
  };
  readonly "settings.disableRecall": {
    readonly input: SettingsDisableRecallInput;
    readonly output: SettingsDisableRecallOutput;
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
  readonly "settings.getRecallStatus": {
    readonly input: SettingsGetRecallStatusInput;
    readonly output: SettingsGetRecallStatusOutput;
  };
  readonly "settings.getReflection": {
    readonly input: SettingsGetReflectionInput;
    readonly output: SettingsGetReflectionOutput;
  };
  readonly "settings.setDream": {
    readonly input: SettingsSetDreamInput;
    readonly output: SettingsSetDreamOutput;
  };
  readonly "settings.setExperiment": {
    readonly input: SettingsSetExperimentInput;
    readonly output: SettingsSetExperimentOutput;
  };
  readonly "settings.setReflection": {
    readonly input: SettingsSetReflectionInput;
    readonly output: SettingsSetReflectionOutput;
  };
}
