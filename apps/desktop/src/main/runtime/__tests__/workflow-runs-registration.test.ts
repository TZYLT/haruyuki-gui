/**
 * The workflow-run route is wired into the shell, not merely implemented.
 *
 * The route and the shared reader each have their own unit test; what neither can
 * prove is that the composition root installs the route at all. A route file that
 * is imported by nothing, or a stop that the disposal list forgot, is exactly the
 * shape of a shipped regression that every unit test stays green through: the
 * handler exists, the page asks, and the preload refuses a name no handler was
 * registered under.
 *
 * The composition is therefore built for real here, with the process's IPC face,
 * the pane registry, the sender ledger and the command client replaced by fakes.
 * Electron is mocked because the same function also wires the native dialog and
 * the feedback report; nothing in this file reaches a real window.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
  app: { getPath: vi.fn(() => "C:/stub") },
  shell: { openPath: vi.fn(async () => "") },
}));

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  WORKFLOW_RUNS_CHANNEL,
  type WorkflowRunsReply,
} from "../../../shared/channels/workflow.js";
import { registerConversationCommandRoutes } from "../conversation-command-routes.js";

/** What the composition root is handed; the function's own parameter type. */
type RouteOptions = Parameters<typeof registerConversationCommandRoutes>[0];

/** The pair the pane's claim resolves to. */
const PAIR = { agentId: "agent-a", conversationId: "conversation-a" };

/** The reply the fake child answers a workflow read with. */
const READ_ANSWER = { success: true, runs: [], retention_ms: 300_000 };

/** Every shape the composition root hands to its registrars, replaced. */
function harness() {
  const handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();
  const removed: string[] = [];
  const calls: CommandCall[] = [];

  const ipc = {
    handle(channel: string, listener: (event: unknown, payload?: unknown) => unknown): void {
      handlers.set(channel, listener);
    },
    removeHandler(channel: string): void {
      removed.push(channel);
      handlers.delete(channel);
    },
  };

  const bindings = {
    resolve(senderKey: string, generation: number, token: string) {
      return senderKey === "window-1" && generation === 7 && token === "claim-a" ? PAIR : null;
    },
    claim: async () => ({ kind: "claimed" as const, token: "claim-a" }),
    release: () => undefined,
    releaseSender: () => undefined,
    revokeAll: () => undefined,
    pairs: () => [PAIR],
  };

  const ledger = {
    keyOf(sender: unknown) {
      const value = (sender as { readonly id?: unknown } | null)?.["id"];

      return typeof value === "string" ? value : null;
    },
    generationOf(sender: unknown) {
      const value = (sender as { readonly generation?: unknown } | null)?.["generation"];

      return typeof value === "number" ? value : 0;
    },
    dispose: () => undefined,
  };

  const command = {
    invoke: async (call: CommandCall): Promise<CommandReply> => {
      calls.push(call);

      return { ok: true, completion: "answered", data: READ_ANSWER };
    },
    send: async (): Promise<CommandReply> => ({ ok: true, completion: "accepted" }),
    engineFacts: {
      ready: () => true,
      connection: () => null,
      home: () => null,
      agent: () => null,
      generation: () => 1,
    },
  };

  const options = {
    ipc,
    bindings,
    ledger,
    command,
    store: { select: () => ({ value: null }) },
    settings: {
      writeToolset: async () => ({ ok: false }),
      changes: { subscribe: () => () => undefined },
    },
    catalog: () => null,
    commandsOf: () => null,
    log: () => undefined,
  } as unknown as RouteOptions;

  const stop = registerConversationCommandRoutes(options);

  /**
   * Call the registered workflow handler the way `ipcMain` would.
   *
   * @param request the page's request body
   * @returns the route's reply
   */
  async function read(request: unknown): Promise<WorkflowRunsReply> {
    const handler = handlers.get(WORKFLOW_RUNS_CHANNEL);

    if (handler === undefined) throw new Error("the composition registered no workflow route");

    return (await handler(
      { sender: { id: "window-1", generation: 7 } },
      request,
    )) as WorkflowRunsReply;
  }

  return { calls, handlers, read, removed, stop };
}

describe("the composition root's workflow-run registration", () => {
  it("registers the route on the allowlist's channel and removes it on dispose", () => {
    const { handlers, removed, stop } = harness();

    expect(handlers.has(WORKFLOW_RUNS_CHANNEL)).toBe(true);

    stop();

    expect(removed).toContain(WORKFLOW_RUNS_CHANNEL);
    expect(handlers.has(WORKFLOW_RUNS_CHANNEL)).toBe(false);
  });

  it("reads the claim's pair through the shared read and answers its reading", async () => {
    const { calls, read } = harness();

    const reply = await read({ claim: "claim-a" });

    // The sender went to the process's own command client, with the capability
    // the shared read chose and the pair the claim was verified for.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.capability).toBe("workflow.executionsList");
    expect(calls[0]?.runtime).toEqual({
      agent_id: PAIR.agentId,
      conversation_id: PAIR.conversationId,
    });

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    expect(reply.reading.agentId).toBe(PAIR.agentId);
    expect(reply.reading.retentionMs).toBe(300_000);
    expect(reply.reading.empty).toBe(true);

    // A disposed composition answers nothing: the handler is gone with it.
    const disposed = harness();
    disposed.stop();

    await expect(disposed.read({ claim: "claim-a" })).rejects.toThrow(
      "the composition registered no workflow route",
    );
  });

  it("refuses a request whose claim this window does not hold, and reads nothing", async () => {
    const { calls, read } = harness();

    const reply = await read({ claim: "somebody-else" });

    expect(reply.ok).toBe(false);
    if (reply.ok) return;

    expect(reply.code).toBe("not-claimed");
    expect(calls).toHaveLength(0);
  });
});
