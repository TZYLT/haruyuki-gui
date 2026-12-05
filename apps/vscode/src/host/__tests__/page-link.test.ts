/**
 * Two panel documents, one conversation, one reload.
 *
 * The end-to-end case this file exists for: a real page link per document, the
 * host's real reload state holder, and the command path's real reply path between
 * them. The document that presses sends one command; the other document learns
 * about it from the host.
 *
 * The point of going through the real link instead of a reading double is that the
 * rule being tested is a wiring rule: the single-flight decision has to happen
 * before the command path, and the receipt has to be published from the reply that
 * comes back through the outbox. A fixture that called the state holder directly
 * would prove the holder and nothing about where it sits.
 */

import type { CommandCall, CommandReply, ConversationTarget } from "@haruyuki/core";
import type { PageId, SendOutcome } from "@haruyuki/ui";
import { describe, expect, it, vi } from "vitest";

import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createPagePosters } from "../page-posters.js";
import { createPageLink } from "../page-link.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import type { PanelLink } from "../panel.js";
import { createPanelReloadSync } from "../reload-sync.js";

const PAIR: ConversationTarget = { agentId: "agent-a", conversationId: "conv-1" };

const OK: CommandReply = { ok: true, completion: "answered", data: { output: "reloaded" } };

/** One document over the shared host. */
interface Document {
  readonly posted: Array<Record<string, unknown>>;
  readonly link: PanelLink;
}

/** The reload states one document heard, in order. */
function receipts(posted: Array<Record<string, unknown>>): unknown[] {
  return posted
    .filter((message) => message["kind"] === "reload.state")
    .map((message) => message["state"]);
}

/** @param sent what a link handed the core @returns the parsed request frames */
function requestsOf(sent: readonly unknown[]): Array<Record<string, unknown>> {
  return sent.map((payload) => JSON.parse(String(payload)) as Record<string, unknown>);
}

/** The replies one document heard for one call id. */
function repliesFor(
  posted: Array<Record<string, unknown>>,
  callId: string,
): Array<Record<string, unknown>> {
  return posted.filter(
    (message) => message["kind"] === "command.reply" && message["callId"] === callId,
  );
}

/** One reload intent, as the page posts it. */
function reloadInvoke(callId: string, pair: ConversationTarget = PAIR): unknown {
  return {
    kind: "reload.invoke",
    callId,
    agentId: pair.agentId,
    conversationId: pair.conversationId,
  };
}

/** Let the command path's promises settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 4; round += 1) await Promise.resolve();
}

/**
 * The host both documents sit in: one state holder, one command path per link.
 *
 * @param invoke what the fake core answers a command with
 * @returns a way to open documents, the shared holder, and the invoke spy
 */
function createHost(
  invoke: () => Promise<CommandReply>,
  options: {
    /** What the core answers a session request with; records the payload. */
    readonly sessionRequest?: (payload: string) => boolean;
    /** Whether the reader reports every message as a document announcement. */
    readonly announce?: boolean;
  } = {},
) {
  const sync = createPanelReloadSync(vi.fn());
  const invokeSpy = vi.fn(invoke);
  const links = new Map<"conversation", Map<string, PanelLink>>();
  const statusListeners: Array<(status: { phase: string }) => void> = [];

  const core = {
    onFrame: () => () => undefined,
    onStatus: (listener: (status: { phase: string }) => void) => {
      statusListeners.push(listener);

      return () => {
        const at = statusListeners.indexOf(listener);

        if (at >= 0) statusListeners.splice(at, 1);
      };
    },
    invoke: invokeSpy,
    sessionRequest: options.sessionRequest ?? (() => undefined),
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

  /** @param key this document's instance key @returns the opened document */
  function open(key: string): Document {
    const posted: Array<Record<string, unknown>> = [];
    const concrete = {
      webview: {
        postMessage(message: unknown): void {
          posted.push(message as Record<string, unknown>);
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
        reloadSync: sync,
        chat: {
          send: async (): Promise<SendOutcome> => ({ kind: "accepted" }),
          stop: () => undefined,
          readDraft: async () => null,
          writeDraft: async () => undefined,
        },
      },
      {
        announcementOf:
          options.announce === true
            ? () => ({ appVersion: "1.0.0", bridgeVersion: "1" })
            : () => null,
        applyDisplayPrefsChange: () => undefined,
        actionOf: () => null,
      },
      concrete,
      "conversation",
      key,
    );

    const link = links.get("conversation")?.get(key);

    if (link === undefined) throw new Error("the link did not register itself");

    // The connect replay is the state holder's own case; here the transcript starts
    // after the document is attached.
    posted.length = 0;

    return { posted, link };
  }

  return { sync, invoke: invokeSpy, links, open, statusListeners };
}

/** A core whose reload never answers until the test says so. */
function deferred(): { invoke: () => Promise<CommandReply>; answer: () => void } {
  let release: (() => void) | null = null;

  return {
    invoke: () =>
      new Promise<CommandReply>((resolve) => {
        release = () => {
          resolve(OK);
        };
      }),
    answer: () => release?.(),
  };
}

/** A host whose commands answer immediately. */
function settledHost(reply: CommandReply = OK) {
  return createHost(async () => reply);
}

describe("reload across two panel documents", () => {
  it("sends once, and shows the result in both documents", async () => {
    const host = settledHost();
    const first = host.open("first");
    const second = host.open("second");

    first.link.receive(reloadInvoke("call-1"));
    await flush();

    expect(host.invoke).toHaveBeenCalledTimes(1);
    expect(receipts(first.posted)).toEqual([
      { kind: "pending" },
      { kind: "completed", output: "reloaded" },
    ]);
    // The mirror sent nothing and still saw the whole attempt.
    expect(receipts(second.posted)).toEqual([
      { kind: "pending" },
      { kind: "completed", output: "reloaded" },
    ]);
  });

  it("answers a second document's press as busy without sending it", async () => {
    const pending = deferred();
    const host = createHost(pending.invoke);
    const first = host.open("first");
    const second = host.open("second");

    first.link.receive(reloadInvoke("call-1"));

    // The mirror presses while the first command is still out.
    second.link.receive(reloadInvoke("call-2"));

    expect(host.invoke).toHaveBeenCalledTimes(1);

    const refusal = repliesFor(second.posted, "call-2")[0]?.["reply"] as
      { ok?: boolean; code?: string; detail?: string } | undefined;

    expect(refusal?.ok).toBe(false);
    expect(refusal?.code).toBe("REJECTED");
    expect(refusal?.detail).toContain("already running");

    pending.answer();
    await flush();

    // One command, one receipt sequence: the losing press started nothing.
    expect(host.invoke).toHaveBeenCalledTimes(1);
    expect(receipts(second.posted)).toEqual([
      { kind: "pending" },
      { kind: "completed", output: "reloaded" },
    ]);
  });

  it("publishes a refusal in the engine's words to both documents", async () => {
    const host = settledHost({
      ok: false,
      code: "REJECTED",
      detail: "the runtime does not offer reload",
    });
    const first = host.open("first");
    const second = host.open("second");

    first.link.receive(reloadInvoke("call-1"));
    await flush();

    expect(receipts(second.posted).at(-1)).toEqual({
      kind: "refused",
      reason: "the runtime does not offer reload",
    });
  });

  it("does not send a command the panel's binding cannot vouch for", async () => {
    const host = settledHost();
    const first = host.open("first");

    // The page claims a conversation this panel is not showing. The authorisation
    // rule refuses it, so nothing leaves and the receipt says why.
    first.link.receive(reloadInvoke("call-1", { agentId: "agent-a", conversationId: "conv-2" }));
    await flush();

    expect(host.invoke).not.toHaveBeenCalled();
    expect(receipts(first.posted).at(-1)).toMatchObject({ kind: "refused" });
  });

  it("lets the next document start a new attempt after one finished", async () => {
    const host = settledHost();
    const first = host.open("first");
    const second = host.open("second");

    first.link.receive(reloadInvoke("call-1"));
    await flush();

    second.link.receive(reloadInvoke("call-2"));
    await flush();

    expect(host.invoke).toHaveBeenCalledTimes(2);
    expect(receipts(first.posted)).toEqual([
      { kind: "pending" },
      { kind: "completed", output: "reloaded" },
      { kind: "pending" },
      { kind: "completed", output: "reloaded" },
    ]);
  });

  it("marks its own attempt unknown when the document closes mid-flight", async () => {
    const pending = deferred();
    const host = createHost(pending.invoke);
    const first = host.open("first");
    const mirror = host.open("second");

    first.link.receive(reloadInvoke("call-1"));

    expect(receipts(mirror.posted)).toEqual([{ kind: "pending" }]);

    // The document that pressed closes: its link is gone, so nothing will ever
    // answer that attempt. The mirror is still open and must stop showing it as
    // running.
    first.link.dispose();

    expect(receipts(mirror.posted).at(-1)).toEqual({ kind: "unknown" });

    // A later reply for the dead attempt cannot resurrect it.
    pending.answer();
    await flush();

    expect(receipts(mirror.posted).at(-1)).toEqual({ kind: "unknown" });
  });

  it("leaves a running attempt alone when a mirror closes", async () => {
    const pending = deferred();
    const host = createHost(pending.invoke);
    const opened = host.open("first");
    const mirror = host.open("second");

    opened.link.receive(reloadInvoke("call-1"));
    mirror.link.dispose();

    expect(receipts(opened.posted)).toEqual([{ kind: "pending" }]);

    pending.answer();
    await flush();

    // The attempt belonged to the document that is still open, so it settles there
    // and is not marked unknown by the neighbour leaving.
    expect(receipts(opened.posted)).toEqual([
      { kind: "pending" },
      { kind: "completed", output: "reloaded" },
    ]);
  });

  it("keeps drafts, frames and reload receipts on their own messages", async () => {
    const host = settledHost();
    const first = host.open("first");

    first.link.receive({ kind: "draft.write", text: "a draft" });
    first.link.receive(reloadInvoke("call-1"));
    await flush();

    // A receipt carrying draft text, or a draft snapshot carrying a reload state,
    // would be two answers to one question. Nothing here is one.
    for (const message of first.posted) {
      if (message["kind"] !== "reload.state") continue;

      expect(message).not.toHaveProperty("text");
      expect(message).toHaveProperty("state");
    }

    expect(first.posted.map((message) => message["kind"])).not.toContain("draft.snapshot");
  });
});

describe("the reload interest a page link declares", () => {
  it("scopes a page's reload subscription to the binding the host confirmed", () => {
    const sent: string[] = [];
    const host = createHost(async () => OK, {
      sessionRequest: (payload) => {
        sent.push(payload);

        return true;
      },
    });
    const { link } = host.open("first");

    link.receive({
      kind: "session.request",
      payload: JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.subscribe",
        body: {
          instanceId: "reload",
          selector: "view.reloadAvailability",
          params: { agentId: PAIR.agentId },
          active: true,
        },
      }),
    });

    // The page named the agent it shows; the conversation is the host's to add,
    // and it comes from the confirmed binding rather than from the message.
    expect(requestsOf(sent)[0]?.["body"]).toMatchObject({
      instanceId: "reload",
      params: { agentId: PAIR.agentId, conversationId: PAIR.conversationId },
    });
  });

  it("refuses a reload subscription that names an agent the host did not confirm", () => {
    const sent: string[] = [];
    const host = createHost(async () => OK, {
      sessionRequest: (payload) => {
        sent.push(payload);

        return true;
      },
    });
    const { link } = host.open("first");

    link.receive({
      kind: "session.request",
      payload: JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.subscribe",
        body: {
          instanceId: "reload",
          selector: "view.reloadAvailability",
          params: { agentId: "agent-b" },
          active: true,
        },
      }),
    });

    // Opening another agent's channel and asking it to report is the one thing a
    // page must not be able to cause by naming an id.
    expect(sent).toEqual([]);
  });

  it("declares the host's own interest when a document announces itself, and only once", () => {
    const sent: string[] = [];
    const host = createHost(async () => OK, {
      announce: true,
      sessionRequest: (payload) => {
        sent.push(payload);

        return true;
      },
    });
    const { link } = host.open("first");

    // Anything the reader calls an announcement stands in for the page's boot:
    // the payload is the reader's to read, and this case is about what the host
    // says in response.
    link.receive({ kind: "boot" });
    link.receive({ kind: "boot" });

    const declared = requestsOf(sent).filter(
      (frame) =>
        (frame["body"] as Record<string, unknown>)["selector"] === "view.reloadAvailability",
    );

    expect(declared).toHaveLength(1);
    expect(declared[0]?.["body"]).toMatchObject({
      selector: "view.reloadAvailability",
      params: { agentId: PAIR.agentId, conversationId: PAIR.conversationId },
    });
  });
});

it("says every subscription again when a new child reaches ready", () => {
  const sent: string[] = [];
  const host = createHost(async () => OK, {
    announce: true,
    sessionRequest: (payload) => {
      sent.push(payload);

      return true;
    },
  });
  const { link } = host.open("first");
  const { statusListeners } = host;

  link.receive({ kind: "boot" });

  const before = sent.length;

  // A new child: the phase leaves `ready` and comes back. Everything this
  // document holds -- its own subscription and the host's declared interest --
  // is said again, with the host's binding still written into the interest.
  for (const listener of statusListeners) listener({ phase: "starting" });
  for (const listener of statusListeners) listener({ phase: "ready" });

  const replayed = requestsOf(sent.slice(before));

  expect(replayed.length).toBeGreaterThan(0);

  const interest = sent
    .slice(before)
    .find((payload) => payload.includes("view.reloadAvailability"));

  expect(interest).toBeDefined();
  expect(JSON.parse(String(interest))["body"]).toMatchObject({
    selector: "view.reloadAvailability",
    params: { agentId: PAIR.agentId, conversationId: PAIR.conversationId },
  });

  // A second `ready` without a start is the same child reporting itself again,
  // and a replay there would be a duplicate nobody asked for.
  sent.length = 0;
  for (const listener of statusListeners) listener({ phase: "ready" });

  expect(sent).toEqual([]);
});

it("asks again for the usage reading when a new child reaches ready", () => {
  const sent: string[] = [];
  const host = createHost(async () => OK, {
    sessionRequest: (payload) => {
      sent.push(payload);

      return true;
    },
  });
  const { link } = host.open("first");

  // The document's own ask, as the panel's usage store posts it.
  link.receive({
    kind: "usage.request",
    requestId: "usage-1",
    agentId: PAIR.agentId,
    refresh: false,
  });

  const asked = sent.filter((payload) => payload.includes("readUsage"));

  expect(asked).toHaveLength(1);
  expect(JSON.parse(String(asked[0]))).toMatchObject({
    kind: "settings.action",
    requestId: "usage-1",
    action: "readUsage",
    params: { agentId: PAIR.agentId, refresh: false },
  });

  // The new child has an empty store, so the reading the document was drawing
  // is not a fact about it; the last ask is sent again and its answer replaces
  // the old numbers.
  sent.length = 0;
  for (const listener of host.statusListeners) listener({ phase: "starting" });
  for (const listener of host.statusListeners) listener({ phase: "ready" });

  expect(sent.filter((payload) => payload.includes("readUsage"))).toHaveLength(1);
});

/* ------------------------------------------------------------------------- */
/* The directions one page's link builds                                     */
/* ------------------------------------------------------------------------- */

/**
 * The topic list answer the shared data plane decodes.
 *
 * The fixture the topic page's joint suite answers with: one marker and one
 * block, complete enough for the decoder to accept the answer. A thinner one
 * would make the cases below pass because the read failed, not because the
 * frame reached the topic direction.
 *
 * @returns one readable topic list answer
 */
function topicListAnswer(): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    context_message_count: 10,
    markers: [
      {
        id: "marker-1",
        title: "Intro",
        created_by: "user",
        created_at: "2026-01-01T00:00:00.000Z",
        anchor_message_id: "message-1",
        anchor_index: 1,
      },
    ],
    blocks: [
      {
        index: 1,
        title: "Intro",
        marker_id: "marker-1",
        created_by: "user",
        anchor_message_id: null,
        tagged_at: null,
        absorbed_titles: [],
        boundary_message_id: "boundary-1",
        start_index: 1,
        end_index: 2,
        rewind_turns: 0,
        start_marker_anchor_message_id: null,
        message_count: 2,
        tokens: 9,
        starts_at: "2026-01-01T00:00:00.000Z",
        sparse: false,
        compaction: false,
        summary: null,
      },
    ],
  };
}

/** One topic document over the shared host, with what it was handed. */
interface TopicDocument {
  readonly link: PanelLink;
  readonly posted: Array<Record<string, unknown>>;
}

/** The host a topic document sits in, with the fakes a case inspects. */
interface TopicHost {
  /** Every command the fake core was asked, in order. */
  readonly calls: CommandCall[];
  /** Every diagnostic code the link logged. */
  readonly logEvents: string[];
  /** The feed's listeners, in the order they subscribed. */
  readonly watchers: Array<() => void>;
  /** The listeners a direction released, so a case can say which one went. */
  readonly released: Array<() => void>;
  readonly invoke: ReturnType<typeof vi.fn>;
  /**
   * Open one page's link at one instance.
   *
   * The page id is the case's own, which is the only way to observe that a
   * direction exists for one page and not another: the link decides from the id
   * the panel was opened at.
   *
   * @param pageId the page the panel was opened at
   * @param key this document's instance key
   * @returns the link and the messages it posted
   */
  open(pageId: PageId, key: string): TopicDocument;
}

/**
 * Build one host whose core answers commands through `reply`.
 *
 * @param reply what the fake core answers a command with
 * @returns the host and the fakes a case asserts on
 */
function createTopicHost(reply: (call: CommandCall) => CommandReply): TopicHost {
  const calls: CommandCall[] = [];
  const logEvents: string[] = [];
  const watchers: Array<() => void> = [];
  const released: Array<() => void> = [];
  const links = new Map<PageId, Map<string, PanelLink>>();

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return reply(call);
  });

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
    subscribe: (listener: () => void) => {
      watchers.push(listener);

      return () => {
        const at = watchers.indexOf(listener);

        if (at >= 0) {
          watchers.splice(at, 1);
          released.push(listener);
        }
      };
    },
    publish: () => undefined,
  } as unknown as ConversationFeed;

  const log = {
    write: () => undefined,
    event: (code: string) => {
      logEvents.push(code);
    },
    failure: () => undefined,
    show: () => undefined,
    droppedLines: 0,
  };

  return {
    calls,
    logEvents,
    watchers,
    released,
    invoke,
    open(pageId: PageId, key: string): TopicDocument {
      const posted: Array<Record<string, unknown>> = [];
      const concrete = {
        webview: {
          postMessage(message: unknown): void {
            posted.push(message as Record<string, unknown>);
          },
        },
      } as unknown as Parameters<typeof createPageLink>[2];

      createPageLink(
        {
          core,
          conversation: feed,
          prefs: { set: () => undefined },
          log,
          statusPosters: createPagePosters<StatusMessage>(),
          prefsPosters: createPagePosters<DisplayPrefsPublished>(),
          links,
          publishDisplayPrefs: () => undefined,
          lastStatus: () => null,
          rememberStatus: () => undefined,
          handleAction: () => undefined,
        },
        {
          announcementOf: () => null,
          applyDisplayPrefsChange: () => undefined,
          actionOf: () => null,
        },
        concrete,
        pageId,
        key,
      );

      const link = links.get(pageId)?.get(key);

      if (link === undefined) throw new Error("the link did not register itself");

      return { link, posted };
    },
  };
}

/** One topic list read, as the panel posts it. */
function topicListRequest(requestId: string): unknown {
  return { kind: "topic.page.list", requestId, mode: "blocks" };
}

describe("the topic page's own direction", () => {
  it("is built for the topics page and forwards its read to the child", async () => {
    const host = createTopicHost(() => ({
      ok: true,
      completion: "answered",
      data: topicListAnswer(),
    }));

    // Another page is the control: this frame belongs to the topic page, so a
    // dream document's link must neither send it nor answer it.
    const other = host.open("dream", "dream-1");

    other.link.receive(topicListRequest("list-1"));

    await flush();

    expect(host.invoke).not.toHaveBeenCalled();
    expect(other.posted.filter((message) => message["requestId"] === "list-1")).toHaveLength(0);

    const topic = host.open("topics", "topics-1");

    topic.link.receive(topicListRequest("list-2"));

    await vi.waitFor(() => {
      expect(topic.posted).toContainEqual(
        expect.objectContaining({ kind: "topic.page.result", requestId: "list-2" }),
      );
    });

    // The read reached the child with the pair the host confirmed, which is the
    // only scope the page may name.
    expect(host.calls[0]).toEqual({
      capability: "topic.list",
      body: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
    });

    // The settlement the direction follows speaks with the same pair, so a page
    // that opened before the conversation settled is told about it.
    for (const watcher of [...host.watchers]) watcher();

    expect(topic.posted).toContainEqual({
      kind: "topic.page.binding",
      agentId: PAIR.agentId,
      conversationId: PAIR.conversationId,
    });
  });

  it("answers a failed read in the host's words, logs the code and stops on dispose", async () => {
    const host = createTopicHost(() => ({
      ok: false,
      code: "REJECTED",
      detail: "the engine refused the topic list",
    }));
    const topic = host.open("topics", "topics-1");

    topic.link.receive(topicListRequest("list-1"));

    await vi.waitFor(() => {
      expect(topic.posted).toContainEqual({
        kind: "topic.page.failed",
        requestId: "list-1",
        failure: { kind: "failed", message: "the engine refused the topic list" },
      });
    });

    // The sentence goes to the page; the code goes to the log, which is the
    // diagnostic sink the page link handed the direction.
    expect(host.logEvents).toContain("TOPIC_PAGE_LIST_FAILED");
    expect(host.invoke).toHaveBeenCalledTimes(1);

    // Which subscription is the direction's own: firing it is what makes the
    // link state the pair it follows. The page link's other directions subscribe
    // to the same feed, so the case names the one that answers rather than
    // counting them.
    let bindingWatcher: (() => void) | null = null;

    for (const watcher of [...host.watchers]) {
      const before = topic.posted.filter(
        (message) => message["kind"] === "topic.page.binding",
      ).length;

      watcher();

      const after = topic.posted.filter(
        (message) => message["kind"] === "topic.page.binding",
      ).length;

      if (after > before) bindingWatcher = watcher;
    }

    expect(bindingWatcher).not.toBeNull();

    topic.link.dispose();

    // The panel let go: the direction released the subscription it took, and it
    // answers nothing that arrives afterwards.
    expect(host.released).toContain(bindingWatcher);

    topic.link.receive(topicListRequest("list-2"));

    await flush();

    expect(host.invoke).toHaveBeenCalledTimes(1);
    expect(topic.posted.filter((message) => message["requestId"] === "list-2")).toHaveLength(0);
  });
});
