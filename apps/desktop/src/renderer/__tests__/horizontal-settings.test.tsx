// @vitest-environment jsdom
/**
 * The grouped settings page, from the desktop's real entry, against the same
 * fixture the editor entry uses.
 *
 * What this file adds to the shell's own settings cases
 *   The renderer's real registration is mounted under the real provider host
 *   (`SettingsPageHost`), the shared catalogue is answered through the real
 *   settings action channel, and the document is read with `readSettingsDrawing`
 *   from `@haruyuki/ui/testing`. The editor regression reads its document with
 *   the same function and compares against the same expectation, so a shell that
 *   drifts from the grouped layout fails on the shared value rather than on a
 *   desktop-local snapshot.
 *
 * Why the page component is mounted as the child
 *   In the application the provider wraps the frame, and the frame mounts the
 *   registered `settingsPage` component. Mounting that same registered component
 *   below the same provider is the real entry minus the frame's tab strip, which
 *   this page does not read.
 *
 * The chain a case walks
 *   page -> `bridge:control.settings.invoke` -> main-process answer -> the body's
 *   own state -> the shared layout -> the visible row.
 */

import { createElement } from "react";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider, SettingsFirstRunSurface, type PageProps } from "@haruyuki/ui";
import {
  readSettingsDrawing,
  SETTINGS_CONNECTABLE_PROVIDER,
  SETTINGS_CONNECT_VALUES,
  SETTINGS_HORIZONTAL_DRAWING,
  SETTINGS_HORIZONTAL_FIXTURE,
} from "@haruyuki/ui/testing";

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
const PAIR = { agentId: "agent-fixture", conversationId: "conversation-fixture" };

/** The one settings action of one invoke call. */
function actionOf(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null || !("action" in payload)) return null;
  const action = (payload as { action?: unknown }).action;

  return typeof action === "string" ? action : null;
}

/**
 * Answer the settings channel from the shared fixture.
 *
 * The engine's own state is what the main process would answer with: the
 * catalogue read, the connected catalogue a write returns, and the agent list
 * the page's route reads.
 */
function answerSettings(): void {
  wire.invoke.mockImplementation(async (channel: string, payload?: unknown) => {
    if (channel !== "bridge:control.settings.invoke") {
      // The engine-home route's port answers its own channel; a refusal keeps the
      // section in its explicit failure arm without inventing an engine.
      return { ok: false, reason: "read-failed", detail: "no engine in this case" };
    }

    switch (actionOf(payload)) {
      case "context":
        return { scope: PAIR, generation: 1 };
      case "readAgents":
        return { ok: true, value: SETTINGS_HORIZONTAL_FIXTURE.agents };
      case "readProviders":
        return { ok: true, value: SETTINGS_HORIZONTAL_FIXTURE.providers };
      case "connectProvider":
        return { ok: true, value: SETTINGS_HORIZONTAL_FIXTURE.connected };
      case "readModels":
        return { ok: true, value: SETTINGS_HORIZONTAL_FIXTURE.models };
      default:
        return { ok: true };
    }
  });
}

/** Mount the shared first-run guide under the real provider host. */
function mountFirstRun(): void {
  render(
    <LocaleProvider locale="en">
      <SettingsPageHost locale="en" scope={PAIR} onOpenConversation={() => undefined}>
        <SettingsFirstRunSurface />
      </SettingsPageHost>
    </LocaleProvider>,
  );
}

/** Mount the real registration under the real provider host. */
function mountPage(): void {
  render(
    <LocaleProvider locale="en">
      <SettingsPageHost locale="en" scope={PAIR} onOpenConversation={() => undefined}>
        {createElement(settingsPage.component, {} as PageProps)}
      </SettingsPageHost>
    </LocaleProvider>,
  );
}

beforeEach(() => {
  wire.invoke.mockReset();
  wire.on.mockClear();
  answerSettings();
});

describe("the desktop shell's grouped settings entry", () => {
  it("draws the shared catalogue as the one grouped body", async () => {
    mountPage();

    await waitFor(() => {
      expect(screen.getByTestId("settings-main-provider-fixture-stored")).toBeTruthy();
    });

    expect(readSettingsDrawing(globalThis.document.body)).toEqual(SETTINGS_HORIZONTAL_DRAWING);
  });

  it("connects the fixture provider and draws the catalogue the host answered with", async () => {
    const user = userEvent.setup();
    mountPage();

    const toggle = await screen.findByRole("button", { name: "Fixture Connectable: Connect" });

    await user.click(toggle);
    await user.type(screen.getByLabelText("Base URL"), SETTINGS_CONNECT_VALUES.baseUrl);
    await user.click(screen.getByRole("button", { name: "Connect" }));

    // The main process receives one provider write with the typed values.
    await waitFor(() => {
      const call = wire.invoke.mock.calls.find(
        ([channel, payload]) =>
          channel === "bridge:control.settings.invoke" && actionOf(payload) === "connectProvider",
      );

      expect(call?.[1]).toMatchObject({
        action: "connectProvider",
        request: { providerId: SETTINGS_CONNECTABLE_PROVIDER.id, fields: SETTINGS_CONNECT_VALUES },
      });
    });

    // The answer's catalogue is the read-back: the connectable row is stored now.
    await waitFor(() => {
      expect(screen.getByTestId("settings-main-provider-fixture-connectable-state")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Fixture Connectable: Connect" })).toBeNull();

    expect(readSettingsDrawing(globalThis.document.body).providers[1]).toEqual({
      id: SETTINGS_CONNECTABLE_PROVIDER.id,
      label: "Fixture Connectable",
      state: "Stored configuration · Not checked by the host",
    });
  });

  it("draws exactly one engine home inside the grouped engine route", async () => {
    const user = userEvent.setup();
    mountPage();

    await user.click(await screen.findByRole("button", { name: "Engine home" }));

    await screen.findByTestId("settings-route-engine");
    const drawing = readSettingsDrawing(globalThis.document.body);

    // One engine home, as the route's body, and one route title: the layout owns
    // the heading and the host body owns no second title.
    expect(drawing.engineHomeCount).toBe(1);
    expect(drawing.heading).toBe("Engine home");
    expect(drawing.headingCount).toBe(1);
    expect(drawing.scrollCount).toBe(1);
  });
});

describe("the desktop shell's first-run route", () => {
  it("draws the guide without adding a second engine-home location", async () => {
    mountFirstRun();

    // The guide is the setup surface, not the grouped page, and the desktop host
    // supplies no guide-only home slot: its one engine-home location stays inside
    // the grouped layout's Engine route.
    expect(await screen.findByTestId("settings-first-run")).toBeTruthy();
    expect(await screen.findByTestId("settings-main-first-run")).toBeTruthy();
    expect(screen.queryByTestId("settings-page")).toBeNull();
    expect(screen.queryByTestId("settings-first-run-engine-home")).toBeNull();
    expect(screen.queryByTestId("settings-home")).toBeNull();
  });
});
