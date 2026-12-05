// @vitest-environment jsdom
/**
 * The shell's autostart wiring, through the mount the entry point uses.
 *
 * The transport has its own cases and the route has its own; this file is about
 * the seam between them: the shell must build the transport over the one bridge
 * the window received and hand it to the settings page, so the page's first read
 * is a real call on the autostart channel. No case registers a login item: the
 * bridge answers with a reading and the route's other side is not present.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LayoutDoc } from "@haruyuki/protocol";

import {
  AUTOSTART_RUN_CHANNEL,
  BRIDGE_CHANNEL_NAMES,
  CONVERSATION_HISTORY_CHANNEL,
  SETTINGS_CHANNELS,
} from "../../shared/bridge.js";

/**
 * jsdom supplies neither a resize observer nor a canvas context, and the real
 * dock is mounted. Both are replaced before the imports run.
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
  invokeCalls: [] as { channel: string; payload: unknown }[],
  bridge: {
    invoke(channel: string, payload?: unknown): Promise<unknown> {
      wire.invokeCalls.push({ channel, payload });

      if (channel === AUTOSTART_RUN_CHANNEL) {
        return Promise.resolve({
          ok: true,
          operation: "read",
          reading: { enabled: true, home: "C:\\Users\\reader\\Haruyuki", supported: true },
        });
      }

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
    identity: { agentId: "agent-alpha", conversationId: "conv-aaa-1111" },
  },
  shellBridge: wire.bridge,
}));

import { DEFAULT_LAYOUT } from "../default-layout.js";
import { Shell } from "../shell.js";
import { publishLayout, publishRuntimeConversation, publishRuntimeDraftHome } from "../stores.js";

/** Let every microtask a settled read queued reach React and the dock. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 3; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });
}

/** The document that shows the settings page in the main panel. */
function settingsLayout(): LayoutDoc {
  return {
    ...DEFAULT_LAYOUT,
    activePanelId: "main",
    root: {
      type: "panel",
      id: "main",
      tabs: [{ tabId: "settings", pageId: "settings" }],
      activeTabId: "settings",
    },
  };
}

/** Mount the shell, open the settings page, and land on its engine route. */
async function mountEngineRoute(): Promise<void> {
  await act(async () => {
    render(<Shell />);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await act(async () => {
    publishLayout(settingsLayout(), 2);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Engine home" }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
}

beforeEach(() => {
  wire.invokeCalls.length = 0;
  publishRuntimeConversation({ agentId: "agent-alpha", conversationId: "conv-aaa-1111" });
  publishRuntimeDraftHome({ home: "C:\\Users\\reader\\Haruyuki", generation: 1 });
});

describe("the shell's autostart port", () => {
  it("asks the autostart channel for the page's first reading", async () => {
    await mountEngineRoute();

    const requests = wire.invokeCalls.filter((call) => call.channel === AUTOSTART_RUN_CHANNEL);

    expect(requests.length).toBeGreaterThan(0);
    expect(requests[0]?.payload).toEqual({ operation: "read" });
  });

  it("draws the host's reading inside the settings page", async () => {
    await mountEngineRoute();

    expect(await screen.findByTestId("settings-autostart")).toBeTruthy();
    expect((await screen.findByTestId("settings-autostart-state")).textContent).toBeTruthy();
  });
});
