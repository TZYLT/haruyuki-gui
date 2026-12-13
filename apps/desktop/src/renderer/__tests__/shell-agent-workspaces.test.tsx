// @vitest-environment jsdom
/**
 * The real shell: which conversation a restored tab shows after moving between agents.
 *
 * What the defect was
 *   The shell stamped the *window's* pair onto every tab that follows the window.
 *   Once each agent has its own workspace, the visible layout can belong to an
 *   agent the window is not bound to: B's restored tab already names B's
 *   conversation, and the shell stripped that and filled A's pair in its place, so
 *   the reader saw one agent's conversation under another agent's workspace.
 *
 * Why the real shell and not the window harness
 *   The mixing happened in `Shell`'s document memo, above `WorkspaceWindow`. A test
 *   mounted at the window would have supplied a document that never went through
 *   that memo, which is precisely the layer under test. This mounts the shell the
 *   entry point mounts, over the live layout store.
 *
 * What these cases pin
 *   A legacy window-following tab is painted with the conversation of the agent
 *   whose workspace is active: A's while A is selected, B's while B is, and A's
 *   again after switching back -- even though the runtime pair moved to B in
 *   between. A tab that names a conversation of its own is never rewritten.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { engineReady } from "../runtime-wiring.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LayoutDoc } from "@haruyuki/protocol";

import {
  BRIDGE_CHANNEL_NAMES,
  CONVERSATION_HISTORY_CHANNEL,
  SETTINGS_CHANNELS,
} from "../../shared/bridge.js";

/**
 * jsdom supplies neither a resize observer nor a canvas context, and the real dock
 * is mounted. Both are replaced before the imports run.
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

/** The bridge the shell would install, recorded instead of spoken to. */
const wire = vi.hoisted(() => ({
  bridge: {
    invoke(channel: string, payload?: unknown): Promise<unknown> {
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
        return Promise.resolve({ ok: true, rows: [], next: null });
      }

      if (channel === CONVERSATION_HISTORY_CHANNEL) {
        return Promise.resolve({ blocks: [{}], hasMore: false, cursor: null, error: null });
      }

      // The initial layout read is left unanswered: the cases publish the live
      // document themselves, and an empty answer must not overwrite it.
      return Promise.resolve({ ok: false, reason: "the test wired no answer for this channel" });
    },
    on(): () => void {
      return () => undefined;
    },
    channelAllowlist: [] as string[],
  },
}));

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
import { readAgentCommandNavigation } from "../agent-command-navigation-sink.js";
import { Shell } from "../shell.js";
import {
  layoutView,
  publishLayout,
  publishRuntimeConversation,
  publishRuntimeDraftHome,
} from "../stores.js";

/** Let every microtask a settled read queued reach React and the dock. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 3; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });
}

/** @returns every tab title the dock draws, in dock order */
function tabTitles(): string[] {
  return [...document.querySelectorAll(".hz-tab__title")].map((node) => node.textContent ?? "");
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
 * A document with one conversation tab that follows the window.
 *
 * This is the legacy shape the fill exists for: a tab with no pair of its own,
 * written before every agent had a workspace. The shell is what stamps a pair on
 * it, and therefore the layer whose choice the case under test observes. The
 * document keeps the bundle the live view carries, because that is the document a
 * layout push for one agent's workspace actually has: the bundle is how the other
 * agents' layouts travel beside it.
 *
 * @param tabId the tab's id
 * @returns the document
 */
function followingTabDocument(tabId: string): LayoutDoc {
  return {
    ...DEFAULT_LAYOUT,
    root: {
      type: "panel",
      id: "main",
      tabs: [
        {
          tabId,
          pageId: "conversation",
          props: { followsWindow: true },
        },
      ],
      activeTabId: tabId,
    },
    ...(layoutView.doc.extras === undefined ? {} : { extras: layoutView.doc.extras }),
  };
}

/** Mount the shell the entry point mounts. */
async function mountShell(): Promise<ReturnType<typeof render>> {
  const view = { current: null as ReturnType<typeof render> | null };

  await act(async () => {
    view.current = render(<Shell />);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();

  if (view.current === null) throw new Error("the shell was not mounted");

  return view.current;
}

beforeEach(() => {
  engineReady.setBridgeAccepted();
  engineReady.setRuntimeReady(true);
  publishRuntimeConversation(null);
  publishRuntimeDraftHome(null);
  publishLayout(DEFAULT_LAYOUT, 0);
});

describe("the shell's document for the active agent", () => {
  it("restores each agent's own conversation across A, B and back", async () => {
    publishRuntimeDraftHome({ home: "home-a", generation: 1 });
    publishLayout(DEFAULT_LAYOUT, 1);
    publishRuntimeConversation({ agentId: "agent-alpha", conversationId: "conv-aaa-1111" });

    await mountShell();

    await act(async () => {
      publishLayout(followingTabDocument("conversation-legacy"), 2);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();
    expect(tabTitles()).toEqual(["Conversation · aaa-1111"]);

    // Beta's workspace is restored with its own tab, and the runtime pair follows
    // the reader into Beta: the same conversation the window is bound to.
    await switchAgent("agent-beta");
    await act(async () => {
      publishLayout(followingTabDocument("conversation-legacy"), 3);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await act(async () => {
      publishRuntimeConversation({ agentId: "agent-beta", conversationId: "conv-bbb-2222" });
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();
    expect(tabTitles()).toEqual(["Conversation · bbb-2222"]);

    // Back to Alpha while the runtime pair still names Beta. Alpha's tab must show
    // Alpha's conversation: the window's pair belongs to another workspace now, and
    // stamping it here is the cross-agent leak this case exists to catch.
    await switchAgent("agent-alpha");
    expect(tabTitles()).toEqual(["Conversation · aaa-1111"]);

    // And back to Beta: its restored tab still shows Beta's conversation.
    await switchAgent("agent-beta");
    expect(tabTitles()).toEqual(["Conversation · bbb-2222"]);
  });

  it("offers the agent commands a switch that reads the frame back and clears it on unmount", async () => {
    publishRuntimeDraftHome({ home: "home-a", generation: 1 });
    publishLayout(DEFAULT_LAYOUT, 1);

    const view = await mountShell();
    const navigate = readAgentCommandNavigation();

    expect(navigate).not.toBeNull();

    let switched = false;

    await act(async () => {
      switched = navigate?.("agent-beta") ?? false;

      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    // The shell's own layout is the proof: the command gets the frame's answer,
    // not an acknowledgement that a callback ran.
    expect(switched).toBe(true);

    await act(async () => {
      view.unmount();

      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(readAgentCommandNavigation()).toBeNull();
  });
});
