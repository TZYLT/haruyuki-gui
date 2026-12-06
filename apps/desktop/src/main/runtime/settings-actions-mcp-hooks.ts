/**
 * The desktop's MCP-server and hooks-configuration settings verbs.
 *
 * ## Why this is a module of its own
 *
 * The settings action module already owns the connection, the pair guards and the
 * projections, and it is at the file-size limit. These five verbs are one more
 * group over the same connection, so they live here with their own fence and
 * their own projection instead of widening that module.
 *
 * ## What is composed, and what is not
 *
 * The shared actions `createMcpServers` and `createHooksConfig` already own the
 * decoding, the write-back and the refusal classification; this module supplies
 * the command port and nothing else. It never names a capability, never builds a
 * path (a hooks request names one of the engine's three layers and no location),
 * and never runs, tests or previews a hook. Whether the reader agreed to a hook
 * that will run later is the host UI's decision, taken before the save reaches
 * this module.
 *
 * ## The reveal reads the basket, not the engine
 *
 * The list a read returns carries `env` and `headers` verbatim; masking them is
 * the surface's display rule. A reveal therefore has nothing new to ask: the
 * values it shows are the ones this connection already received. This module
 * keeps that one answer per agent as a display basket, replaced by every read and
 * every write's read-back (including a refusal's, which carries the list the
 * engine still holds), and refuses a reveal for a connection that has not read
 * the list. No engine call is made by the reveal, and no value is rewritten on
 * the way in or out, so an untouched secret reaches a later save exactly as it
 * was stored.
 *
 * ## The fence is the same one every settings verb crosses
 *
 * A request names the pair the page draws and the generation it was issued on.
 * This module refuses one whose pair or generation is not the pair or connection
 * this window is serving before any engine call is attempted: the shared actions
 * would happily address another agent over this connection, and the authority to
 * do that is this process's, not the page's. The optional `verified` pair is what
 * a presented claim resolved to, so a claim that exists but does not verify
 * (`null`) refuses even when the window's current pair happens to match.
 */

import {
  createHooksConfig,
  createMcpServers,
  isHooksConfigScope,
  type CommandRequest,
  type CommandResult,
  type HooksConfigScope,
  type HooksLayerConfig,
  type McpServerConfig,
} from "@haruyuki/core";
import type { SettingsFailure } from "@haruyuki/ui";

import type { SettingsRevealedSecret, SettingsScope } from "../../shared/channels/settings.js";

/** The port both shared action families need: one command round trip. */
export type McpHooksCommandPort = (request: CommandRequest) => Promise<CommandResult>;

/** What this module needs from the process that owns it. */
export interface McpHooksVerbDeps {
  /** The live command dispatcher, already shaped as the engine client's port. */
  readonly send: McpHooksCommandPort;
  /** The connection generation this process is serving. */
  readonly generation: () => number;
  /** The pair this window currently shows, or `null` before one is bound. */
  readonly currentScope: () => SettingsScope | null;
}

/**
 * One answer, with the store's truth beside a refusal.
 *
 * The page's own `Settled` shape is the value arm and the failure arm; `stored`
 * is what the engine still holds when the operation failed and is `null` when no
 * readable answer came back. A surface may ignore it -- the page's draft already
 * stands -- but the display basket uses it, and a caller learns the refusal did
 * not replace anything.
 */
export type McpHooksAnswer<T, Stored> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: SettingsFailure; readonly stored: Stored | null };

/** What one failed MCP operation says: the engine's sentence when it gave one. */
function mcpFailureOf(
  phase: SettingsFailure["phase"],
  error: { readonly detail: string; readonly engineText: string | null },
): SettingsFailure {
  return { phase, detail: error.engineText ?? error.detail };
}

/**
 * The MCP verbs, channel-shaped.
 *
 * Each names the pair and generation it is called under, because the page's own
 * group has no place for them: the renderer stamps the pair it draws, and this
 * process compares it with the one it actually bound.
 */
export interface McpServerVerbSet {
  readonly readServers: (
    scope: SettingsScope,
    generation: number,
    verified?: SettingsScope | null,
  ) => Promise<McpHooksAnswer<readonly McpServerConfig[], readonly McpServerConfig[]>>;
  readonly saveServers: (
    scope: SettingsScope,
    servers: readonly McpServerConfig[],
    generation: number,
    verified?: SettingsScope | null,
  ) => Promise<McpHooksAnswer<readonly McpServerConfig[], readonly McpServerConfig[]>>;
  readonly revealSecrets: (
    scope: SettingsScope,
    server: string,
    generation: number,
    verified?: SettingsScope | null,
  ) => Promise<McpHooksAnswer<readonly SettingsRevealedSecret[], readonly McpServerConfig[]>>;
}

/** The hooks verbs, channel-shaped for the same reason. */
export interface HooksVerbSet {
  readonly readConfig: (
    scope: SettingsScope,
    layer: HooksConfigScope,
    generation: number,
    verified?: SettingsScope | null,
  ) => Promise<McpHooksAnswer<HooksLayerConfig, HooksLayerConfig>>;
  readonly saveConfig: (
    scope: SettingsScope,
    layer: HooksConfigScope,
    hooks: HooksLayerConfig,
    generation: number,
    verified?: SettingsScope | null,
  ) => Promise<McpHooksAnswer<HooksLayerConfig, HooksLayerConfig>>;
}

/** The two groups the settings action module spreads into its own action set. */
export interface McpHooksVerbSet {
  readonly mcpServers: McpServerVerbSet;
  readonly hooks: HooksVerbSet;
}

/** The pair a claim resolved, or the pair this window shows when none was sent. */
function expectedScope(
  deps: McpHooksVerbDeps,
  verified: SettingsScope | null | undefined,
): SettingsScope | null {
  return verified === undefined ? deps.currentScope() : verified;
}

/**
 * Refuse a request this window is not the right one to answer, before any send.
 *
 * @param deps the generation and pair this process serves
 * @param scope the pair the request names
 * @param generation the generation it stamps
 * @param phase the failure's phase, which decides the wording a surface draws
 * @param verified the pair a presented claim resolved to; `null` for a refused one
 * @returns the refusal, or `null` when the request may proceed
 */
function fenceOf(
  deps: McpHooksVerbDeps,
  scope: SettingsScope,
  generation: number,
  phase: SettingsFailure["phase"],
  verified: SettingsScope | null | undefined,
): SettingsFailure | null {
  const expected = expectedScope(deps, verified);

  if (
    expected === null ||
    expected.agentId !== scope.agentId ||
    expected.conversationId !== scope.conversationId
  ) {
    return {
      phase,
      detail: "the requested conversation or connection is no longer active",
    };
  }

  if (deps.generation() !== generation) {
    return {
      phase,
      detail: "the connection changed; the settings must be read again",
    };
  }

  return null;
}

/** One stored list, as the read swallowed it, for the reveal to answer from. */
interface SecretBasket {
  /** The generation the list was read on; another generation is another answer. */
  readonly generation: number;
  readonly servers: readonly McpServerConfig[];
}

/** One hook's secret pairs: the environment for `stdio`, the headers otherwise. */
function secretsOf(server: McpServerConfig): readonly SettingsRevealedSecret[] {
  const pairs =
    server.transport === "stdio"
      ? Object.entries(server.env ?? {})
      : Object.entries(server.headers ?? {});

  return pairs.map(([key, value]) => ({ key, value }));
}

/**
 * Build the two verb groups over one connection.
 *
 * @param deps the command port and the identity facts this process serves
 * @returns the MCP and hooks groups, sharing one display basket
 */
export function createMcpHooksVerbs(deps: McpHooksVerbDeps): McpHooksVerbSet {
  /** The last list each agent was read on this connection. Display only. */
  const baskets = new Map<string, SecretBasket>();

  /** Replace one agent's basket with the list the engine just reported. */
  const remember = (
    agentId: string,
    generation: number,
    servers: readonly McpServerConfig[],
  ): void => {
    baskets.set(agentId, { generation, servers });
  };

  const mcpActionsFor = (agentId: string) => createMcpServers({ agentId, send: deps.send });

  const hooksActionsFor = () => createHooksConfig({ send: deps.send });

  const mcpServers: McpServerVerbSet = {
    async readServers(scope, generation, verified) {
      const refusal = fenceOf(deps, scope, generation, "read", verified);
      const known = baskets.get(scope.agentId) ?? null;

      if (refusal !== null) return { ok: false, failure: refusal, stored: known?.servers ?? null };

      const result = await mcpActionsFor(scope.agentId).read(scope.agentId);

      if (result.ok) {
        remember(scope.agentId, generation, result.value);

        return { ok: true, value: result.value };
      }

      if (result.returned !== null) remember(scope.agentId, generation, result.returned);

      return {
        ok: false,
        failure: mcpFailureOf("read", result.error),
        stored: result.returned,
      };
    },

    async saveServers(scope, servers, generation, verified) {
      const refusal = fenceOf(deps, scope, generation, "save", verified);

      if (refusal !== null) {
        const known = baskets.get(scope.agentId);

        return { ok: false, failure: refusal, stored: known?.servers ?? null };
      }

      const result = await mcpActionsFor(scope.agentId).write(scope.agentId, servers);

      // A save answers the list the engine read back, so that answer is the
      // basket's new content; a refusal carries the list still stored, which is
      // the same rule applied to a write that did not replace anything.
      if (result.ok) {
        remember(scope.agentId, generation, result.value);

        return { ok: true, value: result.value };
      }

      if (result.returned !== null) remember(scope.agentId, generation, result.returned);

      return {
        ok: false,
        failure: mcpFailureOf("save", result.error),
        stored: result.returned,
      };
    },

    async revealSecrets(scope, server, generation, verified) {
      const refusal = fenceOf(deps, scope, generation, "read", verified);
      const known = baskets.get(scope.agentId);

      if (refusal !== null) return { ok: false, failure: refusal, stored: known?.servers ?? null };

      // A reveal is a display step over a list this connection already read. A
      // basket from another generation is another connection's answer, so the
      // page is told to read again rather than shown values from before it.
      if (known === undefined || known.generation !== generation) {
        return {
          ok: false,
          failure: {
            phase: "read",
            detail: "the server list has not been read on this connection; read it first",
          },
          stored: null,
        };
      }

      const entry = known.servers.find((candidate) => candidate.name === server);

      if (entry === undefined) {
        return {
          ok: false,
          failure: {
            phase: "read",
            detail: "the stored list has no server by that name",
          },
          stored: known.servers,
        };
      }

      return { ok: true, value: secretsOf(entry) };
    },
  };

  const hooks: HooksVerbSet = {
    async readConfig(scope, layer, generation, verified) {
      const refusal = fenceOf(deps, scope, generation, "read", verified);

      if (refusal !== null) return { ok: false, failure: refusal, stored: null };

      // The union already says which three layers exist; this check is here
      // because a layer can arrive as data from a form or a route.
      if (!isHooksConfigScope(layer)) {
        return {
          ok: false,
          failure: {
            phase: "read",
            detail: "the hooks scope must be user, project or project-local",
          },
          stored: null,
        };
      }

      const result = await hooksActionsFor().read(layer);

      return result.ok
        ? { ok: true, value: result.value }
        : {
            ok: false,
            failure: { phase: "read", detail: result.error.detail },
            stored: result.stored,
          };
    },

    async saveConfig(scope, layer, hooksConfig, generation, verified) {
      const refusal = fenceOf(deps, scope, generation, "save", verified);

      if (refusal !== null) return { ok: false, failure: refusal, stored: null };

      if (!isHooksConfigScope(layer)) {
        return {
          ok: false,
          failure: {
            phase: "save",
            detail: "the hooks scope must be user, project or project-local",
          },
          stored: null,
        };
      }

      const result = await hooksActionsFor().write(layer, hooksConfig);

      // A refused write carries the layer still stored: the refusal is classified
      // by the shared action into a sentence that names no path, which is the
      // sentence this surface owns rather than the engine's own text.
      return result.ok
        ? { ok: true, value: result.value }
        : {
            ok: false,
            failure: { phase: "save", detail: result.error.detail },
            stored: result.stored,
          };
    },
  };

  return { mcpServers, hooks };
}
