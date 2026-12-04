// @vitest-environment jsdom
/**
 * The working-directory write a VS Code conversation document states to its page.
 *
 * These cases mount the real panel transport host -- the normal entry, with no
 * settings provider anywhere -- and drive the settings message family the way
 * the extension host does: answer the context read, resolve or refuse the write,
 * and push a new context. The route the page reads must state the write only for
 * the pair the host itself stated, stamp it with the host's generation, and
 * return the engine's confirmed reading rather than the directory that was
 * typed.
 */

import { act, render, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useConversationTransport, type ConversationCommandTransport } from "@haruyuki/ui";

import { PanelTransportHost } from "../panel-transport-host.js";
import { createSessionViews } from "../session-views.js";

/** The pair the extension host resolved for this document. */
const PAIR = { agentId: "agent-1", conversationId: "conv-1" };

/** Every message this document posted to the host. */
const posted: unknown[] = [];

/** The command transport the page reads, as the document last published it. */
let published: ConversationCommandTransport | undefined;

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    posted.push(message);
  },
  getState: () => ({}),
  setState: () => undefined,
};

/** Publish the slot the page reads, so a case can inspect it. */
function Capture(): ReactElement | null {
  const transport = useConversationTransport();

  published = transport.commands;

  return null;
}

/** Mount the host for one document, as the extension host's document would. */
function mountHost(): void {
  posted.length = 0;
  published = undefined;

  render(
    <PanelTransportHost
      conversationId={PAIR.conversationId}
      agentId={PAIR.agentId}
      sessionViews={createSessionViews()}
    >
      <Capture />
    </PanelTransportHost>,
  );
}

/** One message the host would post into the document. */
function dispatchMessage(data: Record<string, unknown>): void {
  globalThis.dispatchEvent(new MessageEvent("message", { data }));
}

/** @returns the id of the context read this document posted */
function contextReadId(): string {
  const read = posted
    .filter((message) => (message as { kind?: unknown }).kind === "settings.context.read")
    .at(-1);
  const requestId = (read as { requestId?: unknown } | undefined)?.requestId;

  if (typeof requestId !== "string") throw new Error("the document posted no context read");

  return requestId;
}

/** Answer the document's context read with the pair and generation the host owns. */
function answerContext(
  scope: { readonly agentId: string; readonly conversationId: string } | null,
  generation: number,
): void {
  act(() => {
    dispatchMessage({
      kind: "settings.context",
      requestId: contextReadId(),
      scope,
      generation,
    });
  });
}

/** The last write the document posted, as the host would read it. */
function lastWrite(): { readonly requestId: string; readonly params?: unknown } {
  const write = posted
    .filter((message) => (message as { kind?: unknown }).kind === "settings.action")
    .at(-1);
  const requestId = (write as { requestId?: unknown } | undefined)?.requestId;

  if (typeof requestId !== "string") throw new Error("the document posted no write");

  return { requestId, params: (write as { params?: unknown }).params };
}

beforeEach(() => {
  Object.defineProperty(globalThis, "acquireVsCodeApi", {
    value: () => api,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
});

describe("the VS Code conversation document's working-directory write", () => {
  it("waits for the host's context instead of stating a write nobody is bound to", () => {
    mountHost();

    // The document asked, but this build's host has not answered yet, so the
    // page must not be handed a verb that would wait on an unbound target.
    expect(published?.settings?.writeCwd).toBeUndefined();
  });

  it("states the write for the host's pair and stamps the host's generation", async () => {
    mountHost();

    answerContext(PAIR, 12);

    await waitFor(() => {
      expect(published?.settings?.writeCwd).toBeDefined();
    });
    expect(published?.settings?.scope).toEqual(PAIR);
    expect(published?.settings?.generation).toBe(12);
  });

  it("sends the path as one argument and returns the engine's confirmed reading", async () => {
    mountHost();

    answerContext(PAIR, 12);
    await waitFor(() => {
      expect(published?.settings?.writeCwd).toBeDefined();
    });

    const write = published?.settings?.writeCwd;

    if (write === undefined) throw new Error("the route stated no write");

    const pending = write({ scope: PAIR, generation: 12, cwd: "C:/working dir" });
    const { requestId, params } = lastWrite();

    // The spaces are part of one directory string; the request is not divided.
    expect(params).toMatchObject({ scope: PAIR, generation: 12, cwd: "C:/working dir" });

    act(() => {
      dispatchMessage({
        kind: "settings.action.result",
        requestId,
        value: { ok: true, value: { cwd: "C:/working dir" } },
      });
    });

    await expect(pending).resolves.toEqual({ ok: true, value: { cwd: "C:/working dir" } });
  });

  it("turns the host's refusal into a refusal without claiming the write landed", async () => {
    mountHost();

    answerContext(PAIR, 12);
    await waitFor(() => {
      expect(published?.settings?.writeCwd).toBeDefined();
    });

    const write = published?.settings?.writeCwd;

    if (write === undefined) throw new Error("the route stated no write");

    const pending = write({ scope: PAIR, generation: 12, cwd: "C:/working dir" });
    const { requestId } = lastWrite();
    const sentence = "This settings page is showing an older connection. Read it again.";

    act(() => {
      dispatchMessage({ kind: "settings.action.failed", requestId, message: sentence });
    });

    await expect(pending).resolves.toEqual({
      ok: false,
      failure: { phase: "read", detail: sentence },
    });
  });

  it("offers no write for another pane's context", async () => {
    mountHost();

    answerContext({ agentId: "agent-1", conversationId: "conv-2" }, 12);

    await waitFor(() => {
      expect(published?.settings?.generation).toBe(12);
    });
    expect(published?.settings?.writeCwd).toBeUndefined();
  });

  it("offers no write while the host has no verified pair", async () => {
    mountHost();

    answerContext(null, 3);

    await waitFor(() => {
      expect(published?.settings?.generation).toBe(3);
    });
    expect(published?.settings?.writeCwd).toBeUndefined();
  });

  it("follows the host's context push, so a later write carries the new generation", async () => {
    mountHost();

    answerContext(PAIR, 12);
    await waitFor(() => {
      expect(published?.settings?.writeCwd).toBeDefined();
    });

    act(() => {
      dispatchMessage({
        kind: "settings.context",
        requestId: "context-push",
        scope: PAIR,
        generation: 13,
      });
    });

    await waitFor(() => {
      expect(published?.settings?.generation).toBe(13);
    });
    expect(published?.settings?.writeCwd).toBeDefined();
  });
});
