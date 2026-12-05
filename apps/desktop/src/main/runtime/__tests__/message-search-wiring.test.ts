/**
 * The desktop's search wiring: one line in the composition root, proven here.
 *
 * What is pinned
 *   - the route is registered on the one channel and removed by its disposer;
 *   - a decoded search reaches the command layer as the search capability, with
 *     the body the shared action built and the runtime the pane's claim verified
 *     -- the page never states a scope;
 *   - the widening is absent unless it was asked for, and refused when the host
 *     has no policy for it;
 *   - a failure the command layer classified reaches the page as the route's own
 *     code, with the engine's sentence kept verbatim.
 *
 * The action is driven through the actually registered handler over a fake
 * `ipcMain`, a fake claim registry and a fake command invoker, so the whole seam
 * this module exists for runs without Electron, an engine or a window.
 */

import { MESSAGE_SEARCH_CAPABILITY } from "@haruyuki/core";
import type { CommandReply } from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import { MESSAGE_SEARCH_IPC_CHANNEL, type MessageSearchIpcReply } from "../message-search-ipc.js";
import { registerMessageSearchWiring } from "../message-search-wiring.js";

/** The pair every claim in this file was verified for. */
const PANE = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** The claim the page presents. */
const CLAIM = { token: "claim-1", ...PANE } as const;

/** One whole-message result, in the shape the engine sends. */
const RESULT = {
  message_id: "message-1",
  created_at: "2026-12-01T10:00:00.000Z",
  agent_id: PANE.agentId,
  conversation_id: PANE.conversationId,
  message_type: "user_message",
  content: "needle in the transcript",
} as const;

/** One answered command carrying a search response. */
function answered(results: readonly unknown[] = [RESULT]): CommandReply {
  return { ok: true, completion: "answered", data: { success: true, results } };
}

/** What one harness holds. */
interface Harness {
  readonly calls: ReadonlyArray<Record<string, unknown>>;
  readonly handlers: Map<string, (event: unknown, raw?: unknown) => unknown>;
  readonly dispose: () => void;
  send(payload: unknown): Promise<MessageSearchIpcReply>;
}

/**
 * Build the wiring over fakes.
 *
 * `binding` is the pair the claim registry answers with; `reply` is what the
 * command invoker answers. The defaults are the happy path.
 */
function harnessOf(
  options: {
    readonly binding?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly reply?: CommandReply;
    readonly allAgentsAllowed?: () => boolean;
  } = {},
): Harness {
  const calls: Array<Record<string, unknown>> = [];
  const handlers = new Map<string, (event: unknown, raw?: unknown) => unknown>();
  let binding =
    options.binding === undefined
      ? { agentId: PANE.agentId, conversationId: PANE.conversationId }
      : options.binding;

  const dispose = registerMessageSearchWiring(
    {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
    {
      async invoke(call) {
        calls.push(call as Record<string, unknown>);

        return options.reply ?? answered();
      },
    },
    { resolve: () => binding },
    { keyOf: () => "win-1", generationOf: () => 1 },
    options.allAgentsAllowed === undefined ? {} : { allAgentsAllowed: options.allAgentsAllowed },
  );

  return {
    calls,
    handlers,
    dispose,
    async send(payload) {
      const handler = handlers.get(MESSAGE_SEARCH_IPC_CHANNEL);

      if (handler === undefined) throw new Error("the search channel was not registered");

      return (await handler({ sender: {} }, payload)) as MessageSearchIpcReply;
    },
  };
}

describe("registerMessageSearchWiring", () => {
  it("registers the route on the shared channel and removes it on dispose", () => {
    const harness = harnessOf();

    expect(harness.handlers.has(MESSAGE_SEARCH_IPC_CHANNEL)).toBe(true);

    harness.dispose();

    expect(harness.handlers.has(MESSAGE_SEARCH_IPC_CHANNEL)).toBe(false);
  });

  it("sends the action's request as the search capability with the verified runtime", async () => {
    const harness = harnessOf();

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok).toBe(true);
    expect(harness.calls).toHaveLength(1);
    expect(harness.calls[0]).toEqual({
      capability: MESSAGE_SEARCH_CAPABILITY,
      body: { query: "needle", search_mode: "fts", limit: 10 },
      runtime: { agent_id: PANE.agentId, conversation_id: PANE.conversationId },
    });
  });

  it("never adds the widening to a request that did not ask for it", async () => {
    const harness = harnessOf();

    await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(harness.calls[0]?.["body"]).not.toHaveProperty("all_agents");
  });

  it("answers with the reading the shared action decoded", async () => {
    const harness = harnessOf();

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply).toEqual({
      ok: true,
      reading: {
        hits: [
          {
            triple: {
              agentId: PANE.agentId,
              conversationId: PANE.conversationId,
              messageId: "message-1",
            },
            createdAt: "2026-12-01T10:00:00.000Z",
            messageType: "user_message",
            raw: RESULT,
          },
        ],
        empty: false,
        hidden: 0,
        unattributed: 0,
      },
    });
  });
});

describe("the classified answer", () => {
  it("keeps the engine's own sentence when it refused", async () => {
    const harness = harnessOf({
      reply: { ok: false, code: "REJECTED", detail: "denied", engineText: "no such conversation" },
    });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply).toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the command",
      engineText: "no such conversation",
    });
  });

  it("maps a command-layer channel failure to the disconnected code", async () => {
    const harness = harnessOf({
      reply: { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" },
    });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok).toBe(false);
    expect(reply.ok ? null : reply.code).toBe("disconnected");
  });

  it("passes the engine's timeout through as a timeout", async () => {
    const harness = harnessOf({
      reply: { ok: false, code: "TIMEOUT", detail: "timeout after 10000 ms" },
    });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("timeout");
  });

  it("refuses a claim the pane's ledger no longer knows", async () => {
    const harness = harnessOf({ binding: null });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("not-claimed");
    expect(harness.calls).toHaveLength(0);
  });

  it("refuses a claim that resolves to another pair", async () => {
    const harness = harnessOf({ binding: { agentId: "agent-b", conversationId: "conv-9" } });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("claim-mismatch");
    expect(harness.calls).toHaveLength(0);
  });

  it("does not widen without a host policy", async () => {
    const harness = harnessOf();

    const reply = await harness.send({ query: "needle", all_agents: true, claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("all-agents-not-authorized");
    expect(harness.calls).toHaveLength(0);
  });

  it("refuses a granted widening that names no agent connection", async () => {
    const harness = harnessOf({ allAgentsAllowed: () => true });

    const reply = await harness.send({ query: "needle", all_agents: true, claim: { ...CLAIM } });

    // The action builds the widened request without an agent; the command layer
    // addresses its connection by agent, so the sender refuses before any send.
    expect(reply.ok ? null : reply.code).toBe("refused");
    expect(harness.calls).toHaveLength(0);
  });
});
