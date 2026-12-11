import { describe, expect, it, vi } from "vitest";

import {
  BRIDGE_CHANNEL_DENIED,
  BRIDGE_CHANNELS,
  BRIDGE_GLOBAL_NAME,
  type BridgeIpc,
  CHANNEL_ALLOWLIST,
  createBridge,
  guardChannel,
  type HaruyukiBridge,
  SETTINGS_CHANNELS,
  validateChannelName,
} from "../bridge.js";
import { AGENT_COMMAND_ASK_CHANNEL, AGENT_COMMAND_CHANNEL } from "../channels/agent-command.js";
import { AUTOSTART_RUN_CHANNEL } from "../channels/autostart.js";
import { DREAM_RUN_CHANNEL } from "../channels/dream.js";
import { FEEDBACK_REPORT_CHANNEL } from "../channels/feedback.js";
import { MAINTENANCE_COMMAND_CHANNEL } from "../channels/maintenance-command.js";
import { MEMORY_RUN_CHANNEL } from "../channels/memory.js";
import { MESSAGE_SEARCH_CHANNEL } from "../channels/message-search.js";
import { MOD_COMMAND_RUN_CHANNEL } from "../channels/mod-command.js";
import { SCHEDULE_RUN_CHANNEL } from "../channels/schedule.js";
import { TOPIC_LIST_CHANNEL, TOPIC_MARK_CHANNEL, TOPIC_SHOW_CHANNEL } from "../channels/topic.js";
import { WORKFLOW_RUNS_CHANNEL } from "../channels/workflow.js";

/** An IPC fake that records calls, so the deny path can be shown to skip them. */
function createFakeIpc() {
  const handlers = new Map<string, Array<(event: unknown, payload: unknown) => void>>();

  const invoke = vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>(() =>
    Promise.resolve(undefined),
  );

  const on = (channel: string, listener: (event: unknown, payload: unknown) => void): void => {
    handlers.set(channel, [...(handlers.get(channel) ?? []), listener]);
  };

  const removeListener = (
    channel: string,
    listener: (event: unknown, payload: unknown) => void,
  ): void => {
    handlers.set(
      channel,
      (handlers.get(channel) ?? []).filter((candidate) => candidate !== listener),
    );
  };

  const ipc: BridgeIpc = { invoke, on, removeListener };

  return { ipc, invoke, handlers };
}

/** The one channel D1 answers, so a test failure names the freeze rather than a literal. */
const PING = "bridge:control.app.ping";

describe("bridge shape", () => {
  it("exposes exactly the three frozen members", () => {
    const { ipc } = createFakeIpc();
    const bridge = createBridge(ipc);

    expect(Object.keys(bridge).sort()).toEqual(["channelAllowlist", "invoke", "on"]);
  });

  it("exposes nothing from Electron such as ipcRenderer or require", () => {
    const { ipc } = createFakeIpc();
    const bridge = createBridge(ipc) as HaruyukiBridge & Record<string, unknown>;

    expect(bridge.ipcRenderer).toBeUndefined();
    expect(bridge.require).toBeUndefined();
    expect(bridge.process).toBeUndefined();
    expect(bridge.Buffer).toBeUndefined();
  });

  it("uses the frozen global name the requirement doc names", () => {
    expect(BRIDGE_GLOBAL_NAME).toBe("haruyuki");
  });
});

describe("channel names", () => {
  it("freezes the three channels and their prefixes from the route doc", () => {
    expect(BRIDGE_CHANNELS).toEqual({
      control: "bridge:control",
      stream: "bridge:stream",
      bulk: "bridge:bulk",
    });
  });

  it("accepts a well-formed name on each of the three channels", () => {
    for (const prefix of Object.values(BRIDGE_CHANNELS)) {
      const result = validateChannelName(`${prefix}.app.ping`);

      expect(result.ok).toBe(true);
    }
  });

  it("accepts kebab-case and digits inside a segment", () => {
    expect(validateChannelName("bridge:stream.delta-batch.pull-2").ok).toBe(true);
  });

  it("rejects the empty string", () => {
    expect(validateChannelName("")).toEqual({ ok: false, reason: "empty" });
  });

  it("rejects a whitespace-only name as empty", () => {
    expect(validateChannelName("   ")).toEqual({ ok: false, reason: "empty" });
  });

  it("rejects a name with the wrong prefix", () => {
    expect(validateChannelName("ipc:control.app.ping")).toEqual({
      ok: false,
      reason: "wrong-prefix",
    });
  });

  it("rejects a scheme-like prefix", () => {
    // A scheme is the shape an attacker would choose to look familiar while
    // pointing somewhere else entirely.
    expect(validateChannelName("app://haruyuki/control.app.ping")).toEqual({
      ok: false,
      reason: "wrong-prefix",
    });
  });

  it("rejects an unknown channel", () => {
    expect(validateChannelName("bridge:admin.app.ping")).toEqual({
      ok: false,
      reason: "unknown-channel",
    });
  });

  it("rejects a prototype key as an unknown channel", () => {
    // `Object.hasOwn` rather than `in`, so this stays a refusal.
    expect(validateChannelName("bridge:toString.app.ping")).toEqual({
      ok: false,
      reason: "unknown-channel",
    });
  });

  it("rejects a missing action", () => {
    expect(validateChannelName("bridge:control.app")).toEqual({
      ok: false,
      reason: "missing-action",
    });
  });

  it("rejects a bare channel with no domain or action", () => {
    expect(validateChannelName("bridge:control")).toEqual({ ok: false, reason: "missing-action" });
  });

  it("rejects a name containing a space", () => {
    expect(validateChannelName("bridge:control.app.pi ng")).toEqual({
      ok: false,
      reason: "bad-shape",
    });
  });

  it("rejects an uppercase segment", () => {
    expect(validateChannelName("bridge:control.App.ping")).toEqual({
      ok: false,
      reason: "bad-shape",
    });
  });

  it("rejects an extra segment", () => {
    expect(validateChannelName("bridge:control.app.ping.extra")).toEqual({
      ok: false,
      reason: "bad-shape",
    });
  });

  it("rejects a segment with a path separator", () => {
    expect(validateChannelName("bridge:control.app/../../ping")).toEqual({
      ok: false,
      reason: "bad-shape",
    });
  });
});

describe("allowlist", () => {
  it("is frozen", () => {
    expect(Object.isFrozen(CHANNEL_ALLOWLIST)).toBe(true);
  });

  it("cannot be extended through the exported array", () => {
    const mutable = CHANNEL_ALLOWLIST as string[];
    const length = CHANNEL_ALLOWLIST.length;

    expect(() => mutable.push("bridge:control.app.evil")).toThrow();
    expect(CHANNEL_ALLOWLIST).toHaveLength(length);
  });

  it("registers D1's, D2's, D3's, D4's and G1's channels, and nothing else", () => {
    // The count is part of the contract: the red condition is a second prefix
    // appearing, and a list that quietly grew is how that happens unnoticed.
    //
    // The dropped-file report, the three diagnostics commands, the bridge's own
    // channels, the runtime channels, the layout read and the command entry,
    // the two display-preference channels that are the newest pair: a read and
    // a write for the one preference the renderer may change, and the one
    // conversation-history read that carries parsed blocks instead of messages.
    // The bridge's *members* are frozen, not its channel list.
    expect(CHANNEL_ALLOWLIST).toEqual([
      PING,
      "bridge:control.diagnostics.export",
      "bridge:control.diagnostics.relaunch",
      "bridge:control.diagnostics.quit",
      "bridge:control.resource.dropped",
      "bridge:control.frame.submit",
      "bridge:control.frame.deliver",
      "bridge:stream.frame.deliver",
      "bridge:bulk.frame.deliver",
      "bridge:control.layout.save",
      "bridge:control.layout.state",
      "bridge:control.prefs.save",
      "bridge:control.prefs.state",
      "bridge:control.conversation.history",
      // The topic index of one conversation. It travels as boundaries rather than
      // as the engine's blocks for the same reason the history page travels as
      // blocks: the parse needs a Node package the renderer may not load.
      "bridge:control.topic.boundaries",
      "bridge:control.topic.selection",
      // One compaction step. A request channel like the two above it, and for the
      // same reason: the reply is read by a parser in a Node package the renderer
      // may only type-import, so it crosses as data. This assertion is where a
      // channel addition is declared.
      "bridge:control.compaction.invoke",
      // The chat triplet: one message out, and the draft read/write pair the
      // page types into. Added with the conversation page's composer, and listed
      // here because this assertion is where a channel addition is declared.
      "bridge:control.conversation.send",
      "bridge:control.conversation.list",
      "bridge:control.conversation.create",
      "bridge:control.conversation.delete",
      "bridge:control.conversation.update",
      "bridge:control.conversation.fork",
      "bridge:control.conversation.model",
      // One answered approval: the page holds the decision the engine is
      // waiting for, and this is where it travels back.
      "bridge:control.approval.answer",
      "bridge:control.draft.read",
      "bridge:control.draft.write",
      // The settings page's engine-home section: discover, native chooser, and
      // the confirmation that runs the start-then-persist transaction.
      "bridge:control.home.discover",
      "bridge:control.home.pick",
      "bridge:control.home.confirm",
      // The shared settings page's narrow verbs and the generation push. Listed
      // explicitly because this assertion is where a channel addition is
      // declared, and because the preload accepts no name this table omits.
      ...Object.values(SETTINGS_CHANNELS),
      // The usage section's pair: the held reading and the one action that asks
      // the engine again. The read channel is also the main process's push when
      // a turn ends, which is why the page stays current without a poll.
      "bridge:control.usage.state",
      "bridge:control.usage.refresh",
      // The plan-quota section's one read. A channel rather than a push because
      // an account's usage is asked for on demand, and listed here for the reason
      // every name is: the preload refuses a name this table omits.
      "bridge:control.quota.read",
      // The workspace data plane's pair: one depth-bounded subtree read and one
      // file read. Two channels because the answers differ in shape, and listed
      // here because this assertion is where a channel addition is declared.
      "bridge:control.workspace.tree",
      "bridge:control.workspace.file",
      // The listing probe: one directory's child count, asked before a folder
      // with no rows is called empty.
      "bridge:control.workspace.list",
      // The queue's one write: drop a parked turn from the conversation the
      // presenting pane was verified for.
      "bridge:control.queue.remove",
      "bridge:control.command.invoke",
      // The runtime-declared mod command route. The page sends the declaration it
      // drew and the pair it holds; the main process re-checks both against the
      // live connection before a byte moves.
      MOD_COMMAND_RUN_CHANNEL,
      // The agent directory's verbs and the one question routed through the
      // window's agent selection rather than naming an agent itself.
      AGENT_COMMAND_CHANNEL,
      AGENT_COMMAND_ASK_CHANNEL,
      // The maintenance command route: a closed verb list and the reader's
      // argument text in, one shared outcome out.
      MAINTENANCE_COMMAND_CHANNEL,
      // The maintenance records route: the pane's own background processes and the
      // stop the list enables, answered with that binding's reading or a
      // classified refusal. Listed here because this assertion is where a channel
      // addition is declared.
      "bridge:control.maintenance.records",
      // The local feedback report route: one export and the folder it went to.
      // The renderer never touches the file system, so this is a request the main
      // process answers with a path, a byte count and what went in.
      FEEDBACK_REPORT_CHANNEL,
      // One search over the pane's own scope, with the claim that makes the
      // scope the pane's rather than the payload's.
      MESSAGE_SEARCH_CHANNEL,
      // The conversation footer's workflow-run read: the pane claim in, the
      // retained runs of the pair that claim was verified for out. A channel of
      // its own because the reading is a capability's answer and the renderer may
      // not name the capability.
      WORKFLOW_RUNS_CHANNEL,
      // The memory page's one route: an operation and the claim that says whose
      // store it touches, answered with that operation's reading or a refusal.
      MEMORY_RUN_CHANNEL,
      // The dream page's one route: an operation and the claim that says whose
      // queue and settings it reads or writes, answered with that operation's
      // reading, receipt or refusal.
      DREAM_RUN_CHANNEL,
      // The topic page's three routes: the three list shapes, the one write, and
      // one marker's rebuilt text. Three channels because a reading, a receipt
      // and a preview are different answers.
      TOPIC_LIST_CHANNEL,
      TOPIC_MARK_CHANNEL,
      TOPIC_SHOW_CHANNEL,
      // The scheduled-task route: an operation and the pane claim that says
      // whose tasks it touches. One channel for the family because every
      // operation shares the claim and the reply's discriminator.
      SCHEDULE_RUN_CHANNEL,
      // The settings page's per-home login item: one read, and one write that
      // answers with the state the machine holds afterwards. Listed here for the
      // same reason every name is: the preload refuses a name it cannot find.
      AUTOSTART_RUN_CHANNEL,
      // One pane's claim on the conversation it shows. Every pane in a window
      // arrives over the same sender, so this channel is what a request can name
      // its pane by; the main process answers a token rather than echoing the
      // pair it verified.
      "bridge:control.conversation.bind",
      // Writing one conversation's context window. Its own route because the
      // capability that writes an agent's settings is one the renderer may not
      // name; the narrow action in the main process issues it.
      "bridge:control.context.limit",
      // The pending-prefix report, added with its own route for the same reason:
      // the capability behind it names one engine behaviour rather than a page.
      "bridge:control.context.pending",
      "bridge:stream.terminal.ack",
      "bridge:stream.terminal.notice",
      // The renderer's one-way diagnostic route. It is here because a channel the
      // allowlist omits is refused by the preload before its handler runs -- which
      // is exactly how the route's first version failed silently.
      "bridge:control.diag.event",
      "bridge:control.runtime.status",
      "bridge:control.runtime.pick",
      "bridge:control.runtime.reset",
      "bridge:control.runtime.failed",
      // The status push. Added with the conversation a first send creates: the
      // window's watch stops on its first ready answer, so a pair that appears
      // later has no poll left to reach it.
      "bridge:control.runtime.changed",
      "bridge:control.runtime.log",
      // The conflict page's two answers to a home it does not own: a takeover
      // after its inline confirmation, and a reconnect after this window lost
      // the home. The renderer may do neither itself.
      "bridge:control.runtime.home-action",
      // The about window's three: the update check, the read-only facts and the
      // three legal documents. Listed here rather than assumed, for the reason
      // above -- this assertion is where a channel addition is declared.
      "bridge:control.update.check",
      "bridge:control.about.info",
      "bridge:control.about.open",
      "bridge:control.about.reveal",
    ]);
    expect(new Set(CHANNEL_ALLOWLIST).size).toBe(CHANNEL_ALLOWLIST.length);
  });

  it("contains only names the validator accepts", () => {
    for (const name of CHANNEL_ALLOWLIST) {
      expect(validateChannelName(name).ok).toBe(true);
    }
  });

  it("is the array the bridge hands the renderer", () => {
    const { ipc } = createFakeIpc();

    expect(createBridge(ipc).channelAllowlist).toBe(CHANNEL_ALLOWLIST);
  });
});

describe("guardChannel", () => {
  it("admits a channel in the allowlist", () => {
    expect(guardChannel(PING)).toEqual({ ok: true, channel: "control" });
  });

  it("rejects a well-formed channel that is not in the allowlist", () => {
    expect(guardChannel("bridge:stream.delta.pull")).toEqual({
      ok: false,
      reason: "not-allowed",
      code: BRIDGE_CHANNEL_DENIED,
    });
  });

  it("rejects a shape violation before consulting the allowlist", () => {
    expect(guardChannel("bridge:bulk")).toEqual({
      ok: false,
      reason: "missing-action",
      code: BRIDGE_CHANNEL_DENIED,
    });
  });

  it("does not admit a channel that merely shares the allowlisted prefix", () => {
    // A prefix test would let this through, which is the whole point of exact
    // membership.
    expect(guardChannel(`${PING}.extra`).ok).toBe(false);
  });
});

describe("invoke", () => {
  it("forwards an allowlisted channel to IPC", async () => {
    const { ipc, invoke } = createFakeIpc();
    const bridge = createBridge(ipc);

    await bridge.invoke(PING, { n: 1 });

    expect(invoke).toHaveBeenCalledWith(PING, { n: 1 });
  });

  it("forwards no argument when no payload was supplied", async () => {
    const { ipc, invoke } = createFakeIpc();

    await createBridge(ipc).invoke(PING);

    expect(invoke).toHaveBeenCalledWith(PING);
  });

  it("rejects a channel outside the allowlist", async () => {
    const { ipc } = createFakeIpc();

    await expect(createBridge(ipc).invoke("bridge:stream.delta.pull")).rejects.toMatchObject({
      code: BRIDGE_CHANNEL_DENIED,
      reason: "not-allowed",
    });
  });

  it("rejects without touching IPC", async () => {
    const { ipc, invoke } = createFakeIpc();

    await expect(createBridge(ipc).invoke("bridge:control.app.nope")).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("on", () => {
  it("delivers the payload without the Electron event", () => {
    const { ipc, handlers } = createFakeIpc();
    const listener = vi.fn();

    createBridge(ipc).on(PING, listener);
    handlers.get(PING)?.[0]?.({ sender: "ignored" }, { pending: 2 });

    expect(listener).toHaveBeenCalledWith({ pending: 2 });
  });

  it("returns an unsubscribe function that removes the wrapper", () => {
    const { ipc, handlers } = createFakeIpc();
    const bridge = createBridge(ipc);

    const unsubscribe = bridge.on(PING, vi.fn());
    expect(handlers.get(PING)).toHaveLength(1);

    unsubscribe();
    expect(handlers.get(PING)).toHaveLength(0);
  });

  it("is idempotent on repeated unsubscribe", () => {
    const { ipc, handlers } = createFakeIpc();
    const unsubscribe = createBridge(ipc).on(PING, vi.fn());

    unsubscribe();
    expect(() => unsubscribe()).not.toThrow();
    expect(handlers.get(PING)).toHaveLength(0);
  });

  it("keeps two subscriptions to one channel independent", () => {
    const { ipc, handlers } = createFakeIpc();
    const bridge = createBridge(ipc);
    const first = vi.fn();
    const second = vi.fn();

    const unsubscribeFirst = bridge.on(PING, first);
    bridge.on(PING, second);

    unsubscribeFirst();
    handlers.get(PING)?.[0]?.({}, { ok: true });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith({ ok: true });
  });

  it("throws on a channel outside the allowlist instead of ignoring it", () => {
    const { ipc, handlers } = createFakeIpc();

    expect(() => createBridge(ipc).on("bridge:bulk.page.pull", vi.fn())).toThrow(
      BRIDGE_CHANNEL_DENIED,
    );
    expect(handlers.size).toBe(0);
  });
});
