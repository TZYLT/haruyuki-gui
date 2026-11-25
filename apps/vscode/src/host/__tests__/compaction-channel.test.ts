/**
 * The panel's compaction channel, on the host side.
 *
 * What the cases guard
 *   One call id gets exactly one answer, whatever happens on the other side:
 *   an engine reply, a thrown command route, the channel's own 185-second
 *   budget, a duplicate request or a disposed panel. The budget itself is a
 *   case, because the generic panel-leg budget is shorter than the engine's slow
 *   family and would otherwise answer for the engine.
 *
 * @vitest-environment node
 */

import type { CommandReply } from "@haruyuki/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  COMPACTION_REPLY_BUDGET_MS,
  createCompactionChannel,
  type CompactionChannelOptions,
} from "../compaction-channel.js";
import type { CompactionInvoker } from "../compaction-commands.js";

/** One call the channel issued, without a runtime scope. */
type RecordedCall = {
  readonly capability: string;
  readonly body: Record<string, unknown>;
  readonly runtime?: unknown;
};

/** A successful engine answer, as the command layer delivers it. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One log line the channel wrote. */
type LogLine = { readonly code: string; readonly detail?: Record<string, unknown> };

/** A promise whose settlement a test picks. */
type Deferred = {
  readonly promise: Promise<CommandReply>;
  readonly resolve: (reply: CommandReply) => void;
};

/**
 * Build a promise the test settles later.
 *
 * @returns the promise and its resolver
 */
function deferred(): Deferred {
  let deliver: (reply: CommandReply) => void = () => undefined;
  const promise = new Promise<CommandReply>((resolve) => {
    deliver = resolve;
  });

  return { promise, resolve: (reply) => deliver(reply) };
}

/**
 * Build a channel over a recording fake.
 *
 * @param answer the reply the fake command route returns, or a deferred one
 * @returns the channel, the calls and the messages it posted
 */
function createRig(options?: {
  readonly reply?: CommandReply;
  readonly pending?: Deferred;
  readonly extra?: Partial<CompactionChannelOptions>;
}): {
  readonly channel: ReturnType<typeof createCompactionChannel>;
  readonly calls: RecordedCall[];
  readonly posted: {
    readonly kind?: unknown;
    readonly callId?: unknown;
    readonly reply?: unknown;
  }[];
  readonly logs: LogLine[];
} {
  const calls: RecordedCall[] = [];
  const posted: { readonly kind?: unknown; readonly callId?: unknown; readonly reply?: unknown }[] =
    [];
  const logs: LogLine[] = [];

  const invoke: CompactionInvoker = (call) => {
    calls.push(call as RecordedCall);

    return options?.pending?.promise ?? Promise.resolve(options?.reply ?? answered({ ok: true }));
  };

  const channel = createCompactionChannel({
    invoke,
    post: (message) => {
      posted.push(message as { readonly kind?: unknown; readonly callId?: unknown });
    },
    log: (code, detail) => {
      logs.push({ code, ...(detail === undefined ? {} : { detail }) });
    },
    ...options?.extra,
  });

  return { channel, calls, posted, logs };
}

/** Let the channel's own promise callbacks run. */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the compaction channel", () => {
  it("keeps its own budget at or above the engine's slow ceiling", () => {
    // The engine files all three steps under its 180-second slow family; the
    // channel's budget has to outlive that, or the host answers for the engine.
    expect(COMPACTION_REPLY_BUDGET_MS).toBeGreaterThanOrEqual(185_000);
  });

  it("answers a prepare on the call id it was given", async () => {
    const pending = deferred();
    const { channel, calls, posted } = createRig({ pending });
    const reply = answered({ prepare_id: "p-1" });

    channel.receive({
      kind: "compaction.invoke",
      callId: "c-1",
      operation: "prepare",
      conversationId: "default",
      agentId: "agent-1",
    });

    expect(channel.pending).toBe(1);
    expect(calls).toHaveLength(1);
    // No runtime: all three capabilities are unscoped.
    expect(calls[0]).not.toHaveProperty("runtime");
    expect(calls[0]?.capability).toBe("compaction.prepare");

    pending.resolve(reply);
    await flush();

    expect(posted).toEqual([{ kind: "compaction.reply", callId: "c-1", reply }]);
    expect(channel.pending).toBe(0);
  });

  it("refuses a prepare without the owning agent, and never issues the call", () => {
    const { channel, calls, posted } = createRig();

    channel.receive({
      kind: "compaction.invoke",
      callId: "c-1",
      operation: "prepare",
      conversationId: "default",
    });

    expect(calls).toHaveLength(0);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.reply).toMatchObject({ ok: false });
    expect((posted[0]?.reply as { code?: string }).code).toBe("COMMAND_BAD_PAYLOAD");
  });

  it("refuses a commit that names no handle and a row that is not a positive integer", () => {
    const { channel, calls, posted } = createRig();

    channel.receive({
      kind: "compaction.invoke",
      callId: "c-1",
      operation: "commit",
      conversationId: "default",
      prepareId: "p-1",
      blockIndex: 0,
    });

    channel.receive({
      kind: "compaction.invoke",
      callId: "c-2",
      operation: "commit",
      conversationId: "default",
    });

    expect(calls).toHaveLength(0);
    expect(posted).toHaveLength(2);
    expect(posted.map((message) => message.callId)).toEqual(["c-1", "c-2"]);
  });

  it("ignores a message family that is not its own", () => {
    const { channel, calls, posted } = createRig();

    channel.receive({ kind: "topic.read", conversationId: "default", agentId: "a" });
    channel.receive(null);
    channel.receive("compaction.invoke");

    expect(calls).toHaveLength(0);
    expect(posted).toHaveLength(0);
  });

  it("logs an unreadable call id instead of inventing an answer", () => {
    const { channel, calls, posted, logs } = createRig();

    channel.receive({
      kind: "compaction.invoke",
      callId: "",
      operation: "prepare",
      conversationId: "default",
      agentId: "agent-1",
    });

    expect(calls).toHaveLength(0);
    expect(posted).toHaveLength(0);
    expect(logs.map((line) => line.code)).toContain("COMPACTION_REQUEST_REFUSED");
  });

  it("answers a duplicate call id only once", async () => {
    const pending = deferred();
    const { channel, calls, posted } = createRig({ pending });
    const request = {
      kind: "compaction.invoke",
      callId: "c-1",
      operation: "prepare",
      conversationId: "default",
      agentId: "agent-1",
    };

    channel.receive(request);
    channel.receive({ ...request, agentId: "agent-2" });

    expect(calls).toHaveLength(1);

    pending.resolve(answered({}));
    await flush();

    expect(posted).toHaveLength(1);
    expect(posted[0]?.callId).toBe("c-1");
  });

  it("answers a call that outlives the budget, and drops the late reply", async () => {
    vi.useFakeTimers();
    const pending = deferred();
    const { channel, posted } = createRig({ pending });

    channel.receive({
      kind: "compaction.invoke",
      callId: "c-1",
      operation: "commit",
      conversationId: "default",
      prepareId: "p-1",
    });

    await vi.advanceTimersByTimeAsync(COMPACTION_REPLY_BUDGET_MS);

    expect(posted).toHaveLength(1);
    expect(posted[0]?.reply).toMatchObject({
      ok: false,
      code: "TIMEOUT",
      detail: `no compaction reply within ${String(COMPACTION_REPLY_BUDGET_MS)} ms`,
    });

    // The engine's answer arriving after the budget has nobody left to answer,
    // and must not put a second reply on the same call id.
    pending.resolve(answered({}));
    await flush();

    expect(posted).toHaveLength(1);
    expect(channel.pending).toBe(0);
  });

  it("honours a test budget override", async () => {
    vi.useFakeTimers();
    const pending = deferred();
    const { channel, posted } = createRig({ pending, extra: { replyBudgetMs: 10 } });

    channel.receive({
      kind: "compaction.invoke",
      callId: "c-1",
      operation: "cancel",
      conversationId: "default",
      prepareId: "p-1",
    });

    await vi.advanceTimersByTimeAsync(10);

    expect(posted).toHaveLength(1);
    expect(posted[0]?.reply).toMatchObject({ code: "TIMEOUT" });
  });

  it("turns a thrown command route into one refusal", async () => {
    const { channel, posted } = createRig({
      extra: {
        invoke: () => Promise.reject(new Error("the pipe closed")),
      },
    });

    channel.receive({
      kind: "compaction.invoke",
      callId: "c-1",
      operation: "prepare",
      conversationId: "default",
      agentId: "agent-1",
    });

    await flush();

    expect(posted).toHaveLength(1);
    expect(posted[0]?.reply).toMatchObject({ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" });
  });

  it("forwards an engine refusal byte for byte", async () => {
    const reply: CommandReply = {
      ok: false,
      code: "REJECTED",
      detail: "the engine refused request compaction_prepare",
      engineText: "prepare_expired: this compaction preview is no longer pending",
    };
    const { channel, posted } = createRig({ reply });

    channel.receive({
      kind: "compaction.invoke",
      callId: "c-1",
      operation: "prepare",
      conversationId: "default",
      agentId: "agent-1",
    });

    await flush();

    // Reading the engine's sentence is the core package's job; the channel
    // carries the reply unchanged so the panel quotes exactly what arrived.
    expect(posted[0]?.reply).toBe(reply);
  });

  it("drops every answer once the panel is gone", async () => {
    const pending = deferred();
    const { channel, posted } = createRig({ pending });

    channel.receive({
      kind: "compaction.invoke",
      callId: "c-1",
      operation: "prepare",
      conversationId: "default",
      agentId: "agent-1",
    });

    channel.dispose();
    pending.resolve(answered({}));
    await flush();

    expect(channel.pending).toBe(0);
    expect(posted).toHaveLength(0);

    // A disposed channel does not start a new call either.
    channel.receive({
      kind: "compaction.invoke",
      callId: "c-2",
      operation: "prepare",
      conversationId: "default",
      agentId: "agent-1",
    });
    expect(posted).toHaveLength(0);
  });

  it("keeps running when the panel's post throws", async () => {
    const { channel, logs } = createRig({
      extra: {
        post: () => {
          throw new Error("the webview is disposed");
        },
      },
    });

    channel.receive({
      kind: "compaction.invoke",
      callId: "c-1",
      operation: "prepare",
      conversationId: "default",
      agentId: "agent-1",
    });

    await flush();

    expect(logs.map((line) => line.code)).toContain("COMPACTION_POST_FAILED");
  });
});
