/**
 * @vitest-environment jsdom
 *
 * The settings panel's host half, against a document that posts real messages.
 *
 * Three promises are what these cases exist to keep:
 *
 *   read-only is read-only   a read asks the shared discovery and posts a view;
 *                            it never opens a native dialog and never selects.
 *   confirmation first       a picker result or a standard candidate reaches
 *                            `selectHome` only after `confirmHome` said yes.
 *   every failure is bounded a refused message is logged, a caught error becomes
 *                            a fixed sentence, and a disposed document receives
 *                            no late answer.
 *
 * The document is a plain object with `postMessage`, so the test exercises the
 * same link shape the panel host installs without a `vscode` module.
 */

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HomeDiscovery } from "@haruyuki/core/engine";
import type { PageDefinition } from "@haruyuki/ui";

import type { HomeSelectionOutcome } from "../controller-contract.js";
import type { PanelLink } from "../panel.js";
import type { ShellLog } from "../log.js";
import { createSettingsLink, type SettingsPanelDeps } from "../settings-panel.js";
import { settingsHomeOutcomeOf, settingsHomeStateOf } from "../settings-home-view.js";
import {
  readSettingsPanelMessage,
  readSettingsPanelRequest,
  SETTINGS_PANEL_MAX_MESSAGE,
  SETTINGS_PANEL_MAX_PATH,
  SETTINGS_PANEL_PAGE_ID,
} from "../../shared/settings-panel.js";
import {
  useSettingsBridge,
  useSettingsHome,
  withSettingsHome,
} from "../../webview/settings-page-host.js";
import { resetWebviewApi } from "../../webview/bridge.js";

/** A webview double whose only behaviour is recording what reached it. */
function panelDouble(): {
  readonly posted: unknown[];
  readonly concrete: Parameters<PanelLink["receive"]>[0] & {
    readonly webview: { postMessage(message: unknown): void };
  };
} {
  const posted: unknown[] = [];

  return {
    posted,
    concrete: {
      webview: {
        postMessage(message: unknown): void {
          posted.push(message);
        },
      },
    } as never,
  };
}

/** One deferred value, for observing an answer that has not arrived yet. */
function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/** Wait for the link's promise chain to settle one answer. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/** One adopted selection result. */
function completedSelection(): HomeSelectionOutcome {
  return { kind: "adopted", home: "/homes/picked" };
}

/** A discovery with a ready current home and an optional standard candidate. */
function discovery(
  current = "/home/current",
  standard: string | null = "/home/terminal/.haruyuki",
): HomeDiscovery {
  return {
    current: { path: current, status: "ready" },
    standard:
      standard === null
        ? null
        : {
            origin: "standard",
            path: standard,
            status: "ready",
            isCurrent: false,
            adoptable: true,
          },
    picked: null,
  };
}

const logLines: string[] = [];

const log: ShellLog = {
  write: (line: string) => logLines.push(line),
  event: (code: string) => logLines.push(code),
  failure: (code: string) => logLines.push(code),
  show: () => undefined,
  droppedLines: 0,
};

describe("the settings panel message family", () => {
  it("accepts the three narrow requests and nothing else", () => {
    expect(readSettingsPanelRequest({ kind: "settings.home.read", requestId: "r1" })).toEqual({
      kind: "settings.home.read",
      requestId: "r1",
    });
    expect(readSettingsPanelRequest({ kind: "settings.home.choose", requestId: "r2" })).toEqual({
      kind: "settings.home.choose",
      requestId: "r2",
    });
    expect(
      readSettingsPanelRequest({ kind: "settings.home.adopt", requestId: "r3", home: "/homes/a" }),
    ).toEqual({ kind: "settings.home.adopt", requestId: "r3", home: "/homes/a" });

    expect(readSettingsPanelRequest(null)).toBeNull();
    expect(readSettingsPanelRequest({})).toBeNull();
    expect(readSettingsPanelRequest({ kind: "settings.home.read" })).toBeNull();
    expect(readSettingsPanelRequest({ kind: "settings.home.read", requestId: "" })).toBeNull();
    expect(
      readSettingsPanelRequest({ kind: "settings.home.read", requestId: "bad id" }),
    ).toBeNull();
    expect(
      readSettingsPanelRequest({ kind: "settings.home.read", requestId: "x".repeat(65) }),
    ).toBeNull();
    expect(
      readSettingsPanelRequest({ kind: "settings.home.adopt", requestId: "r3", home: "" }),
    ).toBeNull();
    expect(
      readSettingsPanelRequest({
        kind: "settings.home.adopt",
        requestId: "r3",
        home: "x".repeat(SETTINGS_PANEL_MAX_PATH + 1),
      }),
    ).toBeNull();
  });

  it("refuses a host message whose state is not the exact shape", () => {
    const state = {
      current: { path: "/homes/current", status: "ready" },
      standard: null,
    };

    expect(
      readSettingsPanelMessage({ kind: "settings.home.state", requestId: "r1", state }),
    ).toEqual({ kind: "settings.home.state", requestId: "r1", state });

    expect(
      readSettingsPanelMessage({
        kind: "settings.home.state",
        requestId: "r1",
        state: { current: { path: "/homes/current", status: "unknown" }, standard: null },
      }),
    ).toBeNull();
    expect(
      readSettingsPanelMessage({
        kind: "settings.home.state",
        requestId: "r1",
        state: { current: { path: "/homes/current", status: "ready" }, standard: { path: "" } },
      }),
    ).toBeNull();
    expect(
      readSettingsPanelMessage({ kind: "settings.home.result", requestId: "r1", outcome: {} }),
    ).toBeNull();
    expect(
      readSettingsPanelMessage({
        kind: "settings.home.failed",
        requestId: "r1",
        message: "x".repeat(SETTINGS_PANEL_MAX_MESSAGE + 1),
      }),
    ).toBeNull();
  });

  it("keeps the outcome's detail when it has one", () => {
    const kept: HomeSelectionOutcome = {
      kind: "kept",
      reason: "start-failed",
      home: "/homes/current",
      detail: "the engine did not answer",
    };

    expect(settingsHomeOutcomeOf(kept)).toEqual({
      kind: "kept",
      reason: "start-failed",
      home: "/homes/current",
      detail: "the engine did not answer",
    });
  });

  it("maps the discovery without inventing a standard candidate", () => {
    expect(settingsHomeStateOf(discovery())).toEqual({
      current: { path: "/home/current", status: "ready" },
      standard: {
        path: "/home/terminal/.haruyuki",
        status: "ready",
        isCurrent: false,
        adoptable: true,
      },
    });

    expect(settingsHomeStateOf(discovery("/home/current", null)).standard).toBeNull();
  });

  it("is about the settings page, and only that page", () => {
    expect(SETTINGS_PANEL_PAGE_ID).toBe("settings");
  });

  it("wraps the shared definition without changing its page contract", () => {
    const shared: PageDefinition = {
      id: "settings",
      titleKey: "page.topbar.settings",
      icon: "info",
      component: () => null,
    };

    const wrapped = withSettingsHome(shared);

    expect(wrapped.id).toBe(shared.id);
    expect(wrapped.titleKey).toBe(shared.titleKey);
    expect(wrapped.icon).toBe(shared.icon);
    expect(wrapped.component).not.toBe(shared.component);
  });

  it("keeps the shared page's single-instance rule in the wrapper", () => {
    const shared: PageDefinition = {
      id: "settings",
      titleKey: "page.topbar.settings",
      icon: "settings",
      allowMultiple: false,
      instanceKey: () => null,
      component: () => null,
    };

    const wrapped = withSettingsHome(shared);

    expect(wrapped.allowMultiple).toBe(false);
    expect(wrapped.instanceKey?.({})).toBeNull();
  });
});

describe("the settings link", () => {
  beforeEach(() => {
    logLines.length = 0;
  });

  /**
   * Build a link with recording collaborators.
   *
   * @returns the link, its panel and the recorded calls
   */
  function harness(): {
    readonly link: PanelLink;
    readonly panel: ReturnType<typeof panelDouble>;
    readonly calls: string[];
    readonly selected: string[];
    readonly confirmed: string[];
    readonly pick: (value: string | undefined | Error) => void;
    readonly decide: (value: boolean) => void;
    readonly inspect: (value: HomeDiscovery) => void;
    readonly outcome: (value: HomeSelectionOutcome) => void;
  } {
    const panel = panelDouble();
    const calls: string[] = [];
    const selected: string[] = [];
    const confirmed: string[] = [];
    let nextPick: string | undefined | Error;
    let nextConfirm = true;
    let nextDiscovery = discovery();
    let nextOutcome: HomeSelectionOutcome = { kind: "adopted", home: "/homes/picked" };

    const deps: SettingsPanelDeps = {
      actions: {
        inspectHomes: async (pickedHome) => {
          calls.push(`inspect:${pickedHome ?? ""}`);

          return nextDiscovery;
        },
        selectHome: async (home) => {
          calls.push(`select:${home}`);
          selected.push(home);

          return nextOutcome;
        },
      },
      pickDirectory: async () => {
        calls.push("pick");

        if (nextPick instanceof Error) throw nextPick;

        return nextPick;
      },
      confirmHome: async (home) => {
        calls.push(`confirm:${home}`);
        confirmed.push(home);

        return nextConfirm;
      },
      log,
    };

    return {
      link: createSettingsLink(deps, panel.concrete),
      panel,
      calls,
      selected,
      confirmed,
      pick: (value) => {
        nextPick = value;
      },
      decide: (value) => {
        nextConfirm = value;
      },
      inspect: (value) => {
        nextDiscovery = value;
      },
      outcome: (value) => {
        nextOutcome = value;
      },
    };
  }

  it("answers a read with the shared discovery and starts nothing", async () => {
    const test = harness();

    test.link.receive({ kind: "settings.home.read", requestId: "read-1" });
    await until(() => test.panel.posted.length === 1);

    expect(test.calls).toEqual(["inspect:"]);
    expect(test.panel.posted[0]).toEqual({
      kind: "settings.home.state",
      requestId: "read-1",
      state: {
        current: { path: "/home/current", status: "ready" },
        standard: {
          path: "/home/terminal/.haruyuki",
          status: "ready",
          isCurrent: false,
          adoptable: true,
        },
      },
    });
  });

  it("asks, confirms, then selects in that order", async () => {
    const test = harness();
    test.pick("/homes/picked");

    test.link.receive({ kind: "settings.home.choose", requestId: "choose-1" });
    await until(() => test.panel.posted.length === 1);

    expect(test.calls).toEqual(["pick", "confirm:/homes/picked", "select:/homes/picked"]);
    expect(test.selected).toEqual(["/homes/picked"]);
    expect(test.confirmed).toEqual(["/homes/picked"]);
    expect(test.panel.posted[0]).toEqual({
      kind: "settings.home.result",
      requestId: "choose-1",
      outcome: { kind: "adopted", home: "/homes/picked" },
    });
  });

  it("does not select when the native dialog is dismissed", async () => {
    const test = harness();
    test.pick(undefined);

    test.link.receive({ kind: "settings.home.choose", requestId: "choose-2" });
    await until(() => test.panel.posted.length === 1);

    expect(test.calls).toEqual(["pick"]);
    expect(test.panel.posted[0]).toEqual({
      kind: "settings.home.result",
      requestId: "choose-2",
      outcome: { kind: "cancelled" },
    });
  });

  it("does not select when the confirmation is declined", async () => {
    const test = harness();
    test.pick("/homes/picked");
    test.decide(false);

    test.link.receive({ kind: "settings.home.choose", requestId: "choose-3" });
    await until(() => test.panel.posted.length === 1);

    expect(test.calls).toEqual(["pick", "confirm:/homes/picked"]);
    expect(test.selected).toEqual([]);
    expect(test.panel.posted[0]).toEqual({
      kind: "settings.home.result",
      requestId: "choose-3",
      outcome: { kind: "cancelled" },
    });
  });

  it("adopts an offered candidate only after the same confirmation", async () => {
    const test = harness();

    test.link.receive({
      kind: "settings.home.adopt",
      requestId: "adopt-1",
      home: "/home/terminal/.haruyuki",
    });
    await until(() => test.panel.posted.length === 1);

    expect(test.calls).toEqual([
      "confirm:/home/terminal/.haruyuki",
      "select:/home/terminal/.haruyuki",
    ]);
    expect(test.selected).toEqual(["/home/terminal/.haruyuki"]);
  });

  it("carries a refused selection back with its sentence", async () => {
    const test = harness();
    test.pick("/homes/picked");
    test.outcome({
      kind: "kept",
      reason: "start-failed",
      home: "/home/current",
      detail: "the engine did not answer",
    });

    test.link.receive({ kind: "settings.home.choose", requestId: "choose-4" });
    await until(() => test.panel.posted.length === 1);

    expect(test.panel.posted[0]).toEqual({
      kind: "settings.home.result",
      requestId: "choose-4",
      outcome: {
        kind: "kept",
        reason: "start-failed",
        home: "/home/current",
        detail: "the engine did not answer",
      },
    });
  });

  it("answers a thrown picker with a fixed sentence and a log line", async () => {
    const test = harness();
    test.pick(new Error("native dialog failed"));

    test.link.receive({ kind: "settings.home.choose", requestId: "choose-5" });
    await until(() => test.panel.posted.length === 1);

    expect(test.panel.posted[0]).toMatchObject({
      kind: "settings.home.failed",
      requestId: "choose-5",
      message: "The home could not be changed.",
    });
    expect(JSON.stringify(test.panel.posted)).not.toContain("native dialog failed");
    expect(logLines).toContain("SETTINGS_HOME_CHOOSE_FAILED");
  });

  it("reports a build without native selection instead of cancelling silently", async () => {
    const panel = panelDouble();
    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => ({ kind: "kept", reason: "cancelled", home: "/home/current" }),
        },
        log,
      },
      panel.concrete,
    );

    link.receive({ kind: "settings.home.choose", requestId: "choose-6" });
    await until(() => panel.posted.length === 1);

    expect(panel.posted[0]).toMatchObject({
      kind: "settings.home.failed",
      requestId: "choose-6",
      message: "Native home selection is not available in this build.",
    });
  });

  it("refuses a malformed message without posting", () => {
    const test = harness();

    test.link.receive({ kind: "settings.home.read", requestId: "bad id" });
    test.link.receive({ kind: "something.else", requestId: "r1" });

    expect(test.panel.posted).toEqual([]);
    expect(test.calls).toEqual([]);
    expect(logLines).toContain("SETTINGS_PANEL_MESSAGE_REFUSED");
  });

  it("posts nothing to a document that was disposed while the answer was pending", async () => {
    const panel = panelDouble();
    const pending = deferred<HomeDiscovery>();

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: () => pending.promise,
          selectHome: async () => ({ kind: "kept", reason: "cancelled", home: "/home/current" }),
        },
        log,
      },
      panel.concrete,
    );

    link.receive({ kind: "settings.home.read", requestId: "read-2" });
    link.dispose();
    pending.resolve(discovery());

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    });

    expect(panel.posted).toEqual([]);
  });
});

describe("the home strip's document side", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
    resetWebviewApi();
  });

  it("reads the current home on mount and applies the host's answer", async () => {
    const posted: unknown[] = [];
    (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => posted.push(message),
      getState: () => undefined,
      setState: () => undefined,
    });
    resetWebviewApi();

    const { result } = renderHook(() => useSettingsHome());

    await waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    const request = posted[0] as { requestId: string };
    expect(request).toMatchObject({ kind: "settings.home.read" });

    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "settings.home.state",
            requestId: request.requestId,
            state: {
              current: { path: "/homes/current", status: "ready" },
              standard: null,
            },
          },
        }),
      );
    });

    expect(result.current.state?.current.path).toBe("/homes/current");
    expect(result.current.busy).toBeNull();
  });

  it("keeps its answer out of the conversation bridge's listener", async () => {
    const posted: unknown[] = [];
    (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => posted.push(message),
      getState: () => undefined,
      setState: () => undefined,
    });
    resetWebviewApi();

    renderHook(() => useSettingsHome());
    await waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    const request = posted[0] as { requestId: string };
    const bridgeListener = vi.fn();
    globalThis.addEventListener("message", bridgeListener);

    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "settings.home.state",
            requestId: request.requestId,
            state: {
              current: { path: "/homes/current", status: "ready" },
              standard: null,
            },
          },
        }),
      );
    });

    expect(bridgeListener).not.toHaveBeenCalled();
    globalThis.removeEventListener("message", bridgeListener);
  });
});
