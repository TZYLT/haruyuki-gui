import { describe, expect, it } from "vitest";

import { CONTEXT_PENDING_CHANNEL } from "../../../shared/channels/context-pending.js";
import {
  AGENT_COMMAND_ASK_CHANNEL,
  AGENT_COMMAND_CHANNEL,
} from "../../../shared/channels/agent-command.js";
import { FEEDBACK_REPORT_CHANNEL } from "../../../shared/channels/feedback.js";
import { MAINTENANCE_COMMAND_CHANNEL } from "../../../shared/channels/maintenance-command.js";
import { MAINTENANCE_RECORDS_CHANNEL } from "../../../shared/channels/maintenance-records.js";
import { MEMORY_RUN_CHANNEL } from "../../../shared/channels/memory.js";
import { MESSAGE_SEARCH_CHANNEL } from "../../../shared/channels/message-search.js";
import { MOD_COMMAND_RUN_CHANNEL } from "../../../shared/channels/mod-command.js";
import {
  TOPIC_LIST_CHANNEL,
  TOPIC_MARK_CHANNEL,
  TOPIC_SHOW_CHANNEL,
} from "../../../shared/channels/topic.js";
import { WORKFLOW_RUNS_CHANNEL } from "../../../shared/channels/workflow.js";
import { DREAM_RUN_CHANNEL } from "../../../shared/channels/dream.js";
import { QUOTA_CHANNELS } from "../../../shared/channels/quota.js";
import { QUEUE_REMOVE_CHANNEL } from "../../../shared/channels/queue.js";
import { SCHEDULE_RUN_CHANNEL } from "../../../shared/channels/schedule.js";
import { WORKSPACE_TREE_CHANNELS } from "../../../shared/channels/workspace-tree.js";
import { AUTOSTART_RUN_CHANNEL } from "../../../shared/channels/autostart.js";
import {
  ABOUT_INFO_CHANNEL,
  ABOUT_OPEN_CHANNEL,
  ABOUT_REVEAL_CHANNEL,
  CHANNEL_ALLOWLIST,
  BRIDGE_CHANNEL_NAMES,
  BRIDGE_VERSION as SHARED_VERSION,
  DIAGNOSTICS_CHANNELS,
  DROPPED_FILES_CHANNEL,
  HOME_SETTINGS_CHANNELS,
  SETTINGS_CHANNELS,
  UPDATE_CHECK_CHANNEL,
  USAGE_CHANNELS,
  validateChannelName,
} from "../../../shared/bridge.js";
import {
  APP_PING,
  BRIDGE_VERSION,
  FRAME_CHANNEL_KEYS,
  FRAME_DELIVER,
  FRAME_SUBMIT,
  LAYOUT_SAVE,
  TERMINAL_ACK,
  TERMINAL_NOTICE,
  channelFor,
  isFrameChannelKey,
} from "../channels.js";

/** Every channel D3 owns or registers; one list so a typo fails once. */
const D3_CHANNELS = [
  FRAME_SUBMIT,
  FRAME_DELIVER.control,
  FRAME_DELIVER.stream,
  FRAME_DELIVER.bulk,
  LAYOUT_SAVE,
  TERMINAL_ACK,
  TERMINAL_NOTICE,
  APP_PING,
] as const;

describe("bridge channel names", () => {
  it("all pass the channel-name grammar", () => {
    for (const name of D3_CHANNELS) {
      expect(validateChannelName(name).ok, name).toBe(true);
    }
  });

  it("are all in the frozen allowlist", () => {
    for (const name of D3_CHANNELS) {
      expect(CHANNEL_ALLOWLIST, name).toContain(name);
    }
  });

  it("keeps the allowlist at exactly the channels the shipped shells register", () => {
    // The channels the list holds besides the ones this module owns: the
    // dropped-file report, the three diagnostics commands, the runtime
    // channels, the layout read path and the display-preference pair, the command
    // layer's invoke channel, the conversation-history read, and the about
    // window's three. The comparison stays exact rather than "contains": an
    // unnoticed extra entry is the failure this assertion exists to catch.
    expect([...CHANNEL_ALLOWLIST].sort()).toEqual(
      [
        ...D3_CHANNELS,
        DROPPED_FILES_CHANNEL,
        DIAGNOSTICS_CHANNELS.export,
        DIAGNOSTICS_CHANNELS.relaunch,
        DIAGNOSTICS_CHANNELS.quit,
        BRIDGE_CHANNEL_NAMES.layoutState,
        // The read and the write the renderer has for a display preference.
        BRIDGE_CHANNEL_NAMES.prefsState,
        BRIDGE_CHANNEL_NAMES.prefsSave,
        // One page of parsed conversation history; the parse is in the main process.
        BRIDGE_CHANNEL_NAMES.conversationHistory,
        BRIDGE_CHANNEL_NAMES.conversationList,
        BRIDGE_CHANNEL_NAMES.conversationCreate,
        BRIDGE_CHANNEL_NAMES.conversationDelete,
        BRIDGE_CHANNEL_NAMES.conversationUpdate,
        BRIDGE_CHANNEL_NAMES.conversationFork,
        BRIDGE_CHANNEL_NAMES.conversationModel,
        // The topic index, parsed in the main process for the same reason: a
        // divider is drawn from two fields of an engine block the renderer may not
        // read for itself. The selection channel is the one write beside it.
        BRIDGE_CHANNEL_NAMES.topicBoundaries,
        BRIDGE_CHANNEL_NAMES.topicSelection,
        // One compaction step. A request channel like the two above, and for the
        // same reason: the reply is read by a parser in a Node package the
        // renderer may only type-import, so it crosses as data.
        BRIDGE_CHANNEL_NAMES.compaction,
        // The three a page uses itself: send one message, and read or write the
        // draft it is typing into. All three answer before the engine is ready,
        // because the page mounts before the child is up.
        BRIDGE_CHANNEL_NAMES.conversationSend,
        // One answered approval. Same direction and same reason as the send: the
        // page holds the decision the engine is waiting for, and the channel
        // answers before the engine is ready so a press is a refusal it can show.
        BRIDGE_CHANNEL_NAMES.approvalAnswer,
        BRIDGE_CHANNEL_NAMES.draftRead,
        BRIDGE_CHANNEL_NAMES.draftWrite,
        // The settings page's engine-home section. Discovery and the native
        // chooser only inspect a directory; the third channel is the
        // confirmation that restarts the engine and persists the choice.
        ...Object.values(HOME_SETTINGS_CHANNELS),
        // The shared settings page's verbs and its connection-generation push.
        // The page is mounted above the frame, so both routes are window-wide.
        ...Object.values(SETTINGS_CHANNELS),
        // The usage section's held reading and its one refresh action. The read
        // channel is also the main process's push when a turn ends.
        ...Object.values(USAGE_CHANNELS),
        // The plan-quota section's one read, answered on demand from the same
        // command client the usage pair is built over.
        ...Object.values(QUOTA_CHANNELS),
        // The workspace data plane's pair: one subtree read and one file read.
        ...Object.values(WORKSPACE_TREE_CHANNELS),
        // The queue's one write: drop a parked turn from the verified pane.
        QUEUE_REMOVE_CHANNEL,
        BRIDGE_CHANNEL_NAMES.commandInvoke,
        // The runtime-declared mod command route: a declaration the page drew and
        // the pair it holds, re-checked against the live connection before a send.
        MOD_COMMAND_RUN_CHANNEL,
        // The agent directory's verbs and the one question routed through the
        // window's agent selection.
        AGENT_COMMAND_CHANNEL,
        AGENT_COMMAND_ASK_CHANNEL,
        // The maintenance command route: a closed verb list in, one shared outcome
        // out.
        MAINTENANCE_COMMAND_CHANNEL,
        // The maintenance records route: the pane's own background processes and
        // the stop the list enables.
        MAINTENANCE_RECORDS_CHANNEL,
        // The local feedback report route: one export and the folder it went to.
        // The renderer never touches the file system, so this is a request the
        // main process answers with a path, a byte count and what went in.
        FEEDBACK_REPORT_CHANNEL,
        // One search over the pane's own scope, with the claim that makes the
        // scope the pane's rather than the payload's.
        MESSAGE_SEARCH_CHANNEL,
        // The conversation footer's workflow-run read: the pane claim in, the
        // retained runs of the pair that claim was verified for out.
        WORKFLOW_RUNS_CHANNEL,
        // The memory page's one route: an operation and the claim that says whose
        // store it touches.
        MEMORY_RUN_CHANNEL,
        // The topic page's pair: the three list shapes and the one write.
        TOPIC_LIST_CHANNEL,
        TOPIC_MARK_CHANNEL,
        // The preview one topic exports: a transcript rebuilt in the main
        // process, then handed to the page's save callback.
        TOPIC_SHOW_CHANNEL,
        // The dream page's route: six verbs over one agent's settings and note
        // queue, each carrying the claim that names the agent.
        DREAM_RUN_CHANNEL,
        // The scheduled-task route: one operation and the claim whose agent
        // owns the task. Item writes name only a task id, so the route reads the
        // task back before it writes.
        SCHEDULE_RUN_CHANNEL,
        // The settings page's per-home login item: one read, and one write that
        // answers with the state the machine holds afterwards.
        AUTOSTART_RUN_CHANNEL,
        // One pane's claim on the conversation it shows. The main process verifies
        // the pair and answers a token, so the renderer never restates a target
        // that the shell would have to take on trust.
        BRIDGE_CHANNEL_NAMES.conversationBind,
        // Writing one conversation's context window, issued by a narrow action in
        // the main process because the capability is settings-only on the
        // renderer's command channel.
        BRIDGE_CHANNEL_NAMES.contextLimit,
        // One conversation's pending-prefix report, issued by the narrow action in
        // the main process so an engine that cannot serve the read answers
        // "refused" instead of an empty list.
        CONTEXT_PENDING_CHANNEL,
        // The renderer's one-way diagnostic route: a short code and counters, so a
        // fault inside that process leaves a line in the log a support bundle
        // collects instead of only a console message nobody gathers.
        BRIDGE_CHANNEL_NAMES.diagEvent,
        "bridge:control.runtime.failed",
        // The status push beside the failure one: the window's watch stops on its
        // first ready answer, so a conversation pair that a send creates after it
        // has no poll left to reach the page.
        "bridge:control.runtime.changed",
        "bridge:control.runtime.log",
        "bridge:control.runtime.pick",
        "bridge:control.runtime.reset",
        "bridge:control.runtime.status",
        // The conflict page's two answers to a held home: a takeover after its
        // inline confirmation, and a reconnect after this window lost the home.
        "bridge:control.runtime.home-action",
        UPDATE_CHECK_CHANNEL,
        ABOUT_INFO_CHANNEL,
        ABOUT_OPEN_CHANNEL,
        ABOUT_REVEAL_CHANNEL,
      ].sort(),
    );
  });

  // This assertion is the ONLY reason the two copies exist; deleting either
  // copy without reading `channels.ts`'s header re-introduces the shared-chunk
  // preload failure.
  it("mirrors the shared names the preload and renderer use", () => {
    expect(BRIDGE_VERSION).toBe(SHARED_VERSION);
    expect(FRAME_SUBMIT).toBe(BRIDGE_CHANNEL_NAMES.frameSubmit);
    expect(FRAME_DELIVER).toEqual(BRIDGE_CHANNEL_NAMES.frameDeliver);
    expect(LAYOUT_SAVE).toBe(BRIDGE_CHANNEL_NAMES.layoutSave);
    expect(TERMINAL_ACK).toBe(BRIDGE_CHANNEL_NAMES.terminalAck);
    expect(TERMINAL_NOTICE).toBe(BRIDGE_CHANNEL_NAMES.terminalNotice);
    expect(APP_PING).toBe(BRIDGE_CHANNEL_NAMES.appPing);
  });

  it("maps each frame channel to one delivery channel", () => {
    expect(FRAME_CHANNEL_KEYS).toEqual(["control", "stream", "bulk"]);
    expect(channelFor("control")).toBe("bridge:control.frame.deliver");
    expect(channelFor("stream")).toBe("bridge:stream.frame.deliver");
    expect(channelFor("bulk")).toBe("bridge:bulk.frame.deliver");
  });
});

describe("frame channel guard", () => {
  it("accepts exactly the three frame channels", () => {
    for (const value of ["control", "stream", "bulk"]) {
      expect(isFrameChannelKey(value)).toBe(true);
    }
  });

  it("refuses prototype keys and non-strings", () => {
    for (const value of ["toString", "__proto__", "Control", "", 1, null, undefined]) {
      expect(isFrameChannelKey(value)).toBe(false);
    }
  });
});
