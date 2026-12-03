// @vitest-environment jsdom
/**
 * A panel's attachment send that crosses an engine home switch.
 *
 * What this file adds to the shell's own race cases
 *   The sender's fence is already proved against the real host chain. What a
 *   reader sees is the other half: the page's own error sentence, the file and
 *   the draft that survive a refused send, and the accepted-but-unconfirmed
 *   outcome that must not clear either. This drives the real page and the real
 *   host chain together -- the panel transport, the page link, the home-scoped
 *   chat, the chat and the fenced sender -- from the reader's own verbs, over the
 *   shared attachment and draft fixtures; the desktop regression grades the same
 *   retained state through its own transport.
 *
 * Why the two homes carry the same ids
 *   The engine ids are not unique across homes: another engine can hold the same
 *   agent and conversation strings. That is why every read in a send is checked
 *   against the home and generation the send started on, and why a test that
 *   changed the ids would only prove the ids were compared.
 *
 * The chain every case walks
 *   attach control -> chosen `File` -> posted `conversation.send` -> host baseline
 *   read -> home switch -> sender fence -> host answer -> page's visible error or
 *   accepted state -> retained tray and composer.
 */

import { act, fireEvent, render, screen, waitFor as waitForElement } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ConversationFeedProvider,
  conversationPage,
  LiveFeedProvider,
  LocaleProvider,
  type ConversationFeedValue,
  type LiveFeedValue,
  type PageProps,
} from "@haruyuki/ui";
import type { CommandReply } from "@haruyuki/core";
import type { ConversationTarget } from "@haruyuki/protocol";
import { ATTACHMENT_FIXTURE, CONVERSATION_FIXTURE, DRAFT_FIXTURE } from "@haruyuki/ui/testing";

import type { CoreHost } from "../core-host.js";
import type { ConversationFeed } from "../conversation-feed.js";
import { createPanelChat } from "../panel-chat.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import { createPanelSender } from "../conversation-send.js";
import { createHomeScopedChat } from "../home-scoped-chat.js";
import type { PanelLink } from "../panel.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import { PanelTransportHost } from "../../webview/panel-transport-host.js";

const AGENT = CONVERSATION_FIXTURE.agentId;

/** The two homes' names; the ids inside them are the same strings on purpose. */
const HOME_A = "home-a";
const HOME_B = "home-b";

/** The reason the sender states when the home or generation moved. */
const HOME_CHANGED = "The engine home changed; reopen this conversation.";

/** Every message the page posted towards its host. */
const sent: Record<string, unknown>[] = [];

/** The messages the page posted that the host has not heard yet. */
const toHost: unknown[] = [];

/** The messages the host posted back into the page. */
const hostMessages: Record<string, unknown>[] = [];

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    sent.push(message as Record<string, unknown>);
    toHost.push(message);
  },
  getState: () => ({}),
  setState: () => undefined,
};

/** The composer's box, as the page draws it. */
function input(): HTMLTextAreaElement {
  const box = screen.getByTestId<HTMLTextAreaElement>("composer-input");

  return box;
}

/** The attach control, once the page's owner is known. */
function fileInput(): HTMLInputElement | null {
  return document.querySelector('input[type="file"]');
}

/** A ready feed holding the conversation both shells render. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: CONVERSATION_FIXTURE.blocks,
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/** The live store every case starts from. */
const LIVE: LiveFeedValue = {
  blocks: [],
  streaming: false,
  late: 0,
  apply: () => undefined,
  reset: () => undefined,
};

/** The props the frame hands every page instance. */
const PAGE_PROPS: PageProps = {
  instanceId: "conversation-horizontal-fence",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** Store the page inherited from a previous mount; unused by these cases. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** A deferred a test resolves to make the engine answer late. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve = (_value: T): void => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** What the engine is told while a case runs. */
interface Engine {
  home: string;
  generation: number;
  readonly calls: Map<string, string[]>;
  baseline: Promise<CommandReply> | undefined;
  moveHomeOnSend: boolean;
  draft: string;
}

/** Build the command path for one test. */
function engineFor(engine: Engine): {
  readonly invoke: (call: { capability: string }) => Promise<CommandReply>;
} {
  const invoke = vi.fn(async (call: { capability: string }) => {
    const calls = engine.calls.get(engine.home) ?? [];

    calls.push(call.capability);
    engine.calls.set(engine.home, calls);

    if (call.capability === "conversation.switch")
      return answered({
        runtime: { agent_id: AGENT, conversation_id: `${engine.home}-conv` },
        mode_applied: true,
      });

    if (call.capability === "message.list") {
      if (engine.baseline !== undefined) return engine.baseline;

      return answered({ messages: [] });
    }

    if (call.capability === "message.send") {
      if (engine.moveHomeOnSend) {
        engine.home = HOME_B;
        engine.generation += 1;
      }

      return answered({ disposition: "started" });
    }

    return answered({});
  });

  return { invoke: invoke as never };
}

/** The fence the controller hands the sender: home plus child generation. */
function fenceOf(engine: Engine): { capture(): string; current(token: string): boolean } {
  const token = (): string => JSON.stringify([engine.home, engine.generation]);

  return { capture: token, current: (candidate) => candidate === token() };
}

/** The engine ids a case's conversation has in either home. */
function pairOf(conversationId: string): ConversationTarget {
  return { agentId: AGENT, conversationId };
}

/** One page link wired the way the controller wires it. */
function linkFor(
  engine: Engine,
  pair: ConversationTarget,
  chat: ReturnType<typeof createHomeScopedChat>,
): PanelLink {
  const links = new Map<"conversation", Map<string, PanelLink>>();
  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke: engineFor(engine).invoke,
    sessionRequest: () => undefined,
    announce: () => undefined,
  } as unknown as CoreHost;
  const feed = {
    identity: pair,
    settled: true,
    resolve: async () => undefined,
    adopt: () => undefined,
    subscribe: () => () => undefined,
    publish: () => undefined,
  } as unknown as ConversationFeed;
  const concrete = {
    webview: {
      postMessage(message: unknown): void {
        hostMessages.push(message as Record<string, unknown>);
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
      chat,
      draftActivation: () => ({ home: engine.home, generation: engine.generation }),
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

  return link;
}

/** Build the real host chat chain the controller builds. */
function chatFor(engine: Engine, pair: ConversationTarget) {
  const sender = createPanelSender({
    invoke: engineFor(engine).invoke,
    fence: fenceOf(engine),
  });
  const chat = createPanelChat({
    sender,
    knownPair: () => pair,
    boundHome: { capture: () => engine.home, current: (token) => token === engine.home },
    abort: async () => undefined,
    drafts: {
      load: async () => engine.draft,
      save: async (_conversationId, text) => {
        engine.draft = text;
      },
    },
    log: () => undefined,
  });

  return {
    chat,
    scoped: createHomeScopedChat(() => engine.home, HOME_A, {
      send: (text, attachments) => chat.send(text, attachments),
      stop: () => undefined,
      readDraft: () => chat.readDraft(),
      writeDraft: async (text) => chat.writeDraft(text),
    }),
  };
}

/** The host's answers to sends, in the order it posted them. */
function sendResults(): Record<string, unknown>[] {
  return hostMessages.filter((message) => message["kind"] === "conversation.send.result");
}

/** Hand every message the page posted to the host it was posted for. */
function pump(link: PanelLink): void {
  while (toHost.length > 0) {
    const message = toHost.shift();

    link.receive(message);
  }
}

/** Let the host's promises and the page's continuations settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 12; round += 1) await Promise.resolve();
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
}

/** Wait until one condition holds, driving the host between checks. */
async function waitFor(link: PanelLink, read: () => boolean, what: string): Promise<void> {
  for (let round = 0; round < 200; round += 1) {
    if (read()) return;

    await flush();
    pump(link);
  }

  throw new Error(`the ${what} never happened`);
}

/** Mount the real page under the real panel transport and its host link. */
function mount(engine: Engine, conversationId: string): PanelLink {
  const pair = pairOf(conversationId);
  const chain = chatFor(engine, pair);
  const link = linkFor(engine, pair, chain.scoped);

  render(
    <LocaleProvider locale="en">
      <PanelTransportHost agentId={pair.agentId} conversationId={pair.conversationId}>
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={LIVE}>
            <conversationPage.component {...PAGE_PROPS} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </PanelTransportHost>
    </LocaleProvider>,
  );

  return link;
}

/** Choose and confirm the shared text attachment through the page's own control. */
async function attachFixture(link: PanelLink): Promise<void> {
  await waitForElement(() => {
    expect(fileInput()).not.toBeNull();
  });

  const user = userEvent.setup({ applyAccept: false });
  const inputElement = fileInput();

  if (inputElement === null) throw new Error("the attach control was not drawn");

  await user.upload(
    inputElement,
    new File([ATTACHMENT_FIXTURE.text], ATTACHMENT_FIXTURE.name, {
      type: ATTACHMENT_FIXTURE.mimeType,
    }),
  );
  await flush();
  pump(link);
  await waitForElement(() => {
    expect(screen.getByText(ATTACHMENT_FIXTURE.name)).toBeTruthy();
  });

  await user.click(screen.getByRole("checkbox"));
}

/** Type the shared draft and press the send button. */
async function sendDraft(link: PanelLink): Promise<void> {
  const user = userEvent.setup({ applyAccept: false });
  const box = input();

  box.focus();
  fireEvent.change(box, { target: { value: DRAFT_FIXTURE } });
  await flush();
  pump(link);

  const send = screen.getByRole("button", { name: "Send" });

  await act(async () => {
    await user.click(send);
    await flush();
  });
  pump(link);
}

beforeEach(() => {
  sent.length = 0;
  toHost.length = 0;
  hostMessages.length = 0;
  Object.defineProperty(globalThis, "acquireVsCodeApi", {
    value: () => api,
    configurable: true,
    writable: true,
  });
});

describe("a panel send that crosses an engine home switch", () => {
  it("refuses a send whose delayed baseline outlived the home, and keeps the reader's file and draft", async () => {
    const baseline = deferred<CommandReply>();
    const engine: Engine = {
      home: HOME_A,
      generation: 1,
      calls: new Map(),
      baseline: baseline.promise,
      moveHomeOnSend: false,
      draft: DRAFT_FIXTURE,
    };
    const conversationId = `${CONVERSATION_FIXTURE.conversationId}-fence-1`;
    const link = mount(engine, conversationId);

    await waitFor(link, () => input().disabled === false, "composer");
    await attachFixture(link);
    await sendDraft(link);

    // The baseline read started on home A and is still waiting.
    await waitFor(
      link,
      () => engine.calls.get(HOME_A)?.includes("message.list") === true,
      "baseline read",
    );

    // Another home takes over, holding the same agent and conversation ids, and
    // the baseline answers for the home the send started on.
    engine.home = HOME_B;
    engine.generation += 1;
    baseline.resolve(answered({ messages: [] }));

    // The page draws the sender's own sentence: the engine home changed, so the
    // reader knows why the message did not go.
    await waitForElement(() => {
      expect(screen.getByText(HOME_CHANGED)).toBeTruthy();
    });

    // The message never left into the new home: it was asked for nothing at all.
    expect(engine.calls.get(HOME_B) ?? []).toEqual([]);
    expect(engine.calls.get(HOME_A)).toEqual(["conversation.switch", "message.list"]);

    // The reader's file and draft are still where they were.
    expect(screen.getByText(ATTACHMENT_FIXTURE.name)).toBeTruthy();
    expect(input().value).toBe(DRAFT_FIXTURE);
    expect(sendResults().at(-1)).toMatchObject({
      kind: "conversation.send.result",
      outcome: { kind: "failed", reason: HOME_CHANGED },
    });
  });

  it("reports a send that already left as unconfirmed instead of clearing the file and draft", async () => {
    const engine: Engine = {
      home: HOME_A,
      generation: 1,
      calls: new Map(),
      baseline: undefined,
      moveHomeOnSend: true,
      draft: DRAFT_FIXTURE,
    };
    const conversationId = `${CONVERSATION_FIXTURE.conversationId}-fence-2`;
    const link = mount(engine, conversationId);

    await waitFor(link, () => input().disabled === false, "composer");
    await attachFixture(link);
    await sendDraft(link);

    // The send reached the home it was addressed to, and only that home.
    await waitFor(link, () => sendResults().length > 0, "send receipt");
    expect(engine.calls.get(HOME_A)).toEqual([
      "conversation.switch",
      "message.list",
      "message.send",
    ]);
    expect(engine.calls.get(HOME_B) ?? []).toEqual([]);

    // "Unconfirmed" is not "failed": the page does not shout, and it does not
    // clear either. Both the file and the draft stay the reader's to retry with.
    expect(screen.queryByText(HOME_CHANGED)).toBeNull();
    expect(screen.getByText(ATTACHMENT_FIXTURE.name)).toBeTruthy();
    expect(input().value).toBe(DRAFT_FIXTURE);
    expect(sendResults().at(-1)).toMatchObject({
      kind: "conversation.send.result",
      outcome: { kind: "accepted" },
      attachmentStored: false,
    });
  });
});
