/**
 * The vector-index family on the editor's settings wire.
 *
 * The nine names are the page's own method names. The child process owns the
 * verbs, so the host forwards them like the other engine actions: what this file
 * pins is that no name is answered by the host itself, that the generation fence
 * still refuses a request stamped with another connection, and that a build with
 * no child port says so rather than drawing controls nothing can answer.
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

/** The pair and generation this document is bound to. */
const SCOPE = { agentId: "agent-1", conversationId: "c1" } as const;
const GENERATION = 2;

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

/** A settings backend carrying the pair this document draws. */
function backend() {
  return {
    request: vi.fn((_payload: string) => true),
    onReply: vi.fn(() => () => undefined),
    ready: vi.fn(async () => true),
    context: vi.fn(() => ({ scope: SCOPE, generation: GENERATION })),
    openComposer: vi.fn(),
  };
}

/** The deps the link is built with; `settings` omitted is a build with no child port. */
function deps(settings: ReturnType<typeof backend> | undefined): SettingsPanelDeps {
  return {
    actions: {
      inspectHomes: async () => discovery(),
      selectHome: async (home) => ({ kind: "adopted", home }),
    },
    ...(settings === undefined ? {} : { settings }),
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

/** The one payload the host carried to the child, parsed back. */
function forwarded(settings: ReturnType<typeof backend>): Record<string, unknown> {
  expect(settings.request).toHaveBeenCalledTimes(1);

  const payload = settings.request.mock.calls[0]?.[0];

  if (payload === undefined) throw new Error("the host carried no payload");

  return JSON.parse(payload) as Record<string, unknown>;
}

describe("the vector-index vocabulary", () => {
  it("puts the family's verbs on the wire and recognises them as one family", () => {
    expect(EMBEDDING_SETTINGS_ACTION_NAMES).toHaveLength(10);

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
  it("forwards it to the child with the pair and generation it was stamped with", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings), panel.concrete);
    const params = { scope: SCOPE, generation: GENERATION };

    link.receive({
      kind: "settings.action",
      requestId: "embedding-1",
      action: "embeddingReadConfig" as SettingsActionName,
      params,
    });

    await until(() => settings.request.mock.calls.length > 0);

    // No host-authored refusal: the request reached the child under its own
    // name and with the page's parameters unchanged.
    expect(panel.posted.some((message) => message["kind"] === "settings.action.failed")).toBe(
      false,
    );
    expect(forwarded(settings)).toMatchObject({
      kind: "settings.action",
      requestId: "embedding-1",
      action: "embeddingReadConfig",
      params,
    });
  });

  it("forwards a write the same way, without rewriting its payload", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings), panel.concrete);
    const params = { scope: SCOPE, generation: GENERATION, key: "weight", value: 0.25 };

    link.receive({
      kind: "settings.action",
      requestId: "embedding-2",
      action: "embeddingWriteConfig" as SettingsActionName,
      params,
    });

    await until(() => settings.request.mock.calls.length > 0);

    expect(forwarded(settings)).toMatchObject({ action: "embeddingWriteConfig", params });
  });

  it("still refuses a request stamped with a connection it no longer serves", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "embedding-3",
      action: "embeddingListProfiles" as SettingsActionName,
      params: { scope: SCOPE, generation: GENERATION - 1 },
    });

    await until(() => panel.posted.length > 0);

    const answer = panel.posted.find((message) => message["kind"] === "settings.action.failed");

    expect(answer?.["message"]).toContain("older connection");
    expect(settings.request).not.toHaveBeenCalled();
  });

  it("answers the host's unavailable sentence when this build has no child port", async () => {
    const panel = panelDouble();
    const link = createSettingsLink(deps(undefined), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "embedding-4",
      action: "embeddingReadDevice" as SettingsActionName,
      params: { scope: SCOPE, generation: GENERATION },
    });

    await until(() => panel.posted.length > 0);

    const answer = panel.posted.find((message) => message["kind"] === "settings.action.failed");

    expect(answer?.["message"]).toContain("Native home selection is not available");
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
