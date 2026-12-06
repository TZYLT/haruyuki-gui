// @vitest-environment jsdom
/**
 * The desktop's MCP-server and hooks actions, from the adapter up to the page.
 *
 * Two layers are proven here:
 *
 * - **The adapter.** Each page verb composes one settings envelope with the pair,
 *   the connection generation and the claim this surface holds; a transport
 *   rejection becomes the page's failure arm; a verb addressed to another agent
 *   never reaches the bridge; and the MCP list is carried verbatim, so a stored
 *   secret the reader never saw survives a save.
 * - **The mounted page.** The same groups are injected into the real settings
 *   host and the real shared page. A hooks save asks the window's own modal and
 *   sends only on a yes; a decline sends nothing and keeps the draft. An MCP save
 *   sends the untouched row's secret back exactly as the read answered it, and a
 *   reveal shows the value the list already carried.
 */

import { createElement } from "react";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider, type PageProps } from "@haruyuki/ui";

const wire = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => undefined) }));

vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: { invoke: wire.invoke, on: wire.on },
}));

import { layoutView, publishLayout, publishRuntimeConversation } from "../stores.js";
import {
  createMcpHooksActions,
  hooksConfirmMessage,
  type NativeConfirm,
} from "../settings-mcp-hooks-actions.js";
import { SettingsPageHost, settingsPage } from "../settings-page-host.js";
import type { SettingsActionsBridge } from "../settings-actions.js";

/** The pair the window shows while settings is open. */
const PAIR = { agentId: "agent-fixture", conversationId: "conversation-fixture" } as const;

/** The settings request channel the host sends every verb on. */
const INVOKE = "bridge:control.settings.invoke";

/** One stored stdio server carrying a secret nobody edited. */
function stdioServer() {
  return {
    name: "local-tools",
    transport: "stdio" as const,
    command: "node",
    args: ["--message", "hello world"],
    env: { API_TOKEN: "token-plain-value" },
  };
}

/** One stored remote server carrying a header. */
function remoteServer() {
  return {
    name: "remote-tools",
    transport: "http" as const,
    url: "http://127.0.0.1:4400/mcp",
    headers: { Authorization: "Bearer header-plain-value" },
  };
}

/** The stored hooks layer the read answers. */
function storedLayer() {
  return {
    PreToolUse: [{ matcher: "*", hooks: [{ type: "command" as const, command: "echo old" }] }],
  };
}

/** The one action a settings envelope names. */
function actionOf(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null || !("action" in payload)) return null;
  const action = (payload as { readonly action?: unknown }).action;

  return typeof action === "string" ? action : null;
}

/** The bodies the page sent, in order. */
function envelopes(): { readonly action: string | null; readonly request?: unknown }[] {
  return wire.invoke.mock.calls
    .filter(([channel]) => channel === INVOKE)
    .map(([, payload]) => payload as { readonly action: string | null });
}

/** One body by action name. */
function bodyOf(action: string): { readonly request?: unknown } | undefined {
  return envelopes().find((envelope) => envelope.action === action) as
    { readonly request?: unknown } | undefined;
}

/** A recording bridge for the adapter's own cases. */
function adapterBridge() {
  const calls: { readonly channel: string; readonly payload: unknown }[] = [];
  const bridge: SettingsActionsBridge = {
    invoke: async (channel, payload) => {
      calls.push({ channel, payload });

      return { ok: true, value: [] };
    },
    on: () => () => undefined,
    scopeClaim: { token: "claim-1", agentId: PAIR.agentId },
  };

  return { bridge, calls };
}

/** The two groups, asserting the host builds them for a bound pair. */
function groupsFor(deps: Parameters<typeof createMcpHooksActions>[0]) {
  const built = createMcpHooksActions(deps);

  if (built.mcpServers === undefined || built.hooks === undefined) {
    throw new Error("the host built no groups for a bound pair");
  }

  return {
    // The page's write verbs are optional so a read-only host can omit them; this
    // adapter always supplies them, and the narrowed types keep the cases readable.
    mcpServers: {
      ...built.mcpServers,
      saveServers: built.mcpServers.saveServers!,
      revealSecrets: built.mcpServers.revealSecrets!,
    },
    hooks: { ...built.hooks, saveConfig: built.hooks.saveConfig! },
  };
}

/** Answer the settings channel the way the main process would. */
function answerSettings(): void {
  wire.invoke.mockImplementation(async (channel: string, payload?: unknown) => {
    if (channel !== INVOKE) {
      // The pane claim and the engine-home port answer their own channels; a
      // refusal keeps their sections quiet without inventing an engine.
      return { ok: false, reason: "read-failed", detail: "no engine in this case" };
    }

    switch (actionOf(payload)) {
      case "context":
        return { scope: PAIR, generation: 1 };
      case "readProviders":
      case "readModels":
      case "readAgents":
        return { ok: true, value: [] };
      case "mcpReadServers":
        return { ok: true, value: [stdioServer(), remoteServer()] };
      case "mcpSaveServers":
        return {
          ok: true,
          value: (payload as { readonly request: { readonly servers: unknown } }).request.servers,
        };
      case "mcpRevealSecrets":
        return { ok: true, value: [{ key: "API_TOKEN", value: "token-plain-value" }] };
      case "hooksReadConfig":
        return { ok: true, value: storedLayer() };
      case "hooksSaveConfig":
        return {
          ok: true,
          value: (payload as { readonly request: { readonly hooks: unknown } }).request.hooks,
        };
      default:
        return { ok: false, failure: { phase: "read", detail: "not answered in this case" } };
    }
  });
}

/** Mount the real registration under the real provider host. */
function mountPage(): void {
  render(
    <LocaleProvider locale="en">
      <SettingsPageHost locale="en" scope={PAIR} onOpenConversation={() => undefined}>
        {createElement(settingsPage.component, {} as PageProps)}
      </SettingsPageHost>
    </LocaleProvider>,
  );
}

beforeEach(() => {
  wire.invoke.mockReset();
  wire.on.mockClear();
  // The host binds the page to the workspace selection, so the document has to
  // show the pair: a pinned conversation tab names it without waiting for a claim.
  publishRuntimeConversation(PAIR);
  publishLayout(
    {
      version: layoutView.doc.version,
      activePanelId: "main",
      root: {
        type: "panel",
        id: "main",
        tabs: [
          {
            tabId: "conversation",
            pageId: "conversation",
            props: { ...PAIR, followsWindow: false },
          },
        ],
        activeTabId: "conversation",
      },
    },
    layoutView.revision,
  );
  answerSettings();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the adapter over one bridge", () => {
  it("stamps the pair, the generation and the claim on a list read", async () => {
    const { bridge, calls } = adapterBridge();
    const mcpHooks = groupsFor({ bridge, scope: PAIR, generation: 5 });

    await mcpHooks.mcpServers.readServers(PAIR.agentId);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      channel: INVOKE,
      payload: {
        action: "mcpReadServers",
        request: { scope: PAIR, generation: 5 },
        claim: "claim-1",
      },
    });
  });

  it("sends the whole list back with the untouched secret unchanged", async () => {
    const { bridge, calls } = adapterBridge();
    const mcpHooks = groupsFor({ bridge, scope: PAIR, generation: 5 });
    const servers = [{ ...stdioServer(), name: "renamed-tools" }, remoteServer()];

    await mcpHooks.mcpServers.saveServers({ agentId: PAIR.agentId, servers });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      channel: INVOKE,
      payload: {
        action: "mcpSaveServers",
        request: { scope: PAIR, generation: 5, servers },
        claim: "claim-1",
      },
    });
    expect(
      (calls[0]?.payload as { readonly request: { readonly servers: readonly unknown[] } }).request
        .servers[0],
    ).toMatchObject({ env: { API_TOKEN: "token-plain-value" } });
  });

  it("asks for the stored name on a reveal, with no read of its own", async () => {
    const { bridge, calls } = adapterBridge();
    const mcpHooks = groupsFor({ bridge, scope: PAIR, generation: 5 });

    await mcpHooks.mcpServers.revealSecrets({ agentId: PAIR.agentId, server: "local-tools" });

    expect(calls[0]?.payload).toMatchObject({
      action: "mcpRevealSecrets",
      request: { scope: PAIR, generation: 5, server: "local-tools" },
    });
  });

  it("never addresses another agent", async () => {
    const { bridge, calls } = adapterBridge();
    const mcpHooks = groupsFor({ bridge, scope: PAIR, generation: 5 });

    const read = await mcpHooks.mcpServers.readServers("agent-2");
    const save = await mcpHooks.mcpServers.saveServers({ agentId: "agent-2", servers: [] });

    expect(read).toMatchObject({ ok: false, failure: { phase: "read" } });
    expect(save).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(calls).toEqual([]);
  });

  it("folds a rejected transport into the page's failure arm", async () => {
    const bridge: SettingsActionsBridge = {
      invoke: async () => {
        throw new Error("the bridge is gone");
      },
      on: () => () => undefined,
    };
    const mcpHooks = groupsFor({ bridge, scope: PAIR, generation: 5 });

    const read = await mcpHooks.mcpServers.readServers(PAIR.agentId);
    const save = await mcpHooks.hooks.saveConfig({ layer: "user", hooks: {} });

    expect(read).toMatchObject({
      ok: false,
      failure: { phase: "read", detail: "the bridge is gone" },
    });
    expect(save).toMatchObject({
      ok: false,
      failure: { phase: "save", detail: "the bridge is gone" },
    });
  });

  it("offers no group before a pair is bound", () => {
    const { bridge } = adapterBridge();

    expect(createMcpHooksActions({ bridge, scope: null, generation: 5 })).toEqual({});
  });

  it("encodes a hooks save as a layer and a layer only", async () => {
    const { bridge, calls } = adapterBridge();
    const mcpHooks = groupsFor({ bridge, scope: PAIR, generation: 5 });
    const hooks = storedLayer();

    await mcpHooks.hooks.saveConfig({ layer: "project-local", hooks });

    expect(calls[0]?.payload).toEqual({
      action: "hooksSaveConfig",
      request: { scope: PAIR, generation: 5, layer: "project-local", hooks },
      claim: "claim-1",
    });

    const request = (calls[0]?.payload as { readonly request: object }).request;

    expect(request).not.toHaveProperty("path");
    expect(request).not.toHaveProperty("file");
  });

  it("describes what the modal is about to store", () => {
    const message = hooksConfirmMessage({
      layer: "project-local",
      hooks: {},
      changes: { added: 2, removed: 1, disabledChanged: true },
    });

    expect(message).toContain("Save the project local hooks layer?");
    expect(message).toContain("2 added, 1 removed");
    expect(message).toContain("disabled flag changes");
    expect(message).toContain("no hook runs now");
  });

  it("returns the modal's answer and declines when the modal throws", async () => {
    const { bridge } = adapterBridge();
    const confirm: NativeConfirm = vi.fn(() => true);
    const accepted = groupsFor({ bridge, scope: PAIR, generation: 5, confirm });

    expect(
      await accepted.hooks?.confirm({
        layer: "user",
        hooks: {},
        changes: { added: 0, removed: 0, disabledChanged: false },
      }),
    ).toBe(true);

    const broken = groupsFor({
      bridge,
      scope: PAIR,
      generation: 5,
      confirm: () => {
        throw new Error("no modal");
      },
    });

    expect(
      await broken.hooks?.confirm({
        layer: "user",
        hooks: {},
        changes: { added: 0, removed: 0, disabledChanged: false },
      }),
    ).toBe(false);
  });
});

describe("the mounted settings page", () => {
  it("reads the stored MCP list and reveals the value the read carried", async () => {
    const user = userEvent.setup();
    mountPage();

    await user.click(await screen.findByRole("button", { name: "MCP servers" }));
    await screen.findByTestId("mcp-servers-list");

    expect(bodyOf("mcpReadServers")?.request).toEqual({ scope: PAIR, generation: 1 });
    expect(document.body.textContent).not.toContain("token-plain-value");

    await user.click(screen.getByTestId("mcp-server-reveal-mcp-row-0"));

    await waitFor(() =>
      expect(bodyOf("mcpRevealSecrets")?.request).toEqual({
        scope: PAIR,
        generation: 1,
        server: "local-tools",
      }),
    );
    expect(await screen.findByText("token-plain-value")).toBeTruthy();
  });

  it("writes an untouched secret back when the reader edits another field", async () => {
    const user = userEvent.setup();
    mountPage();

    await user.click(await screen.findByRole("button", { name: "MCP servers" }));
    await screen.findByTestId("mcp-servers-list");

    await user.click(screen.getByTestId("mcp-server-edit-mcp-row-0"));
    const name = screen.getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "renamed-tools");
    await user.click(screen.getByTestId("mcp-server-save"));

    await waitFor(() => expect(bodyOf("mcpSaveServers")).toBeDefined());
    expect(bodyOf("mcpSaveServers")?.request).toMatchObject({
      scope: PAIR,
      generation: 1,
      servers: [
        { name: "renamed-tools", env: { API_TOKEN: "token-plain-value" } },
        { name: "remote-tools", headers: { Authorization: "Bearer header-plain-value" } },
      ],
    });
    expect(await screen.findByTestId("mcp-servers-saved")).toBeTruthy();
  });

  it("stores a hooks layer only after the window's own modal agrees", async () => {
    const confirmed = vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    mountPage();

    await user.click(await screen.findByRole("button", { name: "Hooks" }));
    const command = await screen.findByDisplayValue("echo old");

    await user.clear(command);
    await user.type(command, "echo new");
    await user.click(screen.getByTestId("hooks-save"));

    await waitFor(() => expect(confirmed).toHaveBeenCalledTimes(1));
    expect(String(confirmed.mock.calls[0]?.[0])).toContain("Save the user hooks layer?");
    await waitFor(() => expect(bodyOf("hooksSaveConfig")).toBeDefined());
    expect(bodyOf("hooksSaveConfig")?.request).toMatchObject({
      scope: PAIR,
      generation: 1,
      layer: "user",
      hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "echo new" }] }] },
    });
    expect(await screen.findByTestId("hooks-saved")).toBeTruthy();
  });

  it("sends nothing and keeps the draft when the modal declines", async () => {
    const confirmed = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    mountPage();

    await user.click(await screen.findByRole("button", { name: "Hooks" }));
    const command = await screen.findByDisplayValue("echo old");

    await user.clear(command);
    await user.type(command, "echo kept");
    await user.click(screen.getByTestId("hooks-save"));

    await waitFor(() => expect(confirmed).toHaveBeenCalledTimes(1));
    expect(bodyOf("hooksSaveConfig")).toBeUndefined();
    expect(screen.getByDisplayValue("echo kept")).toBeTruthy();
    expect(screen.queryByTestId("hooks-saved")).toBeNull();
  });
});
