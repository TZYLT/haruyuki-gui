/**
 * Where the first-run handoff sends the window.
 *
 * The settings page binds an explicit agent in the main process, then asks the
 * window to show the conversation. That is a layout move, not a second bind:
 * these cases pin the focus rule for a tab that follows the window and the
 * separate tab required for one already pinned to another conversation.
 */

// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LayoutDoc, LayoutTab } from "@haruyuki/protocol";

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
  shellBridge: undefined,
}));

import { openConversationPage, openSettingsPage, settingsIsActive } from "../settings-page-host.js";
import { createDesktopSettingsActions } from "../settings-actions.js";
import { layoutView, publishLayout, runtimeConversationIdentity } from "../stores.js";

/** The pair the settings page just bound. */
const PAIR = { agentId: "agent-a", conversationId: "conv-a" };

/** A one-panel document. */
function layout(tabs: LayoutTab[]): LayoutDoc {
  return { version: 1, root: { type: "panel", id: "main", tabs } };
}

beforeEach(() => {
  publishLayout(layout([{ tabId: "conversation-1", pageId: "conversation" }]), 1);
});

describe("openConversationPage", () => {
  it("publishes the pair and focuses the tab that follows the window", () => {
    const save = vi.fn();

    openConversationPage(save, PAIR);

    expect(runtimeConversationIdentity).toEqual(PAIR);
    expect(layoutView.doc.root).toMatchObject({
      type: "panel",
      activeTabId: "conversation-1",
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("opens a separate tab when the existing one is pinned elsewhere", () => {
    publishLayout(
      layout([
        {
          tabId: "conversation-1",
          pageId: "conversation",
          props: { agentId: "agent-old", conversationId: "conv-old" },
        },
      ]),
      1,
    );
    const save = vi.fn();

    openConversationPage(save, PAIR);

    const root = layoutView.doc.root;

    expect(root.type).toBe("panel");
    if (root.type !== "panel") return;

    expect(root.tabs).toHaveLength(2);
    expect(root.tabs.at(-1)?.props).toEqual({ ...PAIR, followsWindow: false });
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe("settings entry", () => {
  it("reports settings as active only when its tab is focused", () => {
    const save = vi.fn();

    openSettingsPage(save);

    expect(settingsIsActive(layoutView.doc)).toBe(true);
  });

  it("reports a conversation tab as not settings", () => {
    expect(settingsIsActive(layoutView.doc)).toBe(false);
  });
});

describe("bind failures", () => {
  it("hands the failure to the host instead of leaving the button silent", async () => {
    const onBound = vi.fn();
    const onFailure = vi.fn();
    const actions = createDesktopSettingsActions(
      {
        invoke: async () => ({ ok: false, detail: "the engine refused the handoff" }),
        on: () => () => undefined,
      },
      onBound,
      onFailure,
    );

    actions.main.openComposer({ agentId: "agent-a" });

    await vi.waitFor(() => {
      expect(onFailure).toHaveBeenCalledWith("the engine refused the handoff");
    });
    expect(onBound).not.toHaveBeenCalled();
  });
});
