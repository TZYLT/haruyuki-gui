// @vitest-environment jsdom
/**
 * The panel's four verbs, over the webview's own channel.
 *
 * The panel is the one shell whose page cannot call the extension host directly:
 * it posts a message and waits for one back. These cases pin the two rules that
 * makes delicate -- an answer nobody asked for must not resolve a later ask, and
 * a refused send has to come back as a refusal rather than silence.
 */

import { act, render } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useConversationTransport } from "@haruyuki/ui";
import type { SendOutcome } from "@haruyuki/ui";

import { PanelTransportHost } from "../panel-transport-host.js";

/** Every message this page posted to the host. */
const posted: unknown[] = [];

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    posted.push(message);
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

/** A child that exposes the transport's four verbs as buttons. */
function Probe(props: {
  readonly onSend: (text: string) => Promise<SendOutcome>;
  readonly onStop: () => void;
  readonly onRead: (id: string) => Promise<string | null>;
  readonly onWrite: (text: string) => Promise<void>;
}): ReactElement {
  const [outcome, setOutcome] = useState<string>("");
  const [draft, setDraft] = useState<string>("");

  return (
    <>
      <button
        data-testid="send"
        onClick={() => {
          void props.onSend("hello").then((result) => setOutcome(result.kind));
        }}
      >
        send
      </button>
      <button data-testid="stop" onClick={() => props.onStop()}>
        stop
      </button>
      <button
        data-testid="read"
        onClick={() => {
          void props.onRead("conv-1").then((text) => setDraft(text ?? "none"));
        }}
      >
        read
      </button>
      <button
        data-testid="write"
        onClick={() => {
          void props.onWrite("a draft");
        }}
      >
        write
      </button>
      <output data-testid="outcome">{outcome}</output>
      <output data-testid="draft">{draft}</output>
    </>
  );
}

/**
 * Mount the provider over a probe that can call each verb.
 *
 * @returns the four verbs, wired to the page's transport
 */
function mount(): {
  readonly send: (text: string) => Promise<SendOutcome>;
  readonly stop: () => void;
  readonly read: (id: string) => Promise<string | null>;
  readonly write: (text: string) => Promise<void>;
} {
  const ref: {
    send: (text: string) => Promise<SendOutcome>;
    stop: () => void;
    read: (id: string) => Promise<string | null>;
    write: (text: string) => Promise<void>;
  } = {
    send: () => Promise.resolve({ kind: "failed", reason: "not wired" }),
    stop: () => undefined,
    read: (_id: string): Promise<string | null> => Promise.resolve(null),
    write: () => Promise.resolve(),
  };

  function Capture(): ReactElement {
    const transport = useConversationTransport();

    ref.send = transport.send;
    ref.stop = transport.stop;
    ref.read = (id: string) => transport.readDraft(id);
    ref.write = (text) => transport.writeDraft(transport.conversationId ?? "", text);

    return <Probe onSend={ref.send} onStop={ref.stop} onRead={ref.read} onWrite={ref.write} />;
  }

  render(
    <PanelTransportHost conversationId="conv-1">
      <Capture />
    </PanelTransportHost>,
  );

  return ref;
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

describe("the panel's transport", () => {
  it("posts the message the reader sent and resolves with the host's word", async () => {
    const verbs = mount();

    const pending = verbs.send("hello");

    expect(posted).toEqual([{ kind: "conversation.send", text: "hello" }]);

    fromHost({ kind: "conversation.send.result", outcome: { kind: "queued" } });

    await expect(pending).resolves.toEqual({ kind: "queued" });
  });

  it("turns a refused send into a failure the composer can show", async () => {
    const verbs = mount();

    const pending = verbs.send("hello");

    fromHost({
      kind: "conversation.send.result",
      outcome: { kind: "failed", reason: "the engine is not running" },
    });

    // The engine's own sentence, not a generic one: this is the text the reader
    // is meant to be able to act on.
    await expect(pending).resolves.toEqual({
      kind: "failed",
      reason: "the engine is not running",
    });
  });

  it("does not let a late answer settle the send that came after it", async () => {
    const verbs = mount();

    const first = verbs.send("the first attempt");

    // The reader gives up and sends again before the host answered the first. The
    // two asks are now in flight, and the answer to the old one must not be handed
    // to the new one -- it would clear a box over an outcome that is not its own.
    const second = verbs.send("the second attempt");

    fromHost({ kind: "conversation.send.result", outcome: { kind: "accepted" } });
    fromHost({ kind: "conversation.send.result", outcome: { kind: "failed", reason: "refused" } });

    // The first answer settles the first ask; the second settles the second.
    await expect(first).resolves.toEqual({ kind: "accepted" });
    await expect(second).resolves.toEqual({ kind: "failed", reason: "refused" });
  });

  it("asks the host for the draft and answers with what it sent", async () => {
    const verbs = mount();

    const pending = verbs.read("conv-1");

    expect(posted).toEqual([{ kind: "draft.read" }]);

    fromHost({ kind: "draft.read.result", text: "half a sentence" });

    await expect(pending).resolves.toBe("half a sentence");
  });

  it("treats a draft the host says does not exist as no draft", async () => {
    const verbs = mount();

    const pending = verbs.read("conv-1");

    fromHost({ kind: "draft.read.result", text: null });

    await expect(pending).resolves.toBeNull();
  });

  it("posts the draft as it is written", () => {
    const verbs = mount();

    void verbs.write("a draft");

    expect(posted).toEqual([{ kind: "draft.write", text: "a draft" }]);
  });

  it("posts a stop without waiting for an answer", () => {
    const verbs = mount();

    verbs.stop();

    // Nothing to wait for: the turn ends when the engine says so, and the page
    // learns that from the frames it receives.
    expect(posted).toEqual([{ kind: "conversation.stop" }]);
  });
});
