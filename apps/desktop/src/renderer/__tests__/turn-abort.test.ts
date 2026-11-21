/**
 * What a reader is told when they stop an answer.
 *
 * The three cases are the three things that can happen to the request, and they
 * must not be told as one: "stopping" is not the same as "it stopped", and a
 * refusal means the turn had already ended - which is the state the reader asked
 * for, so it is not an error the page should shout about.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandReply } from "@haruyuki/core";

import { abortOutcome, abortTurn, type AbortInvoker } from "../turn-abort.js";

/** A client that answers with one fixed reply. */
function client(reply: CommandReply): AbortInvoker & { readonly calls: unknown[][] } {
  const calls: unknown[][] = [];

  return {
    calls,
    invoke: (...args: [string, Record<string, unknown>, unknown]) => {
      calls.push(args);

      return Promise.resolve(reply);
    },
  } as AbortInvoker & { readonly calls: unknown[][] };
}

describe("abortOutcome", () => {
  it("treats an accepted and an answered reply as the request having left", () => {
    expect(abortOutcome({ ok: true, completion: "accepted" })).toEqual({ kind: "requested" });
    expect(abortOutcome({ ok: true, completion: "answered", data: null })).toEqual({
      kind: "requested",
    });
  });

  it("shows the engine's own sentence before this side's log line", () => {
    expect(
      abortOutcome({
        ok: false,
        code: "COMMAND_ENGINE_REFUSED",
        detail: "the engine refused the abort",
        engineText: "no turn is running",
      }),
    ).toEqual({ kind: "refused", reason: "no turn is running" });
  });

  it("falls back to the code when nobody wrote a sentence", () => {
    expect(abortOutcome({ ok: false, code: "COMMAND_ENGINE_REFUSED" })).toEqual({
      kind: "refused",
      reason: "COMMAND_ENGINE_REFUSED",
    });
  });
});

describe("abortTurn", () => {
  it("names the conversation and leaves the run to the engine", async () => {
    const fake = client({ ok: true, completion: "accepted" });

    await abortTurn(fake, "conv-1");

    // A page knows its conversation, not the engine's run id: sending null is
    // what makes "stop this answer" mean the same thing from a reader's seat.
    expect(fake.calls[0]).toEqual(["message.abort", { run_id: null, conversation_id: "conv-1" }]);
  });

  it("turns a rejected call into an outcome rather than an unhandled promise", async () => {
    const throwing: AbortInvoker = {
      invoke: () => Promise.reject(new Error("no handler")),
    };

    await expect(abortTurn(throwing, "conv-1")).resolves.toEqual({
      kind: "unavailable",
      reason: "no handler",
    });
  });

  it("reports a refusal as a refusal, not as a failure of the page", async () => {
    const fake = client({ ok: false, code: "COMMAND_ENGINE_REFUSED" });

    await expect(abortTurn(fake, "conv-1")).resolves.toEqual({
      kind: "refused",
      reason: "COMMAND_ENGINE_REFUSED",
    });
  });

  it("does not retry a refused abort", async () => {
    const fake = client({ ok: false, code: "COMMAND_ENGINE_REFUSED" });
    const spy = vi.spyOn(fake, "invoke");

    await abortTurn(fake, "conv-1");

    // A refused abort means the turn is already over, which is what the reader
    // asked for; a retry would loop against a turn that ended.
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
