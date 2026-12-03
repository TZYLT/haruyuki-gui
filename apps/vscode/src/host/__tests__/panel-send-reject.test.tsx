// @vitest-environment jsdom
/**
 * A refused send must answer the ask it refuses.
 *
 * The defect lives on the seam: the page posts one `conversation.send`, and the
 * host's refusal paths (no text, too much text, no engine) posted nothing at all.
 * The page's transport then waited forever and the composer kept its `sending`
 * state, which is a disabled button and no way to try again. A test on either
 * half alone can pass while the seam is silent, so this one drives the real page
 * transport and the real page link against each other and reads the composer
 * state the reader would see.
 */

import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import {
  useComposerState,
  useConversationTransport,
  type ComposerController,
  type SendOutcome,
} from "@haruyuki/ui";

import type { CoreHost } from "../core-host.js";
import type { ConversationFeed } from "../conversation-feed.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { PanelLink } from "../panel.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import { PanelTransportHost } from "../../webview/panel-transport-host.js";

const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

/** Every message the page posted towards the host, oldest first. */
const sent: unknown[] = [];

/** The messages the page posted that the host has not heard yet. */
const toHost: unknown[] = [];

/** Every message the host posted towards the page. */
const fromHost: unknown[] = [];

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    sent.push(message);
    toHost.push(message);
  },
  getState: () => ({}),
  setState: () => undefined,
};

/** One chat dep the host was built with, and what it was asked to do. */
interface ChatSpy {
  readonly send: Mock<(text: string) => Promise<SendOutcome>>;
  readonly stop: Mock<() => void>;
  readonly readDraft: Mock<() => Promise<string | null>>;
  readonly writeDraft: Mock<(text: string) => Promise<void>>;
}

/** The host both halves of the seam meet in. */
interface Host {
  readonly link: PanelLink;
  readonly invoke: ReturnType<typeof vi.fn>;
  readonly chat: ChatSpy | null;
}

/**
 * Build one page link over a fake core.
 *
 * @param chat the engine-facing verbs, or `null` for a build without an engine
 * @returns the link and the spies that prove what it did
 */
function createHost(chat: boolean): Host {
  const invoke = vi.fn();
  const links = new Map<"conversation", Map<string, PanelLink>>();
  const chatSpy: ChatSpy | null = chat
    ? {
        send: vi.fn<(text: string) => Promise<SendOutcome>>(async () => ({ kind: "accepted" })),
        stop: vi.fn<() => void>(),
        readDraft: vi.fn<() => Promise<string | null>>(async () => null),
        writeDraft: vi.fn<(text: string) => Promise<void>>(async () => undefined),
      }
    : null;

  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke,
    sessionRequest: () => undefined,
    announce: () => undefined,
  } as unknown as CoreHost;

  const feed = {
    identity: PAIR,
    settled: true,
    resolve: async () => undefined,
    adopt: () => undefined,
    subscribe: () => () => undefined,
    publish: () => undefined,
  } as unknown as ConversationFeed;

  const concrete = {
    webview: {
      postMessage(message: unknown): void {
        fromHost.push(message);
        // The host's post is the page's `message` event; dispatch it the way the
        // panel host would, so the real transport hears the real answer.
        window.dispatchEvent(new MessageEvent("message", { data: message }));
      },
    },
  } as unknown as Parameters<typeof createPageLink>[2];

  createPageLink(
    {
      core,
      conversation: feed,
      prefs: { set: () => undefined },
      log: { write: () => undefined, event: () => undefined } as never,
      statusPosters: createPagePosters<StatusMessage>(),
      prefsPosters: createPagePosters<DisplayPrefsPublished>(),
      links,
      publishDisplayPrefs: () => undefined,
      lastStatus: () => null,
      rememberStatus: () => undefined,
      handleAction: () => undefined,
      ...(chatSpy === null ? {} : { chat: chatSpy }),
    },
    {
      announcementOf: () => null,
      applyDisplayPrefsChange: () => undefined,
      actionOf: () => null,
    },
    concrete,
    "conversation",
    "one",
  );

  const link = links.get("conversation")?.get("one");

  if (link === undefined) throw new Error("the link did not register itself");

  return { link, invoke, chat: chatSpy };
}

/** Hand every message the page posted to the host it was posted for. */
function pump(host: Host): void {
  while (toHost.length > 0) {
    const message = toHost.shift();

    host.link.receive(message);
  }
}

/** Let the host's promises and the page's continuations settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 8; round += 1) await Promise.resolve();
}

/** A child that exposes the page's composer and its draft-facing facts. */
function ComposerProbe(props: {
  readonly ready: (controller: ComposerController) => void;
}): ReactElement {
  const transport = useConversationTransport();
  const composer = useComposerState({ send: transport.send, stop: transport.stop });

  props.ready(composer);

  return <output data-testid="state">{composer.state}</output>;
}

/**
 * Mount the panel transport over the probe.
 *
 * The controller is read through a getter, not captured once: every state change
 * re-renders the probe and hands it a new controller, and a test that held the
 * first one would read the state the page had before it ever sent.
 *
 * @returns the composer the reader would be driving, as it is now
 */
function mount(): { readonly composer: () => ComposerController } {
  const ref: { composer: ComposerController | null } = { composer: null };

  render(
    <PanelTransportHost conversationId="conv-1">
      <ComposerProbe
        ready={(controller) => {
          ref.composer = controller;
        }}
      />
    </PanelTransportHost>,
  );

  return {
    composer: () => {
      const current = ref.composer;

      if (current === null) throw new Error("the composer did not mount");

      return current;
    },
  };
}

/**
 * Send one message through the composer and let the host answer it.
 *
 * @param host the host at the other end of the seam
 * @param composer the composer the reader drove
 * @param text the text they sent
 */
async function sendAndSettle(
  host: Host,
  composer: ComposerController,
  text: string,
): Promise<void> {
  await act(async () => {
    void composer.send(text);
    pump(host);
    await flush();
    pump(host);
    await flush();
  });
}

/** The answer the page heard, if it heard one. */
function sendResult(): Record<string, unknown> | undefined {
  return fromHost.find((message) => {
    return (
      typeof message === "object" &&
      message !== null &&
      (message as Record<string, unknown>)["kind"] === "conversation.send.result"
    );
  }) as Record<string, unknown> | undefined;
}

/** The one send the page posted. */
function postedSend(): Record<string, unknown> {
  const found = sent.find((message) => {
    return (
      typeof message === "object" &&
      message !== null &&
      (message as Record<string, unknown>)["kind"] === "conversation.send"
    );
  });

  if (found === undefined) throw new Error("the page posted no send");

  return found as Record<string, unknown>;
}

beforeEach(() => {
  sent.length = 0;
  toHost.length = 0;
  fromHost.length = 0;
  Object.defineProperty(globalThis, "acquireVsCodeApi", {
    value: () => api,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
});

describe("a send the host will not pass on", () => {
  it("answers an empty send with the id it was asked with, and the composer leaves sending", async () => {
    const host = createHost(true);
    const page = mount();

    await sendAndSettle(host, page.composer(), "");

    const asked = postedSend();

    expect(typeof asked["callId"]).toBe("string");
    expect(sendResult()).toStrictEqual({
      kind: "conversation.send.result",
      callId: asked["callId"],
      outcome: { kind: "failed", reason: "A message must carry text." },
    });
    // No engine was asked, and the composer is idle: the reader can try again.
    expect(host.chat?.send).not.toHaveBeenCalled();
    expect(host.invoke).not.toHaveBeenCalled();
    expect(page.composer().state).toBe("idle");
    expect(page.composer().error).toBe("A message must carry text.");
  });

  it("answers an oversized send and keeps the text the reader sent", async () => {
    const host = createHost(true);
    const page = mount();
    const tooLong = "x".repeat(64 * 1024 + 1);

    await sendAndSettle(host, page.composer(), tooLong);

    const asked = postedSend();

    expect(sendResult()).toStrictEqual({
      kind: "conversation.send.result",
      callId: asked["callId"],
      outcome: {
        kind: "failed",
        reason: "A message must be at most 64 KiB of text.",
      },
    });
    expect(host.chat?.send).not.toHaveBeenCalled();
    expect(host.invoke).not.toHaveBeenCalled();
    expect(page.composer().state).toBe("idle");
    // The draft is the reader's: a refusal must not consume it.
    expect(page.composer().failedText).toBe(tooLong);
  });

  it("answers a send this build has no engine for", async () => {
    const host = createHost(false);
    const page = mount();

    await sendAndSettle(host, page.composer(), "hello");

    const asked = postedSend();

    expect(sendResult()).toStrictEqual({
      kind: "conversation.send.result",
      callId: asked["callId"],
      outcome: {
        kind: "failed",
        reason: "This build has no engine to send the message to.",
      },
    });
    expect(host.invoke).not.toHaveBeenCalled();
    expect(page.composer().state).toBe("idle");
  });

  it("still sends a valid message once, with its id on the answer", async () => {
    const host = createHost(true);
    const page = mount();

    await sendAndSettle(host, page.composer(), "hello");

    const asked = postedSend();

    expect(typeof asked["callId"]).toBe("string");
    expect(host.chat?.send).toHaveBeenCalledTimes(1);
    // The text is sent with no attachments: the link names that absence rather
    // than leaving the argument to be inferred.
    expect(host.chat?.send).toHaveBeenCalledWith("hello", undefined);
    expect(sendResult()).toStrictEqual({
      kind: "conversation.send.result",
      callId: asked["callId"],
      outcome: { kind: "accepted" },
    });
    expect(page.composer().state).toBe("idle");
    expect(page.composer().error).toBeNull();
  });
});
