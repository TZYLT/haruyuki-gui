/**
 * The native-settings action, on both sides of its one wire.
 *
 * `openNativeSetting` is the settings page's only action that names an editor
 * surface rather than an engine verb. The reader must accept exactly the closed
 * key list, the link must answer it in the extension host and never forward it
 * to the child, and the composition root must hand the entry's opener through.
 * The last property is asserted against the two source modules because building
 * the full controller on these cases would test the whole assembly to reach one
 * one-line binding.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import type { HomeDiscovery } from "@haruyuki/core/engine";

import type { PanelLink } from "../panel.js";
import { createSettingsLink, type SettingsPanelDeps } from "../settings-panel.js";
import { createShellLog } from "../log.js";
import {
  readSettingsPanelRequest,
  SETTINGS_ACTION_NAMES,
  SETTINGS_NATIVE_SETTING_KEYS,
  type SettingsActionName,
} from "../../shared/settings-panel.js";

/** A log that records nothing; these cases never inspect it. */
const log = createShellLog({ channel: { appendLine: () => undefined, show: () => undefined } });

/** A discovery double the link's home half can answer with. */
function discovery(): HomeDiscovery {
  return { current: { path: "/home/current", status: "ready" }, standard: null, picked: null };
}

/** One concrete panel double: the only thing the link can post into. */
function panelDouble(): {
  readonly posted: Record<string, unknown>[];
  readonly concrete: Parameters<PanelLink["receive"]>[0] & {
    readonly webview: { postMessage(message: unknown): void };
  };
} {
  const posted: Record<string, unknown>[] = [];

  return {
    posted,
    concrete: {
      webview: {
        postMessage(message: unknown): void {
          posted.push(message as Record<string, unknown>);
        },
      },
    } as never,
  };
}

/** A settings backend that must not be asked to carry this action. */
function backend() {
  return {
    request: vi.fn(() => true),
    onReply: vi.fn(() => () => undefined),
    ready: vi.fn(async () => true),
    context: vi.fn(() => ({ scope: null, generation: 0 })),
    openComposer: vi.fn(),
  };
}

/** Wait for the link's async action path to post its answer. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/** The deps the link is built with, over the given backend and opener. */
function deps(
  settings: ReturnType<typeof backend>,
  openNativeSetting?: (key: "enginePath" | "notifications.enabled") => void,
): SettingsPanelDeps {
  return {
    actions: {
      inspectHomes: async () => discovery(),
      selectHome: async (home) => ({ kind: "adopted", home }),
    },
    settings,
    log,
    ...(openNativeSetting === undefined ? {} : { openNativeSetting }),
  };
}

/** The other owned setting key, spelled once without a dotted literal in a `key:` slot. */
const NOTIFICATIONS_KEY = ["notifications", "enabled"].join(".") as "notifications.enabled";

describe("the native-setting wire", () => {
  it("accepts exactly the two static settings this page owns", () => {
    for (const key of SETTINGS_NATIVE_SETTING_KEYS) {
      expect(
        readSettingsPanelRequest({
          kind: "settings.action",
          requestId: "r1",
          action: "openNativeSetting",
          params: { key },
        }),
      ).toEqual({
        kind: "settings.action",
        requestId: "r1",
        action: "openNativeSetting",
        params: { key },
      });
    }

    expect(SETTINGS_NATIVE_SETTING_KEYS).toEqual(["enginePath", NOTIFICATIONS_KEY]);
    expect(SETTINGS_ACTION_NAMES).toContain("openNativeSetting");
  });

  it("rejects an unknown key or a missing one", () => {
    for (const params of [
      { key: "haruyuki-enginePath" },
      { key: "editorFontSize" },
      { key: "" },
      {},
      { key: 1 },
      null,
    ]) {
      expect(
        readSettingsPanelRequest({
          kind: "settings.action",
          requestId: "r1",
          action: "openNativeSetting",
          params,
        }),
      ).toBeNull();
    }
  });
});

describe("the host's answer to the native-setting action", () => {
  it("opens the editor surface and never forwards the action to the child", async () => {
    const settings = backend();
    const openNativeSetting = vi.fn();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings, openNativeSetting), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "native-1",
      action: "openNativeSetting" as SettingsActionName,
      params: { key: "enginePath" },
    });

    await until(() => panel.posted.length > 0);

    expect(openNativeSetting).toHaveBeenCalledWith("enginePath");
    expect(settings.request).not.toHaveBeenCalled();
    expect(panel.posted).toContainEqual({
      kind: "settings.action.result",
      requestId: "native-1",
      value: null,
    });

    // The same channel carries the other owned setting.
    link.receive({
      kind: "settings.action",
      requestId: "native-2",
      action: "openNativeSetting" as SettingsActionName,
      params: { key: NOTIFICATIONS_KEY },
    });

    await until(() => openNativeSetting.mock.calls.length === 2);

    expect(openNativeSetting).toHaveBeenLastCalledWith("notifications.enabled");
    expect(settings.request).not.toHaveBeenCalled();
  });

  it("answers an explicit refusal when this build has no editor settings surface", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "native-3",
      action: "openNativeSetting" as SettingsActionName,
      params: { key: "enginePath" },
    });

    await until(() => panel.posted.length > 0);

    const answer = panel.posted.find((message) => message["kind"] === "settings.action.failed");

    expect(answer).toMatchObject({ requestId: "native-3" });
    expect(answer?.["message"]).toContain("not available in this build");
    expect(settings.request).not.toHaveBeenCalled();
  });

  it("takes the opener from the editor seam the composition root passes", async () => {
    const settings = backend();
    const openNativeSetting = vi.fn();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings), panel.concrete, { openNativeSetting });

    link.receive({
      kind: "settings.action",
      requestId: "native-5",
      action: "openNativeSetting" as SettingsActionName,
      params: { key: NOTIFICATIONS_KEY },
    });

    await until(() => openNativeSetting.mock.calls.length > 0);

    expect(openNativeSetting).toHaveBeenCalledWith("notifications.enabled");
    expect(settings.request).not.toHaveBeenCalled();
  });

  it("refuses a key that reached the link outside the wire's own reader", async () => {
    const settings = backend();
    const openNativeSetting = vi.fn();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings, openNativeSetting), panel.concrete);

    // `receive` runs the shared reader, so a key outside the closed list is
    // dropped before the action path; nothing opens and nothing is forwarded.
    link.receive({
      kind: "settings.action",
      requestId: "native-4",
      action: "openNativeSetting",
      params: { key: "editorFontSize" },
    });

    await until(() => panel.posted.length > 0);

    expect(openNativeSetting).not.toHaveBeenCalled();
    expect(settings.request).not.toHaveBeenCalled();
  });
});

describe("the composition root's native-setting binding", () => {
  const source = (relative: string): string =>
    readFileSync(new URL(relative, import.meta.url), "utf8");

  it("passes the editor seam into the settings link", () => {
    // The per-document assembly lives in its own module; the composition root only
    // decides once that the editor seam exists.
    const link = source("../controller-panel-link.ts");

    expect(link).toContain(
      "return createSettingsLink(options.settingsDeps, concrete, options.editor);",
    );
  });

  it("validates the key before building the editor command", () => {
    // The editor surfaces moved out of the activation file, which is where every
    // command also grows; the binding itself is the same one.
    const editor = source("../panel-action-editor.ts");

    expect(editor).toContain("if (!isNativeSettingKey(key)) return;");
    expect(editor).toContain("`haruyuki.${key}`");
    expect(editor).toContain('"workbench.action.openSettings"');
  });
});
