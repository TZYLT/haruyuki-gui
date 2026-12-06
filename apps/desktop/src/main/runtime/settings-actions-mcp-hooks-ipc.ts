/**
 * The MCP-server and hooks-configuration verbs at the settings IPC boundary.
 *
 * ## Why the payload decoding is here
 *
 * The settings channel reader already refuses a request that is not an envelope
 * or names an action this build does not serve. It cannot know one family's
 * fields: which verbs carry a list, which a layer, and which nothing but the
 * pair. Keeping that in a helper beside the registrar lets the registrar remain
 * a table of "allowed verb -> answer" and lets these readers be tested without a
 * window.
 *
 * ## What is refused rather than defaulted
 *
 * A request without a pair, without a generation, or with a field of the wrong
 * type is refused in the page's own failure shape before any verb runs. A hooks
 * request that names a `path` is refused too: the engine owns which file a layer
 * lives in, so a location on this surface is a bug, not a field to ignore. The
 * layer is read through the engine client's own scope predicate, which accepts
 * exactly the three names and nothing that looks like a directory.
 *
 * ## Why the claim is not decoded here
 *
 * The claim travels in the request envelope and is resolved by the registrar into
 * the pair it proves. This helper receives that answer and hands it to the verbs,
 * which fence on it before sending; decoding it a second time would be a second
 * rule about what a claim means.
 */

import { isHooksConfigScope, type HooksConfigScope } from "@haruyuki/core";
import type { Settled } from "@haruyuki/ui";

import type { SettingsScope } from "../../shared/channels/settings.js";
import type { McpHooksVerbSet } from "./settings-actions-mcp-hooks.js";

/**
 * The action names this family owns, as a runtime list.
 *
 * Restated here rather than imported from the channel module for the reason the
 * vector-index family restates its own: the registrar's reader is a main-process
 * module, and the route's test compares this table with the channel's published
 * names so a name added on one side only is caught before it can silently do
 * nothing from the page.
 */
export const MCP_HOOKS_SETTINGS_ACTION_NAMES = [
  "mcpReadServers",
  "mcpSaveServers",
  "mcpRevealSecrets",
  "hooksReadConfig",
  "hooksSaveConfig",
] as const;

/** One verb this family owns. */
export type McpHooksSettingsActionName = (typeof MCP_HOOKS_SETTINGS_ACTION_NAMES)[number];

/** Whether a name belongs to this family. */
export function isMcpHooksSettingsAction(action: string): action is McpHooksSettingsActionName {
  return (MCP_HOOKS_SETTINGS_ACTION_NAMES as readonly string[]).includes(action);
}

/** The verb names that write; the rest read. */
const WRITE_ACTIONS: ReadonlySet<McpHooksSettingsActionName> = new Set([
  "mcpSaveServers",
  "hooksSaveConfig",
]);

/** A plain record, or `null`. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A bounded, non-empty id, or `null`; the value is not rewritten. */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= 256 ? value : null;
}

/** The generation a request stamps, or `null`. */
function generationOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** The pair a request names, or `null`. */
function scopeOf(value: unknown): SettingsScope | null {
  const record = recordOf(value);

  if (record === null) return null;

  const agentId = idOf(record["agentId"]);
  const conversationId = idOf(record["conversationId"]);

  return agentId === null || conversationId === null ? null : { agentId, conversationId };
}

/** One refusal in the page's settled shape. */
function refusal<T>(phase: "read" | "save", detail: string): Settled<T> {
  return { ok: false, failure: { phase, detail } };
}

/** The phase a verb's failure belongs to. */
function phaseOf(action: McpHooksSettingsActionName): "read" | "save" {
  return WRITE_ACTIONS.has(action) ? "save" : "read";
}

/** The layer a hooks request names, or `null`; a named path is refused here. */
function layerOf(record: Record<string, unknown>): HooksConfigScope | null {
  // The engine resolves a layer to one of its own files. A path would be a second
  // way to say where a write lands, which this surface must not have.
  if ("path" in record || "file" in record || "directory" in record) return null;

  const layer = record["layer"];

  return isHooksConfigScope(layer) ? layer : null;
}

/**
 * Answer one MCP or hooks verb.
 *
 * @param verbs the main process's verb groups
 * @param action the closed verb name
 * @param request the unread payload
 * @param verified the pair the sender's claim resolved, when it presented one;
 *   `null` for a claim that did not verify, `undefined` for no claim at all
 * @returns the page's settled answer
 */
export async function runMcpHooksSettingsAction(
  verbs: McpHooksVerbSet,
  action: McpHooksSettingsActionName,
  request: unknown,
  verified?: SettingsScope | null,
): Promise<unknown> {
  const phase = phaseOf(action);
  const record = recordOf(request);

  if (record === null) {
    return refusal(phase, "the MCP and hooks settings request is malformed");
  }

  const scope = scopeOf(record["scope"]);
  const generation = generationOf(record["generation"]);

  if (scope === null || generation === null) {
    return refusal(phase, "a session pair and generation are required");
  }

  switch (action) {
    case "mcpReadServers":
      return await verbs.mcpServers.readServers(scope, generation, verified);

    case "mcpSaveServers": {
      const servers = record["servers"];

      // The list itself is decoded by the shared action, which refuses a
      // malformed entry before sending; this reader only states that a list was
      // sent at all, so a missing one is not read as "replace with nothing".
      if (!Array.isArray(servers)) {
        return refusal("save", "the whole MCP server list is required");
      }

      return await verbs.mcpServers.saveServers(scope, servers, generation, verified);
    }

    case "mcpRevealSecrets": {
      const server = idOf(record["server"]);

      return server === null
        ? refusal("read", "a stored server name is required")
        : await verbs.mcpServers.revealSecrets(scope, server, generation, verified);
    }

    case "hooksReadConfig": {
      const layer = layerOf(record);

      return layer === null
        ? refusal("read", "a hooks layer is user, project or project-local")
        : await verbs.hooks.readConfig(scope, layer, generation, verified);
    }

    case "hooksSaveConfig": {
      const layer = layerOf(record);
      const hooks = record["hooks"];

      if (layer === null) {
        return refusal("save", "a hooks layer is user, project or project-local");
      }

      if (hooks === null || typeof hooks !== "object" || Array.isArray(hooks)) {
        return refusal("save", "the whole hooks layer is required");
      }

      return await verbs.hooks.saveConfig(scope, layer, hooks, generation, verified);
    }
  }
}
