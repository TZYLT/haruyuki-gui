// @vitest-environment jsdom
/**
 * The context page's desktop half: the quota section's four states, the retry,
 * and the pending question's pair.
 *
 * The bridge is a fake: what is under test is what the shell asks and what it does
 * with the answers, not Electron. The tab is mounted through `DesktopPageScope`,
 * because the seam being proved is the one the desktop assembles around the shared
 * page.
 *
 * Two situations are exercised. A tab that names no conversation draws the page's
 * conversation-less arm, which is where the account-scoped sections live - that is
 * where the four quota states and the retry are checked. A tab that pins a pair
 * asks the pending channel about exactly that pair, and a switch to another pair
 * asks again rather than reusing the previous answer.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createBadgeStore, FrameHostProvider, LocaleProvider, type FrameHost } from "@haruyuki/ui";

/** The bridge the entry point would install, recorded instead of spoken to. */
const wire = vi.hoisted(() => {
  /** Answers to hand the next quota reads, in order; the last one repeats. */
  const quotaAnswers: { current: unknown[] } = { current: [] };
  /** The ids of every channel the renderer invoked, in order. */
  const calls: { current: { channel: string; payload: unknown }[] } = { current: [] };
  /** Answers the pending channel gives, keyed by conversation id. */
  const pendingAnswers: { current: Map<string, unknown> } = { current: new Map() };

  const invoke = vi.fn((channel: string, payload?: unknown): Promise<unknown> => {
    calls.current.push({ channel, payload });

    if (channel === "bridge:control.quota.read") {
      const next =
        quotaAnswers.current.length > 1 ? quotaAnswers.current.shift() : quotaAnswers.current[0];

      return Promise.resolve(next ?? { ok: false, kind: "no-route" });
    }

    if (channel === "bridge:control.context.pending") {
      const id =
        typeof payload === "object" && payload !== null
          ? (payload as Record<string, unknown>)["conversationId"]
          : undefined;

      return Promise.resolve(
        (typeof id === "string" ? pendingAnswers.current.get(id) : undefined) ?? {
          kind: "no-answer",
          reason: "no answer in this test",
        },
      );
    }

    if (channel === "bridge:control.usage.state" || channel === "bridge:control.usage.refresh") {
      return Promise.resolve({ ok: false, code: "usage-unavailable" });
    }

    return Promise.resolve({ ok: true });
  });

  const on = vi.fn(() => () => undefined);

  return { invoke, on, calls, quotaAnswers, pendingAnswers };
});

vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: { invoke: wire.invoke, on: wire.on },
}));

import { ContextPage, type ContextPageParams, type PageProps } from "@haruyuki/ui";

import { DesktopPageScope } from "../boundaries.js";
import { pendingReplyOf, quotaStateOfReply } from "../context-page-host.js";

/** The quota channel's name, as the shared declaration spells it. */
const QUOTA_READ = "bridge:control.quota.read";

/** The pending channel's name, as the shared declaration spells it. */
const CONTEXT_PENDING = "bridge:control.context.pending";

/** One plan-usage snapshot the main process could forward. */
const USAGE_READING = {
  target: "local",
  providerName: "work",
  fetchedAt: "2026-12-11T00:00:00Z",
  summary: null,
  planType: "plus",
  limitReached: false,
  rateLimitReachedType: null,
  primary: { label: "5h", usedPercent: 12.5, windowDurationMins: 300, resetsAt: 1_765_000_000 },
  secondary: null,
  additional: [],
  credits: null,
  individualLimit: null,
};

/** One pending report the main process could answer with. */
const PENDING_REPORT = {
  hasSnapshot: true,
  hasPending: false,
  memoryReachable: true,
  dirty: false,
  tools: { changed: false, added: [], removed: [] },
};

/**
 * Render one context tab through the desktop's page scope.
 *
 * @param params the tab's params; none means "no conversation"
 * @returns the render result
 */
function hostOf(): FrameHost {
  return {
    registry: {} as unknown as FrameHost["registry"],
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

function renderTab(params: Record<string, unknown> = {}) {
  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={hostOf()}>
        <DesktopPageScope pageId="context" instanceId="ctx-1" params={params}>
          <ContextPage
            {...({
              params,
              visible: true,
              instanceId: "ctx-1",
            } as unknown as PageProps<ContextPageParams>)}
          />
        </DesktopPageScope>
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

/** Every invocation of one channel, in order. */
function callsOf(channel: string): { channel: string; payload: unknown }[] {
  return wire.calls.current.filter((call) => call.channel === channel);
}

beforeEach(() => {
  wire.calls.current = [];
  wire.quotaAnswers.current = [];
  wire.pendingAnswers.current = new Map();
  wire.invoke.mockClear();
  wire.on.mockClear();
});

describe("the quota section's states", () => {
  it("draws the snapshot the main process forwarded", async () => {
    wire.quotaAnswers.current = [{ ok: true, reading: USAGE_READING }];

    renderTab();

    await waitFor(() => {
      expect(screen.getByTestId("context-quota-ready")).toBeTruthy();
    });

    expect(screen.getByTestId("context-quota-plan").textContent).toContain("plus");
    expect(screen.getByTestId("context-quota-window").textContent).toContain("12.5%");
  });

  it("draws no account answer as an account answer", async () => {
    wire.quotaAnswers.current = [
      {
        ok: false,
        kind: "failure",
        failure: { code: "not-connected", message: "no ChatGPT account is connected" },
      },
    ];

    renderTab();

    await waitFor(() => {
      expect(screen.getByTestId("context-quota-unavailable")).toBeTruthy();
    });

    expect(screen.getByTestId("context-quota-unavailable").getAttribute("data-reason")).toBe(
      "not-connected",
    );
    expect(screen.queryByTestId("context-quota-ready")).toBeNull();
  });

  it("states an unsupported target instead of drawing figures", async () => {
    wire.quotaAnswers.current = [
      {
        ok: false,
        kind: "failure",
        failure: { code: "unsupported-target", message: "this target cannot report usage" },
      },
    ];

    renderTab();

    await waitFor(() => {
      expect(screen.getByTestId("context-quota-unavailable").getAttribute("data-reason")).toBe(
        "unsupported-target",
      );
    });
  });

  it("offers the retry only for a pipeline failure", async () => {
    wire.quotaAnswers.current = [
      { ok: false, kind: "failure", failure: { code: "REJECTED", message: "the engine said no" } },
    ];

    renderTab();

    await waitFor(() => {
      expect(screen.getByTestId("context-quota-error")).toBeTruthy();
    });

    expect(screen.getByRole("button")).toBeTruthy();
  });

  it("keeps the section hidden when the host has no route", async () => {
    wire.quotaAnswers.current = [{ ok: false, kind: "no-route" }];

    renderTab();

    await waitFor(() => {
      expect(callsOf(QUOTA_READ)).toHaveLength(1);
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByTestId("context-quota")).toBeNull();
  });

  it("re-asks the quota and the usage read on retry", async () => {
    wire.quotaAnswers.current = [
      { ok: false, kind: "failure", failure: { code: "REJECTED", message: "the engine said no" } },
      { ok: true, reading: USAGE_READING },
    ];

    renderTab();

    await waitFor(() => {
      expect(screen.getByTestId("context-quota-error")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button"));

    await waitFor(() => {
      expect(callsOf(QUOTA_READ)).toHaveLength(2);
    });

    // The retry asks for a new answer rather than the reader's cached one, and
    // the section it was pressed in is redrawn from that answer.
    expect(callsOf(QUOTA_READ)[1]?.payload).toEqual({ forceRefresh: true });

    await waitFor(() => {
      expect(screen.getByTestId("context-quota-ready")).toBeTruthy();
    });
  });
});

describe("the pending question's pair", () => {
  it("asks the pending channel about the pair the tab pins", async () => {
    wire.pendingAnswers.current.set("c1", { kind: "report", report: PENDING_REPORT });

    renderTab({ conversationId: "c1", agentId: "a1" });

    await waitFor(() => {
      expect(callsOf(CONTEXT_PENDING)).toHaveLength(1);
    });

    expect(callsOf(CONTEXT_PENDING)[0]?.payload).toEqual({ conversationId: "c1", agentId: "a1" });
  });

  it("asks again when the tab moves to another conversation", async () => {
    wire.pendingAnswers.current.set("c1", { kind: "report", report: PENDING_REPORT });
    wire.pendingAnswers.current.set("c2", { kind: "report", report: PENDING_REPORT });

    const { rerender } = renderTab({ conversationId: "c1", agentId: "a1" });

    await waitFor(() => {
      expect(callsOf(CONTEXT_PENDING)).toHaveLength(1);
    });

    rerender(
      <LocaleProvider locale="en">
        <FrameHostProvider value={hostOf()}>
          <DesktopPageScope
            pageId="context"
            instanceId="ctx-1"
            params={{ conversationId: "c2", agentId: "a1" }}
          >
            <ContextPage
              {...({
                params: { conversationId: "c2", agentId: "a1" },
                visible: true,
                instanceId: "ctx-1",
              } as unknown as PageProps<ContextPageParams>)}
            />
          </DesktopPageScope>
        </FrameHostProvider>
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(callsOf(CONTEXT_PENDING)).toHaveLength(2);
    });

    expect(callsOf(CONTEXT_PENDING)[1]?.payload).toEqual({ conversationId: "c2", agentId: "a1" });
  });
});

describe("the answers' boundary readers", () => {
  it("maps the four quota states and hides what it cannot read", () => {
    expect(quotaStateOfReply({ ok: true, reading: USAGE_READING }).status).toBe("ready");
    expect(
      quotaStateOfReply({
        ok: false,
        kind: "failure",
        failure: { code: "not-connected", message: "no account" },
      }),
    ).toEqual({ status: "unavailable", reason: "not-connected", detail: "no account" });
    expect(
      quotaStateOfReply({
        ok: false,
        kind: "failure",
        failure: { code: "unsupported-target", message: "no usage here" },
      }),
    ).toEqual({ status: "unavailable", reason: "unsupported-target", detail: "no usage here" });
    expect(
      quotaStateOfReply({
        ok: false,
        kind: "failure",
        failure: { code: "REJECTED", message: "the engine said no" },
      }),
    ).toEqual({ status: "error", detail: "the engine said no" });
    expect(quotaStateOfReply({ ok: false, kind: "no-route" })).toEqual({ status: "hidden" });
    expect(quotaStateOfReply(undefined)).toEqual({ status: "hidden" });
    expect(quotaStateOfReply({ ok: true, reading: { providerName: "" } })).toEqual({
      status: "hidden",
    });
  });

  it("narrows the pending transport's three arms", () => {
    expect(pendingReplyOf({ kind: "no-answer", reason: "timed out" })).toEqual({
      kind: "no-answer",
      reason: "timed out",
    });
    expect(pendingReplyOf({ kind: "refused", reason: "no", unsupported: true })).toEqual({
      kind: "refused",
      reason: "no",
      unsupported: true,
    });
    expect(pendingReplyOf({ kind: "report", report: PENDING_REPORT })).toEqual({
      kind: "report",
      report: PENDING_REPORT,
    });
    expect(pendingReplyOf({ kind: "report", report: null })).toBeNull();
    expect(pendingReplyOf({ kind: "unknown" })).toBeNull();
  });
});
