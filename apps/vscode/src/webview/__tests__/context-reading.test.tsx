/** @vitest-environment jsdom */
/**
 * The panel's context-reading chain: a pushed frame, narrowed, into the page.
 *
 * What this file proves that the pieces cannot
 *   The reader, the store and the page each have their own cases. What is graded
 *   here is the seam the panel assembles: a `session.view` frame carrying
 *   `view.context` is applied by the document's store, reaches the page as its
 *   provided reading, and is drawn from the two figures the frame carried. The
 *   frames go through `receive` as payload text, so the envelope parsing, the
 *   revision guard and the conversation scope are exercised rather than assumed.
 *
 * What every case is guarding against
 *   - A page that draws a share of its own: the ready case carries a `percentage`
 *     that contradicts its own tokens and limit, and the assertion is the ratio
 *     those two imply. A shell that forwarded the wire's number would draw 90%.
 *   - A stranger's figures on this conversation: a frame scoped to another
 *     conversation is delivered and the page must not move.
 *   - A switch that keeps the old numbers: after a new conversation is named, the
 *     page draws the skeleton, never the previous conversation's reading.
 *   - "Could not ask" read as "nothing reported": a refused answer becomes the
 *     unavailable state, and the empty sentence is asserted absent.
 *   - A ceiling nobody stated: with `limit: null` the page says the upper limit is
 *     unknown and draws no percentage row at all.
 *
 * The page handle is a recorder, as the panel's other cases stand one in: nothing
 * here posts to an editor.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SESSION_UNAVAILABLE } from "@haruyuki/protocol";
import {
  createPageRegistry,
  createTranslator,
  LocaleProvider,
  type PageRegistry,
} from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import { CONTEXT_READING_INSTANCE_ID, PanelContextReadingHost } from "../context-page-host.js";
import { PageHost } from "../page-host.js";
import { createSessionViews } from "../session-views.js";
import { createPanelUsage } from "../usage-view.js";

/** The panel's own registry, so the real context page is drawn. */
function panelRegistry(): PageRegistry {
  const registry = createPageRegistry();

  // The registry the panel builds is imported through its own module, so this is
  // the same registration the document performs.
  return registry;
}

/** One `session.view` frame for `view.context`, as the core sends it. */
function viewFrame(options: {
  readonly value?: unknown;
  readonly revision?: number;
  readonly conversationId?: string;
  readonly code?: string;
}): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: CONTEXT_READING_INSTANCE_ID,
      selector: "view.context",
      params: { conversationId: options.conversationId ?? "conv-1" },
      revision: options.revision ?? 1,
      epoch: 0,
      ...(options.code === undefined ? {} : { code: options.code }),
      ...("value" in options ? { value: options.value } : {}),
    },
  });
}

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

/**
 * One reading whose wire percentage contradicts its own figures.
 *
 * 120 of 400 is 30%, and the frame claims 90. The page divides the two; nothing
 * on the surface may echo the claimed number.
 */
const CONTRADICTORY = {
  tokens: 120,
  limit: 400,
  source: "agent-config",
  percentage: 90,
  parts: { system: 40, tools: 10, messages: 60 },
  estimated: false,
} as const;

/** A usage store with no agent: this file grades the context reading. */
const USAGE_STUB = createPanelUsage({ post: () => undefined, frames: () => () => undefined });

/** The seams a case may inject into the boundary beyond the reading itself. */
interface MountOptions {
  /** The params the document was filled with. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** The page contract's open verb. */
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
  /** The agent the document's live identity names. */
  readonly agentId?: string | null;
}

/** Mount the page host under the context-reading boundary. */
function mountShell(
  views: ReturnType<typeof createSessionViews>,
  conversationId: string | null,
  registry: PageRegistry,
  options: MountOptions = {},
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <PanelContextReadingHost
        views={views}
        conversationId={conversationId}
        agentId={options.agentId ?? null}
        usage={USAGE_STUB}
        {...(options.params === undefined ? {} : { params: options.params })}
        {...(options.openPage === undefined ? {} : { openPage: options.openPage })}
      >
        <PageHost pageId="context" instanceId="context" registry={registry} />
      </PanelContextReadingHost>
    </LocaleProvider>,
  );
}

/** The session requests this document posted, decoded. */
function postedRequests(posted: Record<string, unknown>[]): {
  t: string;
  body: { selector?: string; instanceId?: string; params?: Record<string, unknown> };
}[] {
  return posted
    .filter((message) => message["kind"] === "session.request")
    .map(
      (message) =>
        JSON.parse((message as { payload: string }).payload) as {
          t: string;
          body: { selector?: string; instanceId?: string; params?: Record<string, unknown> };
        },
    );
}

/** The registry the panel builds, holding the shared context page. */
async function realRegistry(): Promise<PageRegistry> {
  const { PANEL_PAGES } = await import("../registry.js");
  const registry = createPageRegistry();

  for (const page of PANEL_PAGES) registry.register(page);

  return registry;
}

describe("the panel's context-reading chain", () => {
  it("opens one subscription scoped by the conversation, and asks again after a switch", async () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();

    const mounted = mountShell(views, "conv-1", registry);

    await waitFor(() => expect(postedRequests(posted)).toHaveLength(1));

    const first = postedRequests(posted)[0];

    expect(first?.t).toBe("session.subscribe");
    expect(first?.body.instanceId).toBe(CONTEXT_READING_INSTANCE_ID);
    expect(first?.body.selector).toBe("view.context");
    expect(first?.body.params).toEqual({ conversationId: "conv-1" });

    // The previous conversation released before the new one was asked for: a
    // subscription left open would keep pushing the old figures at a page that
    // has moved on.
    mounted.rerender(
      <LocaleProvider locale="en">
        <PanelContextReadingHost
          views={views}
          conversationId="conv-2"
          agentId={null}
          usage={USAGE_STUB}
        >
          <PageHost pageId="context" instanceId="context" registry={registry} />
        </PanelContextReadingHost>
      </LocaleProvider>,
    );

    await waitFor(() => expect(postedRequests(posted)).toHaveLength(3));

    const released = postedRequests(posted)[1];

    expect(released?.t).toBe("session.unsubscribe");
    expect(released?.body.selector).toBe("view.context");
    expect(postedRequests(posted)[2]?.body.params).toEqual({ conversationId: "conv-2" });
  });

  it("draws the share from the two figures, not from the percentage on the wire", async () => {
    installApi();

    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();

    mountShell(views, "conv-1", registry);

    act(() => {
      views.receive(viewFrame({ value: CONTRADICTORY }));
    });

    await waitFor(() => expect(screen.queryByTestId("context-share")).not.toBeNull());

    const t = createTranslator("en");

    // 120 / 400 = 30%. The frame claims 90%, so a shell that forwarded the wire's
    // number would print that instead.
    expect(document.body.textContent).toContain("30%");
    expect(document.body.textContent).not.toContain("90%");

    // The figures themselves reached the surface, so this is a reading and not a
    // placeholder that happened to draw a bar.
    expect(document.body.textContent).toContain("120");
    expect(document.body.textContent).toContain("400");
    expect(document.body.textContent).toContain(t("page.context.ratio.heading"));
  });

  it("says the upper limit is unknown, and draws no percentage, when no layer stated one", async () => {
    installApi();

    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();

    mountShell(views, "conv-1", registry);

    act(() => {
      views.receive(
        viewFrame({
          value: { ...CONTRADICTORY, limit: null, percentage: null, source: "none" },
        }),
      );
    });

    await waitFor(() => expect(screen.queryByTestId("context-share")).not.toBeNull());

    const t = createTranslator("en");

    expect(document.body.textContent).toContain(t("page.context.ratio.limitUnknown"));
    // The percentage row is absent rather than drawn as unknown: a percentage row
    // is the claim that there is something to be a percentage of.
    expect(document.body.textContent).not.toContain(t("page.context.ratio.notReported"));
  });

  it("keeps a stranger's figures off this page", async () => {
    installApi();

    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();

    mountShell(views, "conv-1", registry);

    act(() => {
      views.receive(viewFrame({ value: CONTRADICTORY, conversationId: "conv-2" }));
    });

    // The panel is still waiting on conv-1, so the skeleton is what it shows.
    await waitFor(() => expect(screen.queryByTestId("context-loading")).not.toBeNull());
    expect(document.body.textContent).not.toContain("30%");
    expect(document.body.textContent).not.toContain("120");
  });

  it("drops the previous figures the moment the panel switches conversation", async () => {
    installApi();

    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();

    const mounted = mountShell(views, "conv-1", registry);

    act(() => {
      views.receive(viewFrame({ value: CONTRADICTORY }));
    });

    await waitFor(() => expect(screen.queryByTestId("context-share")).not.toBeNull());

    mounted.rerender(
      <LocaleProvider locale="en">
        <PanelContextReadingHost
          views={views}
          conversationId="conv-2"
          agentId={null}
          usage={USAGE_STUB}
        >
          <PageHost pageId="context" instanceId="context" registry={registry} />
        </PanelContextReadingHost>
      </LocaleProvider>,
    );

    // The figures on screen belonged to the conversation the reader left, and a
    // stale number looks exactly like a fresh one.
    await waitFor(() => expect(screen.queryByTestId("context-loading")).not.toBeNull());
    expect(document.body.textContent).not.toContain("30%");
  });

  it("reports a refused answer as unavailable rather than as nothing reported", async () => {
    installApi();

    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();

    mountShell(views, "conv-1", registry);

    act(() => {
      views.receive(viewFrame({ code: SESSION_UNAVAILABLE }));
    });

    await waitFor(() => expect(screen.queryByTestId("context-unavailable")).not.toBeNull());

    // "We could not ask" is not "the engine said nothing": the empty sentence must
    // not be on a surface that never got an answer.
    expect(screen.queryByTestId("context-empty")).toBeNull();
  });

  it("explains a conversation that has reported nothing as empty, not as unavailable", async () => {
    installApi();

    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();

    mountShell(views, "conv-1", registry);

    act(() => {
      views.receive(viewFrame({ value: null }));
    });

    await waitFor(() => expect(screen.queryByTestId("context-empty")).not.toBeNull());
    expect(screen.queryByTestId("context-unavailable")).toBeNull();
  });

  it("retries a failed read by asking again, and shows the skeleton while it waits", async () => {
    const posted = installApi();

    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();

    mountShell(views, "conv-1", registry);

    act(() => {
      views.receive(viewFrame({ code: "SESSION_LIMIT_EXCEEDED" }));
    });

    await waitFor(() => expect(screen.queryByTestId("context-error")).not.toBeNull());

    const t = createTranslator("en");

    // The page offers the retry because the host has a verb to repeat; clicking it
    // re-subscribes the same instance, which the core replaces in place.
    expect(document.body.textContent).toContain("SESSION_LIMIT_EXCEEDED");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: t("page.error.retry") })).not.toBeNull();
    });

    act(() => {
      screen.getByRole("button", { name: t("page.error.retry") }).click();
    });

    await waitFor(() => {
      expect(screen.queryByTestId("context-loading")).not.toBeNull();
    });

    // Two subscriptions, the initial one and the retry, both scoped to the same
    // conversation.
    const subscriptions = postedRequests(posted).filter(
      (request) => request.t === "session.subscribe",
    );

    expect(subscriptions).toHaveLength(2);
    expect(subscriptions[1]?.body.params).toEqual({ conversationId: "conv-1" });
  });

  it("asks nothing and says the figures are out of reach when no conversation is known", async () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();

    mountShell(views, null, registry);

    // A subscription naming no conversation would be refused by the core as bad
    // params, so none is opened. The page says the figures are unavailable rather
    // than waiting: there is no conversation to have figures about, and a skeleton
    // would claim an answer is on its way.
    expect(postedRequests(posted)).toHaveLength(0);
    await waitFor(() => expect(screen.queryByTestId("context-unavailable")).not.toBeNull());
  });

  it("says the figures are out of reach when this document has no host", async () => {
    // No page handle at all: the subscription cannot be posted, so no core will
    // ever answer, and the page must say so rather than wait forever.
    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();

    mountShell(views, "conv-1", registry);

    await waitFor(() => expect(screen.queryByTestId("context-unavailable")).not.toBeNull());
  });

  it("offers the compaction entry for the pinned conversation, and names its pair", async () => {
    installApi();

    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();
    const opened: { pageId: string; params: Record<string, unknown> | undefined }[] = [];

    mountShell(views, "conv-1", registry, {
      params: { conversationId: "conv-1", section: "usage" },
      agentId: "agent-a",
      openPage: (pageId, params) => opened.push({ pageId, params }),
    });

    act(() => {
      views.receive(viewFrame({ value: CONTRADICTORY }));
    });

    await waitFor(() => expect(screen.queryByTestId("context-share")).not.toBeNull());

    const t = createTranslator("en");

    act(() => {
      screen.getByRole("button", { name: t("page.context.compaction.open") }).click();
    });

    // The delivered panel belongs to the conversation page, so the entry opens
    // that page for the conversation this tab shows -- with its owner, or the page
    // would bind to the window's pair and promise the wrong conversation.
    expect(opened).toEqual([
      {
        pageId: "conversation",
        params: {
          conversationId: "conv-1",
          agentId: "agent-a",
          followsWindow: false,
          compaction: "preview",
        },
      },
    ]);
  });

  it("offers the compaction entry to a follows-the-window tab as the window's pair", async () => {
    installApi();

    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();
    const opened: { pageId: string; params: Record<string, unknown> | undefined }[] = [];

    mountShell(views, "conv-1", registry, {
      agentId: "agent-a",
      openPage: (pageId, params) => opened.push({ pageId, params }),
    });

    act(() => {
      views.receive(viewFrame({ value: CONTRADICTORY }));
    });

    await waitFor(() => expect(screen.queryByTestId("context-share")).not.toBeNull());

    const t = createTranslator("en");

    act(() => {
      screen.getByRole("button", { name: t("page.context.compaction.open") }).click();
    });

    // A tab with no pin follows the window, so the page it opens must follow it
    // too -- otherwise the compaction preview would be pinned to whichever
    // conversation was in front when it was clicked.
    expect(opened).toEqual([
      {
        pageId: "conversation",
        params: {
          conversationId: "conv-1",
          agentId: "agent-a",
          followsWindow: true,
          compaction: "preview",
        },
      },
    ]);
  });

  it("offers no compaction entry for a pinned conversation this tab cannot own", async () => {
    installApi();

    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();
    const opened: unknown[] = [];

    mountShell(views, "conv-1", registry, {
      params: { conversationId: "conv-2" },
      agentId: "agent-a",
      openPage: (pageId, params) => opened.push({ pageId, params }),
    });

    act(() => {
      // The figures are the pinned conversation's: the subscription names it, so
      // the reading itself is right. What is missing is the owner the compaction
      // page would need.
      views.receive(viewFrame({ value: CONTRADICTORY, conversationId: "conv-2" }));
    });

    await waitFor(() => expect(screen.queryByTestId("context-share")).not.toBeNull());

    const t = createTranslator("en");

    // The tab pins conv-2 while the document's pair is conv-1's: opening the
    // compaction panel for conv-2 would need its owner, and naming it without one
    // would bind the opened page to the window's pair. Hiding the entry is the one
    // arm that cannot do that.
    expect(screen.queryByRole("button", { name: t("page.context.compaction.open") })).toBeNull();
    expect(opened).toEqual([]);
  });
});
