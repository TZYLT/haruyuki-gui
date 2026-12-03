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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useConversationTransport } from "@haruyuki/ui";
import type { ReloadCommandResult, SendOutcome } from "@haruyuki/ui";

import { PanelTransportHost } from "../panel-transport-host.js";
import { createSessionViews, type SessionViewsStore } from "../session-views.js";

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

/**
 * The draft reads this page posted, in order.
 *
 * @returns each ask, with the name it gave itself
 */
function draftAsks(): { readonly requestId?: string }[] {
  return posted.filter(
    (message): message is { readonly requestId?: string } =>
      typeof message === "object" &&
      message !== null &&
      (message as { kind?: unknown }).kind === "draft.read",
  );
}

/**
 * Let everything an answer scheduled run.
 *
 * A promise's callbacks are microtasks; this waits one macrotask turn, which is
 * after all of them, without depending on a timer inside the provider.
 *
 * @returns a promise settled after the queued callbacks
 */
function settleQueued(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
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

    expect(posted).toEqual([{ kind: "conversation.send", callId: "panel-send-1", text: "hello" }]);

    fromHost({
      kind: "conversation.send.result",
      callId: "panel-send-1",
      outcome: { kind: "queued" },
    });

    await expect(pending).resolves.toEqual({ kind: "queued" });
  });

  it("turns a refused send into a failure the composer can show", async () => {
    const verbs = mount();

    const pending = verbs.send("hello");

    fromHost({
      kind: "conversation.send.result",
      callId: "panel-send-1",
      outcome: { kind: "failed", reason: "the engine is not running" },
    });

    // The engine's own sentence, not a generic one: this is the text the reader
    // is meant to be able to act on.
    await expect(pending).resolves.toEqual({
      kind: "failed",
      reason: "the engine is not running",
    });
  });

  it("settles each send by its id, so an answer out of order cannot settle the wrong ask", async () => {
    const verbs = mount();

    const first = verbs.send("the first attempt");

    // The reader gives up and sends again before the host answered the first. The
    // two asks are now in flight, and the answer to the old one must not be handed
    // to the new one -- it would clear a box over an outcome that is not its own.
    const second = verbs.send("the second attempt");

    // Answered newest first: the id, not the arrival order, decides who settles.
    fromHost({
      kind: "conversation.send.result",
      callId: "panel-send-2",
      outcome: { kind: "accepted" },
    });
    fromHost({
      kind: "conversation.send.result",
      callId: "panel-send-1",
      outcome: { kind: "failed", reason: "refused" },
    });

    await expect(first).resolves.toEqual({ kind: "failed", reason: "refused" });
    await expect(second).resolves.toEqual({ kind: "accepted" });
  });

  it("drops a second answer for an ask that is no longer waiting", async () => {
    const verbs = mount();

    const pending = verbs.send("hello");

    fromHost({
      kind: "conversation.send.result",
      callId: "panel-send-1",
      outcome: { kind: "accepted" },
    });
    // A duplicate for the same id is a late reply; resolving nothing is what
    // keeps it from clearing a box the reader has since typed into.
    fromHost({
      kind: "conversation.send.result",
      callId: "panel-send-1",
      outcome: { kind: "failed", reason: "a duplicate" },
    });

    await expect(pending).resolves.toEqual({ kind: "accepted" });
  });

  it("asks the host for the draft and answers with what it sent", async () => {
    const verbs = mount();

    const pending = verbs.read("conv-1");
    const ask = draftAsks()[0];

    // The ask names itself, and the name is what pairs the answer with it.
    expect(typeof ask?.requestId).toBe("string");

    fromHost({ kind: "draft.read.result", requestId: ask?.requestId, text: "half a sentence" });

    await expect(pending).resolves.toBe("half a sentence");
  });

  it("treats a draft the host says does not exist as no draft", async () => {
    const verbs = mount();

    const pending = verbs.read("conv-1");

    fromHost({ kind: "draft.read.result", requestId: draftAsks()[0]?.requestId, text: null });

    await expect(pending).resolves.toBeNull();
  });

  it("rejects a draft the host could not answer, instead of claiming there is none", async () => {
    const verbs = mount();

    const pending = verbs.read("conv-1");

    // The host says it reached no answer at all. A completed read of "no draft"
    // is `text: null`, so this must stay apart from it: the page records `null`
    // as a fact and would never ask again, which is how a stored sentence stays
    // lost while it is still on disk.
    fromHost({ kind: "draft.read.result", requestId: draftAsks()[0]?.requestId });

    await expect(pending).rejects.toThrow("could not read");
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

/**
 * Two reads started from one page, as a reader switching conversations makes.
 *
 * @returns both promises and the names the two asks posted
 */
function twoReads(): {
  readonly first: Promise<string | null>;
  readonly second: Promise<string | null>;
  readonly firstName: string | undefined;
  readonly secondName: string | undefined;
} {
  const verbs = mount();
  const first = verbs.read("conv-a");
  const second = verbs.read("conv-b");
  const asks = draftAsks();

  return {
    first,
    second,
    firstName: asks[0]?.requestId,
    secondName: asks[1]?.requestId,
  };
}

describe("a draft read that is still in flight", () => {
  it("keeps the newer read waiting when the older ask's answer lands", async () => {
    const { first, second, firstName, secondName } = twoReads();
    let secondAnswer: string | null | undefined;

    void second.then((text) => {
      secondAnswer = text;
    });

    // The reader moved to another conversation, and the answer to the read it
    // left behind arrives. It is the previous slot's sentence; handing it to the
    // slot the page is showing now would fill one conversation's box with
    // another's text.
    fromHost({ kind: "draft.read.result", requestId: firstName, text: "A's sentence" });

    await settleQueued();

    expect(secondAnswer).toBeUndefined();

    fromHost({ kind: "draft.read.result", requestId: secondName, text: "B's sentence" });

    await expect(second).resolves.toBe("B's sentence");
    await expect(first).resolves.toBe("A's sentence");
  });

  it("does not record the newer read as having no draft when the older one found none", async () => {
    const { second, firstName, secondName } = twoReads();
    let secondAnswer: string | null | undefined;

    void second.then((text) => {
      secondAnswer = text;
    });

    // An empty answer to the old ask is a fact about the old slot. Recording it
    // against the new one marks that conversation as read-and-empty, and the
    // sentence still on disk for it is then never handed back.
    fromHost({ kind: "draft.read.result", requestId: firstName, text: null });

    await settleQueued();

    expect(secondAnswer).toBeUndefined();

    fromHost({ kind: "draft.read.result", requestId: secondName, text: "B's sentence" });

    await expect(second).resolves.toBe("B's sentence");
  });

  it("does not turn the older ask's failed read into the newer ask's failure", async () => {
    const { first, second, firstName, secondName } = twoReads();
    let failed = false;

    // Both halves are observed from the moment the answers can arrive: the old
    // read's rejection belongs to the old read, and must not be left as an
    // unhandled one while the new read waits.
    void second.catch(() => {
      failed = true;
    });
    const firstAnswered = expect(first).rejects.toThrow("could not read");

    // The host could not answer the old ask: no text at all. That rejection is
    // the old read's, and B's own answer still has to arrive and fill the box.
    fromHost({ kind: "draft.read.result", requestId: firstName });

    await settleQueued();

    expect(failed).toBe(false);

    fromHost({ kind: "draft.read.result", requestId: secondName, text: "B's sentence" });

    await expect(second).resolves.toBe("B's sentence");
    await firstAnswered;
  });

  it("ignores an answer that names no ask this document made", async () => {
    const verbs = mount();
    const pending = verbs.read("conv-1");
    const ask = draftAsks()[0];
    let answer: string | null | undefined;

    void pending.then((text) => {
      answer = text;
    });

    // Neither an unknown name nor no name at all is this document's answer.
    fromHost({
      kind: "draft.read.result",
      requestId: "a-read-from-another-document",
      text: "not mine",
    });
    fromHost({ kind: "draft.read.result", text: "still not mine" });

    await settleQueued();

    expect(answer).toBeUndefined();

    fromHost({ kind: "draft.read.result", requestId: ask?.requestId, text: "mine" });

    await expect(pending).resolves.toBe("mine");
  });
});

/**
 * Mount the provider with a session-views store, and expose the reload action.
 *
 * The store is the real one: the advertisement arrives on the same frames the
 * page already reads, and a fake would decide the very question these cases ask
 * (which binding the answer is about).
 *
 * @param views the store carrying the advertisement
 * @param agentId the agent the page is showing
 * @returns the action and a way to run it
 */
function mountReload(
  views: SessionViewsStore,
  agentId: string | null,
): {
  readonly reload: () => ReturnType<typeof useConversationTransport>["reload"];
  readonly run: () => Promise<ReloadCommandResult>;
} {
  const ref: {
    reload: ReturnType<typeof useConversationTransport>["reload"];
    run: () => Promise<ReloadCommandResult>;
  } = {
    reload: undefined,
    run: () => Promise.resolve({ kind: "unknown" }),
  };

  function Capture(): ReactElement {
    const transport = useConversationTransport();

    ref.reload = transport.reload;
    ref.run = () => transport.reload?.run() ?? Promise.resolve({ kind: "unknown" });

    return <div />;
  }

  render(
    <PanelTransportHost agentId={agentId} conversationId="conv-1" sessionViews={views}>
      <Capture />
    </PanelTransportHost>,
  );

  return {
    reload: () => ref.reload,
    run: () => ref.run(),
  };
}

/** One `session.view` payload the store applies. */
function reloadFrame(agentId: string, value: string, epoch = 0, revision = 5): unknown {
  return {
    v: 1,
    ch: "control",
    seq: 1,
    t: "session.view",
    body: {
      instanceId: "reload",
      selector: "view.reloadAvailability",
      params: { agentId },
      revision,
      epoch,
      value,
    },
  };
}

/** The `reload.invoke` messages this page posted. */
function reloads(): { callId: string; agentId: string; conversationId: string }[] {
  return posted.filter(
    (
      message,
    ): message is { kind: string; callId: string; agentId: string; conversationId: string } =>
      typeof message === "object" &&
      message !== null &&
      (message as { kind?: unknown }).kind === "reload.invoke",
  );
}

describe("the reload action", () => {
  /**
   * The number the host would stamp on the next receipt.
   *
   * The bridge is one per document, so it outlives an individual case: the numbers
   * here have to keep rising across the whole file or a later case's message is a
   * stale one by the rule the bridge applies.
   */
  let receiptSeq = 0;

  /** @returns the next receipt number */
  function nextReceiptSeq(): number {
    receiptSeq += 1;

    return receiptSeq;
  }

  it("names the binding it is for, and reads the advertisement about it", () => {
    const views = createSessionViews();
    const reading = reloadFrame("agent-a", "supported");

    views.watchReload("reload", "agent-a");
    views.receive(JSON.stringify(reading));

    const action = mountReload(views, "agent-a");

    // Two mirrors of one conversation share the key; a different agent or
    // conversation does not.
    expect(action.reload()?.scopeKey).toBe("agent-a:conv-1");
    expect(action.reload()?.availability).toBe("supported");
  });

  it("sends the reload for its own binding and reports the engine's answer", async () => {
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(JSON.stringify(reloadFrame("agent-a", "supported")));

    const action = mountReload(views, "agent-a");
    const pending = action.run();
    const sent = reloads();

    expect(sent).toHaveLength(1);
    // The page sends the binding it captured, and nothing that looks like a
    // command: the host builds the call after checking the binding it trusts.
    expect(sent[0]).toEqual({
      kind: "reload.invoke",
      callId: sent[0]?.callId,
      agentId: "agent-a",
      conversationId: "conv-1",
    });

    fromHost({
      kind: "command.reply",
      callId: sent[0]?.callId,
      reply: { ok: true, completion: "answered", data: { output: "reloaded" } },
    });

    await expect(pending).resolves.toEqual({ kind: "completed", output: "reloaded" });
  });

  it("does not post anything when the runtime has not advertised the command", async () => {
    const views = createSessionViews();
    const action = mountReload(views, "agent-a");

    await expect(action.run()).resolves.toMatchObject({ kind: "refused" });

    expect(reloads()).toHaveLength(0);
  });

  it("answers unknown when the binding moved while the command was in flight", async () => {
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(JSON.stringify(reloadFrame("agent-a", "supported")));

    const action = mountReload(views, "agent-a");
    const pending = action.run();
    const sent = reloads();

    // A new connection generation answers `unknown` before the reply lands: the
    // command may have run on the old connection, and the reply must not be
    // written into what the reader sees now.
    views.receive(JSON.stringify(reloadFrame("agent-a", "unknown", 1, 9)));

    fromHost({
      kind: "command.reply",
      callId: sent[0]?.callId,
      reply: { ok: true, completion: "answered", data: { output: "too late" } },
    });

    await expect(pending).resolves.toEqual({ kind: "unknown" });
  });

  it("answers unknown when no reply arrives within the page's budget", async () => {
    vi.useFakeTimers();

    try {
      const views = createSessionViews();

      views.watchReload("reload", "agent-a");
      views.receive(JSON.stringify(reloadFrame("agent-a", "supported")));

      const action = mountReload(views, "agent-a");
      const pending = action.run();

      await vi.advanceTimersByTimeAsync(190_000);

      await expect(pending).resolves.toEqual({ kind: "unknown" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses an engine rejection with the engine's own words", async () => {
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(JSON.stringify(reloadFrame("agent-a", "supported")));

    const action = mountReload(views, "agent-a");
    const pending = action.run();
    const sent = reloads();

    fromHost({
      kind: "command.reply",
      callId: sent[0]?.callId,
      reply: {
        ok: false,
        code: "REJECTED",
        detail: "the engine refused it",
        engineText: "reload is not available in this mode",
      },
    });

    await expect(pending).resolves.toEqual({
      kind: "refused",
      reason: "reload is not available in this mode",
    });
  });

  it.each([
    ["TIMEOUT", "no answer within the command's budget"],
    ["MALFORMED_RESPONSE", "the answer could not be read"],
    ["NOT_CONNECTED", "the link ended after the command left"],
  ] as const)(
    "answers unknown for %s, because the command may already have run",
    async (code, detail) => {
      const views = createSessionViews();

      views.watchReload("reload", "agent-a");
      views.receive(JSON.stringify(reloadFrame("agent-a", "supported")));

      const action = mountReload(views, "agent-a");
      const pending = action.run();
      const sent = reloads();

      fromHost({
        kind: "command.reply",
        callId: sent[0]?.callId,
        reply: { ok: false, code, detail },
      });

      await expect(pending).resolves.toEqual({ kind: "unknown" });
    },
  );

  it("draws the host's receipt for the binding this panel shows", () => {
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(JSON.stringify(reloadFrame("agent-a", "supported")));

    const action = mountReload(views, "agent-a");

    fromHost({
      kind: "reload.state",
      agentId: "agent-a",
      conversationId: "conv-1",
      seq: nextReceiptSeq(),
      state: { kind: "pending" },
    });

    // The receipt is the host's word about the conversation on screen, and it is
    // what a mirror sees while another document runs the command.
    expect(action.reload()?.receipt?.state).toEqual({ kind: "pending" });
  });

  it("draws no receipt when the host's new one is about another conversation", () => {
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(JSON.stringify(reloadFrame("agent-a", "supported")));

    const action = mountReload(views, "agent-a");

    fromHost({
      kind: "reload.state",
      agentId: "agent-a",
      conversationId: "somewhere-else",
      seq: nextReceiptSeq(),
      state: { kind: "completed", output: "not this panel" },
    });

    // A state for a conversation this panel is not showing is not this panel's
    // state: drawing it would say something happened here that did not.
    expect(action.reload()?.receipt?.state).toBeNull();
  });

  it("follows the same conversation's receipt as it moves", () => {
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(JSON.stringify(reloadFrame("agent-a", "supported")));

    const action = mountReload(views, "agent-a");

    for (const state of [{ kind: "pending" }, { kind: "completed", output: "done" }] as const) {
      fromHost({
        kind: "reload.state",
        agentId: "agent-a",
        conversationId: "conv-1",
        seq: nextReceiptSeq(),
        state,
      });

      expect(action.reload()?.receipt?.state).toEqual(state);
    }
  });

  it("clears the receipt when the host says there is none", () => {
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(JSON.stringify(reloadFrame("agent-a", "supported")));

    const action = mountReload(views, "agent-a");

    fromHost({
      kind: "reload.state",
      agentId: "agent-a",
      conversationId: "conv-1",
      seq: nextReceiptSeq(),
      state: { kind: "pending" },
    });

    fromHost({
      kind: "reload.state",
      agentId: "agent-a",
      conversationId: "conv-1",
      seq: nextReceiptSeq(),
      state: null,
    });

    // `null` is a message and not an absence: a document that rebinds must be able
    // to stop showing a receipt it was drawing.
    expect(action.reload()?.receipt?.state).toBeNull();
  });
});
