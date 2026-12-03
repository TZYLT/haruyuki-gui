/**
 * The model family on the extension-host side of the panel seam.
 *
 * These cases pin the three rules the channel exists for: the scope is the
 * binding the host resolved rather than anything the page says, every write is
 * confirmed by a read-back on the same pair, and two documents showing one
 * conversation share one write instead of sending two.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandReply } from "@haruyuki/core";
import type { ConversationTarget } from "@haruyuki/protocol";

import { createModelChannel } from "../model-channel.js";
import { createPanelModelSync } from "../model-sync.js";
import { MODEL_REQUEST_KIND } from "../../shared/model-messages.js";

const PAIR: ConversationTarget = { agentId: "agent-a", conversationId: "conv-1" };
const OTHER: ConversationTarget = { agentId: "agent-b", conversationId: "conv-2" };
const MODEL = "provider/model";

/** Every message the channel posted into its document. */
type Posted = Record<string, unknown>;

function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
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
 * One model request, named.
 *
 * @param action what the page asks
 * @param selection the chosen row for a write
 * @returns the message a page would post
 */
function request(action: "read" | "list" | "write", selection?: unknown): Record<string, unknown> {
  requestSeq += 1;

  return {
    kind: MODEL_REQUEST_KIND,
    requestId: `req-${String(requestSeq)}`,
    action,
    ...(action === "write" ? { selection } : {}),
  };
}

/** The result posted for one ask, if the channel answered it. */
function resultFor(posted: readonly Posted[], requestId: unknown): Posted | undefined {
  return posted.find((message) => message["requestId"] === requestId);
}

/** One channel over a fake command path and the given binding. */
function channelFor(options: {
  readonly invoke: (call: {
    capability: string;
    body: Record<string, unknown>;
  }) => Promise<CommandReply>;
  readonly target?: () => ConversationTarget | null;
  readonly activation?: () => { home: string; generation: number } | null;
  readonly sync?: ReturnType<typeof createPanelModelSync>;
}): {
  readonly channel: ReturnType<typeof createModelChannel>;
  readonly posted: Posted[];
  readonly sync: ReturnType<typeof createPanelModelSync>;
} {
  const posted: Posted[] = [];
  const sync = options.sync ?? createPanelModelSync(() => undefined);
  const channel = createModelChannel({
    invoke: options.invoke,
    target: options.target ?? (() => PAIR),
    ...(options.activation === undefined ? {} : { activation: options.activation }),
    sync,
    post: (message) => {
      posted.push(message as unknown as Posted);
    },
  });

  return { channel, posted, sync };
}

describe("the panel's model readings", () => {
  it("reads the model of the pair the host bound", async () => {
    const invoke = vi.fn(async () =>
      answered({
        conversation: { id: PAIR.conversationId, agent_id: PAIR.agentId, model: MODEL },
      }),
    );
    const { channel, posted } = channelFor({ invoke });
    const ask = request("read");

    channel.receive(ask);
    await settle();

    expect(invoke).toHaveBeenCalledExactlyOnceWith({
      capability: "conversation.get",
      body: { conversation_id: PAIR.conversationId },
    });
    expect(resultFor(posted, ask["requestId"])?.["result"]).toEqual({
      ok: true,
      value: { handle: MODEL, effort: null, scope: "conversation" },
    });
  });

  it("answers an ask the panel cannot bind yet instead of reading a guessed conversation", () => {
    const invoke = vi.fn();
    const { channel, posted } = channelFor({ invoke, target: () => null });
    const ask = request("read");

    channel.receive(ask);

    expect(invoke).not.toHaveBeenCalled();
    expect(resultFor(posted, ask["requestId"])?.["result"]).toEqual({
      ok: false,
      reason: "This panel is not bound to a conversation yet.",
    });
  });

  it("refuses when the connection the document was bound in is gone", () => {
    const invoke = vi.fn();
    const { channel, posted } = channelFor({ invoke, activation: () => null });
    const ask = request("read");

    channel.receive(ask);

    expect(resultFor(posted, ask["requestId"])?.["result"]).toEqual({
      ok: false,
      reason: "This panel is not bound to the engine's current connection.",
    });
  });

  it("drops a reading whose binding moved while the engine was answering", async () => {
    const answer = deferred<CommandReply>();
    const invoke = vi.fn(() => answer.promise);
    let current: ConversationTarget = PAIR;
    const { channel, posted } = channelFor({ invoke, target: () => current });
    const ask = request("read");

    channel.receive(ask);
    current = OTHER;
    answer.resolve(
      answered({
        conversation: { id: PAIR.conversationId, agent_id: PAIR.agentId, model: MODEL },
      }),
    );
    await settle();

    expect(resultFor(posted, ask["requestId"])?.["result"]).toEqual({
      ok: false,
      reason: "This conversation is no longer bound.",
    });
  });

  it("ignores a message it cannot name or does not own", () => {
    const invoke = vi.fn();
    const { channel, posted } = channelFor({ invoke });

    channel.receive({ kind: MODEL_REQUEST_KIND, action: "read" });
    channel.receive({ kind: "conversation.send", text: "hello" });
    channel.receive(null);

    expect(invoke).not.toHaveBeenCalled();
    expect(posted).toHaveLength(0);
  });
});

describe("the panel's model writes", () => {
  const selection = { model_id: "row-1", model_handle: MODEL };

  it("writes the bound pair and answers with a read-back of the same pair", async () => {
    const invoke = vi.fn(async (call: { capability: string }) => {
      if (call.capability === "model.update")
        return answered({ applied_to: "conversation", model_handle: MODEL });

      return answered({
        conversation: {
          id: PAIR.conversationId,
          agent_id: PAIR.agentId,
          model: MODEL,
          model_settings: { reasoning_effort: "max" },
        },
      });
    });
    const { channel, posted } = channelFor({ invoke });
    const ask = request("write", selection);

    channel.receive(ask);
    await settle();

    expect(invoke.mock.calls.map(([call]) => (call as { capability: string }).capability)).toEqual([
      "model.update",
      "conversation.get",
    ]);
    expect(invoke.mock.calls[0]?.[0]).toMatchObject({
      body: { payload: selection },
      runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
    });
    expect(resultFor(posted, ask["requestId"])?.["result"]).toEqual({
      ok: true,
      value: { handle: MODEL, effort: "max", scope: "conversation" },
    });
  });

  it("refuses an unusable selection without asking the engine", async () => {
    const invoke = vi.fn();
    const { channel, posted } = channelFor({ invoke });
    const ask = request("write", { model_handle: MODEL });

    channel.receive(ask);
    await Promise.resolve();

    expect(invoke).not.toHaveBeenCalled();
    expect(resultFor(posted, ask["requestId"])?.["result"]).toEqual({
      ok: false,
      reason: "Choose a model from the catalogue.",
    });
  });

  it("does not send a second write for one binding, and answers the loser", async () => {
    const answer = deferred<CommandReply>();
    const invoke = vi.fn(async (call: { capability: string }) => {
      if (call.capability === "model.update") return answer.promise;

      return answered({
        conversation: { id: PAIR.conversationId, agent_id: PAIR.agentId, model: MODEL },
      });
    });
    const { channel, posted } = channelFor({ invoke });
    const first = request("write", selection);
    const second = request("write", selection);

    channel.receive(first);
    channel.receive(second);
    await Promise.resolve();

    expect(resultFor(posted, second["requestId"])?.["result"]).toEqual({
      ok: false,
      reason: "This conversation is saving its model settings.",
    });
    expect(invoke).toHaveBeenCalledTimes(1);

    answer.resolve(answered({ applied_to: "conversation", model_handle: MODEL }));
    await settle();

    expect(resultFor(posted, first["requestId"])?.["result"]).toMatchObject({ ok: true });
  });

  it("does not read back another binding's model when the connection generation moved", async () => {
    let generation = 1;
    const invoke = vi.fn(async (call: { capability: string }) => {
      if (call.capability === "model.update") {
        generation = 2;

        return answered({ applied_to: "conversation", model_handle: MODEL });
      }

      return answered({
        conversation: { id: PAIR.conversationId, agent_id: PAIR.agentId, model: MODEL },
      });
    });
    const { channel, posted } = channelFor({
      invoke,
      activation: () => ({ home: "home-a", generation }),
    });
    const ask = request("write", selection);

    channel.receive(ask);
    await settle();

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(resultFor(posted, ask["requestId"])?.["result"]).toEqual({
      ok: false,
      reason: "This conversation is no longer bound.",
    });
  });
});

describe("the model write state across mirrors", () => {
  it("tells every document of the bound conversation when a write starts and ends", async () => {
    const answer = deferred<CommandReply>();
    const invoke = vi.fn(async (call: { capability: string }) =>
      call.capability === "model.update"
        ? answer.promise
        : answered({
            conversation: { id: PAIR.conversationId, agent_id: PAIR.agentId, model: MODEL },
          }),
    );
    const sync = createPanelModelSync(() => undefined);
    const source = channelFor({ invoke, sync });
    const mirror = channelFor({ invoke, sync });
    const selection = { model_id: "row-1", model_handle: MODEL };

    source.channel.receive(request("write", selection));
    await Promise.resolve();

    // The mirror has no request of its own, and is told the conversation is
    // saving so its picker does not draw the model it read a moment ago.
    expect(mirror.posted).toEqual([
      {
        kind: "conversation.model.writing",
        agentId: PAIR.agentId,
        conversationId: PAIR.conversationId,
        writing: true,
      },
    ]);

    answer.resolve(answered({ applied_to: "conversation", model_handle: MODEL }));
    await settle();

    expect(mirror.posted.at(-1)).toMatchObject({ writing: false });
  });

  it("reports a reset to every document and frees the binding for a new write", async () => {
    const firstAnswer = deferred<CommandReply>();
    let held = true;
    const invoke = vi.fn(async (call: { capability: string }) => {
      if (call.capability !== "model.update")
        return answered({
          conversation: { id: PAIR.conversationId, agent_id: PAIR.agentId, model: MODEL },
        });

      // Only the write before the reset is held; the retry answers at once.
      if (held) {
        held = false;

        return firstAnswer.promise;
      }

      return answered({ applied_to: "conversation", model_handle: MODEL });
    });
    const sync = createPanelModelSync(() => undefined);
    const source = channelFor({ invoke, sync });
    const mirror = channelFor({ invoke, sync });

    source.channel.receive(request("write", { model_id: "row-1", model_handle: MODEL }));
    await settle();
    sync.failAll();

    // A read has no entry in the write table, so the reset is sent to every
    // document rather than only the ones a write was attributed to.
    expect(mirror.posted.at(-1)).toMatchObject({
      kind: "conversation.model.reset",
      agentId: PAIR.agentId,
      conversationId: PAIR.conversationId,
    });

    // The binding's lock is gone with the connection, so a retry after the
    // reconnect is a first write, not a duplicate.
    const retry = request("write", { model_id: "row-1", model_handle: MODEL });

    source.channel.receive(retry);
    await settle();

    expect(resultFor(source.posted, retry["requestId"])?.["result"]).toMatchObject({ ok: true });
  });

  it("ends a running write's lock when the connection is lost", async () => {
    const answer = deferred<CommandReply>();
    const invoke = vi.fn(async (call: { capability: string }) =>
      call.capability === "model.update" ? answer.promise : answered({}),
    );
    const sync = createPanelModelSync(() => undefined);
    const source = channelFor({ invoke, sync });
    const mirror = channelFor({ invoke, sync });

    source.channel.receive(request("write", { model_id: "row-1", model_handle: MODEL }));
    await settle();
    sync.failAll();

    expect(mirror.posted.at(-1)).toMatchObject({ kind: "conversation.model.reset" });
    expect(source.posted.at(-1)).toMatchObject({ kind: "conversation.model.reset" });
  });
});
