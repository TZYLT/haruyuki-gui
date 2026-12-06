/**
 * @vitest-environment jsdom
 *
 * The settings page's autostart switch, drawn through the shell's real wrapper.
 *
 * The shared section is already proven where it lives; what this file pins is
 * the VS Code injection: the page asks the host route for the current home's
 * login item, draws the reading the host answers with, and sends the state the
 * reader asked for back as the write verb's parameters. Nothing here reaches a
 * Task Scheduler -- the answer is a message, not a machine call.
 */

import { createElement } from "react";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  LocaleProvider,
  SettingsPage,
  settingsPage,
  type AgentRow,
  type PageDefinition,
  type PageProps,
  type ProviderRow,
  type SettingsMainActions,
} from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import { withSettingsHome } from "../settings-page-host.js";

const provider: ProviderRow = {
  id: "deepseek",
  displayName: "DeepSeek",
  fields: [{ key: "apiKey", secret: true, required: true }],
  configured: true,
  verification: "unchecked",
};

const agent: AgentRow = { id: "agent-a", name: "Memo" };

/** The plan's sentence for a query that failed, quoted from the core module. */
const QUERY_FAILED =
  'The task query for "Haruyuki Schedule Tick 0123" failed with exit code 1 and the shell cannot tell whether the task exists. The command reported: Access is denied.';

/** The plan's sentence for a same-name task that runs another launcher. */
const FOREIGN =
  'Task "Haruyuki Schedule Tick 0123" runs "C:\\old\\launcher.vbs" instead of "C:\\new\\launcher.vbs". The shell will not delete a task it cannot prove it wrote; remove it by hand if it is stale.';

/** The engine actions the page's default route reads. */
function mainActions(): SettingsMainActions {
  const unused = async () => {
    throw new Error("this route was not selected");
  };

  return {
    readProviders: async () => ({ ok: true as const, value: [provider] }),
    connectProvider: unused,
    disconnectProvider: unused,
    readModels: unused,
    readAgents: async () => ({ ok: true as const, value: [agent] }),
    createAgent: unused,
    readAllowAllNotice: unused,
    dismissAllowAllNotice: unused,
    readSession: unused,
    writeCwd: unused,
    writeToolset: unused,
    writePermissionMode: unused,
    openComposer: () => undefined,
  };
}

/** The webview double the wrapper talks to. */
interface DocumentDouble {
  readonly posted: Record<string, unknown>[];
  mount(): void;
  /** Answer the last pending action of one name. */
  answer(action: string, value: unknown): Promise<void>;
}

/** @returns a double with a fake `acquireVsCodeApi` */
function documentDouble(): DocumentDouble {
  const posted: Record<string, unknown>[] = [];

  (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
    postMessage: (message: unknown) => posted.push(message as Record<string, unknown>),
    getState: () => undefined,
    setState: () => undefined,
  });
  resetWebviewApi();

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
    async answer(action: string, value: unknown): Promise<void> {
      let request: Record<string, unknown> | undefined;

      await waitFor(() => {
        request = posted.findLast(
          (message) => message["kind"] === "settings.action" && message["action"] === action,
        );
        expect(request).toBeDefined();
      });

      act(() => {
        globalThis.dispatchEvent(
          new MessageEvent("message", {
            data: { kind: "settings.action.result", requestId: request?.["requestId"], value },
          }),
        );
      });
    },
  };
}

afterEach(() => {
  cleanup();
  delete (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
  resetWebviewApi();
});

describe("the settings page's autostart switch", () => {
  it("reads the current home's login item and sends the state the reader asked for", async () => {
    const document = documentDouble();
    document.mount();

    // The wrapper's own route check, then the default route's provider read.
    await document.answer("readAgents", { ok: true, value: [agent] });
    await document.answer("readProviders", { ok: true, value: [{ ...provider }] });

    fireEvent.click(await screen.findByRole("button", { name: "Engine home" }));

    await document.answer("readAutostartState", {
      enabled: false,
      home: "C:\\engine\\home",
      supported: true,
      state: "absent",
    });

    expect(await screen.findByTestId("settings-autostart-state")).toBeTruthy();
    expect(screen.getByTestId("settings-autostart-state").textContent).toContain(
      "no task is registered for this home",
    );
    expect(screen.getByTestId("settings-autostart-toggle")).toBeTruthy();
    expect(screen.queryByTestId("settings-autostart-unsupported")).toBeNull();

    fireEvent.click(screen.getByTestId("settings-autostart-toggle"));

    const write = await waitFor(() => {
      const request = document.posted.findLast((message) => message["action"] === "setAutostart");

      expect(request).toBeDefined();

      return request;
    });

    expect(write?.["params"]).toEqual({ enabled: true });

    await document.answer("setAutostart", {
      enabled: true,
      home: "C:\\engine\\home",
      supported: true,
      state: "registered",
    });

    await waitFor(() => {
      expect(screen.getByTestId("settings-autostart-state").textContent).toContain(
        "the task for this home is registered",
      );
    });
  });

  it("carries the machine state across the wire and does not draw a failed query as a missing task", async () => {
    const document = documentDouble();
    document.mount();

    await document.answer("readAgents", { ok: true, value: [agent] });
    await document.answer("readProviders", { ok: true, value: [{ ...provider }] });

    fireEvent.click(await screen.findByRole("button", { name: "Engine home" }));

    await document.answer("readAutostartState", {
      enabled: false,
      home: "C:\\engine\\home",
      supported: true,
      state: "unknown",
      reason: QUERY_FAILED,
    });

    const meta = await screen.findByTestId("settings-autostart-state");

    expect(meta.getAttribute("data-state")).toBe("unknown");
    expect(meta.textContent).not.toContain("no task is registered");
    expect(meta.textContent).toContain("cannot tell whether the task is registered");
    expect(screen.getByTestId("settings-autostart-reason").textContent).toContain(QUERY_FAILED);
  });

  it("draws a stale same-name task as not this home's registration", async () => {
    const document = documentDouble();
    document.mount();

    await document.answer("readAgents", { ok: true, value: [agent] });
    await document.answer("readProviders", { ok: true, value: [{ ...provider }] });

    fireEvent.click(await screen.findByRole("button", { name: "Engine home" }));

    await document.answer("readAutostartState", {
      enabled: false,
      home: "C:\\engine\\home",
      supported: true,
      state: "stale",
      reason: FOREIGN,
    });

    const meta = await screen.findByTestId("settings-autostart-state");

    expect(meta.getAttribute("data-state")).toBe("stale");
    expect(meta.textContent).toContain("runs another launcher");
    expect(meta.textContent).not.toContain("no task is registered");
  });

  it("draws the host's unsupported answer without offering the switch", async () => {
    const document = documentDouble();
    document.mount();

    await document.answer("readAgents", { ok: true, value: [agent] });
    await document.answer("readProviders", { ok: true, value: [{ ...provider }] });

    fireEvent.click(await screen.findByRole("button", { name: "Engine home" }));

    await document.answer("readAutostartState", {
      enabled: false,
      home: "",
      supported: false,
      reason: "Autostart is only implemented on Windows.",
    });

    expect(await screen.findByTestId("settings-autostart-unsupported")).toBeTruthy();
    expect(screen.queryByTestId("settings-autostart-toggle")).toBeNull();
    expect(screen.getByTestId("settings-autostart-reason").textContent).toContain(
      "only implemented on Windows",
    );
  });
});
