// @vitest-environment jsdom
/**
 * The window's command palette opens the conversation-search page.
 *
 * What was missing
 *   The search page is registered in the frame's page registry, and the main
 *   process already wires its route, but nothing in the desktop shell offered a
 *   way into it: the command palette listed settings, about, diagnostics and the
 *   two rails, and the top bar's search control opens the palette itself rather
 *   than the page. A reader could only reach the page through the frame's own
 *   page picker, which is not a documented entry point.
 *
 * What these cases pin
 *   The entry is driven the way a reader drives it -- the top bar's search
 *   control opens the palette, and the option is pressed by its test id -- and
 *   the assertion is on the page request that results: the layout document the
 *   window asks the shell to save carries one focused `search` tab and nothing
 *   else in that panel. The tab is drawn with the page's own title, and pressing
 *   the entry again focuses the open tab instead of adding a second one, which
 *   is the single-instance rule the page definition states.
 *
 * Why the real window and the real dock
 *   The entry crosses three seams -- the palette, the window's open action and
 *   the frame's layout -- and a unit of any one of them would not prove a reader
 *   reaches the page. The real dock is mounted; jsdom lacks the two browser APIs
 *   it touches while loading, and they are stubbed before the imports run.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { en, LocaleProvider } from "@haruyuki/ui";
import type { LayoutDoc, LayoutNode, LayoutPanel, LayoutTab } from "@haruyuki/protocol";

import {
  BRIDGE_CHANNEL_NAMES,
  CONVERSATION_HISTORY_CHANNEL,
  SETTINGS_CHANNELS,
} from "../../shared/bridge.js";

/**
 * jsdom supplies neither a resize observer nor a canvas context.
 *
 * The real dock is mounted (a package-level mock does not reach the shared
 * frame's own import), and its modules touch both while they load. Both are
 * replaced before the imports run, so the frame settles without a jsdom
 * "not implemented" report.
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

/** The engine's answers, as the fake bridge serves them. */
const answers = vi.hoisted(() => ({
  /** The one conversation the listing would name; unused by these cases. */
  page: { ok: true, rows: [], next: null } as unknown,
  /** The legacy probe's answer: no blocks, so no direct conversation exists. */
  legacy: { blocks: [], hasMore: false, cursor: null, error: null } as unknown,
}));

/** The bridge the window would install, recorded instead of spoken to. */
const wire = vi.hoisted(() => {
  /** One bridge call, as the window made it. */
  interface RecordedCall {
    readonly channel: string;
    readonly payload: unknown;
  }

  const calls: RecordedCall[] = [];

  return {
    calls,
    bridge: {
      invoke(channel: string, payload?: unknown): Promise<unknown> {
        calls.push({ channel, payload });

        if (channel === SETTINGS_CHANNELS.invoke) {
          const action = (payload as { action?: unknown }).action;

          if (action === "readAgents") {
            return Promise.resolve({
              ok: true,
              value: [
                { id: "agent-alpha", name: "Alpha", description: null },
                { id: "agent-beta", name: "Beta", description: null },
              ],
            });
          }

          return Promise.resolve({
            ok: false,
            failure: { phase: "read", detail: "the test wired no other settings action" },
          });
        }

        if (channel === BRIDGE_CHANNEL_NAMES.conversationList) {
          return Promise.resolve(answers.page);
        }

        if (channel === CONVERSATION_HISTORY_CHANNEL) return Promise.resolve(answers.legacy);

        if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit) return Promise.resolve(undefined);

        return Promise.resolve({ ok: false, reason: "the test wired no answer for this channel" });
      },
      on(): () => void {
        return () => undefined;
      },
      channelAllowlist: [] as string[],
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
  shellBridge: wire.bridge,
}));

import { DEFAULT_LAYOUT } from "../default-layout.js";
import {
  layoutView,
  publishLayout,
  publishRuntimeConversation,
  publishRuntimeDraftHome,
  subscribeLayout,
} from "../stores.js";
import { WorkspaceWindow } from "../workspace-window.js";

/* ------------------------------------------------------------- the helpers -- */

/** Let every microtask a settled read queued reach React and the dock. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 3; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });
}

/**
 * The window as the shell mounts it: the live layout document is the window's
 * `doc` prop, re-read after every layout write.
 *
 * @param props the list the window's saves are recorded into
 * @returns the window over the current layout
 */
function LiveWindow(props: { readonly saved: LayoutDoc[] }): ReturnType<typeof WorkspaceWindow> {
  const view = useSyncExternalStore(subscribeLayout, () => layoutView);

  return (
    <WorkspaceWindow
      doc={view.doc}
      revision={view.revision}
      initialAgentId="agent-alpha"
      startRequest={null}
      save={async (next) => {
        props.saved.push(next);
        return true;
      }}
      retrySave={async () => true}
      saveFailed={false}
      loadConversations={async () => ({ ok: true, rows: [], next: null })}
    />
  );
}

/**
 * Mount the workspace the shell mounts.
 *
 * @returns every document the window asked to save, oldest first
 */
async function mount(): Promise<LayoutDoc[]> {
  const saved: LayoutDoc[] = [];

  await act(async () => {
    render(
      <LocaleProvider locale="en">
        <LiveWindow saved={saved} />
      </LocaleProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();

  return saved;
}

/** Open the command palette through the top bar's own search control. */
async function openPalette(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: en["page.workspace.search"] }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
}

/**
 * Press one palette entry by the id the overlay renders it under.
 *
 * @param id the command id the item was built with
 */
async function pressPaletteEntry(id: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByTestId(`workspace-overlay-option-${id}`));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
}

/** @param node one layout node @returns every tab below it, in order */
function tabsOf(node: LayoutNode): LayoutTab[] {
  if (node.type === "split") return node.children.flatMap(tabsOf);

  return node.tabs;
}

/** @param doc one layout document @returns its search tabs, in order */
function searchTabs(doc: LayoutDoc): LayoutTab[] {
  return tabsOf(doc.root).filter((tab) => tab.pageId === "search");
}

/** @param node one layout node @returns every panel below it, in order */
function panelsOf(node: LayoutNode): LayoutPanel[] {
  if (node.type === "split") return node.children.flatMap(panelsOf);

  return [node];
}

/** @returns every tab title the dock draws, in dock order */
function tabTitles(): string[] {
  return [...document.querySelectorAll(".hz-tab__title")].map((node) => node.textContent ?? "");
}

beforeEach(() => {
  wire.calls.length = 0;
  publishRuntimeConversation(null);
  // Every case runs inside one activated engine home, the way the shell does once
  // the runtime reports one: the per-agent layout keys only exist beside a
  // canonical home token, and the window's save path commits against that fence.
  publishRuntimeDraftHome({ home: "home-a", generation: 1 });
  publishLayout(DEFAULT_LAYOUT, 1);
});

describe("the command palette's search entry", () => {
  it("opens the search page focused, with no conversation pinned", async () => {
    const saved = await mount();

    await openPalette();

    // The entry exists under the label the catalogue gives the search page's
    // command, and it is part of the same list the neighbouring page entries are.
    const option = screen.getByTestId("workspace-overlay-option-search");

    expect(option.textContent).toContain(en["page.workspace.searchConversations"]);

    await pressPaletteEntry("search");

    const newest = saved.at(-1);

    expect(newest).toBeDefined();

    const tabs = searchTabs(newest as LayoutDoc);

    // One request, one tab, and it is the page id the registry knows.
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.tabId).toBe("search");
    // The page's own scope logic decides what it may query; the entry pins no
    // conversation, so the tab carries no props of its own.
    expect(tabs[0]?.props).toBeUndefined();

    // The tab is the focused one: the request opened the page rather than adding
    // a background tab beside whatever was already there.
    const panel = panelsOf((newest as LayoutDoc).root).find((candidate) =>
      candidate.tabs.some((tab) => tab.pageId === "search"),
    );

    expect(panel).toBeDefined();
    expect(panel?.activeTabId).toBe("search");
    expect((newest as LayoutDoc).activePanelId).toBe(panel?.id);

    // The frame draws the page it was asked for, named by the page's own title.
    expect(tabTitles()).toContain(en["page.search.title"]);
    // The page itself is on its idle arm, not failed and not reading: it has no
    // query until the reader types one, and its own scope decides what it may
    // search.
    expect(screen.getByText(en["page.search.idleDescription"])).toBeTruthy();

    // The live document the frame is painting is the one that was saved, so the
    // page is on screen now and not only after a restart.
    expect(searchTabs(layoutView.doc)).toEqual(tabs);
  });

  it("focuses the open search tab instead of adding a second one", async () => {
    const saved = await mount();

    await openPalette();
    await pressPaletteEntry("search");
    await openPalette();
    await pressPaletteEntry("search");

    const newest = saved.at(-1);

    expect(newest).toBeDefined();
    expect(searchTabs(newest as LayoutDoc)).toHaveLength(1);
    expect(tabTitles()).toEqual([en["page.search.title"]]);
  });
});

describe("the domain page entries in the palette and tray", () => {
  it("opens schedule, memory, topics and dream with the active conversation pinned", async () => {
    publishRuntimeConversation({ agentId: "agent-alpha", conversationId: "conv-42" });

    const saved = await mount();

    const tray = screen.getByRole("navigation", { name: en["page.frame.tray.label"] });
    const trayPages = [...tray.querySelectorAll("button")].map((button) =>
      button.getAttribute("data-page-id"),
    );

    expect(trayPages).toEqual([
      "terminal",
      "context",
      "search",
      "schedule",
      "memory",
      "topics",
      "dream",
      "settings",
    ]);

    for (const [pageId, label] of [
      ["schedule", en["page.schedule.title"]],
      ["memory", en["page.memory.title"]],
      ["topics", en["page.topic.title"]],
      ["dream", en["page.dream.title"]],
    ] as const) {
      await openPalette();
      const option = screen.getByTestId(`workspace-overlay-option-${pageId}`);
      expect(option.textContent).toContain(label);

      await pressPaletteEntry(pageId);

      const newest = saved.at(-1);
      expect(newest).toBeDefined();

      const tab = tabsOf((newest as LayoutDoc).root).find(
        (candidate) => candidate.pageId === pageId,
      );
      expect(tab).toBeDefined();
      expect(tab?.props).toEqual({ agentId: "agent-alpha", conversationId: "conv-42" });
      expect(tabTitles()).toContain(label);
    }

    // Pressing the tray's dream icon focuses the existing tab without duplicating it.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: en["page.dream.title"] }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();

    const newest = saved.at(-1) as LayoutDoc;
    expect(tabsOf(newest.root).filter((tab) => tab.pageId === "dream")).toHaveLength(1);
  });

  it("pins the active conversation when opening search from the tray", async () => {
    publishRuntimeConversation({ agentId: "agent-alpha", conversationId: "conv-42" });

    const saved = await mount();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: en["page.search.title"] }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();

    const newest = saved.at(-1) as LayoutDoc;
    const tabs = searchTabs(newest);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.props).toEqual({ agentId: "agent-alpha", conversationId: "conv-42" });
  });
});
