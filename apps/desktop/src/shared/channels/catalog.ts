/**
 * The channel catalogue: the one flat allowlist, assembled from the per-domain
 * declarations beside this file.
 *
 * Why the assembly lives here
 *   The preload decides whether a call may touch IPC by comparing one string
 *   with one array. Two arrays, one per domain, would mean two `includes` calls
 *   and therefore two chances to answer differently for the same name. The
 *   declarations are split by domain so that adding a channel touches one small
 *   file; the list they are collected into stays single, flat and exact.
 */

import {
  ABOUT_INFO_CHANNEL,
  ABOUT_OPEN_CHANNEL,
  ABOUT_REVEAL_CHANNEL,
  UPDATE_CHECK_CHANNEL,
} from "./about.js";
import { AGENT_COMMAND_ASK_CHANNEL, AGENT_COMMAND_CHANNEL } from "./agent-command.js";
import { AUTOSTART_RUN_CHANNEL } from "./autostart.js";
import { CONVERSATION_CHANNEL_NAMES, CONVERSATION_HISTORY_CHANNEL } from "./conversation.js";
import { CONTEXT_PENDING_CHANNEL } from "./context-pending.js";
import { DIAGNOSTICS_CHANNEL_NAMES, DIAGNOSTICS_CHANNELS } from "./diagnostics.js";
import { DREAM_RUN_CHANNEL } from "./dream.js";
import { DROPPED_FILES_CHANNEL, FRAME_CHANNEL_NAMES } from "./frame.js";
import { FEEDBACK_REPORT_CHANNEL } from "./feedback.js";
import { MAINTENANCE_COMMAND_CHANNEL } from "./maintenance-command.js";
import { MAINTENANCE_RECORDS_CHANNEL } from "./maintenance-records.js";
import { MEMORY_RUN_CHANNEL } from "./memory.js";
import { MESSAGE_SEARCH_CHANNEL } from "./message-search.js";
import { MOD_COMMAND_RUN_CHANNEL } from "./mod-command.js";
import { QUOTA_CHANNELS } from "./quota.js";
import { QUEUE_REMOVE_CHANNEL } from "./queue.js";
import { SCHEDULE_RUN_CHANNEL } from "./schedule.js";
import { WORKSPACE_TREE_CHANNELS } from "./workspace-tree.js";
import { TOPIC_LIST_CHANNEL, TOPIC_MARK_CHANNEL, TOPIC_SHOW_CHANNEL } from "./topic.js";
import { HOME_SETTINGS_CHANNELS, PREF_CHANNEL_NAMES, SETTINGS_CHANNELS } from "./settings.js";
import { USAGE_CHANNELS } from "./usage.js";
import { WORKFLOW_RUNS_CHANNEL } from "./workflow.js";

import { RUNTIME_CHANNELS } from "../runtime-channels.js";

/**
 * The channel names the bridge registers, assembled in one table so the preload
 * allowlist, the main-process handlers and the renderer's subscriptions cannot
 * drift apart.
 *
 * The keys come from the domain declarations beside this file; the object is
 * built here so a reader has one place to look for the complete set, and the
 * allowlist below can name each channel once.
 *
 * The frame envelope and the three frame channels (`control`, `stream`, `bulk`)
 * are frozen. These names are IPC pipes, not frame types: a frame's `ch` says
 * which semantic channel it belongs to, while these names say which
 * `ipcRenderer` channel carries the serialized string.
 */
export const BRIDGE_CHANNEL_NAMES = Object.freeze({
  ...FRAME_CHANNEL_NAMES,
  ...PREF_CHANNEL_NAMES,
  ...CONVERSATION_CHANNEL_NAMES,
  ...DIAGNOSTICS_CHANNEL_NAMES,
} as const);

/**
 * The channels the main process answers.
 *
 * `ping` is the first and stays: it is the channel that makes the allow *and*
 * deny paths exercisable -- with an empty list every call would be refused and
 * the accept path would be untested code. Then come the three diagnostics
 * commands, registered by `main/diagnostics/ipc.ts`; the dropped-file report
 * (the preload's `File` conversion); and the seven bridge channels (frame
 * submit/deliver, layout save, terminal ack/notice), registered by
 * `main/bridge/register.ts`. The two display-preference channels have their
 * handler bodies in that same file and are registered by `main/prefs/wiring.ts`,
 * because their provider -- the prefs store -- exists only once the composition
 * root has read it. The conversation-history channel is registered by
 * `main/runtime/shell.ts` for the same kind of reason: its provider is the
 * command client the runtime already holds. Channels grow; the three members do not.
 *
 * Frozen at runtime as well as in the type, because the same array is handed to
 * the renderer through the bridge and read as a diagnostic: a renderer that
 * could push into it would be able to change what the preload then accepts.
 */
export const CHANNEL_ALLOWLIST: readonly string[] = Object.freeze([
  "bridge:control.app.ping",
  DIAGNOSTICS_CHANNELS.export,
  DIAGNOSTICS_CHANNELS.relaunch,
  DIAGNOSTICS_CHANNELS.quit,
  // The dropped-file report. The drop listener runs inside the preload (a `File`
  // cannot be read from the main process at all), so this channel carries an
  // already-converted `{name, path}[]` rather than files. The bridge is frozen at
  // three *members*; channels grow, members do not.
  DROPPED_FILES_CHANNEL,
  BRIDGE_CHANNEL_NAMES.frameSubmit,
  BRIDGE_CHANNEL_NAMES.frameDeliver.control,
  BRIDGE_CHANNEL_NAMES.frameDeliver.stream,
  BRIDGE_CHANNEL_NAMES.frameDeliver.bulk,
  BRIDGE_CHANNEL_NAMES.layoutSave,
  BRIDGE_CHANNEL_NAMES.layoutState,
  // The display-preference pair: one read, one write, and the write names the only
  // three values the renderer is allowed to change (density, theme mode, contrast).
  BRIDGE_CHANNEL_NAMES.prefsSave,
  BRIDGE_CHANNEL_NAMES.prefsState,
  // One page of a conversation's history, parsed in the main process. It carries
  // blocks, not messages, because the content model belongs to a Node package the
  // renderer may only type-import.
  CONVERSATION_HISTORY_CHANNEL,
  // The topic boundaries of one conversation, parsed in the main process. The
  // parse reads an engine answer and the engine's own `topic_list` wire, so it
  // lives beside the history parse for the same reason: the renderer may
  // type-import the Node packages and never value-import them.
  BRIDGE_CHANNEL_NAMES.topicBoundaries,
  BRIDGE_CHANNEL_NAMES.topicSelection,
  // One compaction step, in and out. A request channel rather than a framed one:
  // prepare, commit and cancel each answer once and then say nothing. The reply
  // crosses unread for the same reason a history page does -- the parsers live in
  // a Node package the renderer may only type-import.
  BRIDGE_CHANNEL_NAMES.compaction,
  // Sending one message into the conversation the page is showing. The reply is
  // the dispatcher's three arms, not a boolean: a page has to be able to say why
  // a message did not leave.
  BRIDGE_CHANNEL_NAMES.conversationSend,
  BRIDGE_CHANNEL_NAMES.conversationList,
  BRIDGE_CHANNEL_NAMES.conversationCreate,
  BRIDGE_CHANNEL_NAMES.conversationDelete,
  BRIDGE_CHANNEL_NAMES.conversationUpdate,
  BRIDGE_CHANNEL_NAMES.conversationFork,
  BRIDGE_CHANNEL_NAMES.conversationModel,
  // Answering one waiting approval, in the same direction and for the same
  // reason: the page holds the answer the engine is waiting for, and the reply
  // is the command layer's arms rather than a boolean.
  BRIDGE_CHANNEL_NAMES.approvalAnswer,
  // The draft pair, one conversation at a time. Kept out of the layout document
  // on purpose: a draft is unsent text, not a window arrangement, and it has to
  // survive the window closing.
  BRIDGE_CHANNEL_NAMES.draftRead,
  BRIDGE_CHANNEL_NAMES.draftWrite,
  // The settings page's engine-home section. Three channels, not one verb
  // channel: discovery and the native picker never change the active home, and
  // the separate confirmation names exactly the candidate path the page drew.
  ...Object.values(HOME_SETTINGS_CHANNELS),
  // The shared settings page's verbs and its connection-generation push. The
  // page is mounted above the frame, so both routes are window-wide rather than
  // one per pane; authorisation is performed in the main process against the
  // session this window currently shows.
  ...Object.values(SETTINGS_CHANNELS),
  // The usage section's pair: the held reading, and the one action that asks the
  // engine again. The read channel is also the push the main process sends when
  // a turn ends, which is why the page can stay current without a poll.
  ...Object.values(USAGE_CHANNELS),
  // The plan-quota section's one read. It is a channel rather than a frame
  // because an account's usage is asked for on demand; listed here because the
  // preload refuses a name it cannot find, and a route that works in the main
  // process but not from the page is exactly the silent failure this list exists
  // to prevent.
  ...Object.values(QUOTA_CHANNELS),
  // The workspace data plane's pair: one depth-bounded subtree read and one file
  // read. Two channels because the two answers are different shapes asked at
  // different moments; listed here for the reason every name is: the preload
  // refuses a name it cannot find.
  ...Object.values(WORKSPACE_TREE_CHANNELS),
  // The queue's one write: drop a parked turn from the conversation the presenting
  // pane was verified for. Listed here because the preload refuses a name it cannot
  // find, and a route that works in the main process and not from the page is
  // exactly the silent failure this list exists to prevent.
  QUEUE_REMOVE_CHANNEL,
  BRIDGE_CHANNEL_NAMES.commandInvoke,
  // The runtime-declared mod command route. A declared command is not a renderer
  // verb: the page sends the declaration it drew and the pair it holds, and the
  // main process re-checks both against the live connection before a byte moves.
  MOD_COMMAND_RUN_CHANNEL,
  // The agent directory's verbs, and the one question that is routed through the
  // window's agent selection rather than naming an agent itself.
  AGENT_COMMAND_CHANNEL,
  AGENT_COMMAND_ASK_CHANNEL,
  // The maintenance command route: a closed verb list and the reader's argument
  // text in, one shared outcome out.
  MAINTENANCE_COMMAND_CHANNEL,
  // The maintenance records route: the pane's own background processes and the
  // stop the list enables. Listed here for the reason every name is: the preload
  // refuses a name it cannot find.
  MAINTENANCE_RECORDS_CHANNEL,
  // The local feedback report route: one export and the folder it went to. The
  // renderer never touches the file system, so this is a request the main process
  // answers with a path, a byte count and what went in. Listed here because the
  // preload refuses a name it cannot find, which is what a route that works in
  // the main process and not from the page looks like.
  FEEDBACK_REPORT_CHANNEL,
  // One search over the pane's own scope: query and claim in, a reading or a
  // classified refusal out. Listed here because the preload refuses a name it
  // cannot find, which is what a route that works in the main process and not
  // from the page looks like.
  MESSAGE_SEARCH_CHANNEL,
  // The conversation footer's workflow-run read: the pane claim in, the retained
  // runs of the pair that claim was verified for out. A channel of its own rather
  // than a frame, because the reading is a capability's answer and the renderer
  // may not name the capability. Listed here because the preload refuses a name
  // it cannot find, which is what a route that works in the main process and not
  // from the page looks like.
  WORKFLOW_RUNS_CHANNEL,
  // The memory page's one route: an operation and the pane claim that says whose
  // store it touches. One channel rather than six, because every operation shares
  // the claim and the reply's discriminator; listed here because the preload
  // refuses a name it cannot find, which is what a route that works in the main
  // process and not from the page looks like.
  MEMORY_RUN_CHANNEL,
  // The dream page's one route: an operation and the pane claim that says whose
  // queue and settings it reads or writes. One channel rather than six, because
  // every operation shares the claim and the reply's operation discriminator;
  // listed here because the preload refuses a name it cannot find, which is what
  // a route that works in the main process and not from the page looks like.
  DREAM_RUN_CHANNEL,
  // The topic page's three routes: the three list shapes, the one write, and one
  // marker's rebuilt text. Three channels rather than one because a reading, a
  // receipt and a preview are different answers, and a page that asked for a list
  // must not be handed either of the other two.
  TOPIC_LIST_CHANNEL,
  TOPIC_MARK_CHANNEL,
  TOPIC_SHOW_CHANNEL,
  // The scheduled-task route: an operation and the pane claim that says whose
  // tasks it touches. One channel for the whole family because every operation
  // shares the claim and the reply's discriminator; listed here because the
  // preload refuses a name it cannot find, which is what a route that works in
  // the main process and not from the page looks like.
  SCHEDULE_RUN_CHANNEL,
  // The settings page's per-home login item: one read, and one write that
  // answers with the state the machine holds afterwards. Listed here because the
  // preload refuses a name it cannot find, which is what a route that works in
  // the main process and not from the page looks like.
  AUTOSTART_RUN_CHANNEL,
  // The pane-binding claim. Listed for the same reason every other channel here
  // is: the preload refuses a name it cannot find, so a route that works in the
  // main process and not from the page is exactly the silent failure this list
  // exists to prevent.
  BRIDGE_CHANNEL_NAMES.conversationBind,
  // Writing one conversation's context window. A route of its own because the
  // capability that writes an agent's settings is one the renderer may not name;
  // the narrow action in the main process issues it. Listed here for the reason
  // every name is: the preload refuses a name it cannot find.
  BRIDGE_CHANNEL_NAMES.contextLimit,
  // One conversation's pending-prefix report. A route of its own because the
  // answer's shape is the fact: an engine that cannot hold a frozen prefix
  // refuses, and a reader that saw an empty list instead could not tell that
  // refusal from "nothing is waiting". Listed here for the reason every name is:
  // the preload refuses a name it cannot find.
  CONTEXT_PENDING_CHANNEL,
  BRIDGE_CHANNEL_NAMES.terminalAck,
  BRIDGE_CHANNEL_NAMES.terminalNotice,
  // The renderer's one-way diagnostic route. It has to be listed here or the
  // preload refuses it before the handler is ever reached -- which is what
  // happened when it was first added: the route was registered, the page called it,
  // and nothing was written, so the very instrument meant to explain a silent
  // failure failed silently too.
  BRIDGE_CHANNEL_NAMES.diagEvent,
  // The runtime surface: status, pick, reset, failed push and log. The error
  // page is the only consumer; the engine controller answers.
  ...RUNTIME_CHANNELS,
  // The about window's three. `update.check` is registered by
  // `main/update-check.ts`; `about.info`/`about.open` are allowed ahead of their
  // handlers for the reason given where they are declared.
  UPDATE_CHECK_CHANNEL,
  ABOUT_INFO_CHANNEL,
  ABOUT_OPEN_CHANNEL,
  ABOUT_REVEAL_CHANNEL,
]);
