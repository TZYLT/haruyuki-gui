// @vitest-environment jsdom
/**
 * The workspace conversation rail, proved through the two channels it reads.
 *
 * What is checked here is the path a reader uses, not a store's internals: a
 * listing page crosses the real IPC channel name and the real request shape, a
 * pushed navigation view crosses the `session.view` frame text the bridge
 * delivers, and the rows, badges and legacy entry are then read off the mounted
 * rail. The fake bridge records what was asked and answers only when the case
 * says, which is what lets a slow page, a replayed revision and a scope switch
 * be exercised rather than assumed.
 *
 * The store is the one the host will build: `createWorkspaceConversationListStore`
 * over `createWorkspaceConversationListTransport`, so the channel names and the
 * frame envelopes under test are the production ones. `Harness` is the wiring a
 * mount does -- `watch` on the scope, `dispose` on unmount, the store's callbacks
 * as the rail's -- kept here rather than in the component, because a component
 * that watched for itself would be a second place to decide the scope.
 *
 * The generation cases are the rule the rest rests on: without a generation and
 * a request token, a stale answer is indistinguishable from a fresh one, and the
 * cases that assert the drop are the ones that turn red when a guard is removed.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect, useSyncExternalStore, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import type { ConversationListRow } from "@haruyuki/protocol";

import { BRIDGE_CHANNEL_NAMES, CONVERSATION_HISTORY_CHANNEL } from "../../shared/bridge.js";
import {
  createWorkspaceConversationListStore,
  createWorkspaceConversationListTransport,
  type ConversationListRequest,
  type ConversationOpenTarget,
  type WorkspaceConversationListStore,
} from "../workspace-conversation-list-state.js";
import { WorkspaceConversationList } from "../workspace-conversation-list.js";

/** The scope the first generation follows. */
const AGENT = "agent-a";

/** A second scope, so a switch has somewhere to go. */
const OTHER = "agent-b";

/** The instance prefix the host gives the store. */
const INSTANCE = "workspace-listing";

/** The instance id generation `ordinal` owns, as the store derives it. */
function instanceOf(ordinal: number): string {
  return `${INSTANCE}-g${String(ordinal)}`;
}

/** One value a promise will later carry. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

/** @returns a promise and the function that settles it */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });

  return { promise, resolve };
}

/** The bridge surface the transport reads, recorded rather than spoken to. */
interface Wire {
  readonly listRequests: ConversationListRequest[];
  readonly historyRequests: Record<string, unknown>[];
  readonly frames: string[];
  readonly pages: Deferred<unknown>[];
  readonly history: Deferred<unknown>[];
  readonly invoke: (channel: string, payload?: unknown) => Promise<unknown>;
}

/** @returns a bridge that answers each channel the way the preload would */
function wire(): Wire {
  const listRequests: ConversationListRequest[] = [];
  const historyRequests: Record<string, unknown>[] = [];
  const frames: string[] = [];
  const pages: Deferred<unknown>[] = [];
  const history: Deferred<unknown>[] = [];

  const invoke = (channel: string, payload?: unknown): Promise<unknown> => {
    if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit) {
      frames.push(String(payload));

      return Promise.resolve(undefined);
    }

    if (channel === BRIDGE_CHANNEL_NAMES.conversationList) {
      listRequests.push(payload as ConversationListRequest);

      const answer = deferred<unknown>();

      pages.push(answer);

      return answer.promise;
    }

    if (channel === CONVERSATION_HISTORY_CHANNEL) {
      historyRequests.push(payload as Record<string, unknown>);

      const answer = deferred<unknown>();

      history.push(answer);

      return answer.promise;
    }

    return Promise.resolve({ ok: false, reason: "the test wired no answer for this channel" });
  };

  return { listRequests, historyRequests, frames, pages, history, invoke };
}

/** One successful listing page. */
function page(rows: readonly ConversationListRow[], next: string | null): unknown {
  return { ok: true, rows, next };
}

/** One listed row. */
function row(conversationId: string, title: string | null, agentId = AGENT): ConversationListRow {
  return { agentId, conversationId, title };
}

/** One pushed navigation row. */
function navRow(
  conversationId: string,
  badge: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    conversationId,
    title: conversationId,
    badge,
    badgeCapped: false,
    streaming: false,
    incomplete: false,
    pinned: false,
    lastActivityAt: null,
    problem: null,
    ...extra,
  };
}

/** One `session.view` frame carrying a navigation view. */
function viewFrame(
  instanceId: string,
  revision: number,
  rows: readonly unknown[],
  agentId = AGENT,
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId,
      selector: "view.nav",
      params: { agentId, pinned: [], hasMore: false },
      revision,
      epoch: 0,
      value: { rows, hasMore: false },
    },
  });
}

/** One history answer, as the history channel yields it. */
function historyPage(blocks: readonly unknown[], error: string | null = null): unknown {
  return { blocks, hasMore: false, cursor: blocks.length === 0 ? null : "m-1", error };
}

/** One message, so "the legacy conversation exists" is truthy. */
const BLOCK = { id: "m-1", role: "assistant", text: "hello" };

/** A parsed frame, as far as these cases read one. */
interface SessionFrame {
  readonly t: string;
  readonly body: {
    readonly instanceId: string;
    readonly selector: string;
    readonly params: Record<string, unknown>;
  };
}

/** @returns the subscribe/unsubscribe frames the store submitted, in order */
function sessionFrames(bridge: Wire): SessionFrame[] {
  return bridge.frames
    .map((text) => JSON.parse(text) as SessionFrame)
    .filter((frame) => frame.t === "session.subscribe" || frame.t === "session.unsubscribe");
}

/** @param items any list @returns its last entry */
function last<T>(items: readonly T[]): T {
  const item = items[items.length - 1];

  if (item === undefined) throw new Error("the test expected at least one entry");

  return item;
}

/** @returns the nth entry, which must exist for the case to mean anything */
function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];

  if (item === undefined) throw new Error(`the test expected entry ${String(index)}`);

  return item;
}

/** The wiring a mount does, over the component under test. */
function Harness({
  store,
  agentId,
}: {
  readonly store: WorkspaceConversationListStore;
  readonly agentId: string | null;
}): ReactElement {
  const reading = useSyncExternalStore(store.subscribe, store.get);
  const legacy = useSyncExternalStore(store.subscribe, store.getLegacy);

  useEffect(
    () => () => {
      store.dispose();
    },
    [store],
  );

  useEffect(() => {
    store.watch(agentId);
  }, [store, agentId]);

  return (
    <WorkspaceConversationList
      reading={reading}
      legacy={legacy}
      onOpen={store.open}
      onRetry={store.retry}
      onLoadMore={store.loadMore}
      onOpenLegacy={store.openLegacy}
      onRetryLegacy={store.retryLegacy}
    />
  );
}

/** What one mounted rail is driven through. */
interface Mounted {
  readonly store: WorkspaceConversationListStore;
  readonly open: ConversationOpenTarget[];
  readonly view: ReturnType<typeof render>;
}

/**
 * Mount the rail over a fresh store and fake bridge.
 *
 * @param bridge the bridge to answer through
 * @param agentId the scope to follow, or `null` for none
 * @param openMarker the open conversation the host reports
 * @returns the store, the opened targets and the render result
 */
function mount(
  bridge: Wire,
  agentId: string | null = AGENT,
  openMarker: () => string | null = () => null,
): Mounted {
  const open: ConversationOpenTarget[] = [];
  const store = createWorkspaceConversationListStore({
    transport: createWorkspaceConversationListTransport(bridge),
    instanceId: INSTANCE,
    openConversationId: openMarker,
    onOpen: (target) => {
      open.push(target);
    },
  });

  const view = render(<Harness store={store} agentId={agentId} />);

  return { store, open, view };
}

/** Settle one listing request with one answer. */
async function settlePage(bridge: Wire, index: number, value: unknown): Promise<void> {
  await act(async () => {
    nth(bridge.pages, index).resolve(value);
  });
}

/** Settle the newest listing request with one answer. */
async function answerPage(bridge: Wire, value: unknown): Promise<void> {
  await settlePage(bridge, bridge.pages.length - 1, value);
}

/** Settle one history request with one answer. */
async function settleHistory(bridge: Wire, index: number, value: unknown): Promise<void> {
  await act(async () => {
    nth(bridge.history, index).resolve(value);
  });
}

/** Settle the newest history request with one answer. */
async function answerHistory(bridge: Wire, value: unknown): Promise<void> {
  await settleHistory(bridge, bridge.history.length - 1, value);
}

/** Push one navigation view through the frame channel. */
function pushView(store: WorkspaceConversationListStore, frame: string): void {
  act(() => {
    store.receive(frame);
  });
}

/** @returns the rendered row buttons of the rail, in drawing order */
function rows(): HTMLElement[] {
  return within(screen.getByRole("list", { name: "Conversations" })).getAllByRole("button");
}

/** @returns each row's title, without its open marker or its badge */
function titles(): (string | null)[] {
  return rows().map(
    (button) => button.querySelector(".hz-workspace-conversation-list__title")?.textContent ?? null,
  );
}

describe("a successful listing page", () => {
  it("draws the page's rows in the page's order, through the real channel", async () => {
    const bridge = wire();
    mount(bridge);

    // The request the host makes, on the channel the main process registers.
    expect(bridge.listRequests).toHaveLength(1);
    expect(nth(bridge.listRequests, 0)).toEqual({ agentId: AGENT, after: null });

    // The rail starts as a skeleton, not as an empty list.
    expect(screen.getByText("Loading conversations")).toBeTruthy();

    await answerPage(
      bridge,
      page([row("c-3", "Third"), row("c-1", "First"), row("c-2", null)], null),
    );

    expect(rows()).toHaveLength(3);
    expect(titles()).toEqual(["Third", "First", "Untitled conversation"]);

    // The subscription is paid for only once a page landed, and it names the
    // scope and the page's own `hasMore`.
    const frames = sessionFrames(bridge);

    expect(frames).toHaveLength(1);
    expect(nth(frames, 0).t).toBe("session.subscribe");
    expect(nth(frames, 0).body).toEqual({
      instanceId: instanceOf(1),
      selector: "view.nav",
      params: { agentId: AGENT, pinned: [], hasMore: false },
    });
  });

  it("draws an empty answer as the empty state and offers no legacy entry by default", async () => {
    const bridge = wire();
    mount(bridge);

    await answerPage(bridge, page([], null));

    expect(screen.getByText("No conversations yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Legacy conversation" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Conversations" })).toBeNull();
  });
});

describe("the pushed navigation view", () => {
  it("supplies badges by id, and an id the page never listed adds no row", async () => {
    const bridge = wire();
    const { store } = mount(bridge);

    await answerPage(bridge, page([row("c-1", "First"), row("c-2", "Second")], null));

    pushView(
      store,
      viewFrame(instanceOf(1), 1, [navRow("c-1", 4), navRow("c-2", 0), navRow("ghost", 9)]),
    );

    expect(rows()).toHaveLength(2);
    expect(screen.getByText("4")).toBeTruthy();
    expect(screen.queryByText("9")).toBeNull();
    expect(within(nth(rows(), 1)).queryByText("0")).toBeNull();

    // Activity is the view's own field, drawn as the marker the copy names.
    pushView(store, viewFrame(instanceOf(1), 2, [navRow("c-2", 0, { streaming: true })]));

    expect(screen.getByLabelText("Active")).toBeTruthy();

    // The cap is drawn as the ceiling, not as a number the engine never sent.
    pushView(store, viewFrame(instanceOf(1), 3, [navRow("c-1", 140, { badgeCapped: true })]));

    expect(screen.getByText("99+")).toBeTruthy();
    expect(screen.getByLabelText("99+ unread")).toBeTruthy();
  });

  it("keeps a badge that arrived while the page was in flight and ignores a replayed revision", async () => {
    const bridge = wire();
    const { store } = mount(bridge);

    pushView(store, viewFrame(instanceOf(1), 5, [navRow("c-1", 3)]));
    await answerPage(bridge, page([row("c-1", "First")], null));

    expect(screen.getByText("3")).toBeTruthy();

    // Older than what was applied: a replay, not an update.
    pushView(store, viewFrame(instanceOf(1), 4, [navRow("c-1", 0)]));
    expect(screen.getByText("3")).toBeTruthy();

    pushView(store, viewFrame(instanceOf(1), 6, [navRow("c-1", 0)]));
    expect(screen.queryByText("3")).toBeNull();
  });

  it("ignores a frame from another generation's subscription", async () => {
    const bridge = wire();
    const { store } = mount(bridge);

    await answerPage(bridge, page([row("c-1", "First")], null));

    // The same conversation and the same agent, but the instance id belongs to
    // a subscription this generation never opened.
    pushView(store, viewFrame(instanceOf(2), 9, [navRow("c-1", 7)]));

    expect(screen.queryByText("7")).toBeNull();

    pushView(store, viewFrame(instanceOf(1), 9, [navRow("c-1", 7)]));

    expect(screen.getByText("7")).toBeTruthy();
  });
});

describe("a scope switch", () => {
  it("drops the old pages and the old pushes when the reader goes A, B, A", async () => {
    const bridge = wire();
    const { store, view } = mount(bridge, AGENT);

    await answerPage(bridge, page([row("a-old", "Old A")], null));

    expect(titles()).toEqual(["Old A"]);

    // A to B: the old subscription is released before the new one exists.
    view.rerender(<Harness store={store} agentId={OTHER} />);

    // Back to A: the agent is the one the rail started on, the generation is not.
    view.rerender(<Harness store={store} agentId={AGENT} />);

    const frames = sessionFrames(bridge);

    expect(frames.filter((frame) => frame.t === "session.unsubscribe")).toHaveLength(1);
    expect(nth(frames, 1).body.instanceId).toBe(instanceOf(1));

    // The B page lands late: it names a generation that no longer exists, so the
    // rail stays on the skeleton the new A page will fill -- not on B's rows and
    // not on the old A rows, which the switch already dropped.
    await settlePage(bridge, 1, page([row("b-1", "B one", OTHER)], null));

    expect(screen.queryByRole("list", { name: "Conversations" })).toBeNull();
    expect(screen.getByText("Loading conversations")).toBeTruthy();

    // The new A page replaces the old rows rather than appending to them.
    await settlePage(bridge, 2, page([row("a-new", "New A")], null));

    expect(titles()).toEqual(["New A"]);

    // A push aimed at the first generation's subscription cannot reach the third.
    pushView(store, viewFrame(instanceOf(1), 3, [navRow("a-new", 6)]));

    expect(screen.queryByText("6")).toBeNull();

    // A push on the third generation's own subscription can.
    pushView(store, viewFrame(instanceOf(3), 3, [navRow("a-new", 2)]));

    expect(screen.getByText("2")).toBeTruthy();

    // One subscribe per page that landed: the first A page and the new A page.
    expect(sessionFrames(bridge).filter((frame) => frame.t === "session.subscribe")).toHaveLength(
      2,
    );
  });
});

describe("paging", () => {
  it("appends the second page after the first and stops at the end of the list", async () => {
    const bridge = wire();
    mount(bridge);

    await answerPage(bridge, page([row("c-1", "First")], "cur-2"));

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    expect(nth(bridge.listRequests, 1)).toEqual({ agentId: AGENT, after: "cur-2" });
    expect(screen.getByRole("button", { name: "Load more" })).toHaveProperty("disabled", true);

    await answerPage(bridge, page([row("c-2", "Second")], null));

    expect(titles()).toEqual(["First", "Second"]);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("does not duplicate a repeated page, and does not page forever on an unchanged cursor", async () => {
    const bridge = wire();
    mount(bridge);

    await answerPage(bridge, page([row("c-1", "First")], "cur-2"));

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    // The engine hands the same row and the same cursor back: nothing new, and
    // an unchanged cursor is the end rather than a reason to ask again.
    await answerPage(bridge, page([row("c-1", "First")], "cur-2"));

    expect(rows()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("drops a page that was overtaken by a refresh", async () => {
    const bridge = wire();
    const { store } = mount(bridge);

    await answerPage(bridge, page([row("c-1", "First")], "cur-2"));

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    act(() => {
      store.refresh();
    });

    // The page-two answer is settled after the refresh replaced its token.
    await settlePage(bridge, 1, page([row("c-2", "Second")], null));

    expect(screen.queryByRole("list", { name: "Conversations" })).toBeNull();
    expect(screen.getByText("Loading conversations")).toBeTruthy();

    await settlePage(bridge, 2, page([row("c-3", "Third")], null));

    expect(titles()).toEqual(["Third"]);
  });
});

describe("refresh and retry", () => {
  it("keeps a badge across a refresh that returns the same conversation", async () => {
    const bridge = wire();
    const { store } = mount(bridge);

    await answerPage(bridge, page([row("c-1", "First")], null));
    pushView(store, viewFrame(instanceOf(1), 2, [navRow("c-1", 5)]));

    act(() => {
      store.refresh();
    });

    expect(screen.getByText("Loading conversations")).toBeTruthy();

    await answerPage(bridge, page([row("c-1", "First, renamed")], null));

    expect(titles()).toEqual(["First, renamed"]);
    // The badge came from a pushed revision newer than the page; the page
    // carries no count and must not roll the badge back to zero.
    expect(screen.getByText("5")).toBeTruthy();
  });

  it("draws the refusal's own sentence and retries in the same generation", async () => {
    const bridge = wire();
    mount(bridge);

    await answerPage(bridge, { ok: false, reason: "the engine refused the listing" });

    expect(screen.getByRole("alert").textContent).toContain("the engine refused the listing");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(nth(bridge.listRequests, 1)).toEqual({ agentId: AGENT, after: null });
    // A retry is a new request within the generation, not a new generation: no
    // subscription is released and no subscribe frame is re-sent yet.
    expect(sessionFrames(bridge)).toHaveLength(0);

    await answerPage(bridge, page([row("c-1", "First")], null));

    expect(titles()).toEqual(["First"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(sessionFrames(bridge)).toHaveLength(1);
  });
});

describe("unmounting", () => {
  it("ignores a page that arrives after the rail is gone", async () => {
    const bridge = wire();
    const { store, view } = mount(bridge);

    view.unmount();

    await settlePage(bridge, 0, page([row("c-1", "First")], null));

    expect(store.get()).toEqual({ status: "idle" });
    expect(bridge.frames).toHaveLength(0);
  });

  it("releases the subscription on unmount and ignores a late push", async () => {
    const bridge = wire();
    const { store, view } = mount(bridge);

    await answerPage(bridge, page([row("c-1", "First")], null));

    view.unmount();

    const frames = sessionFrames(bridge);

    expect(nth(frames, 1).t).toBe("session.unsubscribe");
    expect(nth(frames, 1).body.instanceId).toBe(instanceOf(1));

    store.receive(viewFrame(instanceOf(1), 3, [navRow("c-1", 5)]));

    expect(store.get()).toEqual({ status: "idle" });
  });
});

describe("the legacy conversation", () => {
  it("reads the omitted default conversation and opens it through the same callback", async () => {
    const bridge = wire();
    const { open } = mount(bridge);

    expect(nth(bridge.historyRequests, 0)).toEqual({
      agentId: AGENT,
      conversationId: "default",
      limit: 1,
    });

    await answerPage(bridge, page([], null));
    await answerHistory(bridge, historyPage([BLOCK]));

    // The legacy row is available, so the sidebar has a conversation to open.
    expect(screen.queryByText("No conversations yet.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Legacy conversation" }));

    expect(open).toContainEqual({ agentId: AGENT, conversationId: "default" });
  });

  it("keeps a retry entry when the history read is refused", async () => {
    const bridge = wire();
    mount(bridge);

    await answerPage(bridge, page([], null));
    await answerHistory(bridge, historyPage([], "the engine refused the history"));

    expect(screen.getByRole("alert").textContent).toContain("the engine refused the history");

    fireEvent.click(screen.getByRole("button", { name: "Check the legacy conversation again" }));

    expect(nth(bridge.historyRequests, 1)).toEqual({
      agentId: AGENT,
      conversationId: "default",
      limit: 1,
    });

    await answerHistory(bridge, historyPage([BLOCK]));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Legacy conversation" })).toBeTruthy();
  });

  it("drops a legacy answer overtaken by a retry", async () => {
    const bridge = wire();
    const { store } = mount(bridge);

    await answerPage(bridge, page([], null));

    // Ask again while the first probe is still in flight: the first answer is
    // no longer the one this generation is waiting for.
    act(() => {
      store.retryLegacy();
    });

    expect(bridge.historyRequests).toHaveLength(2);

    await settleHistory(bridge, 0, historyPage([], "the first probe was refused"));

    // The superseded probe must not end the retry's reading, neither as a
    // refusal drawn as an alert nor as an entry.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Legacy conversation" })).toBeNull();

    await settleHistory(bridge, 1, historyPage([BLOCK]));

    expect(screen.getByRole("button", { name: "Legacy conversation" })).toBeTruthy();
  });

  it("does not carry a receipt across a scope switch, and is not disturbed by list traffic", async () => {
    const bridge = wire();
    const { store, view } = mount(bridge, AGENT);

    view.rerender(<Harness store={store} agentId={OTHER} />);

    // A's history answer was asked for under a generation that no longer exists.
    await settleHistory(bridge, 0, historyPage([BLOCK]));

    await answerPage(bridge, page([row("b-1", "B one", OTHER)], null));

    expect(screen.queryByRole("button", { name: "Legacy conversation" })).toBeNull();

    // A list refresh in the new generation must not invalidate the legacy read
    // that is still in flight.
    act(() => {
      store.refresh();
    });

    await settleHistory(bridge, 1, historyPage([BLOCK]));

    expect(screen.getByRole("button", { name: "Legacy conversation" })).toBeTruthy();
  });
});

describe("the copy a host injects", () => {
  it("draws the host's sentences in place of the defaults", () => {
    render(
      <WorkspaceConversationList
        reading={{
          status: "ready",
          rows: [
            {
              agentId: AGENT,
              conversationId: "c-1",
              title: null,
              badge: 2,
              badgeCapped: false,
              streaming: false,
              open: false,
            },
          ],
          hasMore: false,
          loadingMore: false,
        }}
        copy={{ untitled: "No title yet", badge: "waiting" }}
      />,
    );

    expect(screen.getByText("No title yet")).toBeTruthy();
    expect(screen.getByLabelText("2 waiting")).toBeTruthy();
    expect(screen.queryByText("Untitled conversation")).toBeNull();
  });
});

describe("the open marker", () => {
  it("marks the open row and follows the host when the selection moves", async () => {
    const bridge = wire();
    let openId: string | null = "c-2";

    const { store } = mount(bridge, AGENT, () => openId);

    await answerPage(bridge, page([row("c-1", "First"), row("c-2", "Second")], null));

    expect(nth(rows(), 1).getAttribute("aria-current")).toBe("true");
    expect(nth(rows(), 1).textContent).toContain("Open");
    expect(nth(rows(), 0).getAttribute("aria-current")).toBeNull();

    openId = "c-1";
    act(() => {
      store.syncOpenMarker();
    });

    expect(nth(rows(), 0).getAttribute("aria-current")).toBe("true");
    expect(nth(rows(), 1).getAttribute("aria-current")).toBeNull();
  });

  it("reaches every row and every action by keyboard", async () => {
    const bridge = wire();
    mount(bridge);

    await answerPage(bridge, page([row("c-1", "First")], "cur-2"));

    for (const button of screen.getAllByRole("button")) {
      expect(button.tagName).toBe("BUTTON");
      expect(button.getAttribute("type")).toBe("button");
      expect(button.getAttribute("tabindex")).toBeNull();
      expect(button).toHaveProperty("disabled", false);
    }
  });

  it("opens the delete context menu on right-click and invokes onDelete", async () => {
    const deleted: Array<{ agentId: string; conversationId: string; title: string | null }> = [];

    render(
      <WorkspaceConversationList
        reading={{
          status: "ready",
          rows: [
            {
              agentId: AGENT,
              conversationId: "c-1",
              title: "First",
              open: false,
              streaming: false,
              badge: 0,
              badgeCapped: false,
            },
          ],
          hasMore: false,
          loadingMore: false,
        }}
        onDelete={(target) => {
          deleted.push(target);
        }}
        copy={{ deleteAction: "Remove chat" }}
      />,
    );

    const rowButton = screen.getByRole("button", { name: "First" });
    fireEvent.contextMenu(rowButton, { clientX: 40, clientY: 60 });

    const menuItem = screen.getByRole("menuitem", { name: "Remove chat" });
    fireEvent.click(menuItem);

    expect(deleted).toEqual([{ agentId: AGENT, conversationId: "c-1", title: "First" }]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes the context menu on Escape or outside pointerdown", () => {
    render(
      <WorkspaceConversationList
        reading={{
          status: "ready",
          rows: [
            {
              agentId: AGENT,
              conversationId: "c-1",
              title: "First",
              open: false,
              streaming: false,
              badge: 0,
              badgeCapped: false,
            },
          ],
          hasMore: false,
          loadingMore: false,
        }}
        onDelete={() => undefined}
      />,
    );

    const rowButton = screen.getByRole("button", { name: "First" });
    fireEvent.contextMenu(rowButton, { clientX: 20, clientY: 20 });
    expect(screen.getByRole("menu")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.contextMenu(rowButton, { clientX: 20, clientY: 20 });
    expect(screen.getByRole("menu")).toBeTruthy();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
