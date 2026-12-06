/**
 * The directions a panel's document speaks through, rebuilt when a refill moves
 * the conversation.
 *
 * A page this shell shows once per window is not created again when a later open
 * names it: the panel is revealed and its document refilled with the new params
 * (`./panel.ts`, the one caller of `applyParams`). The document reads its params
 * once, and so does the link the assembly built for it -- the factory receives
 * them, and the pair a link answers for is derived from them. Left alone, a
 * refill that names another conversation therefore leaves the page reading and
 * stamping the conversation it was opened for.
 *
 * Why the memory direction sits on the end of the link
 *   The link is opaque to the assembly, so the reader-visible half of the claim --
 *   which agent and conversation a read is sent under -- needs a real direction.
 *   `createMemoryPageLink` is one, and its binding is injected, so this file
 *   builds the same shape the composition root does, out of the params the
 *   factory was handed. The stamp is the envelope's `runtime` pair and the scope
 *   every answer carries, which is exactly what a stale link got wrong.
 *
 * Why this file is its own
 *   `panel-assembly-search.test.ts` owns the search forwarder at the same seam and
 *   says so in its header; this is the pair a panel's directions are built for,
 *   not a page family. Keeping the two apart keeps each file's stated subject
 *   true.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createMemoryPageLink } from "../memory-page-link.js";
import { assemblePanel, type PanelAssemblyInput, type PanelLink } from "../panel-assembly.js";

vi.mock("vscode", () => ({
  commands: { executeCommand: vi.fn() },
}));

/** One conversation pair, as the host confirms one. */
interface Pair {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The conversation the panel was opened for. */
const PINNED: Pair = { agentId: "agent-a", conversationId: "conv-a" };

/** The conversation the window is on when the second open arrives. */
const WINDOW: Pair = { agentId: "agent-b", conversationId: "conv-b" };

/** The params an open naming one conversation carries. */
function paramsOf(pair: Pair): Readonly<Record<string, unknown>> {
  return { agentId: pair.agentId, conversationId: pair.conversationId };
}

/**
 * Read one params member as an id, the way the target rule does.
 *
 * @param value one untrusted params member
 * @returns the id, or `null` when the member names none
 */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The pair a link built from these params answers for.
 *
 * The composition root derives it with the target rule: a record naming a
 * conversation answers for that pair, and one naming none follows the
 * conversation the window is on. Both halves are modelled because a refill with
 * empty params is one of the cases below.
 *
 * @param params the params the factory was handed
 * @param window the conversation the window is on, or `null` before one settles
 * @returns the pair, or `null` when no pair can be named
 */
function pairOf(params: Readonly<Record<string, unknown>>, window: Pair | null): Pair | null {
  const conversationId = idOf(params["conversationId"]);

  if (conversationId === null) return window;

  const agentId = idOf(params["agentId"]) ?? window?.agentId ?? null;

  return agentId === null ? null : { agentId, conversationId };
}

/** One link the assembly asked for, and what a case reads back from it. */
interface BuiltLink {
  /** The params the factory received. */
  readonly params: Readonly<Record<string, unknown>>;
  /** The pair the direction built for them answers for. */
  readonly pair: Pair | null;
  /** How many times this link was disposed; more than one is a double release. */
  disposes: number;
  /** The inbound subscriptions installed when this link was built. */
  readonly listeners: number;
  /** How many links before this one had already been disposed. */
  readonly disposedBefore: number;
}

/**
 * Assemble a memory panel over a double of the editor's webview.
 *
 * @param params the params the first fill carries
 * @param window the conversation the window is on, or `null` before one settles
 * @returns the assembly, its fills, the links built, the messages posted, the
 *   calls the reads made and a way to send the document's next message
 */
function assemble(params: Readonly<Record<string, unknown>>, window: Pair | null = WINDOW) {
  const fills: Readonly<Record<string, unknown>>[] = [];
  const built: BuiltLink[] = [];
  const posted: Record<string, unknown>[] = [];
  const calls: CommandCall[] = [];
  const listeners = new Set<(raw: unknown) => void>();

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    // The read's shape is not this file's subject; that it was sent under a pair
    // is. A refusal still answers the page, so the case can read the stamp back
    // off the message the document received.
    return {
      ok: false,
      code: "COMMAND_CAPABILITY_UNAVAILABLE",
      detail: "there is no engine behind this test",
    };
  });

  const panel = {
    active: true,
    visible: true,
    webview: {
      postMessage(message: unknown): Promise<boolean> {
        posted.push(message as Record<string, unknown>);

        return Promise.resolve(true);
      },
      onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void } {
        listeners.add(listener);

        return {
          dispose(): void {
            listeners.delete(listener);
          },
        };
      },
    },
    onDidChangeViewState(): { dispose(): void } {
      return { dispose: () => undefined };
    },
  };

  const assembled = assemblePanel({
    panel: panel as unknown as PanelAssemblyInput["panel"],
    pageId: "memory",
    params,
    instanceKey: null,
    home: "home-a",
    targetKey: null,
    log: () => undefined,
    fillDocument: (_panel, _pageId, next) => {
      fills.push(next);
    },
    createLink: (_panel, _pageId, _instanceKey, linkParams): PanelLink => {
      const pair = pairOf(linkParams ?? {}, window);
      const entry: BuiltLink = {
        params: linkParams ?? {},
        pair,
        disposes: 0,
        listeners: listeners.size,
        disposedBefore: built.reduce((total, link) => total + link.disposes, 0),
      };

      built.push(entry);

      const memory = createMemoryPageLink({
        post: (message) => {
          posted.push(message as Record<string, unknown>);
        },
        invoke,
        binding: () => pair,
        log: () => undefined,
      });

      // The page link states the pair its document came up for, so a document
      // that reloaded is told which conversation it is drawing before anything
      // is read. The double says the same thing, once per document.
      memory.publishBinding();

      return {
        receive(raw: unknown): void {
          memory.receive(raw);
        },
        dispose(): void {
          entry.disposes += 1;
          memory.dispose();
        },
      };
    },
  });

  assembled.activate();

  /**
   * Send one message as the document would, to the subscriptions installed now.
   *
   * @param raw one message from the document
   */
  function send(raw: unknown): void {
    for (const listener of [...listeners]) listener(raw);
  }

  return { assembled, fills, built, posted, calls, send, listeners };
}

/** One folder-listing request, as the document posts it. */
function readRequest(requestId: string): Record<string, unknown> {
  return { kind: "memory.page.request", requestId, action: "list" };
}

describe("the panel assembly and the conversation its directions answer for", () => {
  it("builds the directions again when a refill names another conversation", () => {
    const test = assemble(paramsOf(PINNED));

    // The panel's first link answers for the conversation it was opened for.
    expect(test.built.map((link) => link.pair)).toEqual([PINNED]);

    test.assembled.applyParams(paramsOf(WINDOW));

    // The refilled document reads another conversation, and the link is derived
    // from the params: the factory is asked a second time, with the params the
    // document now has, and the first link is let go so nothing of the old
    // conversation keeps reading or posting into this document.
    expect(test.built.map((link) => link.params)).toEqual([paramsOf(PINNED), paramsOf(WINDOW)]);
    expect(test.built.map((link) => link.pair)).toEqual([PINNED, WINDOW]);
    expect(test.built[0]?.disposes).toBe(1);
    expect(test.built[1]?.disposes).toBe(0);
    expect(test.assembled.params).toEqual(paramsOf(WINDOW));
  });

  it("stamps a read after the refill with the pair the refill named", async () => {
    const test = assemble(paramsOf(PINNED));

    test.send(readRequest("read-1"));

    await vi.waitFor(() => {
      expect(test.calls).toHaveLength(1);
    });

    expect(test.calls[0]?.runtime).toEqual({
      agent_id: PINNED.agentId,
      conversation_id: PINNED.conversationId,
    });

    test.assembled.applyParams(paramsOf(WINDOW));
    test.send(readRequest("read-2"));

    await vi.waitFor(() => {
      expect(test.calls).toHaveLength(2);
      expect(
        test.posted.some(
          (message) =>
            message["kind"] === "memory.page.failed" && message["requestId"] === "read-2",
        ),
      ).toBe(true);
    });

    // The second read belongs to the refilled document, so it must be sent and
    // answered under the conversation that document shows. A stale link carried
    // the first pair, which a reader saw as the second conversation's page
    // drawing the first conversation's agent and graph with no warning.
    expect(test.calls[1]?.runtime).toEqual({
      agent_id: WINDOW.agentId,
      conversation_id: WINDOW.conversationId,
    });
    expect(
      test.posted.find(
        (message) => message["kind"] === "memory.page.failed" && message["requestId"] === "read-2",
      ),
    ).toMatchObject({ scope: { agentId: WINDOW.agentId } });
  });

  it("tells the refilled document the pair its new directions answer for", () => {
    const test = assemble(paramsOf(PINNED));
    const before = test.posted.length;

    test.assembled.applyParams(paramsOf(WINDOW));

    const added = test.posted.slice(before);
    const bindings = added.filter((message) => message["kind"] === "memory.page.binding");

    // One statement, for the pair the document now draws: the document that was
    // told the old pair is gone with the old html.
    expect(bindings).toHaveLength(1);
    expect(bindings[0]).toMatchObject({ scope: { agentId: WINDOW.agentId } });

    // The replacement document is announced to and told its flags, each once.
    expect(added.filter((message) => message["kind"] === "boot")).toHaveLength(1);
    expect(added.filter((message) => message["kind"] === "page.visibility")).toHaveLength(1);
  });

  it("keeps the directions it has when a refill lands on the same conversation", () => {
    const test = assemble(paramsOf(PINNED));

    test.assembled.applyParams({ ...paramsOf(PINNED), section: "graph" });

    // A refill that only moves the document inside one conversation is not a
    // reason to build the engine directions again: the pair they answer for did
    // not move, so the document is filled anew and the link is left alone.
    expect(test.fills).toHaveLength(2);
    expect(test.built).toHaveLength(1);
    expect(test.built[0]?.disposes).toBe(0);
  });

  it("follows the window when a pinned panel is refilled with no params", () => {
    const test = assemble(paramsOf(PINNED));

    // The sidebar entry opens the page with empty params: a page that names no
    // conversation follows the one the window is on.
    test.assembled.applyParams({});

    expect(test.built.map((link) => link.pair)).toEqual([PINNED, WINDOW]);

    // What the reader should see: the memory page stops drawing the pinned
    // conversation and draws the window's, because the directions it now speaks
    // through answer for the window's pair. There is no stale agent left behind.
    expect(
      test.posted.filter((message) => message["kind"] === "memory.page.binding").at(-1),
    ).toMatchObject({ scope: { agentId: WINDOW.agentId } });
  });

  it("lets go of the old subscription before the new directions exist", () => {
    const test = assemble(paramsOf(PINNED));
    const oldListener = [...test.listeners][0];

    test.assembled.applyParams(paramsOf(WINDOW));

    // The order the teardown has to keep: when the second link was built, no
    // inbound subscription existed and the first link had already been disposed.
    // A listener installed across the rebuild would hand a document message to a
    // link that had let go, and a link built beside the old one would leave two
    // sets of channels answering for one document.
    expect(test.built[1]?.listeners).toBe(0);
    expect(test.built[1]?.disposedBefore).toBe(1);

    // And nothing is left of the first subscription: one listener, the new one.
    expect(test.listeners.size).toBe(1);
    expect(test.listeners.has(oldListener as (raw: unknown) => void)).toBe(false);
  });

  it("releases the rebuilt link when the panel is released, once", () => {
    const test = assemble(paramsOf(PINNED));

    test.assembled.applyParams(paramsOf(WINDOW));
    test.assembled.release();
    test.assembled.release();

    // Both links are released, and the second close is a no-op rather than a
    // second release of the one that is still current.
    expect(test.built.map((link) => link.disposes)).toEqual([1, 1]);
    expect(test.listeners.size).toBe(0);
  });
});
