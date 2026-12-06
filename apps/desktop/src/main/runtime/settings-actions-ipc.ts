/**
 * The settings page's IPC boundary.
 *
 * Why every request is decoded here
 *   The page is a renderer: it can send any object on any channel. The verbs it
 *   is offered are narrow, but `invoke` itself is not, so the fields are read
 *   one by one -- a non-empty bounded id, a record of string values, a mode from
 *   the engine's own four -- before an action sees them. Nothing is defaulted:
 *   an absent id is refused, never filled with "the default conversation".
 *
 * Why the session pair is checked against this process
 *   The page states the pair it is showing, and the reading it gets back is
 *   drawn as that pair's settings. If the request could name any pair, a stale
 *   tab or a hostile renderer could read and write another conversation's
 *   permission tier. The authority is the pair this process has actually bound,
 *   so every scoped verb is compared with it before the engine is reached.
 *
 * Why the generation is checked too
 *   A reading from before a reconnect can confirm a write against a connection
 *   that no longer exists. The push channel tells the page when the boundary
 *   moved; this side refuses a request still stamped with the old value instead
 *   of silently retargeting it, so the page re-reads rather than painting a
 *   confirmation for another connection.
 *
 * Why the connect verb never logs its body
 *   The typed API key travels in that body. The IPC handler does not log any
 *   request, and a decode failure reports only which field was unusable, never
 *   its value.
 */

import type {
  AgentCreateRequest,
  AgentPersonality,
  ProviderConnectRequest,
  RecallScope,
  SessionCwdWriteRequest,
  SessionModeWriteRequest,
  SessionReadRequest,
  SessionToolsetWriteRequest,
  Settled,
} from "@haruyuki/ui";

import {
  SETTINGS_ACTION_NAMES,
  SETTINGS_CHANNELS,
  type SettingsActionName,
  type SettingsContext,
  type SettingsScope,
} from "../../shared/bridge.js";
import type { SettingsActions, SettingsActionScope } from "./settings-actions.js";
import { AGENT_PRESET_PERSONALITIES, asPermissionMode } from "@haruyuki/core";

import {
  isCompactionSettingsAction,
  runCompactionSettingsAction,
  type CompactionSettingsVerbs,
} from "./compaction-settings-ipc.js";
import {
  isEmbeddingSettingsAction,
  runEmbeddingSettingsAction,
} from "./settings-actions-embedding-ipc.js";
import {
  isMcpHooksSettingsAction,
  runMcpHooksSettingsAction,
} from "./settings-actions-mcp-hooks-ipc.js";

function isSettingsAction(value: unknown): value is SettingsActionName {
  return typeof value === "string" && (SETTINGS_ACTION_NAMES as readonly string[]).includes(value);
}

/** Test a raw action against the shell's closed list. */
function isSettingsActionName(value: unknown): value is SettingsActionName {
  return SETTINGS_ACTION_NAMES.some((action) => action === value);
}

/** The slice of `ipcMain` the registrar needs. */
export interface SettingsIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** What the registrar needs from the process that owns the actions. */
export interface SettingsIpcDeps {
  readonly ipc: SettingsIpcMain;
  readonly actions: SettingsActions;
  readonly compaction?: (readAgent: () => string | null) => CompactionSettingsVerbs;
  /** The sender ledger: a window this process does not track gets no verb. */
  readonly ledger: { keyOf(sender: unknown): string | null };
  readonly resolveClaim?: (
    sender: unknown,
    senderKey: string,
    token: string,
  ) => SettingsActionScope | null;
  /** The pair this window currently shows. */
  readonly currentScope: () => SettingsActionScope | null;
  /** The connection generation this process is serving. */
  readonly generation: () => number;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/* ------------------------------------------------------------------------- */
/* Connection generation                                                     */
/* ------------------------------------------------------------------------- */

let servingGeneration = 0;
const sinks = new Set<(generation: number) => void>();

/**
 * Mark a new connection boundary and tell every open page about it.
 *
 * The number is monotonic for the process's lifetime. A page that still holds
 * the previous value is refused, and a page that receives the push asks again.
 *
 * @returns the new generation
 */
export function bumpSettingsGeneration(): number {
  servingGeneration += 1;

  for (const sink of sinks) {
    try {
      sink(servingGeneration);
    } catch {
      // A closed window is not a reason to stop waking the others, and the
      // generation has already moved for this process.
    }
  }

  return servingGeneration;
}

/** @returns the generation a request must currently name */
export function currentSettingsGeneration(): number {
  return servingGeneration;
}

/**
 * Install the one sink that carries generation changes to the renderer.
 *
 * @param sink the window's sender, or `null` to remove it
 */
export function setSettingsGenerationSink(sink: ((generation: number) => void) | null): void {
  sinks.clear();

  if (sink !== null) sinks.add(sink);
}

/* ------------------------------------------------------------------------- */
/* Small decoders                                                            */
/* ------------------------------------------------------------------------- */

/** A plain record, or `null`. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string within the bound, or `null`. */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= 256 ? value : null;
}

/** One failure shaped like the page's settled result. */
function refusal<T>(phase: "read" | "save", detail: string): Settled<T> {
  return { ok: false, failure: { phase, detail } };
}

/** The pair a request names, or `null`. */
function scopeOf(value: unknown): SettingsScope | null {
  const record = recordOf(value);

  if (record === null) return null;

  const agentId = idOf(record["agentId"]);
  const conversationId = idOf(record["conversationId"]);

  return agentId === null || conversationId === null ? null : { agentId, conversationId };
}

/** Whether two pairs are the same pair. */
function sameScope(left: SettingsScope, right: SettingsScope): boolean {
  return left.agentId === right.agentId && left.conversationId === right.conversationId;
}

/** The generation a request names, or `null`. */
function generationOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** One session read request, after the scope and generation checks. */
function readSessionRequest(value: unknown): SessionReadRequest | null {
  const record = recordOf(value);

  if (record === null) return null;

  const scope = scopeOf(record["scope"]);
  const generation = generationOf(record["generation"]);

  return scope === null || generation === null ? null : { scope, generation };
}

/** One working-directory write. */
function readCwdRequest(value: unknown): SessionCwdWriteRequest | null {
  const base = readSessionRequest(value);
  const cwd = recordOf(value)?.["cwd"];

  if (base === null || typeof cwd !== "string") return null;

  return { ...base, cwd };
}

/** One toolset write. */
function readToolsetRequest(value: unknown): SessionToolsetWriteRequest | null {
  const base = readSessionRequest(value);
  const preference = recordOf(value)?.["preference"];

  if (base === null || typeof preference !== "string") return null;

  return { ...base, preference };
}

/** One permission-tier write. */
function readModeRequest(value: unknown): SessionModeWriteRequest | null {
  const base = readSessionRequest(value);
  const mode = recordOf(value)?.["mode"];

  if (base === null || typeof mode !== "string" || asPermissionMode(mode) === null) return null;

  return { ...base, mode };
}

/** The bounded credential map the page typed. */
function readCredentialFields(value: unknown): Readonly<Record<string, string>> | null {
  const record = recordOf(value);

  if (record === null) return null;

  const entries = Object.entries(record);

  if (entries.length > 16) return null;

  const fields: Record<string, string> = {};

  for (const [key, entry] of entries) {
    if (key.length === 0 || key.length > 128) return null;
    // A credential name is data, never a prototype hook. Accepting one of these
    // would make the later object assignment mutate a prototype instead of
    // recording a field.
    if (key === "__proto__" || key === "constructor" || key === "prototype") return null;
    if (typeof entry !== "string" || entry.length > 16_384) return null;

    fields[key] = entry;
  }

  return fields;
}

/** One provider connection request. */
function readConnectRequest(value: unknown): ProviderConnectRequest | null {
  const record = recordOf(value);

  if (record === null) return null;

  const providerId = idOf(record["providerId"]);
  const fields = readCredentialFields(record["fields"]);

  return providerId === null || fields === null ? null : { providerId, fields };
}

/** The personality set the shared create accepts, without value-importing UI. */
const PERSONALITIES: readonly AgentPersonality[] = AGENT_PRESET_PERSONALITIES;

/** One explicit create request. */
function readCreateRequest(value: unknown): AgentCreateRequest | null {
  const record = recordOf(value);

  if (record === null) return null;

  const personality = record["personality"];
  const modelHandle = record["modelHandle"];

  if (typeof personality !== "string") return null;
  if (!(PERSONALITIES as readonly string[]).includes(personality)) return null;
  if (modelHandle !== null && typeof modelHandle !== "string") return null;

  return { personality: personality as AgentPersonality, modelHandle };
}

/** One recall scope. */
function readRecallScope(value: unknown): RecallScope | null {
  const scope = scopeOf(value);

  return scope === null ? null : { agentId: scope.agentId, conversationId: scope.conversationId };
}

/* ------------------------------------------------------------------------- */
/* Advanced settings: secrets and experiments                                */
/* ------------------------------------------------------------------------- */

/** Longest secret name this boundary accepts, matching the shared action. */
const MAX_SECRET_NAME = 256;

/** Longest model handle this boundary carries to the engine. */
const MAX_MODEL_HANDLE = 1024;

/** Longest secret value this boundary will carry to the engine. */
const MAX_SECRET_VALUE = 16_384;

/** Most keys one batch may touch, set and unset together. */
const MAX_SECRET_BATCH = 64;

/** Whether a key is data rather than a prototype hook. */
function isPlainKey(key: string): boolean {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}

/** One agent id request, or `null`. */
function readAgentIdRequest(value: unknown): string | null {
  const record = recordOf(value);

  return record === null ? null : idOf(record["agentId"]);
}

/** One secret batch, read field by field before an action sees it. */
function readSecretBatch(value: unknown): {
  readonly agentId: string;
  readonly set: Readonly<Record<string, string>>;
  readonly unset: readonly string[];
} | null {
  const record = recordOf(value);

  if (record === null) return null;

  const agentId = idOf(record["agentId"]);
  const typed = recordOf(record["set"]);
  const removed = record["unset"];

  if (agentId === null || typed === null || !Array.isArray(removed)) return null;

  const entries = Object.entries(typed);

  if (entries.length + removed.length > MAX_SECRET_BATCH) return null;

  const set: Record<string, string> = {};

  for (const [key, entry] of entries) {
    if (key.length === 0 || key.length > MAX_SECRET_NAME || !isPlainKey(key)) return null;
    if (typeof entry !== "string" || entry.length > MAX_SECRET_VALUE) return null;

    set[key] = entry;
  }

  const unset: string[] = [];

  for (const entry of removed) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > MAX_SECRET_NAME) {
      return null;
    }
    if (!isPlainKey(entry)) return null;

    unset.push(entry);
  }

  if (entries.length === 0 && unset.length === 0) return null;

  return { agentId, set, unset };
}

/** One experiment switch request, or `null`. */
function readExperimentRequest(
  value: unknown,
): { readonly id: string; readonly enabled: boolean } | null {
  const record = recordOf(value);

  if (record === null) return null;

  const id = idOf(record["id"]);
  const enabled = record["enabled"];

  return id === null || typeof enabled !== "boolean" ? null : { id, enabled };
}

/* ------------------------------------------------------------------------- */
/* Authorisation                                                             */
/* ------------------------------------------------------------------------- */

/**
 * Why one request may not proceed.
 *
 * The kind stays out of the page's visible failure on purpose: a caller learns
 * that it must re-read or that the pair is not this window's, not which internal
 * rule it tripped.
 */
type Verdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly phase: "read" | "save"; readonly detail: string };

/**
 * Check a scoped request against the pair and generation this process serves.
 *
 * @param scope the pair the request names
 * @param generation the generation it stamps, when the verb carries one
 * @param current the pair this window has bound
 * @param serving the generation this process is serving
 * @returns a verdict
 */
function scopedVerdict(
  scope: SettingsScope,
  generation: number | null,
  current: SettingsActionScope | null,
  serving: number,
): Verdict {
  if (current === null) {
    return { ok: false, phase: "read", detail: "no session is bound in this window" };
  }

  if (!sameScope(scope, current)) {
    return {
      ok: false,
      phase: "read",
      detail: "the request names a session this window is not showing",
    };
  }

  if (generation !== null && generation !== serving) {
    return {
      ok: false,
      phase: "read",
      detail: "the connection changed; the settings must be read again",
    };
  }

  return { ok: true };
}

/** The tracked sender's key, or a refusal. */
function senderOf(event: unknown): unknown {
  return typeof event === "object" && event !== null
    ? (event as { readonly sender?: unknown }).sender
    : null;
}
/** Write a refusal with the kind the action's own result would carry. */
function refused<T>(detail: string): Settled<T> {
  return refusal("read", detail);
}

/* ------------------------------------------------------------------------- */
/* The registrar                                                             */
/* ------------------------------------------------------------------------- */

/**
 * Register the settings channel.
 *
 * @param deps the actions, the sender ledger and the window's identity facts
 * @returns an idempotent disposer
 */
export function registerSettingsActionsIpc(deps: SettingsIpcDeps): () => void {
  deps.ipc.handle(SETTINGS_CHANNELS.invoke, async (event, raw): Promise<unknown> => {
    const sender = senderOf(event);
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) {
      deps.log?.("settings.sender-refused");
      return refused("the request did not come from a window this process tracks");
    }

    const envelope = recordOf(raw);

    if (envelope === null) return refused("the settings request is malformed");

    const action = envelope["action"];
    const request = envelope["request"];

    if (!isSettingsAction(action)) {
      return refused("the settings action is not one this build serves");
    }

    try {
      const claim = envelope["claim"];
      const readClaim = () =>
        claim === undefined
          ? undefined
          : typeof claim === "string"
            ? (deps.resolveClaim?.(sender, senderKey, claim) ?? null)
            : null;

      if (isCompactionSettingsAction(action)) {
        if (deps.compaction === undefined)
          return refused("the compaction settings are unavailable");

        const actions = deps.compaction(() => {
          const verified = readClaim();
          return (verified === undefined ? deps.currentScope() : verified)?.agentId ?? null;
        });
        return await runCompactionSettingsAction(actions, action, request);
      }

      return await dispatch(deps, action, request, readClaim());
    } catch {
      // No request body and no error text is put in the log. The action name is
      // enough to locate the failing verb, and a provider error can echo the
      // credential the caller typed.
      deps.log?.("settings.action-failed", { action });

      return refused("the settings action failed before it could answer");
    }
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(SETTINGS_CHANNELS.invoke);
  };
}

/**
 * Answer one decoded action.
 *
 * Kept separate from the handler so the refusal arms and the successful arms
 * read as one table rather than as a deeply nested try block.
 *
 * @param deps the actions and identity facts
 * @param action the closed verb name
 * @param request the unread body
 * @returns the action's own result
 */
async function dispatch(
  deps: SettingsIpcDeps,
  action: Exclude<SettingsActionName, "readCompactionSettings" | "writeCompactionSettings">,
  request: unknown,
  verified: SettingsActionScope | null | undefined,
): Promise<unknown> {
  const actions = deps.actions;
  const current = verified === undefined ? deps.currentScope() : verified;
  const access =
    verified === null || verified === undefined ? ([] as const) : ([verified] as const);
  const serving = deps.generation();

  // The vector-index family carries the same pair and generation fence as the
  // recall verbs, and its payloads are read by its own helper so this table stays
  // one line per verb family.
  if (isEmbeddingSettingsAction(action)) {
    return await runEmbeddingSettingsAction(
      actions.embedding,
      action,
      request,
      current,
      verified,
      serving,
    );
  }

  // The MCP-server and hooks-configuration family. Its payload is read by its own
  // helper -- the hooks request names a layer, never a path -- and the verbs it
  // calls apply the same pair and generation fence before any engine call.
  if (isMcpHooksSettingsAction(action)) {
    return await runMcpHooksSettingsAction(
      { mcpServers: actions.mcpServers, hooks: actions.hooks },
      action,
      request,
      verified,
    );
  }

  switch (action) {
    case "context": {
      const context: SettingsContext = { scope: current, generation: serving };

      return context;
    }

    case "readProviders":
    case "readModels":
    case "readAgents":
      return action === "readProviders"
        ? actions.readProviders()
        : action === "readModels"
          ? actions.readModels()
          : actions.readAgents();

    case "connectProvider": {
      const typed = readConnectRequest(request);

      return typed === null
        ? refusal("save", "the provider connection request is malformed")
        : actions.connectProvider(typed);
    }

    case "disconnectProvider": {
      const record = recordOf(request);
      const providerId = record === null ? null : idOf(record["providerId"]);

      return providerId === null
        ? refusal("save", "a provider id is required")
        : actions.disconnectProvider({ providerId });
    }

    case "createAgent": {
      const typed = readCreateRequest(request);

      return typed === null
        ? refusal("save", "the agent creation request is malformed")
        : actions.createAgent(typed);
    }

    case "writeAgentModel": {
      const record = recordOf(request);
      const agentId = record === null ? null : idOf(record["agentId"]);
      const modelHandle = record === null ? null : record["modelHandle"];

      if (agentId === null) return refusal("save", "an agent id is required");

      // The handle is the engine's own spelling from the catalogue this page
      // read. This boundary checks that it is one bounded non-empty string and
      // leaves the engine to say whether it names a model.
      if (typeof modelHandle !== "string" || modelHandle.trim() === "") {
        return refusal("save", "a model from the catalogue is required");
      }

      if (modelHandle.length > MAX_MODEL_HANDLE) {
        return refusal("save", "the model handle is longer than this page accepts");
      }

      return actions.writeAgentModel({ agentId, modelHandle });
    }

    case "readAllowAllNotice":
    case "dismissAllowAllNotice": {
      const record = recordOf(request);
      const agentId = record === null ? null : idOf(record["agentId"]);

      if (agentId === null) return refusal("read", "an agent id is required");

      if (current === null || current.agentId !== agentId) {
        return refusal("read", "the notice belongs to a session this window is not showing");
      }

      return action === "readAllowAllNotice"
        ? actions.readAllowAllNotice(agentId, ...access)
        : actions.dismissAllowAllNotice(agentId, ...access);
    }

    case "readSession": {
      const typed = readSessionRequest(request);

      if (typed === null) return refusal("read", "the session settings request is malformed");

      const verdict = scopedVerdict(typed.scope, typed.generation, current, serving);

      return verdict.ok
        ? actions.readSession(typed, ...access)
        : refusal(verdict.phase, verdict.detail);
    }

    case "writeCwd": {
      const typed = readCwdRequest(request);

      if (typed === null) return refusal("save", "the session settings request is malformed");

      const verdict = scopedVerdict(typed.scope, typed.generation, current, serving);

      return verdict.ok ? actions.writeCwd(typed, ...access) : refusal("save", verdict.detail);
    }

    case "writeToolset": {
      const typed = readToolsetRequest(request);

      if (typed === null) return refusal("save", "the session settings request is malformed");

      const verdict = scopedVerdict(typed.scope, typed.generation, current, serving);

      return verdict.ok ? actions.writeToolset(typed, ...access) : refusal("save", verdict.detail);
    }

    case "writePermissionMode": {
      const typed = readModeRequest(request);

      if (typed === null) return refusal("save", "the session settings request is malformed");

      const verdict = scopedVerdict(typed.scope, typed.generation, current, serving);

      return verdict.ok
        ? actions.writePermissionMode(typed, ...access)
        : refusal("save", verdict.detail);
    }

    case "readSecretNames": {
      const agentId = readAgentIdRequest(request);

      if (agentId === null) return refusal("read", "an agent id is required");

      // Secrets belong to an agent, and the page is mounted for one. An id from
      // another agent is refused here rather than being sent with a scope the
      // window is not drawing; the action checks it again after the answer.
      if (current === null || current.agentId !== agentId) {
        return refusal("read", "the secrets belong to an agent this window is not showing");
      }

      return actions.secrets.readSecrets(agentId);
    }

    case "applySecrets": {
      const typed = readSecretBatch(request);

      if (typed === null) return refusal("save", "the secret change request is malformed");

      if (current === null || current.agentId !== typed.agentId) {
        return refusal("save", "the secrets belong to an agent this window is not showing");
      }

      return actions.secrets.applySecrets(typed);
    }

    case "readExperiments":
      // Device-wide by contract: the switchboard carries no agent scope, so
      // there is no pair to compare. The action fences the connection
      // generation before and after its own read.
      return actions.experiments.readExperiments();

    case "setExperiment": {
      const typed = readExperimentRequest(request);

      return typed === null
        ? refusal("save", "the experiment change request is malformed")
        : actions.experiments.setExperiment(typed);
    }

    case "recallRead":
    case "recallSetEnabled":
    case "recallBuild":
    case "recallCancel": {
      const record = recordOf(request);
      const scope = record === null ? null : readRecallScope(record["scope"]);
      const generation = record === null ? null : generationOf(record["generation"]);

      if (scope === null || generation === null) {
        return {
          ok: false,
          error: { code: "invalid-scope", message: "a session pair and generation are required" },
        };
      }

      const verdict = scopedVerdict(scope, generation, current, serving);

      if (!verdict.ok) {
        return { ok: false, error: { code: "invalid-scope", message: verdict.detail } };
      }

      if (action === "recallRead") return actions.recallRead(scope, generation, ...access);

      if (action === "recallSetEnabled") {
        const enabled = record?.["enabled"];

        return typeof enabled === "boolean"
          ? actions.recallSetEnabled(scope, enabled, generation, ...access)
          : {
              ok: false,
              error: { code: "invalid-request", message: "a boolean switch is required" },
            };
      }

      if (action === "recallBuild") {
        const full = record?.["full"];
        const keep = record?.["keepAfterExit"];

        // The detach opt-in is optional, but a present value is judged here: the
        // body the core action receives is typed, so a stray string cannot reach
        // the wire as a truthy flag.
        if (keep !== undefined && typeof keep !== "boolean") {
          return {
            ok: false,
            error: {
              code: "invalid-request",
              message: "the keep-after-exit option must be a boolean",
            },
          };
        }

        return typeof full === "boolean"
          ? actions.recallBuild(
              scope,
              keep === true ? { full, keepAfterExit: true } : { full },
              generation,
              ...access,
            )
          : {
              ok: false,
              error: { code: "invalid-request", message: "a build option is required" },
            };
      }

      return actions.recallCancel(scope, generation, ...access);
    }

    // The passive-recall family. It reads and writes the lexical settings a
    // real turn consults, which is a different fact from the vector index's
    // switch above: the two must not be mixed behind one verb, or a page would
    // draw one switch as the other. The verbs validate the patch and the query
    // before naming a capability, so a malformed field is a refusal that cannot
    // have been sent.
    case "passiveRecallRead":
    case "passiveRecallWrite":
    case "passiveRecallNow": {
      const record = recordOf(request);
      const scope = record === null ? null : readRecallScope(record["scope"]);
      const generation = record === null ? null : generationOf(record["generation"]);

      if (scope === null || generation === null) {
        return {
          ok: false,
          error: { code: "invalid-scope", message: "a session pair and generation are required" },
        };
      }

      const verdict = scopedVerdict(scope, generation, current, serving);

      if (!verdict.ok) {
        return { ok: false, error: { code: "invalid-scope", message: verdict.detail } };
      }

      const verbs = actions.passiveRecall(scope.agentId);

      if (action === "passiveRecallRead") return verbs.read(scope);

      if (action === "passiveRecallWrite") {
        const patch = record?.["patch"];

        return patch === undefined
          ? {
              ok: false,
              error: { code: "invalid-request", message: "a settings patch is required" },
            }
          : verbs.write(scope, patch);
      }

      const query = record?.["query"];

      return typeof query === "string"
        ? verbs.now(scope, query)
        : { ok: false, error: { code: "invalid-request", message: "a recall query is required" } };
    }

    // The transcript-index build (`/recall build`). It answers a pass summary,
    // not a switch, and it rebuilds the lexical corpus rather than the vector
    // index above: one word for one index. The same claim and generation fence
    // applies, and a malformed budget is refused before the engine is reached.
    case "recallBuildCorpus": {
      const record = recordOf(request);
      const scope = record === null ? null : readRecallScope(record["scope"]);
      const generation = record === null ? null : generationOf(record["generation"]);

      if (scope === null || generation === null) {
        return {
          ok: false,
          error: { code: "invalid-scope", message: "a session pair and generation are required" },
        };
      }

      const verdict = scopedVerdict(scope, generation, current, serving);

      if (!verdict.ok) {
        return { ok: false, error: { code: "invalid-scope", message: verdict.detail } };
      }

      const rawTimeout = record === null ? undefined : record["timeoutMs"];
      let timeoutMs: number | undefined;

      if (rawTimeout !== undefined) {
        if (typeof rawTimeout !== "number" || !Number.isSafeInteger(rawTimeout) || rawTimeout < 0) {
          return {
            ok: false,
            error: {
              code: "invalid-request",
              message:
                "the transcript index build budget must be a non-negative whole number of milliseconds",
            },
          };
        }
        timeoutMs = rawTimeout;
      }

      return actions.recallCorpus(scope.agentId).build(scope, timeoutMs);
    }

    case "hiddenList":
    case "hiddenRead": {
      const record = recordOf(request);
      const agentId = record === null ? null : idOf(record["agentId"]);
      const generation = record === null ? null : generationOf(record["generation"]);

      if (agentId === null || generation === null) {
        return {
          ok: false,
          error: { code: "invalid-request", message: "an agent id and generation are required" },
        };
      }

      // Hidden records are other conversations of the active agent, so their id
      // is deliberately not compared with the live conversation. The agent and
      // the generation are the boundary; the shared read proves the record is a
      // hidden record of that agent.
      if (current === null || current.agentId !== agentId) {
        return {
          ok: false,
          error: { code: "invalid-scope", message: "the records belong to another agent" },
        };
      }

      const verdict = scopedVerdict(current, generation, current, serving);

      if (!verdict.ok) {
        return { ok: false, error: { code: "invalid-scope", message: verdict.detail } };
      }

      if (action === "hiddenList") return actions.hiddenList(agentId, generation, ...access);

      const conversationId = record === null ? null : idOf(record["conversationId"]);

      return conversationId === null
        ? {
            ok: false,
            error: { code: "invalid-request", message: "a conversation id is required" },
          }
        : actions.hiddenRead(agentId, conversationId, generation, ...access);
    }

    case "bindAgent": {
      const record = recordOf(request);
      const agentId = record === null ? null : idOf(record["agentId"]);

      if (agentId === null) return refusal("save", "an agent id is required");

      const bound = await actions.bindAgent(agentId);

      // The renderer's openComposer seam reads `detail`; unlike the page verbs,
      // this reply is not a `Settled` value and must not be wrapped in one.
      return bound.ok ? { ok: true, pair: bound.pair } : { ok: false, detail: bound.detail };
    }
  }

  return refusal("read", "the settings action is not one this build serves");
}
