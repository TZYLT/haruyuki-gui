/**
 * The settings and first-run page bodies.
 *
 * ## Why this is a module and not a page definition
 *
 * A page definition owns routing, a title and a lifecycle; this module owns two
 * *bodies* -- the content the settings page draws and the content the first-run
 * surface draws. Both are mounted by whoever owns the route, and neither knows
 * what that route is called. Registering them here would put a second page id
 * beside the one the contract already has, and the surface that mounts a page is
 * the only place that may decide which id a body answers to.
 *
 * ## Why everything arrives through one action object
 *
 * The three seams -- the engine boundary, the host port and the render bridge --
 * all sit above this code. A body that named a transport, imported a Node
 * builtin or read a file would cross one of them; a body that receives
 * {@link SettingsMainActions} crosses none. The same bodies therefore work under
 * the desktop renderer, the editor webview and a test, with no branch in here.
 *
 * ## The two rules the copies of this module exist to enforce
 *
 * - A stored fact is never presented as a live one. A configured provider row is
 *   drawn as stored, and its verification comes from the host, which is the only
 *   party that can make the deep call. The same holds for a stored model handle.
 * - A credential travels on exactly one action. It is typed into a password box,
 *   never filled in from a stored row, cleared when the connection succeeds or
 *   the provider changes, and it is not part of any state this module can draw.
 *
 * ## What is deliberately missing
 *
 * Nothing here answers a permission request, sends a message, starts a run,
 * chooses a provider, or invents a model handle. The permission confirmation the
 * product already has is the approval bar on the conversation surface; this
 * surface does not answer approvals, and its own tier control is a settings verb
 * rather than an approval one.
 *
 * The tier is writable only where the engine says it may change, and only when the
 * host injected the sentences that write needs: the engine's own
 * `permission_mode_locked` gates the control, and the allow-everything pick asks
 * for a second, explicit confirmation every time. A pinned or unreported lock
 * leaves the row read only, and the rules themselves have no write here at all.
 *
 * The wording is injected as {@link SettingsMainCopy} rather than declared here.
 * A catalogue-backed copy pack attaches to those fields; until a host supplies
 * it, the English build has no translation for any of it, which is a visible gap
 * rather than a silent one.
 */

/**
 * Represents the settings and first-run page bodies in diagnostics.
 *
 * Local on purpose: the repository's ownership rule rejects a module that only
 * forwards other modules, because such a module owns no behaviour and its name
 * in a log would point at nothing. This one owns the surface -- which bodies,
 * which actions, which wording -- and the constant says so.
 */
export const SETTINGS_MAIN_LAYER = "page/settings-main" as const;

export { FIRST_RUN_STATE_LAYER } from "./first-run.js";
export { AGENT_MODEL_STATE_LAYER } from "./agent-model-state.js";
export { MODE_EDITOR_STATE_LAYER } from "./mode-editor-state.js";
export { SESSION_SETTINGS_STATE_LAYER } from "./session-state.js";
export { SETTINGS_MAIN_STYLE_ELEMENT_ID, ensureSettingsMainStyles } from "./styles.js";

export type {
  AgentCreateRequest,
  AgentModelReading,
  AgentModelWriteRequest,
  AgentRow,
  CredentialField,
  ModelEntry,
  PermissionRuleView,
  ProviderConnectRequest,
  ProviderRow,
  ProviderVerification,
  RuleList,
  PermissionModeChoice,
  PermissionModeEditorCopy,
  SessionCwdWriteRequest,
  SessionModeLock,
  SessionModeWriteRequest,
  SessionReading,
  SessionReadRequest,
  SessionScope,
  SessionToolsetWriteRequest,
  SettingsFailure,
  SettingsFailurePhase,
  SettingsMainActions,
  SettingsMainCopy,
  Settled,
  ToolsetChoice,
  ToolsetList,
} from "./contract.js";

export type { AgentCreatePlan, FirstRunStep, Section } from "./first-run.js";

export {
  AGENT_PERSONALITIES,
  ALLOW_ALL_PERMISSION_MODE,
  PERMISSION_MODE_CHOICES,
  isAgentPersonality,
  isAllowAllMode,
} from "./contract.js";
export type { AllowAllNoticeState } from "./contract.js";
export type { AgentCreateReply, AgentPersonality } from "./contract.js";

export {
  beginAgentCreate,
  beginAgentsRead,
  beginModelsRead,
  beginProvidersRead,
  canContinue,
  chooseAgent,
  chooseModel,
  configuredProvider,
  continueAgentId,
  continueToComposer,
  credentialFields,
  credentialsComplete,
  engineDefaultModel,
  idleSection,
  initialFirstRunState,
  planAgentCreate,
  choosePersonality,
  settleAgentCreate,
  settleAgents,
  settleModels,
  settleProviders,
  stepOf,
} from "./first-run.js";

export type {
  DiscardedReading,
  SessionLoad,
  SessionSettingsState,
  SessionTicket,
  SessionWriteKind,
} from "./session-state.js";

export {
  beginRead,
  beginWrite,
  cwdWriteRequest,
  initialSessionState,
  modeWriteRequest,
  readRequest,
  rulesOf,
  selectScope,
  settleRead,
  settleWrite,
  toolsetWriteRequest,
  toolsetsOf,
} from "./session-state.js";

export {
  ALLOW_ALL_NOTICE_LAYER,
  beginDismiss,
  beginNoticeRead,
  initialAllowAllNotice,
  noticeNeedsRead,
  noticeVisible,
  pointAtAgent,
  settleDismiss,
  settleNoticeRead,
  type AllowAllNoticeModel,
  type AllowAllNoticePhase,
} from "./allow-all-notice-state.js";
export { AllowAllNotice, type AllowAllNoticeProps } from "./allow-all-notice.js";

export {
  applyableMode,
  cancelMode,
  chooseMode,
  confirmableMode,
  initialModeEditorState,
  modeEditorOffered,
  needsConfirmation,
  type ModeEditorState,
} from "./mode-editor-state.js";
export {
  PermissionModeControl,
  type PermissionModeControlProps,
} from "./permission-mode-control.js";

export { FirstRunBody, type FirstRunBodyProps } from "./first-run-body.js";
export { SettingsBody, type SettingsBodyProps } from "./settings-body.js";
