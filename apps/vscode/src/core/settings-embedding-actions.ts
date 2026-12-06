/**
 * The core child's vector-index settings actions.
 *
 * ## Why this is its own module
 *
 * The settings host already answers the page's provider, model, agent, session,
 * recall, hidden-record, usage, secret and experiment verbs. The vector index is
 * one more group over the same command port: nine verbs with their own payloads
 * and their own read-back rules. Keeping them in their own module lets the host
 * stay one call site for the new group, and lets the group be tested without the
 * rest of the switch.
 *
 * ## What this module adds over the shared actions
 *
 * It adds the child's two fences and the projection onto the page's spelling.
 * The shared actions already validate the scope against the port's own agent,
 * validate every caller value, and read the state back after every write; what
 * they cannot know is whether the pair a request names is the pair this document
 * is bound to, or whether the request is stamped with a connection this child
 * still serves. A request for another pair is refused here rather than sent
 * through this child's engine connection.
 *
 * ## What this module refuses rather than repairs
 *
 * A request without a pair, without a generation, or with a field of the wrong
 * type is refused with the page's own failure shape. Nothing is filled in: a
 * missing row number is not "the first row", and a missing switch is not "off".
 * The shared action re-checks the same fields, because it is the module that
 * sends the command; this reader exists so a malformed request never reaches it.
 *
 * ## What travels unchanged
 *
 * The page's view types and the shared decoder's types agree on every member of
 * every answer except the calibration pass, whose measurements are named after
 * the shared reading rather than the page's row. That one projection is here;
 * every other value is the read-back the shared action produced, passed through
 * by reference so no member is rebuilt with an invented default.
 */

import {
  createEmbeddingSettingsActions,
  createEmbeddingSpaceResetActions,
  type EmbeddingCommandPort,
  type EmbeddingConnectPatch,
  type EmbeddingDeleteRequest,
  type EmbeddingFailure,
  type EmbeddingProfileDeleteScope,
  type EmbeddingResult,
  type EmbeddingSettingsActions,
  type EmbeddingSpaceResetActions,
  type EmbeddingSpaceResetAnswer,
  type EmbeddingSpaceResetRequest,
  type RecallIndexCalibration,
} from "@haruyuki/core";
import type {
  EmbeddingCalibrationView,
  EmbeddingConfigReadingView,
  EmbeddingConfigWriteReadingView,
  EmbeddingConnectReadingView,
  EmbeddingDeleteReadingView,
  EmbeddingDeviceView,
  EmbeddingProfileTargetView,
  EmbeddingProfileView,
  EmbeddingRead,
  EmbeddingResetRead,
  EmbeddingResetRequestView,
  EmbeddingSelectReadingView,
  EmbeddingTestReadingView,
} from "@haruyuki/ui";

/** The action names this module answers, as a runtime list. */
export const EMBEDDING_SETTINGS_ACTION_NAMES = [
  "embeddingReadConfig",
  "embeddingWriteConfig",
  "embeddingReadDevice",
  "embeddingTestDevice",
  "embeddingConnect",
  "embeddingListProfiles",
  "embeddingSelectProfile",
  "embeddingDeleteProfile",
  "embeddingPinProfile",
  "embeddingResetSpace",
] as const;

/** One vector-index verb this module answers. */
export type EmbeddingSettingsActionName = (typeof EMBEDDING_SETTINGS_ACTION_NAMES)[number];

/** Whether a name belongs to this family. */
export function isEmbeddingSettingsActionName(
  action: string,
): action is EmbeddingSettingsActionName {
  return (EMBEDDING_SETTINGS_ACTION_NAMES as readonly string[]).includes(action);
}

/** Longest id, key or space id this module forwards; the shared action bounds it again. */
const MAX_ID = 256;

/** A plain record, or `null`. */
function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A bounded non-empty id, or `null`. */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" && value.length <= MAX_ID ? value : null;
}

/** The pair a request names, or `null`. */
function scopeOf(
  value: unknown,
): { readonly agentId: string; readonly conversationId: string } | null {
  const record = objectOf(value);

  if (record === null) return null;

  const agentId = idOf(record["agentId"]);
  const conversationId = idOf(record["conversationId"]);

  return agentId === null || conversationId === null ? null : { agentId, conversationId };
}

/** The generation a request stamps, or `null`. */
function generationOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** One refused request, in the page's own failure shape. */
function refusal<T>(message: string): EmbeddingRead<T> {
  return { ok: false, error: { code: "invalid-request", message } };
}

/** One refusal for a pair or connection this child no longer serves. */
function stale<T>(): EmbeddingRead<T> {
  return { ok: false, error: { code: "invalid-scope", message: "another session is shown" } };
}

/** One shared failure, projected onto the page's shape (the reason is its code). */
function failureOf<T>(error: EmbeddingFailure): EmbeddingRead<T> {
  return { ok: false, error: { code: error.reason, message: error.message } };
}

/**
 * Relay one shared answer.
 *
 * Every successful value is already the page's shape, so it is passed through
 * instead of being rebuilt; a read-back handed back by the shared action stays
 * exactly the state it read.
 */
function relayed<T>(answer: EmbeddingResult<T>): EmbeddingRead<T> {
  return answer.ok ? { ok: true, value: answer.value } : failureOf(answer.error);
}

/**
 * Project one calibration pass.
 *
 * This is the one shape where the shared decoder and the page disagree about a
 * name: the decoder names each measurement after what it measured, the page
 * names it after the row it draws. Nothing is defaulted; a member the engine did
 * not report stays `null`.
 *
 * @param calibration the measured pass, or `null` when the engine measured none
 * @returns the page's view, or `null`
 */
export function calibrationViewOf(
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

/** One selector, read field by field; the shared action owns the strict rule. */
function targetOf(record: Record<string, unknown>): EmbeddingProfileTargetView {
  const target: { index?: number; spaceId?: string } = {};
  const index = record["index"];
  const spaceId = record["spaceId"];

  if (typeof index === "number") target.index = index;
  if (typeof spaceId === "string" && spaceId !== "") target.spaceId = spaceId;

  return target;
}

/** Project one reset reading onto the page's spelling. */
function resetReadingOf(reading: {
  readonly matched: readonly { readonly spaceId: string; readonly model: string | null }[];
  readonly removedSpaces: number;
  readonly failedSpaces: number;
  readonly failedSpaceIds: readonly string[];
  readonly nothingDeleted: boolean;
  readonly remainingSpaces: number;
  readonly currentSpaceExists: boolean;
  readonly requiresRebuild: boolean;
  readonly requiresConfirmation: boolean;
  readonly preview: string | null;
}) {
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
 * The changed-target arm keeps both id sets: the engine deleted nothing there,
 * and the page has to be able to say so and offer a fresh preview.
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

  return {
    ok: false,
    kind: "failed",
    error: { code: answer.error.reason, message: answer.error.message },
  };
}

/** One reset request, as the shared action takes it; absent fields stay absent. */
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

/** The delete scopes the shared action accepts, as a runtime list. */
const DELETE_SCOPES: readonly EmbeddingProfileDeleteScope[] = ["current", "all", "model"];

/** What a runner needs from the child's lifetime. */
export interface EmbeddingSettingsRunnerDeps {
  /** The child's command port, forwarded from the settings host. */
  readonly send: EmbeddingCommandPort["send"];
  /** The connection generation this child serves. */
  readonly generation: () => number;
  /** The pair this document is bound to, or `null` before one is confirmed. */
  readonly scope: () => { readonly agentId: string; readonly conversationId: string } | null;
}

/** The shared actions one agent's verbs need: the nine settings verbs and the reset. */
export type EmbeddingSharedActions = EmbeddingSettingsActions & EmbeddingSpaceResetActions;

/** What one action run needs: the per-agent verbs plus the child's identity facts. */
export interface EmbeddingActionDeps {
  /** The shared actions for one agent. */
  readonly actionsFor: (agentId: string) => EmbeddingSharedActions;
  /** The connection generation this child serves. */
  readonly generation: () => number;
  /** The pair this document is bound to, or `null` before one is confirmed. */
  readonly scope: () => { readonly agentId: string; readonly conversationId: string } | null;
}

/**
 * Build the child's vector-index runner.
 *
 * The shared factory checks every scope against the channel's own agent, so a
 * fixed port cannot serve two agents. One instance per agent keeps that check
 * meaningful without sending a request on another agent's socket.
 *
 * @param deps the engine port plus the child's identity facts
 * @returns a function that answers one vector-index action, or `undefined` when
 *   the action belongs to another arm of the host's switch
 */
export function createEmbeddingSettingsRunner(
  deps: EmbeddingSettingsRunnerDeps,
): (action: string, params: unknown) => Promise<unknown | undefined> {
  const byAgent = new Map<string, EmbeddingSharedActions>();

  /** The shared actions for one agent, built on first use. */
  const actionsFor = (agentId: string): EmbeddingSharedActions => {
    const existing = byAgent.get(agentId);

    if (existing !== undefined) return existing;

    const actions = {
      ...createEmbeddingSettingsActions({ agentId, send: deps.send }),
      ...createEmbeddingSpaceResetActions({ agentId, send: deps.send }),
    };

    byAgent.set(agentId, actions);

    return actions;
  };

  return (action, params) =>
    runEmbeddingSettingsAction(
      { actionsFor, generation: deps.generation, scope: deps.scope },
      action,
      params,
    );
}

/**
 * Run one vector-index action, or report that this module does not own it.
 *
 * @param deps the shared verbs and the child's identity facts
 * @param action the validated action name
 * @param params the action's unread parameters
 * @returns the page value, or `undefined` when the action belongs to another arm
 */
export async function runEmbeddingSettingsAction(
  deps: EmbeddingActionDeps,
  action: string,
  params: unknown,
): Promise<unknown | undefined> {
  if (!isEmbeddingSettingsActionName(action)) return undefined;

  const record = objectOf(params);

  if (record === null) return refusal("the vector-index settings request is malformed");

  const scope = scopeOf(record["scope"]);
  const generation = generationOf(record["generation"]);

  if (scope === null || generation === null) {
    return refusal("a session pair and generation are required");
  }

  const current = deps.scope();

  // The page received its pair from the host, but the wire is text: a document
  // could stamp another pair or an older connection. Both are refused before a
  // command leaves, so a stale click cannot read or write this engine.
  if (
    current === null ||
    current.agentId !== scope.agentId ||
    current.conversationId !== scope.conversationId ||
    generation !== deps.generation()
  ) {
    return stale();
  }

  const actions = deps.actionsFor(scope.agentId);

  switch (action) {
    case "embeddingReadConfig":
      return relayed<EmbeddingConfigReadingView>(await actions.readConfig(scope));

    case "embeddingWriteConfig": {
      const key = idOf(record["key"]);
      const value = record["value"];

      if (key === null) return refusal("a config key is required");
      if (typeof value !== "number" && typeof value !== "string") {
        return refusal("a config value must be a number or a string");
      }
      if (typeof value === "number" && !Number.isFinite(value)) {
        return refusal("a config value must be finite");
      }

      return relayed<EmbeddingConfigWriteReadingView>(
        await actions.writeConfig(scope, { key, value }),
      );
    }

    case "embeddingReadDevice":
      return relayed<EmbeddingDeviceView | null>(await actions.readDevice(scope));

    case "embeddingTestDevice": {
      const answer = await actions.testDevice(scope);

      return answer.ok
        ? {
            ok: true,
            value: { calibration: calibrationViewOf(answer.value.calibration) },
          }
        : failureOf<EmbeddingTestReadingView>(answer.error);
    }

    case "embeddingConnect": {
      const patch = record["patch"];

      if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
        return refusal("a settings patch is required");
      }

      // Every patch field is read again by the shared action, which is the
      // module that turns a page's optional fields into a wire body: a field
      // this reader cannot type is refused there rather than defaulted here.
      return relayed<EmbeddingConnectReadingView>(
        await actions.connect(scope, patch as unknown as EmbeddingConnectPatch),
      );
    }

    case "embeddingListProfiles":
      return relayed<readonly EmbeddingProfileView[]>(await actions.listProfiles(scope));

    case "embeddingSelectProfile":
      return relayed<EmbeddingSelectReadingView>(
        await actions.selectProfile(scope, targetOf(record)),
      );

    case "embeddingDeleteProfile": {
      const deleteScope = record["deleteScope"];
      const confirm = record["confirm"];

      if (
        deleteScope !== undefined &&
        !(DELETE_SCOPES as readonly unknown[]).includes(deleteScope)
      ) {
        return refusal("a delete scope is current, all or model");
      }
      if (confirm !== undefined && typeof confirm !== "boolean") {
        return refusal("the confirmation flag takes a boolean");
      }

      const request: { -readonly [K in keyof EmbeddingDeleteRequest]: EmbeddingDeleteRequest[K] } =
        targetOf(record);

      if (deleteScope !== undefined) {
        request.scope = deleteScope as EmbeddingProfileDeleteScope;
      }
      if (typeof confirm === "boolean") request.confirm = confirm;

      return relayed<EmbeddingDeleteReadingView>(await actions.deleteProfile(scope, request));
    }

    case "embeddingResetSpace": {
      const target = record["target"];

      if (typeof target !== "string") {
        return refusal("a reset target is current, model or all");
      }

      const model = record["model"];
      const confirm = record["confirm"];
      const expectedSpaces = record["expectedSpaces"];

      if (model !== undefined && typeof model !== "string") {
        return refusal("a model id is required");
      }

      if (confirm !== undefined && typeof confirm !== "boolean") {
        return refusal("the confirmation flag takes a boolean");
      }

      let ids: readonly string[] | undefined;

      if (expectedSpaces !== undefined) {
        if (!Array.isArray(expectedSpaces)) {
          return refusal("the expected spaces are a list of space ids");
        }

        if (!expectedSpaces.every((entry) => typeof entry === "string")) {
          return refusal("every expected space id is a string");
        }

        ids = expectedSpaces as readonly string[];
      }

      // The ids travel as the page captured them: this reader types the payload
      // and the shared action re-validates it, but neither rebuilds the set.
      return resetAnswerOf(
        await actions.resetSpace(
          scope,
          resetRequestOf({
            target: target as EmbeddingResetRequestView["target"],
            ...(model === undefined ? {} : { model }),
            ...(confirm === undefined ? {} : { confirm }),
            ...(ids === undefined ? {} : { expectedSpaces: ids }),
          }),
        ),
      );
    }

    case "embeddingPinProfile": {
      const pinned = record["pinned"];

      if (typeof pinned !== "boolean") return refusal("the pin state takes a boolean");

      const target = targetOf(record);

      if (target.index === undefined && target.spaceId === undefined) {
        return refusal("a profile row number or space id is required");
      }

      return relayed<readonly EmbeddingProfileView[]>(
        await actions.pinProfile(scope, { ...target, pinned }),
      );
    }
  }
}
