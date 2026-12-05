// @vitest-environment jsdom
/**
 * The MCP servers section, driven through its real reducer.
 *
 * These cases pin what a reader sees and what the section sends:
 *
 * - a host with no verbs draws the unavailable state, and a host that answered
 *   an empty list draws the empty state;
 * - stored environment values and headers are masked, and the list read never
 *   puts their plaintext in the DOM; the host's reveal verb is the only path to
 *   a value;
 * - save stays out of reach until the draft differs, and the request it sends
 *   carries an untouched secret back unchanged;
 * - a save shows the list the store answered with, and a refused save keeps the
 *   draft exactly where the reader left it.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { McpServersSection } from "./mcp-servers-section.js";
import type { McpServerRow, McpServersActions, McpVisibleSecret } from "./mcp-servers-state.js";

/** One stored stdio server whose environment carries a value. */
function stdioServer(): McpServerRow {
  return {
    name: "local-tools",
    transport: "stdio",
    command: "node",
    args: ["--message", "hello world"],
    env: { API_TOKEN: "token-plain-value" },
  };
}

/** One stored remote server whose headers carry a value. */
function remoteServer(): McpServerRow {
  return {
    name: "remote-tools",
    transport: "http",
    url: "http://127.0.0.1:4400/mcp",
    headers: { Authorization: "Bearer header-plain-value" },
  };
}

/** The host's verbs, with the spies kept beside them. */
function hostActions(rows: readonly McpServerRow[]) {
  const readServers = vi.fn().mockResolvedValue({ ok: true, value: rows });
  const saveServers = vi.fn().mockResolvedValue({ ok: true, value: rows });
  const revealSecrets = vi
    .fn<
      (request: { readonly agentId: string; readonly server: string }) => Promise<{
        ok: true;
        value: readonly McpVisibleSecret[];
      }>
    >()
    .mockResolvedValue({
      ok: true,
      value: [{ key: "API_TOKEN", value: "token-plain-value" }],
    });
  const actions: McpServersActions = { readServers, saveServers, revealSecrets };

  return { actions, readServers, saveServers, revealSecrets };
}

describe("McpServersSection", () => {
  it("draws the unavailable state when the host supplies no verbs", () => {
    render(<McpServersSection agentId="agent-a" />);

    expect(screen.getByTestId("mcp-servers-unavailable")).toBeTruthy();
    expect(screen.queryByTestId("mcp-server-save")).toBeNull();
  });

  it("draws the empty state for an agent the store answered with no servers", async () => {
    const { actions } = hostActions([]);
    render(<McpServersSection agentId="agent-a" actions={actions} />);

    expect(await screen.findByTestId("mcp-servers-empty")).toBeTruthy();
    expect((screen.getByTestId("mcp-server-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("masks stored secrets and keeps their plaintext out of the DOM until revealed", async () => {
    const { actions, revealSecrets } = hostActions([stdioServer(), remoteServer()]);
    render(<McpServersSection agentId="agent-a" actions={actions} />);

    expect(await screen.findByTestId("mcp-servers-list")).toBeTruthy();
    expect(screen.getAllByTestId("mcp-secret-masked")).toHaveLength(2);
    expect(screen.getByText("API_TOKEN")).toBeTruthy();
    expect(screen.getByText("Authorization")).toBeTruthy();
    expect(document.body.textContent).not.toContain("token-plain-value");
    expect(document.body.textContent).not.toContain("Bearer header-plain-value");

    // The list read alone never reveals a value; only the host's own verb does.
    expect(revealSecrets).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("mcp-server-reveal-mcp-row-0"));

    await waitFor(() => expect(revealSecrets).toHaveBeenCalledTimes(1));
    expect(revealSecrets).toHaveBeenCalledWith({
      agentId: "agent-a",
      server: "local-tools",
    });
    expect(await screen.findByText("token-plain-value")).toBeTruthy();
  });

  it("keeps save out of reach until the draft differs, then sends untouched secrets back unchanged", async () => {
    const rows = [stdioServer(), remoteServer()];
    const { actions, saveServers } = hostActions(rows);
    const saved = [{ ...stdioServer(), name: "renamed-tools" }, remoteServer()];
    saveServers.mockResolvedValue({ ok: true, value: saved });
    render(<McpServersSection agentId="agent-a" actions={actions} />);

    expect(await screen.findByTestId("mcp-servers-list")).toBeTruthy();
    const save = screen.getByTestId("mcp-server-save");
    expect((save as HTMLButtonElement).disabled).toBe(true);

    await userEvent.click(screen.getByTestId("mcp-server-edit-mcp-row-0"));
    const name = screen.getByLabelText("Name");
    await userEvent.clear(name);
    await userEvent.type(name, "renamed-tools");
    expect((save as HTMLButtonElement).disabled).toBe(false);

    await userEvent.click(save);

    await waitFor(() => expect(saveServers).toHaveBeenCalledTimes(1));
    expect(saveServers).toHaveBeenCalledWith({
      agentId: "agent-a",
      servers: [
        {
          name: "renamed-tools",
          transport: "stdio",
          command: "node",
          args: ["--message", "hello world"],
          // The untouched row's value travels back verbatim: masking is a
          // display rule, not a stored one.
          env: { API_TOKEN: "token-plain-value" },
        },
        {
          name: "remote-tools",
          transport: "http",
          url: "http://127.0.0.1:4400/mcp",
          headers: { Authorization: "Bearer header-plain-value" },
        },
      ],
    });

    expect(await screen.findByTestId("mcp-servers-readback")).toBeTruthy();
    expect(screen.getByTestId("mcp-servers-saved")).toBeTruthy();
    expect((screen.getByTestId("mcp-server-save") as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).not.toContain("token-plain-value");
  });

  it("keeps the draft and quotes the failure when the store refuses the save", async () => {
    const { actions, saveServers } = hostActions([stdioServer()]);
    saveServers.mockResolvedValue({
      ok: false,
      failure: { phase: "save", detail: "the store refused the list" },
    });
    render(<McpServersSection agentId="agent-a" actions={actions} />);

    expect(await screen.findByTestId("mcp-servers-list")).toBeTruthy();
    await userEvent.click(screen.getByTestId("mcp-server-edit-mcp-row-0"));
    const name = screen.getByLabelText("Name");
    await userEvent.clear(name);
    await userEvent.type(name, "kept-draft");
    await userEvent.click(screen.getByTestId("mcp-server-save"));

    expect((await screen.findByTestId("mcp-servers-save-failed")).textContent ?? "").toContain(
      "the store refused the list",
    );
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("kept-draft");
    expect(screen.queryByTestId("mcp-servers-readback")).toBeNull();
    expect(screen.queryByTestId("mcp-servers-saved")).toBeNull();
  });

  it("adds a row and removes one without losing the rest of the draft", async () => {
    const { actions } = hostActions([stdioServer(), remoteServer()]);
    render(<McpServersSection agentId="agent-a" actions={actions} />);

    expect(await screen.findByTestId("mcp-servers-list")).toBeTruthy();
    await userEvent.click(screen.getByTestId("mcp-server-add"));
    expect(screen.getByTestId("mcp-server-row-mcp-row-new-0")).toBeTruthy();
    await userEvent.click(screen.getByTestId("mcp-server-remove-mcp-row-1"));
    expect(screen.queryByTestId("mcp-server-row-mcp-row-1")).toBeNull();
    expect(screen.getByTestId("mcp-server-row-mcp-row-0")).toBeTruthy();
    expect((screen.getByTestId("mcp-server-save") as HTMLButtonElement).disabled).toBe(true);
  });
});
