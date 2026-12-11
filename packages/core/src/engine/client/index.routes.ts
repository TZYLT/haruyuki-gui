/**
 * The client's route half: the per-route data planes a shell mounts - message
 * search and its snippet, the topic service, the schedule grammar and actions,
 * the dream protocol, and the workspace tree.
 *
 * The capability names a route has to state are declared here rather than in a
 * shell: `scripts/check-capabilities.mjs` refuses a capability literal under
 * `apps/desktop/src` and `apps/vscode/src`, so the spelling lives with the
 * command layer.
 *
 * One of the domain barrels `./index.ts` joins. It promises nothing the entry
 * does not name.
 */

import { DREAM_SETTINGS_CAPABILITIES } from "./dream-capabilities";

/* ------------------------------------------------------------------------- */
/* Message search: the read a shell's search route mounts                    */
/* ------------------------------------------------------------------------- */

/**
 * The capability a shell's search route issues.
 *
 * A capability name is command-layer vocabulary, which is why it is exported
 * here rather than written down in a shell: `scripts/check-capabilities.mjs`
 * refuses the literal under `apps/desktop/src` and `apps/vscode/src`, and both
 * shells need to name this one when they compose the action over their command
 * invoker. It is not a wire id; `wireIdOf` still resolves that from the table.
 */
export const MESSAGE_SEARCH_CAPABILITY = "message.search" as const;

/**
 * The action, the ports and the wire request.
 *
 * One import site for the command: a shell composes {@link createMessageSearch}
 * over its own sender, and its route forwards what the action settled to. The
 * request vocabulary lives in `message-search-query.ts` and the answer decoder in
 * `message-search-results.ts`; both are re-exported from the action module.
 */
export {
  MESSAGE_SEARCH_DEFAULT_LIMIT,
  MESSAGE_SEARCH_DEFAULT_MODE,
  MESSAGE_SEARCH_MAX_LIMIT,
  MESSAGE_SEARCH_MIN_LIMIT,
  MESSAGE_SEARCH_MODES,
  buildMessageSearchRequest,
  createMessageSearch,
  decodeMessageSearchResponse,
} from "./message-search";
export type {
  MessageSearchAction,
  MessageSearchFailure,
  MessageSearchFailureCode,
  MessageSearchHit,
  MessageSearchPorts,
  MessageSearchReading,
  MessageSearchRequest,
  MessageSearchSettled,
  MessageSearchTransportReply,
  MessageSearchWireRequest,
} from "./message-search";

/**
 * The visible-text extraction a surface applies to a whole hit.
 *
 * Exported here for the same one-import-site reason: a page that renders search
 * results needs the snippet of a message it decoded, and the rule for what is
 * visible belongs beside the decode rather than in the page.
 */
export {
  MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS,
  extractMessageSearchSnippet,
} from "./message-search-snippet";
export type {
  MessageSearchSnippet,
  MessageSearchSnippetOptions,
  MessageSearchSnippetReason,
} from "./message-search-snippet";

/* ------------------------------------------------------------------------- */
/* Topics: the data plane a shell's topic route mounts                       */
/* ------------------------------------------------------------------------- */

/**
 * The capability a shell's topic write issues.
 *
 * A capability name is command-layer vocabulary, which is why it is exported here
 * rather than written down in a shell: the capability gate refuses the literal
 * under the shell trees. It is not a wire id; `wireIdOf` still resolves that from
 * the table. The read names its capability inside the data plane, because one
 * module already builds that request.
 */
export const TOPIC_MARK_CAPABILITY = "topic.mark" as const;

/**
 * The topic service, the list and write actions it composes, and the readings.
 *
 * A shell builds {@link createTopicService} over its five ports and hands the
 * mounted service to its route. The three list shapes, the agent-wide fan-out's
 * degradation reasons and the mark validation are the action's vocabulary; the
 * shell only forwards the verified claim's pair.
 */
export {
  TOPIC_ALL_MAX_CONVERSATIONS,
  TOPIC_INDEX_MAX_PAGES,
  TOPIC_INDEX_PAGE_LIMIT,
  TOPIC_MARK_SUMMARY_MAX_CHARS,
  TOPIC_MARK_TITLE_MAX_CHARS,
  createTopicService,
  createTopicTitleIndexReader,
  createTopicTranscriptReader,
  listTopics,
  markTopic,
  validateTopicMarkRequest,
} from "./topic";
export type {
  TopicAllDegradation,
  TopicAllDegradationReason,
  TopicAllMarkerRow,
  TopicAllReading,
  TopicBlockRow,
  TopicBlocksReading,
  TopicContextReading,
  TopicConversationsRead,
  TopicFailure,
  TopicFailureCode,
  TopicListMode,
  TopicListReading,
  TopicListRequest,
  TopicMarkBody,
  TopicMarkInput,
  TopicMarkReceipt,
  TopicMarkRequest,
  TopicMarkSent,
  TopicMarkerRow,
  TopicPorts,
  TopicService,
  TopicSettled,
  TopicShowReading,
  TopicShowRequest,
  TopicTitleIndexEntry,
  TopicTitleIndexRead,
  TopicTranscriptPage,
  TopicTranscriptPageRead,
  TopicTranscriptPageRequest,
  TopicTranscriptRow,
} from "./topic";

/* ------------------------------------------------------------------------- */
/* Schedule: the data plane a shell's scheduled-task route mounts            */
/* ------------------------------------------------------------------------- */

/**
 * The schedule action, its port and the readings it settles to.
 *
 * A shell composes {@link createScheduleActions} over its own command port and
 * hands the functions to its route; the action owns the payload shapes and which
 * refusals mean "no such task", so a shell never spells a wire id.
 */
export {
  SCHEDULE_MODULE_NAME,
  createScheduleActions,
  resolveScheduleTaskRef,
  scheduleShortId,
} from "./schedule";
export type {
  ScheduleAction,
  ScheduleActions,
  ScheduleCommandPort,
  ScheduleFailure,
  ScheduleRefResolution,
  ScheduleTaskView,
  ScheduleTriggerReceipt,
} from "./schedule";

/**
 * The `/schedule add` flag grammar: one source for the command surface and for a
 * page that draws the same options.
 *
 * The flag table, the required groups and the value validators are exported as a
 * unit because a consumer that parses a line needs the same vocabulary to explain
 * a refusal; re-stating either half elsewhere is the drift this module exists to
 * prevent. `parseScheduleAdd` is pure and takes the clock as an input, so a shell
 * can validate a draft without writing anything.
 */
export {
  isValidCronExpression,
  isValidScheduleTimeZone,
  parseScheduleAdd,
  SCHEDULE_ADD_FLAG_NAMES,
  SCHEDULE_ADD_REQUIRED_FLAGS,
  SCHEDULE_ADD_VISIBILITY_FLAGS,
} from "./schedule-syntax";
export type {
  ScheduleAddDraft,
  ScheduleAddParseOptions,
  ScheduleAddParseResult,
  ScheduleAddSchedule,
  ScheduleSyntaxError,
  ScheduleSyntaxErrorCode,
} from "./schedule-syntax";

/**
 * The capability names the dream route issues.
 *
 * One shell's route sends these six commands; spelling them there would put
 * command-layer vocabulary inside a shell tree, which the capability gate
 * refuses. The two settings names come from {@link DREAM_SETTINGS_CAPABILITIES},
 * which is also the entry a command-channel caller reads, so the spellings exist
 * once. Frozen so a caller cannot widen the list by accident.
 */
export const DREAM_CAPABILITIES = Object.freeze({
  status: "settings.getDreamStatus",
  settings: DREAM_SETTINGS_CAPABILITIES.read,
  setSettings: DREAM_SETTINGS_CAPABILITIES.write,
  run: "settings.dreamRun",
  notes: "queue.dreamNotesList",
  appendNote: "queue.dreamNoteAppend",
  removeNote: "queue.dreamNoteRemove",
  clearNotes: "queue.dreamNotesClear",
} as const);

/**
 * The dream settings capability names and the request bodies a caller builds.
 *
 * A shell that reaches the engine through the shared command channel — rather
 * than through the dream route — needs the name and the body shape; publishing
 * them here keeps one table for both callers.
 */
export {
  DREAM_SETTINGS_CAPABILITIES,
  dreamSettingsReadRequest,
  dreamSettingsWriteRequest,
} from "./dream-capabilities";
export type { DreamSettingsCapability, DreamSettingsRequest } from "./dream-capabilities";

/* ------------------------------------------------------------------------- */
/* Dream: the protocol a shell's dream route validates with                 */
/* ------------------------------------------------------------------------- */

/**
 * The dream protocol's bounds and validators.
 *
 * Dream's route composes its own requests over a sender, so this layer publishes
 * the limits and the pure validators rather than an action: a value the route
 * must refuse is refused here, once, instead of in every shell.
 */
export {
  DREAM_BUDGET_UNSUPPORTED_SENTENCE,
  DREAM_MAX_OVER_BUDGET_APPROVALS,
  DREAM_MAX_SILENCE_MINUTES,
  DREAM_NOTE_MAX_QUEUE,
  DREAM_NOTE_MAX_TEXT_CHARS,
  DREAM_QUEUE_FULL_SENTENCE,
  DREAM_RUN_BUDGET_MAX_TOKENS,
  DREAM_TRANSPORT_FAILED_SENTENCE,
  dreamRuntimeOf,
  validateDreamNoteText,
  validateDreamRunBudget,
  validateDreamSettingsPatch,
} from "./dream";
export { isUsableDreamId } from "./dream-protocol";
export type { DreamLink, DreamResult, DreamScope, DreamSettingsPatch, DreamStatus } from "./dream";

export * from "./workspace-tree";
