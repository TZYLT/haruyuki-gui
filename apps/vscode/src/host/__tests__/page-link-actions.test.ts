/**
 * Two panel documents, one conversation, one action.
 *
 * The rule under test is a wiring rule: the single-submission decision has to
 * happen between the page and the command, before anything is sent, and the
 * document that joined has to be shown the same answer. Each case therefore
 * drives a real page link per document, the window's real shared fence and the
 * host's real action paths; only the child, the panel and the draft store are
 * doubled, because they are the process boundary.
 *
 * What is deliberately not doubled: the fence, the compaction channel, the
 * approval module and page-link itself. A fixture that called the fence directly
 * would prove the fence and nothing about where it sits.
 */

import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { SendOutcome } from "@haruyuki/ui";
import { describe, expect, it, vi } from "vitest";

import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createPanelDraftSync, type PanelDraftSync } from "../draft-sync.js";
import { createPagePosters } from "../page-posters.js";
import { createPageLink, type PageLinkDeps } from "../page-link.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import type { PanelLink } from "../panel.js";
import { panelDraftKey } from "../panel-drafts.js";
import {
  createWorkspaceActionFence,
  type WorkspaceActionScope,
} from "../workspace-conversation-action-fence.js";

/** The one conversation both documents show. */
const CONVERSATION = { agentId: "agent-a", conversationId: "conv-1" };

/** The activation both the fence and the draft mirror are told about. */
const ACTIVATION = { home: "/homes/alpha", generation: 1 };

/** One approval answer, as the bar posts it. */
const APPROVAL = {
  kind: "approval.answer",
  answer: { kind: "allow", requestId: "req-7" },
  agentId: "agent-sub",
  conversationId: "conv-sub",
};

/** One document over the shared host. */
interface Document {
  readonly posted: Array<Record<string, unknown>>;
  readonly link: PanelLink;
}

/** A commit step for one prepared handle, as the page posts it. */
function commit(callId: string, prepareId: string): unknown {
  return {
    kind: "compaction.invoke",
    callId,
    operation: "commit",
    conversationId: CONVERSATION.conversationId,
    prepareId,
  };
}

/** The compaction answers one document heard for one call id. */
function compactionReplies(
  posted: ReadonlyArray<Record<string, unknown>>,
  callId: string,
): Array<Record<string, unknown>> {
  return posted.filter(
    (message) => message["kind"] === "compaction.reply" && message["callId"] === callId,
  ) as Array<Record<string, unknown>>;
}

/** Let every queued promise settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 8; round += 1) await Promise.resolve();
}

/** What one host doubles at its process boundary. */
interface HostOptions {
  /** Answer one command; the default accepts it. */
  readonly invoke?: (call: CommandCall) => Promise<CommandReply>;
  /** A draft mirror to connect, for the cases about the draft reader. */
  readonly draftSync?: PanelDraftSync;
}

/**
 * Build the host both documents sit in.
 *
 * @param options the child's answers and the draft mirror, when one is needed
 * @returns a way to open documents and the cells a case moves
 */
function createHost(options: HostOptions = {}) {
  const scope = { current: ACTIVATION as WorkspaceActionScope | null };
  const live = { current: true };
  const log = vi.fn();
  const fence = createWorkspaceActionFence({ scope: () => scope.current, log });
  const calls: CommandCall[] = [];
  const stop = vi.fn();
  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return (await options.invoke?.(call)) ?? { ok: true, completion: "accepted" };
  });

  const links = new Map<"conversation", Map<string, PanelLink>>();

  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke,
    sessionRequest: () => undefined,
    announce: () => undefined,
  } as unknown as CoreHost;

  const feed = {
    identity: CONVERSATION,
    settled: true,
    resolve: async () => undefined,
    adopt: () => undefined,
    subscribe: () => () => undefined,
    publish: () => undefined,
  } as unknown as ConversationFeed;

  const chat: NonNullable<PageLinkDeps["chat"]> = {
    send: async (): Promise<SendOutcome> => ({ kind: "accepted" }),
    stop,
    readDraft: async () => null,
    writeDraft: async () => undefined,
  };

  /**
   * @param key this document's instance key
   * @param activation the activation this document was opened under
   * @returns the opened document
   */
  function open(key: string, activation: typeof ACTIVATION | null = ACTIVATION): Document {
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
        log: { write: () => undefined, event: log } as never,
        statusPosters: createPagePosters<StatusMessage>(),
        prefsPosters: createPagePosters<DisplayPrefsPublished>(),
        links,
        publishDisplayPrefs: () => undefined,
        lastStatus: () => null,
        rememberStatus: () => undefined,
        handleAction: () => undefined,
        actionFence: fence,
        draftActivation: () => (live.current ? activation : null),
        ...(options.draftSync === undefined ? {} : { draftSync: options.draftSync }),
        chat,
      },
      {
        announcementOf: () => null,
        applyDisplayPrefsChange: () => undefined,
        actionOf: () => null,
      },
      concrete,
      "conversation",
      key,
    );

    const link = links.get("conversation")?.get(key);

    if (link === undefined) throw new Error("the link did not register itself");

    posted.length = 0;

    return { posted, link };
  }

  return { calls, fence, log, live, open, scope, stop };
}

describe("one stop across two documents", () => {
  it("stops the turn once when both documents press it", async () => {
    const host = createHost();
    const first = host.open("first");
    const second = host.open("second");

    first.link.receive({ kind: "conversation.stop" });
    second.link.receive({ kind: "conversation.stop" });

    await flush();

    expect(host.stop).toHaveBeenCalledTimes(1);
  });

  it("stops again once the first submission has finished, for the next turn", async () => {
    const host = createHost();
    const first = host.open("first");
    const second = host.open("second");

    first.link.receive({ kind: "conversation.stop" });
    second.link.receive({ kind: "conversation.stop" });
    await flush();

    // A later turn is a new action, not a duplicate of the finished one.
    first.link.receive({ kind: "conversation.stop" });
    await flush();

    expect(host.stop).toHaveBeenCalledTimes(2);
  });
});

describe("one approval answer across two documents", () => {
  it("answers the request once when both documents press the same answer", async () => {
    const host = createHost();
    const first = host.open("first");
    const second = host.open("second");

    first.link.receive(APPROVAL);
    second.link.receive(APPROVAL);

    await flush();

    expect(host.calls.filter((call) => call.capability === "message.send")).toHaveLength(1);
  });

  it("answers a request from an agent this panel is not showing", async () => {
    const host = createHost();
    const first = host.open("first");

    first.link.receive(APPROVAL);
    await flush();

    // The answer's scope is the request's own, carried from the message: a
    // subagent's request is still answerable.
    expect(host.calls[0]?.runtime).toEqual({
      agent_id: APPROVAL.agentId,
      conversation_id: APPROVAL.conversationId,
    });
  });
});

describe("one compaction step across two documents", () => {
  it("commits one preview once and gives both documents the same answer", async () => {
    let release: () => void = () => undefined;
    const reply: CommandReply = { ok: true, completion: "answered", data: { committed: true } };
    const host = createHost({
      invoke: () =>
        new Promise<CommandReply>((resolve) => {
          release = () => {
            resolve(reply);
          };
        }),
    });
    const first = host.open("first");
    const second = host.open("second");

    first.link.receive(commit("call-a", "prep-1"));
    second.link.receive(commit("call-b", "prep-1"));

    await flush();

    expect(host.calls).toHaveLength(1);

    release();
    await flush();

    // The two documents each hear their own call id, with one answer between
    // them: the second is the submission the first made, not a second commit.
    expect(compactionReplies(first.posted, "call-a")).toEqual([
      { kind: "compaction.reply", callId: "call-a", reply },
    ]);
    expect(compactionReplies(second.posted, "call-b")).toEqual([
      { kind: "compaction.reply", callId: "call-b", reply },
    ]);
  });

  it("refuses a step that names another agent's conversation", async () => {
    const host = createHost();
    const document = host.open("first");

    document.link.receive({
      kind: "compaction.invoke",
      callId: "call-x",
      operation: "prepare",
      conversationId: "conv-other",
      agentId: CONVERSATION.agentId,
    });
    document.link.receive({
      kind: "compaction.invoke",
      callId: "call-y",
      operation: "prepare",
      conversationId: CONVERSATION.conversationId,
      agentId: "agent-b",
    });

    await flush();

    // Nothing reached the child, and both call ids are answered so neither page
    // waits for a reply that will never come.
    expect(host.calls).toHaveLength(0);
    expect(compactionReplies(document.posted, "call-x")[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
    expect(compactionReplies(document.posted, "call-y")[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
  });

  it("does not show an answer that belongs to an engine that has moved", async () => {
    let release: () => void = () => undefined;
    const reply: CommandReply = { ok: true, completion: "answered", data: { committed: true } };
    const host = createHost({
      invoke: () =>
        new Promise<CommandReply>((resolve) => {
          release = () => {
            resolve(reply);
          };
        }),
    });
    const document = host.open("first");

    document.link.receive(commit("call-a", "prep-1"));
    await flush();

    // A new child start is a new activation: the answer now belongs to an
    // engine this document no longer shows.
    host.scope.current = { home: "/homes/beta", generation: 2 };
    release();
    await flush();

    const answers = compactionReplies(document.posted, "call-a");

    expect(answers).toHaveLength(1);
    expect(answers[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
    expect(answers[0]?.["reply"]).not.toMatchObject({ data: { committed: true } });
  });

  it("lets the next press retry a step the engine refused", async () => {
    let attempt = 0;
    const host = createHost({
      invoke: async () => {
        attempt += 1;

        return attempt === 1
          ? { ok: false, code: "REJECTED", detail: "nothing to commit" }
          : { ok: true, completion: "accepted" };
      },
    });
    const document = host.open("first");

    document.link.receive(commit("call-a", "prep-1"));
    await flush();
    document.link.receive(commit("call-b", "prep-1"));
    await flush();

    expect(host.calls).toHaveLength(2);
    expect(compactionReplies(document.posted, "call-a")[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "REJECTED",
    });
    expect(compactionReplies(document.posted, "call-b")[0]?.["reply"]).toMatchObject({ ok: true });
  });

  it("keeps the submitting document's answer when the other document closes", async () => {
    let release: () => void = () => undefined;
    const reply: CommandReply = { ok: true, completion: "answered", data: { committed: true } };
    const host = createHost({
      invoke: () =>
        new Promise<CommandReply>((resolve) => {
          release = () => {
            resolve(reply);
          };
        }),
    });
    const first = host.open("first");
    const second = host.open("second");

    first.link.receive(commit("call-a", "prep-1"));
    second.link.receive(commit("call-b", "prep-1"));
    await flush();

    // The joining document closes while the submission is still running. Its
    // teardown must not cancel the one submission, and its own page is not posted
    // to after it is gone.
    second.link.dispose();
    release();
    await flush();

    expect(compactionReplies(first.posted, "call-a")).toHaveLength(1);
    expect(compactionReplies(second.posted, "call-b")).toHaveLength(0);
  });
});

describe("an action from a document the host has left", () => {
  it("does not send around the fence when the host has no live activation", async () => {
    const host = createHost();
    const document = host.open("first");

    // Both directions are assembled -- the fence and the per-document activation
    // -- and only the host's activation is missing, as it is while the child is
    // starting, failed or changing home.
    host.scope.current = null;

    document.link.receive({ kind: "conversation.stop" });
    document.link.receive(APPROVAL);
    document.link.receive(commit("call-a", "prep-1"));

    await flush();

    expect(host.stop).not.toHaveBeenCalled();
    expect(host.calls).toHaveLength(0);
    expect(compactionReplies(document.posted, "call-a")[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
  });

  it("refuses the stop, the answer and the compaction step it still asks for", async () => {
    const host = createHost();
    const document = host.open("first");

    host.live.current = false;

    document.link.receive({ kind: "conversation.stop" });
    document.link.receive(APPROVAL);
    document.link.receive(commit("call-a", "prep-1"));

    await flush();

    expect(host.stop).not.toHaveBeenCalled();
    expect(host.calls).toHaveLength(0);
    // The compaction page waits on a call id, so it is told rather than left to
    // its own timer.
    expect(compactionReplies(document.posted, "call-a")[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
  });
});

describe("the draft reader's activation", () => {
  /**
   * @returns a draft store double and its write spy
   */
  function draftStore(): {
    readonly store: {
      load: (conversationId: string) => Promise<string | null>;
      save: (conversationId: string, text: string) => Promise<void>;
      close: () => Promise<void>;
    };
    readonly save: ReturnType<typeof vi.fn>;
  } {
    const save = vi.fn(async () => undefined);

    return {
      store: { load: async () => null, save, close: async () => undefined },
      save,
    };
  }

  it("mirrors a draft between the two documents showing it", async () => {
    const { store } = draftStore();
    const sync = createPanelDraftSync(store, () => undefined, {
      activation: () => ACTIVATION,
    });
    const host = createHost({ draftSync: sync });
    const first = host.open("first");
    const second = host.open("second");

    first.link.receive({ kind: "draft.write", text: "half a sentence" });
    await flush();

    const snapshots = second.posted.filter((message) => message["kind"] === "draft.snapshot");

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      kind: "draft.snapshot",
      text: "half a sentence",
      agentId: CONVERSATION.agentId,
      // The slot names the home the document is bound to, so the text belongs to
      // one engine home rather than to a bare conversation id.
      slot: panelDraftKey(
        { home: ACTIVATION.home, agentId: CONVERSATION.agentId },
        CONVERSATION.conversationId,
      ),
    });

    first.link.dispose();
    second.link.dispose();
  });

  it("does not mirror a document's draft into a document bound to another home", async () => {
    const { store } = draftStore();
    const sync = createPanelDraftSync(store, () => undefined, {
      activation: () => ACTIVATION,
    });
    const host = createHost({ draftSync: sync });
    const first = host.open("first");
    const second = host.open("second", { home: "/homes/beta", generation: 1 });

    first.link.receive({ kind: "draft.write", text: "half a sentence" });
    await flush();

    expect(second.posted.filter((message) => message["kind"] === "draft.snapshot")).toHaveLength(0);

    first.link.dispose();
    second.link.dispose();
  });
});
