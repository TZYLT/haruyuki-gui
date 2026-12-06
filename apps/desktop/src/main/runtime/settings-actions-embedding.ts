/**
 * The desktop's vector-index settings verbs.
 *
 * ## Why this is a helper beside the settings actions
 *
 * The settings action module already owns the connection, the pair guards and the
 * projections. The nine vector-index verbs are one more group over the same
 * connection, and keeping them in their own module is what lets the main action
 * module stay readable and under the file-size limit. The group is declared by
 * the page's own contract (`SettingsPageActions["embedding"]`), so a field renamed
 * for the page breaks this file too.
 *
 * ## What this module adds and what it does not
 *
 * It adds nothing to the shared action: scope binding, input validation and the
 * read-back after every write all happen there. What it adds is the desktop's
 * fence -- the pair this window actually bound and the connection generation it
 * serves -- and the projection from the shared decoded values onto the page's
 * views. A request for another pair is refused here rather than sent through this
 * window's connection.
 */

import type {
  EmbeddingConnectPatch,
  EmbeddingSettingsActions,
  EmbeddingSpaceResetActions,
  EmbeddingSpaceResetAnswer,
  EmbeddingSpaceResetReading,
  EmbeddingSpaceResetRequest,
  RecallIndexCalibration,
} from "@haruyuki/core";
import type {
  EmbeddingCalibrationView,
  EmbeddingConfigReadingView,
  EmbeddingConfigView,
  EmbeddingConfigWriteReadingView,
  EmbeddingConnectPatchView,
  EmbeddingConnectReadingView,
  EmbeddingDeleteReadingView,
  EmbeddingDeleteRequestView,
  EmbeddingDeviceView,
  EmbeddingProfileTargetView,
  EmbeddingProfileView,
  EmbeddingRead,
  EmbeddingResetRead,
  EmbeddingResetReadingView,
  EmbeddingResetRequestView,
  EmbeddingScope,
  EmbeddingSelectReadingView,
  EmbeddingTestReadingView,
} from "@haruyuki/ui";

import type { SettingsScope } from "../../shared/channels/settings.js";

/**
 * The page's group, plus the pair a claim resolved.
 *
 * The page's own type is the contract; this one adds the optional `verified` pair
 * the main process passes after it has checked the sender's claim, so a verb never
 * has to guess which pair it is serving.
 */
export interface EmbeddingVerbSet {
  readonly readConfig: (
    scope: EmbeddingScope,
    generation: number,
    verified?: SettingsScope,
  ) => Promise<EmbeddingRead<EmbeddingConfigReadingView>>;
  readonly writeConfig: (
    scope: EmbeddingScope,
    request: { readonly key: string; readonly value: number | string },
    generation: number,
    verified?: SettingsScope,
  ) => Promise<EmbeddingRead<EmbeddingConfigWriteReadingView>>;
  readonly readDevice: (
    scope: EmbeddingScope,
    generation: number,
    verified?: SettingsScope,
  ) => Promise<EmbeddingRead<EmbeddingDeviceView | null>>;
  readonly testDevice: (
    scope: EmbeddingScope,
    generation: number,
    verified?: SettingsScope,
  ) => Promise<EmbeddingRead<EmbeddingTestReadingView>>;
  readonly connect: (
    scope: EmbeddingScope,
    patch: EmbeddingConnectPatchView,
    generation: number,
    verified?: SettingsScope,
  ) => Promise<EmbeddingRead<EmbeddingConnectReadingView>>;
  readonly listProfiles: (
    scope: EmbeddingScope,
    generation: number,
    verified?: SettingsScope,
  ) => Promise<EmbeddingRead<readonly EmbeddingProfileView[]>>;
  readonly selectProfile: (
    scope: EmbeddingScope,
    target: EmbeddingProfileTargetView,
    generation: number,
    verified?: SettingsScope,
  ) => Promise<EmbeddingRead<EmbeddingSelectReadingView>>;
  readonly deleteProfile: (
    scope: EmbeddingScope,
    request: EmbeddingDeleteRequestView,
    generation: number,
    verified?: SettingsScope,
  ) => Promise<EmbeddingRead<EmbeddingDeleteReadingView>>;
  readonly pinProfile: (
    scope: EmbeddingScope,
    request: EmbeddingProfileTargetView & { readonly pinned: boolean },
    generation: number,
    verified?: SettingsScope,
  ) => Promise<EmbeddingRead<readonly EmbeddingProfileView[]>>;
  /**
   * Preview or confirm one vector-space reset.
   *
   * The page supplies the ids the preview returned, and this verb forwards them
   * unchanged: the set the reader confirmed is not recomputed here.
   */
  readonly resetSpace: (
    scope: EmbeddingScope,
    request: EmbeddingResetRequestView,
    generation: number,
    verified?: SettingsScope,
  ) => Promise<EmbeddingResetRead>;
}

/**
 * The shared actions one agent's verbs need: the nine settings verbs and the
 * reset pair.
 *
 * The reset lives in its own module because it answers with a changed-target arm;
 * a shell composes the two objects once and this type keeps the composition
 * honest.
 */
export type EmbeddingSharedActions = EmbeddingSettingsActions & EmbeddingSpaceResetActions;

/** What the helper needs from the process that owns it. */
export interface EmbeddingVerbDeps {
  /** The shared actions, already bound to one agent per call. */
  readonly actionsFor: (agentId: string) => EmbeddingSharedActions;
  /** The connection generation this process is serving. */
  readonly generation: () => number;
  /** The pair this window currently shows, or `null` before one is bound. */
  readonly currentScope: () => SettingsScope | null;
}

/** One refused request: the page's own failure shape. */
function refused<T>(message: string): EmbeddingRead<T> {
  return { ok: false, error: { code: "invalid-scope", message } };
}

/** One shared failure, projected onto the page's shape. */
function failureOf<T>(error: {
  readonly reason: string;
  readonly message: string;
}): EmbeddingRead<T> {
  return { ok: false, error: failureValue(error) };
}

/** The page's failure value for one shared failure. */
function failureValue(error: { readonly reason: string; readonly message: string }): {
  readonly code: string;
  readonly message: string;
} {
  return { code: error.reason, message: error.message };
}

/** The refused reset value for a pair or connection this window no longer shows. */
function staleReset(): EmbeddingResetRead {
  return {
    ok: false,
    kind: "failed",
    error: { code: "invalid-scope", message: "another session is shown" },
  };
}

/** Project one config view; every member is already the page's spelling. */
function configViewOf(config: EmbeddingConfigView): EmbeddingConfigView {
  return {
    enabled: config.enabled,
    backend: config.backend,
    model: config.model,
    endpoint:
      config.endpoint === null
        ? null
        : {
            kind: config.endpoint.kind,
            baseUrl: config.endpoint.baseUrl,
            model: config.endpoint.model,
            dimensions: config.endpoint.dimensions,
            timeoutMs: config.endpoint.timeoutMs,
          },
    weight: config.weight,
    candidateDepth: config.candidateDepth,
    chunkTarget: config.chunkTarget,
    chunkMax: config.chunkMax,
    chunkOverlap: config.chunkOverlap,
    maxChunksPerMessage: config.maxChunksPerMessage,
    threads: config.threads,
    gpu: config.gpu,
    quantization: config.quantization,
    keepSpaces: config.keepSpaces,
  };
}

/** Project one config reading. */
function configReadingOf(reading: {
  readonly config: EmbeddingConfigView;
  readonly keys: readonly { readonly key: string; readonly value: number | string }[];
}): EmbeddingConfigReadingView {
  return {
    config: configViewOf(reading.config),
    keys: reading.keys.map((row) => ({ key: row.key, value: row.value })),
  };
}

/** Project one write reading. */
function configWriteOf(reading: {
  readonly config: EmbeddingConfigView;
  readonly keys: readonly { readonly key: string; readonly value: number | string }[];
  readonly requiresRebuild: boolean;
}): EmbeddingConfigWriteReadingView {
  return { ...configReadingOf(reading), requiresRebuild: reading.requiresRebuild };
}

/** Project one connect reading. */
function connectReadingOf(reading: {
  readonly config: EmbeddingConfigView;
  readonly keys: readonly { readonly key: string; readonly value: number | string }[];
  readonly requiresRebuild: boolean;
  readonly spaceId: string | null;
}): EmbeddingConnectReadingView {
  return { ...configWriteOf(reading), spaceId: reading.spaceId };
}

/** Project one selection reading. */
function selectReadingOf(reading: {
  readonly config: EmbeddingConfigView;
  readonly keys: readonly { readonly key: string; readonly value: number | string }[];
  readonly requiresRebuild: boolean;
  readonly reason: string | null;
}): EmbeddingSelectReadingView {
  return { ...configWriteOf(reading), reason: reading.reason };
}

/** Project one device block. */
function deviceViewOf(device: EmbeddingDeviceView | null): EmbeddingDeviceView | null {
  return device === null
    ? null
    : {
        backend: device.backend,
        requested: [...device.requested],
        initialized: [...device.initialized],
        gpu: device.gpu,
        degraded: device.degraded,
        degradedReason: device.degradedReason,
        threads: device.threads,
        warmupMs: device.warmupMs,
        measuredAt: device.measuredAt,
      };
}

/**
 * Project one calibration pass.
 *
 * The shared decoder names the measurements after what they are
 * (`queryLatencyP50Ms`), the page names them after the row it draws
 * (`latencyP50Ms`); this is the one place the two spellings meet.
 */
function calibrationViewOf(
  calibration: RecallIndexCalibration | null,
): EmbeddingCalibrationView | null {
  return calibration === null
    ? null
    : {
        fingerprint: calibration.fingerprint,
        measuredAt: calibration.measuredAt,
        latencyP50Ms: calibration.queryLatencyP50Ms,
        latencyP90Ms: calibration.queryLatencyP90Ms,
        throughputPerSec: calibration.batchThroughputPerS,
        gpuRole: calibration.gpuRole,
        threads: calibration.threads,
        quantization: calibration.quantization,
        gpuReason: calibration.gpuReason,
      };
}

/**
 * Read one connect patch the shared action accepts.
 *
 * The page's patch is optional-fielded by construction (a form sends only what was
 * filled in); the shared type is exact, so an absent field is left out rather than
 * passed as `undefined`.
 */
function connectPatchOf(patch: EmbeddingConnectPatchView): EmbeddingConnectPatch {
  const typed: { -readonly [K in keyof EmbeddingConnectPatch]: EmbeddingConnectPatch[K] } = {};

  if (patch.enabled !== undefined) typed.enabled = patch.enabled;
  if (patch.backend === "builtin" || patch.backend === "endpoint") typed.backend = patch.backend;
  if (patch.model !== undefined) typed.model = patch.model;
  if (patch.endpoint === null) {
    typed.endpoint = null;
  } else if (patch.endpoint !== undefined) {
    typed.endpoint = {
      kind: patch.endpoint.kind === "ollama" ? "ollama" : "openai",
      baseUrl: patch.endpoint.baseUrl,
      model: patch.endpoint.model,
      dimensions: patch.endpoint.dimensions,
      timeoutMs: null,
    };
  }
  if (patch.apiKey !== undefined) typed.apiKey = patch.apiKey;
  if (patch.weight !== undefined) typed.weight = patch.weight;
  if (patch.candidateDepth !== undefined) typed.candidateDepth = patch.candidateDepth;
  if (patch.threads !== undefined) typed.threads = patch.threads;
  if (patch.gpu === "auto" || patch.gpu === "off" || patch.gpu === "index-only") {
    typed.gpu = patch.gpu;
  }
  if (patch.quantization === "float32" || patch.quantization === "int8") {
    typed.quantization = patch.quantization;
  }

  return typed;
}

/** Project one stored-space row. */
function profileViewOf(profile: EmbeddingProfileView): EmbeddingProfileView {
  return {
    index: profile.index,
    spaceId: profile.spaceId,
    model: profile.model,
    dimensions: profile.dimensions,
    quantization: profile.quantization,
    chunks: profile.chunks,
    bytes: profile.bytes,
    builtAt: profile.builtAt,
    pinned: profile.pinned,
    active: profile.active,
    legacy: profile.legacy,
  };
}

/** Project one delete reading. */
function deleteReadingOf(reading: {
  readonly profiles: readonly EmbeddingProfileView[];
  readonly removedSpaces: number;
  readonly requiresRebuild: boolean;
  readonly requiresConfirmation: boolean;
  readonly preview: string | null;
}): EmbeddingDeleteReadingView {
  return {
    profiles: reading.profiles.map(profileViewOf),
    removedSpaces: reading.removedSpaces,
    requiresRebuild: reading.requiresRebuild,
    requiresConfirmation: reading.requiresConfirmation,
    preview: reading.preview,
  };
}

/** Project one reset reading. */
function resetReadingOf(reading: EmbeddingSpaceResetReading): EmbeddingResetReadingView {
  return {
    matched: reading.matched.map((fact) => ({ spaceId: fact.spaceId, model: fact.model })),
    removedSpaces: reading.removedSpaces,
    failedSpaces: reading.failedSpaces,
    failedSpaceIds: [...reading.failedSpaceIds],
    nothingDeleted: reading.nothingDeleted,
    remainingSpaces: reading.remainingSpaces,
    currentSpaceExists: reading.currentSpaceExists,
    requiresRebuild: reading.requiresRebuild,
    requiresConfirmation: reading.requiresConfirmation,
    preview: reading.preview,
  };
}

/**
 * Project one reset answer.
 *
 * The changed-target arm keeps both id sets; collapsing it into the failure arm
 * would drop the facts the page needs to offer "preview again".
 */
function resetAnswerOf(answer: EmbeddingSpaceResetAnswer): EmbeddingResetRead {
  if (answer.ok) return { ok: true, value: resetReadingOf(answer.value) };

  if (answer.kind === "target-changed") {
    return {
      ok: false,
      kind: "target-changed",
      expectedSpaces: [...answer.expectedSpaces],
      currentSpaces: [...answer.currentSpaces],
      message: answer.message,
    };
  }

  return { ok: false, kind: "failed", error: failureValue(answer.error) };
}

/** One reset request, read field by field; an absent field is left out. */
function resetRequestOf(request: EmbeddingResetRequestView): EmbeddingSpaceResetRequest {
  return {
    target: request.target,
    ...(request.model === undefined ? {} : { model: request.model }),
    ...(request.confirm === undefined ? {} : { confirm: request.confirm }),
    ...(request.expectedSpaces === undefined
      ? {}
      : { expectedSpaces: [...request.expectedSpaces] }),
  };
}

/**
 * Build the page's vector-index group over one connection.
 *
 * Every verb checks the pair and the generation first, then hands the shared
 * action the scope it authored. `verified` is the pair a claim resolved; a verb
 * called without one falls back to the pair this window shows.
 *
 * @param deps the shared actions, the generation and the window's pair
 * @returns the nine verbs the page calls
 */
export function createEmbeddingSettingsVerbs(deps: EmbeddingVerbDeps): EmbeddingVerbSet {
  /** Whether a pair is still the one this window shows. */
  const scopeIsCurrent = (scope: EmbeddingScope, verified?: SettingsScope): boolean => {
    const current = verified ?? deps.currentScope();

    return (
      current !== null &&
      current.agentId === scope.agentId &&
      current.conversationId === scope.conversationId
    );
  };

  /** Whether a page's stamp is still the connection this process serves. */
  const generationIsCurrent = (generation: number): boolean => deps.generation() === generation;

  /** The guard every verb runs before it reaches the engine. */
  const allow = (scope: EmbeddingScope, generation: number, verified?: SettingsScope): boolean =>
    scopeIsCurrent(scope, verified) && generationIsCurrent(generation);

  const actionsOf = (scope: EmbeddingScope): EmbeddingSharedActions =>
    deps.actionsFor(scope.agentId);

  return {
    async readConfig(scope, generation, verified) {
      if (!allow(scope, generation, verified)) return refused("another session is shown");

      const answer = await actionsOf(scope).readConfig(scope);

      return answer.ok
        ? { ok: true, value: configReadingOf(answer.value) }
        : failureOf(answer.error);
    },

    async writeConfig(scope, request, generation, verified) {
      if (!allow(scope, generation, verified)) return refused("another session is shown");

      const answer = await actionsOf(scope).writeConfig(scope, request);

      return answer.ok ? { ok: true, value: configWriteOf(answer.value) } : failureOf(answer.error);
    },

    async readDevice(scope, generation, verified) {
      if (!allow(scope, generation, verified)) return refused("another session is shown");

      const answer = await actionsOf(scope).readDevice(scope);

      return answer.ok ? { ok: true, value: deviceViewOf(answer.value) } : failureOf(answer.error);
    },

    async testDevice(scope, generation, verified) {
      if (!allow(scope, generation, verified)) return refused("another session is shown");

      const answer = await actionsOf(scope).testDevice(scope);

      return answer.ok
        ? {
            ok: true,
            value: {
              calibration: calibrationViewOf(answer.value.calibration),
            } satisfies EmbeddingTestReadingView,
          }
        : failureOf(answer.error);
    },

    async connect(scope, patch, generation, verified) {
      if (!allow(scope, generation, verified)) return refused("another session is shown");

      const answer = await actionsOf(scope).connect(scope, connectPatchOf(patch));

      return answer.ok
        ? { ok: true, value: connectReadingOf(answer.value) }
        : failureOf(answer.error);
    },

    async listProfiles(scope, generation, verified) {
      if (!allow(scope, generation, verified)) return refused("another session is shown");

      const answer = await actionsOf(scope).listProfiles(scope);

      return answer.ok
        ? { ok: true, value: answer.value.map(profileViewOf) }
        : failureOf(answer.error);
    },

    async selectProfile(scope, target, generation, verified) {
      if (!allow(scope, generation, verified)) return refused("another session is shown");

      const answer = await actionsOf(scope).selectProfile(scope, target);

      return answer.ok
        ? { ok: true, value: selectReadingOf(answer.value) }
        : failureOf(answer.error);
    },

    async deleteProfile(scope, request, generation, verified) {
      if (!allow(scope, generation, verified)) return refused("another session is shown");

      const answer = await actionsOf(scope).deleteProfile(scope, request);

      return answer.ok
        ? { ok: true, value: deleteReadingOf(answer.value) }
        : failureOf(answer.error);
    },

    async pinProfile(scope, request, generation, verified) {
      if (!allow(scope, generation, verified)) return refused("another session is shown");

      const answer = await actionsOf(scope).pinProfile(scope, request);

      return answer.ok
        ? { ok: true, value: answer.value.map(profileViewOf) }
        : failureOf(answer.error);
    },

    async resetSpace(scope, request, generation, verified) {
      if (!allow(scope, generation, verified)) return staleReset();

      // The page's confirmed ids travel exactly as it supplied them; this
      // boundary re-validates the request but never rebuilds the set.
      return resetAnswerOf(await actionsOf(scope).resetSpace(scope, resetRequestOf(request)));
    },
  };
}
