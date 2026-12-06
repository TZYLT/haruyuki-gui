/**
 * The usage read the core child answers, and the push that follows it.
 *
 * The contact is a fake with the three arms the session store publishes, because
 * what is under test here is the host's side of the seam: which agent it checks,
 * which arm it answers, and whether a later reading still reaches a page that is
 * already drawing. The engine read itself is graded beside the store that makes
 * it.
 */

import { describe, expect, it } from "vitest";

import type { UsageAggregateContact, UsageAggregateState } from "@haruyuki/core";

import { USAGE_CAPABILITY_UNAVAILABLE } from "../../shared/usage-panel.js";
import { createCoreSettingsHost, type CoreSettingsReply } from "../settings-actions.js";

/** The pair the host is bound to. */
const SCOPE = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** One reading the fake contact holds. */
const READ: UsageAggregateState = {
  status: "read",
  agentId: "agent-a",
  reading: {
    totals: {
      turns: 1,
      prompt: 10,
      cachedInput: 2,
      cacheWrite: 3,
      completion: 4,
      reasoning: 90,
      steps: 1,
      wallMs: 0,
      apiMs: 0,
      cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 },
    },
    runs: [],
    buckets: [],
  },
};

/** The store's contact, with the listener bookkeeping a case asserts on. */
function fakeContact(initial: UsageAggregateState, next: UsageAggregateState = READ) {
  let state = initial;
  const listeners = new Map<string, Set<(state: UsageAggregateState) => void>>();

  const refresh = async (agentId: string): Promise<UsageAggregateState> => {
    state = { ...(next as Extract<UsageAggregateState, { status: "read" }>), agentId };

    for (const listener of listeners.get(agentId) ?? []) listener(state);

    return state;
  };

  const contact: UsageAggregateContact = {
    stateOf: () => state,
    subscribe: (agentId, listener) => {
      let group = listeners.get(agentId);

      if (group === undefined) {
        group = new Set();
        listeners.set(agentId, group);
      }

      group.add(listener);
      listener(state);

      return () => {
        group.delete(listener);
      };
    },
    refresh,
  };

  return { contact, refresh, listeners };
}

/** Build the host over one contact, or none at all. */
function harness(contact: UsageAggregateContact | null): {
  readonly handle: (action: string, params: unknown) => void;
  readonly replies: CoreSettingsReply[];
  readonly host: ReturnType<typeof createCoreSettingsHost>;
} {
  const replies: CoreSettingsReply[] = [];

  const host = createCoreSettingsHost({
    invoke: async () => ({ ok: false, code: "REJECTED" }),
    changes: {
      subscribe: () => () => undefined,
    },
    generation: () => 1,
    scope: () => SCOPE,
    ...(contact === null ? {} : { usage: () => contact }),
    reply: (message) => replies.push(message),
  });

  return {
    host,
    replies,
    handle: (action, params) => {
      host.handle(
        JSON.stringify({ kind: "settings.action", requestId: "req-usage", action, params }),
      );
    },
  };
}

/** Wait for the host's promise chain to post the correlated answer. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/** The correlated answer, ignoring any pushed reading. */
function answerOf(replies: CoreSettingsReply[]): unknown {
  return replies.find(
    (reply) => reply.kind === "settings.action.result" && reply.requestId === "req-usage",
  );
}

describe("the core child's usage read", () => {
  it("answers the held state for the agent the page is bound to", async () => {
    const test = harness(fakeContact({ status: "never-read", agentId: "agent-a" }).contact);

    test.handle("readUsage", { agentId: "agent-a" });

    await until(() => answerOf(test.replies) !== undefined);

    expect(answerOf(test.replies)).toMatchObject({
      kind: "settings.action.result",
      requestId: "req-usage",
      value: { ok: true, state: { status: "never-read", agentId: "agent-a" } },
    });
  });

  it("asks the engine again when the page offered a retry", async () => {
    const fake = fakeContact({ status: "never-read", agentId: "agent-a" });
    const test = harness(fake.contact);

    test.handle("readUsage", { agentId: "agent-a", refresh: true });

    await until(() => answerOf(test.replies) !== undefined);

    expect(answerOf(test.replies)).toMatchObject({
      value: { ok: true, state: { status: "read" } },
    });
  });

  it("refuses an agent this page is not bound to", async () => {
    const fake = fakeContact({ status: "never-read", agentId: "agent-a" });
    const test = harness(fake.contact);

    test.handle("readUsage", { agentId: "agent-b" });

    await until(() => answerOf(test.replies) !== undefined);

    expect(answerOf(test.replies)).toMatchObject({
      value: { ok: false, failure: { phase: "read" } },
    });
    expect(fake.listeners.size).toBe(0);
  });

  it("refuses rather than answering a build without the command port", async () => {
    const test = harness(null);

    test.handle("readUsage", { agentId: "agent-a" });

    await until(() => answerOf(test.replies) !== undefined);

    // The refusal names the missing capability; the document states this exact
    // sentence instead of drawing a zero for a read nobody answered.
    expect(answerOf(test.replies)).toMatchObject({
      value: {
        ok: false,
        failure: { phase: "read", detail: USAGE_CAPABILITY_UNAVAILABLE },
      },
    });
  });

  it("pushes a later reading and releases the watcher on dispose", async () => {
    const fake = fakeContact({ status: "never-read", agentId: "agent-a" });
    const test = harness(fake.contact);

    test.handle("readUsage", { agentId: "agent-a" });
    await until(() => answerOf(test.replies) !== undefined);

    // The contact replays on subscribe, so the watch is already one reading.
    expect(fake.listeners.get("agent-a")?.size).toBe(1);

    await fake.refresh("agent-a");

    expect(test.replies).toContainEqual({
      kind: "settings.action.result",
      requestId: "usage.state",
      value: { ok: true, state: READ },
    });

    test.host.dispose();
    expect(fake.listeners.get("agent-a")?.size).toBe(0);
  });
});
