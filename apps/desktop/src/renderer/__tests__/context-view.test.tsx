// @vitest-environment jsdom
/**
 * The desktop shell's half of the context-pressure chain.
 *
 * What is checked here is the path a reader actually uses: the frame mounts the
 * registered context page, the desktop's page scope gives it a reading, and a
 * pushed `session.view` frame carrying `view.context` reaches the page as the
 * figures it draws. The frame is delivered the way the bridge delivers one -- as
 * the payload text off the control channel -- so the narrowing, the revision
 * guard and the per-conversation scope are exercised rather than assumed.
 *
 * The bridge is a fake: what is under test is the store and the frame it sends,
 * not Electron. The page is mounted through the shared `PageHost`, because the
 * seam being proved is the one `DesktopPageScope` assembles around it.
 *
 * The usage channel answers `usage-unavailable` by default, which the page now
 * states as "the engine did not answer this read" instead of drawing a zero. The
 * cases that need a figure set the channel's answer explicitly.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_UNAVAILABLE } from "@haruyuki/protocol";
import {
  createBadgeStore,
  createDockPageRegistry,
  en,
  FrameHostProvider,
  LocaleProvider,
  PageHost,
  registerSamplePages,
  type DockPlacement,
  type FrameHost,
  type PagePanelParams,
  type PageRegistry,
} from "@haruyuki/ui";

/** The bridge the entry point would install, recorded instead of spoken to. */
const wire = vi.hoisted(() => {
  const frames: string[] = [];
  /** What the usage state channel answers; `undefined` is a refusal. */
  const usage: { current: unknown } = { current: undefined };
  /** The usage channel's push listeners, so a case can deliver one. */
  const listeners = new Set<(payload: unknown) => void>();

  /** The bridge's ordinary answer, replaced by a case that needs to defer one. */
  function defaultInvoke(channel: string, payload?: unknown): Promise<unknown> {
    if (typeof payload === "string") frames.push(payload);

    if (channel === "bridge:control.usage.state") {
      return Promise.resolve(usage.current ?? { ok: false, code: "usage-unavailable" });
    }

    return Promise.resolve({ ok: true });
  }

  const invoke = vi.fn(defaultInvoke);

  const on = vi.fn((channel: string, listener: (payload: unknown) => void) => {
    if (channel === "bridge:control.usage.state") {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    }

    return () => undefined;
  });

  return { frames, invoke, usage, listeners, defaultInvoke, on };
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

import { DesktopPageScope } from "../boundaries.js";
import { desktopContextPage } from "../context-page-host.js";
import {
  createContextViewStore,
  isContextAnswerOf,
  readContextView,
  type ContextViewStore,
} from "../context-view.js";
import { frameRegistry } from "../frame-registry.js";
import { deliverConversationFrame, publishLayout, publishRuntimeConversation } from "../stores.js";
import { LAYOUT_DOC_VERSION, type LayoutDoc } from "@haruyuki/protocol";

import { WORKSPACE_DEFAULT_LAYOUT } from "../../shared/workspace-default-layout.js";

/** The instance id the boundary derives its subscription from. */
const TAB = "context-1";
const INSTANCE = `${TAB}:context`;

/** One `session.view` frame, as the main process delivers it. */
function viewFrame(
  value: unknown,
  revision: number,
  conversationId = "conv-1",
  code?: string,
  epoch = 0,
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: INSTANCE,
      selector: "view.context",
      params: { conversationId },
      revision,
      epoch,
      ...(code === undefined ? {} : { code }),
      value,
    },
  });
}

/** The one context view the ready state draws. */
const VIEW = {
  tokens: 120,
  limit: 400,
  source: "agent-config",
  // Deliberately not the ratio of the two figures above: the page computes the
  // share itself, so a store that echoed this value proves it computed nothing.
  percentage: 7,
  parts: { system: 40, tools: 10, messages: 60 },
  estimated: false,
};

/** The frames the store submitted, in order. */
function requests(): Record<string, unknown>[] {
  return wire.frames
    .map((frame) => JSON.parse(frame) as Record<string, unknown>)
    .filter((frame) => frame["t"] === "session.subscribe" || frame["t"] === "session.unsubscribe");
}

/** @returns the request body of the nth session frame */
function requestBody(index: number): Record<string, unknown> {
  return requests()[index]?.["body"] as Record<string, unknown>;
}

/** A store over the fake bridge. */
function storeOf(): ContextViewStore {
  return createContextViewStore({
    bridge: { invoke: wire.invoke },
    instanceId: INSTANCE,
  });
}

/** The dock the desktop builds: the shared samples, placed and registered. */
function sampleRegistry(): PageRegistry<DockPlacement> {
  const registry = createDockPageRegistry();

  registerSamplePages(registry);
  registry.register(desktopContextPage);

  return registry;
}

/** The dockview panel props `PageHost` reads, as a plain object. */
type PanelProps = Parameters<typeof PageHost>[0];

/** @returns fake panel props for one instance of the context page */
function panelProps(): PanelProps {
  return {
    api: {
      id: TAB,
      isVisible: true,
      isActive: true,
      setTitle: vi.fn(),
      close: vi.fn(),
      setActive: vi.fn(),
    },
    params: { pageId: "context" } satisfies PagePanelParams,
  } as unknown as PanelProps;
}

/** The frame host the desktop builds, with the context page registered. */
function hostOf(): FrameHost {
  return {
    registry: sampleRegistry(),
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

/** Mount the registered context page through the desktop's page scope. */
function mountPage(
  params: Readonly<Record<string, unknown>> = {},
  host: FrameHost = hostOf(),
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={host}>
        <DesktopPageScope pageId="context" instanceId={TAB} params={params}>
          <PageHost {...panelProps()} />
        </DesktopPageScope>
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

/**
 * A window with this conversation open in its main panel.
 *
 * The layout is where a restored window keeps the conversation it shows; the
 * runtime pair is published separately, by the status channel, and is not part of
 * a saved document.
 *
 * @param agentId the conversation's owner
 * @param conversationId the conversation the tab shows
 * @returns the document the layout channel would deliver
 */
function conversationLayout(agentId: string, conversationId: string): LayoutDoc {
  return {
    version: LAYOUT_DOC_VERSION,
    activePanelId: "main",
    root: {
      type: "panel",
      id: "main",
      tabs: [
        {
          tabId: "conversation-1",
          pageId: "conversation",
          props: { agentId, conversationId },
        },
      ],
      activeTabId: "conversation-1",
    },
  };
}

beforeEach(() => {
  wire.frames.length = 0;
  wire.invoke.mockReset();
  wire.invoke.mockImplementation(wire.defaultInvoke);
  wire.usage.current = undefined;
  wire.listeners.clear();
  publishRuntimeConversation(null);
  // The layout is a second window statement now, so a case that publishes one must
  // not leave it for the next: the first paint's document is the empty main panel.
  publishLayout(WORKSPACE_DEFAULT_LAYOUT, 1);
});

/**
 * Deliver one state on the usage channel.
 *
 * @param state the state the main process would push
 */
function pushUsage(state: unknown): void {
  for (const listener of wire.listeners) listener(state);
}

/** One measured usage state for one agent. */
function usageState(agentId: string, tokens: number): unknown {
  return {
    status: "read",
    agentId,
    reading: {
      totals: {
        prompt: tokens,
        cachedInput: 0,
        cacheWrite: 0,
        completion: 0,
        reasoning: 0,
      },
      runs: [],
      buckets: [],
    },
    readAt: 1,
  };
}

describe("the context view store", () => {
  it("subscribes with the conversation the window shows and keeps the raw figures", () => {
    const store = storeOf();

    store.watch("conv-1");

    const body = requestBody(0);

    expect(body["selector"]).toBe("view.context");
    expect(body["params"]).toEqual({ conversationId: "conv-1" });

    act(() => {
      store.receive(viewFrame(VIEW, 1));
    });

    const reading = store.get();

    expect(reading.status).toBe("ready");
    if (reading.status !== "ready") return;

    // The store hands over what the core published: the denominator, the
    // numerator, and the view's own percentage untouched. The page is the one
    // that divides.
    expect(reading.view).toMatchObject({
      tokens: 120,
      limit: 400,
      source: "agent-config",
      percentage: 7,
    });
  });

  it("drops an answer about a conversation the tab has left", () => {
    const store = storeOf();

    store.watch("conv-1");
    store.watch("conv-2");

    expect(store.get()).toEqual({ status: "loading" });

    act(() => {
      // The previous conversation's answer, arriving after the switch.
      store.receive(viewFrame(VIEW, 2, "conv-1"));
    });

    expect(store.get()).toEqual({ status: "loading" });

    act(() => {
      store.receive(viewFrame({ ...VIEW, tokens: 5 }, 1, "conv-2"));
    });

    const reading = store.get();

    expect(reading.status).toBe("ready");
    if (reading.status !== "ready") return;

    expect(reading.view.tokens).toBe(5);
    // Two subscriptions and the unsubscribe between them: the tab released the
    // conversation it left instead of leaving the core pushing at it.
    expect(requests().map((frame) => frame["t"])).toEqual([
      "session.subscribe",
      "session.unsubscribe",
      "session.subscribe",
    ]);
  });

  it("drops a reading from a connection the window has left", () => {
    const store = storeOf();

    store.watch("conv-1");

    act(() => {
      store.receive(viewFrame({ ...VIEW, tokens: 5 }, 3, "conv-1", undefined, 1));
    });

    const first = store.get();

    expect(first.status).toBe("ready");
    if (first.status !== "ready") return;

    expect(first.view.tokens).toBe(5);

    // A late answer from the link that was replaced. Its revision is higher, so
    // a revision-only guard would let it overwrite the current connection's
    // reading with a number read over a dead socket.
    act(() => {
      store.receive(viewFrame({ ...VIEW, tokens: 99 }, 40, "conv-1", undefined, 0));
    });

    const second = store.get();

    expect(second.status).toBe("ready");
    if (second.status !== "ready") return;

    expect(second.view.tokens).toBe(5);
  });

  it("accepts the first answer of a newer connection, whose revision starts lower", () => {
    const store = storeOf();

    store.watch("conv-1");

    act(() => {
      store.receive(viewFrame({ ...VIEW, tokens: 5 }, 40, "conv-1", undefined, 1));
    });
    act(() => {
      store.receive(viewFrame({ ...VIEW, tokens: 7 }, 1, "conv-1", undefined, 2));
    });

    const reading = store.get();

    expect(reading.status).toBe("ready");
    if (reading.status !== "ready") return;

    // The two connections number their snapshots independently; the newer
    // generation's first answer is authoritative even at a lower revision.
    expect(reading.view.tokens).toBe(7);
  });

  it("reads the engine's empty answer as empty, not as an error", () => {
    const store = storeOf();

    store.watch("conv-1");

    act(() => {
      store.receive(viewFrame(null, 1));
    });

    expect(store.get()).toEqual({ status: "empty" });
  });

  it("separates a failed selector run from a conversation that reported nothing", () => {
    const store = storeOf();

    store.watch("conv-1");

    act(() => {
      store.receive(viewFrame(null, 1, "conv-1", SESSION_UNAVAILABLE));
    });

    expect(store.get()).toEqual({ status: "unavailable" });

    act(() => {
      store.receive(viewFrame(null, 2, "conv-1", "SESSION_BAD_PARAMS"));
    });

    expect(store.get()).toEqual({ status: "error", detail: "SESSION_BAD_PARAMS" });
  });

  it("refuses a pushed value it cannot read instead of drawing zeroes", () => {
    const store = storeOf();

    store.watch("conv-1");

    act(() => {
      store.receive(viewFrame({ tokens: "120", limit: 400 }, 1));
    });

    expect(store.get()).toEqual({ status: "unavailable" });
    expect(readContextView({ tokens: 120, limit: 400 })).toBeNull();
  });

  it("drops a report's unusable ceiling rather than dividing by it", () => {
    const view = readContextView({ ...VIEW, limit: 0 });

    expect(view?.tokens).toBe(120);
    expect(view?.limit).toBeNull();
  });

  it("keeps a two-part estimate partial instead of zeroing the third", () => {
    const view = readContextView({ ...VIEW, parts: { system: 40, messages: 60 } });

    expect(view?.parts).toEqual({ system: 40, messages: 60 });
  });

  it("treats an answer with no readable scope as its own if the value checks out", () => {
    expect(isContextAnswerOf(undefined, "conv-1")).toBe(true);
    expect(isContextAnswerOf({}, "conv-1")).toBe(true);
    expect(isContextAnswerOf({ conversationId: "conv-1" }, "conv-1")).toBe(true);
    expect(isContextAnswerOf({ conversationId: "conv-2" }, "conv-1")).toBe(false);
  });

  it("reports unavailable, and sends nothing, when the preload never loaded", () => {
    const store = createContextViewStore({ bridge: null, instanceId: INSTANCE });

    expect(store.get()).toEqual({ status: "unavailable" });

    store.watch("conv-1");

    expect(store.get()).toEqual({ status: "unavailable" });
    expect(wire.frames).toHaveLength(0);
  });
});

describe("the desktop context page", () => {
  it("is registered where the tray and the page picker look for it", () => {
    expect(frameRegistry.get("context")?.id).toBe("context");
  });

  it("follows the window's conversation and draws the figures it is pushed", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    mountPage();

    await waitFor(() => expect(requests()).toHaveLength(1));
    expect(requestBody(0)["params"]).toEqual({ conversationId: "conv-1" });

    // Before the first answer the page draws its skeleton, not a zeroed strip.
    expect(screen.getAllByTestId("context-loading")).toHaveLength(1);

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1));
    });

    await waitFor(() => expect(screen.getAllByTestId("context-share")).toHaveLength(1));

    expect(screen.getByTestId("context-usage-bar").getAttribute("data-known")).toBe("true");
    expect(screen.getAllByText("30%").length).toBeGreaterThan(0);

    // The three component rows are the report's own three figures.
    expect(screen.getAllByTestId("context-parts")).toHaveLength(1);
    expect(screen.getByText("System (including memory)")).toBeTruthy();

    // This test leaves the usage channel answering "no capability", so the
    // section states that the engine did not answer this read instead of drawing
    // zeroes. The compaction entry is a capability this shell has: it opens the
    // conversation page with the request in that page's params.
    await waitFor(() => expect(screen.getByTestId("context-usage-error")).toBeTruthy());
    expect(screen.getByText(en["page.context.usage.heading"])).toBeTruthy();
    expect(
      screen.getByText(
        "The engine did not answer this usage read: this build has no usage capability.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(en["page.context.compaction.heading"])).toBeTruthy();
  });

  it("opens the conversation page with the request that shows its compaction panel", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    const host = hostOf();

    mountPage({}, host);

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1));
    });

    await waitFor(() =>
      expect(screen.getByText(en["page.context.compaction.heading"])).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole("button", { name: en["page.context.compaction.open"] }));

    // The frame's own open action, with the pair this page shows and the request
    // the conversation page consumes. `followsWindow` keeps the existing
    // window-following conversation tab the instance this request names.
    expect(host.openPage).toHaveBeenCalledTimes(1);
    expect(host.openPage).toHaveBeenCalledWith("conversation", {
      conversationId: "conv-1",
      agentId: "agent-a",
      followsWindow: true,
      compaction: "preview",
    });
  });

  it("offers no compaction entry when this tab pins a conversation with no named owner", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    mountPage({ conversationId: "conv-2" });

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1, "conv-2"));
    });

    await waitFor(() => expect(screen.getAllByTestId("context-share")).toHaveLength(1));

    // A conversation page for `conv-2` needs its owner, and this tab's params
    // name only the id; asking would leave the opened page on the window's pair.
    expect(screen.queryByText(en["page.context.compaction.heading"])).toBeNull();
  });

  it("opens the pinned conversation's page when the owner is named beside it", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    const host = hostOf();

    mountPage({ conversationId: "conv-2", agentId: "agent-b" }, host);

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1, "conv-2"));
    });

    await waitFor(() =>
      expect(screen.getByText(en["page.context.compaction.heading"])).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole("button", { name: en["page.context.compaction.open"] }));

    // The pair the tab shows, marked as the opener's own so the opened page keeps
    // reading that conversation instead of falling back to the window's.
    expect(host.openPage).toHaveBeenCalledWith("conversation", {
      conversationId: "conv-2",
      agentId: "agent-b",
      followsWindow: false,
      compaction: "preview",
    });
  });

  it("draws the agent's cumulative usage from the state channel", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    wire.usage.current = {
      ok: true,
      state: {
        status: "read",
        agentId: "agent-a",
        reading: {
          totals: {
            prompt: 10,
            cachedInput: 2,
            cacheWrite: 3,
            completion: 4,
            reasoning: 90,
          },
          runs: [],
          buckets: [],
        },
        readAt: 1,
      },
    };

    mountPage();

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1));
    });

    await waitFor(() => expect(screen.getByText(en["page.context.usage.heading"])).toBeTruthy());
    // 10 + 2 + 3 + 4. The 90 reasoning tokens are already inside completion and
    // must not move the total.
    expect(screen.getAllByText("19 tokens").length).toBeGreaterThan(0);
    expect(screen.queryByText("109 tokens")).toBeNull();
  });

  it("draws no figure before the usage read answers", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    wire.usage.current = {
      ok: true,
      state: { status: "never-read", agentId: "agent-a" },
    };

    mountPage();

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1));
    });

    await waitFor(() => expect(screen.getByTestId("context-usage-empty")).toBeTruthy());
    expect(screen.queryByText("0 tokens")).toBeNull();
  });

  it("draws a failed usage read as the engine's sentence, not as zero", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    wire.usage.current = {
      ok: true,
      state: {
        status: "failed",
        agentId: "agent-a",
        failure: { code: "REJECTED", message: "the engine refused the read" },
        attemptedAt: 2,
      },
    };

    mountPage();

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1));
    });

    await waitFor(() => expect(screen.getByTestId("context-usage-error")).toBeTruthy());
    expect(screen.getByText("the engine refused the read")).toBeTruthy();
    expect(screen.queryByText("0 tokens")).toBeNull();

    // The retry beside the failure is the usage read's retry, not only the
    // context view's: a button there that refreshed something else would look
    // like an action and do nothing for the sentence above it.
    const refreshes = wire.invoke.mock.calls.filter(
      ([channel]) => channel === "bridge:control.usage.refresh",
    ).length;

    fireEvent.click(screen.getByText("Try again"));

    await waitFor(() =>
      expect(
        wire.invoke.mock.calls.filter(([channel]) => channel === "bridge:control.usage.refresh")
          .length,
      ).toBe(refreshes + 1),
    );
  });

  it("keeps a late answer from the previous connection off the page", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    mountPage();

    await waitFor(() => expect(requests()).toHaveLength(1));

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1, "conv-1", undefined, 1));
    });

    await waitFor(() => expect(screen.getAllByText("30%").length).toBeGreaterThan(0));

    // The link was replaced and the new connection's first answer arrived with
    // its own numbering: 400 of 400 is the whole ceiling.
    act(() => {
      deliverConversationFrame(viewFrame({ ...VIEW, tokens: 400 }, 2, "conv-1", undefined, 2));
    });

    await waitFor(() => expect(screen.getAllByText("100%").length).toBeGreaterThan(0));

    // The previous connection's answer was still in flight. It carries a far
    // higher revision, and it belongs to a link nobody is reading any more.
    act(() => {
      deliverConversationFrame(viewFrame({ ...VIEW, tokens: 120 }, 50, "conv-1", undefined, 1));
    });

    expect(screen.getAllByText("100%").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("30%")).toHaveLength(0);
  });

  it("moves to the new conversation, and the previous one's late answer is ignored", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    mountPage();

    await waitFor(() => expect(requests()).toHaveLength(1));

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1));
    });

    await waitFor(() => expect(screen.getByTestId("context-usage-bar")).toBeTruthy());
    expect(screen.getAllByText("120 tokens").length).toBeGreaterThan(0);

    // The window binds another conversation: the tab follows it.
    act(() => {
      publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-2" });
    });

    await waitFor(() => expect(requests()).toHaveLength(3));

    const switched = requestBody(2);

    expect(switched["params"]).toEqual({ conversationId: "conv-2" });
    // The skeleton again, because the two conversations' figures are not each
    // other's and the previous reading must not stand while the new one is asked.
    await waitFor(() => expect(screen.getAllByTestId("context-loading")).toHaveLength(1));

    act(() => {
      deliverConversationFrame(viewFrame({ ...VIEW, tokens: 30 }, 9, "conv-1"));
    });

    // Still the skeleton: the answer named the conversation the tab left.
    expect(screen.getAllByTestId("context-loading")).toHaveLength(1);

    act(() => {
      deliverConversationFrame(viewFrame({ ...VIEW, tokens: 30 }, 1, "conv-2"));
    });

    await waitFor(() => expect(screen.getAllByTestId("context-share")).toHaveLength(1));
    expect(screen.getAllByText("30 tokens").length).toBeGreaterThan(0);
  });

  it("moves the usage section to the new agent and drops the previous agent's late answer", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    const pending: { readonly agentId: string; readonly resolve: (value: unknown) => void }[] = [];

    wire.invoke.mockImplementation((channel: string, payload?: unknown) => {
      if (typeof payload === "string") wire.frames.push(payload);

      if (channel !== "bridge:control.usage.state") return Promise.resolve({ ok: true });

      const agentId = String((payload as { readonly agentId?: unknown }).agentId ?? "");

      return new Promise((resolve) => pending.push({ agentId, resolve }));
    });

    mountPage();

    await waitFor(() => expect(pending.map((ask) => ask.agentId)).toEqual(["agent-a"]));

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1, "conv-1"));
    });

    await waitFor(() => expect(screen.getAllByTestId("context-share")).toHaveLength(1));

    // The window moves to another agent's conversation. The aggregate is per
    // agent, so the store lets go of the old one before asking for the new.
    act(() => {
      publishRuntimeConversation({ agentId: "agent-b", conversationId: "conv-2" });
    });

    await waitFor(() => expect(pending.map((ask) => ask.agentId)).toEqual(["agent-a", "agent-b"]));

    // The previous agent's read answers late. It is a real reading for a real
    // agent, and it is no longer this page's answer.
    act(() => {
      pending[0]?.resolve({ ok: true, state: usageState("agent-a", 999) });
    });

    await waitFor(() => expect(screen.queryByText("999 tokens")).toBeNull());

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1, "conv-2"));
    });

    await waitFor(() => expect(screen.getAllByTestId("context-share")).toHaveLength(1));

    act(() => {
      pending[1]?.resolve({ ok: true, state: usageState("agent-b", 7) });
    });

    await waitFor(() => expect(screen.getAllByText("7 tokens").length).toBeGreaterThan(0));
    expect(screen.queryByText("999 tokens")).toBeNull();
  });

  it("draws the conversation-less arm, with no numbers, when no conversation is bound", async () => {
    // A tab the tray opened with no conversation the window can vouch for. It has
    // nothing to report about a conversation, so it says that rather than claiming
    // one reported nothing, and it still draws no invented figure: there is no
    // pressure reading, no ceiling and no usage section without an agent to
    // attribute one to.
    mountPage();

    await waitFor(() => expect(screen.getAllByTestId("context-empty")).toHaveLength(1));

    // The page's own sentence for this arm, spelled out rather than looked up:
    // this key is newer than the packages/ui copy the apps resolve through a
    // junction in a linked worktree, and the assertion is about what is drawn.
    expect(screen.getByText("No conversation selected")).toBeTruthy();
    expect(screen.queryAllByTestId("context-usage-bar")).toHaveLength(0);
    expect(screen.queryAllByTestId("context-unavailable")).toHaveLength(0);
    // Nothing was asked of an engine for a target that names no conversation.
    expect(requests()).toHaveLength(0);
  });

  it("still draws the unavailable state when a named conversation cannot be read at all", async () => {
    // The arm the case above used to cover, reached the way it is now reached: a
    // tab that does name a conversation, and a read the engine answers with
    // `session-unavailable`. That is a surface which cannot read this, not a
    // conversation that reported nothing, and the two must not merge.
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    mountPage();

    await waitFor(() => expect(requests()).toHaveLength(1));

    act(() => {
      deliverConversationFrame(viewFrame(null, 1, "conv-1", SESSION_UNAVAILABLE));
    });

    await waitFor(() => expect(screen.getAllByTestId("context-unavailable")).toHaveLength(1));

    expect(screen.queryByTestId("context-empty")).toBeNull();
    expect(screen.queryAllByTestId("context-usage-bar")).toHaveLength(0);
  });
});

describe("the tray entry, from a window that shows a conversation", () => {
  it("names the conversation the window has open instead of drawing cost alone", async () => {
    // The tray entry carries no params at all -- it names the page and nothing
    // else -- so the only thing that can tell this page which conversation to
    // report on is the window. A window restored with a conversation tab open
    // has that conversation in its layout, whether or not the status channel has
    // published it as the runtime pair yet.
    publishLayout(conversationLayout("agent-a", "conv-1"), 1);

    mountPage();

    await waitFor(() => expect(requests()).toHaveLength(1));
    expect(requestBody(0)["params"]).toEqual({ conversationId: "conv-1" });

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1));
    });

    await waitFor(() => expect(screen.getAllByTestId("context-share")).toHaveLength(1));

    // The arm it must NOT draw: with a conversation plainly open, the page must
    // not tell the reader they selected none.
    expect(screen.queryByText("No conversation selected")).toBeNull();
  });
});

describe("the tray entry, when the window's own pair is known", () => {
  it("still refuses to attribute a pinned conversation of another agent", async () => {
    // The layout's other conversation is agent-b's; the tab this case opens pins
    // agent-a's. Nothing here may hand agent-b's reading, or the window's cost, to
    // a tab that named a conversation of agent-a: the pinned half wins and the
    // window is not consulted for the rest.
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });
    publishLayout(conversationLayout("agent-b", "conv-2"), 1);

    mountPage({ agentId: "agent-a", conversationId: "conv-3" });

    await waitFor(() => expect(requests()).toHaveLength(1));
    expect(requestBody(0)["params"]).toEqual({ conversationId: "conv-3" });
    expect(screen.queryByText("No conversation selected")).toBeNull();
  });

  it("draws cost alone when the window shows no conversation at all", async () => {
    // The other arm, from the same entry: no runtime pair, no conversation tab.
    mountPage();

    await waitFor(() => expect(screen.getAllByTestId("context-empty")).toHaveLength(1));
    expect(screen.getByText("No conversation selected")).toBeTruthy();
    expect(requests()).toHaveLength(0);
  });
});
