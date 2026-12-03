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
import { act, render, waitFor } from "@testing-library/react";
import { LocaleProvider } from "@haruyuki/ui";

import type { LayoutDoc, LayoutTab } from "@haruyuki/protocol";

const transport = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => undefined) }));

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
  shellBridge: transport,
}));

import {
  openConversationPage,
  openSettingsPage,
  settingsIsActive,
  SettingsPageHost,
} from "../settings-page-host.js";
import { createDesktopSettingsActions } from "../settings-actions.js";
import { readWorkspaceSelection } from "../workspace-selection.js";
import { layoutView, publishLayout, runtimeConversationIdentity } from "../stores.js";

/** The pair the settings page just bound. */
const PAIR = { agentId: "agent-a", conversationId: "conv-a" };

/** A one-panel document. */
function layout(tabs: LayoutTab[]): LayoutDoc {
  return { version: 1, root: { type: "panel", id: "main", tabs } };
}

beforeEach(() => {
  transport.invoke.mockReset();
  transport.invoke.mockResolvedValue({ scope: null, generation: 0 });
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
  it("obtains a separate claim when Settings opens from a pinned pane", async () => {
    const pinned = { agentId: PAIR.agentId, conversationId: "conv-b" };
    transport.invoke.mockImplementation(async (channel: string) =>
      channel === "bridge:control.conversation.bind"
        ? { ok: true, token: "settings-claim" }
        : { scope: PAIR, generation: 0 },
    );
    publishLayout(
      {
        version: 1,
        root: {
          type: "panel",
          id: "main",
          activeTabId: "pinned",
          tabs: [
            { tabId: "pinned", pageId: "conversation", props: { ...pinned, followsWindow: false } },
          ],
        },
      },
      1,
    );
    const view = render(
      <LocaleProvider locale="en">
        <SettingsPageHost locale="en" scope={PAIR} onOpenConversation={() => undefined}>
          <span />
        </SettingsPageHost>
      </LocaleProvider>,
    );
    act(() => openSettingsPage(vi.fn()));
    await waitFor(() =>
      expect(transport.invoke).toHaveBeenCalledWith("bridge:control.conversation.bind", {
        kind: "claim",
        tabId: expect.any(String),
        ...pinned,
      }),
    );
    await waitFor(() => expect(transport.invoke.mock.calls.length).toBeGreaterThan(1));
    view.unmount();
  });

  it("uses the focused conversation as the settings target when it pins a different pair", () => {
    const pinned = { agentId: PAIR.agentId, conversationId: "conv-b" };
    const doc: LayoutDoc = {
      version: 1,
      root: {
        type: "panel",
        id: "main",
        activeTabId: "pinned",
        tabs: [
          { tabId: "automatic", pageId: "conversation" },
          { tabId: "pinned", pageId: "conversation", props: { ...pinned, followsWindow: false } },
        ],
      },
    };
    expect(readWorkspaceSelection(doc, PAIR)).toMatchObject(pinned);
    if (doc.root.type !== "panel") throw new Error("expected a panel");
    doc.root.activeTabId = "automatic";
    expect(readWorkspaceSelection(doc, PAIR)).toMatchObject(PAIR);
  });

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
