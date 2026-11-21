/**
 * The conversation family over the panel channel.
 *
 * The channel is the only place the panel's request meets the feed, so these
 * cases are about the three ways that meeting can go wrong:
 *
 * - the identity must not be published before a resolution settled (the page
 *   would show "no conversation" while the question is still open), and must be
 *   published again after a restart when the answer changed;
 * - a request must be answered under the id it carried, with the page's blocks
 *   and paging facts, because the page drops an answer it cannot relate to one of
 *   its pending asks;
 * - a request that is not valid is refused -- answered when it has an id to
 *   answer to, logged when it has not -- and a request that arrives before
 *   anything is known is refused rather than crashed.
 *
 * The feed is the real one over a fake engine, and the panel is a recorder: the
 * claim is about the messages on the wire, not about a document that drew them.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createConversationChannel } from "../conversation-channel.js";
import type { ConversationChannel, ConversationChannelMessage } from "../conversation-channel.js";
import { createConversationFeed } from "../conversation-feed.js";
import type {
  ConversationHistoryPublished,
  ConversationIdentityPublished,
} from "../panel-messages.js";

/** A reply that answered with a payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** A conversation page with one prose block, newest first, as the wire pages it. */
const PAGE = {
  messages: [{ id: "m-2", message_type: "assistant_message", content: "the turn" }],
  has_more: false,
  next_before: null,
};

/** A rig: the channel, the messages it posted, and the codes it logged. */
interface Rig {
  readonly channel: ConversationChannel;
  readonly posted: ConversationChannelMessage[];
  readonly codes: string[];
  /** The answers the fake engine gives, by capability; a case may replace one. */
  readonly answers: Record<string, () => CommandReply>;
  readonly resolveEngine: () => Promise<void>;
}

/**
 * Build a channel over a real feed and a fake engine.
 *
 * @param agents the id the single listed agent carries
 * @returns the channel and what it did
 */
function createRig(agents: string): Rig {
  const posted: ConversationChannelMessage[] = [];
  const codes: string[] = [];

  const answers: Record<string, () => CommandReply> = {
    "agent.list": () => answered({ agents: [{ id: agents }] }),
    "conversation.list": () => answered({ conversations: [] }),
    "message.list": () => answered(PAGE),
  };

  const feed = createConversationFeed({
    async invoke(call: CommandCall): Promise<CommandReply> {
      const answer = answers[call.capability];

      if (answer === undefined) throw new Error(`unexpected capability ${call.capability}`);

      return answer();
    },
  });

  const channel = createConversationChannel({
    feed,
    post: (message) => {
      posted.push(message);
    },
    log: (code) => {
      codes.push(code);
    },
  });

  return {
    channel,
    posted,
    codes,
    answers,
    resolveEngine: async (): Promise<void> => {
      await feed.resolve();
    },
  };
}

/** The identity messages a rig posted, in order. */
function identities(
  posted: readonly ConversationChannelMessage[],
): ConversationIdentityPublished[] {
  return posted.filter(
    (message): message is ConversationIdentityPublished => message.kind === "conversation.identity",
  );
}

/** The history messages a rig posted, in order. */
function histories(posted: readonly ConversationChannelMessage[]): ConversationHistoryPublished[] {
  return posted.filter(
    (message): message is ConversationHistoryPublished => message.kind === "conversation.history",
  );
}

/**
 * The channel's answer, once it is there.
 *
 * @param rig the channel under test
 * @returns the one history message it posted
 */
async function answeredHistory(rig: Rig): Promise<ConversationHistoryPublished> {
  return await new Promise<ConversationHistoryPublished>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("the channel posted no history reply"));
    }, 1000);

    const check = (): void => {
      const found = histories(rig.posted);

      if (found.length === 0) {
        queueMicrotask(check);

        return;
      }

      clearTimeout(timer);
      resolve(found[0] as ConversationHistoryPublished);
    };

    check();
  });
}

describe("the identity over the panel channel", () => {
  it("is not published before a resolution settles", async () => {
    const rig = createRig("a-first");

    rig.channel.publish();

    expect(rig.posted).toEqual([]);

    await rig.resolveEngine();

    // The settlement itself is published by the subscription, which is what
    // reaches a document that was already listening.
    expect(identities(rig.posted)).toEqual([
      { kind: "conversation.identity", agentId: "a-first", conversationId: "default" },
    ]);
  });

  it("is published with no ids when the engine names no conversation", async () => {
    const rig = createRig("a-first");

    rig.answers["agent.list"] = () => answered({ agents: [] });

    await rig.resolveEngine();

    expect(identities(rig.posted)).toEqual([{ kind: "conversation.identity" }]);
  });

  it("is published again after a restart, when the answer changed", async () => {
    const rig = createRig("a-first");

    await rig.resolveEngine();

    rig.answers["agent.list"] = () => answered({ agents: [{ id: "a-second" }] });
    await rig.resolveEngine();

    expect(identities(rig.posted)).toEqual([
      { kind: "conversation.identity", agentId: "a-first", conversationId: "default" },
      { kind: "conversation.identity", agentId: "a-second", conversationId: "default" },
    ]);
  });

  it("is re-published on demand to a document that just announced itself", async () => {
    const rig = createRig("a-first");

    await rig.resolveEngine();
    rig.posted.length = 0;
    // The publish that resolved the engine is part of the setup, not of what the
    // request below logs.
    rig.codes.length = 0;

    // A panel opened over a running core is a fresh document with an empty store:
    // the announcement is the one moment a publish is sure to reach it.
    rig.channel.publish();

    expect(identities(rig.posted)).toHaveLength(1);
  });
});

describe("a history request over the panel channel", () => {
  it("is answered under the id it carried, with the page and its paging facts", async () => {
    const rig = createRig("a-first");

    await rig.resolveEngine();
    rig.channel.receive({ kind: "conversation.history.request", requestId: "panel-1" });

    const reply = await answeredHistory(rig);

    expect(reply.requestId).toBe("panel-1");
    expect(reply.error).toBeNull();
    expect(reply.hasMore).toBe(false);
    expect(reply.cursor).toBeNull();

    const blocks = reply.blocks;

    expect(blocks.map((block) => (block.type === "text" ? block.text : block.type))).toEqual([
      "the turn",
    ]);
  });

  it("is refused before an identity is known, without crashing", async () => {
    const rig = createRig("a-first");

    // No resolution ran: the page asked before the child was ready.
    rig.channel.receive({ kind: "conversation.history.request", requestId: "panel-1" });

    const reply = await answeredHistory(rig);

    expect(reply.requestId).toBe("panel-1");
    expect(reply.error).toBe("the conversation is not known yet");
    expect(reply["blocks"]).toEqual([]);
  });

  it("is refused and logged when its request id is unusable", async () => {
    const rig = createRig("a-first");

    await rig.resolveEngine();
    rig.posted.length = 0;
    // The publish that resolved the engine is part of the setup, not of what the
    // request below logs.
    rig.codes.length = 0;

    rig.channel.receive({ kind: "conversation.history.request", requestId: "" });
    rig.channel.receive({ kind: "conversation.history.request" });
    rig.channel.receive({ kind: "conversation.history.request", requestId: 7 });
    rig.channel.receive({ kind: "conversation.history.request", requestId: "x".repeat(129) });

    // Nothing to correlate an answer with, so the log line is the record.
    expect(rig.posted).toEqual([]);
    expect(rig.codes).toEqual([
      "PANEL_CONVERSATION_HISTORY_REFUSED",
      "PANEL_CONVERSATION_HISTORY_REFUSED",
      "PANEL_CONVERSATION_HISTORY_REFUSED",
      "PANEL_CONVERSATION_HISTORY_REFUSED",
    ]);
  });

  it("is refused with an answer when only the cursor is unusable", async () => {
    const rig = createRig("a-first");

    await rig.resolveEngine();
    // The publish that resolved the engine is part of the setup, not of what the
    // request below logs.
    rig.codes.length = 0;
    rig.channel.receive({
      kind: "conversation.history.request",
      requestId: "panel-1",
      before: "",
    });

    const reply = await answeredHistory(rig);

    expect(reply.requestId).toBe("panel-1");
    expect(reply.error).toBe("the paging cursor is not a message id");
    expect(rig.codes).toEqual(["PANEL_CONVERSATION_HISTORY_REFUSED"]);
  });

  it("is ignored when it is another family", async () => {
    const rig = createRig("a-first");

    await rig.resolveEngine();
    rig.posted.length = 0;
    // The publish that resolved the engine is part of the setup, not of what the
    // request below logs.
    rig.codes.length = 0;

    rig.channel.receive({ kind: "ready", appVersion: "0.1.0", bridgeVersion: "1" });
    rig.channel.receive({ kind: "display.prefs.set" });
    rig.channel.receive(null);

    expect(rig.posted).toEqual([]);
    expect(rig.codes).toEqual([]);
  });

  it("stops being answered once the channel is disposed", async () => {
    const rig = createRig("a-first");

    await rig.resolveEngine();
    rig.posted.length = 0;
    // The publish that resolved the engine is part of the setup, not of what the
    // request below logs.
    rig.codes.length = 0;
    rig.channel.dispose();

    rig.channel.receive({ kind: "conversation.history.request", requestId: "panel-1" });
    rig.channel.publish();

    // A pending answer that arrives after disposal is dropped too: the document
    // it belonged to is gone.
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });

    expect(rig.posted).toEqual([]);
  });
});
