// @vitest-environment jsdom
/**
 * A send that crosses an engine home switch.
 *
 * The panel's home guard runs before the sender, so it cannot see a switch that
 * happens during the send's own waits: a baseline that is read before the message
 * leaves, and a receipt that is read after. The ids the pair carries are not
 * unique across homes, so every one of those reads is checked against the home and
 * generation the send started on.
 *
 * These cases drive the real entry -- the webview's panel transport, the real page
 * link, the real home-scoped chat, the real chat and the real sender -- against an
 * engine that is replaced with another one holding the same agent and conversation
 * ids. The claims are the ones a reader would feel: the message does not leave into
 * the new home, a send that already left is reported as unconfirmed, and the
 * attachments and the draft are still there afterwards.
 */

import { act, render } from "@testing-library/react";
import { type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useConversationTransport } from "@haruyuki/ui";
import type { CommandReply } from "@haruyuki/core";
import type { ConversationTarget } from "@haruyuki/protocol";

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

const AGENT = "agent-a";

/** The two homes' names; the ids inside them are the same strings on purpose. */
const HOME_A = "home-a";
const HOME_B = "home-b";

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
  /** The home currently serving the engine. */
  home: string;
  /** The child generation; a restart changes it without changing the home. */
  generation: number;
  /** The capabilities each home was asked for, in order. */
  readonly calls: Map<string, string[]>;
  /** When set, the first baseline read waits on it. */
  baseline?: Promise<CommandReply> | undefined;
  /** Whether the send itself should replace the home while it answers. */
  moveHomeOnSend: boolean;
  /** The draft a panel's own store holds. */
  draft: string;
}

/**
 * Build the command path for one test.
 *
 * @param engine the two homes and the answers a test holds back
 * @returns the invoker the page link issues its calls on
 */
function engineFor(engine: Engine): {
  readonly invoke: (call: { capability: string }) => Promise<CommandReply>;
} {
  const invoke = vi.fn(async (call: { capability: string }) => {
    const calls = engine.calls.get(engine.home) ?? [];

    calls.push(call.capability);
    engine.calls.set(engine.home, calls);

    if (call.capability === "conversation.switch")
      return answered({
        runtime: { agent_id: AGENT, conversation_id: String(engine.home) + "-conv" },
        mode_applied: true,
      });

    if (call.capability === "message.list") {
      if (engine.baseline !== null) return engine.baseline;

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

/**
 * Build the real host chat chain the controller builds.
 *
 * @param engine the engine state the chain's calls go through
 * @returns the chat verbs and their sender's channel, for assertions
 */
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

/** Wait until the page posted something, driving the host between checks. */
async function waitFor<T>(link: PanelLink, read: () => T | undefined, what: string): Promise<T> {
  for (let round = 0; round < 200; round += 1) {
    const found = read();

    if (found !== undefined) return found;

    await flush();
    pump(link);
  }

  throw new Error(`the ${what} never happened`);
}

/** Choose one text file in the page's own store, the way the attach control does. */
async function chooseNote(
  files: NonNullable<ReturnType<typeof useConversationTransport>["files"]>,
  key: { readonly agentId: string; readonly conversationId: string },
): Promise<void> {
  await act(async () => {
    await files.memory.addFiles(key, [
      new File(["Line one\n"], "note.txt", { type: "text/plain" }),
    ]);
    await flush();
  });

  const id = files.memory.snapshot(key).attachments[0]?.id;

  if (id === undefined) throw new Error("the file was not accepted");

  files.memory.confirm(key, id, true);
}

/** One mounted panel and the transport it handed its page. */
interface Mounted {
  readonly transport: ReturnType<typeof useConversationTransport>;
  readonly link: PanelLink;
}

/**
 * Mount the real panel transport over one link.
 *
 * @param engine the engine state behind the link
 * @param conversationId the conversation this case's panel shows
 * @returns the page's transport and the host link
 */
function mount(engine: Engine, conversationId: string): Mounted {
  const pair = pairOf(conversationId);
  const chain = chatFor(engine, pair);
  const link = linkFor(engine, pair, chain.scoped);
  const holder: { transport: Mounted["transport"] | null } = { transport: null };

  function Probe(): ReactElement {
    holder.transport = useConversationTransport();

    return <output data-testid="probe">panel</output>;
  }

  render(
    <PanelTransportHost agentId={pair.agentId} conversationId={pair.conversationId}>
      <Probe />
    </PanelTransportHost>,
  );

  if (holder.transport === null) throw new Error("the transport did not mount");

  return { transport: holder.transport, link };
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

describe("a send that crosses an engine home switch", () => {
  it("refuses a send whose delayed baseline outlived the home, before the message leaves", async () => {
    const baseline = deferred<CommandReply>();
    const engine: Engine = {
      home: HOME_A,
      generation: 1,
      calls: new Map(),
      baseline: baseline.promise,
      moveHomeOnSend: false,
      draft: "half-written draft",
    };
    const { transport, link } = mount(engine, "conv-race-1");
    const files = transport.files;

    if (files === undefined) throw new Error("the panel offered no file transport");

    const key = { agentId: AGENT, conversationId: "conv-race-1" };

    await chooseNote(files, key);

    const prepared = files.memory.contentParts(key);

    if (!prepared.ok) throw new Error("the confirmed file was not prepared");

    const sending = files.send("hello", prepared.parts);

    await act(async () => {
      await flush();
      pump(link);
    });

    // The baseline read has started on home A and is still waiting.
    await waitFor(
      link,
      () => (engine.calls.get(HOME_A)?.includes("message.list") === true ? true : undefined),
      "baseline read",
    );

    // Another home takes over, holding the same agent and conversation ids, and
    // the baseline answers for the home the send started on.
    engine.home = HOME_B;
    engine.generation += 1;
    baseline.resolve(answered({ messages: [] }));

    const result = await sending;

    expect(result).toEqual({
      outcome: { kind: "failed", reason: "The engine home changed; reopen this conversation." },
      stored: false,
    });
    // The message never left: the new home was asked for nothing at all.
    expect(engine.calls.get(HOME_B) ?? []).toEqual([]);
    expect(engine.calls.get(HOME_A)).toEqual(["conversation.switch", "message.list"]);
    // The reader's files and draft are still where they were.
    expect(files.memory.snapshot(key).attachments).toHaveLength(1);
    expect(engine.draft).toBe("half-written draft");
    expect(sendResults().at(-1)).toMatchObject({
      kind: "conversation.send.result",
      outcome: {
        kind: "failed",
        reason: "The engine home changed; reopen this conversation.",
      },
    });
  });

  it("reports a send that already left as unconfirmed instead of reading the new home", async () => {
    const engine: Engine = {
      home: HOME_A,
      generation: 1,
      calls: new Map(),
      baseline: undefined,
      moveHomeOnSend: true,
      draft: "half-written draft",
    };
    const { transport, link } = mount(engine, "conv-race-2");
    const files = transport.files;

    if (files === undefined) throw new Error("the panel offered no file transport");

    const key = { agentId: AGENT, conversationId: "conv-race-2" };

    await chooseNote(files, key);

    const prepared = files.memory.contentParts(key);

    if (!prepared.ok) throw new Error("the confirmed file was not prepared");

    const sending = files.send("hello", prepared.parts);

    await act(async () => {
      await flush();
      pump(link);
    });

    const result = await sending;

    expect(result).toEqual({ outcome: { kind: "accepted" }, stored: false });
    // The send reached the home it was addressed to, and only that home.
    expect(engine.calls.get(HOME_A)).toEqual([
      "conversation.switch",
      "message.list",
      "message.send",
    ]);
    expect(engine.calls.get(HOME_B) ?? []).toEqual([]);
    // "Unconfirmed" is not "cleared": the page keeps the files and the draft.
    expect(files.memory.snapshot(key).attachments).toHaveLength(1);
    expect(engine.draft).toBe("half-written draft");
    expect(sendResults().at(-1)).toMatchObject({
      kind: "conversation.send.result",
      outcome: { kind: "accepted" },
      attachmentStored: false,
    });
  });
});
