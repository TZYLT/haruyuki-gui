// @vitest-environment jsdom
/**
 * The desktop's half of the context-chip chain.
 *
 * What is checked here is the whole path the last hop was missing: a
 * `session.view` frame carrying `view.context` reaches the conversation page's
 * title band as a chip, through the real store the frames are applied to and the
 * real page scope the desktop mounts -- not through a fixture prop.
 *
 * The boundary is the one under test rather than a hand-built host, because the
 * seam being proved is the one `DesktopPageScope` assembles: a chip mounted
 * directly here would prove the chip's own drawing, which its own cases cover.
 *
 * Two rules are pinned beside it. No answer means no chip, rather than a chip
 * with a zero. And the reading belongs to the conversation the page shows: a
 * tab that pins one reports that one, and an answer about the window's
 * conversation is dropped rather than drawn under the pinned tab.
 *
 * The frame is delivered the way the bridge delivers one -- as the payload text
 * off the control channel -- so the parsing, the revision guard and the commit
 * are exercised rather than assumed.
 */

import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The bridge the entry point would install, recorded instead of spoken to. */
const wire = vi.hoisted(() => {
  const frames: string[] = [];

  const invoke = vi.fn((_channel: string, payload?: unknown) => {
    if (typeof payload === "string") frames.push(payload);

    return Promise.resolve({ ok: true });
  });

  return {
    frames,
    invoke,
    on: vi.fn(() => () => undefined),
  };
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

import { DesktopPageScope } from "../boundaries.js";
import { deliverConversationFrame, publishRuntimeConversation } from "../stores.js";

/** The tab the page is mounted under; the boundary derives its ids from it. */
const TAB = "conversation-1";

/** One `session.view` frame, as the main process delivers it. */
function viewFrame(value: unknown, revision: number, conversationId = "conv-1"): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: `${TAB}:context-view`,
      selector: "view.context",
      params: { conversationId },
      revision,
      epoch: 0,
      value,
    },
  });
}

/** The one reading the ready state draws. */
const VIEW = {
  tokens: 84_000,
  limit: 128_000,
  source: "agent-config",
  // Deliberately not the ratio of the two figures above: the chip divides the
  // figures itself, so a host that handed this value through would prove
  // nothing about what the reader sees.
  percentage: 7,
  parts: null,
  estimated: false,
};

/** The frames the boundary submitted, in order. */
function requests(): Record<string, unknown>[] {
  return wire.frames
    .map((frame) => JSON.parse(frame) as Record<string, unknown>)
    .filter((frame) => frame["t"] === "session.subscribe" || frame["t"] === "session.unsubscribe");
}

/**
 * The boundary's frames for the context selector.
 *
 * The page scope mounts several stores, so the raw list also carries the
 * approval, queue and reload subscriptions; the chip's own is the one asked for
 * `view.context`.
 *
 * @returns those frames, in order
 */
function contextRequests(): Record<string, unknown>[] {
  return requests().filter(
    (frame) =>
      (frame["body"] as Record<string, unknown> | undefined)?.["selector"] === "view.context",
  );
}

/** @returns the request body of the nth context frame */
function requestBody(index: number): Record<string, unknown> {
  return contextRequests()[index]?.["body"] as Record<string, unknown>;
}

/** The dock the desktop builds: the shared samples, placed. */
function sampleRegistry(): PageRegistry<DockPlacement> {
  const registry = createDockPageRegistry();

  registerSamplePages(registry);

  return registry;
}

/** The dockview panel props `PageHost` reads, as a plain object. */
type PanelProps = Parameters<typeof PageHost>[0];

/** @returns fake panel props for this tab's conversation page */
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
    params: { pageId: "conversation" } satisfies PagePanelParams,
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

/**
 * Mount the conversation page through the desktop's own page scope.
 *
 * @param params the tab's persisted params
 * @returns the render result
 */
function mountPage(params: Readonly<Record<string, unknown>> = {}): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={hostOf()}>
        <DesktopPageScope pageId="conversation" instanceId={TAB} params={params}>
          <PageHost {...panelProps()} />
        </DesktopPageScope>
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

beforeEach(() => {
  wire.frames.length = 0;
  wire.invoke.mockClear();
  publishRuntimeConversation(null);
});

describe("the desktop context-chip chain", () => {
  it("draws the chip for the reading a pushed answer carried, and nothing before one", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    const { container } = mountPage();

    // Nothing pushed yet: no chip. This is also the drawing a build without the
    // seam produces, which is why the absent case cannot look different.
    expect(container.querySelector(".ui-context-chip")).toBeNull();

    await waitFor(() => expect(contextRequests()).toHaveLength(1));

    // The subscription the boundary opened, named so a reader can see the
    // conversation travelled with it: the core refuses a subscription that names
    // none.
    expect(requestBody(0)["selector"]).toBe("view.context");
    expect(requestBody(0)["params"]).toEqual({ conversationId: "conv-1" });

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1));
    });

    await waitFor(() =>
      expect(container.querySelector(".ui-context-chip")?.textContent).toBe("84k/128k(65.6%)"),
    );
  });

  it("opens no subscription before a conversation is known", () => {
    const { container } = mountPage();

    // A subscription naming no conversation is refused by the core as bad
    // params, so none is opened and the band stays bare.
    expect(contextRequests()).toHaveLength(0);
    expect(container.querySelector(".ui-context-chip")).toBeNull();
  });

  it("reports the conversation a pinned tab shows, not the window's", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "conv-1" });

    const { container } = mountPage({
      conversationId: "conv-2",
      agentId: "agent-b",
      followsWindow: false,
    });

    await waitFor(() => expect(contextRequests()).toHaveLength(1));

    // The page reads this conversation, so the chip must report this
    // conversation's pressure.
    expect(requestBody(0)["params"]).toEqual({ conversationId: "conv-2" });

    // An answer about the window's conversation overtook the switch; drawing it
    // would put a stranger's figures under the pinned page.
    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1, "conv-1"));
    });

    expect(container.querySelector(".ui-context-chip")).toBeNull();

    act(() => {
      deliverConversationFrame(viewFrame(VIEW, 1, "conv-2"));
    });

    await waitFor(() =>
      expect(container.querySelector(".ui-context-chip")?.textContent).toBe("84k/128k(65.6%)"),
    );
  });
});
