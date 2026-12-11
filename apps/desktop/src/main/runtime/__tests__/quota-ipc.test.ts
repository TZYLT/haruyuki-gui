/**
 * The plan-quota read's main-process route.
 *
 * What is checked here is the route's own contribution: an untrusted request is
 * narrowed or refused, a shell with no command client answers "no route", and the
 * core reader's answer is forwarded arm for arm - a snapshot unchanged, a
 * refusal with the code the page branches on. The engine is a fake; the reader,
 * the decoders and the classification under test are the real ones.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { QuotaReadReply } from "../../../shared/channels/quota.js";
import { QUOTA_CHANNELS, readQuotaReadRequest } from "../../../shared/channels/quota.js";
import { readQuota, registerQuotaIpc, type QuotaIpcMain } from "../quota-ipc.js";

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
      credits: { balance: "10", availableCount: 2, hasCredits: true, unlimited: false },
      individualLimit: null,
    },
  };
}

/** One engine refusal, as the dispatcher hands it back inside an answer. */
function refusal(code: string, message: string): Record<string, unknown> {
  return { success: false, error: { code, message } };
}

/** An invoker that answers every call with one payload. */
function answeredWith(payload: unknown): (call: CommandCall) => Promise<CommandReply> {
  return () => Promise.resolve({ ok: true, completion: "answered", data: payload });
}

/** The failure arm of a settled read, failing the test on success. */
function failureOf(reply: QuotaReadReply): { readonly code: string; readonly message: string } {
  if (reply.ok || reply.kind !== "failure") throw new Error("expected a classified failure");

  return reply.failure;
}

describe("readQuotaReadRequest", () => {
  it("reads an absent body as a cached read", () => {
    expect(readQuotaReadRequest(undefined)).toEqual({});
    expect(readQuotaReadRequest(null)).toEqual({});
    expect(readQuotaReadRequest({})).toEqual({});
  });

  it("forwards a boolean refresh and refuses anything else", () => {
    expect(readQuotaReadRequest({ forceRefresh: true })).toEqual({ forceRefresh: true });
    expect(readQuotaReadRequest({ forceRefresh: "yes" })).toBeNull();
    expect(readQuotaReadRequest([true])).toBeNull();
    expect(readQuotaReadRequest(7)).toBeNull();
  });
});

describe("readQuota", () => {
  it("answers a snapshot unchanged", async () => {
    const reply = await readQuota(answeredWith(usagePayload()), {
      target: "local",
      forceRefresh: true,
    });

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    expect(reply.reading.target).toBe("local");
    expect(reply.reading.providerName).toBe("work");
    expect(reply.reading.primary?.usedPercent).toBe(12.5);
    expect(reply.reading.secondary).toBeNull();
    expect(reply.reading.credits?.balance).toBe("10");
  });

  it("classifies a refusal that named no connected account", async () => {
    const reply = await readQuota(
      answeredWith(refusal("not_connected", "no ChatGPT account is connected")),
      { target: "local" },
    );

    expect(failureOf(reply)).toEqual({
      code: "not-connected",
      message: "no ChatGPT account is connected",
    });
  });

  it("classifies a refusal that named an unsupported target", async () => {
    const reply = await readQuota(
      answeredWith(refusal("unsupported_target", "this target cannot report usage")),
      { target: "local" },
    );

    expect(failureOf(reply).code).toBe("unsupported-target");
  });

  it("classifies any other refusal as refused and keeps the engine's words", async () => {
    const reply = await readQuota(answeredWith(refusal("network_error", "socket went away")), {
      target: "local",
    });

    expect(failureOf(reply)).toEqual({ code: "refused", message: "socket went away" });
  });

  it("keeps a rate limit's own code and the wait the engine asked for", async () => {
    const payload = {
      success: false,
      error: { code: "rate_limited", message: "slow down", retryAfterMs: 5_000 },
    };
    const reply = await readQuota(answeredWith(payload), { target: "local" });

    expect(failureOf(reply)).toEqual({
      code: "rate-limited",
      message: "slow down",
      retryAfterMs: 5_000,
    });
  });

  it("reports a transport refusal with the client's own code, never as an account answer", async () => {
    const invoke = (): Promise<CommandReply> =>
      Promise.resolve({ ok: false, code: "REJECTED", engineText: "the engine said no" });

    const reply = await readQuota(invoke, { target: "local" });

    expect(failureOf(reply)).toEqual({ code: "REJECTED", message: "the engine said no" });
  });

  it("answers no route when the shell has no command client", async () => {
    expect(await readQuota(undefined, { target: "local" })).toEqual({
      ok: false,
      kind: "no-route",
    });
  });

  it("reports a reply this build cannot read instead of inventing a snapshot", async () => {
    const reply = await readQuota(answeredWith({ target: "local" }), { target: "local" });

    expect(failureOf(reply).code).toBe("unreadable-answer");
  });
});

describe("registerQuotaIpc", () => {
  /** One fake `ipcMain` that keeps the handlers it was given. */
  function fakeIpc(): QuotaIpcMain & {
    readonly handlers: Map<string, (event: unknown, request?: unknown) => unknown>;
  } {
    const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();

    return {
      handlers,
      handle: (channel, listener) => {
        handlers.set(channel, listener);
      },
      removeHandler: (channel) => {
        handlers.delete(channel);
      },
    };
  }

  it("answers on the quota channel and releases it on dispose", async () => {
    const ipc = fakeIpc();
    const dispose = registerQuotaIpc({ ipc, invoke: answeredWith(usagePayload()) });
    const handler = ipc.handlers.get(QUOTA_CHANNELS.read);

    expect(handler).toBeDefined();

    const reply = await Promise.resolve(handler?.({}, { forceRefresh: false }));

    expect(reply).toMatchObject({ ok: true });

    dispose();
    expect(ipc.handlers.has(QUOTA_CHANNELS.read)).toBe(false);

    // A second disposal removes nothing and does not throw.
    dispose();
  });

  it("refuses a body it cannot read", async () => {
    const ipc = fakeIpc();
    const invoke = vi.fn(answeredWith(usagePayload()));

    registerQuotaIpc({ ipc, invoke });

    const reply = await Promise.resolve(
      ipc.handlers.get(QUOTA_CHANNELS.read)?.({}, { forceRefresh: "yes" }),
    );

    expect(reply).toMatchObject({ ok: false, kind: "failure" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("answers no route when no command client exists yet", async () => {
    const ipc = fakeIpc();

    registerQuotaIpc({ ipc, invoke: undefined });

    expect(await Promise.resolve(ipc.handlers.get(QUOTA_CHANNELS.read)?.({}, {}))).toEqual({
      ok: false,
      kind: "no-route",
    });
  });
});
