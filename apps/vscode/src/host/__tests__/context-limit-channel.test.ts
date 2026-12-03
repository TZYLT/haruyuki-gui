/**
 * The context-window family on the extension-host side of the panel seam.
 *
 * These cases pin the rules the channel exists for: the scope is the binding the
 * host resolved rather than anything the page says, the agent's own conversation
 * is written through the agent while every other conversation is written through
 * its own row, and an answer is posted only while that binding and the activation
 * it was asked in are still the ones the document shows.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandReply } from "@haruyuki/core";
import type { ConversationTarget } from "@haruyuki/protocol";

import { createContextLimitChannel } from "../context-limit-channel.js";
import {
  CONTEXT_LIMIT_REQUEST_KIND,
  CONTEXT_LIMIT_RESULT_KIND,
} from "../../shared/context-limit-messages.js";

const PAIR: ConversationTarget = { agentId: "agent-alpha", conversationId: "conv-alpha" };
const AGENT_OWNED: ConversationTarget = { agentId: "agent-alpha", conversationId: "default" };
const OTHER: ConversationTarget = { agentId: "agent-beta", conversationId: "conv-beta" };
const WINDOW = 200_000;

/** Every message the channel posted into its document. */
type Posted = Record<string, unknown>;

/** A deferred the test resolves when it wants the engine to answer. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve = (_value: T): void => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** Let the engine's promise chain and the channel's continuation settle. */
async function settle(): Promise<void> {
  for (let round = 0; round < 10; round += 1) await Promise.resolve();
}

/** One request sequence, so two writes never share a name. */
let requestSeq = 0;

/**
 * One window write, named.
 *
 * @param conversationId the conversation the page says it is showing
 * @param tokens the window to write
 * @returns the message a page would post
 */
function request(
  conversationId: string = PAIR.conversationId,
  tokens = WINDOW,
): Record<string, unknown> {
  requestSeq += 1;

  return {
    kind: CONTEXT_LIMIT_REQUEST_KIND,
    requestId: `context-limit-${String(requestSeq)}`,
    conversationId,
    tokens,
    reset: false,
    override: false,
  };
}

/** The answer posted for one ask, if the channel answered it. */
function answerFor(posted: readonly Posted[], requestId: unknown): Posted | undefined {
  return posted.find((message) => message["requestId"] === requestId);
}

/** One channel over a fake command path and the mutable binding it reads. */
function channelFor(options: {
  readonly invoke: (call: {
    capability: string;
    body: Record<string, unknown>;
  }) => Promise<CommandReply>;
  readonly target?: () => ConversationTarget | null;
  readonly activation?: () => { home: string; generation: number } | null;
}): {
  readonly channel: ReturnType<typeof createContextLimitChannel>;
  readonly posted: Posted[];
} {
  const posted: Posted[] = [];
  const channel = createContextLimitChannel({
    invoke: options.invoke,
    target: options.target ?? (() => PAIR),
    ...(options.activation === undefined ? {} : { activation: options.activation }),
    post: (message) => {
      posted.push(message as unknown as Posted);
    },
  });

  return { channel, posted };
}

/** One answered command reply. */
function answered(): CommandReply {
  return { ok: true, completion: "answered", data: {} };
}

describe("the panel's context-window write", () => {
  it("writes the conversation the host bound, not the id the page stated", async () => {
    const invoke = vi.fn(async () => answered());
    const { channel, posted } = channelFor({ invoke });
    const ask = request();

    channel.receive(ask);
    await settle();

    expect(invoke).toHaveBeenCalledExactlyOnceWith({
      capability: "conversation.update",
      body: {
        conversation_id: PAIR.conversationId,
        body: { context_window_limit: WINDOW },
      },
    });
    expect(answerFor(posted, ask["requestId"])).toEqual({
      kind: CONTEXT_LIMIT_RESULT_KIND,
      requestId: ask["requestId"],
      outcome: { kind: "applied" },
    });
  });

  it("writes the agent for the conversation the engine calls default", async () => {
    const invoke = vi.fn(async () => answered());
    const { channel } = channelFor({ invoke, target: () => AGENT_OWNED });

    channel.receive(request("default"));
    await settle();

    expect(invoke).toHaveBeenCalledExactlyOnceWith({
      capability: "agent.update",
      body: { agent_id: "agent-alpha", body: { context_window_limit: WINDOW } },
    });
  });

  it("carries the engine's own refusal sentence", async () => {
    const invoke = vi.fn(async (): Promise<CommandReply> => ({
      ok: false,
      code: "REJECTED",
      engineText: "the context window is below the model's minimum",
    }));
    const { channel, posted } = channelFor({ invoke });
    const ask = request();

    channel.receive(ask);
    await settle();

    expect(answerFor(posted, ask["requestId"])?.["outcome"]).toEqual({
      kind: "refused",
      reason: "the context window is below the model's minimum",
    });
  });

  it("refuses a write that names another conversation without asking the engine", () => {
    const invoke = vi.fn();
    const { channel, posted } = channelFor({ invoke });
    const ask = request(OTHER.conversationId);

    channel.receive(ask);

    expect(invoke).not.toHaveBeenCalled();
    expect(answerFor(posted, ask["requestId"])?.["outcome"]).toEqual({
      kind: "refused",
      reason: "The request names a conversation this panel is not showing.",
    });
  });

  it("answers a panel with no confirmed binding instead of writing a guessed one", () => {
    const invoke = vi.fn();
    const { channel, posted } = channelFor({ invoke, target: () => null });
    const ask = request();

    channel.receive(ask);

    expect(invoke).not.toHaveBeenCalled();
    expect(answerFor(posted, ask["requestId"])?.["outcome"]).toEqual({
      kind: "refused",
      reason: "This panel is not bound to a conversation yet.",
    });
  });

  it("does not write in a connection that was replaced", () => {
    const invoke = vi.fn();
    const { channel, posted } = channelFor({ invoke, activation: () => null });
    const ask = request();

    channel.receive(ask);

    expect(invoke).not.toHaveBeenCalled();
    expect(answerFor(posted, ask["requestId"])?.["outcome"]).toEqual({
      kind: "refused",
      reason: "This panel is not bound to the engine's current connection.",
    });
  });
});

describe("the panel's context-window write while the binding moves", () => {
  it("reports a write read for a pair the document no longer shows as a refusal", async () => {
    const pending = deferred<CommandReply>();
    const invoke = vi.fn(() => pending.promise);
    const binding = { current: PAIR as ConversationTarget | null };
    const { channel, posted } = channelFor({ invoke, target: () => binding.current });
    const ask = request();

    channel.receive(ask);

    // The reader switches tab while the engine is still writing the first
    // conversation: the receipt that arrives belongs to a binding nobody shows.
    binding.current = OTHER;
    pending.resolve(answered());

    await settle();

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(answerFor(posted, ask["requestId"])?.["outcome"]).toEqual({
      kind: "refused",
      reason: "This conversation is no longer bound.",
    });
  });

  it("reports a write read in a connection generation the link left as a refusal", async () => {
    const pending = deferred<CommandReply>();
    const invoke = vi.fn(() => pending.promise);
    const activation = { current: { home: "/home/one", generation: 1 } };
    const { channel, posted } = channelFor({
      invoke,
      activation: () => activation.current,
    });
    const ask = request();

    channel.receive(ask);

    // A child restart moves the generation without moving the page.
    activation.current = { home: "/home/one", generation: 2 };
    pending.resolve(answered());

    await settle();

    expect(answerFor(posted, ask["requestId"])?.["outcome"]).toEqual({
      kind: "refused",
      reason: "This conversation is no longer bound.",
    });
  });
});
