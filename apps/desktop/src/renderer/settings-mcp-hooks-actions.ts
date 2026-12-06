/**
 * The desktop's MCP-server and hooks-configuration groups for the shared
 * settings page.
 *
 * ## Why the pair is captured here
 *
 * The page's two groups are pairs of `read` and `save` verbs that name an agent
 * or a layer but not a session. This shell's channel requires every settings
 * request to state the pair it was drawn for and the connection generation it
 * was issued on, so the host closes over the pair it is drawing and stamps each
 * request with it. A pair change re-renders the host, which rebuilds these
 * groups; a request composed against the old pair is refused by the main process
 * rather than retargeted.
 *
 * ## Why the confirmation is a native modal
 *
 * Storing a hook is configuration, and nothing here runs it -- but the host user
 * is the one who decides whether a hook may be stored, so the shared section
 * asks this host before a save and sends nothing when the answer is no. The
 * question is shown by the window's own modal (`window.confirm`, which Electron
 * renders as a native dialog) and never by an inline hint: a hint is a sentence
 * the reader can scroll past, and the answer has to be a decision. A window that
 * cannot raise the modal, or a host that answered nothing, declines.
 *
 * ## Why the reveal is not re-masked
 *
 * The MCP list crosses this bridge with `env` and `headers` verbatim, and the
 * page keeps that value as its draft so an untouched row is written back
 * unchanged. Masking is the section's drawing rule; this adapter therefore never
 * rewrites a secret value on the way out of a read or a reveal.
 */

import type { SettingsPageActions, Settled } from "@haruyuki/ui";

import type { SettingsScope } from "../shared/bridge.js";
import type {
  HooksReadConfigRequest,
  HooksSaveConfigRequest,
  HooksSettingsActionName,
  McpReadServersRequest,
  McpRevealSecretsRequest,
  McpSaveServersRequest,
  McpSettingsActionName,
} from "../shared/channels/settings.js";
import { invokeSettingsAction, type SettingsActionsBridge } from "./settings-actions.js";

/** The page's MCP group. The page contract owns the fields this file injects. */
type McpServersGroup = NonNullable<SettingsPageActions["mcpServers"]>;

/** The page's hooks group, for the same reason. */
type HooksGroup = NonNullable<SettingsPageActions["hooks"]>;

/** The question the shared section asks before it stores a layer. */
type HooksConfirmRequest = Parameters<HooksGroup["confirm"]>[0];

/** One of the engine's three stored layers. */
type HooksLayer = Parameters<HooksGroup["readConfig"]>[0];

/** The channel verbs these two groups compose. */
type ChannelAction = McpSettingsActionName | HooksSettingsActionName;

/** The window's modal answer: `true` stores the layer, `false` stores nothing. */
export type NativeConfirm = (message: string) => boolean;

/** What the host must supply to build the two groups. */
export interface McpHooksActionDeps {
  /** The preload surface, or `undefined` when it did not load. */
  readonly bridge: SettingsActionsBridge | undefined;
  /** The pair the page is drawing, or `null` before one is bound. */
  readonly scope: SettingsScope | null;
  /** The connection generation the page was given. */
  readonly generation: number;
  /** The modal this host raises; defaults to the window's own. */
  readonly confirm?: NativeConfirm;
}

/**
 * The page's two groups, present only once a pair exists.
 *
 * Without a pair the main process would refuse every verb with "no session is
 * bound", so the host omits both groups and the page draws no route rather than
 * a route that can only fail.
 */
export interface DesktopMcpHooksActions {
  readonly mcpServers?: McpServersGroup;
  readonly hooks?: HooksGroup;
}

/** The label a confirmation uses for one layer. */
const LAYER_LABELS: Readonly<Record<HooksLayer, string>> = {
  user: "user",
  project: "project",
  "project-local": "project local",
};

/** A settled failure in the page's own shape. */
function failure<T>(phase: "read" | "save", detail: string): Settled<T> {
  return { ok: false, failure: { phase, detail } };
}

/** The message of a caught value, without rewriting it. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The question a hooks save asks, and what the save would change. */
export function hooksConfirmMessage(request: HooksConfirmRequest): string {
  const changes: string[] = [];

  if (request.changes.added > 0) {
    changes.push(`${String(request.changes.added)} added`);
  }

  if (request.changes.removed > 0) {
    changes.push(`${String(request.changes.removed)} removed`);
  }

  if (request.changes.disabledChanged) {
    changes.push("the layer's disabled flag changes");
  }

  const summary = changes.length === 0 ? "No entries change." : `${changes.join(", ")}.`;

  return [
    `Save the ${LAYER_LABELS[request.layer]} hooks layer?`,
    summary,
    "This stores configuration only; no hook runs now.",
  ].join("\n\n");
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

/**
 * Build the page's two groups over one bridge and one pair.
 *
 * @param deps the bridge, the pair, the generation and the modal
 * @returns the groups, or `{}` before a pair is bound
 */
export function createMcpHooksActions(deps: McpHooksActionDeps): DesktopMcpHooksActions {
  const { scope } = deps;

  if (scope === null) return {};

  const confirm = deps.confirm ?? windowConfirm;

  /** Carry one settled verb, folding a rejected transport into its failure arm. */
  const settle = async <T>(
    phase: "read" | "save",
    action: ChannelAction,
    body: unknown,
  ): Promise<Settled<T>> => {
    try {
      return await invokeSettingsAction<Settled<T>>(deps.bridge, action, body);
    } catch (error: unknown) {
      return failure(phase, messageOf(error));
    }
  };

  const mcpServers: McpServersGroup = {
    readServers: (agentId: string) => {
      if (agentId !== scope.agentId) {
        return Promise.resolve(failure("read", "the server list belongs to another agent"));
      }

      const body: McpReadServersRequest = { scope, generation: deps.generation };

      return settle("read", "mcpReadServers", body);
    },

    saveServers: (request) => {
      if (request.agentId !== scope.agentId) {
        return Promise.resolve(failure("save", "the server list belongs to another agent"));
      }

      const body: McpSaveServersRequest = {
        scope,
        generation: deps.generation,
        servers: request.servers,
      };

      return settle("save", "mcpSaveServers", body);
    },

    revealSecrets: (request) => {
      if (request.agentId !== scope.agentId) {
        return Promise.resolve(failure("read", "the server list belongs to another agent"));
      }

      const body: McpRevealSecretsRequest = {
        scope,
        generation: deps.generation,
        server: request.server,
      };

      return settle("read", "mcpRevealSecrets", body);
    },
  };

  const hooks: HooksGroup = {
    readConfig: (layer: HooksLayer) => {
      const body: HooksReadConfigRequest = { scope, generation: deps.generation, layer };

      return settle("read", "hooksReadConfig", body);
    },

    saveConfig: (request) => {
      const body: HooksSaveConfigRequest = {
        scope,
        generation: deps.generation,
        layer: request.layer,
        hooks: request.hooks,
      };

      return settle("save", "hooksSaveConfig", body);
    },

    confirm: async (request) => {
      try {
        return await Promise.resolve(confirm(hooksConfirmMessage(request)));
      } catch {
        return false;
      }
    },
  };

  return { mcpServers, hooks };
}
