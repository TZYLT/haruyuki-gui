/**
 * The extension host's plan-quota route.
 *
 * What is checked here is the route's own contribution: a message of another
 * family is not answered, a named ask is answered under the id it minted, and the
 * core reader's answer is forwarded arm for arm. The child is a fake; the reader,
 * the decoders and the classification are the real ones.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  QUOTA_REQUEST_KIND,
  QUOTA_RESULT_KIND,
  readQuotaPanelRequest,
  type QuotaResultMessage,
} from "../quota-messages.js";
import { createQuotaChannel } from "../quota-channel.js";

/** One plan-usage snapshot the engine could answer with. */
function usagePayload(): Record<string, unknown> {
  return {
    target: "local",
    usage: {
      providerName: "work",
      fetchedAt: "2026-12-11T00:00:00Z",
      planType: "plus",
      limitReached: false,
      primary: {
        label: "5h",
        usedPercent: 12.5,
        windowDurationMins: 300,
        resetsAt: 1_765_000_000,
      },
      secondary: null,
      additional: [],
      credits: null,
      individualLimit: null,
    },
  };
}

/** A child that answers every call with one payload. */
function answering(payload: unknown): (call: CommandCall) => Promise<CommandReply> {
  return () => Promise.resolve({ ok: true, completion: "answered", data: payload });
}

/** A child that refuses every call. */
function refusing(): (call: CommandCall) => Promise<CommandReply> {
  return () =>
    Promise.resolve({ ok: false, code: "REJECTED", engineText: "no ChatGPT account is connected" });
}

/** The one answer a channel posted, failing the test when it posted none. */
function onlyAnswer(posted: QuotaResultMessage[]): QuotaResultMessage {
  expect(posted).toHaveLength(1);

  const first = posted[0];

  if (first === undefined) throw new Error("no answer was posted");

  return first;
}

describe("readQuotaPanelRequest", () => {
  it("ignores another family's message", () => {
    expect(readQuotaPanelRequest({ kind: "something.else", requestId: "1" })).toBeNull();
    expect(readQuotaPanelRequest(null)).toBeNull();
  });

  it("reads a named ask and its refresh flag", () => {
    expect(readQuotaPanelRequest({ kind: QUOTA_REQUEST_KIND, requestId: "q1" })).toEqual({
      kind: QUOTA_REQUEST_KIND,
      requestId: "q1",
    });
    expect(
      readQuotaPanelRequest({ kind: QUOTA_REQUEST_KIND, requestId: "q1", forceRefresh: true }),
    ).toEqual({ kind: QUOTA_REQUEST_KIND, requestId: "q1", forceRefresh: true });
  });

  it("refuses a request with no usable id or a non-boolean flag", () => {
    expect(readQuotaPanelRequest({ kind: QUOTA_REQUEST_KIND })).toBeNull();
    expect(readQuotaPanelRequest({ kind: QUOTA_REQUEST_KIND, requestId: "" })).toBeNull();
    expect(
      readQuotaPanelRequest({ kind: QUOTA_REQUEST_KIND, requestId: "q1", forceRefresh: "yes" }),
    ).toBeNull();
  });
});

describe("createQuotaChannel", () => {
  it("does not answer another family's message", () => {
    const post = vi.fn();
    const channel = createQuotaChannel({
      invoke: answering(usagePayload()),
      post,
    });

    expect(channel.receive({ kind: "memory.page.request", requestId: "1" })).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it("answers a named ask under its own id with the snapshot", async () => {
    const posted: QuotaResultMessage[] = [];
    const channel = createQuotaChannel({
      invoke: answering(usagePayload()),
      post: (message) => posted.push(message),
    });

    expect(channel.receive({ kind: QUOTA_REQUEST_KIND, requestId: "q1" })).toBe(true);

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    const answer = onlyAnswer(posted);

    expect(answer.kind).toBe(QUOTA_RESULT_KIND);
    expect(answer.requestId).toBe("q1");
    expect(answer.answer.ok).toBe(true);
    if (!answer.answer.ok) return;

    expect(answer.answer.reading.providerName).toBe("work");
    expect(answer.answer.reading.primary?.usedPercent).toBe(12.5);
  });

  it("forwards a classified refusal with the child's own words", async () => {
    const posted: QuotaResultMessage[] = [];
    const channel = createQuotaChannel({
      invoke: refusing(),
      post: (message) => posted.push(message),
    });

    channel.receive({ kind: QUOTA_REQUEST_KIND, requestId: "q2" });

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    const answer = onlyAnswer(posted).answer;

    expect(answer.ok).toBe(false);
    if (answer.ok || answer.kind !== "failure") throw new Error("expected a classified failure");

    expect(answer.failure).toEqual({
      code: "REJECTED",
      message: "no ChatGPT account is connected",
    });
  });

  it("reports a child call that threw instead of leaving the ask unanswered", async () => {
    const posted: QuotaResultMessage[] = [];
    const channel = createQuotaChannel({
      invoke: () => Promise.reject(new Error("child went away")),
      post: (message) => posted.push(message),
    });

    channel.receive({ kind: QUOTA_REQUEST_KIND, requestId: "q3" });

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    const answer = onlyAnswer(posted).answer;

    expect(answer.ok).toBe(false);
    if (answer.ok || answer.kind !== "failure") throw new Error("expected a classified failure");

    expect(answer.failure.code).toBe("SEND_FAILED");
  });

  it("stops answering once disposed", async () => {
    const post = vi.fn();
    const channel = createQuotaChannel({
      invoke: answering(usagePayload()),
      post,
    });

    channel.dispose();

    expect(channel.receive({ kind: QUOTA_REQUEST_KIND, requestId: "q4" })).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });
});
