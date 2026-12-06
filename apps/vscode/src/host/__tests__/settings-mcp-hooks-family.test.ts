/**
 * The MCP server and hook family on the editor's settings wire.
 *
 * The five engine verbs travel to the core child like the other settings
 * actions: what this file pins is that no name is answered by the host itself,
 * that the generation fence still refuses a request stamped with another
 * connection before anything is forwarded, and that a stored secret reaches the
 * child exactly as the page sent it.
 *
 * The one host-owned name is the hooks consent prompt. It is answered here with
 * the editor's modal, and its answer is a boolean the page reads as "save" or
 * "send nothing"; a host with no editor module must refuse rather than assume
 * consent.
 */

import { describe, expect, it, vi } from "vitest";

import type { HomeDiscovery } from "@haruyuki/core/engine";

import type { PanelLink } from "../panel.js";
import { createSettingsLink, type SettingsPanelDeps } from "../settings-panel.js";
import { hooksConfirmationDetail, readHooksConfirmation } from "../settings-hooks-confirm.js";
import { createShellLog } from "../log.js";
import {
  HOOKS_CONFIRM_SETTINGS_ACTION,
  isGenerationScopedSettingsAction,
  isMcpHooksSettingsAction,
  MCP_HOOKS_SETTINGS_ACTION_NAMES,
  SETTINGS_ACTION_NAMES,
  type SettingsActionName,
} from "../../shared/settings-panel.js";
import { MCP_HOOKS_SETTINGS_ACTION_NAMES as CORE_MCP_HOOKS_NAMES } from "../../core/settings-mcp-hooks-actions.js";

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

/** The deps the link is built with. */
function deps(
  settings: ReturnType<typeof backend> | undefined,
  confirmHooksSave?: SettingsPanelDeps["confirmHooksSave"],
): SettingsPanelDeps {
  return {
    actions: {
      inspectHomes: async () => discovery(),
      selectHome: async (home) => ({ kind: "adopted", home }),
    },
    ...(settings === undefined ? {} : { settings }),
    ...(confirmHooksSave === undefined ? {} : { confirmHooksSave }),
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

/** The one answer the host posted, as a record. */
function postedAnswer(posted: readonly Record<string, unknown>[]): Record<string, unknown> {
  const answer = posted.findLast((message) =>
    message["kind"]?.toString().startsWith("settings.action"),
  );

  if (answer === undefined) throw new Error("the host posted no action answer");

  return answer;
}

describe("the MCP and hook vocabulary", () => {
  it("puts the five engine verbs on the wire and names one consent verb", () => {
    expect(MCP_HOOKS_SETTINGS_ACTION_NAMES).toHaveLength(5);
    // The shared wire and the child's own list are two copies of one contract;
    // a test keeps them from drifting silently.
    expect([...MCP_HOOKS_SETTINGS_ACTION_NAMES]).toEqual([...CORE_MCP_HOOKS_NAMES]);

    for (const name of MCP_HOOKS_SETTINGS_ACTION_NAMES) {
      expect(SETTINGS_ACTION_NAMES).toContain(name);
      expect(isMcpHooksSettingsAction(name)).toBe(true);
    }

    expect(SETTINGS_ACTION_NAMES).toContain(HOOKS_CONFIRM_SETTINGS_ACTION);
    expect(isMcpHooksSettingsAction(HOOKS_CONFIRM_SETTINGS_ACTION)).toBe(false);
    expect(isMcpHooksSettingsAction("readProviders" as SettingsActionName)).toBe(false);
  });

  it("fences the five engine verbs on the connection generation only", () => {
    for (const name of MCP_HOOKS_SETTINGS_ACTION_NAMES) {
      expect(isGenerationScopedSettingsAction(name)).toBe(true);
    }

    // Consent is not an engine request: the save that follows it is fenced.
    expect(isGenerationScopedSettingsAction(HOOKS_CONFIRM_SETTINGS_ACTION)).toBe(false);
  });
});

describe("the host's answer to an MCP or hook verb", () => {
  const cases = [
    { action: "readMcpServers", params: { agentId: SCOPE.agentId, generation: GENERATION } },
    {
      action: "saveMcpServers",
      params: {
        agentId: SCOPE.agentId,
        generation: GENERATION,
        servers: [
          {
            name: "fs",
            transport: "stdio",
            command: "node",
            env: { TOKEN: "s3cr3t" },
          },
        ],
      },
    },
    {
      action: "revealMcpSecrets",
      params: { agentId: SCOPE.agentId, server: "fs", generation: GENERATION },
    },
    { action: "readHooksConfig", params: { layer: "user", generation: GENERATION } },
    {
      action: "saveHooksConfig",
      params: {
        layer: "project",
        generation: GENERATION,
        hooks: {
          PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] }],
        },
      },
    },
  ] as const;

  for (const entry of cases) {
    it(`forwards ${entry.action} to the child unchanged`, async () => {
      const settings = backend();
      const panel = panelDouble();
      const link = createSettingsLink(deps(settings), panel.concrete);

      link.receive({
        kind: "settings.action",
        requestId: `${entry.action}-1`,
        action: entry.action as SettingsActionName,
        params: entry.params,
      });

      await until(() => settings.request.mock.calls.length > 0);

      // No host-authored refusal: the request reached the child under its own
      // name and with the page's parameters unchanged.
      expect(panel.posted.some((message) => message["kind"] === "settings.action.failed")).toBe(
        false,
      );
      expect(forwarded(settings)).toMatchObject({
        kind: "settings.action",
        requestId: `${entry.action}-1`,
        action: entry.action,
        params: entry.params,
      });
    });
  }

  it("carries a stored secret to the child verbatim, never a mask", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "secret-1",
      action: "saveMcpServers",
      params: {
        agentId: SCOPE.agentId,
        generation: GENERATION,
        servers: [
          {
            name: "remote",
            transport: "http",
            url: "https://example.test/mcp",
            headers: { Authorization: "Bearer s3cr3t" },
          },
        ],
      },
    });

    await until(() => settings.request.mock.calls.length > 0);

    const carried = forwarded(settings)["params"] as Record<string, unknown>;
    const servers = carried["servers"] as readonly Record<string, unknown>[];

    expect(servers[0]?.["headers"]).toEqual({ Authorization: "Bearer s3cr3t" });
  });

  it("refuses a request stamped with a connection it no longer serves", async () => {
    for (const entry of cases) {
      const settings = backend();
      const panel = panelDouble();
      const link = createSettingsLink(deps(settings), panel.concrete);

      const params = { ...entry.params, generation: GENERATION + 1 };

      link.receive({
        kind: "settings.action",
        requestId: `${entry.action}-stale`,
        action: entry.action as SettingsActionName,
        params,
      });

      await until(() => panel.posted.length > 0);

      expect(settings.request).not.toHaveBeenCalled();
      expect(postedAnswer(panel.posted)).toMatchObject({
        kind: "settings.action.failed",
        requestId: `${entry.action}-stale`,
      });
    }
  });
});

describe("the host's hooks consent prompt", () => {
  const request = {
    layer: "user" as const,
    changes: { added: 1, removed: 0, disabledChanged: false },
  };

  it("asks, answers the page and never forwards the question to the child", async () => {
    const settings = backend();
    const panel = panelDouble();
    const confirm = vi.fn(async () => true);
    const link = createSettingsLink(deps(settings, confirm), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "confirm-1",
      action: HOOKS_CONFIRM_SETTINGS_ACTION,
      params: request,
    });

    await until(() => panel.posted.length > 0);

    expect(confirm).toHaveBeenCalledWith({
      layer: "user",
      added: 1,
      removed: 0,
      disabledChanged: false,
    });
    expect(settings.request).not.toHaveBeenCalled();
    expect(postedAnswer(panel.posted)).toEqual({
      kind: "settings.action.result",
      requestId: "confirm-1",
      value: { approved: true },
    });
  });

  it("reports a declined confirmation as false, so the page sends nothing", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(
      deps(settings, async () => false),
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "confirm-2",
      action: HOOKS_CONFIRM_SETTINGS_ACTION,
      params: request,
    });

    await until(() => panel.posted.length > 0);

    expect(postedAnswer(panel.posted)).toEqual({
      kind: "settings.action.result",
      requestId: "confirm-2",
      value: { approved: false },
    });
  });

  it("refuses malformed parameters instead of opening a modal about them", async () => {
    const settings = backend();
    const panel = panelDouble();
    const confirm = vi.fn(async () => true);
    const link = createSettingsLink(deps(settings, confirm), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "confirm-3",
      action: HOOKS_CONFIRM_SETTINGS_ACTION,
      params: { layer: "global", changes: {} },
    });

    await until(() => panel.posted.length > 0);

    expect(confirm).not.toHaveBeenCalled();
    expect(postedAnswer(panel.posted)).toMatchObject({ kind: "settings.action.failed" });
  });

  it("treats a prompt that throws as a refusal, not as consent", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(
      deps(settings, async () => {
        throw new Error("the dialog failed");
      }),
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "confirm-4",
      action: HOOKS_CONFIRM_SETTINGS_ACTION,
      params: request,
    });

    await until(() => panel.posted.length > 0);

    expect(postedAnswer(panel.posted)).toMatchObject({
      kind: "settings.action.result",
      value: { approved: false },
    });
  });

  it("refuses when no editor module and no seam exist", async () => {
    const settings = backend();
    const panel = panelDouble();
    const link = createSettingsLink(deps(settings), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "confirm-5",
      action: HOOKS_CONFIRM_SETTINGS_ACTION,
      params: request,
    });

    await until(() => panel.posted.length > 0);

    // In this test process `vscode` is not installed, which is exactly the
    // "host without an editor module" case: no modal means no consent.
    expect(postedAnswer(panel.posted)).toMatchObject({
      kind: "settings.action.result",
      value: { approved: false },
    });
  });
});

describe("reading a hooks confirmation request", () => {
  it("accepts only the three layers, non-negative counts and a boolean switch", () => {
    expect(
      readHooksConfirmation({
        layer: "project-local",
        changes: { added: 0, removed: 2, disabledChanged: true },
      }),
    ).toEqual({ layer: "project-local", added: 0, removed: 2, disabledChanged: true });

    expect(
      readHooksConfirmation({
        layer: "global",
        changes: { added: 0, removed: 0, disabledChanged: false },
      }),
    ).toBeNull();
    expect(
      readHooksConfirmation({
        layer: "user",
        changes: { added: -1, removed: 0, disabledChanged: false },
      }),
    ).toBeNull();
    expect(
      readHooksConfirmation({
        layer: "user",
        changes: { added: 0, removed: 0, disabledChanged: 1 },
      }),
    ).toBeNull();
    expect(readHooksConfirmation({ layer: "user" })).toBeNull();
    expect(readHooksConfirmation(null)).toBeNull();
  });

  it("states the counts and what storing a hook means", () => {
    const detail = hooksConfirmationDetail({
      layer: "project",
      added: 2,
      removed: 1,
      disabledChanged: true,
    });

    expect(detail).toContain("2 added");
    expect(detail).toContain("1 removed");
    expect(detail).toContain("the layer switch flips");
    // The one promise a consent prompt must make: a save configures, it does
    // not run the hook being stored.
    expect(detail).toContain("runs nothing");
  });
});
