// @vitest-environment jsdom
/**
 * The page's half of the command channel, over the webview's own channel.
 *
 * The page cannot reach the extension host, so it posts an ask and settles it
 * with the answer that names it. These cases pin the pair of names that makes
 * that safe -- a reply out of order or from another binding must not settle this
 * page's ask -- and what a page that has lost its document does with the answers
 * that arrive afterwards.
 */

import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useConversationTransport, type ConversationCommandTransport } from "@haruyuki/ui";

import { PanelTransportHost } from "../panel-transport-host.js";

/** Every message this page posted to the host. */
const posted: Array<Record<string, unknown>> = [];

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    posted.push(message as Record<string, unknown>);
  },
  getState: () => ({}),
  setState: () => undefined,
};

/**
 * Hand the document a message the way the extension host would.
 *
 * @param data the message body
 */
function fromHost(data: unknown): void {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  });
}

/** Let everything an answer scheduled run. */
function settleQueued(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** The asks this page posted, in order. */
function asks(): Array<Record<string, unknown>> {
  return posted.filter((message) => message["kind"] === "command.run");
}

/**
 * Mount the provider over a probe that exposes the command transport.
 *
 * @param options the binding the panel resolved
 * @returns the transport, the unmount hook and a way to read its value
 */
function mount(options: { readonly agentId?: string | null } = {}): {
  readonly commands: () => ConversationCommandTransport | undefined;
  readonly unmount: () => void;
} {
  let seen: ConversationCommandTransport | undefined;

  function Capture(): ReactElement {
    const transport = useConversationTransport();

    seen = transport.commands;

    return <span />;
  }

  const rendered = render(
    <PanelTransportHost
      conversationId="conv-1"
      {...(options.agentId === undefined ? {} : { agentId: options.agentId })}
    >
      <Capture />
    </PanelTransportHost>,
  );

  return {
    commands: () => seen,
    unmount: () => {
      rendered.unmount();
    },
  };
}

beforeEach(() => {
  posted.length = 0;
  Object.defineProperty(globalThis, "acquireVsCodeApi", {
    value: () => api,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
});

describe("the page's command channel", () => {
  it("posts the action with the binding and both names, and settles on its answer", async () => {
    const page = mount({ agentId: "agent-a" });
    const commands = page.commands();

    expect(commands).toBeDefined();

    const pending = commands?.run("session rename", "a new title");

    const ask = asks()[0];

    expect(ask).toMatchObject({
      kind: "command.run",
      agentId: "agent-a",
      conversationId: "conv-1",
      path: "session rename",
      args: "a new title",
    });
    expect(typeof ask?.["nonce"]).toBe("string");
    expect(typeof ask?.["bindingNonce"]).toBe("string");

    fromHost({
      kind: "command.run.reply",
      nonce: ask?.["nonce"],
      bindingNonce: ask?.["bindingNonce"],
      reply: { ok: true, completion: "answered", data: { output: "renamed" } },
    });

    await expect(pending).resolves.toEqual({ kind: "completed", output: "renamed" });
  });

  it("leaves a reply for another binding alone, then settles on the one that names this ask", async () => {
    const page = mount({ agentId: "agent-a" });
    const commands = page.commands();
    const pending = commands?.run("new", "");
    const ask = asks()[0];

    let settled = false;

    void pending?.then(() => {
      settled = true;
    });

    // The previous binding's answer, arriving after this page rebound. Settling
    // it here would report an outcome for a command this binding never ran.
    fromHost({
      kind: "command.run.reply",
      nonce: ask?.["nonce"],
      bindingNonce: "panel-binding-from-before",
      reply: { ok: false, code: "REJECTED", detail: "wrong binding" },
    });

    await settleQueued();

    expect(settled).toBe(false);

    fromHost({
      kind: "command.run.reply",
      nonce: ask?.["nonce"],
      bindingNonce: ask?.["bindingNonce"],
      reply: { ok: true, completion: "answered", data: {} },
    });

    await settleQueued();

    expect(settled).toBe(true);
  });

  it("drops a second answer for an ask that is no longer waiting", async () => {
    const page = mount({ agentId: "agent-a" });
    const commands = page.commands();
    const pending = commands?.run("fork", "");
    const ask = asks()[0];

    fromHost({
      kind: "command.run.reply",
      nonce: ask?.["nonce"],
      bindingNonce: ask?.["bindingNonce"],
      reply: { ok: true, completion: "answered", data: { output: "forked" } },
    });

    // A duplicate is a late reply; resolving nothing is what keeps it from
    // overwriting an outcome the reader has already been shown.
    fromHost({
      kind: "command.run.reply",
      nonce: ask?.["nonce"],
      bindingNonce: ask?.["bindingNonce"],
      reply: { ok: false, code: "REJECTED", detail: "a duplicate" },
    });

    await expect(pending).resolves.toEqual({ kind: "completed", output: "forked" });
  });

  it("refuses an action outside the whitelist without posting it", async () => {
    const page = mount({ agentId: "agent-a" });
    const commands = page.commands();

    expect(commands?.supports("reload")).toBe(false);
    expect(commands?.supports("session rename")).toBe(true);

    await expect(commands?.run("reload", "")).resolves.toMatchObject({ kind: "refused" });
    expect(asks()).toHaveLength(0);
  });

  it("settles a waiting ask as unknown when the page goes away", async () => {
    const page = mount({ agentId: "agent-a" });
    const commands = page.commands();
    const pending = commands?.run("btw", "a side question");

    page.unmount();

    // The answer may arrive after the document is gone, so the promise settles
    // rather than leaving the reader's button spinning in a page nobody sees.
    await expect(pending).resolves.toEqual({ kind: "unknown" });
  });

  it("offers no command transport before the host resolved a binding", () => {
    const page = mount();

    expect(page.commands()).toBeUndefined();
  });
});
