/**
 * The pending-prefix family on the extension-host side of the panel seam.
 *
 * These cases pin the rules the channel exists for: the scope is the binding the
 * host resolved rather than anything the page says, an answer is posted only
 * while that binding and the activation it was asked in are still the ones the
 * document shows, and an engine refusal reaches the page as itself rather than as
 * an empty report.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandReply } from "@haruyuki/core";
import type { ConversationTarget } from "@haruyuki/protocol";

import { createContextPendingChannel } from "../context-pending-channel.js";
import {
  CONTEXT_PENDING_REQUEST_KIND,
  CONTEXT_PENDING_RESULT_KIND,
} from "../../shared/context-pending-messages.js";

const PAIR: ConversationTarget = { agentId: "agent-alpha", conversationId: "conv-alpha" };
const OTHER: ConversationTarget = { agentId: "agent-beta", conversationId: "conv-beta" };

/** Every message the channel posted into its document. */
type Posted = Record<string, unknown>;

/** One report, as the engine answers it. */
function reportOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    has_snapshot: true,
    memory: { reachable: true, unapplied_commits: [], diff_stat: "" },
    tools: { added: [], removed: [], changed: false },
    dirty: false,
    has_pending: false,
    ...overrides,
  };
}

/** One answered command reply carrying a pending report. */
function answered(report: Record<string, unknown> = reportOf()): CommandReply {
  return { ok: true, completion: "answered", data: { report } };
}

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

/** One request sequence, so two asks never share a name. */
let requestSeq = 0;

/**
 * One pending request, named.
 *
 * @param conversationId the conversation the page says it is showing
 * @returns the message a page would post
 */
function request(conversationId: string = PAIR.conversationId): Record<string, unknown> {
  requestSeq += 1;

  return {
    kind: CONTEXT_PENDING_REQUEST_KIND,
    requestId: `pending-${String(requestSeq)}`,
    conversationId,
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
  readonly channel: ReturnType<typeof createContextPendingChannel>;
  readonly posted: Posted[];
} {
  const posted: Posted[] = [];
  const channel = createContextPendingChannel({
    invoke: options.invoke,
    target: options.target ?? (() => PAIR),
    ...(options.activation === undefined ? {} : { activation: options.activation }),
    post: (message) => {
      posted.push(message as unknown as Posted);
    },
  });

  return { channel, posted };
}

describe("the panel's pending-prefix read", () => {
  it("asks about the pair the host bound, not about the id the page stated", async () => {
    const invoke = vi.fn(async () => answered());
    const { channel, posted } = channelFor({ invoke });
    const ask = request();

    channel.receive(ask);
    await settle();

    expect(invoke).toHaveBeenCalledExactlyOnceWith({
      capability: "context.pending",
      body: { conversation_id: PAIR.conversationId, agent_id: PAIR.agentId },
    });
    expect(answerFor(posted, ask["requestId"])).toEqual({
      kind: CONTEXT_PENDING_RESULT_KIND,
      requestId: ask["requestId"],
      answer: {
        kind: "report",
        report: {
          hasSnapshot: true,
          hasPending: false,
          dirty: false,
          memoryReachable: true,
          tools: { changed: false, added: [], removed: [] },
        },
      },
    });
  });

  it("carries an engine refusal as a refusal, unsupported told apart", async () => {
    const invoke = vi.fn(async (): Promise<CommandReply> => ({
      ok: false,
      code: "REJECTED",
      detail: "not_supported: this backend keeps no frozen prefix",
    }));
    const { channel, posted } = channelFor({ invoke });
    const ask = request();

    channel.receive(ask);
    await settle();

    expect(answerFor(posted, ask["requestId"])?.["answer"]).toEqual({
      kind: "refused",
      reason: "not_supported: this backend keeps no frozen prefix",
      unsupported: true,
    });
  });

  it("answers a question nobody answered as no answer, never as a clean prefix", async () => {
    const invoke = vi.fn(async (): Promise<CommandReply> => ({
      ok: false,
      code: "TIMEOUT",
    }));
    const { channel, posted } = channelFor({ invoke });
    const ask = request();

    channel.receive(ask);
    await settle();

    expect(answerFor(posted, ask["requestId"])?.["answer"]).toEqual({
      kind: "no-answer",
      reason: "TIMEOUT",
    });
  });

  it("refuses a page that names another conversation without asking the engine", () => {
    const invoke = vi.fn();
    const { channel, posted } = channelFor({ invoke });
    const ask = request(OTHER.conversationId);

    channel.receive(ask);

    expect(invoke).not.toHaveBeenCalled();
    expect(answerFor(posted, ask["requestId"])?.["answer"]).toEqual({
      kind: "no-answer",
      reason: "The request names a conversation this panel is not showing.",
    });
  });

  it("answers a panel with no confirmed binding instead of reading a guessed one", () => {
    const invoke = vi.fn();
    const { channel, posted } = channelFor({ invoke, target: () => null });
    const ask = request();

    channel.receive(ask);

    expect(invoke).not.toHaveBeenCalled();
    expect(answerFor(posted, ask["requestId"])?.["answer"]).toEqual({
      kind: "no-answer",
      reason: "This panel is not bound to a conversation yet.",
    });
  });

  it("does not post a report read in a connection that was replaced", () => {
    const invoke = vi.fn();
    const { channel, posted } = channelFor({ invoke, activation: () => null });
    const ask = request();

    channel.receive(ask);

    expect(invoke).not.toHaveBeenCalled();
    expect(answerFor(posted, ask["requestId"])?.["answer"]).toEqual({
      kind: "no-answer",
      reason: "This panel is not bound to the engine's current connection.",
    });
  });
});

describe("the panel's pending-prefix read while the binding moves", () => {
  it("refuses an answer read for a pair the document no longer shows", async () => {
    const pending = deferred<CommandReply>();
    const invoke = vi.fn(() => pending.promise);
    const binding = { current: PAIR as ConversationTarget | null };
    const { channel, posted } = channelFor({ invoke, target: () => binding.current });
    const ask = request();

    channel.receive(ask);

    // The reader switches tab while the engine is still reading the first
    // conversation: the answer that arrives belongs to a binding nobody shows.
    binding.current = OTHER;
    pending.resolve(answered(reportOf({ has_pending: true })));

    await settle();

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(answerFor(posted, ask["requestId"])?.["answer"]).toEqual({
      kind: "no-answer",
      reason: "This conversation is no longer bound.",
    });
  });

  it("refuses an answer read in a connection generation the link left", async () => {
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

    expect(answerFor(posted, ask["requestId"])?.["answer"]).toEqual({
      kind: "no-answer",
      reason: "This conversation is no longer bound.",
    });
  });
});
