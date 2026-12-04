// @vitest-environment jsdom
/**
 * The settings page a working-directory command lands on.
 *
 * The chain a `/cd` completes is longer than the write: the live page opens the
 * settings page at its working-directory control, and that surface has to read
 * the same conversation before it can draw the directory and put the reader in
 * front of it. The settings page is hosted by a different mount, so it presents
 * the claim its own mount was issued -- the pair on screen can be ahead of the
 * pair the window remembers, and a read that restated the remembered pair would
 * be refused exactly like the write was.
 *
 * These cases mount the real desktop provider host over the shared settings page
 * with the pane's conversation pinned and the process still remembering another
 * one. Nothing starts a host: the bridge is a fake main that resolves the claim
 * and answers the session reading it has for that pair, and the assertions are
 * the drawn directory and the focused field.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider, SettingsPage } from "@haruyuki/ui";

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

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { SETTINGS_CHANNELS } from "../../shared/channels/settings.js";
import { SettingsPageHost } from "../settings-page-host.js";
import { layoutView, publishLayout } from "../stores.js";

/** The conversation the pane shows, and the one the process still remembers. */
const PANE = { agentId: "agent-1", conversationId: "conversation-on-screen" } as const;
const REMEMBERED = { agentId: "agent-1", conversationId: "conversation-remembered" } as const;

/** The directory the write left in the engine. */
const SPACED_CWD = "C:/isolated dir/nested fold/work";

/** The token the settings mount's own claim was issued. */
const SETTINGS_CLAIM = "settings-claim";

/** One settings envelope, as the fake main reads it. */
interface SettingsEnvelope {
  readonly action?: unknown;
  readonly claim?: unknown;
  readonly request?: unknown;
}

/** A one-panel document with one active tab. */
function layout(activeTabId: string, tabs: LayoutTab[]): LayoutDoc {
  return { version: 1, root: { type: "panel", id: "main", activeTabId, tabs } };
}

/** The conversation tab the settings page follows. */
const PINNED: LayoutTab = {
  tabId: "pinned",
  pageId: "conversation",
  props: { ...PANE, followsWindow: false },
};

/** The page's own reading of a session request. */
function readingOf(request: unknown) {
  const body = request as { scope: typeof PANE; generation: number };

  return {
    scope: body.scope,
    generation: body.generation,
    permissionMode: "standard",
    permissionModeLock: "unlocked",
    rules: { state: "none" },
    cwd: SPACED_CWD,
    cwdRevision: 3,
    toolsets: { state: "absent" },
    toolsetPreference: null,
  };
}

beforeEach(() => {
  transport.invoke.mockReset();
  transport.on.mockClear();
  transport.invoke.mockImplementation(async (channel: string, payload?: unknown) => {
    if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
      return { ok: true, token: SETTINGS_CLAIM };
    }

    if (channel !== SETTINGS_CHANNELS.invoke) return { ok: false };

    const body = payload as SettingsEnvelope;

    // The process answers its own context with the pair it remembers, which is
    // what made the pane's write fail before it presented the claim.
    if (body.action === "context") return { scope: REMEMBERED, generation: 1 };
    if (body.action === "readSession") return { ok: true, value: readingOf(body.request) };

    return { ok: true, value: [] };
  });

  // Layout writes carry the revision they were based on; a later document must
  // name a later revision or the store keeps the one it already has.
  publishLayout(layout("pinned", [PINNED]), layoutView.revision + 1);
});

/**
 * Mount the desktop provider host over the shared settings page.
 *
 * The page is asked for the execution route at its working-directory field, the
 * params the live page posts after a completed `/cd`.
 */
function mountField(): void {
  render(
    <LocaleProvider locale="en">
      <SettingsPageHost locale="en" scope={REMEMBERED} onOpenConversation={() => undefined}>
        <SettingsPage
          params={{ section: "execution", field: "cwd", request: "entry-cwd" }}
          visible
        />
      </SettingsPageHost>
    </LocaleProvider>,
  );
}

/** The settings request whose action is `name`, once it has been sent. */
function requestSent(name: string): SettingsEnvelope | undefined {
  const call = transport.invoke.mock.calls.find(
    ([channel, payload]) =>
      channel === SETTINGS_CHANNELS.invoke &&
      (payload as SettingsEnvelope | undefined)?.action === name,
  );

  return call?.[1] as SettingsEnvelope | undefined;
}

describe("the working-directory control after a pane's write", () => {
  it("reads the conversation on screen with the settings mount's claim", async () => {
    mountField();

    // The reader opened settings while the conversation tab was focused; the
    // host opens the page at the working-directory field next.
    act(() => {
      publishLayout(
        layout("settings", [PINNED, { tabId: "settings", pageId: "settings" }]),
        layoutView.revision + 1,
      );
    });

    await waitFor(() => {
      expect(transport.invoke).toHaveBeenCalledWith(
        BRIDGE_CHANNEL_NAMES.conversationBind,
        expect.objectContaining({ kind: "claim", ...PANE }),
      );
    });

    const read = await waitFor(() => {
      const sent = requestSent("readSession");

      expect(sent).toBeDefined();

      return sent as SettingsEnvelope;
    });

    expect(read.claim).toBe(SETTINGS_CLAIM);
    expect(read.request).toMatchObject({ scope: PANE, generation: 1 });
  });

  it("draws the directory the engine reported and puts the reader in front of it", async () => {
    mountField();

    act(() => {
      publishLayout(
        layout("settings", [PINNED, { tabId: "settings", pageId: "settings" }]),
        layoutView.revision + 1,
      );
    });

    const field = await screen.findByTestId("settings-field-cwd");

    await waitFor(() => {
      expect(screen.getByTestId("settings-main-cwd").textContent).toContain(SPACED_CWD);
    });

    // The landing's field request is honoured once the reading has drawn the row:
    // before it exists there is nothing to focus, which is why the page watches
    // for the row to mount instead of focusing the route heading only.
    await waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
    expect(field.getAttribute("tabindex")).toBe("-1");
  });
});
