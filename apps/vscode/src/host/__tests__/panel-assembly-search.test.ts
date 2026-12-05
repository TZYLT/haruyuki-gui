/**
 * The search direction at the panel assembly's boundary.
 *
 * The panel skeleton builds no page directions: it installs the one inbound
 * subscription, hands every document message to the link its factory returned,
 * and releases that link when the panel goes. The search forwarder is built by
 * the page link instead, because that is the object that holds the core pipe and
 * the conversation the host confirmed for the panel; the skeleton has neither.
 *
 * The two cases below pin the other half of that seam, which no test of the
 * forwarder or of the page link can show: a `search.page.request` that reaches
 * the assembly reaches the forwarder, and the assembly's own `release` is what
 * silences it. `vscode` is replaced with the one member this path touches --
 * assembling a panel without an editor would otherwise fail at module load.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { assemblePanel } from "../panel-assembly.js";
import { createSearchPageLink } from "../search-page-link.js";

vi.mock("vscode", () => ({
  commands: { executeCommand: vi.fn() },
}));

/** The pair the host confirmed for the panel. */
const PAIR = { agentId: "agent-a", conversationId: "default" };

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One engine answer with a single readable user message. */
function engineAnswer(text: string): unknown {
  return {
    success: true,
    results: [
      {
        message_id: "message-1",
        created_at: "2026-01-01T00:00:00.000Z",
        agent_id: PAIR.agentId,
        conversation_id: PAIR.conversationId,
        message_type: "user_message",
        content: text,
      },
    ],
  };
}

/** One search request as the document posts it. */
function request(requestId: string): Record<string, unknown> {
  return { kind: "search.page.request", requestId, query: "needle", allAgents: false };
}

/**
 * Assemble a search panel over a double of the editor's webview.
 *
 * @returns the assembled panel, the messages it posted and the inbound listener
 *   the assembly installed
 */
function assemble() {
  const posted: Record<string, unknown>[] = [];
  const calls: CommandCall[] = [];

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return answered(engineAnswer("found"));
  });

  const search = createSearchPageLink({
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    invoke,
    binding: () => PAIR,
    log: () => undefined,
  });

  let inbound: ((raw: unknown) => void) | null = null;

  /**
   * Read the listener the assembly installed.
   *
   * A local read of a mutable cell rather than the variable itself: the cell is
   * written from inside the editor double, and a case that read the variable
   * after the assembly had been given a chance to subscribe would otherwise be
   * narrowed to its initial `null`.
   *
   * @returns the installed listener
   */
  function installed(): (raw: unknown) => void {
    const listener = inbound;

    if (listener === null) throw new Error("the assembly installed no inbound subscription");

    return listener;
  }

  const panel = {
    active: true,
    visible: true,
    webview: {
      postMessage(message: unknown): unknown {
        posted.push(message as Record<string, unknown>);

        return Promise.resolve(true);
      },
      onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void } {
        inbound = listener;

        // The listener is kept callable after disposal on purpose: the panel's
        // release must be what silences the direction, so the late-message case
        // below has to be able to call the very function the assembly installed.
        return { dispose: () => undefined };
      },
    },
    onDidChangeViewState(): { dispose(): void } {
      return { dispose: () => undefined };
    },
  };

  const assembled = assemblePanel({
    panel: panel as unknown as Parameters<typeof assemblePanel>[0]["panel"],
    pageId: "search",
    params: {},
    instanceKey: null,
    home: null,
    targetKey: null,
    log: () => undefined,
    fillDocument: () => undefined,
    createLink: () => ({
      receive: (raw: unknown) => {
        search.receive(raw);
      },
      dispose: () => {
        search.dispose();
      },
    }),
  });

  assembled.activate();

  return { assembled, posted, calls, invoke, inbound: installed() };
}

describe("the panel assembly and the search forwarder", () => {
  it("carries a document's request into the forwarder", async () => {
    const test = assemble();

    test.inbound(request("search-1"));

    await vi.waitFor(() => {
      expect(test.posted.some((message) => message["kind"] === "search.page.result")).toBe(true);
    });

    expect(test.calls[0]).toMatchObject({ capability: "message.search" });
    expect(test.posted.find((message) => message["kind"] === "search.page.result")).toMatchObject({
      kind: "search.page.result",
      requestId: "search-1",
    });
  });

  it("releases the forwarder when the panel is released", async () => {
    const test = assemble();
    // The listener the assembly installed stays callable after `release`; that is
    // exactly the late message the teardown has to survive.
    const late = test.inbound;

    test.assembled.release();

    late(request("search-2"));

    await Promise.resolve();

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted.some((message) => message["kind"] === "search.page.result")).toBe(false);
  });
});
