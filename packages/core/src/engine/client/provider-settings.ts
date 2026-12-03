/**
 * The first-run provider, model and agent-binding actions, shared by both shells.
 *
 * ## What this module is
 *
 * Seven narrow actions over already-registered capabilities, plus the pure
 * decoders they answer with: `listConnected` / `connect` / `disconnect` for the
 * provider store, `listModels` for the catalogue, `createAgentPreset` for the
 * explicit create, `listAgents` for explicit reuse, and `bindAgent` for the
 * runtime the ordinary Composer sends through. Nothing here sends a message: the
 * first real model reply is produced by the normal Composer after binding.
 *
 * ## What the recorded engine does, and the rules that follow
 *
 * Measured against engine 0.7.0 in an isolated home with a synthetic key and a
 * loopback provider. The credential was fake; the module follows the behaviour.
 *
 * - **`target: "local"` selects the provider store.** The catalogue answered
 *   with 52 rows on an empty store, the DeepSeek row asks for one secret
 *   `apiKey`, and a successful connect writes one record and returns the whole
 *   refreshed catalogue. Neither reply contains the key. A connect is therefore
 *   **a storage fact**: `confirmed: "store"` is the only effect claimed here.
 * - **An API-key provider refuses `provider_name`.** Supplying it was rejected
 *   with "providerName requires OAuth credentials", so connect sends the id and
 *   the fields, never an alias.
 * - **Catalogue entries are the only source of handles.** The measured
 *   `available_handles` was empty while `entries` carried the usable handle. A
 *   handle is read from an entry and never composed; `selectModel` refuses a
 *   model the entries do not name.
 * - **An explicit agent id prevents the second agent.** Binding with an id
 *   answered `created: {agent: false}`, while starting without one created a
 *   second agent. `bindAgent` requires an id, sends no creation body, and refuses
 *   a reply that created an agent or bound a different runtime.
 * - **The error path can echo the credential.** The recorded engine put the
 *   submitted key in an error sentence. This module keeps no credential state and
 *   scrubs the exact value and its `Bearer` form from every string it returns;
 *   receive-boundary redaction is still required.
 *
 * ## Credentials and wire vocabulary
 *
 * The key is one function argument and one outbound field. This module has no
 * state, no file access and no logging, so there is no second copy to persist.
 * No wire id, frame type or event name appears here; actions state capability
 * names and the send path resolves the wire, as `send.ts` requires.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import { RECOVER_APPROVALS_ON_BIND } from "../recover-approvals.js";
import type { EngineClientErrorCode } from "./errors.js";
import { catalogEntryWindow } from "./model-catalog-window.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* Constants ---------------------------------------------------------------- */

/** The store the first-run guide reads and writes. */
export type ProviderTarget = CapabilityInput<"provider.listConnected">["target"];

/** The local provider store, the only target this guide uses. */
export const LOCAL_PROVIDER_TARGET = "local" as const satisfies ProviderTarget;

/** The provider row the first-run guide preselects; the catalogue stays authoritative. */
export const FIRST_RUN_PROVIDER_ID = "deepseek" as const;

/** The model id the guide preselects; an id, not a handle (the entry owns the handle). */
export const FIRST_RUN_MODEL_ID = "deepseek-flash" as const;

/** The conversation a first bind starts in, matching both shells today. */
export const FIRST_RUN_CONVERSATION_ID = "default" as const;

/** The permission mode a first bind asks for, as the shells already do. */
export type BindPermissionMode = NonNullable<CapabilityInput<"conversation.switch">["mode"]>;

/** The explicit-create path is the preset capability's personality union. */
export type AgentPresetPersonality = CapabilityInput<"agent.createPreset">["personality"];

/** The preset personalities the engine accepts, in contract order. */
export const AGENT_PRESET_PERSONALITIES = [
  "memo",
  "tutorial",
  "blank",
  "linus",
  "kawaii",
] as const satisfies readonly AgentPresetPersonality[];

/** Compile-time proof that {@link AGENT_PRESET_PERSONALITIES} names every preset. */
export type AgentPresetCoverage =
  Exclude<AgentPresetPersonality, (typeof AGENT_PRESET_PERSONALITIES)[number]> extends never
    ? true
    : never;

/* What the page sees ------------------------------------------------------- */

/** One credential field a provider asks for; values never travel here. */
export interface ProviderFieldSummary {
  readonly key: string;
  readonly label: string;
  readonly secret: boolean;
  readonly required: boolean;
}

/** One provider catalogue row, reduced to what a settings page draws. */
export interface ProviderSummary {
  readonly id: string;
  readonly displayName: string;
  readonly providerType: string;
  readonly providerName: string;
  /** `null` when the row did not say whether a key is required. */
  readonly requiresApiKey: boolean | null;
  readonly isOAuth: boolean;
  readonly fields: readonly ProviderFieldSummary[];
  readonly authMethodIds: readonly string[];
  readonly connected: boolean;
  readonly connectedNames: readonly string[];
}

/** The whole provider store view, exactly as one list reply carries it. */
export interface ProviderCatalog {
  readonly target: ProviderTarget;
  readonly providers: readonly ProviderSummary[];
  readonly connectedProviderIds: readonly string[];
}

/** One model catalogue entry. */
export interface ModelSummary {
  /** The catalogue id the guide searches by. */
  readonly id: string;
  /** The value the engine accepts; read from the entry, never composed. */
  readonly handle: string;
  readonly label: string;
  readonly description: string;
  readonly isDefault: boolean;
  readonly isFeatured: boolean;
  /**
   * The model's declared window (`updateArgs.context_window`), or `null` when the
   * entry names none. Carried because it is the only ceiling that exists for a
   * model whose agent states none; `./model-catalog-window.ts` files it.
   */
  readonly contextWindow?: number | null;
}

/** The model catalogue. */
export interface ModelCatalog {
  /** The selectable entries, in the engine's order. */
  readonly entries: readonly ModelSummary[];
  /**
   * The engine's optional hint, carried for diagnostics only: `null` means absent
   * or unreadable. Selection reads {@link entries}, because the measured hint was
   * empty while a usable entry handle existed.
   */
  readonly availableHandles: readonly string[] | null;
}

/** One existing agent, listed for explicit selection or reuse. */
export interface AgentSummary {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  /** The handle the agent was created with, or `null` when not reported. */
  readonly model: string | null;
}

/** The result of an explicit preset create. */
export interface CreatedAgent {
  /** The id the caller must bind; never re-derived. */
  readonly agentId: string;
  readonly name: string | null;
  readonly model: string | null;
}

/** One bound runtime, ready to hand to the ordinary Composer. */
export interface AgentBinding {
  /** Exactly the ids the composer's next send must use. */
  readonly runtime: {
    readonly agent_id: string;
    readonly conversation_id: string;
  };
  /** What the bind created; `agent` is always false on a successful bind. */
  readonly created: {
    readonly agent: boolean;
    readonly conversation: boolean;
  };
}

/**
 * What a mutation confirmed: `"store"`, meaning the local store accepted it. The
 * first provider request happens when the Composer sends through a bind.
 */
export interface ProviderMutation {
  readonly target: ProviderTarget;
  /** The refreshed catalogue, so the caller replaces its list in one go. */
  readonly providers: readonly ProviderSummary[];
  readonly modelsMayHaveChanged: boolean;
  readonly confirmed: "store";
}

/* Failures ----------------------------------------------------------------- */

/** Why an action or a decode produced no value. */
export type ProviderSettingsFailureReason =
  "invalid-input" | "malformed-reply" | "command-failed" | "implicit-creation" | "runtime-mismatch";

/**
 * One failure, with every string already scrubbed of the credential. `clientCode`
 * is the client's classification; `message` and `engineText` are display text.
 */
export interface ProviderSettingsFailure {
  readonly reason: ProviderSettingsFailureReason;
  readonly clientCode: EngineClientErrorCode | null;
  readonly message: string;
  readonly engineText: string | null;
}

/** Every action answers with this union; none of them rejects. */
export type ProviderSettingsResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ProviderSettingsFailure };

/* Inputs ------------------------------------------------------------------- */

/** Connect one API-key provider into the named store. */
export interface ConnectProviderRequest {
  /** The catalogue row id, e.g. {@link FIRST_RUN_PROVIDER_ID}. */
  readonly providerId: string;
  /** The secret value; passed through, never stored by this module. */
  readonly apiKey: string;
  /** A base URL for providers whose row lists it; omitted for DeepSeek. */
  readonly baseUrl?: string;
  /** Defaults to {@link LOCAL_PROVIDER_TARGET}. */
  readonly target?: ProviderTarget;
}

/** Remove one provider's stored connection. */
export interface DisconnectProviderRequest {
  readonly providerId: string;
  readonly target?: ProviderTarget;
}

/** Read the model catalogue. */
export interface ListModelsRequest {
  /** Ask the engine to bypass its cache; omit to accept the cached view. */
  readonly force?: boolean;
}

/** Explicitly create an agent from a preset. */
export interface CreatePresetRequest {
  /** A handle read from a {@link ModelSummary}, obtained with {@link selectModel}. */
  readonly modelHandle: string;
  readonly personality: AgentPresetPersonality;
  /** Omitted when the engine need not pin the agent globally. */
  readonly pinGlobal?: boolean;
  /** Optional tags; every entry must be a non-empty string. */
  readonly tags?: readonly string[];
}

/** Bind one explicit agent and conversation for the ordinary Composer. */
export interface BindAgentRequest {
  /**
   * Required and never defaulted: omitting it is what makes the engine create a
   * second agent. Use a created id or a listed one.
   */
  readonly agentId: string;
  /** Defaults to {@link FIRST_RUN_CONVERSATION_ID}. */
  readonly conversationId?: string;
  /**
   * The permission tier to apply while binding.
   *
   * Omitted sends no `mode` field, which leaves the engine's stored tier for this
   * session untouched. That is what keeps a tier the reader chose before a
   * reconnect from being reset by a rebind. A handoff for a genuinely new agent
   * must pass `standard` explicitly: an omitted mode there falls back to the
   * engine's `unrestricted` default, which is not a safe first run.
   */
  readonly mode?: BindPermissionMode;
}

/* The command port --------------------------------------------------------- */

/**
 * What these actions need from the engine client. `Channel` satisfies it by
 * shape; a shell adapter may implement it over IPC. A port rejection becomes a
 * `command-failed` result, not an action rejection.
 */
export interface ProviderCommandPort {
  send(request: CommandRequest): Promise<CommandResult>;
}

/* Payload decoding --------------------------------------------------------- */

/** Why a payload could not be decoded. */
export type DecodeProblem =
  "payload" | "target" | "providers" | "entry" | "entries" | "agents" | "runtime";

/** A decode either produced a value or names the part it could not read. */
export type Decoded<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: DecodeProblem };

/** Narrow an unknown to a plain record without trusting its prototype. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string, or `null`. */
function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** Decode one credential-field list; `undefined` is an empty list. */
function decodeFields(value: unknown): readonly ProviderFieldSummary[] | null {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return null;
  }

  const fields: ProviderFieldSummary[] = [];
  for (const item of value) {
    const record = asRecord(item);
    const key = readText(record?.["key"]);
    if (record === null || key === null) {
      return null;
    }
    fields.push({
      key,
      label: readText(record["label"]) ?? key,
      secret: record["secret"] === true,
      required: record["required"] === true,
    });
  }

  return fields;
}

/** Decode one auth-method list to its ids; `undefined` is an empty list. */
function decodeAuthMethodIds(value: unknown): readonly string[] | null {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return null;
  }

  const ids: string[] = [];
  for (const item of value) {
    const id = readText(asRecord(item)?.["id"]);
    if (id === null) {
      return null;
    }
    ids.push(id);
  }

  return ids;
}

/** Decode one provider row, or `null` when an identity part is unreadable. */
function decodeProviderRow(item: unknown): ProviderSummary | null {
  const record = asRecord(item);
  const id = readText(record?.["id"]);
  if (record === null || id === null) {
    return null;
  }

  const fields = decodeFields(record["fields"]);
  const authMethodIds = decodeAuthMethodIds(record["auth_methods"]);
  if (fields === null || authMethodIds === null) {
    return null;
  }

  const connectedNames: string[] = [];
  let connectedByRows = false;
  const connections = record["connected_providers"];
  if (connections !== undefined) {
    if (!Array.isArray(connections)) {
      return null;
    }
    for (const item of connections) {
      const connection = asRecord(item);
      if (connection === null) {
        return null;
      }
      if (connection["is_connected"] !== true) {
        continue;
      }
      connectedByRows = true;
      // Both names are optional in the contract; a connection without either is
      // still connected, so the row is not refused for a missing display label.
      const name = readText(connection["provider_name"]) ?? readText(connection["id"]);
      if (name !== null) {
        connectedNames.push(name);
      }
    }
  }

  const requiresApiKey = record["requires_api_key"];
  return {
    id,
    displayName: readText(record["display_name"]) ?? id,
    providerType: readText(record["provider_type"]) ?? id,
    providerName: readText(record["provider_name"]) ?? id,
    requiresApiKey: typeof requiresApiKey === "boolean" ? requiresApiKey : null,
    isOAuth: record["is_oauth"] === true,
    fields,
    authMethodIds,
    connected: asRecord(record["connected"])?.["is_connected"] === true || connectedByRows,
    connectedNames,
  };
}

/**
 * Decode a provider store reply.
 *
 * The whole list is refused when one row cannot be read: a skipped provider is
 * a stored credential the page would draw as absent. `expectedTarget` must match
 * the reply's target when stated, so a local-store question can never be answered
 * with the API store's rows.
 */
export function decodeProviderCatalog(
  data: unknown,
  expectedTarget: ProviderTarget,
): Decoded<ProviderCatalog> {
  const record = asRecord(data);
  if (record === null) {
    return { ok: false, problem: "payload" };
  }
  const target = record["target"];
  if (target !== undefined && target !== expectedTarget) {
    return { ok: false, problem: "target" };
  }

  const rows = record["providers"];
  if (!Array.isArray(rows)) {
    return { ok: false, problem: "providers" };
  }

  const providers: ProviderSummary[] = [];
  for (const row of rows) {
    const provider = decodeProviderRow(row);
    if (provider === null) {
      return { ok: false, problem: "entry" };
    }
    providers.push(provider);
  }

  return {
    ok: true,
    value: {
      target: expectedTarget,
      providers,
      connectedProviderIds: providers.filter((p) => p.connected).map((p) => p.id),
    },
  };
}

/** Decode the model catalogue; the entries are the only selectable values. */
export function decodeModelCatalog(data: unknown): Decoded<ModelCatalog> {
  const record = asRecord(data);
  if (record === null) {
    return { ok: false, problem: "payload" };
  }

  const rows = record["entries"];
  if (!Array.isArray(rows)) {
    return { ok: false, problem: "entries" };
  }

  const entries: ModelSummary[] = [];
  for (const row of rows) {
    const entry = asRecord(row);
    const handle = readText(entry?.["handle"]);
    if (entry === null || handle === null) {
      return { ok: false, problem: "entry" };
    }
    const id = readText(entry["id"]) ?? handle;
    entries.push({
      id,
      handle,
      label: readText(entry["label"]) ?? id,
      description: readText(entry["description"]) ?? "",
      isDefault: entry["isDefault"] === true || entry["is_default"] === true,
      isFeatured: entry["isFeatured"] === true || entry["is_featured"] === true,
      // The model's own window. Lifted out of `updateArgs` so the decoded entry is
      // the whole answer for a caller that files context denominators: the raw
      // payload is not kept anywhere else.
      contextWindow: catalogEntryWindow(entry),
    });
  }

  // The optional hint is diagnostics only; an unreadable member does not
  // invalidate the entries the page selects from.
  const rawHandles = record["available_handles"];
  const availableHandles = Array.isArray(rawHandles)
    ? rawHandles.filter((handle): handle is string => readText(handle) !== null)
    : null;

  return { ok: true, value: { entries, availableHandles } };
}

/** Decode an agent list; a partial answer is refused so no agent is forgotten. */
export function decodeAgentList(data: unknown): Decoded<readonly AgentSummary[]> {
  const record = asRecord(data);
  if (record === null) {
    return { ok: false, problem: "payload" };
  }

  const rows = record["agents"];
  if (!Array.isArray(rows)) {
    return { ok: false, problem: "agents" };
  }

  const agents: AgentSummary[] = [];
  for (const row of rows) {
    const agent = asRecord(row);
    const id = readText(agent?.["id"]);
    if (agent === null || id === null) {
      return { ok: false, problem: "agents" };
    }
    const legacyModel = readText(asRecord(agent["llm_config"])?.["model"]);
    const description = readText(agent["description"]);
    agents.push({
      id,
      name: readText(agent["name"]) ?? id,
      model: readText(agent["model"]) ?? legacyModel,
      ...(description === null ? {} : { description }),
    });
  }

  return { ok: true, value: agents };
}

/* Model selection and explicit reuse --------------------------------------- */

/** The two ways a catalogue lookup can fail. */
export type ModelSelectionFailure = "not-listed" | "ambiguous";

/** A model selection either names one entry or says why it named none. */
export type ModelSelection =
  | { readonly ok: true; readonly model: ModelSummary }
  | { readonly ok: false; readonly reason: ModelSelectionFailure };

/**
 * Find the catalogue entry for one model id, label or handle.
 *
 * The returned `handle` is copied from the entry; nothing is composed. A model
 * the engine did not list is `not-listed`, and two entries that both claim the
 * lookup are `ambiguous` rather than a silent first match.
 *
 * @param entries the decoded catalogue
 * @param wanted a model id, label or full handle
 * @returns the one entry, or why no single entry matched
 */
export function selectModel(entries: readonly ModelSummary[], wanted: string): ModelSelection {
  const needle = wanted.trim();
  if (needle === "") {
    return { ok: false, reason: "not-listed" };
  }

  const matches = entries.filter(
    (entry) => entry.id === needle || entry.label === needle || entry.handle === needle,
  );
  const handles = new Set(matches.map((entry) => entry.handle));
  if (handles.size === 0) {
    return { ok: false, reason: "not-listed" };
  }
  if (handles.size > 1) {
    return { ok: false, reason: "ambiguous" };
  }

  const match = matches[0];
  return match === undefined ? { ok: false, reason: "not-listed" } : { ok: true, model: match };
}

/**
 * The existing agents already using one model handle.
 *
 * A returning reader can be offered these for reuse before the guide offers an
 * explicit create - the other half of "do not create a second agent".
 *
 * @param agents the decoded agent list
 * @param modelHandle the handle selected from the catalogue
 * @returns the matching agents, in the list's order
 */
export function agentsUsingModel(
  agents: readonly AgentSummary[],
  modelHandle: string,
): readonly AgentSummary[] {
  const needle = modelHandle.trim();
  if (needle === "") {
    return [];
  }
  return agents.filter((agent) => agent.model === needle);
}

/* Credential-free text ----------------------------------------------------- */

/**
 * Remove a submitted credential from text that is about to be shown or logged.
 *
 * Three passes: the exact submitted value, the `Bearer <token>` form a provider
 * error tends to quote, and a conservative `sk-` token shape. The exact pass is
 * load-bearing: the recorded engine printed the submitted key verbatim, and this
 * catches it without knowing the provider's wording. This is a safety net for
 * strings this module returns, not a replacement for receive-boundary redaction.
 *
 * @param text the possibly-carrying text
 * @param secret the submitted credential, when one was used
 * @returns text with each credential occurrence replaced by `[redacted]`
 */
export function redactCredentialText(text: string, secret?: string): string {
  let redacted = text;
  if (secret !== undefined && secret !== "") {
    redacted = redacted.split(secret).join("[redacted]");
  }
  redacted = redacted.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]");
  return redacted.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]");
}

/* The actions -------------------------------------------------------------- */

/** The seven actions a settings page or the first-run guide injects. */
export interface ProviderSettingsActions {
  readonly listConnected: (
    target?: ProviderTarget,
  ) => Promise<ProviderSettingsResult<ProviderCatalog>>;
  readonly connect: (
    request: ConnectProviderRequest,
  ) => Promise<ProviderSettingsResult<ProviderMutation>>;
  readonly disconnect: (
    request: DisconnectProviderRequest,
  ) => Promise<ProviderSettingsResult<ProviderMutation>>;
  readonly listModels: (
    request?: ListModelsRequest,
  ) => Promise<ProviderSettingsResult<ModelCatalog>>;
  readonly createAgentPreset: (
    request: CreatePresetRequest,
  ) => Promise<ProviderSettingsResult<CreatedAgent>>;
  readonly listAgents: () => Promise<ProviderSettingsResult<readonly AgentSummary[]>>;
  readonly bindAgent: (request: BindAgentRequest) => Promise<ProviderSettingsResult<AgentBinding>>;
}

/** A command outcome before it is turned into an action's answer. */
type CommandOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: ProviderSettingsFailure };

/** A failure that never carries a credential. */
function failure(
  reason: ProviderSettingsFailureReason,
  message: string,
  clientCode: EngineClientErrorCode | null = null,
  engineText: string | null = null,
): ProviderSettingsFailure {
  return { reason, clientCode, message, engineText };
}

/** A refused caller value; never echoes the value. */
function invalidInput<T>(message: string): ProviderSettingsResult<T> {
  return { ok: false, error: failure("invalid-input", message) };
}

/** A reply this build could not read; never echoes the payload. */
function malformedReply<T>(problem: DecodeProblem): ProviderSettingsResult<T> {
  return {
    ok: false,
    error: failure(
      "malformed-reply",
      `the engine reply could not be read (${problem}); no value was assumed`,
    ),
  };
}

/** Send one request, classify a rejection and keep the port's throw contained. */
async function sendCommand(
  port: ProviderCommandPort,
  request: CommandRequest,
  secret: string | undefined,
): Promise<CommandOutcome> {
  let result: CommandResult;
  try {
    result = await port.send(request);
  } catch {
    // The thrown text is dropped on purpose: it can carry the credential and
    // this module cannot know how the port formatted it.
    return {
      ok: false,
      error: failure("command-failed", "the command port threw instead of answering"),
    };
  }

  if (result.ok) {
    return { ok: true, data: result.data };
  }

  return {
    ok: false,
    error: failure(
      "command-failed",
      redactCredentialText(result.error.detail, secret),
      result.error.code,
      result.error.engineText === undefined
        ? null
        : redactCredentialText(result.error.engineText, secret),
    ),
  };
}

/** Turn a provider reply into the mutation view. */
function mutationFrom(
  data: unknown,
  target: ProviderTarget,
): ProviderSettingsResult<ProviderMutation> {
  const decoded = decodeProviderCatalog(data, target);
  if (!decoded.ok) {
    return malformedReply(decoded.problem);
  }
  return {
    ok: true,
    value: {
      target: decoded.value.target,
      providers: decoded.value.providers,
      modelsMayHaveChanged: asRecord(data)?.["models_may_have_changed"] === true,
      confirmed: "store",
    },
  };
}

/**
 * Build the shared actions over one command port.
 *
 * The returned object keeps no state: the port is the only thing it captures, so
 * no credential can be retained between calls. Every method resolves; none
 * rejects.
 *
 * @param port the engine client surface (or a shell adapter) that sends commands
 * @returns the seven actions
 */
export function createProviderSettingsActions(port: ProviderCommandPort): ProviderSettingsActions {
  return {
    async listConnected(target = LOCAL_PROVIDER_TARGET) {
      const outcome = await sendCommand(
        port,
        {
          capability: "provider.listConnected",
          body: { target } satisfies CapabilityInput<"provider.listConnected">,
        },
        undefined,
      );
      if (!outcome.ok) {
        return { ok: false, error: outcome.error };
      }

      const decoded = decodeProviderCatalog(outcome.data, target);
      return decoded.ok ? { ok: true, value: decoded.value } : malformedReply(decoded.problem);
    },

    async connect(request) {
      const providerId = request.providerId.trim();
      if (providerId === "") {
        return invalidInput("a provider id is required");
      }
      if (request.apiKey.trim() === "") {
        return invalidInput("an API key is required");
      }

      const target = request.target ?? LOCAL_PROVIDER_TARGET;
      const fields: Record<string, string> = { apiKey: request.apiKey };
      if (request.baseUrl !== undefined) {
        const baseUrl = request.baseUrl.trim();
        if (baseUrl === "") {
          return invalidInput("a base URL, when supplied, must not be empty");
        }
        fields["baseUrl"] = baseUrl;
      }

      const outcome = await sendCommand(
        port,
        {
          capability: "provider.connect",
          body: {
            target,
            provider_id: providerId,
            fields,
          } satisfies CapabilityInput<"provider.connect">,
        },
        request.apiKey,
      );

      return outcome.ok ? mutationFrom(outcome.data, target) : { ok: false, error: outcome.error };
    },

    async disconnect(request) {
      const providerId = request.providerId.trim();
      if (providerId === "") {
        return invalidInput("a provider id is required");
      }

      const target = request.target ?? LOCAL_PROVIDER_TARGET;
      const outcome = await sendCommand(
        port,
        {
          capability: "provider.disconnect",
          body: {
            target,
            provider_id: providerId,
          } satisfies CapabilityInput<"provider.disconnect">,
        },
        undefined,
      );

      return outcome.ok ? mutationFrom(outcome.data, target) : { ok: false, error: outcome.error };
    },

    async listModels(request = {}) {
      const body: CapabilityInput<"model.list"> =
        request.force === undefined ? {} : { force: request.force };
      const outcome = await sendCommand(port, { capability: "model.list", body }, undefined);
      if (!outcome.ok) {
        return { ok: false, error: outcome.error };
      }

      const decoded = decodeModelCatalog(outcome.data);
      return decoded.ok ? { ok: true, value: decoded.value } : malformedReply(decoded.problem);
    },

    async createAgentPreset(request) {
      const modelHandle = request.modelHandle.trim();
      if (modelHandle === "") {
        return invalidInput("a model handle from the catalogue is required");
      }
      if (!isAgentPresetPersonality(request.personality)) {
        return invalidInput("the personality is not one the engine creates from");
      }

      let tags: readonly string[] | undefined;
      if (request.tags !== undefined) {
        const trimmed: string[] = [];
        for (const tag of request.tags) {
          const value = tag.trim();
          if (value === "") {
            return invalidInput("every tag must be a non-empty string");
          }
          trimmed.push(value);
        }
        tags = trimmed;
      }

      const body: CapabilityInput<"agent.createPreset"> = {
        model: modelHandle,
        personality: request.personality,
        ...(request.pinGlobal === undefined ? {} : { pin_global: request.pinGlobal }),
        ...(tags === undefined ? {} : { tags }),
      };
      const outcome = await sendCommand(
        port,
        { capability: "agent.createPreset", body },
        undefined,
      );
      if (!outcome.ok) {
        return { ok: false, error: outcome.error };
      }

      const record = asRecord(outcome.data);
      const agentId = readText(record?.["agent_id"]);
      if (record === null || agentId === null) {
        return malformedReply("payload");
      }

      return {
        ok: true,
        value: {
          agentId,
          name: readText(record["name"]),
          model: readText(record["model"]),
        },
      };
    },

    async listAgents() {
      const outcome = await sendCommand(
        port,
        { capability: "agent.list", body: {} satisfies CapabilityInput<"agent.list"> },
        undefined,
      );
      if (!outcome.ok) {
        return { ok: false, error: outcome.error };
      }

      const decoded = decodeAgentList(outcome.data);
      return decoded.ok ? { ok: true, value: decoded.value } : malformedReply(decoded.problem);
    },

    async bindAgent(request) {
      const agentId = request.agentId.trim();
      if (agentId === "") {
        return invalidInput("an explicit agent id is required; this action never creates one");
      }

      const conversationId = (request.conversationId ?? FIRST_RUN_CONVERSATION_ID).trim();
      if (conversationId === "") {
        return invalidInput("a conversation id, when supplied, must not be empty");
      }

      const body: CapabilityInput<"conversation.switch"> = {
        // Only a caller that names a tier writes one. The engine applies `mode`
        // only when the field is present, so omission preserves the persisted
        // tier for this session instead of resetting it on every rebind.
        ...(request.mode === undefined ? {} : { mode: request.mode }),
        force_device_status: true,
        wait_for_replay: true,
        recover_approvals: RECOVER_APPROVALS_ON_BIND,
      };
      const outcome = await sendCommand(
        port,
        {
          capability: "conversation.switch",
          body,
          runtime: { agent_id: agentId, conversation_id: conversationId },
        },
        undefined,
      );
      if (!outcome.ok) {
        return { ok: false, error: outcome.error };
      }

      return decodeBinding(outcome.data, agentId, conversationId);
    },
  };
}

/** Whether a runtime string is one of the contract's preset personalities. */
function isAgentPresetPersonality(value: string): value is AgentPresetPersonality {
  return (AGENT_PRESET_PERSONALITIES as readonly string[]).includes(value);
}

/** Read back the bound runtime and refuse anything an explicit bind must not do. */
function decodeBinding(
  data: unknown,
  requestedAgentId: string,
  requestedConversationId: string,
): ProviderSettingsResult<AgentBinding> {
  const record = asRecord(data);
  if (record === null) {
    return malformedReply("payload");
  }

  const created = asRecord(record["created"]);
  const createdAgent = created?.["agent"];
  const createdConversation = created?.["conversation"];
  if (
    created === null ||
    typeof createdAgent !== "boolean" ||
    typeof createdConversation !== "boolean"
  ) {
    return malformedReply("runtime");
  }
  if (createdAgent) {
    return {
      ok: false,
      error: failure(
        "implicit-creation",
        "the engine created an agent although an explicit agent id was bound; the binding is refused",
      ),
    };
  }

  const runtime = asRecord(record["runtime"]);
  if (runtime === null) {
    return malformedReply("runtime");
  }
  const agentId = readText(runtime["agent_id"]);
  const conversationId = readText(runtime["conversation_id"]);
  if (agentId === null || conversationId === null) {
    return malformedReply("runtime");
  }
  if (agentId !== requestedAgentId || conversationId !== requestedConversationId) {
    return {
      ok: false,
      error: failure(
        "runtime-mismatch",
        "the engine bound a different runtime than the one requested",
      ),
    };
  }

  return {
    ok: true,
    value: {
      runtime: { agent_id: agentId, conversation_id: conversationId },
      created: { agent: false, conversation: createdConversation },
    },
  };
}
