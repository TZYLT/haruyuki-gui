/** @vitest-environment jsdom
 *
 * The settings document's action bridge and its first-run route.
 *
 * The action bridge is one object the shared bodies call without knowing there
 * is a process boundary. The route is the host's choice between the first-run
 * guide and the ordinary settings body. Both are exercised through a document
 * that posts real messages, because the bug this file guards was an event
 * listener swallowing another hook's answer.
 */

import { createElement } from "react";

import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { settingsPage, type PageDefinition, type PageProps } from "@haruyuki/ui";

import { resetWebviewApi } from "../../webview/bridge.js";
import { useSettingsBridge, withSettingsHome } from "../../webview/settings-page-host.js";

describe("the document's engine action bridge", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
    resetWebviewApi();
  });

  it("reads the pair, sends one action, and returns the host's value", async () => {
    const posted: unknown[] = [];
    (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => posted.push(message),
      getState: () => undefined,
      setState: () => undefined,
    });
    resetWebviewApi();

    const { result } = renderHook(() => useSettingsBridge());

    await waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    const contextRequest = posted[0] as { requestId: string };
    expect(contextRequest).toMatchObject({ kind: "settings.context.read" });

    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "settings.context",
            requestId: contextRequest.requestId,
            scope: { agentId: "agent-a", conversationId: "conversation-a" },
            generation: 2,
          },
        }),
      );
    });

    expect(result.current.injection.scope).toEqual({
      agentId: "agent-a",
      conversationId: "conversation-a",
    });
    expect(result.current.injection.generation).toBe(2);

    let reading: unknown;

    await act(async () => {
      const promise = result.current.injection.actions.main.readProviders();
      await waitFor(() => {
        expect(posted).toHaveLength(2);
      });

      const action = posted[1] as { requestId: string; action: string };
      expect(action).toMatchObject({ kind: "settings.action", action: "readProviders" });

      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "settings.action.result",
            requestId: action.requestId,
            value: { ok: true, value: [] },
          },
        }),
      );

      reading = await promise;
    });

    expect(reading).toEqual({ ok: true, value: [] });
  });

  it("refuses recall stamped for a generation this document no longer draws", async () => {
    const posted: unknown[] = [];
    (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => posted.push(message),
      getState: () => undefined,
      setState: () => undefined,
    });
    resetWebviewApi();

    const { result } = renderHook(() => useSettingsBridge());

    await waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    const contextRequest = posted[0] as { requestId: string };
    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "settings.context",
            requestId: contextRequest.requestId,
            scope: { agentId: "agent-a", conversationId: "conversation-a" },
            generation: 4,
          },
        }),
      );
    });

    const scope = { agentId: "agent-a", conversationId: "conversation-a" };
    const recall = result.current.injection.actions.recall;

    if (recall === undefined) throw new Error("the recall actions are not wired");

    const stale = await recall.read(scope, 3);

    // The old stamp is refused before a request leaves; a page shown the new
    // context can retry with generation 4 and only then reach the host.
    expect(stale).toEqual({
      ok: false,
      error: { code: "READ_FAILED", message: "The settings action failed." },
    });
    expect(posted).toHaveLength(1);

    await act(async () => {
      const promise = recall.read(scope, 4);
      await waitFor(() => expect(posted).toHaveLength(2));

      const action = posted[1] as { requestId: string; params: { generation: number } };
      expect(action.params.generation).toBe(4);

      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "settings.action.result",
            requestId: action.requestId,
            value: { ok: true, enabled: false, status: null },
          },
        }),
      );

      await promise;
    });
  });

  it("carries the first-run hand-off through the same action channel", async () => {
    const posted: unknown[] = [];
    (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => posted.push(message),
      getState: () => undefined,
      setState: () => undefined,
    });
    resetWebviewApi();

    const { result } = renderHook(() => useSettingsBridge());

    act(() => {
      result.current.injection.actions.main.openComposer({ agentId: "agent-created" });
    });

    // The shared first-run surface calls this same object. The host, not the
    // document, owns the panel it opens; the bridge only names the agent.
    expect(posted).toContainEqual(
      expect.objectContaining({
        kind: "settings.action",
        action: "openComposer",
        params: { agentId: "agent-created" },
      }),
    );
  });
});

describe("the normal settings entry's first-run route", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
    resetWebviewApi();
  });

  /** Install the document API and answer one action when it is posted. */
  function installDocument(): {
    readonly posted: unknown[];
    answer(action: string, value: unknown): Promise<string>;
  } {
    const posted: unknown[] = [];

    (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => posted.push(message),
      getState: () => undefined,
      setState: () => undefined,
    });
    resetWebviewApi();

    return {
      posted,
      async answer(action, value) {
        await waitFor(() => {
          expect(
            posted.some(
              (message) =>
                (message as { kind?: unknown; action?: unknown }).kind === "settings.action" &&
                (message as { action?: unknown }).action === action,
            ),
          ).toBe(true);
        });

        const request = posted.find(
          (message) =>
            (message as { kind?: unknown; action?: unknown }).kind === "settings.action" &&
            (message as { action?: unknown }).action === action,
        ) as { readonly requestId: string };

        act(() => {
          globalThis.dispatchEvent(
            new MessageEvent("message", {
              data: {
                kind: "settings.action.result",
                requestId: request.requestId,
                value,
              },
            }),
          );
        });

        return request.requestId;
      },
    };
  }

  it("draws the shared first-run guide when the engine has no agent", async () => {
    const document = installDocument();
    const HostPage = withSettingsHome(settingsPage as PageDefinition);

    render(createElement(HostPage.component, {} as PageProps));
    await document.answer("readAgents", { ok: true, value: [] });

    expect(await screen.findByTestId("settings-first-run")).toBeTruthy();
    expect(screen.queryByTestId("settings-page")).toBeNull();
  });

  it("re-evaluates the guide when the host issues a new generation", async () => {
    const document = installDocument();
    const HostPage = withSettingsHome(settingsPage as PageDefinition);

    render(createElement(HostPage.component, {} as PageProps));
    await document.answer("readAgents", { ok: true, value: [] });
    expect(await screen.findByTestId("settings-first-run")).toBeTruthy();

    document.posted.length = 0;
    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: { kind: "settings.context", requestId: "push-1", scope: null, generation: 2 },
        }),
      );
    });

    // A home trial can replace the engine under an open guide. The new agent
    // list, not the first mount's empty one, decides what the reader sees.
    await document.answer("readAgents", {
      ok: true,
      value: [{ id: "agent-from-new-home", name: null }],
    });

    expect(await screen.findByTestId("settings-page")).toBeTruthy();
    expect(screen.queryByTestId("settings-first-run")).toBeNull();
  });

  it("keeps the ordinary settings body when an agent already exists", async () => {
    const document = installDocument();
    const HostPage = withSettingsHome(settingsPage as PageDefinition);

    render(createElement(HostPage.component, {} as PageProps));
    await document.answer("readAgents", { ok: true, value: [{ id: "agent-a", name: null }] });

    expect(await screen.findByTestId("settings-page")).toBeTruthy();
    expect(screen.queryByTestId("settings-first-run")).toBeNull();
  });
});
