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
  AllowAllNoticeState,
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
  Settled,
} from "@haruyuki/ui";

import {
  SETTINGS_CHANNELS,
  type SettingsActionName,
  type SettingsContext,
  type SettingsScope,
} from "../shared/bridge.js";

/** The bridge slice these actions use. */
export interface SettingsActionsBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
  readonly scopeClaim?: { readonly token: string; readonly agentId: string };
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

/** Invoke one settings verb. */
async function request<T>(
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

/** What the host needs on top of the page's action set. */
export interface DesktopSettingsActions {
  readonly main: SettingsMainActions;
  readonly recall: RecallActions;
  readonly hidden: HiddenRecordsActions;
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

  const recall: RecallActions = {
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
    build: (scope: RecallScope, options: { readonly full: boolean }, generation: number) =>
      fallibleCall<RecallAck>(
        bridge,
        "recallBuild",
        { scope, full: options.full, generation },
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

  return { main, recall, hidden };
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
