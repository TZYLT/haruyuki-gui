/**
 * The settings page's engine actions, hosted in the core child.
 *
 * The same host answers one action the settings page never asks: the context
 * page's usage read. The child is the process that owns the engine's session
 * store, and that store holds the usage aggregate's per-agent state, so the read
 * has to be answered here rather than from a page or from the extension host.
 * The request rides the same text family for the same reason it exists: one
 * correlated request in, one answer frame out, no second wire.
 *
 * Why they run here rather than in the extension host
 *   A session reading is confirmed by a device-status **frame**, not by the
 *   command reply: the engine replays the status as a merger change after the
 *   request, and the shared session actions wait on that change stream. Only the
 *   core child sees the merger. Running the actions here also keeps the shared
 *   provider, recall and hidden-record factories on the side that already owns
 *   the engine command service, so no second command transport is invented.
 *
 * Why the wire is the panel's own narrow family
 *   The webview cannot call this module directly. It sends one action name and
 *   bounded JSON parameters to the extension host, which carries the text to
 *   this child through the existing session-request path. This module validates
 *   that text again, maps the shared action answers into the shapes the page
 *   draws, and answers through a control frame. No credential is logged and no
 *   value is echoed beyond the page's own view shapes.
 *
 * Why the generation is checked here
 *   A session write is scoped to a pair and tagged with the connection
 *   generation. The page received both from the host; this module refuses a
 *   request tagged with a different generation rather than confirming a write
 *   against a boundary the page is no longer drawing.
 */

import {
  agentModelWriteRequest,
  createHiddenTranscripts,
  createProviderSettingsActions,
  createRecallSettingsActions,
  createSessionSettings,
  LOCAL_PROVIDER_TARGET,
  mapMessageListPage,
  type AgentSummary,
  type CommandReply,
  type ModelSummary,
  type ProviderSummary,
  type SessionSettingsChanges,
  type SessionSettingsReading,
  type UsageAggregateContact,
} from "@haruyuki/core";
import { USAGE_CAPABILITY_UNAVAILABLE } from "../shared/usage-panel.js";
import { recallAck, recallFailure, recallRead } from "./settings-recall-evidence.js";
import { createAdvancedSettingsRunner } from "./settings-advanced-actions.js";
import {
  createEmbeddingSettingsRunner,
  EMBEDDING_SETTINGS_ACTION_NAMES,
} from "./settings-embedding-actions.js";
import {
  createMcpHooksSettingsRunner,
  MCP_HOOKS_SETTINGS_ACTION_NAMES,
} from "./settings-mcp-hooks-actions.js";
import type { CommandCall } from "@haruyuki/core";
import type {
  AgentCreateReply,
  AgentCreateRequest,
  AgentModelReading,
  AgentRow,
  AllowAllNoticeState,
  HiddenConversationRecord,
  HiddenConversationSummary,
  HiddenListResult,
  HiddenReadResult,
  ModelEntry,
  ProviderRow,
  SessionCwdWriteRequest,
  SessionReadRequest,
  SessionReading,
  SessionScope,
  SessionToolsetWriteRequest,
  Settled,
  SettingsFailure,
} from "@haruyuki/ui";

import { fileAgentCatalogWindow } from "./catalog-window.js";

/** The action names this host accepts; the same closed list the wire uses. */
export const CORE_SETTINGS_ACTIONS = [
  "readProviders",
  "connectProvider",
  "disconnectProvider",
  "readModels",
  "readAgents",
  "createAgent",
  "writeAgentModel",
  "readAllowAllNotice",
  "dismissAllowAllNotice",
  "readSession",
  "writeCwd",
  "writeToolset",
  "writePermissionMode",
  "recallRead",
  "recallSetEnabled",
  "recallBuild",
  "recallCancel",
  "hiddenList",
  "hiddenRead",
  "readUsage",
  "readSecretNames",
  "applySecrets",
  "readExperiments",
  "setExperiment",
  ...EMBEDDING_SETTINGS_ACTION_NAMES,
  ...MCP_HOOKS_SETTINGS_ACTION_NAMES,
] as const;

/** One action this host accepts. */
export type CoreSettingsAction = (typeof CORE_SETTINGS_ACTIONS)[number];

/** One answer posted back to the extension host. */
export type CoreSettingsReply =
  | { readonly kind: "settings.action.result"; readonly requestId: string; readonly value: unknown }
  | {
      readonly kind: "settings.action.failed";
      readonly requestId: string;
      readonly message: string;
    };

/** What the action host needs from its engine lifetime. */
export interface CoreSettingsOptions {
  /** Send one validated command to the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The same merger stream the session store receives. */
  readonly changes: SessionSettingsChanges;
  /** The connection generation the page is currently drawing. */
  readonly generation: () => number;
  /** The pair this document is bound to, or `null` before one is confirmed. */
  readonly scope: () => { readonly agentId: string; readonly conversationId: string } | null;
  /**
   * The usage aggregate's contact, when this build carries its command port.
   *
   * The state it holds is per agent and in three arms, so the answer a page gets
   * is the engine's own reading rather than a number this host computed. Absent
   * means the read is refused instead of answered with a zero.
   */
  readonly usage?: () => UsageAggregateContact | null;
  /** Post one answer to the extension host. */
  readonly reply: (message: CoreSettingsReply) => void;
}

/** The handle the child keeps for one engine lifetime. */
export interface CoreSettingsHost {
  /**
   * Take one session-request payload.
   *
   * @param raw the renderer's JSON text, unparsed
   * @returns whether this host owned it
   */
  handle(raw: string): boolean;
  /** Release the change subscription. Idempotent. */
  dispose(): void;
}

/** The fixed sentence a failed action shows; no caught text is echoed. */
const FAILED_SENTENCE = "The settings action failed.";

/** The fixed sentence for a request tagged with another generation. */
const STALE_SENTENCE = "The connection changed; reload the settings and try again.";

/** Longest id this host accepts, matching the session layer's own bound. */
const MAX_ID = 256;

/** Whether a value is a plain object. */
function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @returns a bounded non-empty string, or `null` */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" && value.length <= MAX_ID ? value : null;
}

/** @returns a failure in the page's settled shape */
function failed<T>(phase: SettingsFailure["phase"], detail: string | null): Settled<T> {
  return { ok: false, failure: { phase, detail } };
}

/** @returns the page's failure for a rejected promise */
function rejected<T>(): Settled<T> {
  return failed("save", FAILED_SENTENCE);
}

/** Map one provider row into the page's view. */
function providerRow(provider: ProviderSummary): ProviderRow {
  return {
    id: provider.id,
    displayName: provider.displayName,
    fields: provider.fields.map((field) => ({
      key: field.key,
      secret: field.secret,
      required: field.required,
    })),
    configured: provider.connected,
    // This host has no deep provider probe; "stored" is the only fact it holds.
    verification: "unchecked",
  };
}

/** Map the provider catalogue into rows. */
function providerRows(providers: readonly ProviderSummary[]): readonly ProviderRow[] {
  return providers.map(providerRow);
}

/** Map one model entry. */
function modelEntry(model: ModelSummary): ModelEntry {
  return {
    handle: model.handle,
    label: model.label,
    description: model.description === "" ? null : model.description,
    isDefault: model.isDefault,
  };
}

/** Map one agent row. */
function agentRow(agent: AgentSummary): AgentRow {
  // The model handle travels with the name: it is the only place a reader learns
  // which model an existing agent runs, and a provider connection does not
  // change it. `null` is carried as `null` rather than dropped, so "the engine
  // named no model" stays a reading and not an absent field.
  return {
    id: agent.id,
    name: agent.name === "" ? null : agent.name,
    model: agent.model,
  };
}

/** Map a session reading into the page's shape. */
function sessionReading(reading: SessionSettingsReading): SessionReading {
  return {
    scope: { agentId: reading.scope.agentId, conversationId: reading.scope.conversationId },
    generation: reading.generation,
    permissionMode: reading.permissionMode,
    permissionModeLock: reading.permissionModeLock,
    rules: reading.rules,
    cwd: reading.cwd,
    cwdRevision: reading.cwdRevision,
    toolsets: reading.toolsets,
    toolsetPreference: reading.toolsetPreference,
  };
}

/** Map one hidden conversation row. */
function hiddenSummary(row: {
  readonly id: string;
  readonly agentId: string;
  readonly title: string | null;
  readonly updatedAt: string | null;
  readonly contextMessageCount: number | null;
}): HiddenConversationSummary {
  return {
    id: row.id,
    agentId: row.agentId,
    title: row.title ?? "",
    updatedAt: row.updatedAt,
    messageCount: row.contextMessageCount,
  };
}

/**
 * Build the settings action host for one engine lifetime.
 *
 * @param options the command, change and reply seams
 * @returns the host and its disposal
 */
export function createCoreSettingsHost(options: CoreSettingsOptions): CoreSettingsHost {
  const provider = createProviderSettingsActions({
    send: async (request) => {
      const reply = await options.invoke({
        capability: request.capability,
        body: request.body as Record<string, unknown>,
        ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
      });

      if (reply.ok) {
        return {
          ok: true,
          data: reply.completion === "answered" ? reply.data : null,
          raw: reply,
        };
      }

      return {
        ok: false,
        error: {
          code: reply.code,
          detail: reply.detail ?? "",
          ...(reply.engineText === undefined ? {} : { engineText: reply.engineText }),
        },
      } as never;
    },
  });

  const send = async (request: {
    readonly capability: string;
    readonly body: unknown;
    readonly runtime?: { readonly agent_id: string | null; readonly conversation_id: string };
  }): Promise<
    | {
        readonly ok: true;
        readonly data: unknown;
        readonly raw: unknown;
      }
    | {
        readonly ok: false;
        readonly error: {
          readonly code: string;
          readonly detail: string;
          readonly engineText?: string;
        };
      }
  > => {
    const reply = await options.invoke({
      capability: request.capability,
      body: request.body as Record<string, unknown>,
      ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
    });

    if (reply.ok) {
      return {
        ok: true,
        data: reply.completion === "answered" ? reply.data : null,
        raw: reply,
      };
    }

    return {
      ok: false,
      error: {
        code: reply.code,
        detail: reply.detail ?? "",
        ...(reply.engineText === undefined ? {} : { engineText: reply.engineText }),
      },
    };
  };

  const session = createSessionSettings({
    send: send as never,
    changes: options.changes,
    // The child is rebuilt per engine lifetime, but the generation the page
    // stamped is still the fence: a read retry must not answer a request from
    // the connection the document replaced.
    generation: options.generation,
  });

  const recallByAgent = new Map<string, ReturnType<typeof createRecallSettingsActions>>();

  /**
   * The recall actions for one agent.
   *
   * The shared factory checks every scope against the channel's own agent, so a
   * fixed port cannot serve two agents. One instance per agent keeps that check
   * meaningful without sending a request on another agent's socket.
   *
   * @param agentId the agent the scope names
   * @returns its recall actions
   */
  function recallFor(agentId: string): ReturnType<typeof createRecallSettingsActions> {
    const existing = recallByAgent.get(agentId);

    if (existing !== undefined) return existing;

    const actions = createRecallSettingsActions({
      agentId,
      send: send as never,
    });

    recallByAgent.set(agentId, actions);

    return actions;
  }

  const hidden = createHiddenTranscripts({ send: send as never });

  // The vector-index group lives in its own module: nine verbs over the stored
  // settings behind the index. The shared factory already reads every write
  // back; this runner adds the pair and generation fence and the projection
  // onto the page's spelling.
  const runEmbedding = createEmbeddingSettingsRunner({
    send: send as never,
    generation: options.generation,
    scope: options.scope,
  });

  // The MCP server list and the hook layers live in their own module: five
  // verbs over the same command port, with the agent and generation fences and
  // the projection onto the page's settled shape.
  const runMcpHooks = createMcpHooksSettingsRunner({
    invoke: options.invoke,
    generation: options.generation,
    scope: options.scope,
  });

  // Secrets and experiments live in their own module: they have their own scope
  // rule and their own failure sentences. This host hands them the child's
  // engine port and identity facts, and keeps one call site.
  const runAdvanced = createAdvancedSettingsRunner({
    send: send as never,
    generation: options.generation,
    agentId: () => options.scope()?.agentId ?? null,
  });

  /** Agents whose allow-everything notice was dismissed in this process. */
  const dismissed = new Set<string>();

  /** Read one scope out of a page request. */
  function scopeOf(value: unknown): SessionScope | null {
    const record = objectOf(value);
    if (record === null) return null;

    const agentId = idOf(record["agentId"]);
    const conversationId = idOf(record["conversationId"]);

    return agentId === null || conversationId === null ? null : { agentId, conversationId };
  }

  /** Read the generation field of a session request. */
  function generationOf(value: unknown): number | null {
    const record = objectOf(value);
    const generation = record?.["generation"];

    return typeof generation === "number" && Number.isSafeInteger(generation) && generation >= 0
      ? generation
      : null;
  }

  /**
   * Read the pair a session request carries.
   *
   * Session requests nest it under `scope`; recall requests pass it directly.
   * This helper accepts the session shape only, so a caller cannot accidentally
   * read a pair out of a request that has none.
   */
  function sessionScopeOf(value: unknown): SessionScope | null {
    const record = objectOf(value);

    return record === null ? null : scopeOf(record["scope"]);
  }

  /** Refuse a session request that belongs to another connection generation. */
  function fresh(value: unknown): boolean {
    return generationOf(value) === options.generation();
  }

  /**
   * Whether a request's pair is the one this document is bound to.
   *
   * The page received its pair from the host, but the wire is text: a document
   * could send another agent's id. This check is the child's own, so a recall or
   * hidden-record action never runs against a pair the host is not drawing.
   *
   * @param scope the pair read from the request
   * @returns whether both ids match the host's confirmed binding
   */
  function owned(scope: SessionScope | null): scope is SessionScope {
    const current = options.scope();

    return (
      scope !== null &&
      current !== null &&
      scope.agentId === current.agentId &&
      scope.conversationId === current.conversationId
    );
  }

  /** Whether an agent id is the bound agent, for agent-wide (not pair) reads. */
  function ownsAgent(agentId: string | null): boolean {
    const current = options.scope();

    return agentId !== null && current !== null && agentId === current.agentId;
  }

  /**
   * The correlation ids a pushed reading travels under.
   *
   * A push answers no request, so it cannot reuse the id a page minted. The value
   * is fixed and the reader matches the state inside it, which keeps a recovered
   * reading arriving at every document drawing that agent.
   */
  const USAGE_PUSH_REQUEST_ID = "usage.state";

  /** One unsubscribe per agent whose reading is followed; see {@link watchUsage}. */
  const usageWatchers = new Map<string, () => void>();

  /**
   * Follow one agent's reading so a later answer reaches the page unasked.
   *
   * The subscription replays the held state on its first call, so a page that
   * mounted between two reads is answered immediately. Registered on the read
   * that named the agent: nothing is watched for one no page asked about.
   *
   * @param contact the store's contact
   * @param agentId the agent the page is drawing
   */
  function watchUsage(contact: UsageAggregateContact, agentId: string): void {
    if (usageWatchers.has(agentId)) return;

    try {
      const off = contact.subscribe(agentId, (state) => {
        try {
          options.reply({
            kind: "settings.action.result",
            requestId: USAGE_PUSH_REQUEST_ID,
            value: { ok: true, state },
          });
        } catch {
          // A closed pipe is the parent-loss path, which the lifecycle reports.
        }
      });

      usageWatchers.set(agentId, off);
    } catch {
      // A contact that cannot be subscribed still answers the read itself; the
      // page then lacks only the later pushes, not the reading.
    }
  }

  /**
   * Run one action and answer with the page's value.
   *
   * @param action the validated name
   * @param params the action's parameters
   * @returns the value, or a failed sentence
   */
  async function run(action: CoreSettingsAction, params: unknown): Promise<unknown> {
    const record = objectOf(params);

    try {
      // The advanced verbs answer `undefined` for every action they do not own.
      const advancedResult = await runAdvanced(action, params);
      if (advancedResult !== undefined) return advancedResult;

      // The vector-index verbs answer the same way: only their own nine names
      // reach the shared actions, and `undefined` falls through to the switch.
      const embeddingResult = await runEmbedding(action, params);
      if (embeddingResult !== undefined) return embeddingResult;

      // The MCP and hook verbs answer the same way: only their own five names
      // reach the shared actions, and `undefined` falls through to the switch.
      const mcpHooksResult = await runMcpHooks(action, params);
      if (mcpHooksResult !== undefined) return mcpHooksResult;

      switch (action) {
        case "readProviders": {
          const result = await provider.listConnected(LOCAL_PROVIDER_TARGET);
          return result.ok
            ? { ok: true, value: providerRows(result.value.providers) }
            : failed<readonly ProviderRow[]>("read", result.error.message);
        }

        case "connectProvider": {
          const providerId = record === null ? null : idOf(record["providerId"]);
          const fields = record === null ? null : objectOf(record["fields"]);
          if (providerId === null || fields === null) {
            return failed<readonly ProviderRow[]>(
              "save",
              "A provider and its fields are required.",
            );
          }

          const apiKey = typeof fields["apiKey"] === "string" ? fields["apiKey"] : "";
          const baseUrl = typeof fields["baseUrl"] === "string" ? fields["baseUrl"] : undefined;
          const result = await provider.connect({
            providerId,
            apiKey,
            ...(baseUrl === undefined ? {} : { baseUrl }),
          });

          return result.ok
            ? { ok: true, value: providerRows(result.value.providers) }
            : failed<readonly ProviderRow[]>("save", result.error.message);
        }

        case "disconnectProvider": {
          const providerId = record === null ? null : idOf(record["providerId"]);
          if (providerId === null) {
            return failed<readonly ProviderRow[]>("save", "A provider id is required.");
          }

          const result = await provider.disconnect({ providerId });
          return result.ok
            ? { ok: true, value: providerRows(result.value.providers) }
            : failed<readonly ProviderRow[]>("save", result.error.message);
        }

        case "readModels": {
          const fresh = await provider.listModels({ force: true });
          const result =
            !fresh.ok && fresh.error.clientCode === "REJECTED"
              ? await provider.listModels()
              : fresh;

          if (!result.ok) return failed<readonly ModelEntry[]>("read", result.error.message);

          await fileAgentCatalogWindow(provider, options.scope(), result.value.entries);

          return { ok: true, value: result.value.entries.map(modelEntry) };
        }

        case "readAgents": {
          const result = await provider.listAgents();
          return result.ok
            ? { ok: true, value: result.value.map(agentRow) }
            : failed<readonly AgentRow[]>("read", result.error.message);
        }

        case "createAgent": {
          const request = record as unknown as AgentCreateRequest | null;
          if (request === null || request.modelHandle === null) {
            return failed<AgentCreateReply>("save", "A model handle is required.");
          }

          const result = await provider.createAgentPreset({
            modelHandle: request.modelHandle,
            personality: request.personality,
          });

          return result.ok
            ? { ok: true, value: { agentId: result.value.agentId, name: result.value.name } }
            : failed<AgentCreateReply>("save", result.error.message);
        }

        case "writeAgentModel": {
          const agentId = record === null ? null : idOf(record["agentId"]);
          const modelHandle = record === null ? null : record["modelHandle"];

          if (agentId === null) return failed<AgentModelReading>("save", "An agent is required.");
          if (
            typeof modelHandle !== "string" ||
            modelHandle.trim() === "" ||
            modelHandle.length > MAX_ID
          ) {
            return failed<AgentModelReading>("save", "A model from the catalogue is required.");
          }

          // The engine's agent patch, sent through the command layer's builder:
          // both shells issue this one call, so the wire name and the body shape
          // stay in one place rather than being written down twice.
          const written = await options.invoke(agentModelWriteRequest({ agentId, modelHandle }));

          if (!written.ok) {
            return failed<AgentModelReading>(
              "save",
              written.engineText ?? written.detail ?? `The command was refused (${written.code}).`,
            );
          }

          // The applied value is a reading, not an echo: this is the same agent
          // read the page's list uses, so a row draws what the record now names.
          const reread = await provider.listAgents();

          if (!reread.ok) return failed<AgentModelReading>("effect", reread.error.message);

          const rereadRow = reread.value.find((agent) => agent.id === agentId);

          if (rereadRow === undefined) {
            return failed<AgentModelReading>("effect", "The engine no longer lists that agent.");
          }

          return {
            ok: true,
            value: { agentId, model: rereadRow.model === "" ? null : rereadRow.model },
          };
        }

        case "readAllowAllNotice": {
          const agentId = record === null ? null : idOf(record["agentId"]);
          if (agentId === null) return failed<AllowAllNoticeState>("read", "An agent is required.");

          return { ok: true, value: dismissed.has(agentId) ? "dismissed" : "open" };
        }

        case "dismissAllowAllNotice": {
          const agentId = record === null ? null : idOf(record["agentId"]);
          if (agentId === null) return failed<AllowAllNoticeState>("save", "An agent is required.");

          dismissed.add(agentId);
          return { ok: true, value: "dismissed" };
        }

        case "readSession": {
          if (!owned(sessionScopeOf(params))) {
            return failed<SessionReading>(
              "read",
              "This settings page is not bound to that session.",
            );
          }
          if (!fresh(params)) return failed<SessionReading>("read", STALE_SENTENCE);

          const result = await session.readSession(params as SessionReadRequest);
          return result.ok
            ? { ok: true, value: sessionReading(result.value) }
            : failed<SessionReading>(
                result.failure.phase,
                result.failure.detail ?? result.failure.code,
              );
        }

        case "writeCwd": {
          if (!owned(sessionScopeOf(params))) {
            return failed<SessionReading>(
              "save",
              "This settings page is not bound to that session.",
            );
          }
          if (!fresh(params)) return failed<SessionReading>("save", STALE_SENTENCE);

          const result = await session.writeCwd(params as SessionCwdWriteRequest);
          return result.ok
            ? { ok: true, value: sessionReading(result.value) }
            : failed<SessionReading>(
                result.failure.phase,
                result.failure.detail ?? result.failure.code,
              );
        }

        case "writeToolset": {
          if (!owned(sessionScopeOf(params))) {
            return failed<SessionReading>(
              "save",
              "This settings page is not bound to that session.",
            );
          }
          if (!fresh(params)) return failed<SessionReading>("save", STALE_SENTENCE);

          const result = await session.writeToolset(params as SessionToolsetWriteRequest);
          return result.ok
            ? { ok: true, value: sessionReading(result.value) }
            : failed<SessionReading>(
                result.failure.phase,
                result.failure.detail ?? result.failure.code,
              );
        }

        case "writePermissionMode": {
          if (!owned(sessionScopeOf(params))) {
            return failed<SessionReading>(
              "save",
              "This settings page is not bound to that session.",
            );
          }
          if (!fresh(params)) return failed<SessionReading>("save", STALE_SENTENCE);

          const result = await session.writePermissionMode(
            params as Parameters<typeof session.writePermissionMode>[0],
          );
          return result.ok
            ? { ok: true, value: sessionReading(result.value) }
            : failed<SessionReading>(
                result.failure.phase,
                result.failure.detail ?? result.failure.code,
              );
        }

        case "recallRead": {
          const scope = scopeOf(params);
          if (!fresh(params)) {
            return {
              ok: false,
              error: recallFailure("READ_FAILED", STALE_SENTENCE),
            };
          }
          if (!owned(scope)) {
            return {
              ok: false,
              error: recallFailure(
                "READ_FAILED",
                "This settings page is not bound to that session.",
              ),
            };
          }

          return recallRead(await recallFor(scope.agentId).readStatus(scope));
        }

        case "recallSetEnabled": {
          const scope = scopeOf(params);
          const enabled = record?.["enabled"];
          if (!fresh(params)) {
            return {
              ok: false,
              error: recallFailure("SAVE_FAILED", STALE_SENTENCE),
            };
          }
          if (!owned(scope) || typeof enabled !== "boolean") {
            return {
              ok: false,
              error: recallFailure("SAVE_FAILED", "A bound session and a switch are required."),
            };
          }

          return recallAck(await recallFor(scope.agentId).setEnabled(scope, enabled), "enable");
        }

        case "recallBuild": {
          const scope = scopeOf(params);
          const full = record?.["full"];
          if (!fresh(params)) {
            return {
              ok: false,
              error: recallFailure("SAVE_FAILED", STALE_SENTENCE),
            };
          }
          if (!owned(scope) || typeof full !== "boolean") {
            return {
              ok: false,
              error: recallFailure("SAVE_FAILED", "A bound session is required."),
            };
          }

          return recallAck(await recallFor(scope.agentId).build(scope, { full }), "build");
        }

        case "recallCancel": {
          const scope = scopeOf(params);
          if (!fresh(params)) {
            return {
              ok: false,
              error: recallFailure("SAVE_FAILED", STALE_SENTENCE),
            };
          }
          if (!owned(scope)) {
            return {
              ok: false,
              error: recallFailure("SAVE_FAILED", "A bound session is required."),
            };
          }

          return recallAck(await recallFor(scope.agentId).cancel(scope), "cancel");
        }

        case "hiddenList": {
          const agentId = record === null ? null : idOf(record["agentId"]);
          if (agentId === null) return failed<HiddenListResult>("read", "An agent is required.");
          if (!fresh(params)) return failed<HiddenListResult>("read", STALE_SENTENCE);
          if (!ownsAgent(agentId)) {
            return {
              ok: false,
              error: recallFailure("READ_FAILED", "This settings page is not bound to that agent."),
            };
          }

          const result = await hidden.list({ agentId });

          return result.ok
            ? {
                ok: true,
                conversations: result.conversations.map(hiddenSummary),
              }
            : { ok: false, error: recallFailure(result.failure.code, result.failure.message) };
        }

        case "hiddenRead": {
          const agentId = record === null ? null : idOf(record["agentId"]);
          const conversationId = record === null ? null : idOf(record["conversationId"]);
          if (agentId === null || conversationId === null) {
            return failed<HiddenReadResult>("read", "An agent and a conversation are required.");
          }
          if (!fresh(params)) return failed<HiddenReadResult>("read", STALE_SENTENCE);
          if (!ownsAgent(agentId)) {
            return {
              ok: false,
              error: recallFailure("READ_FAILED", "This settings page is not bound to that agent."),
            };
          }

          const result = await hidden.read({ agentId, conversationId });

          if (!result.ok) {
            return { ok: false, error: recallFailure(result.failure.code, result.failure.message) };
          }

          const page = mapMessageListPage(result.page);
          const conversation: HiddenConversationRecord = {
            ...hiddenSummary(result.conversation),
            blocks: page.blocks,
          };

          return { ok: true, conversation };
        }

        case "readUsage": {
          const agentId = record === null ? null : idOf(record["agentId"]);
          if (agentId === null) return failed("read", "An agent is required.");
          if (!ownsAgent(agentId)) {
            return failed("read", "This page is not bound to that agent.");
          }

          const contact = options.usage?.() ?? null;

          if (contact === null) {
            // The page states this sentence rather than dropping its section: an
            // authorized reader asked, and "the engine did not answer" is the
            // honest answer -- never a zero reading.
            return failed("read", USAGE_CAPABILITY_UNAVAILABLE);
          }

          // Following the agent before answering is what makes the next turn's
          // refresh reach the page without a second request. The contact replays
          // the held state on subscribe, so the answer below is the same fact.
          watchUsage(contact, agentId);

          try {
            const state =
              record !== null && record["refresh"] === true
                ? await contact.refresh(agentId)
                : contact.stateOf(agentId);

            // The page narrows exactly the reply shape the desktop bridge sends,
            // so the two shells read one vocabulary rather than two.
            return { ok: true, state };
          } catch {
            return failed("read", "The usage read did not answer.");
          }
        }
      }
    } catch {
      return failed("save", FAILED_SENTENCE);
    }

    return failed("save", FAILED_SENTENCE);
  }

  return {
    handle(raw: string): boolean {
      let parsed: unknown;

      try {
        parsed = JSON.parse(raw);
      } catch {
        return false;
      }

      const message = objectOf(parsed);

      if (message === null || message["kind"] !== "settings.action") return false;

      const requestId = message["requestId"];
      const action = message["action"];
      const params = message["params"];

      if (typeof requestId !== "string" || requestId === "" || requestId.length > 64) return true;

      if (
        typeof action !== "string" ||
        !(CORE_SETTINGS_ACTIONS as readonly string[]).includes(action)
      ) {
        options.reply({ kind: "settings.action.failed", requestId, message: FAILED_SENTENCE });

        return true;
      }

      void run(action as CoreSettingsAction, params)
        .then((value) => {
          options.reply({ kind: "settings.action.result", requestId, value });
        })
        .catch(() => {
          options.reply({ kind: "settings.action.failed", requestId, message: FAILED_SENTENCE });
        });

      return true;
    },

    dispose(): void {
      recallByAgent.clear();

      for (const off of usageWatchers.values()) {
        try {
          off();
        } catch {
          // One watcher's teardown must not keep the rest alive; the map is
          // cleared below either way.
        }
      }

      usageWatchers.clear();
    },
  };
}
