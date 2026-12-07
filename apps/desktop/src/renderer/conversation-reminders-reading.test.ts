/**
 * The desktop's reminder reading: what it asks for, what it keeps, what it drops.
 *
 * The reader is driven over a fake preload bridge that answers the two channels
 * one reading crosses: the stored display preference and the conversation's
 * history page. The facts under test are the ones the footer depends on:
 *
 * - the preference is read first, and off means the reminder text is never
 *   fetched -- a window that fetched it anyway would pull the agent's context
 *   into a page that is not drawing it;
 * - the reading is the newest turn's group, not every reminder the page holds,
 *   because the block the footer draws is one message's reminder set;
 * - an answer that arrives after the pane moved belongs to the request it was
 *   made for, and is dropped rather than painted on the new conversation.
 */

import { describe, expect, it } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import { CONVERSATION_HISTORY_CHANNEL } from "../shared/channels/conversation.js";
import {
  createConversationRemindersReader,
  latestReminderGroup,
  type ConversationRemindersScope,
} from "./conversation-reminders-reading.js";

/** The pair the page is drawing. */
const SCOPE: ConversationRemindersScope = { agentId: "agent-a", conversationId: "conversation-a" };

/** The pair another conversation names. */
const OTHER: ConversationRemindersScope = { agentId: "agent-a", conversationId: "conversation-b" };

/** One preload call, as the fake bridge recorded it. */
interface BridgeCall {
  readonly channel: string;
  readonly payload?: unknown;
}

/** One value that resolves when a test says so. */
function deferred<T>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, settle };
}

/** One reply carrying reminders from two messages, oldest first. */
function replyWith(
  reminders: readonly { readonly messageId: string; readonly text: string }[],
  error: string | null = null,
): Record<string, unknown> {
  return { blocks: [], hasMore: false, cursor: "m1", error, reminders };
}

/**
 * A fake bridge answering the preference channel and, through `answer`, the page.
 *
 * @param options the stored preference and the history answer
 */
function fakeBridge(
  options: {
    readonly show?: boolean;
    readonly answer?: unknown | ((payload: unknown) => Promise<unknown>);
    readonly throwOnHistory?: boolean;
  } = {},
) {
  const calls: BridgeCall[] = [];
  const show = options.show ?? false;
  const answer = Object.hasOwn(options, "answer") ? options.answer : replyWith([]);

  const invoke = async (channel: string, payload?: unknown): Promise<unknown> => {
    calls.push({ channel, payload });

    if (channel === BRIDGE_CHANNEL_NAMES.prefsState) {
      return { ok: true, systemReminders: { show } };
    }

    if (channel === CONVERSATION_HISTORY_CHANNEL) {
      if (options.throwOnHistory === true) throw new Error("the bridge rejected");

      return typeof answer === "function" ? answer(payload) : answer;
    }

    throw new Error(`unexpected channel: ${channel}`);
  };

  return {
    calls,
    historyCalls: (): BridgeCall[] =>
      calls.filter((call) => call.channel === CONVERSATION_HISTORY_CHANNEL),
    reader: () => createConversationRemindersReader({ invoke }),
  };
}

describe("the reader", () => {
  it("fetches no reminder text while the preference is off", async () => {
    const bridge = fakeBridge({ show: false });

    const load = await bridge.reader().load(SCOPE);

    expect(load).toEqual({ kind: "empty", scope: SCOPE, reminders: [] });
    expect(bridge.calls.map((call) => call.channel)).toEqual([BRIDGE_CHANNEL_NAMES.prefsState]);
    expect(bridge.historyCalls()).toHaveLength(0);
  });

  it("asks the history channel with the opt-in once the preference is on", async () => {
    const bridge = fakeBridge({
      show: true,
      answer: replyWith([{ messageId: "m1", text: "context" }]),
    });

    const load = await bridge.reader().load(SCOPE);

    expect(load).toEqual({
      kind: "reading",
      scope: SCOPE,
      reminders: [{ messageId: "m1", text: "context" }],
    });
    expect(bridge.historyCalls()).toEqual([
      {
        channel: CONVERSATION_HISTORY_CHANNEL,
        payload: {
          agentId: "agent-a",
          conversationId: "conversation-a",
          includeReminders: true,
        },
      },
    ]);
  });

  it("keeps reminders across all messages in order with their message ids", async () => {
    const bridge = fakeBridge({
      show: true,
      answer: replyWith([
        { messageId: "m1", text: "older" },
        { messageId: "m3", text: "newest first" },
        { messageId: "m3", text: "newest second" },
      ]),
    });

    const load = await bridge.reader().load(SCOPE);

    expect(load.kind).toBe("reading");
    expect(load.reminders).toEqual([
      { messageId: "m1", text: "older" },
      { messageId: "m3", text: "newest first" },
      { messageId: "m3", text: "newest second" },
    ]);
  });

  it("draws nothing for a page that carries no reminder", async () => {
    const bridge = fakeBridge({ show: true, answer: replyWith([]) });

    expect(await bridge.reader().load(SCOPE)).toEqual({
      kind: "empty",
      scope: SCOPE,
      reminders: [],
    });
  });

  it("draws nothing for an unreadable or refused reply", async () => {
    const refused = fakeBridge({ show: true, answer: replyWith([], "the engine refused") });

    expect((await refused.reader().load(SCOPE)).kind).toBe("dropped");

    const unreadable = fakeBridge({ show: true, answer: { blocks: [], hasMore: false } });

    expect((await unreadable.reader().load(SCOPE)).kind).toBe("dropped");

    const thrown = fakeBridge({ show: true, throwOnHistory: true });

    expect((await thrown.reader().load(SCOPE)).kind).toBe("dropped");
  });

  it("drops the answer of a read the page replaced", async () => {
    const pending = deferred<unknown>();
    const bridge = fakeBridge({ show: true, answer: () => pending.promise });
    const reader = bridge.reader();

    const older = reader.load(SCOPE);
    const newer = reader.load(OTHER);

    pending.settle(replyWith([{ messageId: "m2", text: "other conversation" }]));

    expect((await older).kind).toBe("dropped");
    expect(await newer).toEqual({
      kind: "reading",
      scope: OTHER,
      reminders: [{ messageId: "m2", text: "other conversation" }],
    });
  });

  it("drops an answer cancelled before it landed", async () => {
    const pending = deferred<unknown>();
    const bridge = fakeBridge({ show: true, answer: () => pending.promise });
    const reader = bridge.reader();

    const load = reader.load(SCOPE);

    reader.cancel();
    pending.settle(replyWith([{ messageId: "m2", text: "late" }]));

    expect((await load).kind).toBe("dropped");
  });
});

describe("latestReminderGroup", () => {
  it("returns the trailing contiguous group and nothing for an empty page", () => {
    expect(latestReminderGroup([])).toEqual([]);
    expect(
      latestReminderGroup([
        { messageId: "m1", text: "a" },
        { messageId: "m2", text: "b" },
      ]),
    ).toEqual([{ messageId: "m2", text: "b" }]);
  });
});
