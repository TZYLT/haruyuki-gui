/**
 * The settings panel's narrow message family, in the one place both sides read.
 *
 * Why this is shared rather than declared on either side
 *   The extension host owns the native picker, the native confirmation and the
 *   engine home; the webview owns only the strip that shows what the host
 *   reported. Each side needs the same spellings for the request, the state and
 *   the failure, and a second copy would be a second wire that drifts silently.
 *   This file is imported by both bundles, so it may name no Node builtin and no
 *   React component: it is the wire, not a renderer.
 *
 * Why every request carries an id
 *   The host answers asynchronously -- a native dialog can stay open while the
 *   page re-renders or unmounts. The page can therefore receive an answer to a
 *   question it no longer has, and it discards an id it did not mint rather than
 *   painting a stale directory over the current one.
 *
 * Why the host validates and the webview validates
 *   The extension host cannot assume its document is the build it shipped, and
 *   the webview cannot assume a message came from its host. Both directions go
 *   through a reader in this file, and a message that does not match its exact
 *   shape is refused rather than repaired. The bounds here are length limits and
 *   closed unions, not a second parser for the home model: the shared discovery
 *   module on the host is still the only authority on what a candidate is.
 *
 * Why this family is separate from the frame protocol
 *   These messages carry what the panel draws and what the user asked for. They
 *   do not carry engine frames, command replies or conversation state, and a
 *   settings panel that received a frame would have no page to route it to.
 */

import { AUTOSTART_SETTINGS_ACTION_NAMES } from "./autostart.js";

/** The shared settings page's id, as the page catalogue declares it. */
export const SETTINGS_PANEL_PAGE_ID = "settings";

/**
 * Whether this build registers the settings page.
 *
 * True now that the host supplies the shared page's actions: providers, models,
 * agents, sessions, recall and hidden records all have a port through the core
 * child, and the page mounts its provider with the pair and generation the host
 * reports. The engine-home picker is the host-owned body of the grouped layout's
 * engine route.
 *
 * The constant still gates the command and the registry together, so a future
 * build that cannot mount the body cannot advertise an empty tab by accident.
 */
export const SETTINGS_PAGE_AVAILABLE = true;

/**
 * The editor settings the settings page may ask the editor to open.
 *
 * A closed list, not a string the page chooses: the command the host runs is
 * `workbench.action.openSettings` with a prefixed key, and a page that could name
 * an arbitrary key would be able to open any setting in the editor. The two
 * entries are the static `package.json` settings a reader of this page owns.
 */
export const SETTINGS_NATIVE_SETTING_KEYS = ["enginePath", "notifications.enabled"] as const;

/** One editor setting this page may open. */
export type SettingsNativeSettingKey = (typeof SETTINGS_NATIVE_SETTING_KEYS)[number];

/** Whether a value names one of the settings this page may open. */
export function isNativeSettingKey(value: unknown): value is SettingsNativeSettingKey {
  return (
    typeof value === "string" && (SETTINGS_NATIVE_SETTING_KEYS as readonly string[]).includes(value)
  );
}

/** Longest request id this family accepts. */
export const SETTINGS_PANEL_MAX_REQUEST_ID = 64;

/** Longest agent or conversation id this family accepts. */
export const SETTINGS_PANEL_MAX_ID = 256;

/** Longest path this family accepts, independently of the filesystem's own limit. */
export const SETTINGS_PANEL_MAX_PATH = 4096;

/** Longest failure sentence this family carries. */
export const SETTINGS_PANEL_MAX_MESSAGE = 2048;

/** Most bytes one action's parameters may take on the wire. */
export const SETTINGS_PANEL_MAX_PARAMS = 65_536;

/** Most bytes one action's value may take on the wire. */
export const SETTINGS_PANEL_MAX_VALUE = 4 * 1024 * 1024;

/** Deepest object nesting a value may carry. */
const VALUE_DEPTH = 24;

/**
 * What a candidate path is, as the shared discovery reports it.
 *
 * Spelled out rather than imported from `@haruyuki/core/engine`: that module is
 * a Node package, and this file is bundled into the webview. A closed union is
 * also the validation rule, so a new status cannot be added to one side alone
 * without this file changing.
 */
export type SettingsHomeStatus =
  "ready" | "missing" | "not-directory" | "unreadable" | "unrecognised" | "occupied";

/** The active home, or the terminal runtime's home, as the panel draws it. */
export interface SettingsHomeCandidateView {
  /** The absolute path the host inspected. */
  readonly path: string;
  /** What the shared discovery found there. */
  readonly status: SettingsHomeStatus;
  /** Whether this is the directory the engine is already using. */
  readonly isCurrent: boolean;
  /** Whether an explicit confirmation may adopt this candidate now. */
  readonly adoptable: boolean;
}

/**
 * The read-only view a page renders.
 *
 * `standard` is `null` when the host does not offer a terminal candidate at all
 * (for example a user environment without an absolute `HARUYUKI_HOME`). It is
 * not an empty candidate: the page draws one button and no path for `null`.
 */
export interface SettingsHomeState {
  /** The home the next start will use. */
  readonly current: {
    readonly path: string;
    readonly status: SettingsHomeStatus;
  };
  /** The terminal runtime's standard home, when the host resolved one. */
  readonly standard: SettingsHomeCandidateView | null;
}

/**
 * What one home action did.
 *
 * `cancelled` deliberately carries no path: the user dismissed a native dialog,
 * so there is no candidate to remember and nothing changed. `kept` carries the
 * home still in use and, for a start failure, the child's sentence.
 */
export type SettingsHomeSelectionOutcome =
  | { readonly kind: "adopted"; readonly home: string }
  | {
      readonly kind: "kept";
      readonly reason: string;
      readonly home: string;
      readonly detail?: string;
    }
  | { readonly kind: "cancelled" };

/**
 * The actions the shared settings page can ask its host to run.
 *
 * One closed list rather than one message kind per action: the list is the
 * page's own method names, and a second spelling here would need a mapping table
 * that can silently miss a method. The host refuses anything outside it.
 *
 * `openNativeSetting` is the one entry that is not an engine verb: it asks the
 * extension host to open the editor's own settings UI on a static setting. It
 * stays in this list so the page has one channel, and the host intercepts it
 * before the wire to the child.
 */
export const SETTINGS_ACTION_NAMES = [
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
  "openComposer",
  "recallRead",
  "recallSetEnabled",
  "recallBuild",
  "recallCancel",
  "hiddenList",
  "hiddenRead",
  "openNativeSetting",
  "readSecretNames",
  "applySecrets",
  "readExperiments",
  "setExperiment",
  "readCompactionSettings",
  "writeCompactionSettings",
  /**
   * The vector-index family. The names are the page's own method names and
   * travel to the core child, which owns the nine verbs and their read-back;
   * the host forwards them like the other engine actions rather than answering
   * them itself.
   */
  "embeddingReadConfig",
  "embeddingWriteConfig",
  "embeddingReadDevice",
  "embeddingTestDevice",
  "embeddingConnect",
  "embeddingListProfiles",
  "embeddingSelectProfile",
  "embeddingDeleteProfile",
  "embeddingPinProfile",
  "embeddingResetSpace",
  /**
   * The reset's own native confirmation. Like the hooks consent question this
   * is an editor surface, not an engine verb: the host raises one modal and
   * answers it here, and nothing is forwarded to the child.
   */
  "confirmEmbeddingSpaceReset",
  /**
   * The MCP server and hook configuration family. The page's own verbs travel
   * to the core child under these names; the child owns the read-back and its
   * sentences pass through unchanged. `confirmHooksSave` is the one exception:
   * it is a host-native modal, answered in the extension host before anything
   * reaches the child, because only the host may ask the user to accept an
   * instruction the engine could later run.
   */
  "readMcpServers",
  "saveMcpServers",
  "revealMcpSecrets",
  "readHooksConfig",
  "saveHooksConfig",
  "confirmHooksSave",
  /**
   * The per-home login item. Its two verbs answer on this one family so the page
   * has one channel, but they are the extension host's own machine boundary:
   * the link answers them locally and never forwards them to the child.
   */
  ...AUTOSTART_SETTINGS_ACTION_NAMES,
] as const;

/** One settings action name the wire accepts. */
export type SettingsActionName = (typeof SETTINGS_ACTION_NAMES)[number];

/** The vector-index verbs, as their own family. */
export const EMBEDDING_SETTINGS_ACTION_NAMES = [
  "embeddingReadConfig",
  "embeddingWriteConfig",
  "embeddingReadDevice",
  "embeddingTestDevice",
  "embeddingConnect",
  "embeddingListProfiles",
  "embeddingSelectProfile",
  "embeddingDeleteProfile",
  "embeddingPinProfile",
  "embeddingResetSpace",
] as const;

/** One vector-index verb. */
export type EmbeddingSettingsActionName = (typeof EMBEDDING_SETTINGS_ACTION_NAMES)[number];

/**
 * Whether an action belongs to the vector-index family.
 *
 * @param action the closed wire name
 * @returns whether it is one of the nine
 */
export function isEmbeddingSettingsAction(
  action: SettingsActionName,
): action is EmbeddingSettingsActionName {
  return (EMBEDDING_SETTINGS_ACTION_NAMES as readonly string[]).includes(action);
}

/**
 * The consent verb for a vector-space reset.
 *
 * It is not an engine verb: the extension host answers it with its own modal, so
 * a document can never delete stored spaces the user was not asked about. Kept
 * outside the embedding list so the child never receives it.
 */
export const SPACE_RESET_CONFIRM_SETTINGS_ACTION = "confirmEmbeddingSpaceReset" as const;

/** Whether an action is the reset's native confirmation. */
export function isSpaceResetConfirmationAction(action: string): boolean {
  return action === SPACE_RESET_CONFIRM_SETTINGS_ACTION;
}

/** The MCP server and hook verbs the child answers, as their own family. */
export const MCP_HOOKS_SETTINGS_ACTION_NAMES = [
  "readMcpServers",
  "saveMcpServers",
  "revealMcpSecrets",
  "readHooksConfig",
  "saveHooksConfig",
] as const;

/** One MCP or hook configuration verb. */
export type McpHooksSettingsActionName = (typeof MCP_HOOKS_SETTINGS_ACTION_NAMES)[number];

/**
 * The consent verb for storing a hook layer.
 *
 * It is not an engine verb: the extension host answers it with its own modal, so
 * a document can never store a hook the user was not asked about. Kept in this
 * closed list so the page has one channel for the whole section.
 */
export const HOOKS_CONFIRM_SETTINGS_ACTION = "confirmHooksSave" as const;

/**
 * Whether an action belongs to the MCP and hook family.
 *
 * @param action the closed wire name
 * @returns whether it is one of the five engine verbs
 */
export function isMcpHooksSettingsAction(
  action: SettingsActionName,
): action is McpHooksSettingsActionName {
  return (MCP_HOOKS_SETTINGS_ACTION_NAMES as readonly string[]).includes(action);
}

/**
 * Whether an action is tagged with the connection generation.
 *
 * One predicate rather than a name list at every call site: the recall, hidden
 * and vector-index families all carry the generation, and a list that drifted
 * would let a stale request through the fence.
 *
 * @param action the closed wire name
 * @returns whether the action's parameters carry a generation
 */
export function isGenerationScopedSettingsAction(action: SettingsActionName): boolean {
  return (
    action === "recallRead" ||
    action === "recallSetEnabled" ||
    action === "recallBuild" ||
    action === "recallCancel" ||
    action === "hiddenList" ||
    action === "hiddenRead" ||
    isEmbeddingSettingsAction(action) ||
    isMcpHooksSettingsAction(action)
  );
}

/** Webview to host: run one settings action and answer with its value. */
export interface SettingsActionRequest {
  readonly kind: "settings.action";
  readonly requestId: string;
  readonly action: SettingsActionName;
  /** The action's own parameters; already validated as bounded JSON. */
  readonly params: unknown;
}

/** Webview to host: read the scope and connection generation the page is bound to. */
export interface SettingsContextReadRequest {
  readonly kind: "settings.context.read";
  readonly requestId: string;
}

/** Webview to host: ask what the current and standard homes are. */
export interface SettingsHomeReadRequest {
  readonly kind: "settings.home.read";
  readonly requestId: string;
}

/**
 * Webview to host: open the native directory picker, confirm, and try the pick.
 *
 * The native dialog, the confirmation and the trial start all happen on the host
 * side, so this request never names a path: a webview cannot obtain one without
 * the host, and accepting a path from the page would let a second document pick
 * a directory its user never saw.
 */
export interface SettingsHomeChooseRequest {
  readonly kind: "settings.home.choose";
  readonly requestId: string;
}

/**
 * Webview to host: adopt the standard candidate the host already reported.
 *
 * The page sends back the exact path it was shown; the host inspects it again
 * and still asks for the native confirmation, so a stale page cannot adopt a
 * directory without the user's agreement.
 */
export interface SettingsHomeAdoptRequest {
  readonly kind: "settings.home.adopt";
  readonly requestId: string;
  readonly home: string;
}

/** Every message the settings document may send its host. */
export type SettingsPanelRequest =
  | SettingsHomeReadRequest
  | SettingsHomeChooseRequest
  | SettingsHomeAdoptRequest
  | SettingsActionRequest
  | SettingsContextReadRequest;

/** Host to webview: the current state, as the answer to a read request. */
export interface SettingsHomeStateMessage {
  readonly kind: "settings.home.state";
  readonly requestId: string;
  readonly state: SettingsHomeState;
}

/** Host to webview: what one choose or adopt action did. */
export interface SettingsHomeResultMessage {
  readonly kind: "settings.home.result";
  readonly requestId: string;
  readonly outcome: SettingsHomeSelectionOutcome;
}

/** Host to webview: the action could not be attempted at all. */
export interface SettingsHomeFailedMessage {
  readonly kind: "settings.home.failed";
  readonly requestId: string;
  readonly message: string;
}

/** Host to webview: one settings action's value, already in the page's shape. */
export interface SettingsActionValueMessage {
  readonly kind: "settings.action.result";
  readonly requestId: string;
  readonly value: unknown;
}

/** Host to webview: one settings action failed before it produced a value. */
export interface SettingsActionFailedMessage {
  readonly kind: "settings.action.failed";
  readonly requestId: string;
  readonly message: string;
}

/** Host to webview: the pair the page draws settings for, and its generation. */
export interface SettingsContextMessage {
  readonly kind: "settings.context";
  readonly requestId: string;
  readonly scope: { readonly agentId: string; readonly conversationId: string } | null;
  readonly generation: number;
  /**
   * The live engine home and connection the compaction section stamps its
   * requests with, when the host has a connected engine.
   *
   * Produced by the host from the connection it actually serves, never by the
   * document: a page that could name its own home would be asking the engine a
   * question about another home's record. Absent means no compaction section is
   * drawn, because a settings surface with no live connection has nothing to
   * read.
   */
  readonly compactionScope?: { readonly home: string; readonly generation: number };
}

/** Every message the settings document may receive from its host. */
export type SettingsPanelMessage =
  | SettingsHomeStateMessage
  | SettingsHomeResultMessage
  | SettingsHomeFailedMessage
  | SettingsActionValueMessage
  | SettingsActionFailedMessage
  | SettingsContextMessage;

/** The statuses a message is allowed to carry. */
const STATUSES: readonly SettingsHomeStatus[] = [
  "ready",
  "missing",
  "not-directory",
  "unreadable",
  "unrecognised",
  "occupied",
];

/** Request ids are minted by the page and matched exactly; keep them printable. */
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** One value that must be a record, for a shape check. */
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Whether a value is JSON this wire may carry.
 *
 * `JSON.stringify` alone is not enough: it turns `undefined` into a missing
 * property and `NaN` into `null`, and both would silently change an action's
 * parameters. The walk therefore refuses those values and bounds both the depth
 * and the serialized size.
 *
 * @param value the candidate
 * @returns whether it is a bounded JSON value
 */
function isJsonValue(value: unknown): boolean {
  try {
    const encoded = JSON.stringify(value);

    return (
      encoded !== undefined &&
      encoded.length <= SETTINGS_PANEL_MAX_VALUE &&
      depthOf(value, 0) !== null
    );
  } catch {
    return false;
  }
}

/** @returns the nesting depth, or `null` when the value is not plain JSON */
function depthOf(value: unknown, depth: number): number | null {
  if (depth > VALUE_DEPTH) return null;

  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return depth;
  }

  if (typeof value === "number") return Number.isFinite(value) ? depth : null;

  if (Array.isArray(value)) {
    let deepest = depth;

    for (const entry of value) {
      const child = depthOf(entry, depth + 1);

      if (child === null) return null;

      deepest = Math.max(deepest, child);
    }

    return deepest;
  }

  const object = record(value);

  if (object === null) return null;

  let deepest = depth;

  for (const entry of Object.values(object)) {
    const child = depthOf(entry, depth + 1);

    if (child === null) return null;

    deepest = Math.max(deepest, child);
  }

  return deepest;
}

/** @returns whether a value is one of the statuses this family names */
function isStatus(value: unknown): value is SettingsHomeStatus {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

/** @returns whether a value is a bounded, non-empty string */
function isBoundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

/** Read one candidate view. */
function readCandidate(value: unknown): SettingsHomeCandidateView | null {
  const candidate = record(value);

  if (candidate === null) return null;

  const { path, status, isCurrent, adoptable } = candidate;

  if (!isBoundedText(path, SETTINGS_PANEL_MAX_PATH)) return null;
  if (!isStatus(status)) return null;
  if (typeof isCurrent !== "boolean" || typeof adoptable !== "boolean") return null;

  return { path, status, isCurrent, adoptable };
}

/** Read one home state. */
export function readSettingsHomeState(value: unknown): SettingsHomeState | null {
  const state = record(value);

  if (state === null) return null;

  const current = record(state["current"]);

  if (current === null) return null;

  const path = current["path"];
  const status = current["status"];

  if (!isBoundedText(path, SETTINGS_PANEL_MAX_PATH) || !isStatus(status)) return null;

  const standardValue = state["standard"];
  const standard = standardValue === null ? null : readCandidate(standardValue);

  if (standardValue !== null && standard === null) return null;

  return { current: { path, status }, standard };
}

/** Read one outcome. */
export function readSettingsHomeOutcome(value: unknown): SettingsHomeSelectionOutcome | null {
  const outcome = record(value);

  if (outcome === null) return null;

  const kind = outcome["kind"];

  if (kind === "cancelled") return { kind: "cancelled" };

  if (kind === "adopted") {
    const home = outcome["home"];

    return isBoundedText(home, SETTINGS_PANEL_MAX_PATH) ? { kind: "adopted", home } : null;
  }

  if (kind !== "kept") return null;

  const reason = outcome["reason"];
  const home = outcome["home"];
  const detail = outcome["detail"];

  if (!isBoundedText(reason, SETTINGS_PANEL_MAX_REQUEST_ID)) return null;
  if (!isBoundedText(home, SETTINGS_PANEL_MAX_PATH)) return null;
  if (detail !== undefined && !isBoundedText(detail, SETTINGS_PANEL_MAX_MESSAGE)) return null;

  return {
    kind: "kept",
    reason,
    home,
    ...(detail === undefined ? {} : { detail }),
  };
}

/**
 * Read one request from an untrusted document message.
 *
 * @param raw whatever the document posted, unvalidated
 * @returns the request, or `null` when it is not exactly one of this family
 */
export function readSettingsPanelRequest(raw: unknown): SettingsPanelRequest | null {
  const message = record(raw);

  if (message === null) return null;

  const kind = message["kind"];
  const requestId = message["requestId"];

  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return null;

  switch (kind) {
    case "settings.home.read":
      return { kind, requestId };

    case "settings.home.choose":
      return { kind, requestId };

    case "settings.home.adopt": {
      const home = message["home"];

      return isBoundedText(home, SETTINGS_PANEL_MAX_PATH) ? { kind, requestId, home } : null;
    }

    case "settings.context.read":
      return { kind, requestId };

    case "settings.action": {
      const action = message["action"];
      const params = message["params"];

      if (typeof action !== "string") return null;
      if (!(SETTINGS_ACTION_NAMES as readonly string[]).includes(action)) return null;
      if (!isJsonValue(params)) return null;
      if ((JSON.stringify(params) ?? "").length > SETTINGS_PANEL_MAX_PARAMS) return null;
      // The native-settings action is the one whose parameters name a surface
      // outside this document. Its key is checked against the closed list here,
      // so a document cannot ask the host to open an arbitrary editor setting.
      if (action === "openNativeSetting" && !isNativeSettingKey(record(params)?.["key"])) {
        return null;
      }

      return { kind, requestId, action: action as SettingsActionName, params };
    }

    default:
      return null;
  }
}

/**
 * Read the optional compaction scope out of a context answer.
 *
 * `undefined` (absent) is the valid "this host has no live engine" answer and
 * becomes `null`. A present-but-unusable value -- an empty home, a negative
 * generation, an explicit `null` -- is `undefined`, the refusal signal, so a
 * malformed field cannot silently degrade into "no engine" and hide the bug.
 *
 * @param value the unread field
 * @returns the scope, `null` when absent, or `undefined` when malformed
 */
function readCompactionScope(
  value: unknown,
): { readonly home: string; readonly generation: number } | null | undefined {
  if (value === undefined) return null;
  if (value === null) return undefined;

  const scope = record(value);

  if (scope === null) return undefined;

  const home = scope["home"];
  const generation = scope["generation"];

  if (!isBoundedText(home, SETTINGS_PANEL_MAX_PATH)) return undefined;
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0) {
    return undefined;
  }

  return { home, generation };
}

/**
 * Read one host message from an untrusted window event.
 *
 * @param raw whatever reached the document, unvalidated
 * @returns the message, or `null` when it is not exactly one of this family
 */
export function readSettingsPanelMessage(raw: unknown): SettingsPanelMessage | null {
  const message = record(raw);

  if (message === null) return null;

  const kind = message["kind"];
  const requestId = message["requestId"];

  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return null;

  switch (kind) {
    case "settings.home.state": {
      const state = readSettingsHomeState(message["state"]);

      return state === null ? null : { kind, requestId, state };
    }

    case "settings.home.result": {
      const outcome = readSettingsHomeOutcome(message["outcome"]);

      return outcome === null ? null : { kind, requestId, outcome };
    }

    case "settings.home.failed": {
      const sentence = message["message"];

      return isBoundedText(sentence, SETTINGS_PANEL_MAX_MESSAGE)
        ? { kind, requestId, message: sentence }
        : null;
    }

    case "settings.action.result": {
      const value = message["value"];

      return isJsonValue(value) ? { kind, requestId, value } : null;
    }

    case "settings.action.failed": {
      const sentence = message["message"];

      return isBoundedText(sentence, SETTINGS_PANEL_MAX_MESSAGE)
        ? { kind, requestId, message: sentence }
        : null;
    }

    case "settings.context": {
      const scope = message["scope"];
      const generation = message["generation"];

      if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0) {
        return null;
      }

      const compaction = readCompactionScope(message["compactionScope"]);

      if (compaction === undefined) return null;

      if (scope === null) {
        return {
          kind,
          requestId,
          scope: null,
          generation,
          ...(compaction === null ? {} : { compactionScope: compaction }),
        };
      }

      const pair = record(scope);

      if (pair === null) return null;

      const agentId = pair["agentId"];
      const conversationId = pair["conversationId"];

      if (!isBoundedText(agentId, SETTINGS_PANEL_MAX_ID)) return null;
      if (!isBoundedText(conversationId, SETTINGS_PANEL_MAX_ID)) return null;

      return {
        kind,
        requestId,
        scope: { agentId, conversationId },
        generation,
        ...(compaction === null ? {} : { compactionScope: compaction }),
      };
    }

    default:
      return null;
  }
}
