// @vitest-environment jsdom
/**
 * The pair a page opened from a conversation presents.
 *
 * ## The failure this file pins
 *
 * A domain page can be opened for a conversation -- `/memory palace` is that
 * entry -- and the tab it opens carries the pair it was opened for. While that
 * tab is active, the *window* names no conversation, because the active tab is
 * not a conversation tab. A host that read only the window would therefore hold
 * no claim: the page would draw its disconnected surface and the graph would
 * never be drawn, for a conversation that is open and perfectly readable.
 *
 * ## Why the real host and not a fake pane
 *
 * A hand-built `connected` pane would prove nothing about that bug: it skips the
 * very resolution that dropped the pair. So these cases drive the real document,
 * the real selection store, the real domain host and the real page mount, and the
 * only fake is the preload bridge -- which is where the claim is recorded, so the
 * assertion can say which pair the claim was actually issued for.
 *
 * ## What each case is for
 *
 * 1. A pinned tab: the claim is issued for the pinned pair, the pane is connected
 *    and the graph is drawn.
 * 2. A tab that pins nothing: still disconnected, and it says why.
 * 3. A tab that pins half a pair: the whole pair falls back -- never the pinned
 *    half mixed with the window's other half -- and the page is disconnected,
 *    because the window itself names no conversation here.
 * 4. A tab that pins a pair the engine does not bind: the claim is refused, so the
 *    page is disconnected and says why. Pinning is a request, not a grant.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LayoutDoc, LayoutTab } from "@haruyuki/protocol";

/**
 * jsdom supplies neither a resize observer nor a canvas context, and the dock's
 * own modules touch both while they load.
 */
vi.hoisted(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }

  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;

  if (typeof HTMLCanvasElement !== "undefined") {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: () => null,
    });
  }
});

/** The claim tokens the fake bind hands out, by the pair it was asked about. */
const binds = vi.hoisted(() => {
  interface RecordedBind {
    readonly channel: string;
    readonly payload: unknown;
  }

  const calls: RecordedBind[] = [];
  /** Pairs the fake bind accepts; every other pair is refused. */
  const acceptable = new Set<string>();

  const keyOf = (payload: unknown): string => {
    if (typeof payload !== "object" || payload === null) return "";

    const record = payload as Record<string, unknown>;

    return JSON.stringify([record["agentId"], record["conversationId"]]);
  };

  return {
    calls,
    acceptable,
    keyOf,
    reset(): void {
      calls.length = 0;
      acceptable.clear();
    },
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
  shellBridge: {
    invoke(channel: string, payload?: unknown): Promise<unknown> {
      if (channel === "bridge:control.conversation.bind") {
        const bind = payload as { readonly kind?: unknown } | undefined;
        const record = (payload ?? {}) as Record<string, unknown>;

        binds.calls.push({ channel, payload });

        if (bind?.kind === "release") return Promise.resolve({ ok: true });

        return Promise.resolve(
          binds.acceptable.has(binds.keyOf(payload))
            ? { ok: true, token: `token-${String(binds.calls.length)}` }
            : { ok: false, reason: "the engine refused this pair" },
        );
      }

      if (channel === "bridge:control.memory.run") {
        const record = (payload ?? {}) as Record<string, unknown>;

        if (record["operation"] !== "list") {
          return Promise.resolve({
            ok: false,
            code: "invalid-request",
            detail: "the test wired no other memory operation",
            engineText: null,
          });
        }

        return Promise.resolve({
          ok: true,
          operation: "list",
          reading: {
            entries: [
              { path: "notes.md", isSystem: false, description: null, size: 12, kind: "markdown" },
              {
                path: "system/core.md",
                isSystem: true,
                description: null,
                size: 8,
                kind: "markdown",
              },
            ],
            total: 2,
            truncated: false,
            memfsEnabled: true,
            memfsInitialized: true,
            empty: false,
            graph: {
              kind: "graph",
              graph: {
                nodes: [
                  { path: "notes.md", isSystem: false, description: null, kind: "markdown" },
                  { path: "system/core.md", isSystem: true, description: null, kind: "markdown" },
                ],
                links: [{ from: "notes.md", to: "system/core.md" }],
                partial: false,
                total: 2,
                refused: [],
                missing: [],
              },
            },
          },
        });
      }

      return Promise.resolve({ ok: false, reason: "the test wired no answer for this channel" });
    },
    on(): () => void {
      return () => undefined;
    },
    channelAllowlist: [] as string[],
  },
}));

import { DEFAULT_LAYOUT } from "../default-layout.js";
import { engineReady } from "../runtime-wiring.js";
import { desktopMemoryPage, desktopSearchPage, desktopTopicsPage } from "../pending-page-host.js";
import { publishLayout, publishRuntimeConversation, publishRuntimeDraftHome } from "../stores.js";
import type { PageProps } from "@haruyuki/ui";

const HOME = "home-a";
/** The pair the `/memory palace` entry pins on the tab it opens. */
const PINNED = { agentId: "agent-a", conversationId: "conv-pinned" } as const;

/**
 * One layout document whose active tab is the memory page.
 *
 * `props` is the tab's own record: the frame stores a page's params under it, so
 * a pinned tab is a memory tab whose props name the pair.
 *
 * @param props the memory tab's params
 * @returns the document
 */
function memoryFrontDocument(props: Record<string, unknown> = {}): LayoutDoc {
  const memoryTab: LayoutTab = {
    tabId: "tab-memory",
    pageId: "memory",
    ...(Object.keys(props).length === 0 ? {} : { props }),
  };

  return {
    ...DEFAULT_LAYOUT,
    root: {
      type: "panel",
      id: "panel-main",
      activeTabId: "tab-memory",
      tabs: [memoryTab],
    },
    activePanelId: "panel-main",
  } as LayoutDoc;
}

/**
 * The page props the frame hands a mounted page.
 *
 * @param params the tab's own params
 * @returns the props
 */
function pageProps(params: Record<string, unknown> = {}): PageProps {
  return {
    instanceId: "instance-memory",
    params,
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage: () => "opened",
    close: () => undefined,
  };
}

/** The binds the fake bridge recorded, minus the releases. */
function claimRequests(): readonly Record<string, unknown>[] {
  return binds.calls
    .map((call) => (call.payload ?? {}) as Record<string, unknown>)
    .filter((payload) => payload["kind"] !== "release");
}

beforeEach(() => {
  binds.reset();
  binds.acceptable.add(JSON.stringify([PAGE_AGENT, PAGE_CONVERSATION]));
  publishRuntimeConversation(null);
  publishRuntimeDraftHome({ home: HOME, generation: 1 });
  publishLayout(DEFAULT_LAYOUT, 0);
  engineReady.setRuntimeReady(true);
  engineReady.setBridgeAccepted();
});

afterEach(() => {
  publishLayout(DEFAULT_LAYOUT, 0);
});

/** The pair the fake bind accepts: the one this file's pinned tab carries. */
const PAGE_AGENT = PINNED.agentId;
const PAGE_CONVERSATION = PINNED.conversationId;

describe("a memory page opened from a conversation", () => {
  it("presents the pinned pair, so the graph is drawn", async () => {
    publishLayout(memoryFrontDocument(PINNED), 1);

    const MemoryPage = desktopMemoryPage.component;

    render(<MemoryPage {...pageProps(PINNED)} />);

    // The real host asked the engine to bind the pinned pair, not the window's.
    await waitFor(() => expect(claimRequests().length).toBeGreaterThan(0));

    expect(claimRequests()[0]).toMatchObject({
      kind: "claim",
      agentId: PINNED.agentId,
      conversationId: PINNED.conversationId,
    });

    // The graph, drawn by the real page body under a connected pane. The section
    // exists from the first paint, so the drawing is what proves the read landed:
    // claim -> list answer -> ready block, all asynchronous.
    const drawing = await screen.findByTestId("memory-graph-drawing");

    expect(drawing.getAttribute("data-links")).toBe("1");
    expect(drawing.getAttribute("data-nodes")).toBe("2");
    expect(screen.getByTestId("memory-graph").getAttribute("data-agent")).toBe(PINNED.agentId);
    expect(screen.getByTestId("memory-graph").getAttribute("data-state")).toBe("ready");
    // And not the disconnected surface the bug produced.
    expect(screen.queryByTestId("memory-disconnected")).toBeNull();
  });

  it("stays disconnected and says why when the tab pins no pair", async () => {
    publishLayout(memoryFrontDocument(), 1);

    const MemoryPage = desktopMemoryPage.component;

    render(<MemoryPage {...pageProps()} />);

    expect(await screen.findByTestId("memory-disconnected")).toBeTruthy();
    expect(screen.queryByTestId("memory-graph")).toBeNull();
    // Nothing was asked of the engine: a page with no pair has no claim to ask for.
    expect(claimRequests()).toEqual([]);
  });

  it("falls the whole pair back when the tab pins only its agent", async () => {
    publishLayout(memoryFrontDocument({ agentId: PINNED.agentId }), 1);

    const MemoryPage = desktopMemoryPage.component;

    render(<MemoryPage {...pageProps({ agentId: PINNED.agentId })} />);

    expect(await screen.findByTestId("memory-disconnected")).toBeTruthy();
    // Never the pinned agent with the window's conversation: this window names
    // no conversation at all here, so the honest answer is no claim.
    expect(claimRequests()).toEqual([]);
    expect(screen.queryByTestId("memory-graph")).toBeNull();
  });

  it("falls the whole pair back when the tab pins only its conversation", async () => {
    publishLayout(memoryFrontDocument({ conversationId: PINNED.conversationId }), 1);

    const MemoryPage = desktopMemoryPage.component;

    render(<MemoryPage {...pageProps({ conversationId: PINNED.conversationId })} />);

    expect(await screen.findByTestId("memory-disconnected")).toBeTruthy();
    expect(claimRequests()).toEqual([]);
    expect(screen.queryByTestId("memory-graph")).toBeNull();
  });

  it("pins the pair for conversation-scoped domain hosts like topics", async () => {
    binds.acceptable.add(JSON.stringify([PINNED.agentId, PINNED.conversationId]));
    publishLayout(
      {
        ...DEFAULT_LAYOUT,
        root: {
          type: "panel",
          id: "panel-main",
          activeTabId: "tab-topics",
          tabs: [
            {
              tabId: "tab-topics",
              pageId: "topics",
              props: { ...PINNED },
            } satisfies LayoutTab,
          ],
        },
        activePanelId: "panel-main",
      } as LayoutDoc,
      1,
    );

    const TopicsPage = desktopTopicsPage.component;

    render(<TopicsPage {...pageProps(PINNED)} />);

    expect(await screen.findByTestId("topic-mode-blocks")).toBeTruthy();
    expect(claimRequests()).toEqual([
      expect.objectContaining({
        agentId: PINNED.agentId,
        conversationId: PINNED.conversationId,
      }),
    ]);
  });

  it("pins the pair for search when tab params carry one", async () => {
    binds.acceptable.add(JSON.stringify([PINNED.agentId, PINNED.conversationId]));
    publishLayout(
      {
        ...DEFAULT_LAYOUT,
        root: {
          type: "panel",
          id: "panel-main",
          activeTabId: "tab-search",
          tabs: [
            {
              tabId: "tab-search",
              pageId: "search",
              props: { ...PINNED },
            } satisfies LayoutTab,
          ],
        },
        activePanelId: "panel-main",
      } as LayoutDoc,
      1,
    );

    const SearchPage = desktopSearchPage.component;

    render(<SearchPage {...pageProps(PINNED)} />);

    expect(await screen.findByLabelText("Search query")).toBeTruthy();
    await waitFor(() => expect(claimRequests().length).toBeGreaterThan(0));
    expect(claimRequests()).toEqual([
      expect.objectContaining({
        agentId: PINNED.agentId,
        conversationId: PINNED.conversationId,
      }),
    ]);
  });

  it("draws the reason when the engine refuses to bind the pinned pair", async () => {
    // The pair is pinned, but no bind will answer for it: a conversation the
    // engine no longer has. The page must not borrow another scope's files.
    binds.acceptable.clear();
    publishLayout(memoryFrontDocument(PINNED), 1);

    const MemoryPage = desktopMemoryPage.component;

    render(<MemoryPage {...pageProps(PINNED)} />);

    expect(await screen.findByTestId("memory-disconnected")).toBeTruthy();
    // It did ask -- and was refused -- rather than staying silent.
    expect(claimRequests()[0]).toMatchObject({
      agentId: PINNED.agentId,
      conversationId: PINNED.conversationId,
    });
    expect(screen.queryByTestId("memory-graph")).toBeNull();
  });
});
