/**
 * @vitest-environment jsdom
 *
 * The grouped settings page, from the editor's real entry, against the same
 * fixture the desktop entry uses.
 *
 * What this file adds to the shell's own settings cases
 *   The real registration route (`withSettingsHome(settingsPage)`) is mounted,
 *   the shared catalogue is answered through the posted-action channel, and the
 *   document is then read with `readSettingsDrawing` from `@haruyuki/ui/testing`.
 *   The desktop regression reads its document with the same function and compares
 *   against the same expectation, so the two shells cannot pass while drawing
 *   different grouped bodies.
 *
 * The chain a case walks
 *   page -> posted `settings.action` -> host answer -> the route's own state ->
 *   the shared layout -> the visible row. A write is proven by the catalogue it
 *   answered with being the one now drawn, not by a call count alone.
 */

import { createElement } from "react";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider, settingsPage, type PageDefinition, type PageProps } from "@haruyuki/ui";
import {
  readSettingsDrawing,
  SETTINGS_CONNECTABLE_PROVIDER,
  SETTINGS_CONNECT_VALUES,
  SETTINGS_HORIZONTAL_DRAWING,
  SETTINGS_HORIZONTAL_FIXTURE,
} from "@haruyuki/ui/testing";

import { resetWebviewApi } from "../bridge.js";
import { ROUTE_READ_TIMEOUT_MS, withSettingsHome } from "../settings-page-host.js";

/** One answered document: what it posted, and a way to answer one action. */
interface DocumentDouble {
  readonly posted: Record<string, unknown>[];
  answer(action: string, value: unknown): Promise<void>;
}

/**
 * The drawing this shell is expected to produce.
 *
 * The editor injects the hook configuration group (and the MCP server group,
 * which the navigation reader does not count), so its workspace column offers
 * one more route than the shared drawing the desktop bridge still produces. The
 * delta is written out here rather than folded into the shared expectation,
 * because the shared value is the desktop shell's until its own bridge injects
 * the same groups; every other field is still read from it.
 */
const EDITOR_DRAWING = {
  ...SETTINGS_HORIZONTAL_DRAWING,
  workspaceRoutes: [...SETTINGS_HORIZONTAL_DRAWING.workspaceRoutes, "Hooks"],
};

/**
 * Mount the real wrapper over a webview double and answer its first read.
 *
 * @returns the document recorder
 */
async function setupDocument(): Promise<DocumentDouble> {
  const posted: Record<string, unknown>[] = [];

  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage: (message: unknown) => posted.push(message as Record<string, unknown>),
    getState: () => undefined,
    setState: () => undefined,
  }));
  resetWebviewApi();

  async function answerAction(action: string, value: unknown): Promise<void> {
    let request: Record<string, unknown> | undefined;

    await waitFor(() => {
      request = posted.find(
        (message) => message["kind"] === "settings.action" && message["action"] === action,
      );
      expect(request).toBeDefined();
    });

    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "settings.action.result",
            requestId: request?.["requestId"],
            value,
          },
        }),
      );
    });
  }

  const HostPage = withSettingsHome(settingsPage as PageDefinition);

  render(
    <LocaleProvider locale="en">
      {createElement(HostPage.component, {} as PageProps)}
    </LocaleProvider>,
  );

  return { posted, answer: answerAction };
}

/**
 * Mount the real wrapper and select the ordinary page with the fixture's agent.
 *
 * @returns the document recorder
 */
async function mountDocument(): Promise<DocumentDouble> {
  const panel = await setupDocument();

  // The wrapper asks for the engine's agent list to choose between the guide and
  // the ordinary page; the fixture's one agent selects the ordinary page.
  await panel.answer("readAgents", { ok: true, value: SETTINGS_HORIZONTAL_FIXTURE.agents });

  return panel;
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
});

describe("the editor shell's grouped settings entry", () => {
  it("draws the shared catalogue as the one grouped body", async () => {
    const panel = await mountDocument();

    await panel.answer("readProviders", {
      ok: true,
      value: SETTINGS_HORIZONTAL_FIXTURE.providers,
    });

    await waitFor(() => {
      expect(screen.getByTestId("settings-main-provider-fixture-stored")).toBeTruthy();
    });

    expect(readSettingsDrawing(globalThis.document.body)).toEqual(EDITOR_DRAWING);

    // The engine-home route body is the one place this shell contributes native
    // controls, and it is not drawn beside the provider route.
    expect(screen.queryByTestId("settings-home")).toBeNull();
  });

  it("connects the fixture provider and draws the catalogue the host answered with", async () => {
    const user = userEvent.setup();
    const panel = await mountDocument();

    await panel.answer("readProviders", {
      ok: true,
      value: SETTINGS_HORIZONTAL_FIXTURE.providers,
    });

    const toggle = await screen.findByRole("button", { name: "Fixture Connectable: Connect" });

    await user.click(toggle);
    await user.type(screen.getByLabelText("Base URL"), SETTINGS_CONNECT_VALUES.baseUrl);
    await user.click(screen.getByRole("button", { name: "Connect" }));

    // The host receives the provider and the typed values under one action; the
    // page never sends a capability or a home with them.
    await waitFor(() => {
      const request = panel.posted.find(
        (message) =>
          message["kind"] === "settings.action" && message["action"] === "connectProvider",
      );

      expect(request?.["params"]).toEqual({
        providerId: SETTINGS_CONNECTABLE_PROVIDER.id,
        fields: { ...SETTINGS_CONNECT_VALUES },
      });
    });

    await panel.answer("connectProvider", {
      ok: true,
      value: SETTINGS_HORIZONTAL_FIXTURE.connected,
    });

    // The answer's catalogue is the read-back: the connectable row is stored now,
    // and the row is drawn from the host's data rather than from the click.
    await waitFor(() => {
      expect(screen.getByTestId("settings-main-provider-fixture-connectable-state")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Fixture Connectable: Connect" })).toBeNull();

    const drawing = readSettingsDrawing(globalThis.document.body);
    expect(drawing.providers[1]).toEqual({
      id: SETTINGS_CONNECTABLE_PROVIDER.id,
      label: "Fixture Connectable",
      state: "Stored configuration · Not checked by the host",
    });
  });

  it("draws exactly one engine home inside the grouped engine route", async () => {
    const user = userEvent.setup();
    const panel = await mountDocument();

    await panel.answer("readProviders", {
      ok: true,
      value: SETTINGS_HORIZONTAL_FIXTURE.providers,
    });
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

describe("the editor shell's first-run route", () => {
  it("draws the host's engine-home controls inside the guide, once, and reaches the native setting", async () => {
    const user = userEvent.setup();
    const panel = await setupDocument();

    // The engine reports no agent, so the wrapper draws the setup guide rather
    // than the grouped page.
    await panel.answer("readAgents", { ok: true, value: [] });

    const guide = await screen.findByTestId("settings-first-run");

    expect(screen.queryByTestId("settings-page")).toBeNull();
    // The host's recovery controls are the guide's own section, not a strip that
    // also exists on the ordinary page: the two are never mounted together.
    const engineHome = within(guide).getByTestId("settings-first-run-engine-home");

    expect(within(engineHome).getByTestId("settings-home")).toBeTruthy();
    expect(screen.getAllByTestId("settings-home")).toHaveLength(1);
    // The guide's own setup body is still drawn below the host section.
    expect(within(guide).getByTestId("settings-main-first-run")).toBeTruthy();

    // A reader whose engine has no agent keeps the native setting entry the
    // shell used to draw beside the guide.
    await user.click(within(engineHome).getByTestId("settings-home-native-enginePath"));

    await waitFor(() => {
      const request = panel.posted.find(
        (message) =>
          message["kind"] === "settings.action" && message["action"] === "openNativeSetting",
      );

      expect(request?.["params"]).toEqual({ key: "enginePath" });
    });
  });

  it("stops waiting for the agent list after the bound and offers the ordinary page", async () => {
    vi.useFakeTimers();

    try {
      const panel = await setupDocument();

      // The host never answers the agent list. A page that waited forever would
      // be the spinner a reader experiences as a hang.
      await act(async () => {
        vi.advanceTimersByTime(ROUTE_READ_TIMEOUT_MS);
        await Promise.resolve();
      });

      // The ordinary page is drawn with an explicit notice naming what could not
      // be read, and its Engine route is the repair path a home change needs.
      expect(screen.getByTestId("settings-route-failure")).toBeTruthy();
      expect(screen.getByText("The settings could not be read.")).toBeTruthy();
      expect(screen.getByTestId("settings-page")).toBeTruthy();

      const before = panel.posted.filter((message) => message["action"] === "readAgents").length;

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      await act(async () => {
        vi.advanceTimersByTime(0);
        await Promise.resolve();
      });

      // The retry starts a fresh check rather than trusting the wait that
      // expired; the host's answer then selects the ordinary page normally.
      const retried = panel.posted.filter((message) => message["action"] === "readAgents");

      expect(retried.length).toBe(before + 1);

      act(() => {
        globalThis.dispatchEvent(
          new MessageEvent("message", {
            data: {
              kind: "settings.action.result",
              requestId: retried.at(-1)?.["requestId"],
              value: { ok: true, value: SETTINGS_HORIZONTAL_FIXTURE.agents },
            },
          }),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.queryByTestId("settings-route-failure")).toBeNull();
      expect(screen.getByTestId("settings-page")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
