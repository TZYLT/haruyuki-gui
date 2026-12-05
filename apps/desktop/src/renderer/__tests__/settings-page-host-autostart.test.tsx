// @vitest-environment jsdom
/**
 * The settings page host's autostart port, through the desktop's real mount.
 *
 * The shared section has its own cases; this file is about the seam between the
 * shell and the page. The host accepts the main process's two verbs and must
 * hand them to the page unchanged, so what is asserted here is that the page
 * draws the verb's answer at the engine route and that a host without the port
 * offers no autostart block at all.
 *
 * Every case injects a fake. No case registers a login item, reads Task
 * Scheduler or calls `schtasks`: the real port belongs to the composition root
 * and to a machine, and neither is present in a test.
 */

import { createElement } from "react";

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider, type PageProps } from "@haruyuki/ui";

import type { AutostartActions } from "@haruyuki/ui";

const wire = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => undefined) }));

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

import { SettingsPageHost, settingsPage } from "../settings-page-host.js";

/** The pair the window shows while settings is open. */
const PAIR = { agentId: "agent-a", conversationId: "conversation-a" };

/** The home every supported case is about. */
const HOME = "C:\\Users\\reader\\Haruyuki";

/** The one settings action of one invoke call. */
function actionOf(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null || !("action" in payload)) return null;
  const action = (payload as { action?: unknown }).action;

  return typeof action === "string" ? action : null;
}

/**
 * Answer the settings channel the way the main process would, and refuse every
 * other channel so the engine-home section stays in its explicit failure arm.
 */
function answerSettings(): void {
  wire.invoke.mockImplementation(async (channel: string, payload?: unknown) => {
    if (channel !== "bridge:control.settings.invoke") {
      return { ok: false, reason: "read-failed", detail: "no engine in this case" };
    }

    switch (actionOf(payload)) {
      case "context":
        return { scope: PAIR, generation: 1 };
      case "readProviders":
      case "readAgents":
      case "readModels":
        return { ok: true, value: [] };
      default:
        return { ok: true };
    }
  });
}

/** A host whose two verbs are fakes. */
function host(overrides: Partial<AutostartActions> = {}): AutostartActions {
  return {
    readAutostartState: vi.fn(async () => ({ enabled: false, home: HOME, supported: true })),
    setAutostart: vi.fn(async (enabled: boolean) => ({ enabled, home: HOME, supported: true })),
    ...overrides,
  };
}

/** Mount the real registration under the real provider host. */
function mountPage(autostart?: AutostartActions): void {
  render(
    <LocaleProvider locale="en">
      <SettingsPageHost
        locale="en"
        scope={PAIR}
        onOpenConversation={() => undefined}
        {...(autostart === undefined ? {} : { autostart })}
      >
        {createElement(settingsPage.component, {} as PageProps)}
      </SettingsPageHost>
    </LocaleProvider>,
  );
}

/** Open the route the autostart block lives on. */
async function openEngineRoute(): Promise<void> {
  const nav = await screen.findByRole("navigation", { name: "Settings" });
  await userEvent.setup().click(within(nav).getByRole("button", { name: "Engine home" }));
}

beforeEach(() => {
  wire.invoke.mockReset();
  wire.on.mockClear();
  answerSettings();
});

describe("the desktop settings host's autostart seam", () => {
  it("draws the host's reading on the engine route", async () => {
    const autostart = host();
    mountPage(autostart);
    await openEngineRoute();

    const toggle = await screen.findByRole("switch", {
      name: "Start the schedule tick at login",
    });

    expect(autostart.readAutostartState).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(HOME)).toBeTruthy();
  });

  it("draws the unsupported reason and no switch", async () => {
    mountPage(
      host({
        readAutostartState: vi.fn(async () => ({
          enabled: false,
          home: "",
          supported: false,
          reason: 'Autostart is only implemented on Windows; this shell is running on "linux".',
        })),
      }),
    );
    await openEngineRoute();

    expect(await screen.findByTestId("settings-autostart-unsupported")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("draws the state the write answered with", async () => {
    const user = userEvent.setup();
    const set = vi.fn(async (enabled: boolean) => ({ enabled, home: HOME, supported: true }));
    mountPage(host({ setAutostart: set }));
    await openEngineRoute();

    await user.click(await screen.findByRole("switch"));

    expect(set).toHaveBeenCalledWith(true);
    await waitFor(() => {
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    });
  });

  it("quotes the rejection and keeps the switch on the read-back state", async () => {
    const user = userEvent.setup();
    mountPage(
      host({
        readAutostartState: vi.fn(async () => ({ enabled: true, home: HOME, supported: true })),
        setAutostart: vi.fn(async () => Promise.reject(new Error("Task Scheduler: access denied"))),
      }),
    );
    await openEngineRoute();

    await user.click(await screen.findByRole("switch"));

    expect(await screen.findByText("Task Scheduler: access denied")).toBeTruthy();
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  });

  it("offers no autostart block when the composition root has no port", async () => {
    mountPage();
    await openEngineRoute();

    // The host's own engine-home section is still the route body.
    expect(await screen.findByTestId("settings-route-engine")).toBeTruthy();
    expect(screen.queryByTestId("settings-autostart")).toBeNull();
  });
});
