/**
 * The renderer half of the settings action seam.
 *
 * Why this is a thin adapter
 *   The projections, credential scrubbing and scope checks already live in the
 *   shared actions behind the main process. The renderer's only job is to carry
 *   one narrow verb across the bridge and to turn a transport rejection into the
 *   result shape the page documents. A cache here would be a second copy of an
 *   engine fact, and the first answer to go stale would be the one on screen.
 *
 * Why no verb names a capability
 *   The page may name "readProviders" or "writeCwd"; it may not name a wire
 *   capability. Keeping the closed action names in the shared bridge module
 *   means the renderer cannot address the engine directly, and the main process
 *   has exactly one table to validate.
 */

import type {
  AgentCreateReply,
  AgentCreateRequest,
  AgentModelReading,
  AgentModelWriteRequest,
  AllowAllNoticeState,
  EmbeddingConfigReadingView,
  EmbeddingConfigWriteReadingView,
  EmbeddingConnectReadingView,
  EmbeddingDeleteReadingView,
  EmbeddingDeviceView,
  EmbeddingProfileView,
  EmbeddingRead,
  EmbeddingResetConfirmRequestView,
  EmbeddingResetRead,
  EmbeddingResetReadingView,
  EmbeddingResetRequestView,
  EmbeddingSelectReadingView,
  EmbeddingTestReadingView,
  HiddenListResult,
  HiddenReadResult,
  HiddenRecordsActions,
  ProviderConnectRequest,
  RecallAck,
  RecallActions,
  RecallReadResult,
  RecallScope,
  SessionCwdWriteRequest,
  SessionModeWriteRequest,
  SessionReading,
  SessionReadRequest,
  SessionToolsetWriteRequest,
  SettingsMainActions,
  SettingsPageActions,
  Settled,
} from "@haruyuki/ui";

import type { PassiveRecallPatch } from "@haruyuki/core";

import {
  SETTINGS_CHANNELS,
  type SettingsActionName,
  type SettingsContext,
  type SettingsScope,
} from "../shared/bridge.js";
import type {
  PassiveRecallNowAnswer,
  PassiveRecallReadAnswer,
  PassiveRecallWriteAnswer,
} from "../shared/channels/settings.js";

/** The bridge slice these actions use. */
export interface SettingsActionsBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
  /**
   * The claim this surface presents, when it holds one.
   *
   * A pane-hosted settings page and a conversation pane carry different records:
   * each one names the pair its own mount verified. The value is read when a
   * request is composed, so a caller may expose it through a getter and a claim
   * that arrives after the first render is still presented.
   */
  readonly scopeClaim?: { readonly token: string; readonly agentId: string } | undefined;
}

type CompactionSettingsActionName = Extract<
  SettingsActionName,
  "readCompactionSettings" | "writeCompactionSettings"
>;

/** The failure a rejected vector-index transport produces. */
function embeddingFailure<T>(detail: string): T {
  return { ok: false, error: { code: "transport", message: detail } } as T;
}

/** The failure a rejected reset transport produces, in the reset's own arms. */
function embeddingResetFailure<T>(detail: string): T {
  return { ok: false, kind: "failed", error: { code: "transport", message: detail } } as T;
}

/** The failure a rejected passive-recall transport produces. */
function passiveRecallFailure<T>(detail: string): T {
  return { ok: false, error: { code: "transport", message: detail } } as T;
}

/**
 * Carry one vector-index verb.
 *
 * A transport rejection becomes the page's own failure arm, with the same `code`
 * the main process would have used for a refusal it classified itself.
 */
function embeddingCall<T>(
  bridge: SettingsActionsBridge | undefined,
  action: SettingsActionName,
  body: unknown,
): Promise<EmbeddingRead<T>> {
  return fallibleCall<EmbeddingRead<T>>(bridge, action, body, embeddingFailure);
}

/** The window's modal, or a decline when there is no window to raise one in. */
function windowConfirm(message: string): boolean {
  if (typeof window === "undefined") return false;

  try {
    return window.confirm(message);
  } catch {
    return false;
  }
}

/** Which target a reset names, in the confirmation's words. */
function resetTargetWords(request: EmbeddingResetConfirmRequestView): string {
  switch (request.target) {
    case "current":
      return "the space the current settings address";
    case "model":
      return `every space that recorded ${request.model ?? "an unnamed model"}`;
    case "all":
      return "every space stored for this agent";
  }
}

/**
 * The question the window's modal asks before a destructive reset.
 *
 * The matched set travels from the page as it was drawn, so the question names
 * the same spaces the table showed; this adapter only formats it and never
 * decides which spaces are in it.
 *
 * @param scope the pair the reset belongs to
 * @param request what the page confirmed
 * @returns the modal's message
 */
export function resetConfirmMessage(
  scope: { readonly agentId: string },
  request: EmbeddingResetConfirmRequestView,
): string {
  const ids = request.matched.map((fact) => fact.spaceId);
  const listed = ids.length === 0 ? "no stored space" : ids.join(", ");

  return [
    `Delete ${String(ids.length)} stored vector space${ids.length === 1 ? "" : "s"} for ${scope.agentId}?`,
    `Target: ${resetTargetWords(request)}.`,
    `The engine matched: ${listed}.`,
    "The engine refuses the whole call if that set changed since the preview, and deletes nothing in that case.",
  ].join("\n\n");
}

/** One settled transport failure, in the page's own shape. */
function transportFailure<T>(phase: "read" | "save", error: unknown): Settled<T> {
  return {
    ok: false,
    failure: {
      phase,
      detail: error instanceof Error ? error.message : String(error),
    },
  };
}

/**
 * Invoke one settings verb over the bridge.
 *
 * The claim this surface holds travels beside the action when it has one, which
 * is the same rule every settings request follows: the main process verifies the
 * claim and refuses one that no longer resolves to the pair it serves. A notice
 * request addressed to another agent presents no claim, because that verb's own
 * check answers for the agent it names.
 *
 * @param bridge the preload surface, or `undefined` when it did not load
 * @param action the closed verb name
 * @param body the verb's payload
 * @returns the main process's answer, unread
 */
export async function invokeSettingsAction<T>(
  bridge: SettingsActionsBridge | undefined,
  action: SettingsActionName,
  body?: unknown,
): Promise<T> {
  if (bridge === undefined) {
    throw new Error("the shell bridge is unavailable");
  }

  const claim = bridge.scopeClaim;
  const notice = action === "readAllowAllNotice" || action === "dismissAllowAllNotice";
  const noticeAgent =
    typeof body === "object" && body !== null && "agentId" in body ? body.agentId : undefined;
  return (await bridge.invoke(SETTINGS_CHANNELS.invoke, {
    action,
    ...(body === undefined ? {} : { request: body }),
    ...(claim === undefined || (notice && noticeAgent !== claim.agentId)
      ? {}
      : { claim: claim.token }),
  })) as T;
}

/** Invoke one settings verb. */
async function request<T>(
  bridge: SettingsActionsBridge | undefined,
  action: SettingsActionName,
  body?: unknown,
): Promise<T> {
  return invokeSettingsAction<T>(bridge, action, body);
}

/** Wrap one settled verb so a rejected promise becomes the documented failure. */
async function settledCall<T>(
  bridge: SettingsActionsBridge | undefined,
  action: SettingsActionName,
  body: unknown,
  phase: "read" | "save",
): Promise<Settled<T>> {
  try {
    return await request<Settled<T>>(bridge, action, body);
  } catch (error: unknown) {
    return transportFailure(phase, error);
  }
}

/** Wrap one recall/hidden verb so a rejection becomes its own failure arm. */
async function fallibleCall<T>(
  bridge: SettingsActionsBridge | undefined,
  action: SettingsActionName,
  body: unknown,
  fallback: (detail: string) => T,
): Promise<T> {
  try {
    return await request<T>(bridge, action, body);
  } catch (error: unknown) {
    return fallback(error instanceof Error ? error.message : String(error));
  }
}

/**
 * The lifecycle verbs, with the build option this host's own route carries.
 *
 * The page's `RecallActions.build` names the option the settings page offers.
 * This host's build route is the settings channel's `recallBuild` verb, which
 * also carries the engine's detach opt-in, so the pane's own command section can
 * ask for it. A host whose route cannot carry the option does not state this
 * type, and therefore never offers the flag.
 */
export type DesktopRecallActions = Omit<RecallActions, "build"> & {
  readonly build: (
    scope: RecallScope,
    options: { readonly full: boolean; readonly keepAfterExit?: boolean },
    generation: number,
  ) => Promise<RecallAck>;
};

/** What the host needs on top of the page's action set. */
export interface DesktopSettingsActions {
  readonly main: SettingsMainActions;
  readonly recall: DesktopRecallActions;
  readonly hidden: HiddenRecordsActions;
  /**
   * The agent-secrets verbs, when the engine capability is reachable.
   *
   * Typed through the page's own action contract so the page, this adapter and
   * the main process cannot drift: a field renamed there breaks this file.
   */
  readonly secrets?: NonNullable<SettingsPageActions["secrets"]>;
  /** The device-wide experiment verbs, typed the same way. */
  readonly experiments?: NonNullable<SettingsPageActions["experiments"]>;
  /**
   * The compaction verbs, delivered by the main process over the same channel.
   *
   * Typed through the page's own group so this adapter, the preload bridge and
   * the main process cannot drift: a failure code or a value field renamed
   * there breaks this file.
   */
  readonly compaction?: NonNullable<SettingsPageActions["compaction"]>;
  /**
   * The vector-index settings verbs, carried over the same channel.
   *
   * Typed through the page's own group so this adapter, the preload bridge and the
   * main process cannot drift. Each verb stamps the pair and the generation the
   * page was given; the main process refuses one it did not issue.
   */
  readonly embedding: NonNullable<SettingsPageActions["embedding"]>;
  /**
   * The passive-recall verbs: `/recall status`, `on`, `off`, `config` and `now`.
   *
   * They answer the lexical settings question -- the ten scalar knobs a turn
   * consults -- and never the vector index's switch. `read`/`write` report the
   * index's `weight` and `depth` beside those values because the terminal's
   * `/recall config` prints them; this adapter neither writes them nor claims to.
   */
  readonly passiveRecall: {
    readonly read: (scope: RecallScope, generation: number) => Promise<PassiveRecallReadAnswer>;
    readonly write: (
      scope: RecallScope,
      patch: PassiveRecallPatch,
      generation: number,
    ) => Promise<PassiveRecallWriteAnswer>;
    readonly now: (
      scope: RecallScope,
      query: string,
      generation: number,
    ) => Promise<PassiveRecallNowAnswer>;
  };
}

/**
 * Build the page's verbs over one bridge.
 *
 * @param bridge the preload surface, or `undefined` when it did not load
 * @param onBound called after an explicit agent bind succeeds, with the pair the
 *   ordinary Composer must use
 * @param onBindFailure called when the explicit bind cannot produce a pair, so
 *   the host can show the reason instead of leaving the button silent
 * @returns the three action groups
 */
export function createDesktopSettingsActions(
  bridge: SettingsActionsBridge | undefined,
  onBound: (pair: SettingsScope) => void,
  onBindFailure: (detail: string) => void = () => undefined,
): DesktopSettingsActions {
  const bind = async (agentId: string): Promise<void> => {
    try {
      const result = await request<
        | { readonly ok: true; readonly pair: SettingsScope }
        | { readonly ok: false; readonly detail: string }
      >(bridge, "bindAgent", { agentId });

      if (result.ok) {
        onBound(result.pair);
      } else {
        onBindFailure(result.detail);
      }
    } catch (error: unknown) {
      onBindFailure(error instanceof Error ? error.message : String(error));
    }
  };

  const main: SettingsMainActions = {
    readProviders: () => settledCall(bridge, "readProviders", undefined, "read"),
    connectProvider: (requestBody: ProviderConnectRequest) =>
      settledCall(bridge, "connectProvider", requestBody, "save"),
    disconnectProvider: (requestBody: { readonly providerId: string }) =>
      settledCall(bridge, "disconnectProvider", requestBody, "save"),
    readModels: () => settledCall(bridge, "readModels", undefined, "read"),
    readAgents: () => settledCall(bridge, "readAgents", undefined, "read"),
    createAgent: (requestBody: AgentCreateRequest) =>
      settledCall<AgentCreateReply>(bridge, "createAgent", requestBody, "save"),
    writeAgentModel: (requestBody: AgentModelWriteRequest) =>
      settledCall<AgentModelReading>(bridge, "writeAgentModel", requestBody, "save"),
    readAllowAllNotice: (requestBody: { readonly agentId: string }) =>
      settledCall<AllowAllNoticeState>(bridge, "readAllowAllNotice", requestBody, "read"),
    dismissAllowAllNotice: (requestBody: { readonly agentId: string }) =>
      settledCall<AllowAllNoticeState>(bridge, "dismissAllowAllNotice", requestBody, "save"),
    readSession: (requestBody: SessionReadRequest) =>
      settledCall<SessionReading>(bridge, "readSession", requestBody, "read"),
    writeCwd: (requestBody: SessionCwdWriteRequest) =>
      settledCall<SessionReading>(bridge, "writeCwd", requestBody, "save"),
    writeToolset: (requestBody: SessionToolsetWriteRequest) =>
      settledCall<SessionReading>(bridge, "writeToolset", requestBody, "save"),
    writePermissionMode: (requestBody: SessionModeWriteRequest) =>
      settledCall<SessionReading>(bridge, "writePermissionMode", requestBody, "save"),
    openComposer: (requestBody) => {
      void bind(requestBody.agentId);
    },
  };

  const recall: DesktopRecallActions = {
    read: (scope: RecallScope, generation: number) =>
      fallibleCall<RecallReadResult>(bridge, "recallRead", { scope, generation }, (detail) => ({
        ok: false,
        error: { code: "transport", message: detail },
      })),
    setEnabled: (scope: RecallScope, enabled: boolean, generation: number) =>
      fallibleCall<RecallAck>(
        bridge,
        "recallSetEnabled",
        { scope, enabled, generation },
        (detail) => ({
          ok: false,
          error: { code: "transport", message: detail },
        }),
      ),
    build: (scope: RecallScope, options, generation) =>
      fallibleCall<RecallAck>(
        bridge,
        "recallBuild",
        {
          scope,
          full: options.full,
          // The opt-in travels only when the caller asked for it. An explicit
          // `false` would restate the engine's default, so the key is omitted.
          ...(options.keepAfterExit === true ? { keepAfterExit: true } : {}),
          generation,
        },
        (detail) => ({
          ok: false,
          error: { code: "transport", message: detail },
        }),
      ),
    cancel: (scope: RecallScope, generation: number) =>
      fallibleCall<RecallAck>(bridge, "recallCancel", { scope, generation }, (detail) => ({
        ok: false,
        error: { code: "transport", message: detail },
      })),
  };

  const hidden: HiddenRecordsActions = {
    list: (agentId: string, generation: number) =>
      fallibleCall<HiddenListResult>(bridge, "hiddenList", { agentId, generation }, (detail) => ({
        ok: false,
        error: { code: "transport", message: detail },
      })),
    read: (agentId: string, conversationId: string, generation: number) =>
      fallibleCall<HiddenReadResult>(
        bridge,
        "hiddenRead",
        { agentId, conversationId, generation },
        (detail) => ({ ok: false, error: { code: "transport", message: detail } }),
      ),
  };

  // The agent-secrets list and the device-wide switchboard. Values typed into
  // the secret form travel inside the apply batch and nowhere else; both groups
  // are optional on the page contract, so a host that cannot reach the
  // capabilities simply omits them and the routes are not drawn.
  const secrets: NonNullable<SettingsPageActions["secrets"]> = {
    readSecrets: (agentId) => settledCall(bridge, "readSecretNames", { agentId }, "read"),
    applySecrets: (batch) => settledCall(bridge, "applySecrets", batch, "save"),
  };

  const experiments: NonNullable<SettingsPageActions["experiments"]> = {
    readExperiments: () => settledCall(bridge, "readExperiments", undefined, "read"),
    setExperiment: (requestBody) => settledCall(bridge, "setExperiment", requestBody, "save"),
  };

  // The compaction verbs. The main process owns the engine protocol and the
  // confirmation; this half only carries the page's request and folds a rejected
  // transport into the page's own failure shape, with a code the page can draw.
  const compaction: NonNullable<SettingsPageActions["compaction"]> = {
    readCompactionSettings: (requestBody) =>
      compactionRead(bridge, "readCompactionSettings", requestBody),
    writeCompactionSettings: (requestBody) =>
      compactionWrite(bridge, "writeCompactionSettings", requestBody),
  };

  // The vector-index group. The main process owns the engine protocol and the
  // read-back; this half only carries the verb and the scope the page draws.
  const embedding: NonNullable<SettingsPageActions["embedding"]> = {
    readConfig: (scope, generation) =>
      embeddingCall<EmbeddingConfigReadingView>(bridge, "embeddingReadConfig", {
        scope,
        generation,
      }),
    writeConfig: (scope, request, generation) =>
      embeddingCall<EmbeddingConfigWriteReadingView>(bridge, "embeddingWriteConfig", {
        scope,
        generation,
        ...request,
      }),
    readDevice: (scope, generation) =>
      embeddingCall<EmbeddingDeviceView | null>(bridge, "embeddingReadDevice", {
        scope,
        generation,
      }),
    testDevice: (scope, generation) =>
      embeddingCall<EmbeddingTestReadingView>(bridge, "embeddingTestDevice", {
        scope,
        generation,
      }),
    connect: (scope, patch, generation) =>
      embeddingCall<EmbeddingConnectReadingView>(bridge, "embeddingConnect", {
        scope,
        generation,
        patch,
      }),
    listProfiles: (scope, generation) =>
      embeddingCall<readonly EmbeddingProfileView[]>(bridge, "embeddingListProfiles", {
        scope,
        generation,
      }),
    selectProfile: (scope, target, generation) =>
      embeddingCall<EmbeddingSelectReadingView>(bridge, "embeddingSelectProfile", {
        scope,
        generation,
        ...target,
      }),
    deleteProfile: (scope, request, generation) =>
      embeddingCall<EmbeddingDeleteReadingView>(bridge, "embeddingDeleteProfile", {
        scope,
        generation,
        ...(request.scope === undefined ? {} : { deleteScope: request.scope }),
        ...(request.index === undefined ? {} : { index: request.index }),
        ...(request.spaceId === undefined ? {} : { spaceId: request.spaceId }),
        ...(request.confirm === undefined ? {} : { confirm: request.confirm }),
      }),
    pinProfile: (scope, request, generation) =>
      embeddingCall<readonly EmbeddingProfileView[]>(bridge, "embeddingPinProfile", {
        scope,
        generation,
        ...request,
      }),
    resetSpace: (scope, request, generation) =>
      fallibleCall<EmbeddingResetRead>(
        bridge,
        "embeddingResetSpace",
        {
          scope,
          generation,
          target: request.target,
          ...(request.model === undefined ? {} : { model: request.model }),
          ...(request.confirm === undefined ? {} : { confirm: request.confirm }),
          // The confirmed set travels exactly as the page captured it. Rebuilding
          // it here would be a second answer to which spaces the reader accepted.
          ...(request.expectedSpaces === undefined
            ? {}
            : { expectedSpaces: [...request.expectedSpaces] }),
        },
        embeddingResetFailure,
      ),
    confirmResetSpace: (scope, request) => {
      try {
        return Promise.resolve(windowConfirm(resetConfirmMessage(scope, request)));
      } catch {
        return Promise.resolve(false);
      }
    },
  };

  // The passive-recall verbs. The main process owns the engine call and the
  // readback; this half only carries the verb and the pair the page was given.
  const passiveRecall = {
    read: (scope: RecallScope, generation: number) =>
      fallibleCall<PassiveRecallReadAnswer>(
        bridge,
        "passiveRecallRead",
        { scope, generation },
        passiveRecallFailure,
      ),
    write: (scope: RecallScope, patch: PassiveRecallPatch, generation: number) =>
      fallibleCall<PassiveRecallWriteAnswer>(
        bridge,
        "passiveRecallWrite",
        { scope, generation, patch },
        passiveRecallFailure,
      ),
    now: (scope: RecallScope, query: string, generation: number) =>
      fallibleCall<PassiveRecallNowAnswer>(
        bridge,
        "passiveRecallNow",
        { scope, generation, query },
        passiveRecallFailure,
      ),
  };

  return { main, recall, hidden, secrets, experiments, compaction, embedding, passiveRecall };
}

/** The answer of the page's compaction read. */
type CompactionReadAnswer = Awaited<
  ReturnType<NonNullable<SettingsPageActions["compaction"]>["readCompactionSettings"]>
>;

/** The answer of the page's compaction write. */
type CompactionWriteAnswer = Awaited<
  ReturnType<NonNullable<SettingsPageActions["compaction"]>["writeCompactionSettings"]>
>;

/** @param error a rejected transport @returns its message, for a fixed failure */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Carry one compaction read, or fold the transport rejection into its failure.
 *
 * @param bridge the preload surface, or `undefined` when it did not load
 * @param action the action name
 * @param body the page's request
 * @returns the page's settled answer
 */
async function compactionRead(
  bridge: SettingsActionsBridge | undefined,
  action: CompactionSettingsActionName,
  body: unknown,
): Promise<CompactionReadAnswer> {
  try {
    return await request<CompactionReadAnswer>(bridge, action, body);
  } catch (error: unknown) {
    return {
      ok: false,
      failure: { phase: "read", code: "UNKNOWN", detail: messageOf(error) },
    };
  }
}

/**
 * Carry one compaction write, or fold the transport rejection into its failure.
 *
 * @param bridge the preload surface, or `undefined` when it did not load
 * @param action the action name
 * @param body the page's request
 * @returns the page's settled answer
 */
async function compactionWrite(
  bridge: SettingsActionsBridge | undefined,
  action: CompactionSettingsActionName,
  body: unknown,
): Promise<CompactionWriteAnswer> {
  try {
    return await request<CompactionWriteAnswer>(bridge, action, body);
  } catch (error: unknown) {
    return {
      ok: false,
      failure: { phase: "save", code: "UNKNOWN", detail: messageOf(error) },
    };
  }
}

/** Read the scope and generation the page must stamp. */
export async function readSettingsContext(
  bridge: SettingsActionsBridge | undefined,
): Promise<SettingsContext> {
  if (bridge === undefined) return { scope: null, generation: 0 };

  try {
    return await request<SettingsContext>(bridge, "context");
  } catch {
    return { scope: null, generation: 0 };
  }
}

/**
 * Subscribe to connection-generation changes.
 *
 * @returns the unsubscribe function; a bridge that is absent returns a no-op
 */
export function subscribeSettingsGeneration(
  bridge: SettingsActionsBridge | undefined,
  listener: (generation: number) => void,
): () => void {
  if (bridge === undefined) return () => undefined;

  try {
    return bridge.on(SETTINGS_CHANNELS.changed, (payload) => {
      if (typeof payload === "number" && Number.isSafeInteger(payload) && payload >= 0) {
        listener(payload);
      }
    });
  } catch {
    return () => undefined;
  }
}
