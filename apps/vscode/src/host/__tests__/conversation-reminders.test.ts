/**
 * The conversation family's reminder question.
 *
 * The channel is where the document's ask meets two facts only this process has:
 * the stored display switch and the conversation the link is bound to. These cases
 * pin the three ways that can go wrong:
 *
 * - **the switch is read before anything is fetched**: with it off, the answer
 *   says so and the engine is never asked, which is the only thing that keeps the
 *   agent's context out of a panel that is not drawing it;
 * - **an answer names the pair it was read for**, so the document can drop one
 *   that belongs to a conversation it left;
 * - **a read whose binding moved is refused rather than answered with the old
 *   page**, and the refusal reaches the document as an answer with its error.
 *
 * The feed is the real one over a fake engine, and the panel is a recorder: the
 * claim is about the messages on the wire.
 */

import { afterEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createConversationChannel } from "../conversation-channel.js";
import type { ConversationChannelMessage } from "../conversation-channel.js";
import { createConversationFeed } from "../conversation-feed.js";
import {
  bindSystemReminderPreference,
  CONVERSATION_REMINDERS_ANSWER_KIND,
  CONVERSATION_REMINDERS_REQUEST_KIND,
  type ConversationRemindersPublished,
} from "../conversation-reminders.js";

/** A reply that answered with a payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One page, newest first, whose older message carries a whole reminder. */
const PAGE = {
  messages: [
    { id: "m-2", message_type: "assistant_message", content: "the answer" },
    {
      id: "m-1",
      message_type: "user_message",
      role: "user",
      content: [
        { type: "text", text: "<system-reminder>\ncontext\n</system-reminder>" },
        { type: "text", text: "the question" },
      ],
    },
  ],
  has_more: false,
  next_before: null,
};

/** One value that resolves when a test says so. */
function deferred<T>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, settle };
}

/** A rig: the channel, what it posted, and what it asked the engine. */
interface Rig {
  readonly posted: ConversationChannelMessage[];
  readonly asked: string[];
  readonly feed: ReturnType<typeof createConversationFeed>;
  readonly channel: ReturnType<typeof createConversationChannel>;
  readonly resolveEngine: () => Promise<void>;
  readonly answerReminders: (requestId: string) => void;
}

/** The store the case installs as the reader's preference. */
function preferenceStorage(show: boolean): void {
  bindSystemReminderPreference({
    read: () => show,
    write: () => Promise.resolve({ ok: true, show }),
  });
}

/**
 * Build a channel over a real feed and a fake engine.
 *
 * @param page what the engine answers `message.list` with
 * @returns the channel and what it did
 */
function createRig(page: unknown | (() => Promise<unknown>)): Rig {
  const posted: ConversationChannelMessage[] = [];
  const asked: string[] = [];

  const feed = createConversationFeed({
    async invoke(call: CommandCall): Promise<CommandReply> {
      asked.push(call.capability);

      if (call.capability === "agent.list") return answered({ agents: [{ id: "agent-a" }] });
      if (call.capability === "conversation.list") return answered({ conversations: [] });
      if (call.capability === "message.list") {
        return answered(typeof page === "function" ? await page() : page);
      }

      throw new Error(`unexpected capability ${call.capability}`);
    },
  });

  const channel = createConversationChannel({
    feed,
    post: (message) => {
      posted.push(message);
    },
  });

  return {
    posted,
    asked,
    feed,
    channel,
    resolveEngine: async (): Promise<void> => {
      await feed.resolve();
    },
    answerReminders: (requestId: string): void => {
      channel.receive({ kind: CONVERSATION_REMINDERS_REQUEST_KIND, requestId });
    },
  };
}

/** The reminder answers a rig posted, in order. */
function answers(posted: readonly ConversationChannelMessage[]): ConversationRemindersPublished[] {
  return posted.filter(
    (message): message is ConversationRemindersPublished =>
      message.kind === CONVERSATION_REMINDERS_ANSWER_KIND,
  );
}

/**
 * The one reminder answer that is there, once it is.
 *
 * @param rig the channel under test
 * @returns the posted answer
 */
async function answerOf(rig: Rig): Promise<ConversationRemindersPublished> {
  return await new Promise<ConversationRemindersPublished>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("the channel posted no reminder answer"));
    }, 1000);

    const check = (): void => {
      const found = answers(rig.posted);

      if (found.length === 0) {
        queueMicrotask(check);

        return;
      }

      clearTimeout(timer);
      resolve(found[0] as ConversationRemindersPublished);
    };

    check();
  });
}

/** Clear the binding so one case cannot see another's switch. */
afterEach(() => {
  bindSystemReminderPreference(null);
});

describe("the reminder answer", () => {
  it("reads the page with the opt-in and stamps the pair it read for", async () => {
    preferenceStorage(true);

    const rig = createRig(PAGE);

    await rig.resolveEngine();
    rig.asked.length = 0;

    rig.answerReminders("ask-1");

    const answer = await answerOf(rig);

    expect(answer).toEqual({
      kind: CONVERSATION_REMINDERS_ANSWER_KIND,
      requestId: "ask-1",
      enabled: true,
      agentId: "agent-a",
      conversationId: "default",
      reminders: [{ messageId: "m-1", text: "context" }],
      error: null,
    });
    expect(rig.asked).toEqual(["message.list"]);
  });

  it("keeps reminders across all messages in page order", async () => {
    preferenceStorage(true);

    const rig = createRig({
      messages: [
        { id: "m-4", message_type: "assistant_message", content: "newest" },
        {
          id: "m-3",
          message_type: "user_message",
          content: [
            { type: "text", text: "<system-reminder>\nnewest context\n</system-reminder>" },
          ],
        },
        {
          id: "m-1",
          message_type: "user_message",
          content: [{ type: "text", text: "<system-reminder>\nold context\n</system-reminder>" }],
        },
      ],
      has_more: false,
      next_before: null,
    });

    await rig.resolveEngine();
    rig.answerReminders("ask-2");

    expect((await answerOf(rig)).reminders).toEqual([
      { messageId: "m-1", text: "old context" },
      { messageId: "m-3", text: "newest context" },
    ]);
  });

  it("says the switch is off without asking the engine at all", async () => {
    preferenceStorage(false);

    const rig = createRig(PAGE);

    await rig.resolveEngine();
    rig.asked.length = 0;

    rig.answerReminders("ask-3");

    const answer = await answerOf(rig);

    expect(answer).toEqual({
      kind: CONVERSATION_REMINDERS_ANSWER_KIND,
      requestId: "ask-3",
      enabled: false,
      agentId: "agent-a",
      conversationId: "default",
      reminders: [],
      error: null,
    });
    expect(rig.asked).toEqual([]);
  });

  it("is off when nothing is bound", async () => {
    const rig = createRig(PAGE);

    await rig.resolveEngine();
    rig.answerReminders("ask-4");

    expect((await answerOf(rig)).enabled).toBe(false);
  });

  it("reports a read whose binding moved as an error, never as the old page", async () => {
    preferenceStorage(true);

    const pending = deferred<unknown>();
    const rig = createRig(() => pending.promise);

    await rig.resolveEngine();
    rig.answerReminders("ask-5");

    // The panel binds another conversation while the read is in flight.
    rig.feed.adopt({ agentId: "agent-a", conversationId: "conversation-elsewhere" });
    pending.settle(PAGE);

    const answer = await answerOf(rig);

    expect(answer.enabled).toBe(true);
    expect(answer.reminders).toEqual([]);
    expect(answer.error).toBe("the conversation changed while this page was read");
  });

  it("ignores a request that names no id or another family", async () => {
    preferenceStorage(true);

    const rig = createRig(PAGE);

    await rig.resolveEngine();
    rig.asked.length = 0;

    rig.channel.receive({ kind: CONVERSATION_REMINDERS_REQUEST_KIND });
    rig.channel.receive({ kind: CONVERSATION_REMINDERS_REQUEST_KIND, requestId: "" });
    rig.channel.receive({ kind: "some.other.kind", requestId: "ask-6" });

    expect(rig.asked).toEqual([]);
    expect(answers(rig.posted)).toEqual([]);
  });
});

/** Bind a store that reports whether it actually holds a value. */
function preferenceStorageWith(show: boolean, known: boolean): void {
  bindSystemReminderPreference({
    read: () => show,
    write: () => Promise.resolve({ ok: true, show }),
    known,
  });
}

describe("the switch the answer reports", () => {
  it("says the drawn value is the default when the store holds nothing", async () => {
    // A host that knows it has stored nothing says so, so the panel can explain
    // the default instead of drawing an off switch as the reader's own choice.
    preferenceStorageWith(false, false);

    const rig = createRig(PAGE);

    await rig.resolveEngine();
    rig.answerReminders("ask-default");

    const answer = await answerOf(rig);

    expect(answer.enabled).toBe(false);
    expect(answer.known).toBe(false);
  });

  it("says nothing about a default when the store answered", async () => {
    // Absent is "the store answered", which is what every answer said before this
    // field existed. A build that does not distinguish must not claim a default.
    preferenceStorageWith(true, true);

    const rig = createRig(PAGE);

    await rig.resolveEngine();
    rig.answerReminders("ask-stated");

    const answer = await answerOf(rig);

    expect(answer.enabled).toBe(true);
    expect("known" in answer).toBe(false);
  });
});
