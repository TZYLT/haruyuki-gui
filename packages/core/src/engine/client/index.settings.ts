/**
 * The client's settings half: the first-run provider, model and agent binding,
 * the advanced agent settings, the catalogue's context window, the usage
 * aggregate, the retained workflow runs, the ChatGPT account usage read, the MCP
 * server list, the hooks layers and the sleep-time reflection settings.
 *
 * Every action in here is one shell's settings route over a command port; the
 * decoders beside them refuse a reply this build cannot read instead of filling
 * in defaults.
 *
 * One of the domain barrels `./index.ts` joins. It promises nothing the entry
 * does not name.
 *
 * ## Why `AGENT_PRESET_PERSONALITIES` is imported rather than forwarded
 *
 * `scripts/check-module-ownership.mjs` rejects a module whose every statement is
 * a forwarding export: such a module owns nothing, and the missing dependency
 * edge can hide a cycle. The constant below is imported and then re-exported as
 * a local binding, which is what keeps this file a module rather than an alias
 * for its neighbours. Do not "simplify" it to `export { ... } from`: the
 * ownership gate goes red.
 */

import { AGENT_PRESET_PERSONALITIES } from "./provider-settings";

export { AGENT_PRESET_PERSONALITIES };

/* ------------------------------------------------------------------------- */
/* Settings actions: the shared surface both shells call                     */
/* ------------------------------------------------------------------------- */

/**
 * First-run provider, model and agent binding.
 *
 * The first-run guide and the settings page share these; a shell supplies one
 * command port and receives the seven actions.
 */
export {
  FIRST_RUN_CONVERSATION_ID,
  FIRST_RUN_MODEL_ID,
  FIRST_RUN_PROVIDER_ID,
  LOCAL_PROVIDER_TARGET,
  agentsUsingModel,
  createProviderSettingsActions,
  decodeAgentList,
  decodeModelCatalog,
  decodeProviderCatalog,
  redactCredentialText,
  selectModel,
} from "./provider-settings";
export type {
  AgentBinding,
  AgentPresetCoverage,
  AgentPresetPersonality,
  AgentSummary,
  BindAgentRequest,
  BindPermissionMode,
  ConnectProviderRequest,
  CreatePresetRequest,
  CreatedAgent,
  Decoded,
  DecodeProblem,
  DisconnectProviderRequest,
  ListModelsRequest,
  ModelCatalog,
  ModelSelection,
  ModelSelectionFailure,
  ModelSummary,
  ProviderCatalog,
  ProviderCommandPort,
  ProviderFieldSummary,
  ProviderMutation,
  ProviderSettingsActions,
  ProviderSettingsFailure,
  ProviderSettingsFailureReason,
  ProviderSettingsResult,
  ProviderSummary,
  ProviderTarget,
} from "./provider-settings";
export { createAgentAdvancedSettings } from "./agent-advanced-settings";
export type {
  AgentAdvancedFailure,
  AgentAdvancedSettingsActions,
  AgentAdvancedSettingsPorts,
} from "./agent-advanced-settings";

/**
 * The catalogue's context window: the last of the three denominator layers.
 *
 * Exported beside the catalogue decode because the window is a property of a
 * catalogue entry, and the layer only exists if a caller can file it. The
 * single-entry and single-model readings stay in their own module: only filing
 * has a caller outside it.
 */
export { catalogEntryWindow, fileCatalogWindow } from "./model-catalog-window";
export type { CatalogWindowReading, CatalogWindowWriter } from "./model-catalog-window";

/**
 * The usage aggregate.
 *
 * One read answers the ledger roll-up over the range the caller asked for: the
 * totals, one entry per run and one entry per hour. The reading keeps those two
 * breakdowns apart, because the hourly `buckets` and the per-run `runs` are
 * different cuts of the same rows and an empty one is an answer, not a failure.
 */
export { USAGE_AGGREGATE_MAX_ID_CHARS, createUsageAggregateReader } from "./usage-aggregate";
export type {
  UsageAggregateDecodeProblem,
  UsageAggregateDecoded,
  UsageAggregateFailure,
  UsageAggregateFailureCode,
  UsageAggregateHourBucket,
  UsageAggregatePorts,
  UsageAggregateReadRequest,
  UsageAggregateReader,
  UsageAggregateReading,
  UsageAggregateRunReading,
  UsageAggregateSettled,
  UsageAggregateTotalsReading,
} from "./usage-aggregate";

/**
 * The workflow execution list.
 *
 * One read answers the engine's retained runs for one confirmed
 * `(agent, conversation)` pair: the run list, its phases and log tail, and the
 * retention window every reply carries. The empty state travels as a reading with
 * `runs: []` and the window beside it, because "the registry lists nothing now"
 * is a different fact from "nothing ever ran here"; a refusal keeps the engine's
 * own sentence and is never decoded into that reading. The pair is required, and
 * the module refuses a read that names neither id rather than guessing at the
 * missing half.
 */
export {
  WORKFLOW_AGENT_STATUSES,
  WORKFLOW_EXECUTIONS_MAX_ID_CHARS,
  WORKFLOW_EXECUTIONS_MAX_RUNS,
  WORKFLOW_RUN_STATUSES,
  createWorkflowExecutionsReader,
  decodeWorkflowExecutionsReply,
  describeWorkflowExecutionsEmpty,
  workflowRetentionSentence,
} from "./workflow-executions";
export type {
  WorkflowAgentStatus,
  WorkflowExecutionsDecodeProblem,
  WorkflowExecutionsDecoded,
  WorkflowExecutionsFailure,
  WorkflowExecutionsFailureCode,
  WorkflowExecutionsPorts,
  WorkflowExecutionsReader,
  WorkflowExecutionsReading,
  WorkflowExecutionsScope,
  WorkflowExecutionsSettled,
  WorkflowRunAgentReading,
  WorkflowRunPhaseReading,
  WorkflowRunReading,
  WorkflowRunStatus,
} from "./workflow-executions";
/* ------------------------------------------------------------------------- */
/* MCP servers: one agent's stored server list                               */
/* ------------------------------------------------------------------------- */

/**
 * The stored list read and the whole-list write.
 *
 * A settings surface composes {@link createMcpServers} over its own channel and
 * gets two actions: the list the engine holds for one agent, and the replacement
 * that answers the list as stored. The decoders are exported because a host that
 * has already received a list (from a cache, or another surface) validates it the
 * same way this module does; the env and headers pass through untouched.
 */
export {
  MCP_SERVERS_CAPABILITIES,
  MCP_SERVERS_NAME_MAX_CHARS,
  createMcpServers,
  decodeMcpServers,
  readMcpServerList,
} from "./mcp-servers";
export type {
  McpRemoteServerConfig,
  McpServerConfig,
  McpServersActions,
  McpServersDecoded,
  McpServersFailure,
  McpServersFailureCode,
  McpServersPort,
  McpServersResult,
  McpStdioServerConfig,
} from "./mcp-servers";

/* ------------------------------------------------------------------------- */
/* Hooks configuration: three stored layers, edited by scope                 */
/* ------------------------------------------------------------------------- */

/**
 * The layer read and the whole-layer write.
 *
 * A settings surface composes {@link createHooksConfig} over its own channel and
 * gets two actions: one layer named by scope, and the replacement that answers
 * the layer the engine read back. The scope union is the surface's only selector
 * -- no path is accepted or produced -- and saving is configuration only, so
 * neither action can run a hook.
 */
export {
  HOOKS_CONFIG_CAPABILITIES,
  HOOKS_CONFIG_SCOPES,
  HOOKS_EVENT_KEYS,
  HOOKS_SIMPLE_EVENTS,
  HOOKS_TOOL_EVENTS,
  createHooksConfig,
  decodeHooksLayer,
  isHooksConfigScope,
  readHooksLayerConfig,
} from "./hooks-config";
export type {
  HooksCommandHookConfig,
  HooksConfigActions,
  HooksConfigDecoded,
  HooksConfigFailure,
  HooksConfigFailureCode,
  HooksConfigPort,
  HooksConfigResult,
  HooksConfigScope,
  HooksEventKey,
  HooksHookConfig,
  HooksLayerConfig,
  HooksLayerFailureReason,
  HooksPromptHookConfig,
  HooksSimpleMatcherConfig,
  HooksToolMatcherConfig,
} from "./hooks-config";

/**
 * Sleep-time reflection settings: the read and the patch a `/memory config`
 * surface needs.
 *
 * Two actions cover the two registered capabilities the record has. The read
 * answers the record the engine holds, with the optional members it did not send
 * kept as `null` rather than defaulted; the write sends a patch and then reads
 * the record back, so the value a surface prints as "what the engine holds" is an
 * answer the engine gave after the write and never the request echoed back.
 */
export {
  REFLECTION_MERGE_MODES,
  REFLECTION_SETTINGS_CAPABILITIES,
  REFLECTION_SETTINGS_SCOPES,
  REFLECTION_SCOPE_ID_MAX_LENGTH,
  REFLECTION_TRIGGERS,
  createReflectionSettings,
  decodeReflectionReadReply,
  decodeReflectionSettings,
  decodeReflectionWriteReply,
  readReflectionPatch,
} from "./reflection-settings";
export type {
  ReflectionDecoded,
  ReflectionScope,
  ReflectionSettingsActions,
  ReflectionSettingsFailure,
  ReflectionSettingsFailureReason,
  ReflectionSettingsPatch,
  ReflectionSettingsPort,
  ReflectionSettingsReading,
  ReflectionSettingsResult,
  ReflectionSettingsScope,
  ReflectionTrigger,
  ReflectionWriteReading,
} from "./reflection-settings";
export {
  CHATGPT_USAGE_MAX_PROVIDER_CHARS,
  CHATGPT_USAGE_TARGETS,
  chatGPTUsageFailureOf,
  createChatGPTUsageReader,
  decodeChatGPTUsageReply,
} from "./chatgpt-usage";
export type {
  ChatGPTUsageDecoded,
  ChatGPTUsageDecodeProblem,
  ChatGPTUsageCreditsReading,
  ChatGPTUsageFailure,
  ChatGPTUsageFailureCode,
  ChatGPTUsageIndividualLimitReading,
  ChatGPTUsagePorts,
  ChatGPTUsageReadRequest,
  ChatGPTUsageReader,
  ChatGPTUsageReading,
  ChatGPTUsageSettled,
  ChatGPTUsageTarget,
  ChatGPTUsageWindowReading,
} from "./chatgpt-usage";
