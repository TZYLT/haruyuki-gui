// @vitest-environment jsdom
/**
 * The desktop shell's half of the approval chain.
 *
 * What is checked here is the whole path the last hop was missing: a
 * `session.view` frame carrying one pending approval reaches the page host as a
 * one-element `pendingApprovals`, and the answer the page's bar produces reaches
 * the shell's own send path carrying the request id it answered.
 *
 * The frame is delivered the way the bridge delivers one -- as the payload text
 * off the control channel -- so the reading, the revision guard and the commit
 * are all exercised rather than assumed. The bridge is a fake: what is under test
 * is the store and the channel call, not Electron.
 *
 * The page is mounted through the shared `PageHost` rather than through a
 * hand-built element, because the seam being proved is the one that component
 * assembles: a page mounted directly here would prove the page's own logic, which
 * the page's own cases already cover.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { describe, expect, it, vi } from "vitest";

import {
  createBadgeStore,
  createDockPageRegistry,
  FrameHostProvider,
  LocaleProvider,
  PageHost,
  registerSamplePages,
  type DockPlacement,
  type FrameHost,
  type PagePanelParams,
  type PageRegistry,
} from "@haruyuki/ui";
import type { ApprovalEntity } from "@haruyuki/protocol";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import {
  createApprovalsStore,
  type ApprovalsBridgeSurface,
  type ApprovalsStore,
} from "../approvals.js";
import { ApprovalsHost } from "../approvals-host.js";

/** The instance the store's subscriptions belong to. */
const INSTANCE = "window-approvals";

/** One approval entity, as the core's selector pushes it. */
function approval(requestId = "req-1"): ApprovalEntity {
  return {
    requestId,
    agentId: "agent-1",
    conversationId: "conv-1",
    toolName: "Bash",
    input: { command: "ls" },
    toolCallId: null,
    suggestions: [{ id: "allow-once", text: "Allow once" }],
    blockedPath: null,
    state: "pending",
    requestedAt: 1,
  };
}

/**
 * One `session.view` frame, as the main process delivers it.
 *
 * @param value the selector's answer
 * @param revision the frame's number
 * @returns the payload text
 */
function viewFrame(value: unknown, revision: number): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: INSTANCE,
      selector: "view.pendingApprovals",
      params: { agentId: "agent-1" },
      revision,
      epoch: 0,
      value,
    },
  });
}

/** A bridge that records what the shell asked it to do. */
function fakeBridge(): ApprovalsBridgeSurface & {
  invoke: ReturnType<typeof vi.fn>;
  requests(): Record<string, unknown>[];
} {
  const frames: string[] = [];
  const invoke = vi.fn((_channel: string, payload?: unknown) => {
    if (typeof payload === "string") frames.push(payload);

    return Promise.resolve({ ok: true });
  });

  return {
    invoke,
    requests: () =>
      frames
        .map((frame) => JSON.parse(frame) as Record<string, unknown>)
        .filter(
          (frame) => frame["t"] === "session.subscribe" || frame["t"] === "session.unsubscribe",
        ),
  };
}

/** The dock the desktop builds: the shared samples, placed. */
function sampleRegistry(): PageRegistry<DockPlacement> {
  const registry = createDockPageRegistry();

  registerSamplePages(registry);

  return registry;
}

/**
 * The dockview panel props `PageHost` reads, as a plain object.
 *
 * Named structurally rather than with dockview's own type: that package is the
 * frame's dependency, not this shell's, and importing it here would make the
 * desktop renderer depend on a library it never renders with.
 */
type PanelProps = Parameters<typeof PageHost>[0];

/** @returns fake panel props for one instance of a page */
function panelProps(pageId: string, id: string): PanelProps {
  return {
    api: {
      id,
      isVisible: true,
      isActive: true,
      setTitle: vi.fn(),
      close: vi.fn(),
      setActive: vi.fn(),
    },
    params: { pageId } satisfies PagePanelParams,
  } as unknown as PanelProps;
}

/** The frame host the desktop builds, with the samples placed and registered. */
function hostOf(): FrameHost {
  return {
    registry: sampleRegistry(),
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

/** Mount the conversation page under the approval boundary. */
function mountShell(store: ApprovalsStore, agentId: string | null): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={hostOf()}>
        <ApprovalsHost store={store} agentId={agentId}>
          <PageHost {...panelProps("conversation", "conversation-1")} />
        </ApprovalsHost>
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

describe("the desktop approval chain", () => {
  it("draws a bar from a pushed set and sends the answer with its request id", async () => {
    const bridge = fakeBridge();
    const store = createApprovalsStore({ bridge, instanceId: INSTANCE });

    mountShell(store, "agent-1");

    // Nothing pushed yet: no bar. This is also the drawing a build without the
    // seam produces, which is why the absent case cannot look different.
    expect(screen.queryAllByTestId("approval-bar")).toHaveLength(0);

    // The subscription the boundary opened, named so a reader can see the agent
    // travelled with it: the core refuses a subscription that names none.
    await waitFor(() => expect(bridge.requests()).toHaveLength(1));

    const subscribed = bridge.requests()[0]?.["body"] as Record<string, unknown>;

    expect(subscribed["selector"]).toBe("view.pendingApprovals");
    expect(subscribed["params"]).toEqual({ agentId: "agent-1" });

    // One pushed answer, off the control channel, exactly as the bridge hands it
    // over.
    act(() => {
      store.receive(viewFrame([approval("req-42")], 1));
    });

    await waitFor(() => expect(screen.queryAllByTestId("approval-bar")).toHaveLength(1));

    expect(screen.getByTestId("approval-bar").getAttribute("data-request-id")).toBe("req-42");

    // The press answers the request the bar was drawn for, through the channel
    // the runtime already reads.
    fireEvent.click(screen.getByTestId("approval-bar-suggestions").querySelector("button")!);

    await waitFor(() =>
      expect(bridge.invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.approvalAnswer, {
        answer: { kind: "suggestion", requestId: "req-42", suggestionId: "allow-once" },
        agentId: "agent-1",
        conversationId: "conv-1",
      }),
    );

    // A decided request is history: the selector stops carrying it, and the bar
    // goes with it rather than offering an answer the engine no longer waits for.
    act(() => {
      store.receive(viewFrame([], 2));
    });

    await waitFor(() => expect(screen.queryAllByTestId("approval-bar")).toHaveLength(0));
  });

  it("keeps the last set when a frame cannot be read", () => {
    const bridge = fakeBridge();
    const store = createApprovalsStore({ bridge, instanceId: INSTANCE });

    store.watch("agent-1");
    store.receive(viewFrame([approval("req-1")], 1));

    expect(store.get()).toHaveLength(1);

    // A value of the wrong shape is a version skew, not an empty set: clearing
    // every bar because of it would hide a request the engine is still holding.
    store.receive(viewFrame({ nope: true }, 2));

    expect(store.get()).toHaveLength(1);

    // An older revision is a reordering, not news.
    store.receive(viewFrame([], 0));

    expect(store.get()).toHaveLength(1);
  });

  it("re-subscribes when the agent changes and releases on unmount", async () => {
    const bridge = fakeBridge();
    const store = createApprovalsStore({ bridge, instanceId: INSTANCE });

    const { rerender, unmount } = mountShell(store, "agent-1");

    await waitFor(() => expect(bridge.requests()).toHaveLength(1));

    rerender(
      <LocaleProvider locale="en">
        <ApprovalsHost store={store} agentId="agent-2">
          <p>moved on</p>
        </ApprovalsHost>
      </LocaleProvider>,
    );

    // A cancel and a new subscription: the old agent's answers are no longer
    // this window's business, and a subscription left open would keep pushing
    // them at a page that moved on.
    await waitFor(() => expect(bridge.requests()).toHaveLength(3));

    expect(bridge.requests().map((frame) => frame["t"])).toEqual([
      "session.subscribe",
      "session.unsubscribe",
      "session.subscribe",
    ]);

    unmount();

    await waitFor(() => expect(bridge.requests()).toHaveLength(4));
    expect(bridge.requests().at(-1)?.["t"]).toBe("session.unsubscribe");
  });

  it("opens no subscription and draws no bar before an agent is known", () => {
    const bridge = fakeBridge();
    const store = createApprovalsStore({ bridge, instanceId: INSTANCE });

    mountShell(store, null);

    // A subscription naming no agent is refused by the core as bad params, so
    // none is opened: the set is empty because it was never asked for, and an
    // empty set draws no bar.
    expect(bridge.invoke).not.toHaveBeenCalled();
    expect(store.get()).toHaveLength(0);
    expect(screen.queryAllByTestId("approval-bar")).toHaveLength(0);
  });

  it("puts the bar where the page's footer is, above the composer", async () => {
    const bridge = fakeBridge();
    const store = createApprovalsStore({ bridge, instanceId: INSTANCE });

    const { container } = mountShell(store, "agent-1");

    act(() => {
      store.receive(viewFrame([approval("req-1")], 1));
    });

    await waitFor(() => expect(screen.queryAllByTestId("approval-bar")).toHaveLength(1));

    const footer = container.querySelector("footer");

    expect(footer?.querySelector('[data-testid="approval-bar"]')).not.toBeNull();
    expect(footer?.querySelector('[data-testid="composer-input"]')).not.toBeNull();
  });
});
