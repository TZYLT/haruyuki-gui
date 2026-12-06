/**
 * @vitest-environment jsdom
 *
 * The MCP server and hook sections as this shell's settings entry draws them.
 *
 * The sections are only reachable when the host injects their groups, so these
 * cases drive the registry's real entry through the posted message family: the
 * context carries a bound pair, the route asks the host under its own action
 * name, and every request is stamped with the generation the document draws.
 *
 * Three promises are what the save cases exist to keep:
 *
 *   secrets are values           an untouched row is saved with the stored
 *                                secret verbatim, never the display mask;
 *   consent comes first          a hook layer is only sent after the host's
 *                                confirmation answered yes, and a declined one
 *                                sends nothing;
 *   a refusal keeps the draft    the engine's classified sentence is drawn and
 *                                the reader's edit stays on screen.
 */

import { createElement } from "react";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  LocaleProvider,
  settingsPage,
  type AgentRow,
  type PageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import { withSettingsHome } from "../settings-page-host.js";

/** The pair the document is told it is bound to. */
const SCOPE = { agentId: "agent-a", conversationId: "conversation-a" } as const;
const GENERATION = 1;

const agent: AgentRow = { id: "agent-a", name: "Memo" };

/** One stored server, with a secret in its environment. */
const storedServer = {
  name: "fs",
  transport: "stdio",
  command: "node",
  args: ["server.js"],
  env: { TOKEN: "s3cr3t" },
} as const;

/** One stored hook layer with a single command hook. */
const storedLayer = {
  PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] }],
} as const;

/** One answered document: what it posted and helpers to answer its requests. */
interface DocumentDouble {
  readonly posted: Record<string, unknown>[];
  mount(): void;
  /** Answer the last pending action of one name, as the host does. */
  answer(action: string, value: unknown): Promise<void>;
  /** Post the context the host would publish for this document. */
  answerContext(): Promise<void>;
}

/** One message the host would post into the document. */
function dispatchMessage(data: Record<string, unknown>): void {
  globalThis.dispatchEvent(new MessageEvent("message", { data }));
}

/** The webview double the wrapper talks to. */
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
    async answerContext(): Promise<void> {
      let request: Record<string, unknown> | undefined;

      await waitFor(() => {
        request = posted.findLast((message) => message["kind"] === "settings.context.read");
        expect(request).toBeDefined();
      });

      act(() => {
        dispatchMessage({
          kind: "settings.context",
          requestId: request?.["requestId"],
          scope: SCOPE,
          generation: GENERATION,
        });
      });
    },
  };
}

/** Mount the wrapper, settle the route and bind the pair the settings belong to. */
async function mountBound(): Promise<DocumentDouble> {
  const document = documentDouble();
  document.mount();

  // The wrapper asks for the engine's agent list to choose between the first-run
  // guide and the ordinary page; one agent selects the ordinary page.
  await document.answer("readAgents", { ok: true, value: [agent] });
  await document.answerContext();

  // The connection generation moved with the context, so the route is checked
  // again against the new boundary before the page is drawn.
  await document.answer("readAgents", { ok: true, value: [agent] });

  return document;
}

/** Open one route of the grouped layout. */
async function openRoute(name: string): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name }));
}

afterEach(() => {
  cleanup();
  delete (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
  resetWebviewApi();
});

describe("the MCP server section in the settings entry", () => {
  it("reads through the host's action name with the agent and generation it draws", async () => {
    const document = await mountBound();
    await openRoute("MCP servers");

    await document.answer("readMcpServers", { ok: true, value: [storedServer] });

    const section = await screen.findByTestId("settings-page-mcp-servers");

    expect(within(section).getByText("fs")).toBeTruthy();

    const request = document.posted.findLast(
      (message) => message["kind"] === "settings.action" && message["action"] === "readMcpServers",
    );

    expect(request?.["params"]).toEqual({ agentId: SCOPE.agentId, generation: GENERATION });
  });

  it("saves an untouched row with its stored secret verbatim, never the mask", async () => {
    const document = await mountBound();
    await openRoute("MCP servers");
    await document.answer("readMcpServers", { ok: true, value: [storedServer] });

    fireEvent.click(await screen.findByTestId("mcp-server-edit-mcp-row-0"));
    fireEvent.change(await screen.findByLabelText("Command"), {
      target: { value: "node2" },
    });
    fireEvent.click(screen.getByTestId("mcp-server-save"));

    let save: Record<string, unknown> | undefined;

    await waitFor(() => {
      save = document.posted.findLast(
        (message) =>
          message["kind"] === "settings.action" && message["action"] === "saveMcpServers",
      );
      expect(save).toBeDefined();
    });

    const params = save?.["params"] as Record<string, unknown>;
    const servers = params["servers"] as readonly Record<string, unknown>[];

    expect(params["agentId"]).toBe(SCOPE.agentId);
    expect(params["generation"]).toBe(GENERATION);
    // Only the command changed; the stored token and the untouched arguments
    // travel back exactly as they were read.
    expect(servers).toEqual([
      {
        name: "fs",
        transport: "stdio",
        command: "node2",
        args: ["server.js"],
        env: { TOKEN: "s3cr3t" },
      },
    ]);

    await document.answer("saveMcpServers", {
      ok: true,
      value: [{ ...storedServer, command: "node2" }],
    });

    expect(await screen.findByTestId("mcp-servers-saved")).toBeTruthy();
  });

  it("reveals one row's stored values through the host's reveal verb", async () => {
    const document = await mountBound();
    await openRoute("MCP servers");
    await document.answer("readMcpServers", { ok: true, value: [storedServer] });

    fireEvent.click(await screen.findByTestId("mcp-server-reveal-mcp-row-0"));

    await document.answer("revealMcpSecrets", {
      ok: true,
      value: [{ key: "TOKEN", value: "s3cr3t" }],
    });

    const revealed = await screen.findByTestId("mcp-secret-value");

    expect(revealed.textContent).toBe("s3cr3t");
  });
});

describe("the hooks section in the settings entry", () => {
  it("saves only after the host's confirmation accepted, and draws the read-back", async () => {
    const document = await mountBound();
    await openRoute("Hooks");

    await document.answer("readHooksConfig", { ok: true, value: storedLayer });

    fireEvent.change(await screen.findByLabelText("Command"), {
      target: { value: "echo bye" },
    });
    fireEvent.click(screen.getByTestId("hooks-save"));

    let confirmation: Record<string, unknown> | undefined;

    await waitFor(() => {
      confirmation = document.posted.findLast(
        (message) =>
          message["kind"] === "settings.action" && message["action"] === "confirmHooksSave",
      );
      expect(confirmation).toBeDefined();
    });

    expect(confirmation?.["params"]).toEqual({
      layer: "user",
      // Editing the stored command replaces one matcher entry with another, so
      // the host is asked about one addition and one removal.
      changes: { added: 1, removed: 1, disabledChanged: false },
    });

    // Nothing is written before the answer.
    expect(
      document.posted.some(
        (message) =>
          message["kind"] === "settings.action" && message["action"] === "saveHooksConfig",
      ),
    ).toBe(false);

    await document.answer("confirmHooksSave", { approved: true });

    let save: Record<string, unknown> | undefined;

    await waitFor(() => {
      save = document.posted.findLast(
        (message) =>
          message["kind"] === "settings.action" && message["action"] === "saveHooksConfig",
      );
      expect(save).toBeDefined();
    });

    expect(save?.["params"]).toEqual({
      layer: "user",
      generation: GENERATION,
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo bye" }] }],
      },
    });

    await document.answer("saveHooksConfig", {
      ok: true,
      value: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo bye" }] }],
      },
    });

    expect(await screen.findByTestId("hooks-saved")).toBeTruthy();
  });

  it("sends no write when the confirmation is declined, and keeps the draft", async () => {
    const document = await mountBound();
    await openRoute("Hooks");

    await document.answer("readHooksConfig", { ok: true, value: storedLayer });

    const command = await screen.findByLabelText("Command");

    fireEvent.change(command, { target: { value: "echo bye" } });
    fireEvent.click(screen.getByTestId("hooks-save"));

    await document.answer("confirmHooksSave", { approved: false });

    // Let the declined answer settle before proving nothing followed it.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });

    expect(
      document.posted.some(
        (message) =>
          message["kind"] === "settings.action" && message["action"] === "saveHooksConfig",
      ),
    ).toBe(false);
    expect((screen.getByLabelText("Command") as HTMLInputElement).value).toBe("echo bye");
  });

  it("draws the engine's classified refusal and keeps the reader's draft", async () => {
    const document = await mountBound();
    await openRoute("Hooks");

    await document.answer("readHooksConfig", { ok: true, value: storedLayer });

    fireEvent.change(await screen.findByLabelText("Command"), {
      target: { value: "echo bye" },
    });
    fireEvent.click(screen.getByTestId("hooks-save"));

    await document.answer("confirmHooksSave", { approved: true });

    await document.answer("saveHooksConfig", {
      ok: false,
      failure: { phase: "save", detail: "the hooks layer is not writable (permission)" },
    });

    const failure = await screen.findByTestId("hooks-save-failed");

    expect(failure.textContent).toContain("the hooks layer is not writable (permission)");
    // A refused save is not a reason to replace the reader's work.
    expect((screen.getByLabelText("Command") as HTMLInputElement).value).toBe("echo bye");
    expect(screen.queryByTestId("hooks-saved")).toBeNull();
  });
});
