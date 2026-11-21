/**
 * The first send after a bind races the new agent's channel.
 *
 * A channel is handed out before its connection is up: the pool registers intent
 * and never waits for a socket. So the send that follows a bind can be refused as
 * "not connected" while the channel is in fact connecting, and the reader would
 * see a failure for something that is about to work. One bounded retry is what
 * tells that apart from a channel that is genuinely down.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPanelChat } from "../panel-chat.js";

/** The pair a bind reports. */
const PAIR = { agentId: "agent-1", conversationId: "default" };

/** A successful bind. */
const START_OK = { ok: true as const, pair: PAIR };

/** A send the engine accepted. */
const SENT_OK = { ok: true as const, disposition: "accepted" as const };

/** A send refused because the channel was not up yet. */
const NOT_CONNECTED = {
  ok: false as const,
  code: "NOT_CONNECTED",
  engineText: "engine has not become ready",
  detail: null,
};

/**
 * Build the chat verbs over hand-written answers.
 *
 * @param sends what each `send` call answers, in order
 * @returns the chat and the call counts
 */
function rig(sends: readonly unknown[]): {
  readonly chat: ReturnType<typeof createPanelChat>;
  readonly calls: { start: number; send: number; adopt: number };
} {
  const calls = { start: 0, send: 0, adopt: 0 };
  let next = 0;

  const chat = createPanelChat({
    sender: {
      start: () => {
        calls.start += 1;

        return Promise.resolve(START_OK as never);
      },
      send: () => {
        const answer = sends[Math.min(next, sends.length - 1)];

        next += 1;
        calls.send += 1;

        return Promise.resolve(answer as never);
      },
    },
    knownPair: () => null,
    abort: () => Promise.resolve(),
    drafts: {
      load: () => Promise.resolve(null),
      save: () => Promise.resolve(),
    },
    adopt: () => {
      calls.adopt += 1;
    },
    log: () => undefined,
  });

  return { chat, calls };
}

describe("the send that follows a bind", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("tries once more when the new channel was not up yet", async () => {
    const { chat, calls } = rig([NOT_CONNECTED, SENT_OK]);
    const outcome = chat.send("hello");

    // The retry waits for the dial rather than spinning on it.
    await vi.advanceTimersByTimeAsync(300);

    await expect(outcome).resolves.toEqual({ kind: "accepted" });
    expect(calls.send).toBe(2);
  });

  it("reports the failure when the second try is refused too", async () => {
    const { chat } = rig([NOT_CONNECTED, NOT_CONNECTED]);
    const outcome = chat.send("hello");

    await vi.advanceTimersByTimeAsync(300);

    // A channel that is never coming up has to fail; retrying forever would hang
    // the reader's send instead of answering it.
    await expect(outcome).resolves.toEqual({
      kind: "failed",
      reason: "engine has not become ready",
    });
  });

  it("tries the bind again when the channel it needs is still connecting", async () => {
    const calls = { start: 0, send: 0 };
    const chat = createPanelChat({
      sender: {
        start: () => {
          calls.start += 1;

          // The first bind lands while the agent's channel is still dialing; the
          // second finds it up. A panel that reconnected while open hits this.
          return Promise.resolve(
            (calls.start === 1
              ? { ok: false, code: "NOT_CONNECTED", engineText: "engine has not become ready" }
              : START_OK) as never,
          );
        },
        send: () => {
          calls.send += 1;

          return Promise.resolve(SENT_OK as never);
        },
      },
      knownPair: () => PAIR,
      abort: () => Promise.resolve(),
      drafts: { load: () => Promise.resolve(null), save: () => Promise.resolve() },
      log: () => undefined,
    });

    const outcome = chat.send("hello");

    await vi.advanceTimersByTimeAsync(300);

    await expect(outcome).resolves.toEqual({ kind: "accepted" });
    expect(calls.start).toBe(2);
  });

  it("does not retry a send that was not racing a bind", async () => {
    const { chat, calls } = rig([SENT_OK, NOT_CONNECTED]);
    const first = chat.send("hello");

    await vi.advanceTimersByTimeAsync(300);
    await expect(first).resolves.toEqual({ kind: "accepted" });

    // The second send reuses the bind, so a refusal here is the real state of a
    // channel that was already up once.
    const second = chat.send("again");

    await vi.advanceTimersByTimeAsync(300);
    await expect(second).resolves.toMatchObject({ kind: "failed" });
    expect(calls.send).toBe(2);
  });
});
