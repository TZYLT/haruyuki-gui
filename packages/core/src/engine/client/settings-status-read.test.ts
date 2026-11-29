/**
 * The cold-channel read retry, and the fences around it.
 *
 * The failure this suite exists for: a settings page's first read builds the
 * per-agent channel, and the first `conversation.sync` can meet a socket that is
 * still connecting. The frozen send path answers that with `NOT_CONNECTED`
 * before writing anything, so the read may safely try again. These cases pin the
 * four limits of that retry:
 *
 * - **only the exact pre-ready refusal** - a timeout, a transport failure or a
 *   `NOT_CONNECTED` for an in-flight close is not retried, and a mutation's
 *   readback never replays the mutation;
 * - **bounded** - a fixed number of attempts at a fixed interval, then the
 *   ordinary failure;
 * - **scoped and generation-fenced** - a frame from between attempts cannot
 *   answer the next one, and a connection that moved stops the retry and
 *   refuses an answer that arrives after it;
 * - **the reread boundary** - the frame that confirms a retried read was
 *   received after that attempt asked for it.
 */

import { describe, expect, it } from "vitest";

import { createSessionSettings } from "./conversation-settings.js";
import {
  answered,
  createChanges,
  createSender,
  createTimers,
  flush,
  refused,
  statusChange,
} from "./conversation-settings-test-support.js";
import { READ, RUNTIME, SCOPE } from "./conversation-settings-test-support.js";
import {
  PRE_READY_DETAIL,
  STATUS_READ_RETRY_ATTEMPTS,
  STATUS_READ_RETRY_INTERVAL_MS,
} from "./settings-status-read.js";
import type { CommandResult } from "./types";

/**
 * A harness whose host generation the test can move.
 *
 * The shared harness deliberately leaves `generation` out, so its actions behave
 * like a single-connection host. These cases need the other half: the same
 * sender and clock, plus a generation the test reaches into between awaits.
 */
function coldHarness() {
  const sender = createSender();
  const stream = createChanges();
  const clock = createTimers();
  const host = { generation: 1 };
  const actions = createSessionSettings({
    send: sender.send,
    changes: stream.changes,
    timers: clock.timers,
    generation: () => host.generation,
  });

  return { actions, sender, stream, clock, host };
}

/**
 * The pre-send refusal, or a similarly coded answer with another detail.
 *
 * The exact wording is the discriminator, so the helper takes the detail rather
 * than a boolean: a caller can state precisely which close it is simulating.
 */
function notReady(detail: string = PRE_READY_DETAIL): CommandResult {
  return { ok: false, error: { code: "NOT_CONNECTED", detail } };
}

describe("a cold first read", () => {
  it("retries the pre-ready sync and returns the reading once the channel connects", async () => {
    const { actions, sender, stream, clock } = coldHarness();
    const run = actions.readSession(READ);

    await flush();
    expect(sender.requests).toHaveLength(1);
    sender.answerNext(notReady());

    await flush();
    expect(clock.delays()).toEqual([STATUS_READ_RETRY_INTERVAL_MS]);

    clock.fireAll();
    await flush();

    expect(sender.requests).toHaveLength(2);
    expect(sender.sent(1)).toMatchObject({
      capability: "conversation.sync",
      runtime: RUNTIME,
    });

    stream.emit(statusChange());
    sender.answerNext(answered({}));

    const result = await run;

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.generation).toBe(1);
    expect(sender.requests).toHaveLength(2);
  });

  it("stops at the bounded attempt count and reports the last answer", async () => {
    const { actions, sender, clock } = coldHarness();
    const run = actions.readSession(READ);

    await flush();
    sender.answerNext(notReady());

    for (let attempt = 2; attempt <= STATUS_READ_RETRY_ATTEMPTS; attempt += 1) {
      await flush();
      clock.fireAll();
      await flush();

      expect(sender.pendingCount()).toBe(1);
      sender.answerNext(notReady());
    }

    const result = await run;

    expect(sender.requests).toHaveLength(STATUS_READ_RETRY_ATTEMPTS);
    expect(clock.queued()).toBe(0);
    expect(result).toEqual({
      ok: false,
      failure: {
        phase: "read",
        code: "engine-unreachable",
        detail: null,
      },
    });
  });

  it("does not retry a timeout, a send failure or an auth failure", async () => {
    const cases = [
      { code: "TIMEOUT", failure: "engine-timeout" },
      { code: "SEND_FAILED", failure: "engine-refused" },
      { code: "AUTH_FAILED", failure: "engine-unreachable" },
    ] as const;

    for (const { code, failure } of cases) {
      const { actions, sender, clock } = coldHarness();
      const run = actions.readSession(READ);

      await flush();
      sender.answerNext(refused(code));

      const result = await run;

      expect(sender.requests).toHaveLength(1);
      expect(clock.queued()).toBe(0);
      expect(result).toMatchObject({ ok: false, failure: { phase: "read", code: failure } });
    }
  });
});

describe("the retry's fences", () => {
  it("drops a status that arrived while no attempt was eligible", async () => {
    const { actions, sender, stream, clock } = coldHarness();
    const run = actions.readSession(READ);

    await flush();
    sender.answerNext(notReady());
    await flush();

    // Between attempts no request is open. A frame for the right pair here
    // belongs to no read this action made, so the next attempt must not use it.
    stream.emit(statusChange({ current_working_directory: "C:\\stale" }));
    clock.fireAll();
    await flush();

    sender.answerNext(answered({}));
    await flush();
    clock.fireAll();

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "read", code: "no-status", detail: null },
    });
  });

  it("does not retry a NOT_CONNECTED for a request that was already in flight", async () => {
    const { actions, sender, clock } = coldHarness();
    const run = actions.readSession(READ);

    await flush();
    sender.answerNext(
      notReady("engine has not become ready; the channel closed while the request was in flight"),
    );

    const result = await run;

    expect(sender.requests).toHaveLength(1);
    expect(clock.queued()).toBe(0);
    expect(result).toMatchObject({
      ok: false,
      failure: { phase: "read", code: "engine-unreachable" },
    });
  });

  it("does not retry a NOT_CONNECTED whose wording it does not recognize", async () => {
    const { actions, sender, clock } = coldHarness();
    const run = actions.readSession(READ);

    await flush();
    sender.answerNext(notReady("channel was ready and dropped"));

    const result = await run;

    expect(sender.requests).toHaveLength(1);
    expect(clock.queued()).toBe(0);
    expect(result).toMatchObject({
      ok: false,
      failure: { phase: "read", code: "engine-unreachable" },
    });
  });

  it("stops before the next send when the connection generation moved", async () => {
    const { actions, sender, clock, host } = coldHarness();
    const run = actions.readSession(READ);

    await flush();
    sender.answerNext(notReady());
    await flush();

    host.generation = 2;
    clock.fireAll();

    const result = await run;

    expect(sender.requests).toHaveLength(1);
    expect(result).toEqual({
      ok: false,
      failure: {
        phase: "read",
        code: "engine-unreachable",
        detail: "the connection changed before this request completed",
      },
    });
  });

  it("refuses a reading that arrived after the connection moved", async () => {
    const { actions, sender, stream, host } = coldHarness();
    const run = actions.readSession(READ);

    await flush();
    sender.answerNext(answered({}));
    await flush();

    host.generation = 2;
    stream.emit(statusChange());

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: {
        phase: "read",
        code: "engine-unreachable",
        detail: "the connection changed before this request completed",
      },
    });
  });
});

describe("a mutation's readback", () => {
  it("retries only the sync and never replays the write", async () => {
    const { actions, sender, stream, clock } = coldHarness();
    const run = actions.writeCwd({
      scope: SCOPE,
      generation: 1,
      cwd: "C:\\next",
    });

    await flush();
    expect(sender.sent(0)).toMatchObject({
      capability: "device.setState",
      runtime: RUNTIME,
    });
    sender.answerNext(answered({}));

    await flush();
    expect(sender.sent(1)).toMatchObject({ capability: "conversation.sync" });
    sender.answerNext(notReady());

    await flush();
    clock.fireAll();
    await flush();

    expect(sender.sent(2)).toMatchObject({ capability: "conversation.sync" });
    stream.emit(statusChange({ current_working_directory: "C:\\next", cwd_revision: 2 }));
    sender.answerNext(answered({}));

    const result = await run;

    expect(result.ok && result.value.cwd).toBe("C:\\next");
    expect(
      sender.requests.filter((request) => request.capability === "device.setState"),
    ).toHaveLength(1);
    expect(
      sender.requests.filter((request) => request.capability === "conversation.sync"),
    ).toHaveLength(2);
  });

  it("sends no write when the connection moved before it", async () => {
    const { actions, sender, host } = coldHarness();

    host.generation = 2;

    const result = await actions.writeCwd({
      scope: SCOPE,
      generation: 1,
      cwd: "C:\\next",
    });

    expect(result).toEqual({
      ok: false,
      failure: {
        phase: "save",
        code: "engine-unreachable",
        detail: "the connection changed before this request completed",
      },
    });
    expect(sender.requests).toHaveLength(0);
  });

  it("never confirms a write from a reading on the connection that replaced it", async () => {
    const { actions, sender, stream, host } = coldHarness();
    const run = actions.writeCwd({
      scope: SCOPE,
      generation: 1,
      cwd: "C:\\next",
    });

    await flush();
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({}));
    await flush();

    host.generation = 2;
    stream.emit(statusChange({ current_working_directory: "C:\\next", cwd_revision: 2 }));

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: {
        phase: "effect",
        code: "engine-unreachable",
        detail: "the connection changed before this request completed",
      },
    });
  });
});
