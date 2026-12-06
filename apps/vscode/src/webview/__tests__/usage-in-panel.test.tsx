/** @vitest-environment jsdom */
/**
 * The panel's usage section: the child's answer, narrowed, into the page.
 *
 * What this file proves that the pieces cannot
 *   The store, the shared presentation and the page each have their own cases.
 *   What is graded here is the seam the panel assembles: the document asks for
 *   the agent's reading, the child's answer arrives as a control frame, and the
 *   page draws the section the contract defines. The host hands the page a
 *   reading it really received, not a constant.
 *
 * What every case is guarding against
 *   - A section that never appears: the page used to be handed `hidden` because
 *     no path carried a reading. Now a reading that arrives must draw the
 *     section's figures, its composition bar and its cost row.
 *   - A reading drawn under another agent: the request must name the agent the
 *     document is bound to, and only that agent's answers may move the page.
 *
 * The page handle only records what the document posted; nothing here posts to
 * an editor.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createPageRegistry, LocaleProvider, type PageRegistry } from "@haruyuki/ui";

import { USAGE_CAPABILITY_UNAVAILABLE } from "../../shared/usage-panel.js";
import { resetWebviewApi } from "../bridge.js";
import { CONTEXT_READING_INSTANCE_ID, PanelContextReadingHost } from "../context-page-host.js";
import { PageHost } from "../page-host.js";
import { createSessionViews, type SessionViewsStore } from "../session-views.js";
import { createPanelUsage, type UsageFrame } from "../usage-view.js";

/** A page handle that records what this document posted. */
function installApi(): Record<string, unknown>[] {
  const posted: Record<string, unknown>[] = [];

  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage(message: unknown): void {
      posted.push(message as Record<string, unknown>);
    },
  }));

  resetWebviewApi();

  return posted;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
});

/** The registry the panel builds, holding the shared context page. */
async function realRegistry(): Promise<PageRegistry> {
  const { PANEL_PAGES } = await import("../registry.js");
  const registry = createPageRegistry();

  for (const page of PANEL_PAGES) registry.register(page);

  return registry;
}

/** The usage requests one document posted. */
function usageRequests(posted: Record<string, unknown>[]): Record<string, unknown>[] {
  return posted.filter((message) => message["kind"] === "usage.request");
}

/** One `session.view` frame for the context reading, as the core sends it. */
function contextFrame(): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: CONTEXT_READING_INSTANCE_ID,
      selector: "view.context",
      params: { conversationId: "conv-1", agentId: "agent-a" },
      revision: 1,
      epoch: 0,
      value: {
        tokens: 120,
        limit: 400,
        source: "agent-config",
        percentage: 30,
        parts: { system: 40, tools: 10, messages: 60 },
        estimated: false,
      },
    },
  });
}

/** One `session.result` control frame carrying the child's answer. */
function answer(requestId: string, value: unknown): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.result",
    body: { kind: "settings.action.result", requestId, value },
  });
}

/** One reading with a price, as the child answers with it. */
const READ_STATE = {
  status: "read",
  agentId: "agent-a",
  reading: {
    totals: {
      prompt: 10,
      cachedInput: 2,
      cacheWrite: 3,
      completion: 4,
      reasoning: 90,
      cost: { input: 0.00115212, cacheRead: 0, cacheWrite: 0, output: 0, total: 0.00115212 },
    },
    runs: [],
    buckets: [],
  },
} as const;

/**
 * Mount the context page under the panel's providers, over stores the case can
 * drive.
 */
async function mountShell(): Promise<{
  readonly posted: Record<string, unknown>[];
  readonly views: SessionViewsStore;
  readonly push: (payload: string) => void;
}> {
  const posted = installApi();
  const listeners = new Set<(frame: UsageFrame) => void>();
  const usage = createPanelUsage({
    post: (message) => posted.push(message as Record<string, unknown>),
    frames: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  });
  const views = createSessionViews(() => "req-1");
  const registry = await realRegistry();

  render(
    <LocaleProvider locale="en">
      <PanelContextReadingHost
        views={views}
        conversationId="conv-1"
        agentId="agent-a"
        usage={usage}
      >
        <PageHost pageId="context" instanceId="context" registry={registry} />
      </PanelContextReadingHost>
    </LocaleProvider>,
  );

  return {
    posted,
    views,
    push: (payload) => {
      for (const listener of listeners) listener({ type: "session.result", payload });
    },
  };
}

describe("the panel's usage section", () => {
  it("asks about the agent the document shows", async () => {
    const { posted } = await mountShell();

    await waitFor(() => expect(usageRequests(posted)).toHaveLength(1));

    expect(usageRequests(posted)[0]).toMatchObject({ agentId: "agent-a", refresh: false });
  });

  it("draws the section's figures once the child's answer arrives", async () => {
    const { posted, views, push } = await mountShell();

    await waitFor(() => expect(usageRequests(posted)).toHaveLength(1));

    // The page draws its reading body only after the context reading settles, so
    // the section under test is the one a real answer produces, not a skeleton.
    act(() => {
      views.receive(contextFrame());
    });

    const requestId = String(usageRequests(posted)[0]?.["requestId"]);

    act(() => {
      push(answer(requestId, { ok: true, state: READ_STATE }));
    });

    // The section is on the page, with the composition and the price the reading
    // carried: a host that still injected `hidden` would draw none of these.
    expect(await screen.findByTestId("context-usage-buckets-bar")).toBeTruthy();
    expect(screen.getByTestId("context-usage-buckets")).toBeTruthy();
    expect(screen.getByTestId("context-usage-cost")).toBeTruthy();
  });

  it("states the missing capability when the child refuses the usage contact", async () => {
    const { posted, views, push } = await mountShell();

    await waitFor(() => expect(usageRequests(posted)).toHaveLength(1));

    act(() => {
      views.receive(contextFrame());
    });

    const requestId = String(usageRequests(posted)[0]?.["requestId"]);

    act(() => {
      // The shaped answer the settings action sends when this build carries no
      // usage contact. The page states that the engine did not answer this read;
      // it draws no figure and never a zero.
      push(
        answer(requestId, {
          ok: false,
          failure: { phase: "read", detail: USAGE_CAPABILITY_UNAVAILABLE },
        }),
      );
    });

    // The section is on the page with the sentence, and with no figures beside
    // it: a host that still injected `hidden` would draw none of this.
    expect(await screen.findByTestId("context-usage-error")).toBeTruthy();
    expect(screen.getByText(USAGE_CAPABILITY_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByTestId("context-usage-buckets-bar")).toBeNull();
    expect(screen.queryByTestId("context-usage-cost")).toBeNull();
  });
});
