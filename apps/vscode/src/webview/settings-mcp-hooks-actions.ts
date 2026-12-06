/**
 * The MCP server and hook configuration groups the settings page's bridge injects.
 *
 * ## Why this is beside the page host rather than in it
 *
 * The page host already owns the home route, the message correlation and the
 * seven other action groups, and it is close to the source-file size limit. This
 * module is one concern: the five MCP and hook verbs, the connection generation
 * they are stamped with, and the fixed sentence a rejected transport becomes.
 * The host keeps one call site for the group.
 *
 * ## Why the generation is stamped here
 *
 * The shared sections take no generation argument: the MCP list and a hook layer
 * are configuration reads, not session reads, so the page's own contract does
 * not carry a boundary for them. The document still knows the connection it is
 * drawing, and a request issued just after a reconnect must not reach an engine
 * the page no longer shows. Each verb therefore stamps the generation this
 * document draws, the host refuses a stamp that is not its live connection
 * before forwarding, and the child checks the same value again.
 *
 * ## Why a rejected transport is not a thrown error
 *
 * Every shared action documents that it resolves, because the sections branch on
 * `ok` and never on a rejected promise. A host that never answered therefore
 * becomes the page's own failure arm with the fixed sentence, rather than an
 * unhandled rejection in a click handler.
 *
 * ## Why the hooks confirmation is its own request
 *
 * A stored hook is an instruction the engine may run later, so the section asks
 * its host before it saves. That question is a native modal: the host shows it
 * and answers with a boolean, and a malformed or refused answer is a refusal,
 * never consent. Nothing in this module can store a hook on its own.
 */

import type { SettingsFailurePhase, SettingsPageActions, Settled } from "@haruyuki/ui";

import type { SettingsActionName } from "../shared/settings-panel.js";

/** The MCP server group the shared page injects. */
export type McpServersPageActions = NonNullable<SettingsPageActions["mcpServers"]>;

/** The hook configuration group the shared page injects. */
export type HooksPageActions = NonNullable<SettingsPageActions["hooks"]>;

/** One whole stored MCP server list, as the group's read answers it. */
type McpServerRows = Extract<
  Awaited<ReturnType<McpServersPageActions["readServers"]>>,
  { readonly ok: true }
>["value"];

/** The revealed secret pairs, as the group's reveal answers them. */
type McpVisibleSecrets = Extract<
  Awaited<ReturnType<NonNullable<McpServersPageActions["revealSecrets"]>>>,
  { readonly ok: true }
>["value"];

/** One whole stored hook layer, as the group's save receives it. */
type HooksLayer = Parameters<NonNullable<HooksPageActions["saveConfig"]>>[0]["hooks"];

/** One request for the host's consent, as the group receives it. */
type HooksConsent = Parameters<HooksPageActions["confirm"]>[0];

/** One action channel: posts one name and its parameters, resolving the value. */
export type SettingsActionCall = (action: SettingsActionName, params: unknown) => Promise<unknown>;

/** The fixed sentence a failed action returns. */
const ACTION_FAILED = "The settings action failed.";

/**
 * Read one settled answer, replacing a shape this document cannot read.
 *
 * The host's value crosses a process boundary, so it is checked rather than
 * cast. A malformed answer becomes the page's own failure sentence; it is never
 * drawn as a successful empty list or an empty layer.
 *
 * @param value the host's value
 * @param phase the phase this verb would have failed in
 * @returns the page's settled answer
 */
function settledOf<T>(value: unknown, phase: SettingsFailurePhase): Settled<T> {
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;

    if (record["ok"] === true) return { ok: true, value: record["value"] as T };

    if (record["ok"] === false) {
      const failure = record["failure"];
      const detail =
        typeof failure === "object" && failure !== null
          ? (failure as Record<string, unknown>)["detail"]
          : undefined;

      return {
        ok: false,
        failure: { phase, detail: typeof detail === "string" ? detail : null },
      };
    }
  }

  return { ok: false, failure: { phase, detail: ACTION_FAILED } };
}

/**
 * Read the host's answer to a confirmation request.
 *
 * Only an explicit `approved: true` is consent: a malformed answer, a missing
 * field or a rejected transport all mean "do not save".
 *
 * @param value the host's value
 * @returns whether the save may be sent
 */
export function hooksConfirmationAccepted(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;

  return (value as Record<string, unknown>)["approved"] === true;
}

/**
 * Build the page's MCP server group over one action channel.
 *
 * @param call posts one action name and its parameters
 * @param generationNow the connection this document currently draws
 * @returns the three verbs the section calls
 */
export function mcpServersActionsOf(
  call: SettingsActionCall,
  generationNow: () => number,
): McpServersPageActions {
  /** Carry one verb, folding a transport rejection into the page's shape. */
  async function request<T>(
    name: SettingsActionName,
    params: Record<string, unknown>,
    phase: SettingsFailurePhase,
  ): Promise<Settled<T>> {
    try {
      return settledOf<T>(await call(name, params), phase);
    } catch {
      return { ok: false, failure: { phase, detail: ACTION_FAILED } };
    }
  }

  return {
    readServers: (agentId: string) =>
      request<McpServerRows>("readMcpServers", { agentId, generation: generationNow() }, "read"),

    saveServers: (save) =>
      request<McpServerRows>(
        "saveMcpServers",
        {
          agentId: save.agentId,
          generation: generationNow(),
          // The list travels whole: the store has no per-entry identity, and an
          // untouched row is sent back exactly as it was read, secrets included.
          servers: save.servers,
        },
        "save",
      ),

    revealSecrets: (reveal) =>
      request<McpVisibleSecrets>(
        "revealMcpSecrets",
        { agentId: reveal.agentId, server: reveal.server, generation: generationNow() },
        "read",
      ),
  };
}

/**
 * Build the page's hook configuration group over one action channel.
 *
 * @param call posts one action name and its parameters
 * @param generationNow the connection this document currently draws
 * @returns the three verbs the section calls
 */
export function hooksActionsOf(
  call: SettingsActionCall,
  generationNow: () => number,
): HooksPageActions {
  return {
    readConfig: async (layer) => {
      try {
        return settledOf<HooksLayer>(
          await call("readHooksConfig", { layer, generation: generationNow() }),
          "read",
        );
      } catch {
        return { ok: false, failure: { phase: "read", detail: ACTION_FAILED } };
      }
    },

    saveConfig: async (save) => {
      try {
        return settledOf<HooksLayer>(
          await call("saveHooksConfig", {
            layer: save.layer,
            generation: generationNow(),
            hooks: save.hooks,
          }),
          "save",
        );
      } catch {
        return { ok: false, failure: { phase: "save", detail: ACTION_FAILED } };
      }
    },

    confirm: async (request: HooksConsent) => {
      try {
        return hooksConfirmationAccepted(
          await call("confirmHooksSave", {
            layer: request.layer,
            changes: request.changes,
          }),
        );
      } catch {
        return false;
      }
    },
  };
}
