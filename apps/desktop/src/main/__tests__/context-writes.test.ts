/**
 * The context bookkeeping the command path carries.
 *
 * The runner is exported so this file can drive it without an engine: what is
 * under test is the rule that a start answer's ceilings reach the store, and the
 * three ways the wrapper must stay out of the way. A start is a successful
 * answer that names a bound runtime; everything else is left alone, including a
 * successful answer that happens to carry a window.
 *
 * The reply identity assertions are the transparency check: a caller must receive
 * the very answer the lifecycle produced, so no field can be rewritten and a
 * refusal cannot become a success.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandReply } from "@haruyuki/core";
import type { SessionStore } from "@haruyuki/protocol";

import type { CommandLifecycle } from "../command/lifecycle.js";
import { withContextWrites } from "../services.js";

/** One ceiling write, as the fake store recorded it. */
type Write = readonly [string, number | null, string, string];

/** The store the wrapper files into, and what it recorded. */
function fakeStore(): {
  store: SessionStore;
  writes: Write[];
  ingested: unknown[][];
  held: Map<string, unknown>;
} {
  const writes: Write[] = [];
  const ingested: unknown[][] = [];
  const held = new Map<string, unknown>();

  const store = {
    setContextLimit: vi.fn(
      (conversationId: string, limit: number | null, source: string, agentId: string) => {
        writes.push([conversationId, limit, source, agentId]);
      },
    ),
    ingestConversations: vi.fn((rows: readonly Readonly<Record<string, unknown>>[]) => {
      ingested.push([...rows]);
      for (const row of rows) held.set(String(row["id"]), row);
    }),
    getSnapshot: () => ({ conversations: held }),
  } as unknown as SessionStore;

  return { store, writes, ingested, held };
}

/** A lifecycle that answers every call with one fixed reply. */
function lifecycleOf(
  reply: CommandReply | (() => Promise<CommandReply>),
): CommandLifecycle & { onHost: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> } {
  const onHost = vi.fn();
  const dispose = vi.fn();

  return {
    onHost,
    dispose,
    invoke: typeof reply === "function" ? reply : () => Promise.resolve(reply),
  } as unknown as CommandLifecycle & {
    onHost: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  };
}

/** The call a runtime start is issued with. */
const CALL = {
  capability: "conversation.switch",
  body: {},
  runtime: { agent_id: null, conversation_id: "conv-9" },
};

/** A successful start answer: a bound runtime and both ceiling layers. */
const START: CommandReply = {
  ok: true,
  completion: "answered",
  data: {
    runtime: { agent_id: "agent-a", conversation_id: "conv-9" },
    conversation: { context_window_limit: 2000 },
    agent: { model_settings: { context_window_limit: 1000 } },
  },
};

describe("the command path's context writes", () => {
  it("files both ceiling layers of a start answer, highest priority first", async () => {
    const { store, writes, ingested } = fakeStore();
    const lifecycle = lifecycleOf(START);

    const answer = withContextWrites(lifecycle, store, () => undefined).invoke(CALL);

    // The caller's answer is the lifecycle's own object, unchanged.
    await expect(answer).resolves.toBe(START);

    expect(writes).toEqual([
      ["conv-9", 2000, "conversation-override", "agent-a"],
      ["conv-9", 1000, "agent-config", "agent-a"],
    ]);

    // The bound conversation is filed as a row so the snapshot has an entity for
    // the page's context view to read.
    expect(ingested).toEqual([[{ id: "conv-9", agent_id: "agent-a" }]]);
  });

  it("does not file a second membership row for a conversation already held", async () => {
    const { store, ingested, held } = fakeStore();

    held.set("conv-9", { conversationId: "conv-9" });

    await withContextWrites(lifecycleOf(START), store, () => undefined).invoke(CALL);

    expect(ingested).toHaveLength(0);
  });

  it("leaves a successful answer that is not a start alone, window and all", async () => {
    const { store, writes, ingested } = fakeStore();

    // A listing-style answer that states a window but names no bound runtime: the
    // shape, not a capability name, is what tells this wrapper it is not a start.
    const other: CommandReply = {
      ok: true,
      completion: "answered",
      data: { conversation: { context_window_limit: 2000 } },
    };

    const answer = withContextWrites(lifecycleOf(other), store, () => undefined).invoke(CALL);

    await expect(answer).resolves.toBe(other);

    expect(writes).toHaveLength(0);
    expect(ingested).toHaveLength(0);
  });

  it("leaves a refusal alone and files nothing", async () => {
    const { store, writes, ingested } = fakeStore();

    const refused: CommandReply = { ok: false, code: "REJECTED", detail: "no" };

    await expect(
      withContextWrites(lifecycleOf(refused), store, () => undefined).invoke(CALL),
    ).resolves.toBe(refused);

    expect(writes).toHaveLength(0);
    expect(ingested).toHaveLength(0);
  });

  it("swallows a reader that throws instead of turning a success into a failure", async () => {
    const { store, writes } = fakeStore();
    const log = vi.fn();

    // Every property read throws, which is the one input that makes the core's
    // own reader throw rather than answer a refusal.
    const unreadable = new Proxy(
      {},
      {
        get(): never {
          throw new Error("unreadable");
        },
      },
    );

    const reply: CommandReply = { ok: true, completion: "answered", data: unreadable };

    const answer = withContextWrites(lifecycleOf(reply), store, log).invoke(CALL);

    await expect(answer).resolves.toBe(reply);

    expect(writes).toHaveLength(0);
    expect(log).toHaveBeenCalledWith("context.limit.failed", expect.anything());
  });

  it("passes a rejection through untouched", async () => {
    const { store, writes } = fakeStore();
    const log = vi.fn();
    const reason = new Error("the channel went away");

    const lifecycle = lifecycleOf(() => Promise.reject(reason));

    await expect(withContextWrites(lifecycle, store, log).invoke(CALL)).rejects.toBe(reason);

    // Nothing was answered, so nothing was filed and nothing was diagnosed as a
    // reading failure.
    expect(writes).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
  });

  it("forwards the lifecycle's other two members unchanged", () => {
    const { store } = fakeStore();
    const lifecycle = lifecycleOf(START);
    const host = { engine: { endpoint: null } };

    const wrapped = withContextWrites(lifecycle, store, () => undefined);

    wrapped.onHost(host as never);
    wrapped.dispose();

    expect(lifecycle.onHost).toHaveBeenCalledWith(host);
    expect(lifecycle.dispose).toHaveBeenCalledTimes(1);
  });
});
