/**
 * The conversation write verbs: rename, fork, and the branch-and-ask pair.
 *
 * Every case here pins one transition on the verb alone: no DOM, no bridge, no
 * engine. The read-back is the point of most of them -- a positive write answer
 * is never treated as proof, so the listing's own row decides whether a rename
 * or fork is reported as done, and an unreadable listing decides that the
 * outcome is unknown rather than refused.
 *
 * The branch-and-ask cases pin the two failures apart that a surface has to
 * tell apart: a fork that produced no branch, and a branch whose question did
 * not leave. The second must still name the branch and must not send twice or
 * fall back to the parent.
 */

import { describe, expect, it } from "vitest";

import type {
  ConversationListRequest,
  ConversationOpenTarget,
} from "../workspace-conversation-list-state.js";
import {
  createWorkspaceConversationCommandIo,
  type WorkspaceConversationForkRequest,
  type WorkspaceConversationRenameRequest,
  type WorkspaceConversationSendRequest,
} from "../workspace-conversation-command-io.js";

/** The pair most cases write to. */
const TARGET: ConversationOpenTarget = { agentId: "agent-alpha", conversationId: "conversation-1" };

/** The agent's built-in conversation, which the listing never names. */
const BUILT_IN: ConversationOpenTarget = { agentId: "agent-alpha", conversationId: "default" };

/** A promise a case settles by hand, so a request can be held in flight. */
interface Deferred {
  readonly promise: Promise<unknown>;
  readonly resolve: (value: unknown) => void;
}

/**
 * @returns a promise and the resolver that settles it
 */
function deferred(): Deferred {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** One listing page, as the main process answers it. */
function page(rows: readonly unknown[], next: string | null = null): unknown {
  return { ok: true, rows, next };
}

/** One command answer that an engine accepted. */
function answered(data: unknown = null): unknown {
  return { ok: true, completion: "answered", data };
}

/** The answers one case wires, and what the verbs did with them. */
interface Harness {
  readonly io: ReturnType<typeof createWorkspaceConversationCommandIo>;
  readonly updates: WorkspaceConversationRenameRequest[];
  readonly forks: WorkspaceConversationForkRequest[];
  readonly reads: ConversationListRequest[];
  readonly sends: WorkspaceConversationSendRequest[];
  readonly logs: readonly { readonly code: string }[];
  /** The live window the verbs read; a case moves it to mean "the target changed". */
  readonly state: { generation: number; agent: string | null };
}

/**
 * Build one handle over recorded channels.
 *
 * @param answers per-case answers; a case that wires none gets an accepted write,
 *   an empty listing and an accepted message
 * @returns the handle and the calls it made
 */
function harness(
  answers: {
    readonly update?: (request: WorkspaceConversationRenameRequest) => Promise<unknown>;
    readonly fork?: (request: WorkspaceConversationForkRequest) => Promise<unknown>;
    readonly read?: (request: ConversationListRequest) => Promise<unknown>;
    readonly send?: (request: WorkspaceConversationSendRequest) => Promise<unknown>;
    readonly available?: () => boolean;
    readonly agent?: string | null;
  } = {},
): Harness {
  const updates: WorkspaceConversationRenameRequest[] = [];
  const forks: WorkspaceConversationForkRequest[] = [];
  const reads: ConversationListRequest[] = [];
  const sends: WorkspaceConversationSendRequest[] = [];
  const logs: { readonly code: string }[] = [];
  const state = {
    generation: 0,
    agent: answers.agent === undefined ? "agent-alpha" : answers.agent,
  };

  const io = createWorkspaceConversationCommandIo({
    available: answers.available ?? (() => true),
    updateConversation: (request) => {
      updates.push(request);

      return answers.update?.(request) ?? Promise.resolve(answered());
    },
    forkConversation: (request) => {
      forks.push(request);

      return (
        answers.fork?.(request) ?? Promise.resolve(answered({ conversation: { id: "child-1" } }))
      );
    },
    readConversations: (request) => {
      reads.push(request);

      return answers.read?.(request) ?? Promise.resolve(page([]));
    },
    sendMessage: (request) => {
      sends.push(request);

      return answers.send?.(request) ?? Promise.resolve({ ok: true, completion: "accepted" });
    },
    currentAgentId: () => state.agent,
    generation: () => state.generation,
    log: (code) => {
      logs.push({ code });
    },
  });

  return { io, updates, forks, reads, sends, logs, state };
}

describe("conversation rename", () => {
  it("writes the trimmed title and proves it from the listing", async () => {
    const test = harness({
      read: () =>
        Promise.resolve(page([{ conversationId: "conversation-1", title: "Release notes" }])),
    });

    await expect(test.io.rename(TARGET, "  Release notes  ")).resolves.toEqual({
      status: "renamed",
      target: TARGET,
      title: "Release notes",
    });
    expect(test.updates).toEqual([
      { agentId: "agent-alpha", conversationId: "conversation-1", title: "Release notes" },
    ]);
    expect(test.reads).toEqual([{ agentId: "agent-alpha", after: null }]);
  });

  it("refuses a blank or over-long title before anything travels", async () => {
    const test = harness();

    await expect(test.io.rename(TARGET, "   ")).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "bad-title",
      reason: null,
    });
    await expect(test.io.rename(TARGET, "x".repeat(201))).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "bad-title",
      reason: null,
    });
    expect(test.updates).toEqual([]);
    expect(test.reads).toEqual([]);
  });

  it("refuses a write the window cannot route, and a malformed pair", async () => {
    // A window with no workspace refuses before the runtime is asked, whoever bound
    // the pane: there is nothing on screen to route a target from.
    const noAgent = harness({ agent: null });

    await expect(noAgent.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "no-agent",
      reason: null,
    });
    expect(noAgent.updates).toEqual([]);

    const bad = harness();

    await expect(
      bad.io.rename({ agentId: "agent-alpha", conversationId: "  " }, "Release notes"),
    ).resolves.toEqual({ status: "refused", agentId: null, code: "bad-target", reason: null });
    expect(bad.updates).toEqual([]);
  });

  it("refuses a second write while one is in flight", async () => {
    const receipt = deferred();
    const test = harness({ update: () => receipt.promise });

    const first = test.io.rename(TARGET, "Release notes");
    await Promise.resolve();

    expect(test.io.isWriting(TARGET)).toBe(true);
    expect(test.io.isWriting({ agentId: "agent-alpha", conversationId: "other" })).toBe(false);

    await expect(test.io.rename(TARGET, "Weekly sync")).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "in-flight",
      reason: null,
    });
    // A fork of the same conversation is the same one-write rule.
    await expect(test.io.fork(TARGET)).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "in-flight",
      reason: null,
    });

    receipt.resolve(answered());

    await expect(first).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "unproven",
      reason: null,
    });
    expect(test.updates).toHaveLength(1);
    expect(test.forks).toEqual([]);
    expect(test.io.isWriting(TARGET)).toBe(false);
  });

  it("reports the engine's refusal with its own sentence", async () => {
    const test = harness({
      update: () =>
        Promise.resolve({ ok: false, code: "REJECTED", detail: "the engine refused the rename" }),
    });

    await expect(test.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "write-refused",
      reason: "the engine refused the rename",
    });
    expect(test.reads).toEqual([]);
  });

  it("classifies the write route's transport verdicts as unknown", async () => {
    const notConnected = harness({
      update: () => Promise.resolve({ ok: false, code: "NOT_CONNECTED" }),
    });

    await expect(notConnected.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "transport",
      reason: null,
    });

    const timedOut = harness({ update: () => Promise.resolve({ ok: false, code: "TIMEOUT" }) });

    await expect(timedOut.io.rename(TARGET, "Release notes")).resolves.toMatchObject({
      status: "unknown",
      code: "transport",
    });

    const malformed = harness({
      update: () => Promise.resolve({ ok: false, code: "MALFORMED_RESPONSE" }),
    });

    await expect(malformed.io.rename(TARGET, "Release notes")).resolves.toMatchObject({
      status: "unknown",
      code: "malformed",
    });

    const unseen = harness({ update: () => Promise.resolve({ ok: false, code: "SOMETHING_NEW" }) });

    await expect(unseen.io.rename(TARGET, "Release notes")).resolves.toMatchObject({
      status: "unknown",
      code: "malformed",
    });
    // None of them reached the listing: an unconfirmed write is not retried.
    expect(notConnected.reads).toEqual([]);
    expect(malformed.reads).toEqual([]);
  });

  it("reports an unproved rename when the listing still shows the old title", async () => {
    const test = harness({
      read: () => Promise.resolve(page([{ conversationId: "conversation-1", title: "Old name" }])),
    });

    await expect(test.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "unproven",
      reason: null,
    });
    expect(test.logs.map((entry) => entry.code)).toContain("CONVERSATION_RENAME_UNPROVEN");
  });

  it("reports a listing refusal as unknown, never as a refusal", async () => {
    const test = harness({
      read: () => Promise.resolve({ ok: false, reason: "the engine could not list" }),
    });

    await expect(test.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "read-refused",
      reason: "the engine could not list",
    });
  });

  it("pages the listing until the renamed row is read", async () => {
    const test = harness({
      read: (request) =>
        Promise.resolve(
          request.after === null
            ? page([{ conversationId: "conversation-0", title: "Another" }], "cursor-1")
            : page([{ conversationId: "conversation-1", title: "Release notes" }]),
        ),
    });

    await expect(test.io.rename(TARGET, "Release notes")).resolves.toMatchObject({
      status: "renamed",
    });
    expect(test.reads).toEqual([
      { agentId: "agent-alpha", after: null },
      { agentId: "agent-alpha", after: "cursor-1" },
    ]);
  });

  it("refuses to rename the agent's built-in conversation", async () => {
    const test = harness();

    await expect(test.io.rename(BUILT_IN, "New name")).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "default-conversation",
      reason: null,
    });
    // No record is written and no other conversation is borrowed.
    expect(test.updates).toEqual([]);
    expect(test.reads).toEqual([]);
  });

  it("forks the agent's built-in conversation through the agent-direct pair", async () => {
    const test = harness({
      read: () => Promise.resolve(page([{ conversationId: "child-1", title: "Branch" }])),
    });

    await expect(test.io.fork(BUILT_IN)).resolves.toEqual({
      status: "forked",
      parent: BUILT_IN,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      title: "Branch",
    });
    // The page names the pair; the main process turns this one id into a fork
    // body naming the agent, and the listing still proves the child's owner.
    expect(test.forks).toEqual([{ agentId: "agent-alpha", conversationId: "default" }]);
    expect(test.reads).toEqual([{ agentId: "agent-alpha", after: null }]);
  });

  it("drops an answer whose target moved", async () => {
    const receipt = deferred();
    const test = harness({
      update: () => receipt.promise,
      read: () =>
        Promise.resolve(page([{ conversationId: "conversation-1", title: "Release notes" }])),
    });

    const request = test.io.rename(TARGET, "Release notes");
    await Promise.resolve();

    test.state.generation += 1;
    receipt.resolve(answered());

    await expect(request).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "target-changed",
      reason: null,
    });
    expect(test.reads).toEqual([]);
  });

  it("keeps a channel failure and a malformed answer distinct", async () => {
    const rejected = harness({ update: () => Promise.reject(new Error("the bridge failed")) });

    await expect(rejected.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "transport",
      reason: null,
    });

    const unreadable = harness({ update: () => Promise.resolve("no receipt") });

    await expect(unreadable.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "malformed",
      reason: null,
    });
  });

  it("stops applying answers after disposal", async () => {
    const receipt = deferred();
    const test = harness({ update: () => receipt.promise });

    const request = test.io.rename(TARGET, "Release notes");
    await Promise.resolve();

    test.io.dispose();
    receipt.resolve(answered());

    await expect(request).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "target-changed",
      reason: null,
    });

    await expect(test.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "target-changed",
      reason: null,
    });
    expect(test.updates).toHaveLength(1);
  });

  it("refuses without a bridge and sends nothing", async () => {
    const test = harness({ available: () => false });

    await expect(test.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "refused",
      agentId: null,
      code: "unavailable",
      reason: null,
    });
    expect(test.updates).toEqual([]);
  });
});

describe("conversation fork", () => {
  it("forks and reads the child back under the same agent", async () => {
    const test = harness({
      read: () => Promise.resolve(page([{ conversationId: "child-1", title: "Branch" }])),
    });

    await expect(test.io.fork(TARGET)).resolves.toEqual({
      status: "forked",
      parent: TARGET,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      title: "Branch",
    });
    expect(test.forks).toEqual([{ agentId: "agent-alpha", conversationId: "conversation-1" }]);
    expect(test.reads).toEqual([{ agentId: "agent-alpha", after: null }]);
  });

  it("classifies a fork's transport verdict as unknown", async () => {
    const test = harness({
      fork: () => Promise.resolve({ ok: false, code: "SEND_FAILED" }),
    });

    await expect(test.io.fork(TARGET)).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "transport",
      reason: null,
    });
    // An unconfirmed fork is not retried and is not looked up.
    expect(test.reads).toEqual([]);
  });

  it("explains a fork the engine refused", async () => {
    const test = harness({
      fork: () => Promise.resolve({ ok: false, code: "REJECTED", engineText: "no history" }),
    });

    await expect(test.io.fork(TARGET)).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "write-refused",
      reason: "no history",
    });
    expect(test.reads).toEqual([]);
  });

  it("treats a fork answer that names no child as unknown", async () => {
    const test = harness({ fork: () => Promise.resolve(answered({})) });

    await expect(test.io.fork(TARGET)).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "malformed",
      reason: null,
    });
    expect(test.logs.map((entry) => entry.code)).toContain("CONVERSATION_FORK_UNNAMED");
  });

  it("reports a child the listing does not show as unproved", async () => {
    const test = harness();

    await expect(test.io.fork(TARGET)).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "unproven",
      reason: null,
    });
    expect(test.logs.map((entry) => entry.code)).toContain("CONVERSATION_FORK_UNLISTED");
  });

  it("refuses a child the listing states under another agent", async () => {
    const test = harness({
      read: () =>
        Promise.resolve(
          page([{ agentId: "agent-beta", conversationId: "child-1", title: "Branch" }]),
        ),
    });

    await expect(test.io.fork(TARGET)).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "unproven",
      reason: null,
    });
    expect(test.logs.map((entry) => entry.code)).toContain("CONVERSATION_FORK_FOREIGN_ROW");
  });

  it("drops a fork answer whose target moved", async () => {
    const receipt = deferred();
    const test = harness({ fork: () => receipt.promise });

    const request = test.io.fork(TARGET);
    await Promise.resolve();

    test.state.generation += 1;
    receipt.resolve(answered({ conversation: { id: "child-1" } }));

    await expect(request).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "target-changed",
      reason: null,
    });
  });

  it("reports a fork channel failure as transport", async () => {
    const test = harness({ fork: () => Promise.reject(new Error("the bridge failed")) });

    await expect(test.io.fork(TARGET)).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "transport",
      reason: null,
    });
  });
});

describe("conversation branch and ask", () => {
  /** The listing that proves the child a fork answer names. */
  const CHILD_LISTED = () =>
    Promise.resolve(page([{ conversationId: "child-1", title: "Branch" }]));

  it("sends the question into the branch alone", async () => {
    const test = harness({ read: CHILD_LISTED });

    await expect(test.io.btw(TARGET, "  why does this fail?  ")).resolves.toEqual({
      status: "sent",
      parent: TARGET,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      title: "Branch",
    });
    expect(test.sends).toEqual([
      {
        agentId: "agent-alpha",
        conversationId: "child-1",
        text: "why does this fail?",
      },
    ]);
    // The parent was branched, not written into.
    expect(test.sends[0]?.conversationId).not.toBe(TARGET.conversationId);
  });

  it("keeps the branch when the question is refused, and sends once", async () => {
    const test = harness({
      read: CHILD_LISTED,
      send: () =>
        Promise.resolve({ ok: false, code: "REJECTED", detail: "the engine refused the message" }),
    });

    await expect(test.io.btw(TARGET, "why?")).resolves.toEqual({
      status: "failed",
      stage: "send",
      parent: TARGET,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      code: "send-refused",
      reason: "the engine refused the message",
    });
    expect(test.sends).toHaveLength(1);
    expect(test.forks).toHaveLength(1);
    // The one send named its target: a retry without one would be the primary
    // conversation, which is exactly where the reader did not ask to write.
    expect(test.sends).toEqual([
      { agentId: "agent-alpha", conversationId: "child-1", text: "why?" },
    ]);
  });

  it("reports an unconfirmed send without retrying", async () => {
    const thrown = harness({
      read: CHILD_LISTED,
      send: () => Promise.reject(new Error("the bridge failed")),
    });

    await expect(thrown.io.btw(TARGET, "why?")).resolves.toEqual({
      status: "unknown",
      stage: "send",
      parent: TARGET,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      code: "send-unconfirmed",
      reason: null,
    });
    expect(thrown.sends).toHaveLength(1);

    const unreadable = harness({ read: CHILD_LISTED, send: () => Promise.resolve("no receipt") });

    await expect(unreadable.io.btw(TARGET, "why?")).resolves.toEqual({
      status: "unknown",
      stage: "send",
      parent: TARGET,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      code: "send-unconfirmed",
      reason: null,
    });
    expect(unreadable.sends).toHaveLength(1);

    const notConnected = harness({
      read: CHILD_LISTED,
      send: () => Promise.resolve({ ok: false, code: "NOT_CONNECTED" }),
    });

    await expect(notConnected.io.btw(TARGET, "why?")).resolves.toMatchObject({
      status: "unknown",
      stage: "send",
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      code: "send-unconfirmed",
    });
    expect(notConnected.sends).toHaveLength(1);

    const sendFailed = harness({
      read: CHILD_LISTED,
      send: () => Promise.resolve({ ok: false, code: "SEND_FAILED" }),
    });

    await expect(sendFailed.io.btw(TARGET, "why?")).resolves.toMatchObject({
      status: "unknown",
      stage: "send",
      code: "send-unconfirmed",
    });
    expect(sendFailed.sends).toHaveLength(1);
  });

  it("refuses a blank question before forking", async () => {
    const test = harness();

    await expect(test.io.btw(TARGET, "   ")).resolves.toEqual({
      status: "failed",
      stage: "request",
      parent: TARGET,
      branch: null,
      code: "bad-question",
      reason: null,
    });
    expect(test.forks).toEqual([]);
    expect(test.sends).toEqual([]);
  });

  it("branches the agent's built-in conversation and asks there", async () => {
    const test = harness({ read: CHILD_LISTED });

    await expect(test.io.btw(BUILT_IN, "why?")).resolves.toEqual({
      status: "sent",
      parent: BUILT_IN,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      title: "Branch",
    });
    expect(test.sends).toEqual([
      { agentId: "agent-alpha", conversationId: "child-1", text: "why?" },
    ]);
  });

  it("reports a fork that produced no branch, and sends nothing", async () => {
    const test = harness({
      fork: () => Promise.resolve({ ok: false, code: "REJECTED", detail: "no history" }),
    });

    await expect(test.io.btw(TARGET, "why?")).resolves.toEqual({
      status: "failed",
      stage: "fork",
      parent: TARGET,
      branch: null,
      code: "write-refused",
      reason: "no history",
    });
    expect(test.sends).toEqual([]);
  });

  it("keeps a branch whose ownership could not be confirmed, and does not send", async () => {
    const test = harness();

    await expect(test.io.btw(TARGET, "why?")).resolves.toEqual({
      status: "unknown",
      stage: "fork",
      parent: TARGET,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      code: "unproven",
      reason: null,
    });
    expect(test.sends).toEqual([]);
  });

  it("does not send into a branch when the target moved", async () => {
    const receipt = deferred();
    const test = harness({ fork: () => receipt.promise });

    const request = test.io.btw(TARGET, "why?");
    await Promise.resolve();

    test.state.generation += 1;
    receipt.resolve(answered({ conversation: { id: "child-1" } }));

    // The fork happened; the question did not leave. The branch travels so the
    // surface can offer it instead of repeating the fork.
    await expect(request).resolves.toEqual({
      status: "unknown",
      stage: "fork",
      parent: TARGET,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      code: "target-changed",
      reason: null,
    });
    expect(test.sends).toEqual([]);
  });

  it("refuses a question while the conversation already has a write in flight", async () => {
    const receipt = deferred();
    const test = harness({ fork: () => receipt.promise });

    const fork = test.io.fork(TARGET);
    await Promise.resolve();

    await expect(test.io.btw(TARGET, "why?")).resolves.toEqual({
      status: "failed",
      stage: "request",
      parent: TARGET,
      branch: null,
      code: "in-flight",
      reason: null,
    });

    receipt.resolve(answered({ conversation: { id: "child-1" } }));
    await fork;

    expect(test.sends).toEqual([]);
  });

  it("refuses without an agent or a bridge, forking nothing", async () => {
    const noAgent = harness({ agent: null });

    await expect(noAgent.io.btw(TARGET, "why?")).resolves.toEqual({
      status: "failed",
      stage: "request",
      parent: null,
      branch: null,
      code: "no-agent",
      reason: null,
    });

    const noBridge = harness({ available: () => false });

    await expect(noBridge.io.btw(TARGET, "why?")).resolves.toEqual({
      status: "failed",
      stage: "request",
      parent: null,
      branch: null,
      code: "unavailable",
      reason: null,
    });
    expect(noAgent.forks).toEqual([]);
    expect(noBridge.forks).toEqual([]);
  });
});

/**
 * The write verbs on a pane pinned to another agent than the window shows.
 *
 * A pinned pane draws a conversation the window's rail does not follow, and the
 * pair a slash command hands these verbs is that pane's own host-confirmed
 * binding. The binding is therefore the target; the window's agent is only a
 * witness for a pane that follows the window, and that comparison belongs to the
 * command ports that hold the binding, not to a second rule here. The pins below
 * are the normal entry: rename, fork and btw each act on the pinned pair and read
 * it back, the window's agent is never written, and an answer that outlives the
 * window's generation is still dropped.
 */
describe("a pane pinned to another agent than the window shows", () => {
  /** The agent the window's rail shows while the pinned pane shows another. */
  const WINDOW_AGENT = "agent-window";

  /** The listing that proves the child a fork answer names. */
  const CHILD_LISTED = () =>
    Promise.resolve(page([{ conversationId: "child-1", title: "Branch" }]));

  it("renames the pinned conversation and reads the new title back", async () => {
    const test = harness({
      agent: WINDOW_AGENT,
      read: () =>
        Promise.resolve(page([{ conversationId: "conversation-1", title: "Release notes" }])),
    });

    await expect(test.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "renamed",
      target: TARGET,
      title: "Release notes",
    });
    expect(test.updates).toEqual([
      { agentId: "agent-alpha", conversationId: "conversation-1", title: "Release notes" },
    ]);
    expect(test.reads).toEqual([{ agentId: "agent-alpha", after: null }]);
  });

  it("forks the pinned conversation and proves the child under its agent", async () => {
    const test = harness({ agent: WINDOW_AGENT, read: CHILD_LISTED });

    await expect(test.io.fork(TARGET)).resolves.toEqual({
      status: "forked",
      parent: TARGET,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      title: "Branch",
    });
    expect(test.forks).toEqual([{ agentId: "agent-alpha", conversationId: "conversation-1" }]);
    expect(test.reads).toEqual([{ agentId: "agent-alpha", after: null }]);
  });

  it("branches and asks inside the pinned agent", async () => {
    const test = harness({ agent: WINDOW_AGENT, read: CHILD_LISTED });

    await expect(test.io.btw(TARGET, "why?")).resolves.toEqual({
      status: "sent",
      parent: TARGET,
      branch: { agentId: "agent-alpha", conversationId: "child-1" },
      title: "Branch",
    });
    expect(test.forks).toEqual([{ agentId: "agent-alpha", conversationId: "conversation-1" }]);
    expect(test.sends).toEqual([
      { agentId: "agent-alpha", conversationId: "child-1", text: "why?" },
    ]);
  });

  it("keeps the pinned target while the window shows a third agent", async () => {
    const test = harness({
      agent: WINDOW_AGENT,
      read: () =>
        Promise.resolve(page([{ conversationId: "conversation-1", title: "Release notes" }])),
    });

    test.state.agent = "agent-third";

    await expect(test.io.rename(TARGET, "Release notes")).resolves.toEqual({
      status: "renamed",
      target: TARGET,
      title: "Release notes",
    });
    expect(test.reads).toEqual([{ agentId: "agent-alpha", after: null }]);
  });

  it("never names the window's agent in a pinned write", async () => {
    const test = harness({ agent: WINDOW_AGENT, read: CHILD_LISTED });

    await test.io.rename(TARGET, "Release notes");
    await test.io.fork(TARGET);
    await test.io.btw(TARGET, "why?");

    const named = [...test.updates, ...test.forks, ...test.sends].map((request) => request.agentId);

    // rename, fork, the branch's fork, and the question that follows it.
    expect(named).toEqual([TARGET.agentId, TARGET.agentId, TARGET.agentId, TARGET.agentId]);
  });

  it("drops a pinned answer whose window generation moved while it travelled", async () => {
    const receipt = deferred();
    const test = harness({ agent: WINDOW_AGENT, update: () => receipt.promise });

    const request = test.io.rename(TARGET, "Release notes");
    await Promise.resolve();

    test.state.generation += 1;
    receipt.resolve(answered());

    await expect(request).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "target-changed",
      reason: null,
    });
    expect(test.reads).toEqual([]);
  });
});
