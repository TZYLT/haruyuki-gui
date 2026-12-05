/**
 * The vector-index family on the editor's settings wire.
 *
 * This build has no producer for the nine vector-index verbs: the engine side of
 * the editor lives in the child process, whose dispatch table is owned by another
 * change. What is wired here is the vocabulary and the fence, and this file pins
 * both -- a name on the wire that the host refuses honestly, rather than a
 * forwarded request that would come back as a generic child failure and read like
 * the engine's own verdict.
 */

import { describe, expect, it, vi } from "vitest";

import type { HomeDiscovery } from "@haruyuki/core/engine";

import type { PanelLink } from "../panel.js";
import { createSettingsLink, type SettingsPanelDeps } from "../settings-panel.js";
import { createShellLog } from "../log.js";
import {
  EMBEDDING_SETTINGS_ACTION_NAMES,
  isEmbeddingSettingsAction,
  isGenerationScopedSettingsAction,
  SETTINGS_ACTION_NAMES,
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

/** A settings backend; its `request` must never carry a vector-index verb. */
function backend() {
  return {
    request: vi.fn(() => true),
    onReply: vi.fn(() => () => undefined),
    ready: vi.fn(async () => true),
    context: vi.fn(() => ({ scope: null, generation: 0 })),
    openComposer: vi.fn(),
  };
}

/** The deps the link is built with. */
function deps(settings: ReturnType<typeof backend>): SettingsPanelDeps {
  return {
    actions: {
      inspectHomes: async () => discovery(),
      selectHome: async (home) => ({ kind: "adopted", home }),
    },
    settings,
    log,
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

describe("the vector-index vocabulary", () => {
  it("puts the nine verbs on the wire and recognises them as one family", () => {
    expect(EMBEDDING_SETTINGS_ACTION_NAMES).toHaveLength(9);

    for (const name of EMBEDDING_SETTINGS_ACTION_NAMES) {
      expect(SETTINGS_ACTION_NAMES).toContain(name);
      expect(isEmbeddingSettingsAction(name)).toBe(true);
    }

    expect(isEmbeddingSettingsAction("readProviders" as SettingsActionName)).toBe(false);
  });

  it("fences the family on the connection generation", () => {
    for (const name of EMBEDDING_SETTINGS_ACTION_NAMES) {
      expect(isGenerationScopedSettingsAction(name)).toBe(true);
    }

    // The pre-existing families keep their fence, and the device-wide verbs keep
    // carrying none: a generation on a request that has no scope would be a
    // stamp nobody checks.
    expect(isGenerationScopedSettingsAction("recallRead")).toBe(true);
    expect(isGenerationScopedSettingsAction("hiddenList")).toBe(true);
    expect(isGenerationScopedSettingsAction("readProviders")).toBe(false);
  });
});

describe("the host's answer to a vector-index verb", () => {
  it("refuses it by name and never forwards it to the child", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "embedding-1",
      action: "embeddingReadConfig" as SettingsActionName,
      params: { scope: { agentId: "agent-1", conversationId: "c1" }, generation: 0 },
    });

    await until(() => panel.posted.length > 0);

    const answer = panel.posted.find((message) => message["kind"] === "settings.action.failed");

    expect(answer).toMatchObject({ requestId: "embedding-1" });
    expect(answer?.["message"]).toContain("not available in this build");
    expect(settings.request).not.toHaveBeenCalled();
  });

  it("refuses it before the child is even asked whether it is ready", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "embedding-2",
      action: "embeddingListProfiles" as SettingsActionName,
      params: { scope: { agentId: "agent-1", conversationId: "c1" }, generation: 0 },
    });

    await until(() => panel.posted.length > 0);

    // `ready()` is not consulted: the answer does not depend on the engine's
    // state, so waiting for a start that cannot change it would only delay it.
    expect(settings.ready).not.toHaveBeenCalled();
    expect(settings.request).not.toHaveBeenCalled();
  });

  it("still forwards an action outside the family", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "providers-1",
      action: "readProviders" as SettingsActionName,
      params: {},
    });

    await until(() => settings.request.mock.calls.length > 0);

    expect(settings.request).toHaveBeenCalledTimes(1);
  });
});
