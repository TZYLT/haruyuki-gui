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

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LocaleProvider,
  SettingsPage,
  SettingsPageProvider,
  settingsPage,
  type AgentRow,
  type PageDefinition,
  type PageProps,
  type ProviderRow,
  type SettingsMainActions,
} from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import { ROUTE_READ_TIMEOUT_MS, withSettingsHome } from "../settings-page-host.js";

const provider: ProviderRow = {
  id: "deepseek",
  displayName: "DeepSeek",
  fields: [{ key: "apiKey", secret: true, required: true }],
  configured: true,
  verification: "unchecked",
};

const connectable: ProviderRow = {
  id: "openai-compatible",
  displayName: "OpenAI compatible",
  fields: [{ key: "baseUrl", secret: false, required: true }],
  configured: false,
  verification: "unchecked",
};

const agent: AgentRow = { id: "agent-a", name: "Memo" };

/**
 * The settings verbs the shared page reads on one route.
 *
 * Only the provider read is reached by these cases; the rest are present because
 * the page's contract requires them, and each is a stub that would fail loudly
 * if a route this file does not select started calling it.
 */
function mainActions(): SettingsMainActions {
  const unused = async () => {
    throw new Error("this route was not selected");
  };

  const actions: SettingsMainActions = {
    readProviders: vi.fn(async () => ({ ok: true as const, value: [provider, connectable] })),
    connectProvider: unused,
    disconnectProvider: unused,
    readModels: unused,
    readAgents: vi.fn(async () => ({ ok: true as const, value: [agent] })),
    createAgent: unused,
    readAllowAllNotice: unused,
    dismissAllowAllNotice: unused,
    readSession: unused,
    writeCwd: unused,
    writeToolset: unused,
    writePermissionMode: unused,
    openComposer: vi.fn(),
  };

  return actions;
}

/** One answered document: what it posted, and helpers to answer its requests. */
interface DocumentDouble {
  readonly posted: Record<string, unknown>[];
  /** Mount the registry's real settings entry over this double. */
  mount(): void;
  /** Answer the last pending action of one name. */
  answer(action: string, value: unknown): Promise<void>;
  /** Fail the last pending action of one name, as the host does. */
  fail(action: string, message: string): Promise<void>;
  /** Answer the last pending home read. */
  answerHome(state: unknown): Promise<void>;
}

/** One message the host would post into the document. */
function dispatchMessage(data: Record<string, unknown>): void {
  globalThis.dispatchEvent(new MessageEvent("message", { data }));
}

/**
 * The webview double the wrapper talks to.
 *
 * Mounting is separate from creating the double because one case has to observe
 * the checking state before the wrapper hears anything: answering first would
 * settle the route before the state under test was drawn.
 *
 * @returns the double, ready to mount
 */
function documentDouble(): DocumentDouble {
  const posted: Record<string, unknown>[] = [];

  (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
    postMessage: (message: unknown) => posted.push(message as Record<string, unknown>),
    getState: () => undefined,
    setState: () => undefined,
  });
  resetWebviewApi();

  function lastAction(action: string): Record<string, unknown> | undefined {
    return posted.findLast(
      (message) => message["kind"] === "settings.action" && message["action"] === action,
    );
  }

  async function waitForAction(action: string): Promise<Record<string, unknown>> {
    let request: Record<string, unknown> | undefined;

    await waitFor(() => {
      request = lastAction(action);
      expect(request).toBeDefined();
    });

    if (request === undefined) throw new Error(`no ${action} request was posted`);

    return request;
  }

  async function answerAction(action: string, value: unknown): Promise<void> {
    const request = await waitForAction(action);

    act(() => {
      dispatchMessage({
        kind: "settings.action.result",
        requestId: request["requestId"],
        value,
      });
    });
  }

  async function failAction(action: string, message: string): Promise<void> {
    const request = await waitForAction(action);

    act(() => {
      dispatchMessage({
        kind: "settings.action.failed",
        requestId: request["requestId"],
        message,
      });
    });
  }

  async function answerHome(state: unknown): Promise<void> {
    let request: Record<string, unknown> | undefined;

    await waitFor(() => {
      request = posted.findLast((message) => message["kind"] === "settings.home.read");
      expect(request).toBeDefined();
    });

    act(() => {
      dispatchMessage({
        kind: "settings.home.state",
        requestId: request?.["requestId"],
        state,
      });
    });
  }

  return {
    posted,
    mount(): void {
      const HostPage = withSettingsHome(settingsPage as PageDefinition);

      render(
        <LocaleProvider locale="en">
          {createElement(HostPage.component, {} as PageProps)}
        </LocaleProvider>,
      );
    },
    answer: answerAction,
    fail: failAction,
    answerHome,
  };
}

/** Mount the wrapper over a webview double and answer its first agent read. */
async function mountDocument(agents: readonly unknown[] = [agent]): Promise<DocumentDouble> {
  const document = documentDouble();
  document.mount();

  // The wrapper asks for the engine's agent list to choose between the first-run
  // guide and the ordinary page. The document answers it as the host does.
  await document.answer("readAgents", { ok: true, value: agents });

  return document;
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
    // The guide's slot is a first-run route body; it must not also leak into the
    // ordinary grouped page.
    expect(screen.queryByTestId("settings-first-run-engine-home")).toBeNull();

    await document.answerHome({
      current: { path: "/home/current", status: "ready" },
      standard: null,
    });

    expect(await screen.findByTestId("settings-home-current")).toBeTruthy();
  });

  it("draws the same state as a provider-only mount of the shared page", async () => {
    const document = await mountDocument();

    await document.answer("readProviders", { ok: true, value: [provider, connectable] });

    const vscodeEntry = await screen.findByTestId("settings-page");

    // The exchange above is this shell's real entry. The second mount is the
    // shape the desktop host uses: the same shared page under one provider with
    // the same data. One fixture, one expected state, both paths.
    expect(within(vscodeEntry).getByText("DeepSeek")).toBeTruthy();
    expect(
      within(vscodeEntry).getByRole("button", { name: "OpenAI compatible: Connect" }),
    ).toBeTruthy();

    const desktopEntry = render(
      <LocaleProvider locale="en">
        <SettingsPageProvider
          value={{ actions: { main: mainActions() }, scope: null, generation: 0 }}
        >
          <SettingsPage />
        </SettingsPageProvider>
      </LocaleProvider>,
    );
    const desktopRoot = await within(desktopEntry.container).findByTestId("settings-page");

    expect(within(desktopRoot).getByText("DeepSeek")).toBeTruthy();
    expect(
      within(desktopRoot).getByRole("button", { name: "OpenAI compatible: Connect" }),
    ).toBeTruthy();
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
    // The guide also carries this shell's native home controls, so a reader whose
    // engine never produced an agent still has the recovery entry.
    expect(screen.getByTestId("settings-home")).toBeTruthy();
    expect(screen.getByTestId("settings-first-run-engine-home")).toBeTruthy();
  });

  it("adopts the terminal home from inside the first-run guide", async () => {
    const user = userEvent.setup();
    const document = await mountDocument([]);

    const guide = await screen.findByTestId("settings-first-run");

    await document.answerHome({
      current: { path: "/home/current", status: "ready" },
      standard: { path: "/home/terminal", status: "ready", isCurrent: false, adoptable: true },
    });

    expect(await within(guide).findByTestId("settings-home-current")).toBeTruthy();
    await user.click(within(guide).getByTestId("settings-home-adopt-standard"));

    // The real action reached the host, not a button that only changes local
    // state: the adoption request names the candidate the host reported.
    await waitFor(() => {
      expect(
        document.posted
          .filter((message) => message["kind"] === "settings.home.adopt")
          .map((message) => message["home"]),
      ).toEqual(["/home/terminal"]);
    });
  });

  it("opens the native home picker and the editor's engine-path setting from the guide", async () => {
    const user = userEvent.setup();
    const document = await mountDocument([]);

    const guide = await screen.findByTestId("settings-first-run");

    await document.answerHome({
      current: { path: "/home/current", status: "ready" },
      standard: null,
    });

    await user.click(within(guide).getByTestId("settings-home-choose"));
    // The editor setting entry is a host surface rather than an engine verb, so
    // it stays usable while the home picker is waiting on its answer.
    await user.click(within(guide).getByTestId("settings-home-native-enginePath"));

    await waitFor(() => {
      expect(document.posted.some((message) => message["kind"] === "settings.home.choose")).toBe(
        true,
      );
      expect(
        document.posted
          .filter((message) => message["action"] === "openNativeSetting")
          .map((message) => message["params"]),
      ).toEqual([{ key: "enginePath" }]);
    });
  });

  it("sends an unreadable agent list to the ordinary settings Engine path", async () => {
    const user = userEvent.setup();
    const document = documentDouble();
    document.mount();

    // The host refuses the agent read, which is the shape a disconnected engine
    // without a configured path reports. The guide is not where the reader may
    // land: it has no pair and no page route out of setup.
    await document.fail("readAgents", "The engine is not ready.");

    expect(await screen.findByTestId("settings-page")).toBeTruthy();
    expect(screen.queryByTestId("settings-first-run")).toBeNull();
    // A refusal is an answer, not a bounded wait: the failure notice belongs to a
    // request that never answered.
    expect(screen.queryByTestId("settings-route-failure")).toBeNull();

    await user.click(await screen.findByRole("button", { name: "Engine home" }));

    const engineRoute = await screen.findByTestId("settings-route-engine");
    expect(within(engineRoute).getByTestId("settings-home")).toBeTruthy();
  });

  it("bounds the checking state and reports an explicit failure", async () => {
    vi.useFakeTimers();

    try {
      const document = documentDouble();
      document.mount();

      // One agent read is in flight and nothing has answered: this is the
      // forever spinner the reader saw when the engine never finished starting.
      expect(screen.getByText("Loading")).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(ROUTE_READ_TIMEOUT_MS);
      });

      expect(screen.getByTestId("settings-route-failure")).toBeTruthy();
      expect(screen.getByTestId("settings-page")).toBeTruthy();

      // The notice carries a retry verb and asks the host again rather than
      // leaving the reader with a dead sentence.
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(document.posted.filter((message) => message["action"] === "readAgents")).toHaveLength(
        2,
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
