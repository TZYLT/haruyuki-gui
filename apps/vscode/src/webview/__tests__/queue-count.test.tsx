// @vitest-environment jsdom
/**
 * The panel's queued-turns chain, from a pushed frame to the page's prop.
 *
 * What this case proves that the two halves cannot:
 *
 * - a `session.view` answer carrying `view.queuedCount` reaches the page host as
 *   the page's `queuedCount` prop, through the real store the frames are applied
 *   to rather than through a fixture value;
 * - no answer means no prop: the page is handed nothing, not a zero;
 * - a conversation switch clears the figure until the new answer arrives, so the
 *   previous conversation's queue is never carried onto the new page.
 *
 * The probe page stands in for the conversation page because the line is the
 * shared page's and its own cases cover it. What is under test here is the host
 * assembly: the count arriving and the switch clearing it.
 *
 * The page handle is a recorder, the same way the panel's other cases stand one
 * in: nothing here posts to an editor.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  conversationPage,
  createPageRegistry,
  LocaleProvider,
  type PageProps,
  type PageQueueCountProps,
  type PageRegistry,
} from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import { PageHost } from "../page-host.js";
import { PanelQueueCountHost, QUEUE_COUNT_INSTANCE_ID } from "../queue-count-host.js";
import { createSessionViews } from "../session-views.js";

/** One `session.view` frame, as the core sends it. */
function viewFrame(value: unknown, revision: number, conversationId = "conv-1"): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: QUEUE_COUNT_INSTANCE_ID,
      selector: "view.queuedCount",
      params: { conversationId },
      revision,
      epoch: 0,
      value,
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

/** A page that publishes the count it was handed, and whether it got one. */
function ProbePage(props: PageProps & PageQueueCountProps): React.ReactElement {
  return (
    <div>
      <output data-testid="count">{String(props.queuedCount)}</output>
      <output data-testid="given">{String(props.queuedCount !== undefined)}</output>
    </div>
  );
}

/** @returns the registry the panel builds, holding the probe page */
function panelRegistry(): PageRegistry {
  const registry = createPageRegistry();

  registry.register({
    id: "conversation",
    titleKey: "page.frame.picker.main",
    icon: "info",
    component: ProbePage,
  });

  return registry;
}

/** @returns the panel's own registry, so the real conversation page is drawn */
function realRegistry(): PageRegistry {
  const registry = createPageRegistry();

  registry.register(conversationPage);

  return registry;
}

/** Mount the page host under the queue-count boundary. */
function mountShell(
  views: ReturnType<typeof createSessionViews>,
  conversationId: string | null,
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <PanelQueueCountHost views={views} conversationId={conversationId}>
        <PageHost pageId="conversation" instanceId="conversation" registry={panelRegistry()} />
      </PanelQueueCountHost>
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

describe("the panel's queued-turns chain", () => {
  it("hands the page a count a pushed answer carried, and nothing before one", async () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    mountShell(views, "conv-1");

    // The subscription the boundary opened: its own instance, scoped by the
    // conversation rather than the agent.
    await waitFor(() => expect(postedRequests(posted)).toHaveLength(1));

    const request = postedRequests(posted)[0];

    expect(request?.t).toBe("session.subscribe");
    expect(request?.body.instanceId).toBe(QUEUE_COUNT_INSTANCE_ID);
    expect(request?.body.selector).toBe("view.queuedCount");
    expect(request?.body.params).toEqual({ conversationId: "conv-1" });

    // Nothing pushed: no prop, not a zero.
    expect(screen.getByTestId("given").textContent).toBe("false");

    act(() => {
      views.receive(viewFrame(2, 1));
    });

    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("2"));
    expect(screen.getByTestId("given").textContent).toBe("true");
  });

  it("opens no subscription before a conversation is known", () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    mountShell(views, null);

    // A subscription naming no conversation is refused by the core as bad
    // params, so none is opened and the count stays unknown.
    expect(postedRequests(posted)).toHaveLength(0);
    expect(views.getSnapshot().queuedCount).toBeNull();
    expect(screen.getByTestId("given").textContent).toBe("false");
  });

  it("clears the count when the conversation changes, until the new answer lands", async () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    const { rerender } = mountShell(views, "conv-1");

    await waitFor(() => expect(postedRequests(posted)).toHaveLength(1));

    act(() => {
      views.receive(viewFrame(4, 1, "conv-1"));
    });

    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("4"));

    // The reader switched conversation. The old figure is not this
    // conversation's, and carrying it forward would draw a queue for a page they
    // can no longer see.
    rerender(
      <LocaleProvider locale="en">
        <PanelQueueCountHost views={views} conversationId="conv-2">
          <PageHost pageId="conversation" instanceId="conversation" registry={panelRegistry()} />
        </PanelQueueCountHost>
      </LocaleProvider>,
    );

    await waitFor(() => expect(views.getSnapshot().queuedCount).toBeNull());
    expect(screen.getByTestId("given").textContent).toBe("false");

    act(() => {
      views.receive(viewFrame(1, 1, "conv-2"));
    });

    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));
  });

  it("releases the subscription when the panel unmounts", async () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    const { unmount } = mountShell(views, "conv-1");

    await waitFor(() => expect(postedRequests(posted)).toHaveLength(1));

    unmount();

    expect(postedRequests(posted).map((frame) => frame.t)).toEqual([
      "session.subscribe",
      "session.unsubscribe",
    ]);

    expect(views.getSnapshot().queuedCount).toBeNull();
  });

  it("draws the real conversation page's line from the store", async () => {
    installApi();

    const views = createSessionViews(() => "req-1");

    render(
      <LocaleProvider locale="en">
        <PanelQueueCountHost views={views} conversationId="conv-1">
          <PageHost pageId="conversation" instanceId="conversation" registry={realRegistry()} />
        </PanelQueueCountHost>
      </LocaleProvider>,
    );

    // The page the panel actually mounts, not a probe: the line is the shared
    // page's, and what this case adds is that the host hands its prop through.
    expect(screen.queryAllByTestId("queued-line")).toHaveLength(0);

    act(() => {
      views.receive(viewFrame(2, 1));
    });

    await waitFor(() => expect(screen.queryAllByTestId("queued-line")).toHaveLength(1));
    expect(screen.getByTestId("queued-line").getAttribute("data-count")).toBe("2");
  });
});

describe("the panel store's queued-count reading", () => {
  it("keeps zero as a real answer", () => {
    const views = createSessionViews(() => "req-1");

    views.watchQueueCount("panel-queued-count", "conv-1");

    views.receive(viewFrame(0, 1));

    // Zero is "nothing is waiting": a real answer, distinct from the `null` the
    // store held before this frame.
    expect(views.getSnapshot().queuedCount).toBe(0);
  });

  it("drops a count scoped to a conversation nobody is showing", () => {
    const views = createSessionViews(() => "req-1");

    views.watchQueueCount("panel-queued-count", "conv-1");

    // An answer about another conversation is one that overtook the switch: a
    // count is per conversation, so applying it would show a stranger's figure.
    views.receive(viewFrame(9, 1, "conv-other"));

    expect(views.getSnapshot().queuedCount).toBeNull();
  });

  it("keeps the last figure when a pushed value is not a count", () => {
    const views = createSessionViews(() => "req-1");

    views.watchQueueCount("panel-queued-count", "conv-1");

    views.receive(viewFrame(2, 1));
    views.receive(viewFrame("three", 2));

    // A value of the wrong shape is a version skew, not an empty queue: reading
    // it as zero would claim nothing is waiting on a value this side could not
    // read.
    expect(views.getSnapshot().queuedCount).toBe(2);
  });

  it("ignores a frame older than one already applied", () => {
    const views = createSessionViews(() => "req-1");

    views.watchQueueCount("panel-queued-count", "conv-1");

    views.receive(viewFrame(5, 9));
    views.receive(viewFrame(1, 8));

    // A reordering, not news: applying the older figure would move a line that
    // has since moved on.
    expect(views.getSnapshot().queuedCount).toBe(5);
  });

  it("publishes once per applied count and never for another selector", () => {
    const views = createSessionViews(() => "req-1");

    views.watchQueueCount("panel-queued-count", "conv-1");

    let notified = 0;

    views.subscribe(() => {
      notified += 1;
    });

    views.receive(viewFrame(1, 1));

    expect(notified).toBe(1);

    // A selector this store does not read leaves the snapshot -- and its
    // listeners -- alone.
    views.receive(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 1,
        t: "session.view",
        body: {
          instanceId: "panel-queued-count",
          selector: "view.agentBadges",
          params: {},
          revision: 2,
          epoch: 1,
          value: { unread: 3 },
        },
      }),
    );

    expect(notified).toBe(1);
    expect(views.getSnapshot().queuedCount).toBe(1);
  });
});
