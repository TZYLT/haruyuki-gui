// @vitest-environment jsdom
/**
 * The frame instance's identity: the engine home is part of it.
 *
 * What the defect was
 *   The dock was keyed by agent id alone. Two engine homes can host the same agent
 *   id, and their workspaces can be identical down to the tab ids and params -- the
 *   one thing that differs is the home, which lives in the document's extras, and
 *   the frame's document comparison deliberately ignores extras. So a home switch
 *   under the same agent id left the previous frame's pages mounted: their state,
 *   their timers and their late events belonged to an engine this window no longer
 *   reads.
 *
 * Why the real shell
 *   The key lives on the frame the window builds, below the shell's document memo
 *   and above the pages. Mounting the shell proves the whole path, and a change of
 *   key is observed on the page's own element: a remount is a new node.
 */

import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LayoutDoc, LayoutTab } from "@haruyuki/protocol";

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
            value: [{ id: "agent-alpha", name: "Alpha", description: null }],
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
import { Shell } from "../shell.js";
import {
  layoutView,
  publishLayout,
  publishRuntimeConversation,
  publishRuntimeDraftHome,
} from "../stores.js";
import {
  readWorkspaceAgentLayouts,
  WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY,
  type WorkspaceAgentLayoutBundle,
} from "../workspace-agent-layout.js";

/** Let every microtask a settled read queued reach React and the dock. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 3; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });
}

/** Mount the shell the entry point mounts. */
async function mountShell(): Promise<void> {
  await act(async () => {
    render(<Shell />);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
}

beforeEach(() => {
  publishRuntimeConversation(null);
  publishRuntimeDraftHome(null);
  publishLayout(DEFAULT_LAYOUT, 0);
});

describe("the frame instance", () => {
  it("is rebuilt when the engine home changes under the same agent", async () => {
    publishRuntimeDraftHome({ home: "home-a", generation: 1 });
    publishLayout(DEFAULT_LAYOUT, 1);
    publishRuntimeConversation({ agentId: "agent-alpha", conversationId: "conv-aaa-1111" });

    await mountShell();

    // One pinned conversation tab. Its pair is explicit, so it is the same tab --
    // same id, same params -- in both homes; only the engine behind it differs.
    const pinned: LayoutTab = {
      tabId: "conversation-1",
      pageId: "conversation",
      props: {
        conversationId: "conv-aaa-1111",
        agentId: "agent-alpha",
        followsWindow: false,
      },
    };
    const pinnedRoot: LayoutDoc["root"] = {
      type: "panel",
      id: "main",
      tabs: [pinned],
      activeTabId: pinned.tabId,
    };

    await act(async () => {
      publishLayout({ ...DEFAULT_LAYOUT, root: pinnedRoot }, 2);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();

    const before = document.querySelector('[data-testid="conversation-scroller"]');

    expect(before).not.toBeNull();

    // Home B already carries the identical workspace. The frame's document
    // comparison deliberately ignores a document's extras, so nothing about the
    // *document* can tell the two homes apart -- only the frame's own identity
    // can, and that is what the key is for.
    const read = readWorkspaceAgentLayouts(layoutView.doc.extras);

    if (read.status !== "ok") throw new Error("the window carries no agent bundle");

    const seeded: WorkspaceAgentLayoutBundle = {
      ...read.bundle,
      layouts: {
        ...read.bundle.layouts,
        "home-b": { "agent-alpha": { root: pinnedRoot, extras: {} } },
      },
    };

    await act(async () => {
      publishLayout(
        {
          ...layoutView.doc,
          extras: { ...(layoutView.doc.extras ?? {}), [WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY]: seeded },
        },
        3,
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();

    await act(async () => {
      publishRuntimeDraftHome({ home: "home-b", generation: 2 });
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();

    const after = document.querySelector('[data-testid="conversation-scroller"]');

    // A live page from the previous home would be a page whose state and events
    // belong to an engine this window no longer reads; the frame is rebuilt per
    // home even when the agent id and the document are the same.
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
  });
});
