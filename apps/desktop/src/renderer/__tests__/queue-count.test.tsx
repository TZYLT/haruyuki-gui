// @vitest-environment jsdom
/**
 * The desktop shell's half of the queued-turns chain.
 *
 * What is checked here is the whole path the last hop was missing: a
 * `session.view` frame carrying `view.queuedCount` reaches the page host as the
 * page's `queuedCount` prop, and a conversation switch clears it until the new
 * conversation's answer lands.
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

import { act, render, screen, waitFor } from "@testing-library/react";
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

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import {
  createQueueCountStore,
  type QueueCountBridgeSurface,
  type QueueCountStore,
} from "../queue-count.js";
import { QueueCountHost } from "../queue-count-host.js";

/** The instance the store's subscriptions belong to. */
const INSTANCE = "window-queued-count";

/**
 * One `session.view` frame, as the main process delivers it.
 *
 * @param value the selector's answer
 * @param revision the frame's number
 * @param conversationId the conversation the answer is scoped to
 * @returns the payload text
 */
function viewFrame(value: unknown, revision: number, conversationId = "conv-1"): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: INSTANCE,
      selector: "view.queuedCount",
      params: { conversationId },
      revision,
      epoch: 0,
      value,
    },
  });
}

/** A bridge that records what the shell asked it to do. */
function fakeBridge(): QueueCountBridgeSurface & {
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

/** Mount the conversation page under the queue-count boundary. */
function mountShell(
  store: QueueCountStore,
  conversationId: string | null,
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={hostOf()}>
        <QueueCountHost store={store} conversationId={conversationId}>
          <PageHost {...panelProps("conversation", "conversation-1")} />
        </QueueCountHost>
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

describe("the desktop queued-turns chain", () => {
  it("shows the count a pushed answer carried, and nothing before one arrives", async () => {
    const bridge = fakeBridge();
    const store = createQueueCountStore({ bridge, instanceId: INSTANCE });

    mountShell(store, "conv-1");

    // Nothing pushed yet: no line. This is also the drawing a build without the
    // seam produces, which is why the absent case cannot look different.
    expect(screen.queryAllByTestId("queued-line")).toHaveLength(0);

    // The subscription the boundary opened, named so a reader can see the
    // conversation travelled with it: the core refuses a subscription that names
    // none.
    await waitFor(() => expect(bridge.requests()).toHaveLength(1));

    const subscribed = bridge.requests()[0]?.["body"] as Record<string, unknown>;

    expect(subscribed["selector"]).toBe("view.queuedCount");
    expect(subscribed["params"]).toEqual({ conversationId: "conv-1" });

    act(() => {
      store.receive(viewFrame(3, 1));
    });

    await waitFor(() => expect(screen.queryAllByTestId("queued-line")).toHaveLength(1));

    expect(screen.getByTestId("queued-line").getAttribute("data-count")).toBe("3");
  });

  it("passes no count at all while the bridge has answered nothing", () => {
    const store = createQueueCountStore({ bridge: null, instanceId: INSTANCE });

    // The preload did not load, or the engine has not spoken: the store knows
    // nothing, and the page draws nothing rather than a zero nobody reported.
    expect(store.get()).toBeNull();

    mountShell(store, "conv-1");

    expect(screen.queryAllByTestId("queued-line")).toHaveLength(0);
  });

  it("clears the count when the conversation changes, until the new answer lands", async () => {
    const bridge = fakeBridge();
    const store = createQueueCountStore({ bridge, instanceId: INSTANCE });

    const { rerender } = mountShell(store, "conv-1");

    await waitFor(() => expect(bridge.requests()).toHaveLength(1));

    act(() => {
      store.receive(viewFrame(4, 1, "conv-1"));
    });

    await waitFor(() => expect(screen.queryAllByTestId("queued-line")).toHaveLength(1));

    // The reader switched conversation. The old figure is not this
    // conversation's, and carrying it forward would draw a queue for a page they
    // can no longer see.
    rerender(
      <LocaleProvider locale="en">
        <FrameHostProvider value={hostOf()}>
          <QueueCountHost store={store} conversationId="conv-2">
            <PageHost {...panelProps("conversation", "conversation-1")} />
          </QueueCountHost>
        </FrameHostProvider>
      </LocaleProvider>,
    );

    await waitFor(() => expect(store.get()).toBeNull());
    expect(screen.queryAllByTestId("queued-line")).toHaveLength(0);

    // The new conversation's answer arrives: the count comes back, and it is
    // the new conversation's figure rather than the old one.
    act(() => {
      store.receive(viewFrame(1, 1, "conv-2"));
    });

    await waitFor(() =>
      expect(screen.getByTestId("queued-line").getAttribute("data-count")).toBe("1"),
    );
  });

  it("keeps zero as a real answer, which draws no line", async () => {
    const bridge = fakeBridge();
    const store = createQueueCountStore({ bridge, instanceId: INSTANCE });

    mountShell(store, "conv-1");

    act(() => {
      store.receive(viewFrame(0, 1));
    });

    await waitFor(() => expect(store.get()).toBe(0));

    // Zero is "nothing is waiting": the page's line draws nothing for it, which
    // is why the host must still report it rather than dropping it.
    expect(screen.queryAllByTestId("queued-line")).toHaveLength(0);
  });

  it("opens no subscription before a conversation is known", () => {
    const bridge = fakeBridge();
    const store = createQueueCountStore({ bridge, instanceId: INSTANCE });

    mountShell(store, null);

    // A subscription naming no conversation is refused by the core as bad
    // params, so none is opened and the count stays unknown.
    expect(bridge.requests()).toHaveLength(0);
    expect(store.get()).toBeNull();
  });

  it("drops a count scoped to a conversation nobody is showing", async () => {
    const bridge = fakeBridge();
    const store = createQueueCountStore({ bridge, instanceId: INSTANCE });

    mountShell(store, "conv-1");

    // An answer about another conversation is a frame that should not reach this
    // window's subscription; a count is per conversation, so applying it would
    // put a stranger's figure on this page.
    act(() => {
      store.receive(viewFrame(9, 1, "conv-other"));
    });

    expect(store.get()).toBeNull();
  });
});

describe("the desktop queue-count store's request frames", () => {
  it("submits through the frame channel and names the conversation", () => {
    const bridge = fakeBridge();
    const store = createQueueCountStore({ bridge, instanceId: INSTANCE });

    store.watch("conv-1");

    expect(bridge.invoke).toHaveBeenCalledWith(
      BRIDGE_CHANNEL_NAMES.frameSubmit,
      expect.any(String),
    );

    const sent = JSON.parse(String(bridge.invoke.mock.calls[0]?.[1])) as Record<string, unknown>;

    expect(sent["t"]).toBe("session.subscribe");
    expect(sent["seq"]).toBe(0);
    expect((sent["body"] as Record<string, unknown>)["selector"]).toBe("view.queuedCount");
  });

  it("ignores a frame older than one already applied", () => {
    const bridge = fakeBridge();
    const store = createQueueCountStore({ bridge, instanceId: INSTANCE });

    store.watch("conv-1");
    store.receive(viewFrame(5, 9));
    store.receive(viewFrame(1, 8));

    // A reordering, not news: applying the older figure would move a line that
    // has since moved on.
    expect(store.get()).toBe(5);
  });

  it("keeps the last figure when a pushed value is not a count", () => {
    const bridge = fakeBridge();
    const store = createQueueCountStore({ bridge, instanceId: INSTANCE });

    store.watch("conv-1");
    store.receive(viewFrame(2, 1));
    store.receive(viewFrame("three", 2));

    // A value of the wrong shape is a version skew, not an empty queue: reading
    // it as zero would claim nothing is waiting on the strength of a value this
    // side could not read.
    expect(store.get()).toBe(2);
  });
});
