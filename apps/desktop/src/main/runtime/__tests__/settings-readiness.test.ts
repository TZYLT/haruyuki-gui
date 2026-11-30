/**
 * The retry in front of a bind's one mutation.
 *
 * These cases pin the one discrimination the retry owns: a refusal that proves
 * nothing was written may be sent again, and every other refusal - the same code
 * with a different sentence included - must be returned exactly once. Replaying
 * an in-flight switch could bind twice, so the negative case is the important one.
 */

import { describe, expect, it } from "vitest";

import {
  UNSENT_BIND_ATTEMPTS,
  UNSENT_BIND_INTERVAL_MS,
  retryUnsentBind,
  type BindAttempt,
} from "../settings-readiness.js";

/** The refusal a channel answers with when it was never ready: nothing was sent. */
const NOT_READY = { clientCode: "NOT_CONNECTED", message: "engine has not become ready" };

/** The refusal a channel answers with when it closed while the request travelled. */
const IN_FLIGHT = {
  clientCode: "NOT_CONNECTED",
  message: "the channel closed while the request was in flight",
};

/** A scripted attempt: answers from a list, repeating the last answer. */
function scripted(answers: readonly BindAttempt<string>[]): {
  readonly attempt: () => Promise<BindAttempt<string>>;
  readonly calls: () => number;
} {
  let sent = 0;

  return {
    calls: () => sent,
    attempt: async () => {
      const answer = answers[Math.min(sent, answers.length - 1)];
      sent += 1;

      return answer ?? { ok: false, error: NOT_READY };
    },
  };
}

/** A pause that records itself instead of waiting. */
function paused(): { readonly sleep: (ms: number) => Promise<void>; readonly waits: number[] } {
  const waits: number[] = [];

  return {
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
}

const ACCEPTED: BindAttempt<string> = { ok: true, value: "bound" };

describe("the bind's unsent-only retry", () => {
  it("sends the switch again when the refusal proves nothing was written", async () => {
    const rig = scripted([{ ok: false, error: NOT_READY }, ACCEPTED]);
    const clock = paused();

    expect(
      await retryUnsentBind(rig.attempt, { generation: 7, current: () => 7, sleep: clock.sleep }),
    ).toEqual(ACCEPTED);
    expect(rig.calls()).toBe(2);
    expect(clock.waits).toEqual([UNSENT_BIND_INTERVAL_MS]);
  });

  it("never repeats a refusal that may already have been applied", async () => {
    // Same code, one clause later: the engine may have taken it. One answer only.
    const rig = scripted([{ ok: false, error: IN_FLIGHT }, ACCEPTED]);
    const clock = paused();

    const result = await retryUnsentBind(rig.attempt, {
      generation: 7,
      current: () => 7,
      sleep: clock.sleep,
    });

    expect(result).toEqual({ ok: false, error: IN_FLIGHT });
    expect(rig.calls()).toBe(1);
    expect(clock.waits).toEqual([]);
  });

  it("does not retry a refusal of another kind", async () => {
    const refusal = {
      clientCode: "COMMAND_BAD_PAYLOAD",
      message: "the call is not a plain object",
    };
    const rig = scripted([{ ok: false, error: refusal }, ACCEPTED]);

    const result = await retryUnsentBind(rig.attempt, {
      generation: 7,
      current: () => 7,
      sleep: async () => undefined,
    });

    expect(result).toEqual({ ok: false, error: refusal });
    expect(rig.calls()).toBe(1);
  });

  it("gives up after its bounded attempts", async () => {
    const rig = scripted([{ ok: false, error: NOT_READY }]);

    const result = await retryUnsentBind(rig.attempt, {
      generation: 7,
      current: () => 7,
      sleep: async () => undefined,
    });

    expect(result).toEqual({ ok: false, error: NOT_READY });
    expect(rig.calls()).toBe(UNSENT_BIND_ATTEMPTS);
  });

  it("stops when the connection moves while it waits", async () => {
    // A rebind during the pause means this pair now belongs to another
    // connection; the retry must not enter it under the old bind's authority.
    let generation = 7;
    const rig = scripted([{ ok: false, error: NOT_READY }, ACCEPTED]);

    const result = await retryUnsentBind(rig.attempt, {
      generation: 7,
      current: () => generation,
      sleep: async () => {
        generation = 8;
      },
    });

    expect(result).toEqual({ ok: false, error: NOT_READY });
    expect(rig.calls()).toBe(1);
  });
});
