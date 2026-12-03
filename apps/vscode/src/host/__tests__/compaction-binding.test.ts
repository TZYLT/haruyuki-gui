/**
 * A compaction step from a document the host cannot vouch for.
 *
 * The rule under test: the compaction channel builds its call from the message
 * alone, so the document must be checked before that message is handed to it.
 * A document with no confirmed conversation -- or with no live activation -- is
 * answered with the channel's own failure shape and no command is built; the
 * document that has recovered its binding sends prepare, commit and cancel
 * exactly as before.
 *
 * What is doubled here: the child, the panel and the conversation feed. The
 * fence, the action paths and the compaction channel are the real ones, because
 * the rule is about where the check sits.
 */

import type { CommandCall, CommandReply, ConversationTarget } from "@haruyuki/core";
import { describe, expect, it, vi } from "vitest";

import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createPageLink, type PageLinkDeps } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import type { PanelLink } from "../panel.js";
import {
  createWorkspaceActionFence,
  type WorkspaceActionScope,
} from "../workspace-conversation-action-fence.js";

/** The conversation the document resolved. */
const BOUND: ConversationTarget = { agentId: "agent-a", conversationId: "conv-1" };

/** The activation this document was opened under. */
const ACTIVATION = { home: "/homes/alpha", generation: 1 };

/** The pair a page's message claims; nothing here resolved it. */
const OTHER = { agentId: "agent-other", conversationId: "conv-other" };

/** Let every queued promise settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 8; round += 1) await Promise.resolve();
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

/**
 * Build the host one document sits in.
 *
 * @returns the cells a case moves, the commands the child was asked to run, and
 *   a way to open one document
 */
function createHost() {
  const scope = { current: ACTIVATION as WorkspaceActionScope | null };
  const live = { current: true };
  const identity = { current: null as ConversationTarget | null };
  const log = vi.fn();
  const fence = createWorkspaceActionFence({ scope: () => scope.current, log });
  const calls: CommandCall[] = [];
  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return { ok: true, completion: "accepted" };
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
    get identity() {
      return identity.current;
    },
    settled: true,
    resolve: async () => undefined,
    adopt: () => undefined,
    subscribe: () => () => undefined,
    publish: () => undefined,
  } as unknown as ConversationFeed;

  const chat: NonNullable<PageLinkDeps["chat"]> = {
    send: async () => ({ kind: "accepted" }),
    stop: () => undefined,
    readDraft: async () => null,
    writeDraft: async () => undefined,
  };

  /**
   * @param key this document's instance key
   * @param activation the activation it was opened under, or `null` for a
   *   document whose home is gone
   * @returns the document and what its page was posted
   */
  function open(
    key: string,
    activation: typeof ACTIVATION | null,
  ): { posted: Array<Record<string, unknown>>; link: PanelLink } {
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

  return { calls, identity, live, open, scope };
}

/** One prepare message, as the page posts it. */
function prepare(callId: string, target: ConversationTarget): unknown {
  return {
    kind: "compaction.invoke",
    callId,
    operation: "prepare",
    conversationId: target.conversationId,
    agentId: target.agentId,
  };
}

/** One commit message, as the page posts it. */
function commit(callId: string, target: ConversationTarget, prepareId = "prep-1"): unknown {
  return {
    kind: "compaction.invoke",
    callId,
    operation: "commit",
    conversationId: target.conversationId,
    prepareId,
  };
}

/** One cancel message, as the page posts it. */
function cancel(callId: string, target: ConversationTarget, prepareId = "prep-1"): unknown {
  return {
    kind: "compaction.invoke",
    callId,
    operation: "cancel",
    conversationId: target.conversationId,
    prepareId,
  };
}

describe("a compaction step from a document with no confirmed binding", () => {
  it("is refused before the engine, with the call id the page waits on", async () => {
    const host = createHost();
    const document = host.open("stale", null);

    document.link.receive(prepare("call-prepare", OTHER));
    document.link.receive(commit("call-commit", OTHER));
    document.link.receive(cancel("call-cancel", OTHER));

    await flush();

    expect(host.calls).toHaveLength(0);

    for (const callId of ["call-prepare", "call-commit", "call-cancel"]) {
      const answers = compactionReplies(document.posted, callId);

      expect(answers).toHaveLength(1);
      expect(answers[0]?.["reply"]).toMatchObject({
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
      });
    }
  });

  it("is refused even while the document's activation is still live", async () => {
    const host = createHost();
    // The host serves this document's home, so only the binding is missing.
    const document = host.open("fresh", ACTIVATION);

    document.link.receive(prepare("call-prepare", OTHER));

    await flush();

    expect(host.calls).toHaveLength(0);
    expect(compactionReplies(document.posted, "call-prepare")[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
  });

  it("leaves a call the channel itself must word to the channel", async () => {
    const host = createHost();
    const document = host.open("stale", null);

    // A prepare with no owner is malformed, not a target the document claimed.
    document.link.receive({
      kind: "compaction.invoke",
      callId: "call-malformed",
      operation: "prepare",
      conversationId: OTHER.conversationId,
    });

    await flush();

    expect(host.calls).toHaveLength(0);
    expect(compactionReplies(document.posted, "call-malformed")[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "COMMAND_BAD_PAYLOAD",
    });
  });
});

describe("a compaction step from a document whose binding has recovered", () => {
  it("sends prepare, commit and cancel, each answered on its own call id", async () => {
    const host = createHost();
    const document = host.open("recovered", ACTIVATION);

    host.identity.current = BOUND;

    document.link.receive(prepare("call-prepare", BOUND));
    document.link.receive(commit("call-commit", BOUND));
    document.link.receive(cancel("call-cancel", BOUND));

    await flush();

    expect(host.calls.map((call) => call.capability)).toEqual([
      "compaction.prepare",
      "compaction.commit",
      "compaction.cancel",
    ]);
    expect(host.calls[0]?.body).toEqual({
      conversation_id: BOUND.conversationId,
      body: { agent_id: BOUND.agentId },
    });
    expect(host.calls[1]?.body).toEqual({
      conversation_id: BOUND.conversationId,
      prepare_id: "prep-1",
    });
    expect(host.calls[2]?.body).toEqual({
      conversation_id: BOUND.conversationId,
      prepare_id: "prep-1",
    });

    for (const callId of ["call-prepare", "call-commit", "call-cancel"]) {
      const answers = compactionReplies(document.posted, callId);

      expect(answers).toHaveLength(1);
      expect(answers[0]?.["reply"]).toMatchObject({ ok: true });
    }
  });

  it("still refuses a step naming another conversation once the binding exists", async () => {
    const host = createHost();
    const document = host.open("recovered", ACTIVATION);

    host.identity.current = BOUND;

    document.link.receive(prepare("call-other", OTHER));

    await flush();

    expect(host.calls).toHaveLength(0);
    expect(compactionReplies(document.posted, "call-other")[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
  });

  it("does not send while the document's activation is gone", async () => {
    const host = createHost();
    const document = host.open("gone", ACTIVATION);

    host.identity.current = BOUND;
    host.live.current = false;

    document.link.receive(commit("call-gone", BOUND));

    await flush();

    expect(host.calls).toHaveLength(0);
    expect(compactionReplies(document.posted, "call-gone")[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
  });
});
