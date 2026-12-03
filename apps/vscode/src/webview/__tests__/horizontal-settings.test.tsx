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

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { LocaleProvider, settingsPage, type PageDefinition, type PageProps } from "@haruyuki/ui";
import {
  readSettingsDrawing,
  SETTINGS_CONNECTABLE_PROVIDER,
  SETTINGS_CONNECT_VALUES,
  SETTINGS_HORIZONTAL_FIXTURE,
} from "@haruyuki/ui/testing";

import { resetWebviewApi } from "../bridge.js";
import { withSettingsHome } from "../settings-page-host.js";

/** One answered document: what it posted, and a way to answer one action. */
interface DocumentDouble {
  readonly posted: Record<string, unknown>[];
  answer(action: string, value: unknown): Promise<void>;
}

/**
 * Mount the real wrapper over a webview double and answer its first read.
 *
 * @returns the document recorder
 */
async function mountDocument(): Promise<DocumentDouble> {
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

  // The wrapper asks for the engine's agent list to choose between the guide and
  // the ordinary page; the fixture's one agent selects the ordinary page.
  await answerAction("readAgents", { ok: true, value: SETTINGS_HORIZONTAL_FIXTURE.agents });

  return { posted, answer: answerAction };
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

    expect(readSettingsDrawing(globalThis.document.body)).toEqual({
      page: true,
      scrollCount: 1,
      heading: "Providers",
      headingCount: 1,
      workspaceRoutes: ["Providers", "Engine home", "Manage agents"],
      providers: [
        {
          id: SETTINGS_HORIZONTAL_FIXTURE.providers[0]?.id,
          label: "Fixture Stored",
          state: "Stored configuration · Not checked by the host",
        },
        { id: SETTINGS_CONNECTABLE_PROVIDER.id, label: "Fixture Connectable", state: null },
      ],
      engineHomeCount: 0,
    });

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
