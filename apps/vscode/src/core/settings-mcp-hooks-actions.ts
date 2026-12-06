/**
 * The core child's MCP server and hook configuration actions.
 *
 * ## Why this is its own module
 *
 * The settings host already answers the page's provider, model, agent, session,
 * recall, hidden-record, usage, secret, experiment, compaction and vector-index
 * verbs. MCP servers and hooks arrived later as two more groups over the same
 * command port: five verbs with their own payloads and their own read-back
 * rules. Keeping them beside the rest would make one switch answer nine
 * questions; this module owns the new group and the host keeps one call site.
 *
 * ## What it composes, and what it does not add
 *
 * The two shared factories are the whole protocol: `createMcpServers` reads and
 * replaces one agent's stored list, `createHooksConfig` reads and replaces one
 * stored layer by scope. Neither connects a server, starts a process, runs a
 * hook or resolves a command: saving is configuration only, and an answer here
 * is never evidence that a server is reachable or that a hook does anything.
 * This module adds the child's two fences and the projection onto the page's
 * settled shape. It caches nothing: every request composes its actions afresh,
 * so no list or layer is remembered across a connection.
 *
 * ## The two fences
 *
 * A page request can outlive the surface it was made for. Every verb is refused
 * before a command leaves when it is stamped with a connection generation this
 * child no longer serves, and an MCP verb is refused when it names an agent other
 * than the pair this document is bound to. The host checks the same two facts
 * before forwarding; this module re-checks them because the wire is text and the
 * document cannot be assumed to be the build that shipped.
 *
 * ## Secrets travel verbatim, and are never masked here
 *
 * Environment variables and request headers are values, not a presentation
 * problem: masking is the page's display rule, and a masked placeholder in a
 * save request would overwrite the stored token. The list a caller read is
 * returned exactly as the engine answered it, and the save forwards the caller's
 * list unchanged, so the only way a secret changes is that the caller changed it.
 *
 * ## Hooks layers cannot be classified before a write
 *
 * The hooks read contract states no writability field: the engine resolves a
 * layer from its own home and listener working directory, and which files it may
 * write is only known when it tries. This child therefore states no read-only
 * layer ({@link HOOKS_LAYERS_WITH_KNOWN_ACCESS} is empty) and every layer is
 * offered as writable; a save the engine cannot perform answers its classified
 * refusal (`permission`, `read-only`, `path` or `unknown`), which the page shows
 * while keeping the draft. A refusal is never repaired into a silent success.
 */

import {
  createHooksConfig,
  createMcpServers,
  ENGINE_CLIENT_ERROR_CODES,
  isHooksConfigScope,
  type CommandCall,
  type CommandErrorCode,
  type CommandReply,
  type CommandRequest,
  type CommandResult,
  type EngineClientErrorCode,
  type HooksConfigActions,
  type HooksConfigResult,
  type HooksConfigScope,
  type HooksLayerConfig,
  type McpServerConfig,
  type McpServersResult,
} from "@haruyuki/core";
import type { SettingsFailurePhase, Settled } from "@haruyuki/ui";

/** The action names this module answers, as a runtime list. */
export const MCP_HOOKS_SETTINGS_ACTION_NAMES = [
  "readMcpServers",
  "saveMcpServers",
  "revealMcpSecrets",
  "readHooksConfig",
  "saveHooksConfig",
] as const;

/** One MCP or hook configuration verb this module answers. */
export type McpHooksSettingsActionName = (typeof MCP_HOOKS_SETTINGS_ACTION_NAMES)[number];

/** Whether a name belongs to this family. */
export function isMcpHooksSettingsActionName(action: string): action is McpHooksSettingsActionName {
  return (MCP_HOOKS_SETTINGS_ACTION_NAMES as readonly string[]).includes(action);
}

/**
 * The hook layers whose writability this child can state before a save.
 *
 * Empty, and deliberately so: the engine resolves each layer from its own home
 * and listener working directory, and the read reply carries no access field.
 * A caller therefore offers every layer as writable and treats the engine's
 * classified refusal as the only statement about access.
 */
export const HOOKS_LAYERS_WITH_KNOWN_ACCESS: readonly HooksConfigScope[] = [];

/** Longest id this module forwards; the shared actions bound it again. */
const MAX_ID = 256;

/** The client codes, as a set, so a command-layer code can be told apart. */
const ENGINE_CODES: ReadonlySet<string> = new Set<string>(ENGINE_CLIENT_ERROR_CODES);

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

/** A non-negative safe integer, or `null`. */
function generationOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** One page failure with a fixed or already-redacted sentence. */
function failure<T>(phase: SettingsFailurePhase, detail: string): Settled<T> {
  return { ok: false, failure: { phase, detail } };
}

/**
 * Map one command-layer failure onto an engine client code.
 *
 * The command layer's own five codes describe a call that never reached the
 * engine. They are reported as `SEND_FAILED` beside their sentence: the one
 * branch the shared actions take on the code is `REJECTED`, and none of these
 * five is a refusal by the engine. A genuine client code is passed through so a
 * timeout is still a timeout.
 *
 * @param code the reply's code
 * @returns the client code to report
 */
function engineCodeOf(code: CommandErrorCode): EngineClientErrorCode {
  return ENGINE_CODES.has(code) ? (code as EngineClientErrorCode) : "SEND_FAILED";
}

/**
 * Carry one command request over the child's command port.
 *
 * The shared factories take the engine client's `Channel`-shaped port; the child
 * owns the command envelope. This adapter is the only translation between them:
 * it builds the call, invents nothing in the body and turns every reply arm into
 * a `CommandResult`, because a rejection would break the factories' contract that
 * every failure is an answer.
 *
 * @param invoke the child's validated command port
 * @param request the capability, body and optional runtime scope
 * @returns the reply as the channel-shaped result
 */
async function commandResultOf(
  invoke: (call: CommandCall) => Promise<CommandReply>,
  request: CommandRequest,
): Promise<CommandResult> {
  let reply: CommandReply;

  try {
    reply = await invoke({
      capability: request.capability,
      body: request.body as Record<string, unknown>,
      ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
    });
  } catch {
    return {
      ok: false,
      error: { code: "SEND_FAILED", detail: "the command port threw instead of answering" },
    };
  }

  if (reply.ok) {
    // A request/reply capability that answered only "accepted" left no value to
    // read back, so it is a malformed answer rather than an empty one.
    if (reply.completion !== "answered") {
      return {
        ok: false,
        error: {
          code: "MALFORMED_RESPONSE",
          detail: "the command was only accepted, so there is no answer to read",
        },
      };
    }

    return { ok: true, data: reply.data, raw: reply };
  }

  return {
    ok: false,
    error: {
      code: engineCodeOf(reply.code),
      detail: reply.detail ?? "the command failed without a detail",
      ...(reply.engineText === undefined ? {} : { engineText: reply.engineText }),
    },
  };
}

/** The MCP actions for one bound agent, over the child's command port. */
function mcpActionsOf(
  invoke: (call: CommandCall) => Promise<CommandReply>,
  agentId: string,
): ReturnType<typeof createMcpServers> {
  return createMcpServers({
    agentId,
    send: (request) => commandResultOf(invoke, request),
  });
}

/** The hooks actions, over the child's command port. */
function hooksActionsOf(invoke: (call: CommandCall) => Promise<CommandReply>): HooksConfigActions {
  return createHooksConfig({ send: (request) => commandResultOf(invoke, request) });
}

/**
 * Project one MCP answer onto the page's settled shape.
 *
 * The value is the list the engine reported, passed through by reference: the
 * shared action already decoded it and masking is not this layer's rule. A
 * failure keeps the child's sentence; the refusal's still-stored list has no
 * slot in this shape, and the page keeps its own draft instead.
 *
 * @param result the shared action's answer
 * @param phase the phase a failure belongs to
 * @returns the page's settled answer
 */
function mcpSettled<T>(result: McpServersResult<T>, phase: SettingsFailurePhase): Settled<T> {
  return result.ok ? { ok: true, value: result.value } : failure(phase, result.error.detail);
}

/**
 * Project one hooks answer onto the page's settled shape.
 *
 * The sentence is the shared action's fixed one: the engine's own refusal text
 * can name the resolved layer path and is classified rather than repeated.
 *
 * @param result the shared action's answer
 * @param phase the phase a failure belongs to
 * @returns the page's settled answer
 */
function hooksSettled(
  result: HooksConfigResult<HooksLayerConfig>,
  phase: SettingsFailurePhase,
): Settled<HooksLayerConfig> {
  return result.ok ? { ok: true, value: result.value } : failure(phase, result.error.detail);
}

/** What a runner needs from the child's lifetime. */
export interface McpHooksSettingsRunnerDeps {
  /** The child's validated command port, forwarded from the settings host. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The connection generation this child serves. */
  readonly generation: () => number;
  /** The pair this document is bound to, or `null` before one is confirmed. */
  readonly scope: () => { readonly agentId: string; readonly conversationId: string } | null;
}

/**
 * Build the child's MCP and hooks runner.
 *
 * @param deps the command port and the child's identity facts
 * @returns a function that answers one MCP or hook verb, or `undefined` when the
 *   action belongs to another arm of the host's switch
 */
export function createMcpHooksSettingsRunner(
  deps: McpHooksSettingsRunnerDeps,
): (action: string, params: unknown) => Promise<unknown | undefined> {
  return (action, params) => runMcpHooksSettingsAction(deps, action, params);
}

/**
 * Run one MCP or hook configuration action, or report that this module does not
 * own it.
 *
 * @param deps the command port and the child's identity facts
 * @param action the validated action name
 * @param params the action's unread parameters
 * @returns the page value, or `undefined` when the action belongs to another arm
 */
export async function runMcpHooksSettingsAction(
  deps: McpHooksSettingsRunnerDeps,
  action: string,
  params: unknown,
): Promise<unknown | undefined> {
  if (!isMcpHooksSettingsActionName(action)) return undefined;

  const record = objectOf(params);

  // The phase a refusal belongs to: a read stays a read, and every other verb
  // (a save, a reveal) is part of the write path the reader asked for.
  const phase: SettingsFailurePhase =
    action === "readMcpServers" || action === "readHooksConfig" ? "read" : "save";

  if (record === null) {
    return failure(phase, "The MCP and hook settings request could not be read.");
  }

  const generation = generationOf(record["generation"]);

  if (generation === null || generation !== deps.generation()) {
    return failure(phase, "The connection changed; reload the settings and try again.");
  }

  switch (action) {
    case "readMcpServers":
    case "saveMcpServers":
    case "revealMcpSecrets":
      return runMcpAction(deps, action, record);

    case "readHooksConfig":
    case "saveHooksConfig":
      return runHooksAction(deps, action, record);
  }
}

/**
 * Refuse an MCP request that is not for the pair this document is bound to.
 *
 * @param deps the child's identity facts
 * @param agentId the agent the request named
 * @returns the refusal, or the agent id to forward
 */
function boundAgentOf(
  deps: McpHooksSettingsRunnerDeps,
  agentId: string | null,
):
  | { readonly ok: true; readonly agentId: string }
  | { readonly ok: false; readonly detail: string } {
  if (agentId === null) {
    return { ok: false, detail: "An agent is required to read MCP servers." };
  }

  const scope = deps.scope();

  if (scope === null) {
    return { ok: false, detail: "This settings page is not bound to an agent yet." };
  }

  if (scope.agentId !== agentId) {
    return { ok: false, detail: "This settings page is not bound to that agent." };
  }

  return { ok: true, agentId };
}

/**
 * Run one of the three MCP server verbs.
 *
 * @param deps the command port and the child's identity facts
 * @param action the validated verb
 * @param record the request's parameters
 * @returns the page's answer
 */
async function runMcpAction(
  deps: McpHooksSettingsRunnerDeps,
  action: "readMcpServers" | "saveMcpServers" | "revealMcpSecrets",
  record: Record<string, unknown>,
): Promise<Settled<unknown>> {
  const bound = boundAgentOf(deps, idOf(record["agentId"]));

  if (!bound.ok) return failure(action === "readMcpServers" ? "read" : "save", bound.detail);

  const actions = mcpActionsOf(deps.invoke, bound.agentId);
  const phase: SettingsFailurePhase = action === "readMcpServers" ? "read" : "save";

  if (action === "readMcpServers") {
    return mcpSettled(await actions.read(bound.agentId), phase);
  }

  if (action === "saveMcpServers") {
    const servers = record["servers"];

    // The shared action validates the list's every field and refuses a malformed
    // one before sending; a non-array here is refused with the page's sentence.
    if (!Array.isArray(servers)) {
      return failure("save", "An MCP server list is required to save.");
    }

    return mcpSettled(
      await actions.write(bound.agentId, servers as readonly McpServerConfig[]),
      phase,
    );
  }

  const name = idOf(record["server"]);

  if (name === null) {
    return failure("read", "A server name is required to reveal its secrets.");
  }

  const stored = await actions.read(bound.agentId);

  if (!stored.ok) return failure("read", stored.error.detail);

  const server = stored.value.find((entry) => entry.name === name);

  if (server === undefined) {
    return failure("read", "The stored MCP server list has no server with that name.");
  }

  const pairs =
    server.transport === "stdio"
      ? Object.entries(server.env ?? {})
      : Object.entries(server.headers ?? {});

  return { ok: true, value: pairs.map(([key, value]) => ({ key, value })) };
}

/**
 * Run one of the two hooks verbs.
 *
 * @param deps the command port and the child's identity facts
 * @param action the validated verb
 * @param record the request's parameters
 * @returns the page's answer
 */
async function runHooksAction(
  deps: McpHooksSettingsRunnerDeps,
  action: "readHooksConfig" | "saveHooksConfig",
  record: Record<string, unknown>,
): Promise<Settled<HooksLayerConfig>> {
  const layer = record["layer"];

  if (!isHooksConfigScope(layer)) {
    return failure("read", "A hooks layer must be user, project or project-local.");
  }

  const actions = hooksActionsOf(deps.invoke);

  if (action === "readHooksConfig") {
    return hooksSettled(await actions.read(layer), "read");
  }

  const hooks = objectOf(record["hooks"]);

  if (hooks === null) {
    return failure("save", "A hooks layer is required to save.");
  }

  return hooksSettled(await actions.write(layer, hooks as unknown as HooksLayerConfig), "save");
}
