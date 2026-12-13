// @vitest-environment jsdom
/**
 * The title a conversation keeps after it is opened from the workspace rail.
 *
 * What the defect was
 *   Every rail row hands the frame a conversation pair and nothing else, so the
 *   tab it opens falls back to the tail of the conversation id. A listed
 *   conversation called "Release notes" therefore appeared as
 *   `Conversation · sation-1`, and an agent's unnamed `default` conversation --
 *   one that ends in `default` -- read `Conversation · default`, which names
 *   neither the conversation nor the agent it belongs to.
 *
 * What these cases pin
 *   The rail's own row already draws the title the engine listed, so the test
 *   follows one press all the way to the dock: the tab's drawn title, and the
 *   params the layout document stores for it. The unnamed default keeps its
 *   existing "Primary conversation" name but gains the agent it belongs to. A
 *   conversation the engine has not named keeps the unnamed state instead of
 *   gaining a fabricated one, and opening the same named conversation twice
 *   still finds the tab already open.
 *
 *   Each agent now has its own workspace, keyed by the activated home and the
 *   agent, so the two agents' defaults do not share one tab strip: the case at
 *   the end switches between them and checks that each sees its own tab and that
 *   switching back restores the one it had. The window is mounted over the live
 *   layout store here for the same reason the shell subscribes to it -- the frame
 *   is keyed by the active agent, and a switch mounts a fresh dock over the
 *   document that agent owns.
 *
 * Why the real window and the real dock
 *   The title crosses three seams -- the rail, the frame's open action and the
 *   conversation page -- and a unit of any one of them would not prove the
 *   reader sees the title. The real dock is what draws the tab, so it is
 *   mounted; jsdom lacks the two browser APIs it touches while loading, and
 *   they are stubbed before the imports run.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { engineReady } from "../runtime-wiring.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { en, LocaleProvider } from "@haruyuki/ui";
import type { LayoutDoc, LayoutNode, LayoutTab } from "@haruyuki/protocol";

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
  /** The one page the conversation listing answers with. */
  page: {
    ok: true,
    rows: [{ conversationId: "conversation-1", title: "Release notes" }],
    next: null,
  } as unknown,
  /** The legacy probe's answer: one block, so the direct conversation exists. */
  legacy: {
    blocks: [
      {
        id: "block",
        messageId: "message",
        runId: null,
        role: "user",
        type: "text",
        text: "Hello",
        flavor: "markdown",
        status: "complete",
      },
    ],
    hasMore: false,
    cursor: null,
    error: null,
  } as unknown,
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
  deliverConversationFrame,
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
 * This is not a convenience. The shell subscribes to the layout store and hands
 * the window the document it currently holds; the window keys its frame by the
 * active agent, so a switch remounts the dock with the *new* document. A harness
 * that passed one frozen document would hand the remounted frame the boot
 * document instead, dropping the tabs the switch was supposed to keep.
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

/** @returns every tab title the dock draws, in dock order */
function tabTitles(): string[] {
  return [...document.querySelectorAll(".hz-tab__title")].map((node) => node.textContent ?? "");
}

/**
 * Press one rail control by the sentence it draws.
 *
 * The rail's rows are buttons whose accessible name includes the title and, once
 * open, the "Open" marker; pressing the title's own span activates the same
 * button through the event's bubble.
 *
 * @param label the sentence the control draws
 */
async function press(label: string): Promise<void> {
  const target = screen.getByText(label);

  await act(async () => {
    fireEvent.click(target);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
}

/** Switch the window to another agent through the top bar's switcher. */
async function switchAgent(agentId: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByTestId("workspace-agent-switcher-card"));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
  await act(async () => {
    fireEvent.click(screen.getByTestId(`workspace-agent-switcher-agent-${agentId}`));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
}

/**
 * Press one control by its accessible name.
 *
 * @param name the name the control answers to
 */
async function pressControl(name: string | RegExp): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
}

/**
 * One `session.view` answer for the conversation's context pressure.
 *
 * The chip that opens the context page is drawn from this reading, and the
 * context page's compaction entry is the request under test, so the frame is
 * written out here rather than faked at the component seam: the production store
 * narrows it exactly as a pushed frame would be.
 *
 * @param conversationId the conversation the reading belongs to
 * @returns the frame text the window bridge would deliver
 */
function contextFrame(conversationId: string): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 1,
    t: "session.view",
    body: {
      instanceId: "conversation-1:context-view",
      selector: "view.context",
      params: { conversationId },
      revision: 1,
      epoch: 1,
      value: {
        source: "agent-config",
        estimated: true,
        tokens: 1000,
        limit: 8000,
        percentage: 12.5,
        parts: null,
      },
    },
  });
}

/** @param node one layout node @returns every tab below it, in order */
function tabsOf(node: LayoutNode): LayoutTab[] {
  if (node.type === "split") return node.children.flatMap(tabsOf);

  return node.tabs;
}

/** @param doc one layout document @returns its conversation tabs, in order */
function conversationTabs(doc: LayoutDoc): LayoutTab[] {
  return tabsOf(doc.root).filter((tab) => tab.pageId === "conversation");
}

/** @param docs the saved documents @returns the conversation tabs of the newest one */
function newestConversationTabs(docs: readonly LayoutDoc[]): LayoutTab[] {
  const newest = docs.at(-1);

  return newest === undefined ? [] : conversationTabs(newest);
}

beforeEach(() => {
  engineReady.setBridgeAccepted();
  engineReady.setRuntimeReady(true);
  wire.calls.length = 0;
  answers.page = {
    ok: true,
    rows: [{ conversationId: "conversation-1", title: "Release notes" }],
    next: null,
  };
  answers.legacy = {
    blocks: [
      {
        id: "block",
        messageId: "message",
        runId: null,
        role: "user",
        type: "text",
        text: "Hello",
        flavor: "markdown",
        status: "complete",
      },
    ],
    hasMore: false,
    cursor: null,
    error: null,
  };
  publishRuntimeConversation(null);
  // Every case runs inside one activated engine home, the way the shell does
  // once the runtime reports one: the per-agent layout keys only exist beside a
  // canonical home token, so a case without one would compare the legacy
  // unkeyed workspace instead of the split this window ships.
  publishRuntimeDraftHome({ home: "home-a", generation: 1 });
  publishLayout(DEFAULT_LAYOUT, 1);
});

describe("a conversation opened from the rail", () => {
  it("draws the title the listing reported, not the tail of its id", async () => {
    const saved = await mount();

    await press("Release notes");

    expect(tabTitles()).toEqual(["Conversation · Release notes"]);

    // The title travels in the tab's params, which is where the conversation page
    // reads it from; the pair beside it is unchanged, so identity stays the pair.
    expect(newestConversationTabs(saved).at(-1)?.props).toMatchObject({
      agentId: "agent-alpha",
      conversationId: "conversation-1",
      title: "Release notes",
    });
  });

  it("keeps the unnamed state when the engine reported no title", async () => {
    answers.page = { ok: true, rows: [{ conversationId: "conversation-2" }], next: null };

    const saved = await mount();

    await press("Untitled conversation");

    // Nothing was invented: the page's documented short-id fallback still names
    // the tab, which is what "the engine has not named this one" reads like.
    expect(tabTitles()).toEqual(["Conversation · sation-2"]);
    expect(newestConversationTabs(saved).at(-1)?.props?.["title"]).toBeUndefined();
  });

  it("keeps one identity for a named conversation opened twice", async () => {
    await mount();

    await press("Release notes");
    await press("Release notes");

    expect(tabTitles()).toEqual(["Conversation · Release notes"]);
  });
});

describe("focusing a tab that already carries a name", () => {
  it("keeps the drawn title when a title-less request focuses the same conversation", async () => {
    const saved = await mount();

    await press("Release notes");
    expect(tabTitles()).toEqual(["Conversation · Release notes"]);

    // The engine's next read no longer names this conversation, so the rail asks
    // for the same pair without a title. Re-reading through a new agent
    // generation is what a real window does when the reader switches away and
    // back; the open tab keeps its name, and pressing the now untitled row must
    // focus it rather than reset it to the short id.
    answers.page = { ok: true, rows: [{ conversationId: "conversation-1" }], next: null };
    await switchAgent("agent-beta");
    await switchAgent("agent-alpha");
    await press("Untitled conversation");

    expect(tabTitles()).toEqual(["Conversation · Release notes"]);
    expect(newestConversationTabs(saved).at(-1)?.props).toMatchObject({
      agentId: "agent-alpha",
      conversationId: "conversation-1",
      title: "Release notes",
    });
  });

  it("keeps the drawn title when the context page's compaction entry focuses the tab", async () => {
    const saved = await mount();

    await press("Release notes");
    expect(tabTitles()).toEqual(["Conversation · Release notes"]);

    // The context chip is drawn from a pushed reading; the production store
    // narrows the frame below, and the chip opens a context tab pinned to this
    // conversation (unlike a tray-opened context tab, which follows the window).
    await act(async () => {
      deliverConversationFrame(contextFrame("conversation-1"));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();
    await pressControl(new RegExp(en["a11y.contextChip.open"]));

    // The context tab has its own reading store; the same pushed answer makes it
    // ready, which is the arm that draws the compaction entry.
    await act(async () => {
      deliverConversationFrame(contextFrame("conversation-1"));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();

    // That pinned tab's compaction entry asks the frame to show the panel on the
    // conversation page: a re-open request that names the pair and no title.
    // Focusing the already-open tab must keep the name it draws.
    await pressControl(en["page.context.compaction.open"]);

    // The frame keeps the tab's params in the layout document, and the page draws
    // the tab title from those params: a title that survived the request is what
    // keeps the name on the tab now and after a restore. The compaction request
    // itself is one-shot and never persisted -- the save path drops it from every
    // conversation tab -- so the saved document is asked about the pair and the
    // title, not about the request that must be spent.
    const reopened =
      saved
        .flatMap(conversationTabs)
        .filter((tab) => tab.props?.["conversationId"] === "conversation-1")
        .at(-1)?.props ?? {};

    expect(reopened).toMatchObject({
      agentId: "agent-alpha",
      conversationId: "conversation-1",
      followsWindow: false,
      title: "Release notes",
    });
    expect(reopened["compaction"]).toBeUndefined();

    expect(tabTitles()).toContain("Conversation · Release notes");
    expect(tabTitles().filter((title) => title.includes("Release notes"))).toHaveLength(1);
  });
});

describe("the two agents' default conversations", () => {
  it("keeps each agent's default conversation in its own tab group, and restores it on a switch back", async () => {
    const saved = await mount();

    await press("Previous agent conversation");

    expect(tabTitles()).toEqual(["Conversation · Primary conversation (Alpha)"]);

    // Each agent has its own workspace now: switching to Beta shows Beta's tab
    // group, not Alpha's beside it. Alpha's tab is put away with Alpha's layout,
    // which the switch back below proves -- it is isolated, not discarded.
    await switchAgent("agent-beta");
    expect(tabTitles()).toEqual([]);

    await press("Previous agent conversation");
    expect(tabTitles()).toEqual(["Conversation · Primary conversation (Beta)"]);

    // Switching back restores Alpha's tab, with its pair and its name intact.
    await switchAgent("agent-alpha");
    expect(tabTitles()).toEqual(["Conversation · Primary conversation (Alpha)"]);

    // The restored tab is Alpha's own pinned conversation, not a copy that took
    // over Beta's pair: the stored identity is still the pair, and the name still
    // carries the agent it belongs to.
    const restored = newestConversationTabs(saved).filter(
      (tab) => tab.props?.["conversationId"] === "default",
    );

    expect(restored.map((tab) => tab.props?.["agentId"])).toEqual(["agent-alpha"]);
    expect(restored.map((tab) => tab.props?.["title"])).toEqual(["Primary conversation (Alpha)"]);
  });
});
