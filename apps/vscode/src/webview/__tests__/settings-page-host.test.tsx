/**
 * @vitest-environment jsdom
 *
 * The settings host-entry, drawn from the shell's real command route.
 *
 * The registry registers `withSettingsHome(settingsPage)`, so this file mounts
 * that same wrapper (not the page directly) and drives it through the posted
 * message family: the engine-home picker must be the grouped layout's engine
 * route body — not a strip above the page — and its native-settings entry points
 * must reach the host's action channel. The first-run route keeps working in the
 * same wrapper.
 *
 * The provider fixture is deliberately the same data the shared page's own test
 * uses: one stored provider and one connectable one. Both shells must draw that
 * one fixture the same way, so the assertions here name the same visible rows.
 */

import { createElement } from "react";

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider, settingsPage, type PageDefinition, type PageProps } from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import { withSettingsHome } from "../settings-page-host.js";

const provider = {
  id: "deepseek",
  displayName: "DeepSeek",
  fields: [{ key: "apiKey", secret: true, required: true }],
  configured: true,
  verification: "unchecked",
};

const connectable = {
  id: "openai-compatible",
  displayName: "OpenAI compatible",
  fields: [{ key: "baseUrl", secret: false, required: true }],
  configured: false,
  verification: "unchecked",
};

const agent = { id: "agent-a", name: "Memo" };

/** One answered document: what it posted, and helpers to answer its requests. */
interface DocumentDouble {
  readonly posted: Record<string, unknown>[];
  /** Answer the pending action of one name. */
  answer(action: string, value: unknown): Promise<void>;
  /** Answer the last pending home read. */
  answerHome(state: unknown): Promise<void>;
}

/** Mount the wrapper over a webview double and answer its first context read. */
async function mountDocument(agents: readonly unknown[] = [agent]): Promise<DocumentDouble> {
  const posted: Record<string, unknown>[] = [];

  (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
    postMessage: (message: unknown) => posted.push(message as Record<string, unknown>),
    getState: () => undefined,
    setState: () => undefined,
  });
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

  async function answerHome(state: unknown): Promise<void> {
    let request: Record<string, unknown> | undefined;

    await waitFor(() => {
      request = posted.find((message) => message["kind"] === "settings.home.read");
      expect(request).toBeDefined();
    });

    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: { kind: "settings.home.state", requestId: request?.["requestId"], state },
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

  // The wrapper asks for the engine's agent list to choose between the first-run
  // guide and the ordinary page. The document answers it as the host does.
  await answerAction("readAgents", { ok: true, value: agents });

  return { posted, answer: answerAction, answerHome };
}

afterEach(() => {
  cleanup();
  delete (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
  resetWebviewApi();
});

describe("the settings host entry", () => {
  it("draws the engine-home picker as the grouped layout's engine route", async () => {
    const document = await mountDocument();

    await document.answer("readProviders", { ok: true, value: [provider, connectable] });

    // The same fixture the shared page test uses draws the same stored row and
    // the same connectable row, inside the grouped layout.
    expect(await screen.findByText("DeepSeek")).toBeTruthy();
    expect(screen.getByRole("button", { name: "OpenAI compatible: Connect" })).toBeTruthy();

    // No host-owned strip sits above the page: the layout is the only page.
    expect(screen.getByTestId("settings-page")).toBeTruthy();
    expect(screen.queryByTestId("settings-home")).toBeNull();

    await userEvent.setup().click(screen.getByRole("button", { name: "Engine home" }));

    // The picker is inside the engine route, not beside the page.
    const engineRoute = await screen.findByTestId("settings-route-engine");
    expect(within(engineRoute).getByTestId("settings-home")).toBeTruthy();
    expect(screen.getAllByTestId("settings-home")).toHaveLength(1);

    await document.answerHome({
      current: { path: "/home/current", status: "ready" },
      standard: null,
    });

    expect(await screen.findByTestId("settings-home-current")).toBeTruthy();
  });

  it("reaches the editor's own settings through the native-setting action", async () => {
    const user = userEvent.setup();
    const document = await mountDocument();

    await document.answer("readProviders", { ok: true, value: [provider] });
    await user.click(await screen.findByRole("button", { name: "Engine home" }));
    await document.answerHome({
      current: { path: "/home/current", status: "ready" },
      standard: null,
    });

    await user.click(await screen.findByRole("button", { name: "Engine path" }));
    await user.click(screen.getByRole("button", { name: "Notifications" }));

    await waitFor(() => {
      expect(
        document.posted
          .filter((message) => message["action"] === "openNativeSetting")
          .map((message) => message["params"]),
      ).toEqual([{ key: "enginePath" }, { key: ["notifications", "enabled"].join(".") }]);
    });
  });

  it("keeps the first-run route when the engine has no agent", async () => {
    await mountDocument([]);

    expect(await screen.findByTestId("settings-first-run")).toBeTruthy();
    expect(screen.queryByTestId("settings-page")).toBeNull();
    expect(screen.queryByTestId("settings-home")).toBeNull();
  });
});
