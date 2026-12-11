// @vitest-environment jsdom
/**
 * The context page's two host-answered reads, as the document sees them.
 *
 * What is checked here is the document half: an answer settles the ask that
 * minted its id and nothing else, a budget that expires settles the page's
 * absence arm instead of leaving it loading, and the two answer shapes map onto
 * the page's own states with the four quota questions kept apart. The extension
 * host is a fake; the readers and the page's boundary rules under test are real.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CONTEXT_MEMFS_RESULT_KIND,
  CONTEXT_QUOTA_REQUEST_KIND,
  CONTEXT_QUOTA_RESULT_KIND,
  createContextStatsReader,
  pendingStateOfAnswer,
  quotaStateOfAnswer,
} from "../context-page-host.js";

/** One posted message, as the host would receive it. */
interface Posted {
  readonly kind?: unknown;
  readonly requestId?: unknown;
  readonly forceRefresh?: unknown;
}

/** A host handle that records what the document posted. */
function fakeApi(): { posted: Posted[]; postMessage(message: unknown): void } {
  const posted: Posted[] = [];

  return {
    posted,
    postMessage: (message: unknown) => {
      posted.push(message as Posted);
    },
  };
}

/**
 * Deliver one message to the document.
 *
 * @param data the message payload
 */
function deliver(data: unknown): void {
  globalThis.dispatchEvent(new MessageEvent("message", { data }));
}

/** The last posted message, failing the test when nothing was posted. */
function lastPosted(posted: Posted[]): Posted {
  const last = posted.at(-1);

  if (last === undefined) throw new Error("nothing was posted");

  return last;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createContextStatsReader", () => {
  it("settles the ask an answer names, with the answer's body", async () => {
    const api = fakeApi();
    const reader = createContextStatsReader({
      api,
      requestKind: CONTEXT_QUOTA_REQUEST_KIND,
      resultKind: CONTEXT_QUOTA_RESULT_KIND,
    });

    const ask = reader.ask({ forceRefresh: true });
    const posted = lastPosted(api.posted);

    expect(posted.kind).toBe(CONTEXT_QUOTA_REQUEST_KIND);
    expect(posted.forceRefresh).toBe(true);
    expect(typeof posted.requestId).toBe("string");

    deliver({
      kind: CONTEXT_QUOTA_RESULT_KIND,
      requestId: posted.requestId,
      answer: { ok: true },
    });

    await expect(ask).resolves.toEqual({ ok: true });

    reader.dispose();
  });

  it("ignores another family's answer and another request's answer", async () => {
    const api = fakeApi();
    const reader = createContextStatsReader({
      api,
      requestKind: CONTEXT_QUOTA_REQUEST_KIND,
      resultKind: CONTEXT_QUOTA_RESULT_KIND,
    });

    const ask = reader.ask({});
    const posted = lastPosted(api.posted);

    deliver({ kind: CONTEXT_MEMFS_RESULT_KIND, requestId: posted.requestId, state: {} });
    deliver({ kind: CONTEXT_QUOTA_RESULT_KIND, requestId: "someone-else", answer: {} });

    deliver({
      kind: CONTEXT_QUOTA_RESULT_KIND,
      requestId: posted.requestId,
      answer: { ok: true, reading: null },
    });

    await expect(ask).resolves.toEqual({ ok: true, reading: null });

    reader.dispose();
  });

  it("settles with nothing when the budget expires", async () => {
    vi.useFakeTimers();

    const api = fakeApi();
    const reader = createContextStatsReader({
      api,
      requestKind: CONTEXT_QUOTA_REQUEST_KIND,
      resultKind: CONTEXT_QUOTA_RESULT_KIND,
      budgetMs: 1_000,
    });

    const ask = reader.ask({});

    vi.advanceTimersByTime(1_001);

    await expect(ask).resolves.toBeNull();

    reader.dispose();
  });

  it("settles waiting asks with nothing when it is disposed", async () => {
    const api = fakeApi();
    const reader = createContextStatsReader({
      api,
      requestKind: CONTEXT_QUOTA_REQUEST_KIND,
      resultKind: CONTEXT_QUOTA_RESULT_KIND,
    });

    const ask = reader.ask({});

    reader.dispose();

    await expect(ask).resolves.toBeNull();
    await expect(reader.ask({})).resolves.toBeNull();
  });

  it("posts nothing when the page has no host handle", async () => {
    const reader = createContextStatsReader({
      api: null,
      requestKind: CONTEXT_QUOTA_REQUEST_KIND,
      resultKind: CONTEXT_QUOTA_RESULT_KIND,
    });

    await expect(reader.ask({})).resolves.toBeNull();

    reader.dispose();
  });
});

describe("quotaStateOfAnswer", () => {
  /** One snapshot the host could forward. */
  const READING = {
    providerName: "work",
    planType: "plus",
    limitReached: false,
    rateLimitReachedType: null,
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
  };

  it("draws a snapshot the host forwarded", () => {
    const state = quotaStateOfAnswer({ ok: true, reading: READING });

    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;

    expect(state.reading.providerName).toBe("work");
    expect(state.reading.primary?.usedPercent).toBe(12.5);
  });

  it("keeps the account answers apart from the pipeline ones", () => {
    expect(
      quotaStateOfAnswer({
        ok: false,
        kind: "failure",
        failure: { code: "not-connected", message: "no account" },
      }),
    ).toEqual({ status: "unavailable", reason: "not-connected", detail: "no account" });

    expect(
      quotaStateOfAnswer({
        ok: false,
        kind: "failure",
        failure: { code: "unsupported-target", message: "not here" },
      }),
    ).toEqual({ status: "unavailable", reason: "unsupported-target", detail: "not here" });

    expect(
      quotaStateOfAnswer({
        ok: false,
        kind: "failure",
        failure: { code: "REJECTED", message: "the engine said no" },
      }),
    ).toEqual({ status: "error", detail: "the engine said no" });
  });

  it("hides the section when the host had no route or nothing arrived", () => {
    expect(quotaStateOfAnswer({ ok: false, kind: "no-route" })).toEqual({ status: "hidden" });
    expect(quotaStateOfAnswer(null)).toEqual({ status: "hidden" });
    expect(quotaStateOfAnswer("nonsense")).toEqual({ status: "hidden" });
  });

  it("hides a ready arm whose reading cannot be drawn instead of printing it", () => {
    expect(quotaStateOfAnswer({ ok: true, reading: { providerName: "" } })).toEqual({
      status: "hidden",
    });
  });
});

describe("pendingStateOfAnswer", () => {
  /** One report the transport could answer with. */
  const REPORT = {
    hasSnapshot: true,
    hasPending: false,
    memoryReachable: true,
    dirty: false,
    tools: { changed: false, added: [], removed: [] },
  };

  it("draws a report", () => {
    expect(pendingStateOfAnswer({ kind: "report", report: REPORT })).toEqual({
      status: "report",
      report: REPORT,
    });
  });

  it("keeps a refusal, an unsupported backend and an unanswered ask apart", () => {
    expect(
      pendingStateOfAnswer({ kind: "refused", reason: "no prefix", unsupported: true }),
    ).toEqual({ status: "unsupported", detail: "no prefix" });

    expect(pendingStateOfAnswer({ kind: "refused", reason: "no", unsupported: false })).toEqual({
      status: "refused",
      detail: "no",
    });

    expect(pendingStateOfAnswer({ kind: "no-answer", reason: "timed out" })).toEqual({
      status: "unanswered",
      detail: "timed out",
    });
  });

  it("hides a report whose shape cannot be read", () => {
    expect(pendingStateOfAnswer({ kind: "report", report: { hasPending: "yes" } })).toEqual({
      status: "hidden",
    });
    expect(pendingStateOfAnswer(null).status).toBe("unanswered");
    expect(pendingStateOfAnswer({ kind: "other" }).status).toBe("unanswered");
  });
});
